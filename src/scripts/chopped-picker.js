for (const picker of document.querySelectorAll("[data-chopped-picker]")) {
  const select = picker.querySelector("select");
  const panels = picker.querySelectorAll("[data-chopped-panel]");
  select.addEventListener("change", () => {
    for (const panel of panels) {
      panel.hidden = panel.dataset.choppedPanel !== select.value;
    }
  });
}

function bindPanelButtons(picker, buttonSelector, panelSelector, scrollOnMobile = false) {
  const buttons = picker.querySelectorAll(buttonSelector);
  const panels = picker.querySelectorAll(panelSelector);
  for (const button of buttons) {
    button.addEventListener("click", () => {
      const targetId = button.getAttribute("aria-controls");
      for (const option of buttons) {
        option.setAttribute("aria-pressed", String(option === button));
      }
      for (const panel of panels) {
        panel.hidden = panel.id !== targetId;
      }
      if (scrollOnMobile && window.matchMedia("(max-width: 767px)").matches) {
        document.getElementById(targetId).scrollIntoView({ block: "start" });
      }
    });
  }
}

for (const picker of document.querySelectorAll("[data-chopped-teams]")) {
  bindPanelButtons(picker, "[data-chopped-manager]", "[data-chopped-team-panel]");
}

for (const faab of document.querySelectorAll("[data-chop-faab]")) {
  bindPanelButtons(faab, "[data-chop-view]", "[data-chop-view-panel]");
  bindPanelButtons(faab, "[data-chop-manager]", "[data-chop-ledger]", true);
}

for (const auction of document.querySelectorAll("[data-chop-auction]")) {
  const filter = auction.querySelector("[data-contested-only]");
  const weeks = auction.querySelectorAll("[data-chopped-panel]");
  const filterClaims = () => {
    for (const week of weeks) {
      let visible = 0;
      for (const claim of week.querySelectorAll("[data-auction-claim]")) {
        claim.hidden = filter.checked && Number(claim.dataset.bidCount) < 2;
        if (!claim.hidden) visible++;
      }
      week.querySelector("[data-auction-empty]").hidden = visible > 0;
    }
  };
  filter.addEventListener("change", filterClaims);
  filterClaims();
}
