// Legends tab: redraws both lists with the live current season folded in.
import { legacyListMarkup } from "../../lib/records-markup.js";
import { loadLiveAggregate, readJson, showLiveNote } from "./live-season.mjs";

document.addEventListener("DOMContentLoaded", async () => {
  const league = readJson("live-league-config");
  // The aggregate only keeps the top 10 of each list, so the page ships the
  // full tallies: a player outside the top 10 can still climb into it.
  const legacies = readJson("legacy-tallies");
  const live = league && legacies && (await loadLiveAggregate(league, { legacies }));
  if (!live) return;

  for (const list of document.querySelectorAll("[data-legacy-list]")) {
    list.innerHTML = legacyListMarkup(live.aggregate, list.dataset.legacyList);
  }
  showLiveNote();
});
