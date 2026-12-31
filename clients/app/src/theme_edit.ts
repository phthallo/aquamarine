import { type Scheme, type Tokens, type SchemeTokens, LOOK_KEYS, LOOK_DEFAULTS, type Look, type ThemeSnapshot, type Preset, PRESETS, cleanStyle, cleanSchemeTokens, schemeBase, keysTokens, type PresetFamily, readSnapshot } from "./theme";

// A preset's swatch shows its case, module and key colours.
export const swatchColors = (p: Preset): Tokens => {
  const scheme = activeScheme(p.base);
  return keysTokens(schemeBase(p.tokens, scheme), scheme);
};

// The first unbalanced brace, comment or string in `css`, with its line.
// The browser drops everything after such a mistake without saying so.
export function cssProblem(css: string): string | null {
  const open: number[] = [];
  let line = 1;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === "\n") line++;
    else if (c === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end < 0) return `Line ${line}: comment not closed with */`;
      line += css.slice(i, end).split("\n").length - 1;
      i = end + 1;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== c && css[j] !== "\n") j += css[j] === "\\" ? 2 : 1;
      if (css[j] !== c) return `Line ${line}: string not closed with ${c}`;
      i = j;
    } else if (c === "{") open.push(line);
    else if (c === "}" && !open.pop()) return `Line ${line}: } with no { before it`;
  }
  return open.length ? `Line ${open[open.length - 1]}: { not closed with }` : null;
}

// Which scheme the theme preference shows right now.
export function activeScheme(theme: string, prefersDark = () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches): Scheme {
  if (theme === "light" || theme === "dark") return theme;
  return prefersDark() ? "dark" : "light";
}

export function snapshot(prefs: Record<string, unknown>): ThemeSnapshot {
  const look = Object.fromEntries(LOOK_KEYS.map((k) => [k, String(prefs[k] || LOOK_DEFAULTS[k])])) as unknown as Look;
  return { look, tokens: cleanSchemeTokens(prefs.theme_tokens), css: String(prefs.custom_css || ""), style: cleanStyle(prefs.theme_style) };
}

// The preferences that put a snapshot in place. A snapshot without custom
// CSS leaves the live custom CSS alone.
export function snapshotPrefs(snap: ThemeSnapshot): Record<string, unknown> {
  const css = snap.css.trim() ? { custom_css: snap.css } : {};
  return { ...snap.look, theme_tokens: snap.tokens, ...css, theme_style: snap.style };
}

// A preset keeps the font, density and panels; it sets the base theme and replaces
// the overrides for its own scheme, clearing the other, and swaps in its own
// CSS. The custom CSS is left alone. The accent preference has no control
// any more, so it goes back to the default rather than tinting presets
// without an accent token.
export function presetPrefs(preset: Preset): Record<string, unknown> {
  const tokens: SchemeTokens = {};
  if (preset.base !== "system") tokens[preset.base] = { ...preset.tokens };
  return { theme: preset.base, accent: LOOK_DEFAULTS.accent, theme_tokens: tokens, theme_style: preset.css ? preset.id : "" };
}

// Presets grouped by family, in the order each family first appears.
export function presetFamilies(presets: Preset[] = PRESETS): PresetFamily[] {
  const out: PresetFamily[] = [];
  for (const p of presets) {
    const name = p.family || p.name;
    let family = out.find((f) => f.name === name);
    if (!family) out.push((family = { name, presets: [] }));
    family.presets.push(p);
  }
  return out;
}

// The variant to switch to when a family is picked: the first that keeps
// the scheme on screen, so choosing a theme doesn't flip light and dark.
export function familyVariant(family: PresetFamily, scheme: Scheme): Preset {
  return family.presets.find((p) => p.base === "system" || p.base === scheme) || family.presets[0];
}

// The preset to switch to when light or dark is asked for: the current
// family's variant for that scheme, or the plain default one.
export function schemePreset(current: Preset | null, scheme: Scheme): Preset {
  const family = current && (current.family || current.name);
  const sibling = family ? PRESETS.find((p) => (p.family || p.name) === family && p.base === scheme) : undefined;
  return sibling || PRESETS.find((p) => p.family === "Default" && p.base === scheme)!;
}

// Postgres jsonb reorders keys, so tokens are compared sorted.
function canonical(tokens: SchemeTokens) {
  return JSON.stringify((["light", "dark"] as Scheme[]).map((s) => Object.entries(tokens[s] || {}).sort()));
}

// The preset the preferences match exactly, if any.
export function matchingPreset(prefs: Record<string, unknown>): Preset | null {
  const current = canonical(cleanSchemeTokens(prefs.theme_tokens));
  const theme = String(prefs.theme || LOOK_DEFAULTS.theme);
  return PRESETS.find((p) => p.base === theme && canonical(presetPrefs(p).theme_tokens as SchemeTokens) === current) || null;
}

export const THEME_FORMAT = "aquamarine-theme";

// A theme file: the snapshot with its name and a format marker.
export function exportTheme(name: string, snap: ThemeSnapshot): string {
  return JSON.stringify({ format: THEME_FORMAT, version: 1, name, ...snap }, null, 2) + "\n";
}

export function importTheme(text: string): { name: string; snapshot: ThemeSnapshot } {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error("That file is not JSON"); }
  const v = (parsed && typeof parsed === "object" ? parsed : {}) as Record<string, unknown>;
  if (v.format !== THEME_FORMAT) throw new Error("That file is not an Aquamarine theme");
  const snap = readSnapshot(v);
  if (!snap) throw new Error("That theme file has no look in it");
  const name = String(v.name || "Imported").trim().slice(0, 60) || "Imported";
  return { name, snapshot: snap };
}
