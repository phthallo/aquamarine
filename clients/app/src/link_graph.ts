// A note's neighbourhood as a small graph: the notes and records it links
// on one side, those that link it on the other. Built only from what is on
// this device, so encrypted workspaces work the same as plain ones.
import { CONFLICT_COPY, type Store } from "./store";
import { isNote } from "./page_kind";
import type { Page } from "./types";
import { noteTitle } from "./format";
import { coreRef, parseCoreRef, type CoreKind } from "./links";
import { linkIndexFor } from "./link_index";
import { PREFIXES } from "./references";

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

export const MAX_NODES = 40;
const DAILY = /^\d{4}-\d{2}-\d{2}$/;
const REF_LINK = /\[((?:\\.|[^\]\\])*)\]\(aquamarine:([a-z0-9][a-z0-9-]{1,63}\/[\w-]{1,64})\)/g;

export function isDaily(page: Page) {
  return DAILY.test(page.title.trim());
}

function shown(page: Page | undefined): page is Page {
  return !!page && (isNote(page) || page.kind === "canvas") && !page.archived_at && !page.template && !page.title.endsWith(CONFLICT_COPY);
}

// The label each reference link in `body` was written with.
function refLabels(body: string) {
  const labels = new Map<string, string>();
  for (const m of body.matchAll(REF_LINK)) if (!labels.has(m[2])) labels.set(m[2], m[1].replace(/\\(.)/g, "$1"));
  return labels;
}

function stripPrefix(label: string) {
  return label && PREFIXES.includes(label[0]) ? label.slice(1) : label;
}

// Projects and routines are drawn as records.
function nodeKind(kind: CoreKind | undefined): NodeKind {
  return kind === "note" || kind === "task" || kind === "event" ? kind : "record";
}

const KIND_ORDER: Record<NodeKind, number> = { note: 0, daily: 1, missing: 2, task: 3, event: 4, record: 5, more: 6 };

function byKindAndLabel(a: GraphNode, b: GraphNode) {
  return KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.label.localeCompare(b.label);
}

// The notes, tasks, events and records within `depth` steps of the note
// `pageId`. Only notes are followed to the second step. Null when the note
// is not on this device.
export function graphAround(store: Store, pageId: string, depth: 1 | 2 = 1): LocalGraph | null {
  const centre = store.pages.get(pageId);
  if (!centre) return null;
  const graph = store.linkGraph();
  const placed = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const add = (node: GraphNode) => { placed.set(node.id, node); return node; };
  add({ id: centre.id, kind: "note", label: noteTitle(centre), side: "centre", step: 0, parent: null });

  const noteOut = new Set(graph.get(centre.id)?.out ?? []);
  const noteIn = new Set(graph.get(centre.id)?.in ?? []);
  for (const id of store.localReferrers(coreRef("note", centre.id))) if (id !== centre.id) noteIn.add(id);

  const leaves: GraphNode[] = [];
  const labels = centre.body ? refLabels(centre.body) : new Map<string, string>();
  for (const ref of store.refsOf(centre)) {
    const core = parseCoreRef(ref);
    if (core?.kind === "note") { if (core.id !== centre.id) noteOut.add(core.id); continue; }
    const saved = labels.get(ref) ?? "";
    const task = core?.kind === "task" ? store.tasks.get(core.id) ?? [...store.subtasks.values()].flat().find((t) => t.id === core.id) : undefined;
    const found = core?.kind === "task" ? task?.title
      : core?.kind === "event" ? store.cachedEvents().find((e) => e.id === core.id)?.title
      : core?.kind === "project" ? store.projects.get(core.id)?.name
      : core?.kind === "routine" ? store.routines.get(core.id)?.name
      : stripPrefix(saved);
    // Events are cached for some days only, so one not found may still exist.
    const gone = found == null && (core?.kind === "task" || core?.kind === "project" || core?.kind === "routine");
    leaves.push({ id: ref, kind: nodeKind(core?.kind), label: found || (core ? saved : "") || ref, side: "out", step: 1, parent: null, gone });
  }
  const resolve = store.linkResolver();
  const written = new Map<string, string>();
  for (const m of (centre.body ?? "").matchAll(/\[\[([^\]|#^\n]+)/g)) {
    const name = m[1].trim();
    if (!written.has(name.toLowerCase())) written.set(name.toLowerCase(), name);
  }
  for (const name of store.linksOf(centre)) {
    if (!resolve(name)) leaves.push({ id: `missing:${name}`, kind: "missing", label: written.get(name) ?? name, side: "out", step: 1, parent: null });
  }

  const self = coreRef("note", centre.id);
  const inLeaves = new Map<string, GraphNode>();
  const inLeaf = (ref: string, kind: NodeKind, label: string) => {
    if (!inLeaves.has(ref) && label) inLeaves.set(ref, { id: ref, kind, label, side: "in", step: 1, parent: null });
  };
  for (const t of store.tasks.values()) if (t.record_refs?.includes(self)) inLeaf(coreRef("task", t.id), "task", t.title);
  for (const e of store.cachedEvents()) if (e.record_refs?.includes(self)) inLeaf(coreRef("event", e.id), "event", e.title);
  for (const entry of linkIndexFor(store).known(self)) {
    const core = parseCoreRef(entry.target);
    inLeaf(entry.target, nodeKind(core?.kind), entry.label);
  }

  const first: GraphNode[] = [];
  for (const id of noteOut) {
    const page = store.pages.get(id);
    if (shown(page)) first.push({ id, kind: "note", label: noteTitle(page), side: "out", step: 1, parent: null, both: noteIn.has(id) || undefined });
  }
  for (const id of noteIn) {
    const page = store.pages.get(id);
    if (!noteOut.has(id) && shown(page)) first.push({ id, kind: "note", label: noteTitle(page), side: "in", step: 1, parent: null });
  }
  first.push(...leaves, ...inLeaves.values());
  first.sort((a, b) => (a.side === b.side ? 0 : a.side === "out" ? -1 : 1) || byKindAndLabel(a, b));
  for (const node of first) {
    add(node);
    edges.push(node.side === "out" ? { from: centre.id, to: node.id } : { from: node.id, to: centre.id });
    if (node.both) edges.push({ from: node.id, to: centre.id });
  }
  const counts = { out: first.filter((n) => n.side === "out").length, in: first.filter((n) => n.side === "in" || n.both).length };

  const second: GraphNode[] = [];
  if (depth === 2) {
    for (const parent of first) {
      if (parent.kind !== "note") continue;
      const near = graph.get(parent.id);
      if (!near) continue;
      const daily: GraphNode[] = [];
      const mine: GraphNode[] = [];
      for (const id of new Set([...near.out, ...near.in])) {
        const page = store.pages.get(id);
        if (placed.has(id) || !shown(page)) continue;
        const node: GraphNode = { id, kind: "note", label: noteTitle(page), side: parent.side, step: 2, parent: parent.id };
        placed.set(id, node);
        edges.push(near.out.has(id) ? { from: parent.id, to: id } : { from: id, to: parent.id });
        (isDaily(page) ? daily : mine).push(node);
      }
      if (daily.length > 1) {
        const id = `daily:${parent.id}`;
        for (const d of daily) for (const e of edges) { if (e.from === d.id) e.from = id; if (e.to === d.id) e.to = id; }
        mine.push({ id, kind: "daily", label: `${daily.length} daily notes`, side: parent.side, step: 2, parent: parent.id, members: daily.sort(byKindAndLabel) });
      } else {
        mine.push(...daily);
      }
      second.push(...mine.sort(byKindAndLabel));
    }
  }

  return capped({ nodes: [placed.get(centre.id)!, ...first, ...second], edges: dedupe(edges), ...counts });
}

function dedupe(edges: GraphEdge[]) {
  const seen = new Set<string>();
  return edges.filter((e) => e.from !== e.to && !seen.has(`${e.from}\n${e.to}`) && seen.add(`${e.from}\n${e.to}`));
}

// Past MAX_NODES, the nodes furthest out are folded into one "+N more" node
// per side. First-step nodes are kept before second-step ones.
function capped(graph: LocalGraph): LocalGraph {
  if (graph.nodes.length <= MAX_NODES) return graph;
  const [centre, ...rest] = graph.nodes;
  const foldedSides = (room: number) => new Set(rest.slice(room).map((n) => n.side)).size;
  const room = MAX_NODES - 1 - (foldedSides(MAX_NODES - 2) > 1 ? 2 : 1);
  const kept = rest.slice(0, room);
  const keep = new Set([centre.id, ...kept.map((n) => n.id)]);
  const nodes = [centre, ...kept];
  const edges = graph.edges.filter((e) => keep.has(e.from) && keep.has(e.to));
  for (const side of ["out", "in"] as const) {
    const members = rest.filter((n) => n.side === side && !keep.has(n.id)).flatMap((n) => n.members ?? [n]);
    if (!members.length) continue;
    const id = `more:${side}`;
    nodes.push({ id, kind: "more", label: `+${members.length} more`, side, step: 1, parent: null, members });
    edges.push(side === "out" ? { from: centre.id, to: id } : { from: id, to: centre.id });
  }
  return { ...graph, nodes, edges };
}

// Layout ---------------------------------------------------------------------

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
