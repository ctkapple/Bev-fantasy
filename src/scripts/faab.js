// FAAB History tab: adds the live current season's winning bids.
import { addFaabSeason, faabBidsMarkup, faabTotalsMarkup } from "../../lib/faab.js";
import { getCurrentSeasonData } from "./sleeper-client.js";
import { readJson, showLiveNote } from "./live-season.mjs";

document.addEventListener("DOMContentLoaded", async () => {
  const league = readJson("live-league-config");
  const frozen = readJson("faab-view");
  if (!league || !frozen) return;

  const season = await getCurrentSeasonData(league);
  if (!season || Number(season.season) <= Number(frozen.throughSeason)) return;

  const view = addFaabSeason(frozen, season);
  document.querySelector("[data-faab-bids]").innerHTML = faabBidsMarkup(view);
  document.querySelector("[data-faab-ballers]").innerHTML = faabTotalsMarkup(view);
  document.querySelector("[data-faab-frugal]").innerHTML = faabTotalsMarkup(view, true);
  showLiveNote();
});
