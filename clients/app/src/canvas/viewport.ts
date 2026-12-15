// Where the canvas is looked at from, and what is drawn at that view. A
// point on the canvas at (cx, cy) is on screen at (cx * zoom + x, cy * zoom + y),
// relative to the surface element's top left corner. The surface is moved
// with one CSS transform, so cards never re-render on a pan.
//
// Levels of detail, culling margin and card caps are the phase 0
// measurements in docs/audit/2026-12-15-canvas-plan.md ("Phase 0 measurements").

export interface View { x: number; y: number; zoom: number }
export interface Box { x: number; y: number; width: number; height: number }

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 4;
// Full cards from this zoom up; title-only cards from TITLE_ZOOM up to it;
// below TITLE_ZOOM every card is a rectangle in one 2D canvas.
const FULL_ZOOM = 0.5;
const TITLE_ZOOM = 0.2;
// The most cards in the DOM before the next level down is used.
export const DOM_CAP = { desktop: 300, phone: 150 } as const;
// Cards this far outside the view, as a share of its width and height, are
// still drawn, so a short pan shows no gap.
export const MARGIN = 0.25;

export type Level = "full" | "title" | "rects";

const clampZoom =(zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

export function toCanvas(view: View, sx: number, sy: number) {
  return { x: (sx - view.x) / view.zoom, y: (sy - view.y) / view.zoom };
}

export function toScreen(view: View, cx: number, cy: number) {
  return { x: cx * view.zoom + view.x, y: cy * view.zoom + view.y };
}

export function panBy(view: View, dx: number, dy: number): View {
  return { ...view, x: view.x + dx, y: view.y + dy };
}

// Zoom by `factor` about the screen point (sx, sy), which stays under the
// pointer.
export function zoomAt(view: View, sx: number, sy: number, factor: number): View {
  const zoom = clampZoom(view.zoom * factor);
  const at = toCanvas(view, sx, sy);
  return { zoom, x: sx - at.x * zoom, y: sy - at.y * zoom };
}

// The zoom factor for one wheel event: a notch of a mouse wheel (100 px, or
// 3 lines) is about 1.2×, and a trackpad's small deltas zoom smoothly.
export function wheelFactor(deltaY: number, deltaMode: number) {
  const px = deltaMode === 1 ? deltaY * 33 : deltaMode === 2 ? deltaY * 800 : deltaY;
  return Math.exp(-Math.max(-300, Math.min(300, px)) * 0.0018);
}

export function bounds(boxes: readonly Box[]): Box | null {
  if (!boxes.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const b of boxes) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

// The view that shows every box in a `width`×`height` surface with `pad`
// pixels around, never zoomed in past 1. An empty canvas is shown at 1 with
// its origin in the middle.
export function fit(boxes: readonly Box[], width: number, height: number, pad = 48): View {
  const b = bounds(boxes);
  if (!b) return { x: width / 2, y: height / 2, zoom: 1 };
  const zoom = clampZoom(Math.min(1, (width - pad * 2) / Math.max(b.width, 1), (height - pad * 2) / Math.max(b.height, 1)));
  return { zoom, x: width / 2 - (b.x + b.width / 2) * zoom, y: height / 2 - (b.y + b.height / 2) * zoom };
}

// The part of the canvas drawn for a `width`×`height` surface, the margin
// included, in canvas coordinates.
export function drawnRect(view: View, width: number, height: number, margin = MARGIN): Box {
  const from = toCanvas(view, -width * margin, -height * margin);
  return { x: from.x, y: from.y, width: (width * (1 + margin * 2)) / view.zoom, height: (height * (1 + margin * 2)) / view.zoom };
}

export const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// The indexes of the boxes that overlap `rect`. A linear scan: under 1 ms at
// 2,000 boxes, measured in phase 0.
export function cull(boxes: readonly Box[], rect: Box): number[] {
  const out: number[] = [];
  boxes.forEach((b, i) => { if (overlaps(b, rect)) out.push(i); });
  return out;
}

// Which cards stay mounted. `seen` maps each mounted id to the step it was
// last visible at. Every id in `visible` is mounted and marked `step`; the
// rest stay until there are more than `cap`, when the least recently
// visible go first. Returns a new map.
export function keepMounted(seen: ReadonlyMap<string, number>, visible: Iterable<string>, cap: number, step: number): Map<string, number> {
  const next = new Map(seen);
  for (const id of visible) next.set(id, step);
  if (next.size <= cap) return next;
  const oldest = [...next].filter(([, at]) => at !== step).sort((a, b) => a[1] - b[1]);
  for (const [id] of oldest.slice(0, next.size - cap)) next.delete(id);
  return next;
}

// How cards are drawn at `zoom` with `drawn` of them in the drawn rect. Past
// the cap, the next level down is used, as stacked or small cards put many
// in view at any zoom.
export function levelFor(zoom: number, drawn: number, cap: number): Level {
  const level: Level = zoom >= FULL_ZOOM ? "full" : zoom >= TITLE_ZOOM ? "title" : "rects";
  if (drawn <= cap || level === "rects") return level;
  return level === "full" ? "title" : "rects";
}

export const transformCss = (view: View) => `translate(${view.x}px, ${view.y}px) scale(${view.zoom})`;

// Tab order: top to bottom, then left to right among cards whose tops are
// within half the shorter card's height of each other, as a row is read.
export function readingOrder(boxes: readonly Box[]): number[] {
  const order = boxes.map((_, i) => i).sort((a, b) => boxes[a].y - boxes[b].y || boxes[a].x - boxes[b].x);
  const rows: number[][] = [];
  for (const i of order) {
    const row = rows.at(-1);
    const first = row && boxes[row[0]];
    if (row && first && boxes[i].y - first.y < Math.min(first.height, boxes[i].height) / 2) row.push(i);
    else rows.push([i]);
  }
  return rows.flatMap((row) => row.sort((a, b) => boxes[a].x - boxes[b].x));
}

// The view a canvas opens at: everything fitted, except on a phone, where a
// fit below the title level opens at that level instead, with the first
// card in reading order at the top left. `cards` leaves out groups.
export function openingView(boxes: readonly Box[], cards: readonly Box[], width: number, height: number, phone: boolean, pad = 16, fitPad?: number): View {
  const all = fit(boxes, width, height, fitPad);
  if (!phone || all.zoom >= TITLE_ZOOM || !cards.length) return all;
  const first = cards[readingOrder(cards)[0]];
  // The first card clears the floating title as a fit does.
  return { zoom: TITLE_ZOOM, x: pad - first.x * TITLE_ZOOM, y: (fitPad ?? pad) - first.y * TITLE_ZOOM };
}
