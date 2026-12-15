// The arrows between cards, in one SVG in canvas coordinates. An edge
// without sides joins the sides of the two cards that face each other.
// JSON Canvas draws an arrow at the target end unless `toEnd` is "none",
// and none at the source end unless `fromEnd` is "arrow".

import { For, Show } from "solid-js";
import type { CanvasEdge, CanvasNode, Side } from "./model";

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

const svgPoints = (points: Point[]) => points.map((p) => `${p.x},${p.y}`).join(" ");

export function Edges(props: {
  edges: readonly CanvasEdge[];
  node: (id: string) => CanvasNode | undefined;
  selected: (id: string) => boolean;
  onSelect: (id: string, add: boolean) => void;
  onLabel: (id: string) => void;
  draft?: [Point, Point] | null | undefined;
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
          const ends = () => {
            const from = props.node(edge.fromNode), to = props.node(edge.toNode);
            return from && to ? edgePoints(edge, from, to) : null;
          };
          // The label sits on the bend, or halfway along a straight arrow.
          const labelAt = (p: Point[]) => (p.length === 3 ? p[1] : { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 });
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
                </g>
              )}
            </Show>
          );
        }}
      </For>
      <Show when={props.draft}>{(d) => <line class="canvas-edge-draft" x1={d()[0].x} y1={d()[0].y} x2={d()[1].x} y2={d()[1].y} marker-end="url(#canvas-arrow)" />}</Show>
    </svg>
  );
}
