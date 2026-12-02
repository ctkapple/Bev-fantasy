/**
 * validate-build.js
 *
 * Post-build sanity checks against the generated _site/ directory. Exists
 * because two whole classes of bug shipped silently during the v2 rebuild:
 *   1. A tab in a league config whose URL had no corresponding generated page
 *      (tab id and template permalink drifted apart) -> dead nav link.
 *   2. A config/template referencing an asset path that doesn't exist on disk
 *      (e.g. after an asset rename) -> broken image.
 * Neither produces a build error on its own, so they're checked explicitly here.
 *
 * Run as the last step of `npm run build`. Exits non-zero on any failure so CI
 * fails loudly instead of deploying a broken site.
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PEOPLE } from "../lib/people.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");
const siteDir = path.join(root, "_site");
const leaguesDir = path.join(root, "src", "leagues");

const errors = [];

if (!existsSync(siteDir)) {
  console.error("[validate-build] _site/ does not exist - run the build first.");
  process.exit(1);
}

const configs = readdirSync(leaguesDir)
  .filter((f) => f.endsWith(".json"))
  .map((f) => JSON.parse(readFileSync(path.join(leaguesDir, f), "utf-8")));

// --- 1. Every tab in every league config must resolve to a generated page ---
for (const league of configs) {
  for (const tab of league.tabs) {
    const urlPath = tab.id === "dashboard" ? `${league.slug}/` : `${league.slug}/${tab.id}/`;
    const filePath = path.join(siteDir, urlPath, "index.html");
    if (!existsSync(filePath)) {
      errors.push(
        `Dead nav link: "${league.slug}" tab "${tab.label}" (id "${tab.id}") points at /${urlPath} but no page was generated there. ` +
          `Check that the section template's permalink matches the tab id.`
      );
    }
  }
}

// --- 2. Every /assets/... path referenced in a league config must exist ------
for (const league of configs) {
  const referenced = new Set();
  for (const info of Object.values(league.managerInfoMap || {})) {
    if (info.avatar?.startsWith("/assets/")) referenced.add(info.avatar);
  }
  for (const images of Object.values(league.punishmentGalleries || {})) {
    for (const img of images) if (img.startsWith("/assets/")) referenced.add(img);
  }
  for (const ref of referenced) {
    if (!existsSync(path.join(siteDir, ref))) {
      errors.push(`Missing asset: "${league.slug}" references ${ref} but no such file exists in _site${ref}.`);
    }
  }
}

// --- 2b. Every ledger entry must resolve to a person -------------------------
// The Earnings tab sums money across leagues by joining each hand-entered
// ledger to lib/people.js. A name that doesn't resolve isn't an error at build
// time - that manager silently vanishes from the chart - and a co-owned
// franchise whose shares don't total 1 silently mints or destroys money. Both
// are cheap to check and impossible to spot by eye on a 16-line chart.
{
  const shareTotals = {};
  for (const league of configs) {
    const ledger = league.earnings?.ledger;
    if (!ledger) continue;

    const claimed = new Map();
    for (const person of Object.values(PEOPLE)) {
      const identity = person.identities?.[league.slug];
      if (!identity) continue;
      const name = typeof identity === "string" ? identity : identity.name;
      const share = typeof identity === "string" ? 1 : identity.share ?? 1;
      claimed.set(name, (claimed.get(name) || 0) + share);
      if (!(name in ledger)) {
        errors.push(
          `people.js maps "${person.name}" to "${name}" in "${league.slug}", but that league's ledger has no such entry.`
        );
      }
    }

    for (const name of Object.keys(ledger)) {
      if (!claimed.has(name)) {
        errors.push(
          `"${league.slug}" ledger entry "${name}" matches nobody in lib/people.js, so their money would be dropped from the Earnings chart.`
        );
      }
    }
    for (const [name, total] of claimed) {
      if (Math.abs(total - 1) > 1e-9) {
        shareTotals[`${league.slug}:${name}`] = total;
      }
    }
  }
  for (const [key, total] of Object.entries(shareTotals)) {
    errors.push(`Ownership shares for "${key}" sum to ${total}, not 1 — combined earnings would be wrong.`);
  }
}

// --- 3. Core pages that must always exist -----------------------------------
const requiredPages = ["index.html", ...configs.map((l) => path.join(l.slug, "index.html"))];
for (const page of requiredPages) {
  if (!existsSync(path.join(siteDir, page))) errors.push(`Missing required page: _site/${page}`);
}

// --- 4. Optional AP Poll snapshot artifacts ----------------------------------
for (const league of configs) {
  const mappings = Object.entries(league.pollTeamRosterMap || {});
  if (mappings.length === 0) continue;

  const teamIds = mappings.map(([teamId]) => teamId);
  const rosterIds = mappings.map(([, rosterId]) => Number(rosterId));
  if (new Set(teamIds).size !== teamIds.length) {
    errors.push(`Poll snapshot mapping for "${league.slug}" must contain unique team ids.`);
  }
  if (rosterIds.some((id) => !Number.isInteger(id) || id < 1) || new Set(rosterIds).size !== rosterIds.length) {
    errors.push(`Poll snapshot mapping for "${league.slug}" must contain unique positive roster ids.`);
  }

  const sourcePath = path.join(leaguesDir, league.slug, "data", "poll-snapshot.json");
  const builtPath = path.join(siteDir, "leagues", league.slug, "data", "poll-snapshot.json");
  if (!existsSync(sourcePath)) {
    if (!process.env.ALLOW_EMPTY_LEAGUE_DATA) {
      errors.push(`No AP Poll snapshot generated for "${league.slug}" (${sourcePath} missing).`);
    }
    continue;
  }
  if (!existsSync(builtPath)) {
    errors.push(`AP Poll snapshot for "${league.slug}" was not copied into _site/leagues/${league.slug}/data/.`);
  }

  let snapshot;
  try {
    snapshot = JSON.parse(readFileSync(sourcePath, "utf-8"));
  } catch (err) {
    errors.push(`AP Poll snapshot for "${league.slug}" is not valid JSON: ${err.message}`);
    continue;
  }

  const allowedStatuses = new Set(["ready", "projections_unavailable", "roster_unavailable"]);
  if (snapshot.schemaVersion !== 1 || !allowedStatuses.has(snapshot.status)) {
    errors.push(`AP Poll snapshot for "${league.slug}" has an unsupported schema version or status.`);
  }
  if (String(snapshot.leagueId) !== String(league.currentLeagueId)) {
    errors.push(`AP Poll snapshot for "${league.slug}" does not match currentLeagueId ${league.currentLeagueId}.`);
  }
  if (!snapshot.season || !Number.isFinite(Date.parse(snapshot.generatedAt))) {
    errors.push(`AP Poll snapshot for "${league.slug}" is missing a valid season or generatedAt timestamp.`);
  }

  if (snapshot.status !== "ready") {
    console.warn(`[validate-build] AP Poll snapshot for "${league.slug}" is ${snapshot.status}; fallback UI will be deployed.`);
    continue;
  }

  const snapshotTeamIds = Object.keys(snapshot.teams || {});
  if (snapshotTeamIds.length !== teamIds.length || teamIds.some((teamId) => !snapshotTeamIds.includes(teamId))) {
    errors.push(`AP Poll snapshot for "${league.slug}" does not cover every configured poll team id.`);
  }

  for (const [teamId, expectedRosterId] of mappings) {
    const team = snapshot.teams?.[teamId];
    if (!team) continue;
    if (Number(team.rosterId) !== Number(expectedRosterId)) {
      errors.push(`AP Poll snapshot team "${teamId}" does not match configured roster ${expectedRosterId}.`);
    }
    if (team.status !== "ready") {
      console.warn(`[validate-build] AP Poll snapshot team "${teamId}" is ${team.status}; its fallback UI will be used.`);
      continue;
    }
    const players = Array.isArray(team.players) ? team.players : [];
    const playerIds = players.map((player) => String(player.playerId || ""));
    const playerIsInvalid = players.some((player) =>
      !player.playerId
      || !player.name
      || !player.position
      || !player.nflTeam
      || !Number.isFinite(player.projectedPoints)
    );
    if (players.length !== 5 || new Set(playerIds).size !== 5 || playerIsInvalid) {
      errors.push(`AP Poll snapshot team "${teamId}" must contain five valid, unique projected players.`);
    }
  }
}

// --- 5. Data sanity: don't ship a live site full of empty states -------------
// The historical/current split keys off Sleeper's `league.status === 'complete'`,
// which has never been verified against real API responses. If that assumption
// is wrong, every league silently produces zero frozen seasons and the whole
// site deploys as "No completed seasons yet". Fail loudly instead.
// Set ALLOW_EMPTY_LEAGUE_DATA=1 to bypass (e.g. a genuinely brand-new league,
// or a structure-only preview build with no fetch step).
if (!process.env.ALLOW_EMPTY_LEAGUE_DATA) {
  for (const league of configs) {
    if (league.format === "pickem") {
      const archivePath = path.join(leaguesDir, league.slug, "archive.json");
      const seasons = existsSync(archivePath) ? JSON.parse(readFileSync(archivePath, "utf-8")) : [];
      if (!seasons.length) {
        errors.push(`No saved Pick’em seasons for "${league.slug}". Run npm run archive:pickem.`);
      }
      for (const season of seasons) {
        for (const entry of season.entries) {
          for (const [week, correct] of Object.entries(entry.weekly)) {
            const games = season.gamesByWeek?.[week];
            if (!Number.isInteger(games) || games < 1 || !Number.isInteger(correct) || correct < 0 || correct > games) {
              errors.push(`Invalid Pick’em score or slate for ${season.year} Week ${week}, entry ${entry.rosterId}.`);
            }
          }
        }
      }
      continue;
    }
    const histPath = path.join(leaguesDir, league.slug, "data", "historical.json");
    if (!existsSync(histPath)) {
      errors.push(
        `No data fetched for "${league.slug}" (${histPath} missing). Did the fetch-data step run?`
      );
      continue;
    }
    const seasons = JSON.parse(readFileSync(histPath, "utf-8"));
    if (seasons.length === 0) {
      errors.push(
        `"${league.slug}" froze 0 historical seasons - the site would deploy with empty standings/records. ` +
          `Most likely the 'league.status === "complete"' freeze condition in data-build/fetch-sleeper.js ` +
          `doesn't match what Sleeper actually returns; check the fetch step's logs for the per-season status values.`
      );
    }
  }
}

if (errors.length > 0) {
  console.error(`\n[validate-build] FAILED with ${errors.length} problem(s):\n`);
  for (const e of errors) console.error(`  - ${e}`);
  console.error("");
  process.exit(1);
}

const seasonCounts = configs
  .map((l) => {
    const file = l.format === "pickem" ? "archive.json" : "data/historical.json";
    const p = path.join(leaguesDir, l.slug, file);
    const n = existsSync(p) ? JSON.parse(readFileSync(p, "utf-8")).length : 0;
    return `${l.slug}=${n}`;
  })
  .join(" ");

console.log(
  `[validate-build] OK - ${configs.length} league(s), ` +
    `${configs.reduce((n, l) => n + l.tabs.length, 0)} nav links, all assets resolve. ` +
    `Saved seasons: ${seasonCounts}`
);
