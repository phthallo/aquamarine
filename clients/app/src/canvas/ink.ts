// Pen strokes on a canvas. They are kept in the canvas file's top-level
// `x_aquamarine_ink` array, which Obsidian keeps on save (canvas plan, phase
// 0), as plain points; the smoothed outline is drawn from them.

import { INK } from "./merge";
import type { Canvas } from "./model";

export const MAX_POINTS = 2000;
// The three pen sizes, as the stroke's width in canvas pixels.
export const INK_SIZES = [2, 4, 8] as const;

// [x, y] for a stroke drawn without pressure, [x, y, pressure] for a pen.
export type InkPoint = [number, number] | [number, number, number];

export interface Stroke {
  id: string;
  points: InkPoint[];
  size: number;
  // A preset "1" to "6" or a hex colour; none draws in the ink colour.
  color?: string;
  // Drawn with a pen, so the points carry pressure.
  pen?: boolean;
}

export interface Sample { x: number; y: number; pressure?: number }

const half = (n: number) => Math.round(n * 2) / 2;
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

function strokeId() {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 16);
}

// The strokes of a parsed canvas file. Malformed entries are left out, so a
// file edited by hand still opens. A canvas edit that leaves the ink alone
// keeps its list, so the strokes read from it are kept too: a card dragged
// over hundreds of strokes does not read them all on each move.
const READ = new WeakMap<unknown[], { length: number; strokes: Stroke[] }>();
export function readInk(doc: Record<string, unknown>): Stroke[] {
  const raw = doc[INK];
  if (!Array.isArray(raw)) return [];
  let read = READ.get(raw);
  if (read?.length !== raw.length) READ.set(raw, (read = { length: raw.length, strokes: readStrokes(raw) }));
  return read.strokes;
}

// Each entry read once: a move rewrites only the strokes it moved, so the
// rest come back as the same objects.
const READ_ONE = new WeakMap<object, Stroke>();
function readStrokes(raw: unknown[]): Stroke[] {
  const strokes: Stroke[] = [];
  for (const s of raw as unknown[]) {
    if (!s || typeof s !== "object") continue;
    const known = READ_ONE.get(s);
    if (known) { strokes.push(known); continue; }
    const [id, points, size, color, pen] = ["id", "points", "size", "color", "pen"].map((k): unknown => Reflect.get(s, k));
    if (typeof id !== "string" || !id || !Array.isArray(points) || !finite(size) || size <= 0) continue;
    const kept = points.filter((p): p is InkPoint => Array.isArray(p) && (p.length === 2 || p.length === 3) && p.every(finite));
    if (!kept.length) continue;
    const stroke: Stroke = { id, points: kept, size, ...(typeof color === "string" && { color }), ...(pen === true && { pen: true }) };
    READ_ONE.set(s, stroke);
    READ_ONE.set(stroke, stroke);
    strokes.push(stroke);
  }
  return strokes;
}

// The strokes in `ids` moved by (dx, dy), rounded to the half pixel the
// points are kept to. The others stay the same objects.
export function moveStrokes(doc: Canvas, ids: ReadonlySet<string>, dx: number, dy: number): Canvas {
  const all = readInk(doc);
  const x = half(dx), y = half(dy);
  if ((!x && !y) || !all.some((s) => ids.has(s.id))) return doc;
  return writeInk(doc, all.map((s) => (ids.has(s.id) ? { ...s, points: s.points.map(([px, py, ...p]) => [half(px + x), half(py + y), ...p] as InkPoint) } : s)));
}

// A stroke's box with its width, as cards have.
export function strokeBox(stroke: Stroke) {
  const b = strokeBounds(stroke);
  return { x: b.minX, y: b.minY, width: b.maxX - b.minX, height: b.maxY - b.minY };
}

// The topmost stroke within `reach` canvas pixels of `at`, or null.
export function strokeAt(strokes: readonly Stroke[], at: Sample, reach: number): string | null {
  for (let i = strokes.length - 1; i >= 0; i--) if (erasedBy([strokes[i]], at, at, reach).length) return strokes[i].id;
  return null;
}

// The canvas file with `strokes` as its ink. Other keys are kept as they were;
// with no strokes the key is left out.
export function writeInk(doc: Canvas, strokes: Stroke[]): Canvas {
  const { [INK]: _old, ...rest } = doc;
  return strokes.length ? { ...rest, [INK]: strokes } : rest;
}

// A finished stroke from the samples of one pointer: points rounded to half a
// pixel, repeats dropped, and at most MAX_POINTS kept.
export function makeStroke(samples: Sample[], opts: { size: number; color?: string | undefined; pen: boolean; id?: string }): Stroke | null {
  const points: InkPoint[] = [];
  for (const s of samples) {
    if (!finite(s.x) || !finite(s.y)) continue;
    const x = half(s.x), y = half(s.y);
    const last = points.at(-1);
    if (last && last[0] === x && last[1] === y) continue;
    points.push(opts.pen ? [x, y, Math.round(Math.min(1, Math.max(0, s.pressure ?? 0.5)) * 100) / 100] : [x, y]);
  }
  if (!points.length) return null;
  return {
    id: opts.id ?? strokeId(),
    points: simplify(points, MAX_POINTS),
    size: opts.size,
    ...(opts.color !== undefined && { color: opts.color }),
    ...(opts.pen && { pen: true })
  };
}

// Ramer-Douglas-Peucker, with a tolerance that doubles from a quarter pixel
// until at most `max` points are left. The first and last points stay.
function simplify(points: InkPoint[], max: number): InkPoint[] {
  if (points.length <= max) return points;
  let tolerance = 0.25;
  for (;;) {
    const kept = rdp(points, tolerance);
    if (kept.length <= max) return kept;
    tolerance *= 2;
  }
}

function rdp(points: InkPoint[], tolerance: number): InkPoint[] {
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  for (let range = stack.pop(); range; range = stack.pop()) {
    const [from, to] = range;
    let worst = -1, index = -1;
    for (let i = from + 1; i < to; i++) {
      const d = segmentDistance(points[i], points[from], points[to]);
      if (d > worst) { worst = d; index = i; }
    }
    if (index > 0 && worst > tolerance) {
      keep[index] = 1;
      stack.push([from, index], [index, to]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

type XY = readonly [number, number, ...number[]];

// Distance from point p to the segment a-b.
function segmentDistance(p: XY, a: XY, b: XY) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

// Shortest distance between segments a-b and c-d.
function segmentsDistance(a: XY, b: XY, c: XY, d: XY) {
  const cross = (o: XY, p: XY, q: XY) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(a, b, c), d2 = cross(a, b, d), d3 = cross(c, d, a), d4 = cross(c, d, b);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  return Math.min(segmentDistance(c, a, b), segmentDistance(d, a, b), segmentDistance(a, c, d), segmentDistance(b, c, d));
}

export interface Box { minX: number; minY: number; maxX: number; maxY: number }

// Strokes are never changed in place (see readStrokes and moveStrokes), so
// each one's box is worked out once: the eraser checks every stroke per move.
const BOUNDS = new WeakMap<Stroke, Box>();
export function strokeBounds(stroke: Stroke): Box {
  let box = BOUNDS.get(stroke);
  if (!box) BOUNDS.set(stroke, (box = measure(stroke)));
  return box;
}

function measure(stroke: Stroke): Box {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of stroke.points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const pad = stroke.size / 2;
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

// The strokes the eraser touches as it moves from `from` to `to` with the
// given radius, in canvas pixels. The eraser removes whole strokes.
export function erasedBy(strokes: Stroke[], from: Sample, to: Sample, radius: number): string[] {
  const a: XY = [from.x, from.y], b: XY = [to.x, to.y];
  const hit: string[] = [];
  for (const stroke of strokes) {
    const reach = radius + stroke.size / 2;
    const box = strokeBounds(stroke);
    if (Math.max(a[0], b[0]) < box.minX - radius || Math.min(a[0], b[0]) > box.maxX + radius
      || Math.max(a[1], b[1]) < box.minY - radius || Math.min(a[1], b[1]) > box.maxY + radius) continue;
    const pts = stroke.points;
    let touched = pts.length === 1 && segmentDistance(pts[0], a, b) <= reach;
    for (let i = 1; !touched && i < pts.length; i++) touched = segmentsDistance(a, b, pts[i - 1], pts[i]) <= reach;
    if (touched) hit.push(stroke.id);
  }
  return hit;
}
