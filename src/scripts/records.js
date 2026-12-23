// Records tab: redraws the ten lists with the live current season folded in.
import { recordListMarkup } from "../../lib/records-markup.js";
import { loadLiveAggregate, readJson, showLiveNote } from "./live-season.mjs";

document.addEventListener("DOMContentLoaded", async () => {
  const league = readJson("live-league-config");
  const live = league && (await loadLiveAggregate(league));
  if (!live) return;

  for (const list of document.querySelectorAll("[data-record-list]")) {
    list.innerHTML = recordListMarkup(live.aggregate, list.dataset.recordList);
  }
  showLiveNote(live.season.regularSeasonComplete === false
    ? " Season-long lists add it when the regular season ends."
    : "");
});
