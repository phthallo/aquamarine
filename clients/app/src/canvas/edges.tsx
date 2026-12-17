// The arrows between cards, in one SVG in canvas coordinates. An edge
// without sides joins the sides of the two cards that face each other.
// JSON Canvas draws an arrow at the target end unless `toEnd` is "none",
// and none at the source end unless `fromEnd` is "arrow".

import { For, Show } from "solid-js";
import { endBox } from "./arrows";
import type { Arrow, ArrowEnd, CanvasEdge, CanvasNode, Side } from "./model";

export interface Point { x: number; y: number }

export function anchor(node: CanvasNode, side: Side): Point {
  switch (side) {
    case "top": return { x: node.x + node.width / 2, y: node.y };
    case "bottom": return { x: node.x + node.width / 2, y: node.y + node.height };
    case "left": return { x: node.x, y: node.y + node.height / 2 };
    case "right": return { x: node.x + node.width, y: node.y + node.height / 2 };
  }
}

// The sides of `from` and `to` that face each other.
export function facingSides(from: CanvasNode, to: CanvasNode): [Side, Side] {
  const dx = to.x + to.width / 2 - (from.x + from.width / 2);
  const dy = to.y + to.height / 2 - (from.y + from.height / 2);
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? ["right", "left"] : ["left", "right"];
  return dy >= 0 ? ["bottom", "top"] : ["top", "bottom"];
}

const outward: Record<Side, Point> = { top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 }, left: { x: -1, y: 0 }, right: { x: 1, y: 0 } };
const horizontal = (side: Side) => side === "left" || side === "right";

// The points the arrow passes through: one bend when it leaves one card
// sideways and enters the other from above or below (or the other way
// round) and the corner lies outside both sides; otherwise straight.
// An edge drawn from a side handle keeps that side and has no target side,
// so the target side across from it is tried first.
export function edgePoints(edge: CanvasEdge, from: CanvasNode, to: CanvasNode): Point[] {
  const [fs, ts] = facingSides(from, to);
  const a = edge.fromSide ?? fs;
  const start = anchor(from, a);
  if (edge.fromSide && !edge.toSide) {
    const across: Side = horizontal(a) ? (start.y < to.y + to.height / 2 ? "top" : "bottom") : (start.x < to.x + to.width / 2 ? "left" : "right");
    const bent = bend(start, a, anchor(to, across), across);
    if (bent) return bent;
  }
  const b = edge.toSide ?? ts;
  const end = anchor(to, b);
  return bend(start, a, end, b) ?? [start, end];
}

function bend(start: Point, a: Side, end: Point, b: Side): Point[] | null {
  if (horizontal(a) === horizontal(b)) return null;
  const corner = horizontal(a) ? { x: end.x, y: start.y } : { x: start.x, y: end.y };
  const leaves = (corner.x - start.x) * outward[a].x + (corner.y - start.y) * outward[a].y > 0;
  const enters = (corner.x - end.x) * outward[b].x + (corner.y - end.y) * outward[b].y > 0;
  return leaves && enters ? [start, corner, end] : null;
}

// The side of `node` that faces `p`, measured against the card's shape so a
// wide card's top still wins above its middle.
function sideToward(node: CanvasNode, p: Point): Side {
  const nx = (p.x - (node.x + node.width / 2)) / (node.width / 2 || 1);
  const ny = (p.y - (node.y + node.height / 2)) / (node.height / 2 || 1);
  if (Math.abs(nx) >= Math.abs(ny)) return nx >= 0 ? "right" : "left";
  return ny >= 0 ? "bottom" : "top";
}

// The card an arrow end dropped at `p` attaches to: the topmost card under
// `p`, with no side so the arrow routes to the facing side, else the nearest
// card whose edge is within `reach` (canvas units), at the side `p` is
// beside. `skip` (the card at the arrow's other end) is taken only when `p`
// is on it, so a drop just outside it leaves a free end. Groups are not
// targets.
export function snapEnd(nodes: readonly CanvasNode[], p: Point, reach: number, skip?: string): { node: string; side?: Side } | null {
  let best: CanvasNode | null = null, gap = reach;
  for (const n of nodes) {
    if (n.type === "group") continue;
    const dx = Math.max(n.x - p.x, 0, p.x - (n.x + n.width));
    const dy = Math.max(n.y - p.y, 0, p.y - (n.y + n.height));
    const d = Math.hypot(dx, dy);
    if (d === 0 || (n.id !== skip && d <= gap)) { best = n; gap = d; }
  }
  if (!best) return null;
  return gap ? { node: best.id, side: sideToward(best, p) } : { node: best.id };
}

// The label sits on the bend, or halfway along a straight arrow.
export const labelAt = (p: Point[]): Point => (p.length === 3 ? p[1] : { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 });

const svgPoints =(points: Point[]) => points.map((p) => `${p.x},${p.y}`).join(" ");

// The points an arrow passes through, either end a card or a point, or null
// when a card it names is missing.
export function arrowPoints(arrow: Arrow, node: (id: string) => CanvasNode | undefined): Point[] | null {
  const from = endBox(arrow, "from", node), to = endBox(arrow, "to", node);
  return from && to ? edgePoints(arrow as CanvasEdge, from, to) : null;
}

export function Edges(props: {
  edges: readonly Arrow[];
  node: (id: string) => CanvasNode | undefined;
  selected: (id: string) => boolean;
  onSelect: (id: string, add: boolean) => void;
  onLabel: (id: string) => void;
  // A pointer down on a selected arrow's end handle.
  onEnd?: ((id: string, end: ArrowEnd, ev: PointerEvent) => void) | undefined;
  // The arrow being drawn, and the dot on the card side its end snapped to.
  draft?: { points: Point[]; dot: Point | null } | null | undefined;
  // The arrow whose end is being dragged is drawn as the draft instead.
  hide?: string | undefined;
}) {
  return (
    <svg class="canvas-edges" aria-hidden="true">
      <defs>
        <marker id="canvas-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 z" fill="context-stroke" />
        </marker>
      </defs>
      <For each={props.edges}>
        {(edge) => {
          const ends = () => (props.hide === edge.id ? null : arrowPoints(edge, props.node));
          return (
            <Show when={ends()}>
              {(e) => (
                <g class="canvas-edge" classList={{ selected: props.selected(edge.id) }} data-edge={edge.id} data-color={edge.color}>
                  {/* A wide invisible line takes the clicks a thin one would miss. */}
                  <polyline class="hit" points={svgPoints(e())}
                    onPointerDown={(ev) => { ev.stopPropagation(); props.onSelect(edge.id, ev.shiftKey); }}
                    onDblClick={(ev) => { ev.stopPropagation(); props.onLabel(edge.id); }} />
                  <polyline points={svgPoints(e())}
                    marker-end={edge.toEnd === "none" ? undefined : "url(#canvas-arrow)"}
                    marker-start={edge.fromEnd === "arrow" ? "url(#canvas-arrow)" : undefined} />
                  <Show when={edge.label}>
                    <text x={labelAt(e()).x} y={labelAt(e()).y} text-anchor="middle" dominant-baseline="central"
                      onDblClick={(ev) => { ev.stopPropagation(); props.onLabel(edge.id); }}>{edge.label}</text>
                  </Show>
                  <Show when={props.onEnd && props.selected(edge.id)}>
                    <For each={["from", "to"] as const}>
                      {(end) => {
                        const p = () => (end === "from" ? e()[0] : e()[e().length - 1]);
                        return (
                          <g class="canvas-edge-end" data-handle={end} data-arrow={edge.id} transform={`translate(${p().x} ${p().y})`}
                            onPointerDown={(ev) => { ev.stopPropagation(); props.onEnd!(edge.id, end, ev); }}>
                            <circle class="hit" r="22" />
                            <circle r="7" />
                          </g>
                        );
                      }}
                    </For>
                  </Show>
                </g>
              )}
            </Show>
          );
        }}
      </For>
      <Show when={props.draft}>
        {(d) => (
          <>
            <polyline class="canvas-edge-draft" points={svgPoints(d().points)} marker-end="url(#canvas-arrow)" />
            <Show when={d().dot}>{(p) => <circle class="canvas-edge-snap" cx={p().x} cy={p().y} r="5" />}</Show>
          </>
        )}
      </Show>
    </svg>
  );
}
