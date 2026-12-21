// The look of the app, as the preferences describe it. Data attributes on
// <html> pick the base theme, accent, font, density and panels; `theme_tokens`
// then overrides the design system's variables per colour scheme,
// `theme_style` adds a preset's own CSS, and `custom_css` is appended last
// so it beats all three. Presets and saved themes
// are snapshots of those preferences, and a theme file is one such snapshot
// with a format marker.

import { COLOR_MIX, withoutColorMix } from "./color_mix_fallback";
import { einkLook, motionOff } from "./eink";
import { applyFavicon } from "./logo";
import { RETRO_CSS, TUI_CSS } from "./theme_styles";

export type Scheme = "light" | "dark";
export type Tokens = Record<string, string>;
export type SchemeTokens = Partial<Record<Scheme, Tokens>>;

export interface Token { key: string; label: string; kind: "color" | "length" }

// Every variable the editor exposes. The key is the variable name without
// its dashes; the design system derives the rest (--ink-3, --line-strong,
// the case, keys and ledges, the radius scale) from these.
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
// Tokens a preset or theme file may carry that the editor doesn't show: the
// case colour of a preset whose frame is its identity (Aubergine).
const HIDDEN_TOKENS: Token[] = [{ key: "case", label: "Frame", kind: "color" }];

export const LOOK_KEYS = ["theme", "accent", "font", "density", "panels"] as const;
export const LOOK_DEFAULTS: Record<string, string> = { theme: "system", accent: "orange", font: "sans", density: "comfortable", panels: "rounded" };

export interface Look { theme: string; accent: string; font: string; density: string; panels: string }

// A snapshot of the look: the base preferences, the token overrides
// per scheme, and the custom CSS.
export interface ThemeSnapshot { look: Look; tokens: SchemeTokens; css: string; style: string }

// `family` and `variant` group presets that are flavours of one theme, such
// as the four Catppuccin palettes, for pickers that choose them in two steps.
// `css` restyles parts the tokens can't reach. The `theme_style` preference
// names the preset whose CSS applies, so it stays out of the custom CSS.
export interface Preset { id: string; name: string; base: "light" | "dark" | "system"; tokens: Tokens; family?: string; variant?: string; css?: string }

// The default scheme's own colours (application.css `:root` and
// `[data-theme="dark"]`, with the orange accent presets keep), so a preset's
// swatch shows its theme and not the one in use.
export const DEFAULT_COLORS: Record<Scheme, Tokens> = {
  light: { bg: "#f7f7f5", surface: "#eeeeeb", "surface-2": "#e2e2de", line: "#d9d9d5", ink: "#1c1d20", "ink-2": "#4a4d53", accent: "#c4520f", "accent-ink": "#ffffff" },
  dark: { bg: "#1c1e21", surface: "#24262a", "surface-2": "#2e3035", line: "#34373c", ink: "#ececea", "ink-2": "#c1c3c8", accent: "#c4520f", "accent-ink": "#ffffff", case: "#0e0e10" }
};
// A preset's swatch shows its case, module and key colours.
export const swatchColors = (p: Preset): Tokens => {
  const scheme = activeScheme(p.base);
  return keysTokens(schemeBase(p.tokens, scheme), scheme);
};

// Pickers show presets that bring a font or a frame colour apart from the
// plain colour schemes.
export const isStyle = (p: Preset) => !!p.css || !!p.tokens.case;

export const PRESETS: Preset[] = [
  { id: "default", name: "Default", family: "Default", variant: "System", base: "system", tokens: {} },
  { id: "default-light", name: "Default Light", family: "Default", variant: "Light", base: "light", tokens: {} },
  { id: "default-dark", name: "Default Dark", family: "Default", variant: "Dark", base: "dark", tokens: {} },
  { id: "paper", name: "Paper", base: "light", tokens: { bg: "#f7f1e5", surface: "#efe6d4", "surface-2": "#e6dbc5", line: "#d8cbb0", ink: "#2b2418", "ink-2": "#6b5f4a", accent: "#9a4f1f", "accent-ink": "#f7f1e5", radius: "8px" } },
  { id: "mono", name: "Mono", base: "light", tokens: { bg: "#ffffff", surface: "#f2f2f2", "surface-2": "#e6e6e6", line: "#cfcfcf", ink: "#111111", "ink-2": "#555555", accent: "#111111", "accent-ink": "#ffffff", radius: "0px" } },
  { id: "midnight", name: "Midnight", base: "dark", tokens: { bg: "#0f1420", surface: "#171d2c", "surface-2": "#1f2638", line: "#2a3348", ink: "#e6ebf5", "ink-2": "#9aa6c0", accent: "#7aa2ff", "accent-ink": "#0f1420", radius: "8px" } },
  { id: "forest", name: "Forest", base: "dark", tokens: { bg: "#111a15", surface: "#18241d", "surface-2": "#1f2f26", line: "#2b3f33", ink: "#e4ece6", "ink-2": "#9fb3a6", accent: "#7cc68a", "accent-ink": "#111a15", radius: "4px" } },
  { id: "catppuccin-latte", name: "Catppuccin Latte", family: "Catppuccin", variant: "Latte", base: "light", tokens: { bg: "#eff1f5", surface: "#e6e9ef", "surface-2": "#dce0e8", line: "#ccd0da", ink: "#4c4f69", "ink-2": "#5f627a", accent: "#8839ef", "accent-ink": "#eff1f5" } },
  { id: "catppuccin-frappe", name: "Catppuccin Frappé", family: "Catppuccin", variant: "Frappé", base: "dark", tokens: { bg: "#303446", surface: "#292c3c", "surface-2": "#414559", line: "#51576d", ink: "#c6d0f5", "ink-2": "#aab2d3", accent: "#ca9ee6", "accent-ink": "#232634" } },
  { id: "catppuccin-macchiato", name: "Catppuccin Macchiato", family: "Catppuccin", variant: "Macchiato", base: "dark", tokens: { bg: "#24273a", surface: "#1e2030", "surface-2": "#363a4f", line: "#494d64", ink: "#cad3f5", "ink-2": "#a5adcb", accent: "#c6a0f6", "accent-ink": "#181926" } },
  { id: "catppuccin-mocha", name: "Catppuccin Mocha", family: "Catppuccin", variant: "Mocha", base: "dark", tokens: { bg: "#1e1e2e", surface: "#181825", "surface-2": "#313244", line: "#45475a", ink: "#cdd6f4", "ink-2": "#a6adc8", accent: "#cba6f7", "accent-ink": "#11111b" } },
  { id: "dracula", name: "Dracula", family: "Dracula", variant: "Dracula", base: "dark", tokens: { bg: "#282a36", surface: "#343746", "surface-2": "#424450", line: "#44475a", ink: "#f8f8f2", "ink-2": "#c4c9d7", accent: "#bd93f9", "accent-ink": "#282a36" } },
  { id: "alucard", name: "Alucard", family: "Dracula", variant: "Alucard", base: "light", tokens: { bg: "#fffbeb", surface: "#f3f0e8", "surface-2": "#e7e5e4", line: "#cfcfde", ink: "#1f1f1f", "ink-2": "#635d97", accent: "#644ac9", "accent-ink": "#fffbeb" } },
  { id: "everforest-dark-hard", name: "Everforest Dark Hard", family: "Everforest", variant: "Dark Hard", base: "dark", tokens: { bg: "#272e33", surface: "#1e2326", "surface-2": "#2e383c", line: "#414b50", ink: "#d3c6aa", "ink-2": "#9da9a0", accent: "#a7c080", "accent-ink": "#272e33" } },
  { id: "everforest-dark", name: "Everforest Dark", family: "Everforest", variant: "Dark", base: "dark", tokens: { bg: "#2d353b", surface: "#232a2e", "surface-2": "#343f44", line: "#475258", ink: "#d3c6aa", "ink-2": "#a0aba1", accent: "#a7c080", "accent-ink": "#2d353b" } },
  { id: "everforest-dark-soft", name: "Everforest Dark Soft", family: "Everforest", variant: "Dark Soft", base: "dark", tokens: { bg: "#333c43", surface: "#293136", "surface-2": "#3a464c", line: "#4d5960", ink: "#d3c6aa", "ink-2": "#afb3a3", accent: "#a7c080", "accent-ink": "#333c43" } },
  { id: "everforest-light-hard", name: "Everforest Light Hard", family: "Everforest", variant: "Light Hard", base: "light", tokens: { bg: "#fffbef", surface: "#f8f5e4", "surface-2": "#f2efdf", line: "#bec5b2", ink: "#374247", "ink-2": "#56636a", accent: "#556200", "accent-ink": "#fffbef" } },
  { id: "everforest-light", name: "Everforest Light", family: "Everforest", variant: "Light", base: "light", tokens: { bg: "#fdf6e3", surface: "#f4f0d9", "surface-2": "#efebd4", line: "#bdc3af", ink: "#374247", "ink-2": "#56636a", accent: "#556200", "accent-ink": "#fdf6e3" } },
  { id: "everforest-light-soft", name: "Everforest Light Soft", family: "Everforest", variant: "Light Soft", base: "light", tokens: { bg: "#f3ead3", surface: "#eae4ca", "surface-2": "#e5dfc5", line: "#b9c0ab", ink: "#374247", "ink-2": "#56636a", accent: "#556200", "accent-ink": "#f3ead3" } },
  { id: "nord", name: "Nord", family: "Nord", variant: "Dark", base: "dark", tokens: { bg: "#2e3440", surface: "#3b4252", "surface-2": "#434c5e", line: "#4c566a", ink: "#eceff4", "ink-2": "#b6bcc7", accent: "#88c0d0", "accent-ink": "#2e3440" } },
  { id: "nord-light", name: "Nord Light", family: "Nord", variant: "Light", base: "light", tokens: { bg: "#eceff4", surface: "#e5e9f0", "surface-2": "#d8dee9", line: "#d8dee9", ink: "#2e3440", "ink-2": "#4c566a", accent: "#44628a", "accent-ink": "#eceff4" } },
  { id: "green-on-black", name: "Green on black", base: "dark", tokens: { bg: "#121212", surface: "#181818", "surface-2": "#282828", line: "#2a2a2a", ink: "#ffffff", "ink-2": "#b3b3b3", accent: "#1db954", "accent-ink": "#000000", radius: "8px" } },
  { id: "indigo", name: "Indigo", family: "Indigo", variant: "Dark", base: "dark", tokens: { bg: "#313338", surface: "#2b2d31", "surface-2": "#1e1f22", line: "#3f4147", ink: "#f2f3f5", "ink-2": "#b5bac1", accent: "#5865f2", "accent-ink": "#ffffff", radius: "8px" } },
  { id: "indigo-light", name: "Indigo Light", family: "Indigo", variant: "Light", base: "light", tokens: { bg: "#ffffff", surface: "#f2f3f5", "surface-2": "#e3e5e8", line: "#e1e2e4", ink: "#060607", "ink-2": "#4e5058", accent: "#5865f2", "accent-ink": "#ffffff", radius: "8px" } },
  { id: "aubergine", name: "Aubergine", family: "Aubergine", variant: "Light", base: "light", tokens: { case: "#3f0e40", bg: "#ffffff", surface: "#f8f8f8", "surface-2": "#efefef", line: "#dddddd", ink: "#1d1c1d", "ink-2": "#616061", accent: "#007a5a", "accent-ink": "#ffffff", radius: "8px" } },
  { id: "aubergine-dark", name: "Aubergine Dark", family: "Aubergine", variant: "Dark", base: "dark", tokens: { case: "#19171d", bg: "#1a1d21", surface: "#222529", "surface-2": "#2c2d30", line: "#35373b", ink: "#d1d2d3", "ink-2": "#ababad", accent: "#1d9bd1", "accent-ink": "#1a1d21", radius: "8px" } },
  { id: "slate", name: "Slate", family: "Slate", variant: "Light", base: "light", tokens: { bg: "#ffffff", surface: "#f6f8fa", "surface-2": "#eff2f5", line: "#d1d9e0", ink: "#1f2328", "ink-2": "#59636e", accent: "#1f883d", "accent-ink": "#ffffff", radius: "6px" } },
  { id: "slate-dark", name: "Slate Dark", family: "Slate", variant: "Dark", base: "dark", tokens: { bg: "#0d1117", surface: "#151b23", "surface-2": "#010409", line: "#3d444d", ink: "#f0f6fc", "ink-2": "#9198a1", accent: "#238636", "accent-ink": "#ffffff", radius: "6px" } },
  { id: "graphite", name: "Graphite", family: "Graphite", variant: "Light", base: "light", tokens: { bg: "#ffffff", surface: "#f5f5f7", "surface-2": "#e8e8ed", line: "#e0e0e5", ink: "#1d1d1f", "ink-2": "#636366", accent: "#0066d6", "accent-ink": "#ffffff", radius: "8px" } },
  { id: "graphite-dark", name: "Graphite Dark", family: "Graphite", variant: "Dark", base: "dark", tokens: { bg: "#1e1e1e", surface: "#2a2a2a", "surface-2": "#323232", line: "#3d3d3d", ink: "#f5f5f7", "ink-2": "#a1a1a6", accent: "#0071e3", "accent-ink": "#ffffff", radius: "8px" } },
  { id: "clay", name: "Clay", family: "Clay", variant: "Light", base: "light", tokens: { bg: "#faf9f5", surface: "#f5f4ed", "surface-2": "#f0eee6", line: "#e8e6dc", ink: "#141413", "ink-2": "#5e5d59", accent: "#b4573a", "accent-ink": "#ffffff", radius: "8px" } },
  { id: "clay-dark", name: "Clay Dark", family: "Clay", variant: "Dark", base: "dark", tokens: { bg: "#262624", surface: "#30302e", "surface-2": "#1f1e1d", line: "#3e3e38", ink: "#faf9f5", "ink-2": "#c2c0b6", accent: "#d97757", "accent-ink": "#1f1e1d", radius: "8px" } },
  { id: "tui", name: "TUI", base: "dark", css: TUI_CSS, tokens: { bg: "#0c0c0c", surface: "#161616", "surface-2": "#0c0c0c", line: "#3a3a3a", ink: "#d0d0d0", "ink-2": "#8a8a8a", accent: "#5fd75f", "accent-ink": "#0c0c0c", radius: "0px" } },
  { id: "retro", name: "Retro", base: "light", css: RETRO_CSS, tokens: { case: "#c0c0c0", bg: "#ffffff", surface: "#d4d0c8", "surface-2": "#c0c0c0", line: "#808080", ink: "#000000", "ink-2": "#404040", accent: "#000080", "accent-ink": "#ffffff", radius: "0px" } }
];

// The CSS of the preset a `theme_style` preference names, if it has any.
export function presetCss(style: unknown): string {
  return PRESETS.find((p) => p.id === style)?.css || "";
}

// A `theme_style` that names a preset with CSS, or "".
function cleanStyle(style: unknown): string {
  return presetCss(style) ? String(style) : "";
}

const COLOR = /^(#[0-9a-f]{3,8}|(rgba?|hsla?|oklch|oklab|lab|lch|color|color-mix)\([^;{}]*\)|[a-z]+)$/i;
const LENGTH = /^\d+(\.\d+)?(px|rem|em)$/;
// Tokens land in `background` shorthands, where an image would load a URL.
const FETCHES = /url|image|\\|["']/i;

export function validToken(key: string, value: string) {
  const token = TOKENS.find((t) => t.key === key) || HIDDEN_TOKENS.find((t) => t.key === key);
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

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

function rgb(hex: string): number[] {
  let h = hex.slice(1);
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

// Matches CSS `color-mix(in srgb, a p, b)`.
export function mixHex(a: string, b: string, p: number): string {
  const [x, y] = [rgb(a), rgb(b)];
  return "#" + x.map((v, i) => Math.round(v * p + y[i] * (1 - p)).toString(16).padStart(2, "0")).join("");
}

// WCAG 2 relative luminance of a hex colour.
function lum(hex: string): number {
  const [r, g, bl] = rgb(hex).map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
}

// WCAG 2 contrast ratio between two hex colours.
export function contrast(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (hi + 0.05) / (lo + 0.05);
}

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

// `fg`, moved toward `toward` until it reaches `min` against every colour in `on`.
function readable(fg: string, toward: string, on: string[], min: number): string {
  for (let p = 1; p > 0; p -= 0.02) {
    const c = mixHex(fg, toward, p);
    if (on.every((bg) => contrast(c, bg) >= min)) return c;
  }
  return toward;
}

const lighter = (a: string, b: string) => (lum(a) > lum(b) ? a : b);

// The stock status colours and their tints in application.css, which a
// preset keeps unless its grounds make them unreadable.
const STATUS = {
  light: { danger: ["#b4232c", "#fbe6e4"], ok: ["#1b6e45", "#e3f0e6"], warn: ["#8a5a00", "#f8ecd6"] },
  dark: { danger: ["#f08a90", "#382427"], ok: ["#7ccf9c", "#1b2f28"], warn: ["#e8b85a", "#322a1d"] }
};

// A scheme's colours with `tokens` laid over the Default's. The Default's
// case stays only while the ground and text are its own.
export function schemeBase(tokens: Tokens, scheme: Scheme): Tokens {
  const { case: frame, ...base } = DEFAULT_COLORS[scheme];
  const ownCase = frame && !("bg" in tokens) && !("ink" in tokens) ? { case: frame } : {};
  return { ...base, ...ownCase, ...tokens };
}

// The Keys tokens for a scheme's colours, all hex. Light: modules are the
// background and the case is the raised surface with 12% black, the frame
// light themes had before Keys. Dark: the case is the background with 55%
// black, and a module too close to it is lifted toward the text until they
// are 1.15:1 apart. Text, edges and focus are then raised to WCAG AA on
// every ground they sit on.
// The theme picker derives every preset's tokens on each render, so results
// are kept per input. Custom colours add a new input on every picker move,
// so the cache starts over past a cap.
const keysCache = new Map<string, Tokens>();
export function keysTokens(t: Tokens, scheme: Scheme): Tokens {
  const key = scheme + JSON.stringify(t);
  let out = keysCache.get(key);
  if (!out) {
    if (keysCache.size >= 128) keysCache.clear();
    keysCache.set(key, (out = deriveKeys(t, scheme)));
  }
  return { ...out };
}

function deriveKeys(t: Tokens, scheme: Scheme): Tokens {
  const dark = scheme === "dark";
  const ink = t.ink;
  let module = t.bg;
  let frame: string;
  // Light tooltips and toasts stay dark: the text colour deepened until the
  // background reads at 8:1 on it.
  let tip = ink;
  if (!dark) {
    const deep = mixHex(ink, t.bg, 0.86);
    tip = deep;
    for (let k = 1; contrast(t.bg, tip) < 8 && k < 40; k++) tip = mixHex(deep, "#000000", 1 - 0.03 * k);
    frame = t.case || mixHex(t["surface-2"], "#000000", 0.88);
  } else {
    frame = t.case || mixHex(t.bg, "#000000", 0.55);
    for (let k = 1; contrast(module, frame) < 1.15 && k < 40; k++) module = mixHex(ink, t.bg, 0.01 * k);
  }
  // Some dark presets put their surface below the background, where a tint
  // would sink, so dark tints mix the text in instead.
  const surface = dark ? mixHex(ink, module, 0.055) : t.surface;
  const surface2 = dark ? mixHex(ink, module, 0.1) : t["surface-2"];
  const nowBg = dark ? mixHex(ink, module, 0.07) : lighter(mixHex("#ffffff", module, 0.7), module);
  const grounds = [module, surface, surface2, nowBg];
  const key = dark ? mixHex(ink, module, 0.15) : mixHex(ink, lighter(module, surface), 0.085);
  const pressed = dark ? mixHex(ink, module, 0.16) : surface2;
  // Chips are keys with secondary text and quiet counts on them.
  const ink2 = readable(t["ink-2"], ink, [...grounds, key, pressed], 4.5);
  const ink3 = readable(mixHex(ink2, module, 0.9), ink2, [...grounds, key, pressed], 4.5);
  // A light case takes dark text; a preset's dark case (Aubergine) keeps light text.
  const lightCase = contrast(frame, "#000000") > contrast(frame, "#ffffff");
  const caseInk = dark ? ink : lightCase ? readable(ink, "#000000", [frame], 7) : readable(t.bg, "#ffffff", [frame], 7);
  // On a light case the current icon and the hover wash are lighter than the
  // case, so quiet text keeps its step below the case text.
  const caseFill = lightCase ? mixHex("#ffffff", frame, 0.35) : mixHex(caseInk, frame, 0.15);
  const accent = t.accent;
  const accentText = readable(accent, ink, grounds, 4.5);
  const stock = dark ? STATUS.dark : STATUS.light;
  const status = Object.fromEntries(Object.entries(stock).map(([name, [fg, tint]]) => [name, readable(fg, ink, [...grounds, tint], 4.5)]));
  const focus = dark ? accentText : readable(mixHex(ink, "#1e3d6e", 0.3), ink, [module, surface, key], 3);
  return {
    bg: module, surface, "surface-2": surface2, line: t.line, ink, "ink-2": ink2, "ink-3": ink3,
    accent, "accent-ink": readable(t["accent-ink"], lum(accent) > 0.2 ? "#000000" : "#ffffff", [accent], 4.5),
    "accent-text": accentText, link: accentText, "accent-ledge": mixHex(accent, "#000000", 0.58),
    "line-strong": readable(mixHex(t.line, ink, 0.4), ink, [module, surface, pressed], 3),
    focus, "focus-module": focus,
    danger: status.danger, ok: status.ok, warn: status.warn, "danger-ledge": mixHex(status.danger, "#000000", 0.58),
    case: frame, "case-ink": caseInk, "case-fill": caseFill,
    "case-ink-3": readable(mixHex(caseInk, frame, 0.68), caseInk, [frame, caseFill], 4.5),
    "case-line": readable(mixHex(caseInk, frame, 0.42), caseInk, [frame], 3),
    "case-key": mixHex(caseInk, frame, 0.16), "case-ledge": lightCase ? mixHex(caseInk, frame, 0.32) : mixHex(frame, "#000000", 0.5),
    "case-accent": readable(accent, caseInk, [frame], 3),
    "case-danger": readable(status.danger, caseInk, [frame], 4.5), "case-warn": readable(status.warn, caseInk, [frame], 4.5),
    key, ledge: dark ? mixHex(key, "#000000", 0.62) : mixHex(ink, lighter(module, surface), 0.2),
    "key-pressed": pressed, "key-pressed-ink": ink, "now-bg": nowBg,
    field: dark ? surface : lighter("#ffffff", module),
    "tip-bg": dark ? ink : lightCase ? tip : frame, "tip-ink": dark ? module : lightCase ? readable(t.bg, "#ffffff", [tip], 7) : caseInk
  };
}

// A preset's corner radius r sets the small steps of the scale; modules (18)
// and dialogs (22) keep theirs in every preset.
function radiusLines(r: string): string[] {
  const zero = parseFloat(r) === 0;
  return [
    `--radius-sm: max(calc(${r} - 2px), 0px);`,
    `--radius-key: ${zero ? "0px" : `calc(${r} + 2px)`};`,
    `--radius-lg: ${zero ? "0px" : `calc(${r} + 6px)`};`
  ];
}

// The declarations for one scheme's overrides, with every variable the
// design system derives from them. When the colours are hex, keysTokens()
// computes the derived set with its contrast floors; otherwise the mixes are
// left to the browser, and Chrome 109 falls back through withoutColorMix().
export function declarations(tokens: Tokens, scheme?: Scheme): string {
  const s = scheme ?? (HEX.test(tokens.bg || "") && contrast(tokens.bg, "#000000") < contrast(tokens.bg, "#ffffff") ? "dark" : "light");
  const lines = Object.entries(tokens).map(([key, value]) => `--${key}: ${value};`);
  const { radius: _radius, ...base } = schemeBase(tokens, s);
  if (Object.values(base).every((v) => HEX.test(v))) {
    const derived = keysTokens(base, s);
    for (const [key, value] of Object.entries(derived)) if (tokens[key] !== value) lines.push(`--${key}: ${value};`);
  } else {
    lines.push(
      `--line-strong: color-mix(in srgb, var(--line) 60%, var(--ink));`,
      `--ink-3: color-mix(in srgb, var(--ink-2) 90%, var(--bg));`,
      `--link: var(--accent); --accent-text: var(--accent);`,
      `--accent-ledge: color-mix(in srgb, var(--accent) 58%, #000000);`,
      `--key: color-mix(in srgb, var(--ink) ${s === "dark" ? 15 : 8.5}%, var(--bg));`,
      `--ledge: color-mix(in srgb, var(--ink) 20%, var(--bg));`,
      `--key-pressed: var(--surface-2); --key-pressed-ink: var(--ink);`
    );
  }
  if (tokens.accent) {
    lines.push(`--accent-soft: color-mix(in srgb, ${tokens.accent} 18%, var(--bg));`);
    lines.push(`--logo-bg: var(--accent);`);
    lines.push(`--logo-ink: var(--accent-ink);`);
  }
  if (tokens.radius) lines.push(...radiusLines(tokens.radius));
  return lines.join(" ");
}

// The stylesheet for the token overrides. A scheme's block applies to its
// own theme and to "system" when the OS matches it. `:root[data-theme]`
// outranks the design system's single-attribute rules.
export function tokenCss(tokens: SchemeTokens): string {
  const parts: string[] = [];
  if (tokens.light) {
    const d = declarations(tokens.light, "light");
    parts.push(`:root[data-theme="light"], :root[data-theme="system"] { ${d} }`);
  }
  if (tokens.dark) {
    const d = declarations(tokens.dark, "dark");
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
  const CSS = doc.defaultView?.CSS;
  if (typeof CSS?.supports === "function" && !CSS.supports(COLOR_MIX)) css = css.map(([id, text]) => [id, withoutColorMix(text)]);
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

// The preferences' look: the root element's data attributes and the theme
// sheets, with the custom CSS after the token overrides. Extension frames
// get the custom CSS only when the person turned that on. This device's
// e-ink look (eink.ts) replaces the synced theme's scheme, tokens and preset
// CSS, which would otherwise recolour regions it can't reach; custom CSS
// still wins. `data-motion` is off for the system's reduced motion as well
// as this device's Motion setting, so motion rules key off one attribute.
export function themeLook(prefs: Record<string, unknown>, custom = true) {
  const device = einkLook();
  const eink = device.dataset.eink === "on";
  const dataset: Record<string, string> = { ...Object.fromEntries(LOOK_KEYS.map((key) => [key, String(prefs[key] || LOOK_DEFAULTS[key])])), ...(eink && { theme: "light" }), ...device.dataset, motion: motionOff() ? "off" : "on" };
  const sheets: [id: string, text: string][] = [
    ["theme-tokens", eink ? "" : tokenCss(cleanSchemeTokens(prefs.theme_tokens))],
    ["preset-css", eink ? "" : presetCss(prefs.theme_style)],
    ["eink-css", device.css],
    ["custom-css", custom ? String(prefs.custom_css || "") : ""]
  ];
  return { dataset, sheets };
}

const applied = new WeakMap<Document, string>();

// A change of look after the first one crossfades the whole window at once,
// so no part catches up after the rest.
export function applyTheme(doc: Document, prefs: Record<string, unknown>) {
  const { dataset, sheets } = themeLook(prefs);
  const root = doc.documentElement;
  const apply = () => {
    Object.assign(root.dataset, dataset);
    setSheets(doc, sheets);
    applyFavicon(doc);
  };
  const look = JSON.stringify([dataset, sheets]);
  const before = applied.get(doc);
  applied.set(doc, look);
  const changed = before != null && before !== look;
  if (changed && !motionOff() && typeof doc.startViewTransition === "function") doc.startViewTransition(apply);
  else apply();
}

// The system's reduced motion can change while the window is open, with no
// change of preferences to apply the theme again.
if (typeof matchMedia === "function" && typeof document !== "undefined") {
  matchMedia("(prefers-reduced-motion: reduce)").addEventListener?.("change", () => {
    if (applied.has(document)) document.documentElement.dataset.motion = motionOff() ? "off" : "on";
  });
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
    css: typeof v.css === "string" ? v.css.slice(0, 20_000) : "",
    style: cleanStyle(v.style)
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
