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

export interface Point { x: number; y: number }

// `points` is the line as drawn, from `from` to `to`: it starts and ends
// clear of both nodes, and goes around labels rather than through them.
export interface PlacedEdge { from: PlacedNode; to: PlacedNode; both: boolean; points: Point[] }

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
// Kept clear between a first-step column's labels and the second-step nodes,
// for the lines that run from those labels to them.
const FAN = 10;
// The most a line from the centre bends to pass the corner of its label.
const BEND = (50 * Math.PI) / 180;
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

// `total` split between `needs`: one that needs less than an equal part gets
// all it needs, the rest split what is left evenly, and any room spare after
// every need is met is split evenly too.
function share(needs: number[], total: number) {
  const out = needs.map(() => 0);
  let open = needs.map((_, i) => i), left = total;
  while (open.length) {
    const part = left / open.length;
    const met = open.filter((i) => needs[i] <= part);
    if (!met.length) { for (const i of open) out[i] = part; return out; }
    for (const i of met) { out[i] = needs[i]; left -= needs[i]; }
    open = open.filter((i) => needs[i] > part);
  }
  return out.map((n) => n + left / needs.length);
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
    if (box.right - box.left <= width && box.bottom - box.top <= height) return routed(centred(layout, box, width, height), orientation);
  }
  const layout = place(graph, width, height, orientation);
  return routed(centred(layout, drawnBox(layout.nodes), width, height), orientation);
}

// An edge's points as an SVG polyline's `points` attribute.
export const polyPoints = (points: Point[]) => points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");

type Box = ReturnType<typeof labelBox>;

// The part of the segment a→b inside `box`, as fractions of its length, or
// null when it misses the box.
function clip(a: Point, b: Point, box: Box): [number, number] | null {
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - box.left], [dx, box.right - a.x], [-dy, a.y - box.top], [dy, box.bottom - a.y]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return null; t0 = Math.max(t0, t); } else { if (t < t0) return null; t1 = Math.min(t1, t); }
  }
  return t0 < t1 ? [t0, t1] : null;
}

const along = (a: Point, b: Point, by: number): Point => {
  const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  return { x: a.x + ((b.x - a.x) / d) * by, y: a.y + ((b.y - a.y) / d) * by };
};

// Where each edge is drawn. A line from the centre that would cross the
// centre's label bends round the label's near corner when that turns it by
// less than BEND and crosses nothing; otherwise it starts where it leaves the
// label. A second-step line starts past its first-step node's label, and goes
// straight out past all that column's labels first when a direct line would
// cross a label or node.
function routed(layout: LocalLayout, orientation: Orientation): LocalLayout {
  const across = orientation === "across";
  const boxes = layout.nodes.flatMap((p) => (p.label ? [labelBox(p.label)] : []));
  // Away from the centre on a side, as [dx, dy].
  const out = (p: PlacedNode) => (across ? [p.node.side === "in" ? -1 : 1, 0] : [0, p.node.side === "in" ? 1 : -1]);
  const reach = (p: PlacedNode) => {
    const [dx, dy] = out(p);
    const box = p.label ? labelBox(p.label) : { left: p.x - p.r, right: p.x + p.r, top: p.y - p.r, bottom: p.y + p.r };
    return dx > 0 ? box.right : dx < 0 ? -box.left : dy > 0 ? box.bottom : -box.top;
  };
  // Whether a line through `points` crosses a label, or a node other than its ends.
  const crosses = (points: Point[], ends: PlacedNode[]) => points.slice(1).some((b, i) =>
    boxes.some((box) => clip(points[i], b, { left: box.left + 0.5, right: box.right - 0.5, top: box.top + 0.5, bottom: box.bottom - 0.5 }))
    || layout.nodes.some((p) => !ends.includes(p) && clip(points[i], b, { left: p.x - p.r, right: p.x + p.r, top: p.y - p.r, bottom: p.y + p.r })));

  for (const e of layout.edges) {
    const [inner, outer] = e.from.node.step < e.to.node.step ? [e.from, e.to] : [e.to, e.from];
    let points: Point[];
    // An end with an arrowhead stops a pixel further from its node.
    const gap = (p: PlacedNode) => p.r + (p === e.to || e.both ? 2 : 1);
    if (inner.node.step === 0) {
      const box = inner.label && labelBox(inner.label);
      const hit = box && clip(inner, outer, box);
      points = [along(inner, outer, gap(inner)), outer];
      if (box && hit) {
        // The label's corner nearest the centre on the node's side.
        const corner = across
          ? { x: outer.x > inner.x ? box.right + 2 : box.left - 2, y: box.top - 2 }
          : { x: box.left - 2, y: outer.y < inner.y ? box.top - 2 : box.bottom + 2 };
        const around = [along(inner, corner, gap(inner)), corner, outer];
        const turn = Math.abs(Math.atan2(outer.y - corner.y, outer.x - corner.x) - Math.atan2(corner.y - inner.y, corner.x - inner.x));
        if (Math.min(turn, 2 * Math.PI - turn) < BEND && !crosses(around, [inner, outer])) points = around;
        else points[0] = along(inner, outer, hit[1] * Math.hypot(outer.x - inner.x, outer.y - inner.y) + 2);
      }
    } else {
      const [dx, dy] = out(inner);
      const port = (by: number): Point => (dx ? { x: dx * by, y: inner.y } : { x: inner.x, y: dy * by });
      const start = port(reach(inner) + 2);
      const bus = Math.max(...layout.nodes.filter((p) => p.node.side === inner.node.side && p.node.step === 1).map(reach)) + 3;
      const direct = [start, outer];
      const around = [start, port(bus), outer];
      points = crosses(direct, [inner, outer]) && !crosses(around, [inner, outer]) ? around : direct;
    }
    points[points.length - 1] = along(outer, points[points.length - 2], gap(outer));
    e.points = e.from === inner ? points : points.reverse();
  }
  return layout;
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
      const margin = r + 2;
      // Second-step nodes sit a label's height apart when a column of them
      // fits, so each can have one.
      const labelled = LABEL_HEIGHT + 1;
      const gap = g.step === 2 && (g.nodes.length - 1) * labelled <= vSpan - 2 * margin ? labelled : 2 * r + 3;
      const capacity = Math.max(1, Math.floor((vSpan - 2 * margin) / gap) + 1);
      return { ...g, r, gap, margin, count: Math.ceil(g.nodes.length / capacity), capacity };
    });
    const sub = (r: number) => 2 * r + PAD;
    const fixed = cols.reduce((sum, c) => sum + (c.count - 1) * sub(c.r) + 2 * c.r, 0);
    const rooms = Math.max(0, uMax - inner - fixed - PAD * cols.length);
    const bend = across ? Math.min(12, inner * 0.4) : 0;
    const fan = cols.length > 1 ? FAN : 0;
    // Each group's room for its labels, from what its longest title needs;
    // the first step's also holds the lines out to the second.
    const needs = cols.map((c, i) => (across ? Math.max(...c.nodes.map((n) => [...n.label].length)) * LABEL_CHAR + PAD : LABEL_HEIGHT + PAD) + (i < cols.length - 1 ? fan : 0));
    const shares = share(needs, rooms);
    let u = inner;
    for (const [ci, col] of cols.entries()) {
      const room = shares[ci];
      const labelRoom = room - (ci < cols.length - 1 ? fan : 0);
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
          const label = outermost ? placeLabel(node.label, sign, ui + col.r + PAD / 2, v, labelRoom, spacing) : null;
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
    return [{ from, to, both, points: [] }];
  });
  return { width, height, nodes: [...placed.values()], edges };
}

// The box a label covers, for overlap checks.
export function labelBox(label: PlacedLabel) {
  const left = label.anchor === "start" ? label.x : label.anchor === "end" ? label.x - label.width : label.x - label.width / 2;
  const half = (LABEL_HEIGHT * label.lines) / 2;
  return { left, right: left + label.width, top: label.y - half, bottom: label.y + half };
}
