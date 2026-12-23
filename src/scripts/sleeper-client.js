/**
 * sleeper-client.js
 *
 * Browser-side fetch for the ONE current in-progress season, cached in
 * localStorage for ~1hr so repeat visits within that window skip the network
 * entirely. This deliberately does NOT walk previous_league_id - historical
 * seasons are pre-built and shipped as static JSON (see data-build/fetch-sleeper.js);
 * this only ever touches the single league id the caller passes in.
 *
 * Usage (see merge.js for how the result combines with static aggregates):
 *   import { getCurrentSeasonData } from './sleeper-client.js';
 *   const live = await getCurrentSeasonData(leagueConfig); // leagueConfig = the same shape as src/leagues/<slug>.json
 */
import { fetchWithRetry } from "../../data-build/fetch-with-retry.js";
import { processSeason, buildPrimaryUserIdMap } from "./season-processor.mjs";

const SLEEPER_BASE = "https://api.sleeper.app/v1";
const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
// Bumped to v2: v1 payloads were cached with a playerInfoLookup built only
// from matchup weeks, which is empty in the off-season (see season-processor.mjs
// step 5b). Without a bump those stale entries keep resolving every player to
// "Unknown Player" for up to CACHE_TTL_MS after this ships.
const CACHE_VERSION = "v2";

function cacheKey(slug, leagueId) {
  return `bf:${slug}:current:${leagueId}:${CACHE_VERSION}`;
}

function readCache(slug, leagueId) {
  try {
    const raw = localStorage.getItem(cacheKey(slug, leagueId));
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null; // localStorage unavailable (private mode, quota, etc.) - treat as no cache.
  }
}

function writeCache(slug, leagueId, payload) {
  try {
    localStorage.setItem(cacheKey(slug, leagueId), JSON.stringify({ fetchedAt: Date.now(), payload }));
  } catch {
    // Storage full/unavailable - non-fatal, just means every load re-fetches.
  }
}

async function fetchCompletedWeekCutoff() {
  const state = await fetchWithRetry(`${SLEEPER_BASE}/state/nfl`);
  if (state.season_type === "regular" || state.season_type === "post") {
    return state.week > 0 ? state.week - 1 : 0;
  }
  return 0; // pre-season / off-season - no completed weeks to fetch yet
}

async function fetchWeeklyMap(leagueId, endpoint, maxWeek) {
  const result = {};
  const weeks = Array.from({ length: maxWeek }, (_, i) => i + 1);
  await Promise.all(
    weeks.map(async (week) => {
      try {
        const data = await fetchWithRetry(`${SLEEPER_BASE}/league/${leagueId}/${endpoint}/${week}`);
        if (data && data.length > 0) result[week] = data;
      } catch {
        // Missing/unplayed week - expected, not an error.
      }
    })
  );
  return result;
}

async function fetchLiveSeason(leagueConfig) {
  const leagueId = leagueConfig.currentLeagueId;
  const [leagueObj, users, rosters, cutoff] = await Promise.all([
    fetchWithRetry(`${SLEEPER_BASE}/league/${leagueId}`),
    fetchWithRetry(`${SLEEPER_BASE}/league/${leagueId}/users`),
    fetchWithRetry(`${SLEEPER_BASE}/league/${leagueId}/rosters`),
    fetchCompletedWeekCutoff(),
  ]);

  const primaryUserIdMap = buildPrimaryUserIdMap(leagueConfig.coOwnerConfig, users);

  const [matchupsByWeek, transactionsByWeek, winnersBracket, losersBracket, nflPlayers] = await Promise.all([
    fetchWeeklyMap(leagueId, "matchups", cutoff),
    fetchWeeklyMap(leagueId, "transactions", cutoff),
    fetchWithRetry(`${SLEEPER_BASE}/league/${leagueId}/winners_bracket`).catch(() => null),
    fetchWithRetry(`${SLEEPER_BASE}/league/${leagueId}/losers_bracket`).catch(() => null),
    // Only the (large, ~5000-entry) player DB, on demand, for the live season only.
    // Cached separately with a longer TTL since it changes rarely (roster moves aside).
    getNflPlayers(),
  ]);

  const seasonData = processSeason({
    leagueObj,
    users,
    rosters,
    matchupsByWeek,
    transactionsByWeek,
    winnersBracket,
    losersBracket,
    nflPlayers,
    managerInfoMap: leagueConfig.managerInfoMap || {},
    primaryUserIdMap,
    // mergeAggregates() works out keptPlayers instead: it holds last season's
    // roster snapshots, which this fetch would otherwise have to go and get.
    previousSeasonRosters: null,
  });

  // Season-long records (best record, fewest points...) mean nothing until every
  // regular-season week is in; mergeAggregates() holds them back until then.
  const lastRegularWeek = (leagueObj.settings?.playoff_week_start ?? 15) - 1;
  return { ...seasonData, regularSeasonComplete: Boolean(matchupsByWeek[lastRegularWeek]) };
}

const PLAYERS_CACHE_KEY = `bf:nflplayers:${CACHE_VERSION}`;
const PLAYERS_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours - the player DB barely changes day to day

export async function getNflPlayers() {
  try {
    const raw = localStorage.getItem(PLAYERS_CACHE_KEY);
    if (raw) {
      const cached = JSON.parse(raw);
      if (Date.now() - cached.fetchedAt < PLAYERS_CACHE_TTL_MS) return cached.payload;
    }
  } catch {
    // fall through to a live fetch
  }
  const players = await fetchWithRetry(`${SLEEPER_BASE}/players/nfl`);
  try {
    localStorage.setItem(PLAYERS_CACHE_KEY, JSON.stringify({ fetchedAt: Date.now(), payload: players }));
  } catch {
    // Quota exceeded (this payload is multi-MB) - non-fatal, just re-fetches next time.
  }
  return players;
}

/**
 * @param {object} leagueConfig - Same shape as src/leagues/<slug>.json.
 * @returns {Promise<import('./season-processor.mjs').SeasonData|null>} null if both the live fetch AND any cached fallback are unavailable.
 */
export async function getCurrentSeasonData(leagueConfig) {
  const cached = readCache(leagueConfig.slug, leagueConfig.currentLeagueId);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.payload;
  }

  try {
    const payload = await fetchLiveSeason(leagueConfig);
    writeCache(leagueConfig.slug, leagueConfig.currentLeagueId, payload);
    return payload;
  } catch (err) {
    console.warn(`[sleeper-client] Live fetch failed for ${leagueConfig.slug}, serving stale cache if any:`, err);
    return cached ? cached.payload : null; // stale-on-failure beats a blank page
  }
}

function normalizeOddsSeason(leagueConfig, leagueObj, users, rosters) {
  return processSeason({
    leagueObj,
    users,
    rosters,
    matchupsByWeek: {},
    nflPlayers: {},
    managerInfoMap: leagueConfig.managerInfoMap,
    primaryUserIdMap: buildPrimaryUserIdMap(leagueConfig.coOwnerConfig, users),
  });
}

// Draft Odds uses the same roster/manager normalization, but needs the future
// schedule and trade ledger instead of transactions or the NFL player database.
export async function getDraftOddsData(leagueConfig) {
  const { slug, currentLeagueId: leagueId } = leagueConfig;
  const cacheSlug = `${slug}:draft-odds:divisions`; // Older cached payloads lack divisions.
  const cached = readCache(cacheSlug, leagueId);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return { ...cached.payload, fetchedAt: cached.fetchedAt };
  }

  try {
    const leagueUrl = `${SLEEPER_BASE}/league/${leagueId}`;
    const [leagueObj, users, rosters, tradedPicks, winnersBracket] = await Promise.all([
      fetchWithRetry(leagueUrl),
      fetchWithRetry(`${leagueUrl}/users`),
      fetchWithRetry(`${leagueUrl}/rosters`),
      fetchWithRetry(`${leagueUrl}/traded_picks`).catch(() => null),
      fetchWithRetry(`${leagueUrl}/winners_bracket`).catch(() => null),
    ]);
    const { season, managers, rosterSnapshots } = normalizeOddsSeason(leagueConfig, leagueObj, users, rosters);
    const settings = leagueObj.settings || {};
    const firstWeek = settings.start_week || 1;
    const lastRegularWeek = (settings.playoff_week_start || 15) - 1;
    const gamesPlayed = Math.max(0, ...rosterSnapshots.map(r => r.wins + r.losses + r.ties));
    const completedWeek = leagueObj.status === "complete" ? lastRegularWeek
      : Math.min(lastRegularWeek, settings.last_scored_leg ?? firstWeek - 1 + gamesPlayed);
    const weeks = completedWeek >= firstWeek + 2
      ? await fetchWeeklyMap(leagueId, "matchups", lastRegularWeek) : {};
    const matchupsByWeek = Object.fromEntries(Object.entries(weeks).map(([week, matchups]) => [
      week, matchups.map(({ roster_id, matchup_id, points }) => ({ roster_id, matchup_id, points })),
    ]));
    const divisionByRoster = new Map(rosters.map(roster => [roster.roster_id, roster.settings?.division]));
    const payload = {
      season, managers, firstWeek, lastRegularWeek, completedWeek, matchupsByWeek,
      rosterSnapshots: rosterSnapshots.map(roster => ({ ...roster, division: divisionByRoster.get(roster.rosterId) })),
      rosterCount: leagueObj.total_rosters || settings.num_teams,
      playoffTeams: settings.playoff_teams || 7,
      divisions: settings.divisions ?? 0,
      medianGame: Boolean(settings.league_average_match),
      maxPfAvailable: rosters.every(roster => Number.isFinite(roster.settings?.ppts)),
      tradedPicks: Array.isArray(tradedPicks) ? tradedPicks : null,
      winnersBracket: Array.isArray(winnersBracket) ? winnersBracket : null,
    };
    // Retry an incomplete feed on the next visit. A missing ledger must never
    // be treated as proof that every team controls its original pick.
    if (payload.tradedPicks && payload.winnersBracket) writeCache(cacheSlug, leagueId, payload);
    return { ...payload, fetchedAt: Date.now() };
  } catch (err) {
    console.warn(`[sleeper-client] Draft odds fetch failed for ${slug}:`, err);
    return cached ? { ...cached.payload, fetchedAt: cached.fetchedAt, stale: true } : null;
  }
}

// Sleeper stores a count of hundredths, so a decimal field of 5 contributes .05.
function pointsInCents(whole, hundredths = 0) {
  return Number.isInteger(whole) && Number.isInteger(hundredths) ? whole * 100 + hundredths : null;
}

export async function getPlayoffOddsData(leagueConfig) {
  const { slug, currentLeagueId: leagueId } = leagueConfig;
  const cacheSlug = `${slug}:playoff-odds`;
  const cached = readCache(cacheSlug, leagueId);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return { ...cached.payload, fetchedAt: cached.fetchedAt };
  }

  try {
    const leagueUrl = `${SLEEPER_BASE}/league/${leagueId}`;
    const [league, users, rosters] = await Promise.all([
      fetchWithRetry(leagueUrl),
      fetchWithRetry(`${leagueUrl}/users`),
      fetchWithRetry(`${leagueUrl}/rosters`),
    ]);
    const { season, managers, rosterSnapshots } = normalizeOddsSeason(leagueConfig, league, users, rosters);
    const settings = league.settings || {};
    const firstWeek = settings.start_week || 1;
    const lastRegularWeek = settings.playoff_week_start - 1;
    const medianGame = Boolean(settings.league_average_match);
    const maxGames = Math.max(0, ...rosterSnapshots.map(r => r.wins + r.losses + r.ties));
    const inferredWeek = firstWeek - 1 + Math.floor(maxGames / (medianGame ? 2 : 1));
    const completedWeek = league.status === "complete" ? lastRegularWeek :
      Math.min(lastRegularWeek, settings.last_scored_leg ?? inferredWeek);
    const regularComplete = completedWeek >= lastRegularWeek;
    const enoughWeeks = completedWeek >= firstWeek + 2;
    const [weeks, winnersBracket] = await Promise.all([
      !regularComplete && enoughWeeks ? fetchWeeklyMap(leagueId, "matchups", lastRegularWeek) : {},
      regularComplete ? fetchWithRetry(`${leagueUrl}/winners_bracket`).catch(() => null) : null,
    ]);
    const matchupsByWeek = Object.fromEntries(Object.entries(weeks).map(([week, matchups]) => [
      week, matchups.map(({ roster_id, matchup_id, points, custom_points }) => ({
        roster_id, matchup_id, points: custom_points ?? points,
      })),
    ]));
    const userById = new Map(users.map(user => [user.user_id, user]));
    const rawById = new Map(rosters.map(roster => [roster.roster_id, roster]));
    const standings = rosterSnapshots.map(({ rosterId, ownerId, wins, losses, ties }) => {
      const raw = rawById.get(rosterId);
      const scores = raw.settings || {};
      const user = userById.get(raw.owner_id);
      const manager = managers[ownerId];
      return {
        rosterId, wins, losses, ties,
        pf: pointsInCents(scores.fpts, scores.fpts_decimal),
        pa: pointsInCents(scores.fpts_against, scores.fpts_against_decimal),
        division: scores.division,
        avatar: manager?.avatar,
        managerName: manager?.displayName,
        teamName: user?.metadata?.team_name?.trim() || manager?.displayName,
      };
    });
    const payload = {
      season, standings, firstWeek, lastRegularWeek, completedWeek, matchupsByWeek,
      rosterCount: league.total_rosters || settings.num_teams, playoffTeams: settings.playoff_teams,
      divisions: settings.divisions ?? 0, medianGame, reseeds: settings.playoff_seed_type === 1,
      winnersBracket: Array.isArray(winnersBracket) ? winnersBracket : null,
    };
    const expectedGames = (completedWeek - firstWeek + 1) * (medianGame ? 2 : 1);
    const validStandings = standings.length === payload.rosterCount && standings.every(roster =>
      roster.pf != null && roster.pa != null && roster.wins + roster.losses + roster.ties === expectedGames
    );
    const validWeeks = Array.from({ length: lastRegularWeek - firstWeek + 1 }, (_, i) => matchupsByWeek[firstWeek + i])
      .every(week => week?.length === payload.rosterCount);
    if (validStandings && (regularComplete ? payload.winnersBracket?.length : enoughWeeks && validWeeks)) {
      writeCache(cacheSlug, leagueId, payload);
    }
    return { ...payload, fetchedAt: Date.now() };
  } catch (err) {
    console.warn(`[sleeper-client] Playoff odds fetch failed for ${slug}:`, err);
    return cached ? { ...cached.payload, fetchedAt: cached.fetchedAt, stale: true } : null;
  }
}
