// Shared by the tabs that redraw server-rendered markup once the live current
// season is available (records.js, legends.js, faab.js).
import { getCurrentSeasonData } from "./sleeper-client.js";
import { mergeAggregates } from "./merge.js";

export function readJson(id) {
  try {
    return JSON.parse(document.getElementById(id).textContent);
  } catch {
    return null;
  }
}

export function showLiveNote(extra = "") {
  const note = document.getElementById("live-season-note");
  if (!note) return;
  note.append(extra);
  note.classList.remove("hidden");
}

/** The frozen aggregate with the live season on top, or null if there is nothing live to add. */
export async function loadLiveAggregate(league, options) {
  let frozen;
  try {
    frozen = await fetch(`/leagues/${league.slug}/data/aggregates.json`).then((r) => r.json());
  } catch {
    return null; // Leave the server-rendered page as-is.
  }
  const season = await getCurrentSeasonData(league);
  const aggregate = mergeAggregates(frozen, season, options);
  return aggregate === frozen ? null : { aggregate, season };
}
