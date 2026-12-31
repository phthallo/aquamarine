// Changes to a canvas, each returning a new canvas and leaving the one given
// as it was, so a change can be undone by putting the old one back. Fields
// this app does not know stay on the nodes and edges they were on. Pen
// strokes (./ink.ts) are moved, copied and deleted by id alongside the cards,
// and free arrows (./arrows.ts) are copied and deleted with the cards they
// are attached to.

import { BACKGROUND_FIELD, nodeId, SHAPE_FIELD, type Arrow, type At, type Background, type Canvas, type CanvasEdge, type CanvasNode, type FreeArrow, type Shape, type Side } from "./model";
import { freeArrows, writeArrows } from "./arrows";
import { moveStrokes, readInk, strokeBox, writeInk, type InkPoint, type Stroke } from "./ink";
import { bounds, type Box } from "./viewport";

const MIN_WIDTH = 60;
const MIN_HEIGHT = 40;
// Space a group leaves around its cards, and the step a duplicate is offset by.
const GROUP_PAD = 24;
const DUPLICATE_STEP = 24;

export { nodeId };

const contains = (outer: Box, inner: Box) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;

// The cards inside a group: those whose box lies wholly within it.
export function inGroup(canvas: Canvas, groupId: string): string[] {
  const group = canvas.nodes.find((n) => n.id === groupId);
  if (!group || group.type !== "group") return [];
  return canvas.nodes.filter((n) => n.id !== groupId && contains(group, n)).map((n) => n.id);
}

// The ids that move with `ids`: each moved group takes the cards and strokes
// inside it.
export function moving(canvas: Canvas, ids: readonly string[]): Set<string> {
  const out = new Set(ids);
  for (const id of ids) {
    const group = canvas.nodes.find((n) => n.id === id);
    if (group?.type !== "group") continue;
    for (const inner of inGroup(canvas, id)) out.add(inner);
    for (const s of readInk(canvas)) if (contains(group, strokeBox(s))) out.add(s.id);
  }
  return out;
}

// Cards land on whole pixels, and strokes move by the rounded step, so a
// mixed selection keeps its layout.
export function moveNodes(canvas: Canvas, ids: readonly string[], dx: number, dy: number): Canvas {
  if (!dx && !dy) return canvas;
  const all = moving(canvas, ids);
  const nodes = canvas.nodes.map((n) => (all.has(n.id) ? { ...n, x: Math.round(n.x + dx), y: Math.round(n.y + dy) } : n));
  const out = moveStrokes({ ...canvas, nodes }, all, Math.round(dx), Math.round(dy));
  // A free arrow in `ids` moves its point ends; its card ends follow the cards.
  const arrows = freeArrows(out);
  if (!arrows.some((a) => all.has(a.id))) return out;
  const shift = (p: At): At => [p[0] + Math.round(dx), p[1] + Math.round(dy)];
  return writeArrows(out, arrows.map((a) => (all.has(a.id) ? { ...a, ...(a.from && { from: shift(a.from) }), ...(a.to && { to: shift(a.to) }) } : a)));
}

export function resizeNode(canvas: Canvas, id: string, width: number, height: number): Canvas {
  return { ...canvas, nodes: canvas.nodes.map((n) => (n.id === id ? { ...n, width: Math.max(MIN_WIDTH, Math.round(width)), height: Math.max(MIN_HEIGHT, Math.round(height)) } : n)) };
}

// Removes the nodes and strokes, and every arrow to or from the nodes.
export function deleteNodes(canvas: Canvas, ids: readonly string[]): Canvas {
  const gone = new Set(ids);
  const ink = readInk(canvas);
  const touches = (a: Arrow) => gone.has(a.fromNode as string) || gone.has(a.toNode as string);
  const arrows = freeArrows(canvas);
  let out: Canvas = { ...canvas, nodes: canvas.nodes.filter((n) => !gone.has(n.id)), edges: canvas.edges.filter((e) => !touches(e)) };
  if (arrows.some(touches)) out = writeArrows(out, arrows.filter((a) => !touches(a)));
  return ink.some((s) => gone.has(s.id)) ? writeInk(out, ink.filter((s) => !gone.has(s.id))) : out;
}

// Copies, with new ids, of the free arrows whose card ends are all keys of
// `map` (at least one), each card end moved to the card `map` names and
// each point end moved by (dx, dy).
function copyArrows(canvas: Canvas, map: ReadonlyMap<string, string>, dx: number, dy: number): FreeArrow[] {
  const shift = (p: At): At => [p[0] + dx, p[1] + dy];
  return freeArrows(canvas).flatMap((a) => {
    const cards = [a.fromNode, a.toNode].filter((n): n is string => typeof n === "string");
    if (!cards.length || !cards.every((n) => map.has(n))) return [];
    const out: FreeArrow = { ...a, id: nodeId() };
    if (a.fromNode) out.fromNode = map.get(a.fromNode)!; else if (a.from) out.from = shift(a.from);
    if (a.toNode) out.toNode = map.get(a.toNode)!; else if (a.to) out.to = shift(a.to);
    return [out];
  });
}
const addArrows = (canvas: Canvas, arrows: FreeArrow[]) => (arrows.length ? writeArrows(canvas, [...freeArrows(canvas), ...arrows]) : canvas);

// Copies of the strokes in `ids` with new ids, moved by (dx, dy).
function copyStrokes(canvas: Canvas, ids: ReadonlySet<string>, dx: number, dy: number) {
  return readInk(canvas).filter((s) => ids.has(s.id)).map((s) => ({ ...s, id: nodeId(), points: s.points.map(([x, y, ...p]) => [x + dx, y + dy, ...p] as InkPoint) }));
}

// `canvas` with `strokes` added on top of its own.
const addStrokes = (canvas: Canvas, strokes: Stroke[]) => (strokes.length ? writeInk(canvas, [...readInk(canvas), ...strokes]) : canvas);

// Copies of the nodes, a step down and right, with copies of the edges
// between them. Returns the canvas and the copies' ids.
export function duplicateNodes(canvas: Canvas, ids: readonly string[]): { canvas: Canvas; ids: string[] } {
  const chosen = new Set(ids);
  const map = new Map<string, string>();
  const copies: CanvasNode[] = [];
  for (const n of canvas.nodes) {
    if (!chosen.has(n.id)) continue;
    const id = nodeId();
    map.set(n.id, id);
    copies.push({ ...n, id, x: n.x + DUPLICATE_STEP, y: n.y + DUPLICATE_STEP });
  }
  const edges: CanvasEdge[] = canvas.edges
    .filter((e) => map.has(e.fromNode) && map.has(e.toNode))
    .map((e) => ({ ...e, id: nodeId(), fromNode: map.get(e.fromNode)!, toNode: map.get(e.toNode)! }));
  const strokes = copyStrokes(canvas, chosen, DUPLICATE_STEP, DUPLICATE_STEP);
  const arrows = copyArrows(canvas, map, DUPLICATE_STEP, DUPLICATE_STEP);
  return { canvas: addArrows(addStrokes({ ...canvas, nodes: [...canvas.nodes, ...copies], edges: [...canvas.edges, ...edges] }, strokes), arrows), ids: [...copies, ...strokes].map((c) => c.id) };
}

// A group drawn around the nodes and strokes, placed behind the first of the
// nodes so it does not cover them. Returns the canvas and the group's id.
export function groupAround(canvas: Canvas, ids: readonly string[], label = ""): { canvas: Canvas; id: string } | null {
  const b = bounds(itemBoxes(canvas, ids));
  if (!b) return null;
  const id = nodeId();
  const group: CanvasNode = { id, type: "group", x: b.x - GROUP_PAD, y: b.y - GROUP_PAD, width: b.width + GROUP_PAD * 2, height: b.height + GROUP_PAD * 2, ...(label ? { label } : {}) };
  // Strokes are drawn over every card, so a group of strokes only goes at the back.
  const at = Math.max(0, canvas.nodes.findIndex((n) => ids.includes(n.id)));
  const nodes = [...canvas.nodes];
  nodes.splice(at, 0, group);
  return { canvas: { ...canvas, nodes }, id };
}

// Node order is drawing order: last is on top.
export function restack(canvas: Canvas, ids: readonly string[], to: "front" | "back"): Canvas {
  const chosen = new Set(ids);
  const picked = canvas.nodes.filter((n) => chosen.has(n.id));
  const rest = canvas.nodes.filter((n) => !chosen.has(n.id));
  return { ...canvas, nodes: to === "front" ? [...rest, ...picked] : [...picked, ...rest] };
}

export function addEdge(canvas: Canvas, fromNode: string, toNode: string, fromSide?: Side, toSide?: Side): { canvas: Canvas; id: string } | null {
  if (fromNode === toNode) return null;
  const id = nodeId();
  const edge: CanvasEdge = { id, fromNode, toNode, ...(fromSide ? { fromSide } : {}), ...(toSide ? { toSide } : {}) };
  return { canvas: { ...canvas, edges: [...canvas.edges, edge] }, id };
}

// `f` applied to the edges and the free arrows.
function eachArrow(canvas: Canvas, f: <T extends Arrow>(list: T[]) => T[]): Canvas {
  const arrows = freeArrows(canvas);
  const out = { ...canvas, edges: f(canvas.edges) };
  return arrows.length ? writeArrows(out, f(arrows)) : out;
}

export function labelEdge(canvas: Canvas, id: string, label: string): Canvas {
  return eachArrow(canvas, (list) => list.map((e) => {
    if (e.id !== id) return e;
    const { label: _old, ...rest } = e;
    return (label.trim() ? { ...rest, label: label.trim() } : rest) as typeof e;
  }));
}

// Removes edges and free arrows.
export function deleteEdges(canvas: Canvas, ids: readonly string[]): Canvas {
  const gone = new Set(ids);
  return eachArrow(canvas, (list) => list.filter((e) => !gone.has(e.id)));
}

export type NewKind = "text" | Shape | "frame";
export const SHAPE_NAMES: Record<NewKind, string> = { text: "Text", rectangle: "Rectangle", ellipse: "Ellipse", diamond: "Diamond", sticky: "Sticky note", frame: "Frame" };
const NEW_SIZE: Record<NewKind, { width: number; height: number }> = {
  text: { width: 240, height: 120 },
  rectangle: { width: 200, height: 120 },
  ellipse: { width: 200, height: 140 },
  diamond: { width: 200, height: 160 },
  sticky: { width: 200, height: 200 },
  frame: { width: 480, height: 320 }
};

// A new empty card of `kind` centred on `at`. A sticky note starts yellow;
// a frame is a JSON Canvas group named "Frame".
export function newNode(kind: NewKind, at: { x: number; y: number }): CanvasNode {
  const { width, height } = NEW_SIZE[kind];
  const box = { id: nodeId(), x: Math.round(at.x - width / 2), y: Math.round(at.y - height / 2), width, height };
  if (kind === "frame") return { ...box, type: "group", label: "Frame" };
  if (kind === "text") return { ...box, type: "text", text: "" };
  return { ...box, type: "text", text: "", [SHAPE_FIELD]: kind, ...(kind === "sticky" ? { color: "3" } : {}) };
}

// The boxes of the nodes and strokes in `ids`.
export function itemBoxes(canvas: Canvas, ids: Iterable<string>): Box[] {
  const chosen = new Set(ids);
  return [...canvas.nodes.filter((n) => chosen.has(n.id)), ...readInk(canvas).filter((s) => chosen.has(s.id)).map(strokeBox)];
}

// Sets or, with undefined, clears the colour of the nodes and edges.
export function recolour(canvas: Canvas, ids: readonly string[], color: string | undefined): Canvas {
  const chosen = new Set(ids);
  const paint = <T extends { id: string; color?: string }>(item: T): T => {
    if (!chosen.has(item.id)) return item;
    const { color: _old, ...rest } = item;
    return (color ? { ...rest, color } : rest) as T;
  };
  return eachArrow({ ...canvas, nodes: canvas.nodes.map(paint) }, (list) => list.map(paint));
}

export function setBackground(canvas: Canvas, background: Background): Canvas {
  const { [BACKGROUND_FIELD]: _old, ...rest } = canvas;
  return (background === "dots" ? rest : { ...rest, [BACKGROUND_FIELD]: background }) as Canvas;
}

// The nodes, the edges between them and the strokes, as a canvas of its
// own: what a copy puts on the clipboard.
export function extract(canvas: Canvas, ids: readonly string[]): Canvas {
  const chosen = moving(canvas, ids);
  const piece = { nodes: canvas.nodes.filter((n) => chosen.has(n.id)), edges: canvas.edges.filter((e) => chosen.has(e.fromNode) && chosen.has(e.toNode)) };
  const same = new Map([...chosen].map((id) => [id, id]));
  return writeInk(addArrows(piece, copyArrows(canvas, same, 0, 0)), readInk(canvas).filter((s) => chosen.has(s.id)));
}

// `piece` added with new ids, its middle at `at`. Returns the canvas and the
// new nodes' and strokes' ids.
export function insert(canvas: Canvas, piece: Canvas, at: { x: number; y: number }): { canvas: Canvas; ids: string[] } {
  const strokeIds = new Set(readInk(piece).map((s) => s.id));
  const b = bounds(itemBoxes(piece, [...piece.nodes.map((n) => n.id), ...strokeIds]));
  if (!b) return { canvas, ids: [] };
  const dx = Math.round(at.x - (b.x + b.width / 2)), dy = Math.round(at.y - (b.y + b.height / 2));
  const map = new Map(piece.nodes.map((n) => [n.id, nodeId()]));
  const nodes = piece.nodes.map((n) => ({ ...n, id: map.get(n.id)!, x: n.x + dx, y: n.y + dy }));
  const edges = piece.edges.filter((e) => map.has(e.fromNode) && map.has(e.toNode)).map((e) => ({ ...e, id: nodeId(), fromNode: map.get(e.fromNode)!, toNode: map.get(e.toNode)! }));
  const strokes = copyStrokes(piece, strokeIds, dx, dy);
  const arrows = copyArrows(piece, map, dx, dy);
  return { canvas: addArrows(addStrokes({ ...canvas, nodes: [...canvas.nodes, ...nodes], edges: [...canvas.edges, ...edges] }, strokes), arrows), ids: [...nodes, ...strokes].map((n) => n.id) };
}

// Where `box` can go without overlapping a card in `nodes`: where it is, or
// the nearest such spot on rings of steps around it. Groups do not count.
export function freeSpot(box: Box, nodes: readonly CanvasNode[], gap = 24): { x: number; y: number } {
  const cards = nodes.filter((n) => n.type !== "group");
  const clear = (x: number, y: number) => !cards.some((n) => x < n.x + n.width + gap && n.x < x + box.width + gap && y < n.y + n.height + gap && n.y < y + box.height + gap);
  if (clear(box.x, box.y)) return { x: box.x, y: box.y };
  const sx = box.width + gap, sy = box.height + gap;
  for (let ring = 1; ring <= 6; ring++) {
    const spots: [number, number][] = [];
    for (let i = -ring; i <= ring; i++) for (let j = -ring; j <= ring; j++) if (Math.max(Math.abs(i), Math.abs(j)) === ring) spots.push([i, j]);
    spots.sort((a, b) => Math.hypot(a[0] * sx, a[1] * sy) - Math.hypot(b[0] * sx, b[1] * sy));
    for (const [i, j] of spots) if (clear(box.x + i * sx, box.y + j * sy)) return { x: box.x + i * sx, y: box.y + j * sy };
  }
  return { x: box.x, y: box.y };
}

// The clear spot nearest `box`, for a card put at a point someone chose: a
// short step in one of eight directions, not a whole card's width away.
const NEAR_GAP = 12;
const NEAR_STEPS = 75;
export function nearSpot(box: Box, nodes: readonly CanvasNode[]): { x: number; y: number } {
  const cards = nodes.filter((n) => n.type !== "group");
  const clear = (x: number, y: number) => !cards.some((n) => x < n.x + n.width + NEAR_GAP && n.x < x + box.width + NEAR_GAP && y < n.y + n.height + NEAR_GAP && n.y < y + box.height + NEAR_GAP);
  for (let step = 0; step <= NEAR_STEPS; step++) {
    for (const [i, j] of [[0, 1], [1, 0], [0, -1], [-1, 0], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      const x = box.x + i * step * NEAR_GAP, y = box.y + j * step * NEAR_GAP;
      if (clear(x, y)) return { x, y };
    }
  }
  return freeSpot(box, nodes);
}

// The move (dx, dy) of `box` adjusted so one of its edges or its middle
// lines up with another card's, when one is within `reach` on that axis.
export function snap(box: Box, others: readonly Box[], dx: number, dy: number, reach: number): { dx: number; dy: number } {
  const axis = (start: number, size: number, d: number, lines: number[]) => {
    let best = reach + 1, out = d;
    for (const mine of [start + d, start + d + size / 2, start + d + size]) {
      for (const line of lines) {
        const gap = Math.abs(line - mine);
        if (gap < best) { best = gap; out = d + line - mine; }
      }
    }
    return best <= reach ? out : d;
  };
  const xs = others.flatMap((o) => [o.x, o.x + o.width / 2, o.x + o.width]);
  const ys = others.flatMap((o) => [o.y, o.y + o.height / 2, o.y + o.height]);
  return { dx: axis(box.x, box.width, dx, xs), dy: axis(box.y, box.height, dy, ys) };
}
