// FAAB History tab: model and markup. Shared by .eleventy.js (every completed
// season) and src/scripts/faab.js (the live season added on top), so the two
// renders cannot drift.

import { esc } from "./rankings-markup.js";

const TOP_BIDS = 15;

/** Add one SeasonData to a view. Seasons must be added oldest first. */
export function addFaabSeason(view, season) {
  const names = { ...view.names };
  for (const m of Object.values(season.managers)) names[m.userId] = m.displayName;

  const totals = { ...view.totals };
  for (const bid of season.faabBids || []) totals[bid.managerId] = (totals[bid.managerId] || 0) + bid.amount;

  const bids = (season.faabBids || []).map((bid) => ({
    ...bid,
    season: season.season,
    managerName: season.managers[bid.managerId]?.displayName || "Unknown",
  }));
  return {
    throughSeason: season.season,
    names,
    totals,
    topBids: [...view.topBids, ...bids].sort((a, b) => b.amount - a.amount).slice(0, TOP_BIDS),
  };
}

export function buildFaabView(historical) {
  return (historical || []).reduce(addFaabSeason, { throughSeason: null, names: {}, totals: {}, topBids: [] });
}

export function faabBidsMarkup(view) {
  return view.topBids
    .map(
      (bid) => `<tr>
  <td class="px-4 py-2 pos-${esc(bid.position || "NA")}">${esc(bid.position)}</td>
  <td class="px-4 py-2 font-semibold pos-${esc(bid.position || "NA")}">${esc(bid.player)}</td>
  <td class="px-4 py-2">${esc(bid.managerName)}</td>
  <td class="px-4 py-2 font-semibold text-accent-500">$${esc(bid.amount)}</td>
  <td class="px-4 py-2 text-text-secondary">${esc(bid.season)}</td>
</tr>`
    )
    .join("");
}

/** Five all-time spenders: the biggest, or the most frugal. */
export function faabTotalsMarkup(view, frugal = false) {
  const ranked = Object.entries(view.totals).sort((a, b) => b[1] - a[1]);
  if (frugal) ranked.reverse();
  return ranked
    .slice(0, 5)
    .map(
      ([id, total]) =>
        `<div class="flex justify-between"><span>${esc(view.names[id] || "Unknown")}</span><span class="font-semibold">$${total}</span></div>`
    )
    .join("");
}
