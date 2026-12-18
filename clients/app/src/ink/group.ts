// A group of strokes as it is stored, and the two steps that move it
// between pixels and text space, both in aquamarine-core via wasm: encoding
// a group drawn now, and placing a stored one on the text as it is laid out
// now.
import { ink_anchor, ink_encode, ink_place, ink_reanchor } from "../wasm/aquamarine_wasm.js";
import { wasmReady } from "../wasm";
import { charBoxes, offsetAt, type TextModel } from "./text";
import type { Sample } from "./stroke";

export interface Anchor { quote: string; prefix: string; suffix: string; start: number }

export interface InkData {
  v: 1;
  // "text": each point follows its own character, so a mark splits where
  // the words wrap. "pin": every point follows one character, so the group
  // keeps its shape, as a note in the margin. "box": the group follows a
  // box (an event's block, a day, an extension's keyed element), see ./box.ts.
  mode: "text" | "pin" | "box";
  // For a box, `quote` is the start of the box's text, which finds it again
  // when its key is gone.
  anchor: Anchor;
  // aquamarine-core `ink::encode`, counted from the anchor's first character,
  // or `ink_encode_box` for a box.
  strokes: string;
  // A box group's scale: "box" stretches with the box, "em" keeps its size
  // from `at`, its top-left corner as shares of the box's width and height.
  scale?: "box" | "em";
  at?: [number, number];
  // Stroke width in em of the first character.
  size: number;
  // A preset "1" to "6" or a hex colour; null draws in the ink colour.
  color: string | null;
  pen: boolean;
}

export const ready = wasmReady;

interface Origin { left: number; top: number }

// Share of a group's points that must sit on text for it to follow the
// words; fewer, and it is pinned as one shape.
const ON_TEXT = 0.6;
// Characters measured around the ones a group touches.
const SLACK = 2;
// The most characters one group anchors to.
const MAX_RANGE = 4000;
// How far above each point the words over it are looked up, in pixels.
const LOOK_UP = 10;

// The text offsets under up to 32 of the strokes' points.
function offsetsUnder(model: TextModel, strokes: Sample[][], origin: Origin) {
  const points = strokes.flat();
  const step = Math.max(1, Math.floor(points.length / 32));
  const out: { offset: number; point: Sample }[] = [];
  for (let i = 0; i < points.length; i += step) {
    const p = points[i];
    const offset = offsetAt(model, p.x + origin.left, p.y + origin.top);
    if (offset != null) out.push({ offset, point: p });
    // A point low under a line finds the next line; the words above are
    // measured too, and aquamarine-core picks between them.
    const above = offsetAt(model, p.x + origin.left, p.y + origin.top - LOOK_UP);
    if (above != null && above !== offset) out.push({ offset: above, point: p });
  }
  return out;
}

// A stroke that ends near where it began, as a circle round a word. Its
// group is pinned whole: split where the words wrap, it is no longer a circle.
function closed(stroke: Sample[]): boolean {
  if (stroke.length < 8) return false;
  const xs = stroke.map((p) => p.x), ys = stroke.map((p) => p.y);
  const size = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const [a, b] = [stroke[0], stroke[stroke.length - 1]];
  return size > 12 && Math.hypot(a.x - b.x, a.y - b.y) < size * 0.3;
}

function rows(strokes: Sample[][]): Float64Array {
  const out: number[] = [];
  strokes.forEach((s, i) => {
    if (i) out.push(NaN, NaN, NaN);
    for (const p of s) out.push(p.x, p.y, p.pressure ?? -1);
  });
  return Float64Array.from(out);
}

// The stored group for strokes drawn over `model`, in pixels from
// `origin` (the container's corner in client pixels); null when there is
// no text to anchor to.
export function encodeGroup(model: TextModel, strokes: Sample[][], origin: Origin, opts: { size: number; color: string | null; pen: boolean }): InkData | null {
  if (!model.text.length || !strokes.length) return null;
  const under = offsetsUnder(model, strokes, origin);
  // Nothing under the pen: below or beside all the text, so the group is
  // pinned to the last character.
  const offsets = under.length ? under.map((u) => u.offset) : [model.text.length];
  let start = Math.max(0, Math.min(...offsets) - SLACK);
  const end = Math.min(model.text.length, Math.max(...offsets) + SLACK, start + MAX_RANGE);
  if (end <= start) start = Math.max(0, end - 1);
  const boxes = charBoxes(model, start, end, origin);
  // On text: the point is in the band of some character of the range, from
  // a little above its line to the underline space below it. The caret
  // lookup is not used for this, as a point low under a line finds the next.
  let on = 0;
  for (const { point } of under) {
    for (let i = 0; i < boxes.length; i += 5) {
      const [left, right, top, em] = [boxes[i], boxes[i + 1], boxes[i + 2], boxes[i + 3]];
      if (point.y >= top - em * 0.3 && point.y <= top + em * 1.75 && point.x >= left - em && point.x <= right + em) { on++; break; }
    }
  }
  const mode = under.length && on / under.length >= ON_TEXT && !strokes.some(closed) ? "text" : "pin";
  const encoded = ink_encode(rows(strokes), boxes, mode === "pin");
  if (!encoded) return null;
  const { strokes: data, first, last } = JSON.parse(encoded) as { strokes: string; first: number; last: number };
  const anchor = JSON.parse(ink_anchor(model.text, start + first, start + last + 1)) as Anchor;
  const em = boxes[first * 5 + 3] || 16;
  return { v: 1, mode, anchor, strokes: data, size: Math.round((opts.size / em) * 1000) / 1000, color: opts.color, pen: opts.pen };
}

export interface Placed {
  // Segments of [x, y, pressure] in pixels from the container's corner.
  segments: number[][][];
  // The stroke width in pixels.
  width: number;
  exact: boolean;
}

// Where a stored group is drawn on the text as laid out now, or null when
// its words are gone (Loose ink).
export function placeGroup(model: TextModel, data: InkData, origin: Origin, width: number): Placed | null {
  const at = ink_reanchor(model.text, JSON.stringify(data.anchor));
  if (at.length < 3) return null;
  const [start, end, exact] = at;
  if (end <= start) return null;
  const boxes = charBoxes(model, start, end, origin);
  const flat = ink_place(data.strokes, boxes, data.anchor.quote.length);
  const segments: number[][][] = [[]];
  for (let i = 0; i + 2 < flat.length; i += 3) {
    if (Number.isNaN(flat[i])) segments.push([]);
    else segments[segments.length - 1].push([flat[i], flat[i + 1], flat[i + 2]]);
  }
  const shown = segments.filter((s) => s.length);
  if (data.mode === "pin" && width > 0) {
    // A pinned group past the right edge moves left to fit.
    const right = Math.max(...shown.flat().map((p) => p[0]));
    const over = right - width;
    if (over > 0) for (const p of shown.flat()) p[0] = Math.max(0, p[0] - over);
  }
  return { segments: shown, width: data.size * (boxes[3] || 16), exact: exact === 1 };
}

// A loose group drawn on its own, as it was when the words were there: on a
// line of its quote's length at 16 px.
export function looseGroup(data: InkData): Placed {
  const n = Math.max(1, data.anchor.quote.length);
  const boxes = new Float64Array(n * 5);
  for (let i = 0; i < n; i++) boxes.set([i * 8, i * 8 + 8, 0, 16, 0], i * 5);
  const flat = ink_place(data.strokes, boxes, n);
  const segments: number[][][] = [[]];
  for (let i = 0; i + 2 < flat.length; i += 3) {
    if (Number.isNaN(flat[i])) segments.push([]);
    else segments[segments.length - 1].push([flat[i], flat[i + 1], flat[i + 2]]);
  }
  return { segments: segments.filter((s) => s.length), width: data.size * 16, exact: false };
}
