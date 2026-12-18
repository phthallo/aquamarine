// Ink tied to a box rather than to words: an event's block, a calendar day,
// an extension's element marked `data-ink-key`. The points are kept by
// aquamarine-core (`ink::to_box`, `ink::place_box`) via wasm.
//
// A group that spans most of the box's width (a strike or an underline
// across a block) stretches with the box. Any other group keeps its size:
// its top-left corner is kept as a share of the box, so it stays at the
// same place in it, and it shrinks only when the box gets too small for it.
import { ink_encode_box, ink_place_box } from "../wasm/aquamarine_wasm.js";
import type { InkData, Placed } from "./group";
import type { Sample } from "./stroke";

// A box in pixels from the surface's corner, with its font size.
export interface Rect { left: number; top: number; width: number; height: number; em: number }

// Share of the box's width a group spans to stretch with it.
const ACROSS = 0.6;
// Characters of the box's text kept to find it again.
const QUOTE = 64;

function rows(strokes: Sample[][], dx: number, dy: number): Float64Array {
  const out: number[] = [];
  strokes.forEach((s, i) => {
    if (i) out.push(NaN, NaN, NaN);
    for (const p of s) out.push(p.x - dx, p.y - dy, p.pressure ?? -1);
  });
  return Float64Array.from(out);
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));

// The stored group for strokes drawn over `box`, both in pixels from the
// surface's corner; null when nothing is left of them.
export function encodeBox(strokes: Sample[][], box: Rect, text: string, opts: { size: number; color: string | null; pen: boolean }): InkData | null {
  const points = strokes.flat();
  if (!points.length || box.width <= 0 || box.height <= 0) return null;
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  const across = Math.max(...xs) - x0 >= box.width * ACROSS;
  const at: [number, number] = [clamp((x0 - box.left) / box.width), clamp((y0 - box.top) / box.height)];
  // Kept from the box's corner when stretched, else from where the group starts in it.
  const [ox, oy] = across ? [box.left, box.top] : [box.left + at[0] * box.width, box.top + at[1] * box.height];
  const encoded = ink_encode_box(rows(strokes, ox, oy), box.width, box.height, box.em, across);
  if (!encoded) return null;
  return {
    v: 1, mode: "box", anchor: { quote: text.trim().slice(0, QUOTE), prefix: "", suffix: "", start: 0 }, strokes: encoded,
    scale: across ? "box" : "em", ...(!across && { at }),
    size: Math.round((opts.size / (box.em || 16)) * 1000) / 1000, color: opts.color, pen: opts.pen
  };
}

// Where a stored box group is drawn in `box` as laid out now.
export function placeBox(data: InkData, box: Rect): Placed | null {
  const stretch = data.scale === "box";
  const at = data.at ?? [0, 0];
  const left = stretch ? box.left : box.left + at[0] * box.width;
  const top = stretch ? box.top : box.top + at[1] * box.height;
  const flat = ink_place_box(data.strokes, left, top, box.left + box.width - left, box.top + box.height - top, box.em, stretch);
  if (!flat.length) return null;
  const fit = flat[0];
  const segments: number[][][] = [[]];
  for (let i = 1; i + 2 < flat.length; i += 3) {
    if (Number.isNaN(flat[i])) segments.push([]);
    else segments[segments.length - 1].push([flat[i], flat[i + 1], flat[i + 2]]);
  }
  return { segments: segments.filter((s) => s.length), width: data.size * (box.em || 16) * fit, exact: true };
}
