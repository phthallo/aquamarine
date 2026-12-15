// Custom (hex) card colours. A preset gets its border and ink shade from
// --canvas-cN-line in CSS; a custom colour gets the same treatment here, so
// the cards, the phone list, the far-zoom rectangles and the export agree.
import { createSignal } from "solid-js";
import { contrast, mixHex } from "../theme";
import { presetVar } from "./model";

// A CSS colour as #rrggbb: hex, or the rgb() a computed style gives.
export function hexOf(css: string): string | null {
  const s = css.trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(s)) return `#${[...s.slice(1)].map((c) => c + c).join("")}`.toLowerCase();
  const m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(s);
  return m ? `#${m.slice(1, 4).map((v) => Number(v).toString(16).padStart(2, "0")).join("")}` : null;
}

// The border and stroke shade of a custom colour: the colour itself, mixed
// toward the text colour in 10% steps only as far as it takes to stand at
// 3:1 on the surface (WCAG 1.4.11). Anything unparsable is returned as is.
export function customLine(color: string, ink: string, surface: string): string {
  const [c, i, s] = [hexOf(color), hexOf(ink), hexOf(surface)];
  if (!c || !i || !s) return color;
  for (let k = 0; k <= 10; k++) {
    const mixed = mixHex(i, c, k / 10);
    if (contrast(mixed, s) >= 3) return mixed;
  }
  return i;
}

// The theme's text and surface colours, read again when the theme changes:
// the data-theme attribute, the system scheme, or a custom token sheet.
const [theme, setTheme] = createSignal({ ink: "", surface: "" });
let watching = false;
function readTheme() {
  const css = getComputedStyle(document.documentElement);
  setTheme({ ink: css.getPropertyValue("--ink").trim(), surface: css.getPropertyValue("--surface").trim() });
}
function themeColours() {
  if (!watching && typeof document !== "undefined") {
    watching = true;
    readTheme();
    new MutationObserver(readTheme).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style", "class"] });
    new MutationObserver(readTheme).observe(document.head, { childList: true, subtree: true, characterData: true });
    globalThis.matchMedia?.("(prefers-color-scheme: dark)").addEventListener?.("change", readTheme);
  }
  return theme();
}

// Inline style for an element with data-color: nothing for a preset (CSS
// handles those), the tint and line for a custom colour.
export function colourStyle(color: string | undefined): Record<string, string> {
  if (!color || presetVar(color)) return {};
  const { ink, surface } = themeColours();
  return { "--canvas-tint": color, "--canvas-line": customLine(color, ink, surface) };
}
