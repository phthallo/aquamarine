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

export function edgeEnds(edge: CanvasEdge, from: CanvasNode, to: CanvasNode): [Point, Point] {
  const [fs, ts] = facingSides(from, to);
  return [anchor(from, edge.fromSide ?? fs), anchor(to, edge.toSide ?? ts)];
}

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
            return from && to ? edgeEnds(edge, from, to) : null;
          };
          return (
            <Show when={ends()}>
              {(e) => (
                <g class="canvas-edge" classList={{ selected: props.selected(edge.id) }} data-edge={edge.id} data-color={edge.color}>
                  {/* A wide invisible line takes the clicks a thin one would miss. */}
                  <line class="hit" x1={e()[0].x} y1={e()[0].y} x2={e()[1].x} y2={e()[1].y}
                    onPointerDown={(ev) => { ev.stopPropagation(); props.onSelect(edge.id, ev.shiftKey); }}
                    onDblClick={(ev) => { ev.stopPropagation(); props.onLabel(edge.id); }} />
                  <line x1={e()[0].x} y1={e()[0].y} x2={e()[1].x} y2={e()[1].y}
                    marker-end={edge.toEnd === "none" ? undefined : "url(#canvas-arrow)"}
                    marker-start={edge.fromEnd === "arrow" ? "url(#canvas-arrow)" : undefined} />
                  <Show when={edge.label}>
                    <text x={(e()[0].x + e()[1].x) / 2} y={(e()[0].y + e()[1].y) / 2} text-anchor="middle" dominant-baseline="central"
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
