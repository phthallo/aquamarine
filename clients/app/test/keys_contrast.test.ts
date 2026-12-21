import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EINK_TOKENS } from "../src/eink";
import { DEFAULT_COLORS, PRESETS, contrast, declarations, keysTokens } from "../src/theme";
import { declarations as cssDeclarations, repoRoot } from "./css_rules";
import { PAIRS as KEYS_PAIRS } from "../script/keys-pairs.mjs";

type Tokens = Record<string, string>;

const PAIRS = KEYS_PAIRS as [string, string, string, number][];

function failures(name: string, t: Tokens, dark: boolean): string[] {
  const out: string[] = [];
  for (const [label, fg, bg, need] of PAIRS) {
    if (!t[fg] || !t[bg]) { out.push(`${name}: ${label} has no ${t[fg] ? bg : fg}`); continue; }
    const r = contrast(t[fg], t[bg]);
    if (r < need) out.push(`${name}: ${label} ${fg} ${t[fg]} on ${bg} ${t[bg]} = ${r.toFixed(2)} < ${need}`);
  }
  if (dark && contrast(t.bg, t.case) < 1.15) out.push(`${name}: module on case ${contrast(t.bg, t.case).toFixed(3)} < 1.15`);
  return out;
}

// The Default ships as literal hex in application.css, so its values are
// read from there and not from keysTokens().
const css = readFileSync(join(repoRoot, "clients/app/src/styles/application.css"), "utf8");
const rules = cssDeclarations(css);
const block = (selector: string): Tokens => Object.fromEntries(rules.filter((r) => r.selector === selector)
  .map((r) => /^--([\w-]+)\s*:\s*(.+)$/.exec(r.declaration)).filter((m) => m).map((m) => [m![1], m![2].trim()]));
const resolve = (t: Tokens): Tokens => {
  const value = (v: string, depth = 0): string => {
    const ref = /^var\(--([\w-]+)\)$/.exec(v);
    return ref && depth < 10 ? value(t[ref[1]] ?? v, depth + 1) : v;
  };
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, value(v)]));
};
const light = resolve(block(":root"));
const darkBlock = block('[data-theme=""]');
const systemBlock = block('@media (prefers-color-scheme: dark) [data-theme=""]');
const dark = resolve({ ...block(":root"), ...darkBlock });

// The custom properties a theme's token sheet sets, over the Default's.
const sheet = (tokens: Tokens, scheme: "light" | "dark"): Tokens => ({
  ...(scheme === "dark" ? dark : light),
  ...Object.fromEntries([...declarations(tokens, scheme).matchAll(/--([\w-]+): ([^;]+);/g)].map((m) => [m[1], m[2]]))
});

describe("Keys contrast", () => {
  it("keeps the Default's dark copies the same for the dark theme and the dark system theme", () => {
    expect(systemBlock).toEqual(darkBlock);
  });

  it("keeps the Default's preset swatch colours equal to its stylesheet", () => {
    for (const [scheme, t] of [["light", light], ["dark", dark]] as const) {
      expect(Object.fromEntries(Object.keys(DEFAULT_COLORS[scheme]).map((k) => [k, t[k]]))).toEqual(DEFAULT_COLORS[scheme]);
    }
  });

  it("reaches WCAG AA in the Default, light and dark", () => {
    expect([...failures("Default light", light, false), ...failures("Default dark", dark, true)]).toEqual([]);
  });

  it("reaches WCAG AA in every preset's token sheet", () => {
    const fails = PRESETS.filter((p) => p.tokens.bg).flatMap((p) => {
      const scheme = p.base === "dark" ? "dark" : "light";
      // A preset's own secondary text is a visible step dimmer than its body text.
      const step = contrast(p.tokens.ink, p.tokens.bg) < contrast(p.tokens["ink-2"], p.tokens.bg) * 1.25 ? [`${p.name}: ink-2 too close to ink`] : [];
      return [...step, ...failures(p.name, sheet(p.tokens, scheme), scheme === "dark")];
    });
    expect(fails).toEqual([]);
  });

  // A custom theme may set one colour; the rest come from the Default.
  it("reaches WCAG AA when a theme overrides only its background", () => {
    expect([...failures("light, bg only", sheet({ bg: "#fff6e8" }, "light"), false), ...failures("dark, bg only", sheet({ bg: "#101010" }, "dark"), true)]).toEqual([]);
  });

  it("reaches WCAG AA on e-ink, which sets every Keys token itself", () => {
    const missing = Object.keys(keysTokens(DEFAULT_COLORS.light, "light")).filter((k) => !(k in EINK_TOKENS));
    expect(missing).toEqual([]);
    expect(failures("E-ink", EINK_TOKENS, false)).toEqual([]);
  });
});
