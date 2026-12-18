// Pen strokes on a canvas (the stroke model is ../ink/stroke.ts). They are
// kept in the canvas file's top-level `x_aquamarine_ink` array, which
// Obsidian keeps on save (canvas plan, phase 0).

import { half, moveStroke, readStrokes, type Stroke } from "~/ink/stroke";
import { INK } from "./merge";
import type { Canvas } from "./model";

export { erasedBy, INK_SIZES, makeStroke, MAX_POINTS, strokeAt, strokeBounds, strokeBox, type InkPoint, type Sample, type Stroke } from "~/ink/stroke";

// The strokes of a parsed canvas file. A canvas edit that leaves the ink
// alone keeps its list, so the strokes read from it are kept too: a card
// dragged over hundreds of strokes does not read them all on each move.
const READ = new WeakMap<unknown[], { length: number; strokes: Stroke[] }>();
export function readInk(doc: Record<string, unknown>): Stroke[] {
  const raw = doc[INK];
  if (!Array.isArray(raw)) return [];
  let read = READ.get(raw);
  if (read?.length !== raw.length) READ.set(raw, (read = { length: raw.length, strokes: readStrokes(raw) }));
  return read.strokes;
}

// The strokes in `ids` moved by (dx, dy), rounded to the half pixel the
// points are kept to. The others stay the same objects.
export function moveStrokes(doc: Canvas, ids: ReadonlySet<string>, dx: number, dy: number): Canvas {
  const all = readInk(doc);
  const x = half(dx), y = half(dy);
  if ((!x && !y) || !all.some((s) => ids.has(s.id))) return doc;
  return writeInk(doc, all.map((s) => (ids.has(s.id) ? moveStroke(s, x, y) : s)));
}

// The canvas file with `strokes` as its ink. Other keys are kept as they were;
// with no strokes the key is left out.
export function writeInk(doc: Canvas, strokes: Stroke[]): Canvas {
  const { [INK]: _old, ...rest } = doc;
  return strokes.length ? { ...rest, [INK]: strokes } : rest;
}
