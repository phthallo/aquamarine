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
import type { GraphEdge, GraphNode, LocalGraph, NodeKind } from "./link_graph_layout";

export * from "./link_graph_layout";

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
