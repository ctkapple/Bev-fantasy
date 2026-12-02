import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { fetchWithRetry } from "./fetch-with-retry.js";

const configPath = new URL("../src/leagues/pickem.json", import.meta.url);
const archivePath = new URL("../src/leagues/pickem/archive.json", import.meta.url);
const stagingPath = new URL(`archive.${process.pid}.tmp`, archivePath);
const base = "https://api.sleeper.app/v1/league";
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const weekNumber = (legId) => Number(/^v1:regular:(\d+)$/.exec(legId)?.[1]);
const scoredWeeks = (entries) => new Set([...entries].flatMap((entry) => Object.keys(entry.weekly)));

async function fetchGameCount(year, week) {
  const games = await fetchWithRetry(`https://api.sleeper.app/scores/nfl/regular/${year}/${week}`);
  const played = games.filter((game) => game.metadata?.canceled !== true);
  if (!played.length || played.some((game) => !game.game_id || game.status !== "complete")) {
    throw new Error(`NFL scoreboard for ${year} Week ${week} is incomplete`);
  }
  return new Set(played.map((game) => game.game_id)).size;
}

const config = await readJson(configPath);
const saved = await readJson(archivePath).catch((error) => {
  if (error.code === "ENOENT") return [];
  throw error;
});
const seasons = new Map(saved.map((season) => [season.leagueId, season]));
const visited = new Set();

for (let id = config.currentLeagueId; id && !visited.has(id);) {
  visited.add(id);
  const previous = seasons.get(id);
  if (previous?.complete && previous.entries.every((entry) => Number.isFinite(entry.weekly[18]))
      && [...scoredWeeks(previous.entries)].every((week) => previous.gamesByWeek?.[week])) {
    id = previous.previousLeagueId;
    continue;
  }
  try {
    const league = await fetchWithRetry(`${base}/${id}`);
    if (league?.sport !== "pickem:nfl" || league.league_id !== id || !/^\d{4}$/.test(league.season)) {
      throw new Error("Unexpected league response");
    }
    const previousLeagueId = league.previous_league_id;
    const complete = league.status === "complete";
    const reportedWeek = weekNumber(league.metadata?.latest_report_leg_id);
    const scoringWeeks = Object.keys(league.scoring_settings || {}).map(weekNumber).filter(Number.isFinite);
    // Completed leagues can report their last scored week one week behind the roster data.
    const cutoff = complete ? Math.max(reportedWeek || 0, ...scoringWeeks) : reportedWeek || 0;
    const [users, rosters] = await Promise.all([
      fetchWithRetry(`${base}/${id}/users`),
      fetchWithRetry(`${base}/${id}/rosters`),
    ]);
    if (!Array.isArray(users) || !Array.isArray(rosters) || !users.length || !rosters.length) {
      throw new Error("Sleeper returned an empty entrant list");
    }
    const names = new Map(users.map((user) => [user.user_id, user.display_name]));
    const entries = new Map((previous?.entries || []).map((entry) => [entry.rosterId, entry]));
    for (const roster of rosters) {
      const savedEntry = entries.get(roster.roster_id);
      if (!Number.isInteger(roster.roster_id) || typeof roster.owner_id !== "string") continue;
      if (savedEntry && savedEntry.userId !== roster.owner_id) {
        throw new Error(`Owner changed for roster ${roster.roster_id}`);
      }
      const weekly = { ...savedEntry?.weekly };
      for (const [legId, score] of Object.entries(roster.metadata?.points_by_leg || {})) {
        const week = weekNumber(legId);
        if (week > 0 && week <= cutoff && Number.isFinite(score)) weekly[week] = score;
      }
      entries.set(roster.roster_id, {
        rosterId: roster.roster_id,
        userId: roster.owner_id,
        name: names.get(roster.owner_id) || savedEntry?.name || `Entry ${roster.roster_id}`,
        weekly,
      });
    }
    const gamesByWeek = { ...previous?.gamesByWeek };
    const missingWeeks = [...scoredWeeks(entries.values())].filter((week) => !gamesByWeek[week]);
    for (let start = 0; start < missingWeeks.length; start += 6) {
      await Promise.all(missingWeeks.slice(start, start + 6).map(async (week) => {
        gamesByWeek[week] = await fetchGameCount(league.season, week);
      }));
    }
    seasons.set(id, {
      leagueId: id,
      previousLeagueId,
      year: Number(league.season),
      complete: complete || previous?.complete || false,
      scoring: league.settings?.use_spread === 1 ? "Against the spread" : "Straight picks",
      gamesByWeek,
      entries: [...entries.values()].sort((a, b) => a.rosterId - b.rosterId),
    });
    id = previousLeagueId;
  } catch (error) {
    console.error(`Pick’em league ${id}: ${error.message}`);
    process.exitCode = 1;
    id = previous?.previousLeagueId;
  }
}

if (!process.exitCode) {
  const archive = [...seasons.values()].sort((a, b) => b.year - a.year);
  await mkdir(new URL(".", archivePath), { recursive: true });
  await writeFile(stagingPath, JSON.stringify(archive, null, 2) + "\n");
  await rename(stagingPath, archivePath);
  for (const season of archive) {
    const scores = season.entries.reduce((sum, entry) => sum + Object.keys(entry.weekly).length, 0);
    console.log(`${season.year}: ${season.entries.length} entries, ${scores} weekly scores saved`);
  }
}
