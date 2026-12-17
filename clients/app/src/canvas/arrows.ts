// Edges and free arrows (model.ts `ARROWS`) as one list of arrows. Kept out
// of model.ts, which the store loads at startup.

import { ARROWS, isPoint, nodeField, sideField, type Arrow, type ArrowEnd, type At, type Canvas, type CanvasEdge, type CanvasNode, type FreeArrow, type Side } from "./model";

export function freeArrows(canvas: Canvas): FreeArrow[] {
  const list = canvas[ARROWS];
  return Array.isArray(list) ? list as FreeArrow[] : [];
}

// The edges, then the free arrows.
export const allArrows = (canvas: Canvas): Arrow[] => [...canvas.edges, ...freeArrows(canvas)];

export const isFree = (arrow: Arrow): arrow is FreeArrow => typeof arrow.fromNode !== "string" || typeof arrow.toNode !== "string";

export function writeArrows(canvas: Canvas, arrows: FreeArrow[]): Canvas {
  const { [ARROWS]: _old, ...rest } = canvas;
  return (arrows.length ? { ...rest, [ARROWS]: arrows } : rest) as Canvas;
}

// `canvas` with `arrow` in place of the arrow with its id, or added at the
// end: in `edges` when both ends are on cards, else in the free list.
export function putArrow(canvas: Canvas, arrow: Arrow): Canvas {
  const free = isFree(arrow);
  const edges = canvas.edges.filter((e) => e.id !== arrow.id || !free);
  const arrows = freeArrows(canvas).filter((a) => a.id !== arrow.id || free);
  const place = <T extends Arrow>(list: T[], item: T) => (list.some((x) => x.id === item.id) ? list.map((x) => (x.id === item.id ? item : x)) : [...list, item]);
  return free ? writeArrows({ ...canvas, edges }, place(arrows, arrow)) : writeArrows({ ...canvas, edges: place(edges, arrow) }, arrows);
}

// Where an arrow end goes: onto a card (and a side of it), or a point.
export type EndAt = { node: string; side?: Side } | { point: At };

// `arrow` with its `end` moved to `to`. An arrow whose two ends would be the
// same card is null, as `addEdge` refuses one.
export function moveEnd(arrow: Arrow, end: ArrowEnd, to: EndAt): Arrow | null {
  const out: FreeArrow = { ...arrow };
  delete out[nodeField(end)];
  delete out[sideField(end)];
  delete out[end];
  if ("node" in to) {
    const other = out[nodeField(end === "from" ? "to" : "from")];
    if (other === to.node) return null;
    out[nodeField(end)] = to.node;
    if (to.side) out[sideField(end)] = to.side;
  } else out[end] = [Math.round(to.point[0]), Math.round(to.point[1])];
  return out;
}

// Keeps only arrows whose ends are each a card in `canvas.nodes` or a
// point, and moves each to the list its ends belong in. An end naming both
// a card and a point keeps the card.
export function settleArrows(canvas: Canvas): Canvas {
  const ids = new Set(canvas.nodes.map((n) => n.id));
  const edges: CanvasEdge[] = [], arrows: FreeArrow[] = [];
  for (const a of allArrows(canvas)) {
    const out: FreeArrow = { ...a };
    let ok = true;
    for (const end of ["from", "to"] as const) {
      const n = out[nodeField(end)];
      if (typeof n === "string" && ids.has(n)) delete out[end];
      else {
        delete out[nodeField(end)];
        delete out[sideField(end)];
        if (!isPoint(out[end])) ok = false;
      }
    }
    if (!ok) continue;
    if (isFree(out)) arrows.push(out); else edges.push(out as CanvasEdge);
  }
  return writeArrows({ ...canvas, edges }, arrows);
}

// A point end as a card of no size, so the routing in edges.tsx treats both
// kinds of end alike.
export function endBox(arrow: Arrow, end: ArrowEnd, node: (id: string) => CanvasNode | undefined): CanvasNode | undefined {
  const id = arrow[nodeField(end)];
  if (typeof id === "string") return node(id);
  const p = arrow[end];
  return isPoint(p) ? { id: "", type: "text", text: "", x: p[0], y: p[1], width: 0, height: 0 } : undefined;
}
