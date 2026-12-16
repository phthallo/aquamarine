// The shapes of a note's local graph and where its nodes go. No store or
// sync code, so the home page can lay out a graph of its own.

export type NodeKind = "note" | "missing" | "task" | "event" | "record" | "daily" | "more";
// "out" holds what the centre links, "in" what links the centre.
export type Side = "centre" | "out" | "in";

export interface GraphNode {
  // A note's id, "missing:<name>", a record's "<extension>/<id>", or
  // "daily:<parent id>" and "more:<side>" for folded nodes.
  id: string;
  kind: NodeKind;
  label: string;
  side: Side;
  step: 0 | 1 | 2;
  // The first-step node a second-step node hangs off.
  parent: string | null;
  // Links the centre and is linked by it.
  both?: boolean | undefined;
  // A task, project or routine this device can't find, as when it was deleted.
  gone?: boolean | undefined;
  // The nodes a "daily" or "more" node stands for.
  members?: GraphNode[];
}

export interface GraphEdge { from: string; to: string }

export interface LocalGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  // First-step links out of and into the centre, before any folding.
  out: number;
  in: number;
}

export interface PlacedLabel {
  // Lines are separated by "\n".
  text: string;
  lines: number;
  // The middle of the text block.
  x: number;
  y: number;
  // Of the longest line as cut, measured with LABEL_CHAR.
  width: number;
  anchor: "start" | "middle" | "end";
}

export interface PlacedNode {
  node: GraphNode;
  x: number;
  y: number;
  r: number;
  // Null when there is no room for it; the title shows on hover and in the
  // list beside the graph.
  label: PlacedLabel | null;
}

export interface PlacedEdge { from: PlacedNode; to: PlacedNode; both: boolean }

export interface LocalLayout { width: number; height: number; nodes: PlacedNode[]; edges: PlacedEdge[] }

// "across" puts links out on the right and links in on the left; "stacked"
// puts links out above and links in below, for a phone.
export type Orientation = "across" | "stacked";

export const LABEL_SIZE = 11;
// Wider than the average character of the app's fonts at LABEL_SIZE, so a
// cut label fits the room it was cut for.
export const LABEL_CHAR = 6.6;
const LABEL_HEIGHT = 14;
const RADIUS = { centre: 8, 1: 6, 2: 4.5 } as const;
const PAD = 4;
const MAX_SPACING = 36;
// Nodes, rings and spacing grow with a box larger than this, up to MAX_SCALE
// times, so a big tile draws a bigger graph instead of a small one in its middle.
const BASE_BOX = 360;
const MAX_SCALE = 1.6;

// `text` cut with an ellipsis to fit `room` pixels, or null when not even
// two characters fit.
export function fitLabel(text: string, room: number): { text: string; width: number; lines: number } | null {
  const fits = Math.floor(room / LABEL_CHAR);
  if (fits < 3) return null;
  const chars = [...text];
  const cut = chars.length <= fits ? text : `${chars.slice(0, fits - 1).join("").trimEnd()}…`;
  return { text: cut, width: [...cut].length * LABEL_CHAR, lines: 1 };
}

// `text` on two lines of `room` pixels when one is too short, broken at a
// space where there is one, the second line cut with an ellipsis.
function fitTwoLines(text: string, room: number): { text: string; width: number; lines: number } | null {
  const one = fitLabel(text, room);
  if (!one || one.text === text) return one;
  const fits = Math.floor(room / LABEL_CHAR);
  const chars = [...text];
  const space = chars.slice(0, fits + 1).lastIndexOf(" ");
  const breakAt = space > 0 ? space : fits;
  const first = chars.slice(0, breakAt).join("").trimEnd();
  const second = fitLabel(chars.slice(breakAt).join("").trim(), room);
  if (!second) return one;
  return { text: `${first}\n${second.text}`, width: Math.max([...first].length * LABEL_CHAR, second.width), lines: 2 };
}

// Positions along a line of length `span` for `targets`, in order, at least
// `gap` apart and as near their targets as that allows.
function pack(targets: number[], gap: number, span: number) {
  const out = targets.map((t) => Math.min(Math.max(t, 0), span));
  for (let i = 1; i < out.length; i++) out[i] = Math.max(out[i], out[i - 1] + gap);
  if (out.length && out[out.length - 1] > span) out[out.length - 1] = span;
  for (let i = out.length - 2; i >= 0; i--) out[i] = Math.min(out[i], out[i + 1] - gap);
  return out;
}

function evenly(n: number, span: number, most: number) {
  if (n === 1) return [span / 2];
  const step = Math.min(span / (n - 1), most);
  const start = (span - step * (n - 1)) / 2;
  return Array.from({ length: n }, (_, i) => start + i * step);
}

// Places `graph` in a `width` × `height` box: the centre note in the middle,
// first-step nodes on an arc on their side, second-step nodes on an outer
// arc beside their parent. No two nodes or labels overlap.
// With links on one side only, that side may take the room the other side
// would have had. Either way, what is drawn is centred in the box.
export function layoutLocal(graph: LocalGraph, width: number, height: number, orientation: Orientation = "across"): LocalLayout {
  const across = orientation === "across";
  const oneSided = new Set(graph.nodes.slice(1).map((n) => n.side)).size === 1;
  for (const stretch of oneSided ? [2, 1.6, 1.3] : []) {
    const layout = place(graph, across ? width * stretch : width, across ? height : height * stretch, orientation);
    const box = drawnBox(layout.nodes);
    if (box.right - box.left <= width && box.bottom - box.top <= height) return centred(layout, box, width, height);
  }
  const layout = place(graph, width, height, orientation);
  return centred(layout, drawnBox(layout.nodes), width, height);
}

function drawnBox(nodes: PlacedNode[]) {
  const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  for (const p of nodes) {
    const parts = [{ left: p.x - p.r, right: p.x + p.r, top: p.y - p.r, bottom: p.y + p.r }, ...(p.label ? [labelBox(p.label)] : [])];
    for (const b of parts) {
      box.left = Math.min(box.left, b.left);
      box.right = Math.max(box.right, b.right);
      box.top = Math.min(box.top, b.top);
      box.bottom = Math.max(box.bottom, b.bottom);
    }
  }
  return box;
}

// Moves every node and label so `box` sits in the middle of the
// `width` × `height` box. Edges hold the same node objects, so they follow.
function centred(layout: LocalLayout, box: ReturnType<typeof drawnBox>, width: number, height: number): LocalLayout {
  const dx = width / 2 - (box.left + box.right) / 2;
  const dy = height / 2 - (box.top + box.bottom) / 2;
  for (const p of layout.nodes) {
    p.x += dx;
    p.y += dy;
    if (p.label) p.label = { ...p.label, x: p.label.x + dx, y: p.label.y + dy };
  }
  return { ...layout, width, height };
}

function place(graph: LocalGraph, width: number, height: number, orientation: Orientation): LocalLayout {
  const across = orientation === "across";
  // `u` runs from the centre out to one side, `v` along the arc.
  const uMax = (across ? width : height) / 2 - PAD;
  const vSpan = across ? height : width;
  const cu = (across ? width : height) / 2;
  const centreNode = graph.nodes[0];
  const placed = new Map<string, PlacedNode>();
  const point = (sign: number, u: number, v: number) => across ? { x: cu + sign * u, y: v } : { x: v, y: cu - sign * u };
  const scale = Math.min(Math.max(Math.min(width, height) / BASE_BOX, 1), MAX_SCALE);
  const radius = (step: keyof typeof RADIUS) => RADIUS[step] * scale;
  const spacingMax = MAX_SPACING * scale;

  const centre: PlacedNode = { node: centreNode, ...point(1, 0, vSpan / 2), r: radius("centre"), label: null };
  placed.set(centreNode.id, centre);
  const inner = Math.min(Math.max(uMax * 0.3, 28 * scale), 90 * scale);

  for (const [side, sign] of [["out", 1], ["in", -1]] as const) {
    const groups = ([1, 2] as const).map((step) => ({ step, nodes: graph.nodes.filter((n) => n.side === side && n.step === step) })).filter((g) => g.nodes.length);
    if (!groups.length) continue;
    // Each group is one column, or several side by side when it does not
    // fit the arc. Only the outermost column of a group has labels.
    const cols = groups.map((g) => {
      const r = radius(g.step);
      const gap = 2 * r + 3;
      const margin = r + 2;
      const capacity = Math.max(1, Math.floor((vSpan - 2 * margin) / gap) + 1);
      return { ...g, r, gap, margin, count: Math.ceil(g.nodes.length / capacity), capacity };
    });
    const sub = (r: number) => 2 * r + PAD;
    const fixed = cols.reduce((sum, c) => sum + (c.count - 1) * sub(c.r) + 2 * c.r, 0);
    const rooms = Math.max(0, uMax - inner - fixed - PAD * cols.length);
    const bend = across ? Math.min(12, inner * 0.4) : 0;
    let u = inner;
    for (const col of cols) {
      const room = rooms / cols.length;
      const columns = Array.from({ length: col.count }, (_, k) => col.nodes.slice(k * col.capacity, (k + 1) * col.capacity));
      columns.forEach((nodes, k) => {
        const uk = u + col.r + k * sub(col.r);
        const span = vSpan - 2 * col.margin;
        const targets = col.step === 2 && col.count === 1
          ? nodes.map((n) => (placed.get(n.parent!) ? coordV(placed.get(n.parent!)!) - col.margin : span / 2))
          : evenly(nodes.length, span, across ? spacingMax : 3 * spacingMax);
        const vs = col.step === 2 && col.count === 1 ? pack(targets, col.gap, span) : targets;
        const spacing = nodes.length > 1 ? Math.min(...vs.slice(1).map((v, i) => v - vs[i])) : Infinity;
        const outermost = k === col.count - 1;
        nodes.forEach((node, i) => {
          const v = vs[i] + col.margin;
          const t = (v - vSpan / 2) / (vSpan / 2);
          const ui = uk - bend * t * t;
          const label = outermost ? placeLabel(node.label, sign,ui + col.r + PAD / 2, v, room, spacing) : null;
          placed.set(node.id, { node, ...point(sign, ui, v), r: col.r, label });
        });
      });
      u += (col.count - 1) * sub(col.r) + 2 * col.r + room + PAD;
    }
  }

  // The centre's label goes where neither side reaches: below it across,
  // beside it stacked.
  // Across, a title too long for the room between the rings takes two lines.
  const centreRoom = across ? 2 * (inner - radius(1) - 2 * PAD) : vSpan / 2 - centre.r - 2 * PAD;
  const fitted = across ? fitTwoLines(centreNode.label, centreRoom) : fitLabel(centreNode.label, centreRoom);
  if (fitted) {
    centre.label = across
      ? { ...fitted, x: centre.x, y: centre.y + centre.r + PAD + (LABEL_HEIGHT * fitted.lines) / 2, anchor: "middle" }
      : { ...fitted, x: centre.x + centre.r + PAD, y: centre.y, anchor: "start" };
  }

  function coordV(p: PlacedNode) { return across ? p.y : p.x; }

  function placeLabel(text: string, sign: number, uStart: number, v: number, room: number, spacing: number): PlacedLabel | null {
    if (across) {
      if (spacing < LABEL_HEIGHT + 1) return null;
      const fitted = fitLabel(text, room - PAD);
      if (!fitted) return null;
      const p = point(sign, uStart, v);
      return { ...fitted, x: p.x, y: p.y, anchor: sign > 0 ? "start" : "end" };
    }
    if (room < LABEL_HEIGHT + PAD) return null;
    // A label may take the space halfway to each neighbour, moved inward
    // from the box's edge, so one at an end of the row is not cut short.
    const lo = Math.max(0, v - spacing / 2), hi = Math.min(vSpan, v + spacing / 2);
    const fitted = fitLabel(text, hi - lo - PAD);
    if (!fitted) return null;
    const half = (fitted.width + PAD) / 2;
    const p = point(sign, uStart + LABEL_HEIGHT / 2, Math.min(Math.max(v, lo + half), hi - half));
    return { ...fitted, x: p.x, y: p.y, anchor: "middle" };
  }

  const edges = graph.edges.flatMap((e) => {
    const from = placed.get(e.from), to = placed.get(e.to);
    if (!from || !to) return [];
    const both = graph.edges.some((o) => o.from === e.to && o.to === e.from);
    // A pair linked both ways is one line with two arrows.
    if (both && e.from > e.to) return [];
    return [{ from, to, both }];
  });
  return { width, height, nodes: [...placed.values()], edges };
}

// The box a label covers, for overlap checks.
export function labelBox(label: PlacedLabel) {
  const left = label.anchor === "start" ? label.x : label.anchor === "end" ? label.x - label.width : label.x - label.width / 2;
  const half = (LABEL_HEIGHT * label.lines) / 2;
  return { left, right: left + label.width, top: label.y - half, bottom: label.y + half };
}
