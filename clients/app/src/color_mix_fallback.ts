// Chrome 109 (the Supernote's WebView) has no color-mix(), and a value that
// uses one over var() still parses there, then computes to nothing. These
// helpers give each color-mix() a colour such browsers can draw: the exact
// mix when both colours are hex (or one is transparent); otherwise, for text,
// lines and fills, the colour that isn't transparent, and for backgrounds and
// custom properties, the colour with more weight (the second on a tie). A
// tint over the page becomes the page, so text keeps its contrast and only
// faint fills are lost.

export const COLOR_MIX = "(color: color-mix(in srgb, red, red))";
export const NO_COLOR_MIX = `not ${COLOR_MIX}`;

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const FOREGROUND = /^(?:color|fill|stroke|caret-color|outline(?:-color)?|text-decoration(?:-color)?|text-emphasis-color|column-rule(?:-color)?|border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-color)?)$/i;

function rgb(hex: string) {
  let h = hex.slice(1);
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

// Splits on commas outside parentheses.
function args(inner: string) {
  const out: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) { out.push(inner.slice(start, i).trim()); start = i + 1; }
  }
  out.push(inner.slice(start).trim());
  return out;
}

function operand(text: string) {
  const m = /^(?:(\d+(?:\.\d+)?)%\s+)?([\s\S]*?)(?:\s+(\d+(?:\.\d+)?)%)?$/.exec(text)!;
  const weight = m[1] ?? m[3];
  return { color: m[2].trim(), weight: weight === undefined ? null : Number(weight) / 100 };
}

function mix(inner: string, foreground: boolean) {
  const parts = args(inner);
  if (parts.length !== 3) return parts[parts.length - 1];
  const a = operand(parts[1]), b = operand(parts[2]);
  const p = a.weight ?? (b.weight === null ? 0.5 : 1 - b.weight);
  const ca = a.color.toLowerCase(), cb = b.color.toLowerCase();
  if (HEX.test(ca) && HEX.test(cb)) {
    const [x, y] = [rgb(ca), rgb(cb)];
    return "#" + x.map((v, i) => Math.round(v * p + y[i] * (1 - p)).toString(16).padStart(2, "0")).join("");
  }
  if (HEX.test(ca) && cb === "transparent") return `rgba(${rgb(ca).join(", ")}, ${+p.toFixed(3)})`;
  if (ca === "transparent" && HEX.test(cb)) return `rgba(${rgb(cb).join(", ")}, ${+(1 - p).toFixed(3)})`;
  if (foreground && cb === "transparent") return a.color;
  if (foreground && ca === "transparent") return b.color;
  return p > 0.5 ? a.color : b.color;
}

function replaceMixes(value: string, foreground: boolean): string {
  const at = value.search(/color-mix\(/i);
  if (at < 0) return value;
  const open = at + "color-mix(".length;
  let depth = 1, i = open;
  for (; i < value.length && depth; i++) {
    if (value[i] === "(") depth++;
    else if (value[i] === ")") depth--;
  }
  if (depth) return value;
  // Inner mixes first, so a mix of a mix has plain colours to pick from.
  const inner = replaceMixes(value.slice(open, i - 1), foreground);
  return value.slice(0, at) + mix(inner, foreground) + replaceMixes(value.slice(i), foreground);
}

// The value to use for `prop: value` where color-mix() is missing.
export function colorMixFallback(prop: string, value: string): string {
  return replaceMixes(value, FOREGROUND.test(prop.trim()));
}

// The same for every declaration in a block of CSS text.
export function withoutColorMix(css: string): string {
  return css.replace(/([-\w]+)(\s*:\s*)([^;{}]*color-mix\([^;{}]*)/g, (_m, prop: string, colon: string, value: string) =>
    prop + colon + colorMixFallback(prop, value));
}
