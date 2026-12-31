// A note's neighbourhood: the notes and records it links, those that link
// it, and with two steps the notes linked with those. Built only from what
// is on this device, so encrypted workspaces work the same as plain ones.
// Drawing it lives in link_graph_layout.ts, loaded with the graph.
import { kept } from "./kept";
import { CONFLICT_COPY, type Store } from "./store";
import { isNote } from "./page_kind";
import type { Page } from "./types";
import { noteTitle } from "./format";
import { parseCoreRef, type CoreKind } from "./links";
import { coreRef } from "./link_search";
import { linkIndexFor } from "./link_index";
import { PREFIXES } from "./references";
import type { GraphEdge, GraphNode, LocalGraph, NodeKind, Side } from "./link_graph_layout";

export type { GraphEdge, GraphNode, LocalGraph, NodeKind } from "./link_graph_layout";

export const MAX_NODES = 120;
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
  for (const m of body.matchAll(REF_LINK)) if (!labels.has(kept(m[2]))) labels.set(kept(m[2]), m[1].replace(/\\(.)/g, "$1"));
  return labels;
}

function stripPrefix(label: string) {
  return label && PREFIXES.includes(label[0]) ? label.slice(1) : label;
}

// Projects and routines are drawn as records.
export function nodeKind(kind: CoreKind | undefined): NodeKind {
  return kind === "note" || kind === "task" || kind === "event" ? kind : "record";
}

const KIND_ORDER: Record<NodeKind, number> = { note: 0, daily: 1, missing: 2, task: 3, event: 4, record: 5, tag: 6, more: 7 };

function byKindAndLabel(a: GraphNode, b: GraphNode) {
  return KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.label.localeCompare(b.label);
}

function noteNode(page: Page, side: Side, step: 0 | 1 | 2, parent: string | null): GraphNode {
  const node: GraphNode = { id: page.id, kind: "note", label: noteTitle(page), side, step, parent };
  if (isDaily(page)) node.date = page.title.trim();
  return node;
}

export interface Neighbours {
  centre: GraphNode;
  // What the note links ("out", or "both" ways) and what links it ("in"),
  // notes first, then missing notes and records. Never capped.
  first: GraphNode[];
}

// The note `pageId` and everything one step from it. Null when the note is
// not on this device.
export function linksAround(store: Store, pageId: string): Neighbours | null {
  const centrePage = store.pages.get(pageId);
  if (!centrePage) return null;
  const graph = store.linkGraph();
  const centre = noteNode(centrePage, "centre", 0, null);

  const noteOut = new Set(graph.get(centrePage.id)?.out ?? []);
  const noteIn = new Set(graph.get(centrePage.id)?.in ?? []);
  for (const id of store.localReferrers(coreRef("note", centrePage.id))) if (id !== centrePage.id) noteIn.add(id);

  const leaves: GraphNode[] = [];
  const labels = centrePage.body ? refLabels(centrePage.body) : new Map<string, string>();
  for (const ref of new Set(store.refsOf(centrePage).map(kept))) {
    const core = parseCoreRef(ref);
    if (core?.kind === "note") { if (core.id !== centrePage.id) noteOut.add(core.id); continue; }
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
  for (const m of (centrePage.body ?? "").matchAll(/\[\[([^\]|#^\n]+)/g)) {
    const name = m[1].trim();
    if (!written.has(name.toLowerCase())) written.set(name.toLowerCase(), name);
  }
  for (const name of store.linksOf(centrePage)) {
    if (!resolve(name) && !store.attachments.find(name) && !store.attachments.uploading(name)) leaves.push({ id: `missing:${name}`, kind: "missing", label: written.get(name) ?? name, side: "out", step: 1, parent: null });
  }

  const self = coreRef("note", centrePage.id);
  const inLeaves = new Map<string, GraphNode>();
  const inLeaf = (ref: string, kind: NodeKind, label: string) => {
    if (!inLeaves.has(ref) && label) inLeaves.set(ref, { id: ref, kind, label, side: "in", step: 1, parent: null });
  };
  for (const t of store.tasks.values()) if (t.record_refs?.includes(self)) inLeaf(coreRef("task", t.id), "task", t.title);
  for (const e of store.cachedEvents()) if (e.record_refs?.includes(self)) inLeaf(coreRef("event", e.id), "event", e.title);
  for (const entry of linkIndexFor(store).known(self)) {
    const target = kept(entry.target), core = parseCoreRef(target);
    inLeaf(target, nodeKind(core?.kind), entry.label);
  }

  const first: GraphNode[] = [];
  for (const id of noteOut) {
    const page = store.pages.get(id);
    if (shown(page)) first.push({ ...noteNode(page, "out", 1, null), both: noteIn.has(id) || undefined });
  }
  for (const id of noteIn) {
    const page = store.pages.get(id);
    if (!noteOut.has(id) && shown(page)) first.push(noteNode(page, "in", 1, null));
  }
  first.push(...leaves, ...inLeaves.values());
  first.sort((a, b) => (a.side === b.side ? 0 : a.side === "out" ? -1 : 1) || byKindAndLabel(a, b));
  return { centre, first };
}

export interface GraphOptions {
  depth?: 1 | 2;
  // Each shown unless false.
  daily?: boolean;
  unresolved?: boolean;
  // Tags of the drawn notes as nodes; off unless true.
  tags?: boolean;
}

// The graph of note `pageId` within `depth` steps. Only notes are followed
// to the second step. Null when the note is not on this device.
export function graphAround(store: Store, pageId: string, opts: GraphOptions = {}): LocalGraph | null {
  const near = linksAround(store, pageId);
  if (!near) return null;
  const { centre } = near;
  const index = store.linkGraph();
  const keep = (n: GraphNode) => (opts.daily !== false || !n.date) && (opts.unresolved !== false || n.kind !== "missing");
  const first = near.first.filter(keep);
  const placed = new Map<string, GraphNode>([[centre.id, centre], ...first.map((n): [string, GraphNode] => [n.id, n])]);
  const edges: GraphEdge[] = [];
  for (const node of first) {
    edges.push(node.side === "out" ? { from: centre.id, to: node.id } : { from: node.id, to: centre.id });
    if (node.both) edges.push({ from: node.id, to: centre.id });
  }

  const second: GraphNode[] = [];
  if (opts.depth === 2) {
    for (const parent of first) {
      if (parent.kind !== "note") continue;
      const links = index.get(parent.id);
      if (!links) continue;
      for (const id of new Set([...links.out, ...links.in])) {
        const page = store.pages.get(id);
        if (!shown(page)) continue;
        edges.push(links.out.has(id) ? { from: parent.id, to: id } : { from: id, to: parent.id });
        if (placed.has(id)) continue;
        const node = noteNode(page, parent.side, 2, parent.id);
        if (!keep(node)) { edges.pop(); continue; }
        placed.set(id, node);
        second.push(node);
      }
    }
    second.sort(byKindAndLabel);
  }

  const tags: GraphNode[] = [];
  if (opts.tags) {
    for (const node of [centre, ...first, ...second]) {
      if (node.kind !== "note") continue;
      for (const name of store.pages.get(node.id)?.tags ?? []) {
        const id = `tag:${name}`;
        if (!placed.has(id)) {
          const tag: GraphNode = { id, kind: "tag", label: `#${name}`, side: "out", step: node.step === 0 ? 1 : 2, parent: null };
          placed.set(id, tag);
          tags.push(tag);
        }
        edges.push({ from: node.id, to: id });
      }
    }
  }

  const counts = { out: near.first.filter((n) => n.side === "out").length, in: near.first.filter((n) => n.side === "in" || n.both).length };
  return capped({ nodes: [centre, ...first, ...second, ...tags], edges: dedupe(edges), ...counts });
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
    const members = rest.filter((n) => n.side === side && !keep.has(n.id));
    if (!members.length) continue;
    const id = `more:${side}`;
    nodes.push({ id, kind: "more", label: `+${members.length} more`, side, step: 1, parent: null, members });
    edges.push(side === "out" ? { from: centre.id, to: id } : { from: id, to: centre.id });
  }
  return { ...graph, nodes, edges };
}
