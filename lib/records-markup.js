// Row markup for the Records and Legends tabs.
//
// In JS rather than Nunjucks for the same reason as rankings-markup.js: the
// live current season redraws these lists in the browser, and one function
// called by both .eleventy.js and src/scripts/records.js / legends.js means the
// two renders cannot drift. The page templates still own the cards and headings.

import { esc } from "./rankings-markup.js";
import { ICON_CROWN } from "../src/scripts/icons.js";

const EMPTY = '<p class="text-sm text-text-muted text-center py-4">Not enough data yet.</p>';
const ROW = "py-2.5 border-b border-border last:border-b-0 hover:bg-surface-hover/60 -mx-4 px-4 rounded-md transition-colors";
const EXPAND = 'onclick="window.expandAvatar && window.expandAvatar(this.src)"';

const points = (value) => (typeof value === "number" ? value.toFixed(2) : esc(value));
const weekOf = (r) => `${r.year}, Wk ${r.week}`;

/** Avatar + name + context on the left, big value on the right. */
export function recordRow(manager, value, context, reigningId) {
  const crown = manager.userId === reigningId ? ` <span title="Reigning Champ">${ICON_CROWN}</span>` : "";
  return `<div class="record-row">
  <div class="flex items-center gap-3 min-w-0">
    <img src="${esc(manager.avatar)}" alt="${esc(manager.displayName)}"
      class="w-9 h-9 rounded-full object-cover flex-shrink-0 border-2 border-accent-500 cursor-pointer hover:scale-110 transition-transform"
      ${EXPAND}>
    <div class="min-w-0">
      <p class="text-sm font-semibold truncate">${esc(manager.displayName)}${crown}</p>
      <p class="text-xs text-text-secondary">${esc(context)}</p>
    </div>
  </div>
  <span class="font-bold text-lg ml-2">${esc(value)}</span>
</div>`;
}

function matchupRow(m1, m2, match, label, value) {
  const face = (m) =>
    `<img src="${esc(m.avatar)}" alt="" class="w-6 h-6 rounded-full object-cover border-2 border-accent-500 cursor-pointer hover:scale-110 transition-transform" ${EXPAND}>`;
  return `<div class="${ROW}">
  <div class="flex items-center text-sm mb-1">
    <div class="flex items-center gap-2 flex-1 min-w-0">
      ${face(m1)}
      <span class="font-semibold truncate">${esc(m1.displayName)}</span>
    </div>
    <span class="text-xs text-text-secondary px-2">vs</span>
    <div class="flex items-center gap-2 flex-1 min-w-0 justify-end">
      <span class="font-semibold truncate text-right">${esc(m2.displayName)}</span>
      ${face(m2)}
    </div>
  </div>
  <div class="text-center">
    <p class="font-bold text-lg">${points(match.score1)} – ${points(match.score2)}</p>
    <p class="text-xs text-text-secondary">${esc(match.season)}, Wk ${esc(match.week)} (${label}: <span class="font-semibold text-text-primary">${points(value)}</span>)</p>
  </div>
</div>`;
}

function playerRow(p, managerName) {
  return `<div class="${ROW}">
  <div class="flex items-center justify-between">
    <div class="min-w-0">
      <p class="font-semibold truncate pos-${esc(p.position || "NA")}">${esc(p.name)} <span class="text-sm font-normal text-text-secondary">(${esc(p.position)}, ${esc(p.team || "FA")})</span></p>
      <p class="text-xs text-text-secondary truncate mt-1">for ${esc(managerName)} in ${esc(weekOf(p))}</p>
    </div>
    <span class="font-bold text-lg ml-2">${points(p.score)}</span>
  </div>
</div>`;
}

const managerRow = (value, context) => (r, managers, champ) =>
  managers[r.managerId] ? recordRow(managers[r.managerId], value(r), context(r), champ) : "";
const gameRow = (label, value) => (m, managers) =>
  managers[m.manager1Id] && managers[m.manager2Id]
    ? matchupRow(managers[m.manager1Id], managers[m.manager2Id], m, label, value(m))
    : "";

const seasonScore = managerRow((r) => points(r.score), (r) => r.year);
const weekScore = managerRow((r) => points(r.score), weekOf);
const seasonRecord = managerRow((r) => r.record, (r) => r.year);
const margin = gameRow("Margin", (m) => m.margin);

// Keyed by AggregateData.records field name.
const ROWS = {
  topSeasonScores: seasonScore,
  lowestSeasonScores: seasonScore,
  topWeeklyScores: weekScore,
  lowestWeeklyScores: weekScore,
  topSeasonRecords: seasonRecord,
  bottomSeasonRecords: seasonRecord,
  biggestBlowouts: margin,
  closestGames: margin,
  biggestShootouts: gameRow("Total", (m) => m.totalScore),
  topPlayerScores: (p, managers) => playerRow(p, managers[p.managerId]?.displayName || "Unknown"),
};

/** One Records-tab list, e.g. recordListMarkup(aggregate, "topWeeklyScores"). */
export function recordListMarkup(aggregate, key) {
  const { records, managers, reigningChampionId } = aggregate;
  return records[key].map((r) => ROWS[key](r, managers, reigningChampionId)).join("") || EMPTY;
}

// Keyed by AggregateData.legacies field name.
const LEGACIES = {
  ringChasers: {
    label: "APPEARANCES",
    count: (p) => p.appearances,
    line: (h, who) => `${h.season} on ${who}'s team (${h.isWinner ? "Won" : "Lost"})`,
    empty: "Not enough data yet.",
  },
  loyaltyClub: {
    label: "TIMES KEPT",
    count: (p) => p.count,
    line: (h, who) => `Kept by ${who} for ${h.season}`,
    empty: "Not enough multi-season data yet.",
  },
};

/** One Legends-tab list: big count, player, and the full per-season history. */
export function legacyListMarkup(aggregate, key) {
  const kind = LEGACIES[key];
  const cards = aggregate.legacies[key].map((p) => {
    const lines = p.history
      .map((h) => kind.line(h, aggregate.managers[h.managerId]?.displayName || "Unknown"))
      .map((line) => `<li class="text-xs text-text-secondary">${esc(line)}</li>`)
      .join("");
    return `<div class="flex items-center bg-bg/50 p-4 rounded-lg border border-border mb-3">
  <div class="flex flex-col items-center justify-center w-20 flex-shrink-0">
    <span class="text-5xl font-extrabold text-accent-500">${kind.count(p)}</span>
    <span class="text-xs text-text-secondary -mt-1">${kind.label}</span>
  </div>
  <div class="border-l border-border pl-4 ml-4 flex-grow min-w-0">
    <h4 class="font-bold text-lg">${esc(p.name)} <span class="text-base font-normal text-text-secondary">(${esc(p.position)})</span></h4>
    <ul class="list-disc list-inside mt-1 space-y-1">${lines}</ul>
  </div>
</div>`;
  });
  return cards.join("") || `<p class="text-sm text-text-secondary">${kind.empty}</p>`;
}
