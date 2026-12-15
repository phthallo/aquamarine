// Changes to a canvas, each returning a new canvas and leaving the one given
// as it was, so a change can be undone by putting the old one back. Fields
// this app does not know stay on the nodes and edges they were on.

import type { Canvas, CanvasEdge, CanvasNode, Side } from "./model";
import { bounds, type Box } from "./viewport";

const MIN_WIDTH = 60;
const MIN_HEIGHT = 40;
// Space a group leaves around its cards, and the step a duplicate is offset by.
const GROUP_PAD = 24;
const DUPLICATE_STEP = 24;

// A node id as Obsidian makes them: 16 hex digits.
export function nodeId() {
  return [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const contains = (outer: Box, inner: Box) => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;

// The cards inside a group: those whose box lies wholly within it.
export function inGroup(canvas: Canvas, groupId: string): string[] {
  const group = canvas.nodes.find((n) => n.id === groupId);
  if (!group || group.type !== "group") return [];
  return canvas.nodes.filter((n) => n.id !== groupId && contains(group, n)).map((n) => n.id);
}

// The ids that move with `ids`: each moved group takes the cards inside it.
export function moving(canvas: Canvas, ids: readonly string[]): Set<string> {
  const out = new Set(ids);
  for (const id of ids) for (const inner of inGroup(canvas, id)) out.add(inner);
  return out;
}

export function moveNodes(canvas: Canvas, ids: readonly string[], dx: number, dy: number): Canvas {
  if (!dx && !dy) return canvas;
  const all = moving(canvas, ids);
  return { ...canvas, nodes: canvas.nodes.map((n) => (all.has(n.id) ? { ...n, x: Math.round(n.x + dx), y: Math.round(n.y + dy) } : n)) };
}

export function resizeNode(canvas: Canvas, id: string, width: number, height: number): Canvas {
  return { ...canvas, nodes: canvas.nodes.map((n) => (n.id === id ? { ...n, width: Math.max(MIN_WIDTH, Math.round(width)), height: Math.max(MIN_HEIGHT, Math.round(height)) } : n)) };
}

// Removes the nodes and every edge to or from them.
export function deleteNodes(canvas: Canvas, ids: readonly string[]): Canvas {
  const gone = new Set(ids);
  return { ...canvas, nodes: canvas.nodes.filter((n) => !gone.has(n.id)), edges: canvas.edges.filter((e) => !gone.has(e.fromNode) && !gone.has(e.toNode)) };
}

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
  return { canvas: { ...canvas, nodes: [...canvas.nodes, ...copies], edges: [...canvas.edges, ...edges] }, ids: copies.map((c) => c.id) };
}

// A group drawn around the nodes, placed behind the first of them so it
// does not cover them. Returns the canvas and the group's id.
export function groupAround(canvas: Canvas, ids: readonly string[], label = ""): { canvas: Canvas; id: string } | null {
  const chosen = canvas.nodes.filter((n) => ids.includes(n.id));
  const b = bounds(chosen);
  if (!b) return null;
  const id = nodeId();
  const group: CanvasNode = { id, type: "group", x: b.x - GROUP_PAD, y: b.y - GROUP_PAD, width: b.width + GROUP_PAD * 2, height: b.height + GROUP_PAD * 2, ...(label ? { label } : {}) };
  const at = canvas.nodes.findIndex((n) => ids.includes(n.id));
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

export function labelEdge(canvas: Canvas, id: string, label: string): Canvas {
  return {
    ...canvas,
    edges: canvas.edges.map((e) => {
      if (e.id !== id) return e;
      const { label: _old, ...rest } = e;
      return label.trim() ? { ...rest, label: label.trim() } : rest;
    })
  };
}

export function deleteEdges(canvas: Canvas, ids: readonly string[]): Canvas {
  const gone = new Set(ids);
  return { ...canvas, edges: canvas.edges.filter((e) => !gone.has(e.id)) };
}
