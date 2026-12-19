// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import {
  PRESETS, activeScheme, applyTheme, cleanSchemeTokens, contrast, cssProblem, declarations, exportTheme, importTheme, matchingPreset, presetCss, presetPrefs, snapshot, snapshotPrefs, tokenCss
} from "../src/theme";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { declarations as cssDeclarations, repoRoot } from "./css_rules";

const paper = PRESETS.find((p) => p.id === "paper")!;

describe("custom CSS check", () => {
  it.each([
    [".a { color: red; }\n.b:hover { }", null],
    ['.a::before { content: "}{"; } /* { */', null],
    [".a {\n  color: red;\n", "Line 1: { not closed with }"],
    [".a { }\n}", "Line 2: } with no { before it"],
    [".a { }\n\n/* note", "Line 3: comment not closed with */"],
    ["/* one\ntwo */\n.a {", "Line 3: { not closed with }"],
    ['.a { content: "x; }', 'Line 1: string not closed with "']
  ])("%j → %s", (css, problem) => {
    expect(cssProblem(css)).toBe(problem);
  });
});

describe("theme tokens", () => {
  it("keeps only known tokens with well-formed values", () => {
    const cleaned = cleanSchemeTokens({
      light: { bg: "#fff", accent: "oklch(60% 0.2 250)", radius: "8px", ink: "red; } body { display: none", surface: "rgb(1 2 3) url(https://example.test/x)", "ink-2": "image-set(\"x.png\" 1x)", bogus: "#000", line: "" },
      dark: {},
      sepia: { bg: "#000" }
    });
    expect(cleaned).toEqual({ light: { bg: "#fff", accent: "oklch(60% 0.2 250)", radius: "8px" } });
  });

  it("writes one block per scheme, with the system theme following the OS", () => {
    const css = tokenCss({ light: { bg: "#fff", accent: "#123456", radius: "8px" }, dark: { bg: "#000" } });
    expect(css).toContain(':root[data-theme="light"], :root[data-theme="system"] { --bg: #fff; --accent: #123456; --radius: 8px; --focus: #123456; --link: #123456; --accent-text: #123456; --accent-soft: color-mix(in srgb, #123456 18%, var(--bg)); --logo-bg: var(--accent); --logo-ink: var(--accent-ink); --radius-lg: calc(8px + 4px); }');
    expect(css).toContain(':root[data-theme="dark"] { --bg: #000; }');
    expect(css).toContain('@media (prefers-color-scheme: dark) { :root[data-theme="system"] { --bg: #000; } }');
    expect(tokenCss({})).toBe("");
  });

  it("puts the look on the document, with preset CSS between the tokens and custom CSS", () => {
    const prefs = { theme: "dark", accent: "rose", font: "mono", density: "compact", panels: "rounded", theme_tokens: { dark: { bg: "#101010" } }, theme_style: "spotify", custom_css: "body { color: red }" };
    applyTheme(document, prefs);
    applyTheme(document, { ...prefs, custom_css: "body { color: blue }" });
    const root = document.documentElement;
    expect([root.dataset.theme, root.dataset.accent, root.dataset.font, root.dataset.density, root.dataset.panels]).toEqual(["dark", "rose", "mono", "compact", "rounded"]);
    const sheets = [...document.head.querySelectorAll("style")];
    expect(sheets.map((s) => s.id)).toEqual(["theme-tokens", "preset-css", "eink-css", "custom-css"]);
    expect(sheets[0].textContent).toContain("--bg: #101010");
    expect(sheets[1].textContent).toContain(".app .side {");
    expect(sheets[2].textContent).toBe("");
    expect(sheets[3].textContent).toBe("body { color: blue }");

    applyTheme(document, { theme_style: "paper" });
    expect(root.dataset.theme).toBe("system");
    expect(document.getElementById("theme-tokens")!.textContent).toBe("");
    expect(document.getElementById("preset-css")!.textContent).toBe("");
  });

  it("resolves the system theme from the OS", () => {
    expect(activeScheme("light", () => true)).toBe("light");
    expect(activeScheme("system", () => true)).toBe("dark");
    expect(activeScheme("system", () => false)).toBe("light");
  });
});

describe("presets and theme files", () => {
  it("applies a preset to its own scheme and recognises it afterwards", () => {
    const prefs: Record<string, unknown> = { accent: "teal", ...presetPrefs(paper) };
    expect(prefs.theme).toBe("light");
    expect(prefs.theme_tokens).toEqual({ light: paper.tokens });
    expect(matchingPreset(prefs)?.id).toBe("paper");
    const reordered = Object.fromEntries(Object.entries(paper.tokens).reverse());
    expect(matchingPreset({ theme: "light", theme_tokens: { light: reordered } })?.id).toBe("paper");
    expect(matchingPreset({ ...prefs, theme_tokens: { light: { ...paper.tokens, bg: "#000" } } })).toBeNull();
    expect(matchingPreset({ theme: "system" })?.id).toBe("default");
    expect(matchingPreset({ theme: "dark" })?.id).toBe("default-dark");
  });

  it("switches preset CSS with the preset and leaves custom CSS alone", () => {
    const green = PRESETS.find((p) => p.id === "green-on-black")!;
    expect(presetPrefs(green)).toEqual({ theme: "dark", accent: "orange", theme_tokens: { dark: green.tokens }, theme_style: "green-on-black" });
    expect(presetPrefs(paper).theme_style).toBe("");
    expect(presetPrefs(paper)).not.toHaveProperty("custom_css");
  });

  it("measures contrast as WCAG defines it", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#ffffff", "#777777")).toBeCloseTo(4.48, 2);
  });

  // WCAG AA: 4.5:1 for text, 3:1 for borders. Muted text must still be
  // dimmer than body text by a visible step.
  it.each(PRESETS.filter((p) => p.tokens.bg))("keeps $name readable", (p) => {
    const t = p.tokens;
    const derived = Object.fromEntries([...declarations(t).matchAll(/--([\w-]+): ([^;]+);/g)].map((m) => [m[1], m[2]]));
    const fails: string[] = [];
    const check = (label: string, fg: string, bg: string, min: number) => {
      if (contrast(fg, bg) < min) fails.push(`${label} ${contrast(fg, bg).toFixed(2)}`);
    };
    for (const ground of ["bg", "surface", "surface-2"]) {
      for (const text of ["ink", "ink-2"]) check(`${text} on ${ground}`, t[text], t[ground], 4.5);
      for (const text of ["ink-3", "link", "danger", "ok", "warn"]) check(`${text} on ${ground}`, derived[text], t[ground], 4.5);
    }
    check("accent-ink on accent", t["accent-ink"], t.accent, 4.5);
    for (const ground of ["bg", "surface"]) check(`line-strong on ${ground}`, derived["line-strong"], t[ground], 3);
    if (contrast(t.ink, t.bg) < contrast(t["ink-2"], t.bg) * 1.25) fails.push("ink-2 too close to ink");
    expect(fails).toEqual([]);
  });

  // A change mark is a button whose only shape is its dot or ring
  // (editor/marks.ts markHue), so its hue needs 3:1 on the note's ground.
  it("draws change marks at 3:1 on the background, light, dark and dark by the system", () => {
    const css = readFileSync(join(repoRoot, "clients/app/src/styles/application.css"), "utf8");
    const rules = cssDeclarations(css);
    const block = (selector: string) => Object.fromEntries(rules.filter((r) => r.selector === selector)
      .map((r) => /^(--[\w-]+)\s*:\s*(.+)$/.exec(r.declaration)).filter((m) => m).map((m) => [m![1], m![2].trim()]));
    const light = block(":root");
    const fails: string[] = [];
    for (const [name, scheme] of [["light", light], ["dark", { ...light, ...block('[data-theme=""]') }], ["system dark", { ...light, ...block('@media (prefers-color-scheme: dark) [data-theme=""]') }]] as const) {
      const value = (v: string): string => { const ref = /^var\((--[\w-]+)\)$/.exec(v); return ref ? value(scheme[ref[1]]) : v; };
      for (const mark of ["--mark-agent", "--mark-workflow", "--mark-mcp"]) {
        const ratio = contrast(value(scheme[mark] ?? "#ffffff"), value(scheme["--bg"]));
        if (ratio < 3) fails.push(`${name} ${mark} ${ratio.toFixed(2)}`);
      }
    }
    expect(fails).toEqual([]);
  });

  it("keeps the look of a theme_style saved under a preset's old product name", () => {
    const renamed = { spotify: "green-on-black", discord: "indigo", "discord-light": "indigo-light", slack: "aubergine", "slack-dark": "aubergine-dark", github: "slate", "github-dark": "slate-dark", macos: "graphite", "macos-dark": "graphite-dark", claude: "clay", "claude-dark": "clay-dark" };
    for (const [old, now] of Object.entries(renamed)) {
      expect(presetCss(now)).not.toBe("");
      expect(presetCss(old)).toBe(presetCss(now));
      expect(snapshot({ theme_style: old }).style).toBe(now);
    }
    expect(presetCss("toString")).toBe("");
  });

  // A style changes how things look, never how they are sized or placed:
  // Graphite once split the tab strip into equal tabs that cut every title
  // short. The sizes a style may change are tokens (--check-size, --segment-*).
  const LAYOUT = /^(display|position|inset|top|right|bottom|left|z-index|float|order|flex(-[a-z]+)?|grid(-[a-z]+)?|gap|row-gap|column-gap|(align|justify|place)-[a-z]+|(min-|max-)?(width|height)|margin(-[a-z]+)?|padding(-[a-z]+)?|overflow(-[a-z]+)?)$/;
  const rules = (css: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
    selector: m[1].trim(),
    properties: [...m[2].matchAll(/(?:^|;)\s*([a-z-]+)\s*:/g)].map((d) => d[1])
  }));
  it.each(PRESETS.filter((p) => p.css))("sizes and places nothing in $name", (p) => {
    const moved = rules(presetCss(p.id))
      .flatMap((r) => r.properties.filter((name) => LAYOUT.test(name)).map((name) => `${r.selector} ${name}`));
    expect(moved).toEqual([]);
  });

  it("round-trips a theme through its file and rejects other files", () => {
    const prefs = { theme: "light", accent: "rose", font: "serif", density: "compact", panels: "rounded", theme_tokens: { light: paper.tokens }, custom_css: ".x { }", theme_style: "aubergine" };
    const snap = snapshot(prefs);
    const imported = importTheme(exportTheme("Mine", snap));
    expect(imported.name).toBe("Mine");
    expect(imported.snapshot).toEqual(snap);
    expect(snapshotPrefs(imported.snapshot)).toEqual(prefs);

    expect(() => importTheme("{")).toThrow("not JSON");
    expect(() => importTheme(JSON.stringify({ name: "x", tokens: {} }))).toThrow("not an Aquamarine theme");
  });
});
