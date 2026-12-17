// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { motionOff, onDisplayChange, saveBoldText, saveEink, saveMotionOff } from "../src/eink";
import { contrast, themeLook } from "../src/theme";

afterEach(() => {
  saveEink(false);
  saveMotionOff(false);
  saveBoldText(false);
  vi.unstubAllGlobals();
});

const prefs = { theme: "dark", accent: "rose", theme_tokens: { dark: { bg: "#101010" } }, theme_style: "spotify", custom_css: "body { color: red }" };

// The custom properties the e-ink sheet sets on the root.
function einkTokens(): Record<string, string> {
  const css = themeLook(prefs).sheets.find(([id]) => id === "eink-css")![1];
  const root = css.slice(css.indexOf(":root[data-eink=\"on\"][data-theme] {"), css.indexOf("}"));
  return Object.fromEntries([...root.matchAll(/--([\w-]+): (#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]]));
}

describe("the e-ink look", () => {
  it("keeps the synced theme when off", () => {
    const { dataset, sheets } = themeLook(prefs);
    expect(dataset).toMatchObject({ theme: "dark", accent: "rose", eink: "off", motion: "on", bold: "off" });
    expect(sheets.map(([id]) => id)).toEqual(["theme-tokens", "preset-css", "eink-css", "custom-css"]);
    expect(sheets[0][1]).toContain("--bg: #101010");
    expect(sheets[1][1]).not.toBe("");
    expect(sheets[2][1]).toBe("");
  });

  it("replaces the synced scheme, tokens and preset CSS on this device, and keeps custom CSS last", () => {
    saveEink(true);
    expect(localStorage.getItem("aquamarine.eink-look")).toBe("eink");
    const { dataset, sheets } = themeLook(prefs);
    expect(dataset).toMatchObject({ theme: "light", eink: "on" });
    expect(sheets.map(([, css]) => css === "")).toEqual([true, true, false, false]);
    expect(sheets[3][1]).toBe("body { color: red }");
  });

  it("uses only the panel's 16 grey levels, with WCAG AA contrast", () => {
    saveEink(true);
    const tokens = einkTokens();
    expect(Object.keys(tokens).length).toBeGreaterThan(20);
    for (const [name, value] of Object.entries(tokens)) expect([name, /^#([0-9a-f])\1{5}$/.test(value)]).toEqual([name, true]);
    for (const text of ["ink", "ink-2", "ink-3", "link", "accent-text", "danger", "ok", "warn"]) {
      for (const ground of ["bg", "surface", "surface-2", "danger-bg", "ok-bg", "warn-bg"]) expect([text, ground, contrast(tokens[text], tokens[ground]) >= 4.5]).toEqual([text, ground, true]);
    }
    expect(contrast(tokens["accent-ink"], tokens.accent)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens["danger-ink"], tokens.danger)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(tokens["line-strong"], tokens.bg)).toBeGreaterThanOrEqual(3);
    expect(contrast(tokens.focus, tokens.bg)).toBeGreaterThanOrEqual(3);
  });

  // A tap on the panel needs about 9 mm, 53 CSS px at a device pixel ratio
  // of 2, and text under 15 px is hard to read on it.
  it("makes every button and row at least 52px high and text at least 15px", () => {
    saveEink(true);
    const css = themeLook(prefs).sheets.find(([id]) => id === "eink-css")![1];
    const root = css.slice(css.indexOf(":root[data-eink=\"on\"][data-theme] {"), css.indexOf("}"));
    const px = (name: string) => Number(new RegExp(`--${name}: (\\d+)px`).exec(root)?.[1]);
    expect(["btn-h", "btn-h-sm", "btn-h-lg", "row"].map((n) => [n, px(n) >= 52])).toEqual(["btn-h", "btn-h-sm", "btn-h-lg", "row"].map((n) => [n, true]));
    expect(["text-2xs", "text-xs", "text-sm", "text-base"].map((n) => [n, px(n) >= 15])).toEqual(["text-2xs", "text-xs", "text-sm", "text-base"].map((n) => [n, true]));
    expect(css).toMatch(/\.icon-btn \{ min-width: (5[2-9]|[6-9]\d)px !important; min-height: (5[2-9]|[6-9]\d)px !important; \}/);
  });

  it("tells listeners about a change, once, and not about a save that changes nothing", () => {
    const heard = vi.fn();
    const stop = onDisplayChange(heard);
    saveEink(true);
    saveEink(true);
    saveMotionOff(false);
    stop();
    saveEink(false);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("adds bold text on its own", () => {
    saveBoldText(true);
    const { dataset, sheets } = themeLook(prefs);
    expect(dataset).toMatchObject({ eink: "off", bold: "on" });
    expect(sheets[2][1]).toContain(':root[data-bold="on"] body { font-weight: 500; }');
  });
});

describe("motion", () => {
  const reduce = (matches: boolean) => vi.stubGlobal("matchMedia", (q: string) => ({ matches: matches && q.includes("reduce") }));

  it.each([
    [false, false, false],
    [true, false, true],
    [false, true, true]
  ])("setting off %s, system asks for less %s: off %s", (setting, system, off) => {
    reduce(system);
    saveMotionOff(setting);
    expect(motionOff()).toBe(off);
    expect(themeLook({}).dataset.motion).toBe(setting ? "off" : "on");
  });
});
