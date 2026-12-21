// The shapes of a note's local graph and the pure parts of drawing it: the
// force layout, where labels go, how the view fits, and folding daily notes.
// No store or DOM code, so the home page can lay out a graph of its own and
// tests can run it without a browser.

export type NodeKind = "note" | "missing" | "task" | "event" | "record" | "tag" | "daily" | "more";
// "out" holds what the centre links, "in" what links the centre.
export type Side = "centre" | "out" | "in";

export interface GraphNode {
  // A note's id, "missing:<name>", "tag:<name>", a record's
  // "<extension>/<id>", or "daily:all" and "more:<side>" for folded nodes.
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
  // A daily note's date, its YYYY-MM-DD title.
  date?: string | undefined;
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

export function dedupeEdges(edges: GraphEdge[]) {
  const seen = new Set<string>();
  return edges.filter((e) => e.from !== e.to && !seen.has(`${e.from}\n${e.to}`) && seen.add(`${e.from}\n${e.to}`));
}

export const byDateDesc = (a: { date?: string | undefined }, b: { date?: string | undefined }) => (b.date ?? "").localeCompare(a.date ?? "");

// Past this many daily notes, they are drawn as one node.
export const DAILY_FOLD = 5;
export const DAILY_GROUP = "daily:all";

// More than DAILY_FOLD daily notes become one node, "N daily notes", newest
// first in its members, unless `expanded`. Their edges go to that node.
export function foldDaily(graph: LocalGraph, expanded: boolean): LocalGraph {
  const days = graph.nodes.filter((n) => n.date && n.step > 0);
  if (expanded || days.length <= DAILY_FOLD) return graph;
  const folded = new Set(days.map((d) => d.id));
  const ins = days.filter((d) => d.side === "in").length;
  const group: GraphNode = {
    id: DAILY_GROUP, kind: "daily", label: `${days.length} daily notes`, side: ins * 2 > days.length ? "in" : "out",
    step: days.some((d) => d.step === 1) ? 1 : 2, parent: null, members: [...days].sort(byDateDesc)
  };
  const to = (id: string) => (folded.has(id) ? DAILY_GROUP : id);
  return {
    ...graph,
    nodes: [...graph.nodes.filter((n) => !folded.has(n.id)), group],
    edges: dedupeEdges(graph.edges.map((e) => ({ from: to(e.from), to: to(e.to) })))
  };
}

// ---- Force layout ----

export interface SimNode {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  // Held here while dragged; the centre is always held at 0, 0.
  fx: number | null;
  fy: number | null;
  r: number;
  degree: number;
  // Links out are pulled right (1), links in left (-1), the rest neither.
  pull: number;
}

export interface Sim {
  nodes: SimNode[];
  byId: Map<string, SimNode>;
  links: [SimNode, SimNode][];
  alpha: number;
}

const ALPHA_MIN = 0.001;
const ALPHA_DECAY = 1 - Math.pow(ALPHA_MIN, 1 / 300);
const VELOCITY_DECAY = 0.4;
const LINK_DISTANCE = 60;
const CHARGE = -220;
const CHARGE_RANGE = 420;
const SIDE_PULL = 0.04;
const GRAVITY = 0.025;
const COLLIDE_PAD = 10;

// A small seeded random source (mulberry32), so a layout is the same every
// time for the same note.
export function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seedOf(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

// A node's radius from how many links it has.
export function nodeRadius(degree: number, centre = false) {
  return Math.min(3 + Math.sqrt(degree) * 1.4, 10) + (centre ? 2 : 0);
}

// A simulation of `graph` with its centre (the first node) held at 0, 0.
// Nodes in `prev` start where they were, so a change to the graph keeps the
// picture; the rest start on a spiral, links out right and links in left.
export function createSim(graph: LocalGraph, seed: number, prev?: ReadonlyMap<string, { x: number; y: number }>): Sim {
  const random = seeded(seed);
  const degree = new Map<string, number>();
  for (const e of graph.edges) for (const id of [e.from, e.to]) degree.set(id, (degree.get(id) ?? 0) + 1);
  const nodes = graph.nodes.map((n, i): SimNode => {
    const d = degree.get(n.id) ?? 0;
    const pull = n.side === "out" && !n.both ? 1 : n.side === "in" ? -1 : 0;
    const centre = i === 0;
    const was = prev?.get(n.id);
    const ring = 14 * Math.sqrt(i + 0.5), turn = i * Math.PI * (3 - Math.sqrt(5));
    const x = centre ? 0 : was ? was.x : ring * Math.cos(turn) + pull * 40 + (random() - 0.5) * 2;
    const y = centre ? 0 : was ? was.y : ring * Math.sin(turn) + (random() - 0.5) * 2;
    return { id: n.id, x, y, vx: 0, vy: 0, fx: centre ? 0 : null, fy: centre ? 0 : null, r: nodeRadius(d, centre), degree: Math.max(d, 1), pull };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const links = graph.edges.flatMap((e): [SimNode, SimNode][] => {
    const a = byId.get(e.from), b = byId.get(e.to);
    return a && b ? [[a, b]] : [];
  });
  const fresh = !prev || nodes.slice(1).some((n) => !prev.has(n.id));
  return { nodes, byId, links, alpha: fresh ? 1 : 0.3 };
}

export function tick(sim: Sim) {
  const a = sim.alpha;
  const { nodes } = sim;
  for (const [s, t] of sim.links) {
    let dx = t.x + t.vx - s.x - s.vx, dy = t.y + t.vy - s.y - s.vy;
    const l = Math.hypot(dx, dy) || 1e-6;
    const k = ((l - LINK_DISTANCE) / l) * a / Math.min(s.degree, t.degree);
    dx *= k; dy *= k;
    const bias = s.degree / (s.degree + t.degree);
    t.vx -= dx * bias; t.vy -= dy * bias;
    s.vx += dx * (1 - bias); s.vy += dy * (1 - bias);
  }
  for (let i = 0; i < nodes.length; i++) {
    const p = nodes[i];
    for (let j = i + 1; j < nodes.length; j++) {
      const q = nodes[j];
      let dx = q.x - p.x, dy = q.y - p.y;
      // Two nodes on the same spot are split the same way every time.
      if (dx === 0 && dy === 0) { dx = (j - i) * 1e-3; dy = (i - j) * 1e-3; }
      const d2 = Math.max(dx * dx + dy * dy, 1);
      if (d2 > CHARGE_RANGE * CHARGE_RANGE) continue;
      const w = (CHARGE * a) / d2;
      p.vx += dx * w; p.vy += dy * w;
      q.vx -= dx * w; q.vy -= dy * w;
    }
  }
  for (const n of nodes) {
    if (n.pull) n.vx += (n.pull * LINK_DISTANCE * 1.5 - n.x) * SIDE_PULL * a;
    n.vx -= n.x * GRAVITY * a;
    n.vy -= n.y * GRAVITY * a;
  }
  for (const n of nodes) {
    if (n.fx != null) { n.x = n.fx; n.vx = 0; } else { n.vx *= 1 - VELOCITY_DECAY; n.x += n.vx; }
    if (n.fy != null) { n.y = n.fy; n.vy = 0; } else { n.vy *= 1 - VELOCITY_DECAY; n.y += n.vy; }
  }
  // Nodes never sit on each other: overlapping pairs are pushed apart, and
  // a held node stays where it is.
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const p = nodes[i], q = nodes[j];
      const pHeld = p.fx != null, qHeld = q.fx != null;
      if (pHeld && qHeld) continue;
      const min = p.r + q.r + COLLIDE_PAD;
      let dx = q.x - p.x, dy = q.y - p.y;
      if (dx === 0 && dy === 0) { dx = (j - i) * 1e-3; dy = (i - j) * 1e-3; }
      const d = Math.hypot(dx, dy);
      if (d >= min) continue;
      const push = (min - d) / d;
      const share = pHeld ? 0 : qHeld ? 1 : 0.5;
      p.x -= dx * push * share; p.y -= dy * push * share;
      q.x += dx * push * (1 - share); q.y += dy * push * (1 - share);
    }
  }
  sim.alpha += -sim.alpha * ALPHA_DECAY;
}

export const settled = (sim: Sim) => sim.alpha < ALPHA_MIN;

// Runs `sim` until it settles, at most `most` steps.
export function settle(sim: Sim, most = 400) {
  for (let i = 0; i < most && !settled(sim); i++) tick(sim);
  return sim;
}

export function reheat(sim: Sim, alpha = 0.3) {
  sim.alpha = Math.max(sim.alpha, alpha);
}

// ---- View ----

export interface View { k: number; tx: number; ty: number }

export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 4;
// Fitting never zooms in past this, so a graph of two nodes is not huge.
const FIT_ZOOM = 1.6;

export const clampZoom = (k: number) => Math.min(Math.max(k, MIN_ZOOM), MAX_ZOOM);

// The zoom and offset that show every node, with room under each for its
// label, in a `width` × `height` box.
export function fitView(nodes: readonly { x: number; y: number; r: number }[], width: number, height: number, pad = 16): View {
  if (!nodes.length) return { k: 1, tx: width / 2, ty: height / 2 };
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const n of nodes) {
    left = Math.min(left, n.x - n.r - 30);
    right = Math.max(right, n.x + n.r + 30);
    top = Math.min(top, n.y - n.r);
    bottom = Math.max(bottom, n.y + n.r + LABEL_HEIGHT + 4);
  }
  const k = clampZoom(Math.min((width - 2 * pad) / (right - left), (height - 2 * pad) / (bottom - top), FIT_ZOOM));
  return { k, tx: width / 2 - ((left + right) / 2) * k, ty: height / 2 - ((top + bottom) / 2) * k };
}

// `view` zoomed by `factor` about the point `at` in the box.
export function zoomAt(view: View, factor: number, at: { x: number; y: number }): View {
  const k = clampZoom(view.k * factor);
  const f = k / view.k;
  return { k, tx: at.x - (at.x - view.tx) * f, ty: at.y - (at.y - view.ty) * f };
}

// ---- Labels ----

export const LABEL_SIZE = 11;
export const LABEL_HEIGHT = 14;
// Wider than the average character of the app's fonts at LABEL_SIZE, for
// when the text cannot be measured.
export const LABEL_CHAR = 6.6;
// Below this zoom only the current and the hovered or focused node keep labels.
export const LABEL_ZOOM = 0.7;
const LABEL_CHARS = 24;
const FORCED_CHARS = 48;

export function cutLabel(text: string, most: number) {
  const chars = [...text];
  return chars.length <= most ? text : `${chars.slice(0, most - 1).join("").trimEnd()}…`;
}

export interface LabelCandidate {
  id: string;
  // The node's middle and radius on screen.
  x: number;
  y: number;
  r: number;
  text: string;
  // Higher ranks are labelled first; the node's link count.
  rank: number;
  // The current note and the hovered or focused node: always labelled.
  forced?: boolean;
  // Tried over the node first, for a node above the current note, whose
  // line to it would otherwise run through the label.
  above?: boolean;
}

export interface PlacedLabel { id: string; text: string; x: number; left: number; right: number; top: number; bottom: number }

const hits = (a: { left: number; right: number; top: number; bottom: number }, b: typeof a) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

function hitsCircle(box: { left: number; right: number; top: number; bottom: number }, c: { x: number; y: number; r: number }) {
  const nx = Math.min(Math.max(c.x, box.left), box.right), ny = Math.min(Math.max(c.y, box.top), box.bottom);
  return (nx - c.x) ** 2 + (ny - c.y) ** 2 < c.r * c.r;
}

// Where each label goes: under its node, or over it when under is taken
// (the other way round for `above`).
// No two labels overlap, and no label covers another node. Forced labels
// are placed first and kept inside the box; the rest go by rank and are
// left out where they don't fit, or when zoomed out past LABEL_ZOOM.
export function placeLabels(candidates: readonly LabelCandidate[], opts: { zoom: number; width: number; height: number; measure: (text: string) => number }): PlacedLabel[] {
  const pool = opts.zoom < LABEL_ZOOM ? candidates.filter((c) => c.forced) : [...candidates];
  pool.sort((a, b) => Number(!!b.forced) - Number(!!a.forced) || b.rank - a.rank || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const placed: PlacedLabel[] = [];
  for (const c of pool) {
    const text = cutLabel(c.text, c.forced ? FORCED_CHARS : LABEL_CHARS);
    const width = opts.measure(text) + 2;
    let x = c.x;
    if (c.forced) x = Math.min(Math.max(x, width / 2), Math.max(width / 2, opts.width - width / 2));
    const tops = [c.y + c.r + 2, c.y - c.r - 2 - LABEL_HEIGHT];
    if (c.above) tops.reverse();
    const boxes = tops.map((top) => ({ id: c.id, text, x, left: x - width / 2, right: x + width / 2, top, bottom: top + LABEL_HEIGHT }));
    const free = boxes.find((b) =>
      b.left >= 0 && b.right <= opts.width && b.top >= 0 && b.bottom <= opts.height
      && !placed.some((p) => hits(p, b))
      && !candidates.some((o) => o.id !== c.id && hitsCircle(b, o)));
    if (free) placed.push(free);
    else if (c.forced) placed.push(boxes.find((b) => !placed.some((p) => hits(p, b))) ?? boxes[0]);
  }
  return placed;
}
