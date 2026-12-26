// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { settingsScreen } from "../src/screens/settings";
import { SETTINGS_TABS } from "../src/screens/settings_tabs";
import { cssFiles, declarations, repoRoot } from "./css_rules";

vi.mock("../src/platform.js", async (original) => ({ ...(await original<object>()), openExternal: vi.fn(), localFs: () => null, inTauri: () => false }));

const tick = () => new Promise((r) => setTimeout(r, 0));

// Splits a selector list at its top-level commas, leaving :is(a, b) whole.
function selectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0, part = "";
  for (const c of list) {
    if (c === "(") depth++;
    if (c === ")") depth--;
    if (c === "," && depth === 0) { out.push(part.trim()); part = ""; } else part += c;
  }
  return [...out, part.trim()].filter(Boolean);
}

// The last compound selector, the element the rule styles.
const subject = (selector: string) => {
  let depth = 0, at = 0;
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0 && /[\s>+~]/.test(c)) at = i + 1;
  }
  return selector.slice(at);
};

const ROW = /\.row(?![\w-])/;
const drawsLine = (declaration: string) => {
  const m = /^border(?:-(top|bottom|block|block-start|block-end))?\s*:(.*)$/is.exec(declaration);
  return !!m && !/^\s*(0|none)(px)?\s*$/i.test(m[2]) && /\b(solid|dashed|dotted|double)\b/.test(m[2]);
};

describe("settings rows", () => {
  // The separator rule: a line only between two rows of a group, drawn on
  // the second, so no group ends or starts with one and an empty state or
  // an add button gets none.
  it("draw a line only between two rows", () => {
    const files = cssFiles(join(repoRoot, "clients/app/src/styles"));
    const offending = files.flatMap((file) => declarations(readFileSync(file, "utf8"))
      .filter(({ declaration }) => drawsLine(declaration))
      .flatMap(({ selector, declaration }) => selectors(selector)
        .filter((s) => /\.settings\b/.test(s) && ROW.test(subject(s)))
        .filter((s) => !(/\.(?:row|agent)[^+~]*\+\s*[^+~\s]*\.row/.test(s) && /^border-top\s*:/.test(declaration)))
        .map((s) => `${file.slice(repoRoot.length)}: ${s} { ${declaration} }`)));
    expect(offending).toEqual([]);
  });

  // The browser's own select arrow differs from the time zone picker's
  // chevron, so a select drops it and draws the picker's.
  it("draw selects without the browser's arrow, like the time zone picker", () => {
    const rules = cssFiles(join(repoRoot, "clients/app/src/styles")).flatMap((file) => declarations(readFileSync(file, "utf8")));
    // One app-wide rule draws every single-line select, Settings included.
    const selectRule = rules.filter(({ selector }) => selectors(selector).some((s) => /^(?:\.settings )?select\b/.test(s.trim())));
    expect(selectRule.some(({ declaration }) => /^appearance\s*:\s*none$/.test(declaration))).toBe(true);
    expect(selectRule.some(({ declaration }) => /^background-image\s*:/.test(declaration))).toBe(true);
  });

  it("never repeat the section's title as its first group's heading", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const el = settingsScreen(store).el;
    document.body.append(el);
    await tick();
    const repeated: string[] = [];
    for (const tab of SETTINGS_TABS) {
      [...el.querySelectorAll<HTMLElement>("[role=tab]")].find((t) => t.textContent === tab)!.click();
      await tick();
      await tick();
      const first = el.querySelector(".settings-panel > .settings-title ~ .group, .settings-panel > .settings-title ~ * .group");
      const heading = first?.querySelector(":scope > h2")?.textContent;
      if (heading === tab) repeated.push(tab);
    }
    el.remove();
    expect(repeated).toEqual([]);
  });

  // A narrow pane wraps a row whose hint is long. A number field then fell
  // on a line of its own under the hint, unlike the rows around it.
  it("keep a number field on its label's line in a narrow pane", async () => {
    // The narrow-pane rules that set flex-wrap, in source order: the last
    // one that matches a row wins, as each later rule is also as specific.
    // declarations() blanks quoted values, so any tile size stands in.
    const narrow = cssFiles(join(repoRoot, "clients/app/src/styles"))
      .flatMap((file) => declarations(readFileSync(file, "utf8")))
      .filter(({ selector, declaration }) => !selector.startsWith("@") && selector.includes("[data-tile=") && /^flex-wrap\s*:/.test(declaration))
      .flatMap(({ selector, declaration }) => selectors(selector.replaceAll('[data-tile=""]', "[data-tile]")).map((s) => ({ s, nowrap: /nowrap/.test(declaration) })));
    const wraps = (row: Element) => narrow.filter(({ s }) => row.matches(s)).at(-1)?.nowrap === false;
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const pane = document.createElement("div");
    pane.dataset.tile = "compact";
    const el = settingsScreen(store).el;
    pane.append(el);
    document.body.append(pane);
    await tick();
    const wrapped: string[] = [];
    let checked = 0;
    for (const tab of SETTINGS_TABS) {
      [...el.querySelectorAll<HTMLElement>("[role=tab]")].find((t) => t.textContent === tab)!.click();
      await tick();
      await tick();
      for (const row of el.querySelectorAll<HTMLElement>(".row:not(.block)")) {
        if (![...row.children].some((c) => c.matches(".unit"))) continue;
        checked++;
        if (wraps(row)) wrapped.push(`${tab}: ${row.querySelector("label")?.textContent}`);
      }
    }
    pane.remove();
    expect(checked).toBeGreaterThan(0);
    expect(wrapped).toEqual([]);
  });

  it("underline every link inside running text, so it reads as a link without its colour", async () => {
    const underlined = cssFiles(join(repoRoot, "clients/app/src/styles"))
      .flatMap((file) => declarations(readFileSync(file, "utf8")))
      .filter(({ declaration }) => /^text-decoration\s*:\s*underline\b/.test(declaration))
      .flatMap(({ selector }) => selectors(selector))
      // A pseudo-element selector such as ::highlight() never matches an
      // element, and jsdom's matches() throws on it.
      .filter((s) => !/:hover|:focus|::/.test(s));
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const el = settingsScreen(store).el;
    document.body.append(el);
    await tick();
    const bare: string[] = [];
    let checked = 0;
    for (const tab of SETTINGS_TABS) {
      [...el.querySelectorAll<HTMLElement>("[role=tab]")].find((t) => t.textContent === tab)!.click();
      await tick();
      await tick();
      for (const a of el.querySelectorAll<HTMLAnchorElement>(":is(p, .hint, .group-hint) a")) {
        checked++;
        if (!underlined.some((s) => a.matches(s))) bare.push(`${tab}: ${a.textContent}`);
      }
    }
    el.remove();
    expect(checked).toBeGreaterThan(0);
    expect(bare).toEqual([]);
  });
});
