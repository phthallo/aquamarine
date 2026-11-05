// The look of the app, as the preferences describe it. Four data attributes
// on <html> pick the base theme, accent, font and density; `theme_tokens`
// then overrides the design system's variables per colour scheme, and
// `custom_css` is appended last so it beats both. Presets and saved themes
// are snapshots of those preferences, and a theme file is one such snapshot
// with a format marker.

import { applyFavicon } from "./logo";

export type Scheme = "light" | "dark";
export type Tokens = Record<string, string>;
export type SchemeTokens = Partial<Record<Scheme, Tokens>>;

export interface Token { key: string; label: string; kind: "color" | "length" }

// Every variable the editor exposes. The key is the variable name without
// its dashes; the design system derives the rest (--ink-3, --line-strong,
// --accent-soft, --radius-lg) from these.
export const TOKENS: Token[] = [
  { key: "bg", label: "Background", kind: "color" },
  { key: "surface", label: "Surface", kind: "color" },
  { key: "surface-2", label: "Raised surface", kind: "color" },
  { key: "line", label: "Border", kind: "color" },
  { key: "ink", label: "Text", kind: "color" },
  { key: "ink-2", label: "Muted text", kind: "color" },
  { key: "accent", label: "Accent", kind: "color" },
  { key: "accent-ink", label: "Text on accent", kind: "color" },
  { key: "radius", label: "Corner radius", kind: "length" }
];

export const LOOK_KEYS = ["theme", "accent", "font", "density"] as const;
export const LOOK_DEFAULTS: Record<string, string> = { theme: "system", accent: "blue", font: "sans", density: "comfortable" };

export interface Look { theme: string; accent: string; font: string; density: string }

// A snapshot of the look: the four base preferences, the token overrides
// per scheme, and the custom CSS.
export interface ThemeSnapshot { look: Look; tokens: SchemeTokens; css: string }

// `family` and `variant` group presets that are flavours of one theme, such
// as the four Catppuccin palettes, for pickers that choose them in two steps.
export interface Preset { id: string; name: string; base: "light" | "dark" | "system"; tokens: Tokens; family?: string; variant?: string }

export const PRESETS: Preset[] = [
  { id: "default", name: "Default", family: "Default", variant: "System", base: "system", tokens: {} },
  { id: "default-light", name: "Default Light", family: "Default", variant: "Light", base: "light", tokens: {} },
  { id: "default-dark", name: "Default Dark", family: "Default", variant: "Dark", base: "dark", tokens: {} },
  { id: "paper", name: "Paper", base: "light", tokens: { bg: "#f7f1e5", surface: "#efe6d4", "surface-2": "#e6dbc5", line: "#d8cbb0", ink: "#2b2418", "ink-2": "#6b5f4a", radius: "8px" } },
  { id: "mono", name: "Mono", base: "light", tokens: { bg: "#ffffff", surface: "#f2f2f2", "surface-2": "#e6e6e6", line: "#cfcfcf", ink: "#111111", "ink-2": "#555555", radius: "0px" } },
  { id: "midnight", name: "Midnight", base: "dark", tokens: { bg: "#0f1420", surface: "#171d2c", "surface-2": "#1f2638", line: "#2a3348", ink: "#e6ebf5", "ink-2": "#9aa6c0", radius: "8px" } },
  { id: "forest", name: "Forest", base: "dark", tokens: { bg: "#111a15", surface: "#18241d", "surface-2": "#1f2f26", line: "#2b3f33", ink: "#e4ece6", "ink-2": "#9fb3a6", radius: "4px" } },
  { id: "catppuccin-latte", name: "Catppuccin Latte", family: "Catppuccin", variant: "Latte", base: "light", tokens: { bg: "#eff1f5", surface: "#e6e9ef", "surface-2": "#dce0e8", line: "#ccd0da", ink: "#4c4f69", "ink-2": "#5c5f77", accent: "#8839ef", "accent-ink": "#eff1f5" } },
  { id: "catppuccin-frappe", name: "Catppuccin Frappé", family: "Catppuccin", variant: "Frappé", base: "dark", tokens: { bg: "#303446", surface: "#414559", "surface-2": "#51576d", line: "#51576d", ink: "#c6d0f5", "ink-2": "#a5adce", accent: "#ca9ee6", "accent-ink": "#232634" } },
  { id: "catppuccin-macchiato", name: "Catppuccin Macchiato", family: "Catppuccin", variant: "Macchiato", base: "dark", tokens: { bg: "#24273a", surface: "#363a4f", "surface-2": "#494d64", line: "#494d64", ink: "#cad3f5", "ink-2": "#a5adcb", accent: "#c6a0f6", "accent-ink": "#181926" } },
  { id: "catppuccin-mocha", name: "Catppuccin Mocha", family: "Catppuccin", variant: "Mocha", base: "dark", tokens: { bg: "#1e1e2e", surface: "#313244", "surface-2": "#45475a", line: "#45475a", ink: "#cdd6f4", "ink-2": "#a6adc8", accent: "#cba6f7", "accent-ink": "#11111b" } },
  { id: "dracula", name: "Dracula", family: "Dracula", variant: "Dracula", base: "dark", tokens: { bg: "#282a36", surface: "#343746", "surface-2": "#424450", line: "#44475a", ink: "#f8f8f2", "ink-2": "#c4c9d7", accent: "#bd93f9", "accent-ink": "#282a36" } },
  { id: "alucard", name: "Alucard", family: "Dracula", variant: "Alucard", base: "light", tokens: { bg: "#fffbeb", surface: "#f3f0e8", "surface-2": "#e7e5e4", line: "#cfcfde", ink: "#1f1f1f", "ink-2": "#635d97", accent: "#644ac9", "accent-ink": "#fffbeb" } },
  { id: "everforest-dark-hard", name: "Everforest Dark Hard", family: "Everforest", variant: "Dark Hard", base: "dark", tokens: { bg: "#272e33", surface: "#2e383c", "surface-2": "#374145", line: "#414b50", ink: "#d3c6aa", "ink-2": "#9da9a0", accent: "#a7c080", "accent-ink": "#272e33" } },
  { id: "everforest-dark", name: "Everforest Dark", family: "Everforest", variant: "Dark", base: "dark", tokens: { bg: "#2d353b", surface: "#343f44", "surface-2": "#3d484d", line: "#475258", ink: "#d3c6aa", "ink-2": "#9da9a0", accent: "#a7c080", "accent-ink": "#2d353b" } },
  { id: "everforest-dark-soft", name: "Everforest Dark Soft", family: "Everforest", variant: "Dark Soft", base: "dark", tokens: { bg: "#333c43", surface: "#3a464c", "surface-2": "#434f55", line: "#4d5960", ink: "#d3c6aa", "ink-2": "#9da9a0", accent: "#a7c080", "accent-ink": "#333c43" } },
  { id: "everforest-light-hard", name: "Everforest Light Hard", family: "Everforest", variant: "Light Hard", base: "light", tokens: { bg: "#fffbef", surface: "#f8f5e4", "surface-2": "#f2efdf", line: "#bec5b2", ink: "#5c6a72", "ink-2": "#4f5c50", accent: "#556200", "accent-ink": "#fffbef" } },
  { id: "everforest-light", name: "Everforest Light", family: "Everforest", variant: "Light", base: "light", tokens: { bg: "#fdf6e3", surface: "#f4f0d9", "surface-2": "#efebd4", line: "#bdc3af", ink: "#5c6a72", "ink-2": "#4f5c50", accent: "#556200", "accent-ink": "#fdf6e3" } },
  { id: "everforest-light-soft", name: "Everforest Light Soft", family: "Everforest", variant: "Light Soft", base: "light", tokens: { bg: "#f3ead3", surface: "#eae4ca", "surface-2": "#e5dfc5", line: "#b9c0ab", ink: "#5c6a72", "ink-2": "#4f5c50", accent: "#556200", "accent-ink": "#f3ead3" } },
  { id: "nord", name: "Nord", family: "Nord", variant: "Dark", base: "dark", tokens: { bg: "#2e3440", surface: "#3b4252", "surface-2": "#434c5e", line: "#4c566a", ink: "#eceff4", "ink-2": "#d8dee9", accent: "#88c0d0", "accent-ink": "#2e3440" } },
  { id: "nord-light", name: "Nord Light", family: "Nord", variant: "Light", base: "light", tokens: { bg: "#eceff4", surface: "#e5e9f0", "surface-2": "#d8dee9", line: "#d8dee9", ink: "#2e3440", "ink-2": "#4c566a", accent: "#44628a", "accent-ink": "#eceff4" } }
];

const COLOR = /^(#[0-9a-f]{3,8}|(rgba?|hsla?|oklch|oklab|lab|lch|color|color-mix)\([^;{}]*\)|[a-z]+)$/i;
const LENGTH = /^\d+(\.\d+)?(px|rem|em)$/;
// Tokens land in `background` shorthands, where an image would load a URL.
const FETCHES = /url|image|\\|["']/i;

export function validToken(key: string, value: string) {
  const token = TOKENS.find((t) => t.key === key);
  if (!token) return false;
  return token.kind === "color" ? COLOR.test(value) && !FETCHES.test(value) : LENGTH.test(value);
}

// The overrides for one scheme with unknown keys and malformed values dropped.
export function cleanTokens(raw: unknown): Tokens {
  const out: Tokens = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const text = String(value ?? "").trim();
    if (text && validToken(key, text)) out[key] = text;
  }
  return out;
}

export function cleanSchemeTokens(raw: unknown): SchemeTokens {
  const out: SchemeTokens = {};
  if (!raw || typeof raw !== "object") return out;
  for (const scheme of ["light", "dark"] as Scheme[]) {
    const tokens = cleanTokens((raw as Record<string, unknown>)[scheme]);
    if (Object.keys(tokens).length) out[scheme] = tokens;
  }
  return out;
}

// The declarations for one scheme's overrides, with the derived variables
// the design system would otherwise compute from the stock values.
export function declarations(tokens: Tokens): string {
  const lines = Object.entries(tokens).map(([key, value]) => `--${key}: ${value};`);
  if (tokens.accent) {
    lines.push(`--focus: ${tokens.accent};`);
    lines.push(`--link: ${tokens.accent};`);
    lines.push(`--accent-soft: color-mix(in srgb, ${tokens.accent} 18%, var(--bg));`);
  }
  if (tokens.line) lines.push(`--line-strong: color-mix(in srgb, ${tokens.line} 60%, var(--ink));`);
  if (tokens["ink-2"]) lines.push(`--ink-3: color-mix(in srgb, ${tokens["ink-2"]} 90%, var(--bg));`);
  if (tokens.radius) lines.push(`--radius-lg: calc(${tokens.radius} + 4px);`);
  return lines.join(" ");
}

// The stylesheet for the token overrides. A scheme's block applies to its
// own theme and to "system" when the OS matches it. `:root[data-theme]`
// outranks the design system's single-attribute rules.
export function tokenCss(tokens: SchemeTokens): string {
  const parts: string[] = [];
  if (tokens.light) {
    const d = declarations(tokens.light);
    parts.push(`:root[data-theme="light"], :root[data-theme="system"] { ${d} }`);
  }
  if (tokens.dark) {
    const d = declarations(tokens.dark);
    parts.push(`:root[data-theme="dark"] { ${d} }`);
    parts.push(`@media (prefers-color-scheme: dark) { :root[data-theme="system"] { ${d} } }`);
  }
  return parts.join("\n");
}

// The desktop app's CSP (style-src 'self') blocks <style> elements, so the
// token and custom CSS go in constructed stylesheets, which it does not
// cover. Documents without them fall back to <style> elements.
const adopted = new WeakMap<Document, CSSStyleSheet[]>();

function setSheets(doc: Document, css: [id: string, text: string][]) {
  const Sheet = doc.defaultView?.CSSStyleSheet;
  if ("adoptedStyleSheets" in doc && Sheet && "replaceSync" in Sheet.prototype) {
    const ours = adopted.get(doc) || css.map(() => new Sheet());
    adopted.set(doc, ours);
    css.forEach(([, text], i) => ours[i].replaceSync(text));
    const others = doc.adoptedStyleSheets.filter((s) => !ours.includes(s));
    doc.adoptedStyleSheets = [...others, ...ours];
    return;
  }
  for (const [id, text] of css) {
    let el = doc.getElementById(id);
    if (!el) {
      el = doc.createElement("style");
      el.id = id;
    }
    el.textContent = text;
    doc.head.append(el);
  }
}

// Puts the preferences' look on the document, with the custom CSS after
// the token overrides.
export function applyTheme(doc: Document, prefs: Record<string, unknown>) {
  const root = doc.documentElement;
  for (const key of LOOK_KEYS) root.dataset[key] = String(prefs[key] || LOOK_DEFAULTS[key]);
  setSheets(doc, [["theme-tokens", tokenCss(cleanSchemeTokens(prefs.theme_tokens))], ["custom-css", String(prefs.custom_css || "")]]);
  applyFavicon(doc);
}

// Which scheme the theme preference shows right now.
export function activeScheme(theme: string, prefersDark = () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches): Scheme {
  if (theme === "light" || theme === "dark") return theme;
  return prefersDark() ? "dark" : "light";
}

export function snapshot(prefs: Record<string, unknown>): ThemeSnapshot {
  const look = Object.fromEntries(LOOK_KEYS.map((k) => [k, String(prefs[k] || LOOK_DEFAULTS[k])])) as unknown as Look;
  return { look, tokens: cleanSchemeTokens(prefs.theme_tokens), css: String(prefs.custom_css || "") };
}

// The preferences that put a snapshot in place.
export function snapshotPrefs(snap: ThemeSnapshot): Record<string, unknown> {
  return { ...snap.look, theme_tokens: snap.tokens, custom_css: snap.css };
}

// A preset keeps the accent, font and density; it sets the base theme and
// replaces the overrides for its own scheme, clearing the other.
export function presetPrefs(preset: Preset): Record<string, unknown> {
  const tokens: SchemeTokens = {};
  if (preset.base !== "system") tokens[preset.base] = { ...preset.tokens };
  return { theme: preset.base, theme_tokens: tokens };
}

export interface PresetFamily { name: string; presets: Preset[] }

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

// Saved themes, as the `themes` preference keeps them: name → snapshot.
export function cleanSaved(raw: unknown): Record<string, ThemeSnapshot> {
  const out: Record<string, ThemeSnapshot> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    const snap = readSnapshot(value);
    if (snap && name.trim()) out[name.trim().slice(0, 60)] = snap;
  }
  return out;
}

function readSnapshot(value: unknown): ThemeSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const look = (v.look && typeof v.look === "object" ? v.look : {}) as Record<string, unknown>;
  return {
    look: Object.fromEntries(LOOK_KEYS.map((k) => [k, String(look[k] || LOOK_DEFAULTS[k])])) as unknown as Look,
    tokens: cleanSchemeTokens(v.tokens),
    css: typeof v.css === "string" ? v.css.slice(0, 20_000) : ""
  };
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
