// The rail against the markup that ships. Each half can be right on its own and
// still not meet: a tab whose panel id the rail never matched opened an empty rail.

import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type RailTab, isRailTab } from "../src/ui/panes";
import { Rail } from "../src/ui/rail";

// The harness keeps its own copy of the page, so it can fall behind the app.
describe.each(["app.html", "dev-harness.html"])("the rail in %s", (file) => {
  let el: HTMLElement;
  const onSelect = vi.fn<(tab: RailTab) => void>();

  beforeEach(() => {
    const page = new DOMParser().parseFromString(readFileSync(file, "utf8"), "text/html");
    const found = page.querySelector<HTMLElement>("#rail");
    if (!found) throw new Error(`no #rail in ${file}`);
    el = found;
    onSelect.mockClear();
  });

  it.each<RailTab>(["outline", "history", "search"])("shows one panel for %s: its own", (tab) => {
    new Rail(el, { onSelect }).setActive(tab);
    const button = el.querySelector(`.rail-tab[data-tab="${tab}"]`);
    const shown = [...el.querySelectorAll<HTMLElement>(".rail-panel")].filter((p) => !p.hidden);
    expect(shown.map((p) => p.id)).toEqual([button?.getAttribute("aria-controls")]);
  });

  it("selects the tab that is clicked", () => {
    new Rail(el, { onSelect });
    const tabs = [...el.querySelectorAll<HTMLButtonElement>(".rail-tab")];
    for (const tab of tabs) tab.click();
    expect(onSelect.mock.calls.map(([tab]) => tab)).toEqual(tabs.map((t) => t.dataset.tab));
    expect(tabs.every((t) => isRailTab(t.dataset.tab))).toBe(true);
  });
});
