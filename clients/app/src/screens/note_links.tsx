// The Links section at the end of a note: what the note mentions ("In this
// note") and what links to it ("Links here"), as two lists or as the graph.
// Both come from graphAround, the graph's own data, so the List and Graph
// views agree; what links here is filled in from the server's answer too,
// for records this device holds no index of.
import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, Show } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Page } from "../types";
import { graphAround, isDaily, type GraphNode } from "../link_graph";
import { coreRef, linkedFrom, parseCoreRef, type Backlink } from "../links";
import { hostFor } from "../extensions/hosts";
import { Segmented } from "~/ui/segmented";
import { useBox } from "~/ui/responsive";
import { LinkGraph, openNode, type GraphNav } from "./link_graph_widget";

type Shown = "list" | "graph";
const VIEW_KEY = "aquamarine.note-links-view";
const GRAPH_HEIGHT = 320;
const SNIPPET = 160;
const SNIPPET_FETCHES = 12;

function savedView(): Shown {
  try { return localStorage.getItem(VIEW_KEY) === "graph" ? "graph" : "list"; } catch { return "list"; }
}

// One row of either list. `id` is a note's id or a record's ref, as in the graph.
interface Item { id: string; node: GraphNode; kind: string; snippet: string }

export function NoteLinks(props: { store: Store; nav: GraphNav; pageId: string; onOpen?: () => void }) {
  const store = useStore(props.store);
  const heading = createUniqueId();
  const [view, setView] = createSignal<Shown>(savedView());
  const pick = (next: Shown) => {
    setView(next);
    try { localStorage.setItem(VIEW_KEY, next); } catch { /* storage unavailable */ }
  };
  const graph = createMemo(() => graphAround(store(), props.pageId, 1), undefined,
    { equals: (a, b) => a === b || (!!a && !!b && JSON.stringify(a) === JSON.stringify(b)) });
  const centre = () => store().pages.get(props.pageId);

  // What links here that the graph has no node for, from the server.
  const [found, setFound] = createSignal<Backlink[]>([]);
  createEffect(on(() => props.pageId, (id) => {
    let live = true;
    onCleanup(() => { live = false; });
    setFound([]);
    void linkedFrom(props.store, coreRef("note", id), (part) => { if (live) setFound(part); })
      .catch(() => null).then((all) => { if (live && all) setFound(all); });
  }));

  const kindOf = (node: GraphNode) => {
    if (node.kind === "note") { const p = store().pages.get(node.id); return p && isDaily(p) ? "daily note" : "note"; }
    if (node.kind === "missing") return "not created yet";
    const core = parseCoreRef(node.id);
    if (core) return core.kind;
    const slash = node.id.indexOf("/");
    return hostFor(props.store)?.referenceFor(node.id.slice(0, slash), node.label)?.extensionName ?? "";
  };
  const item = (node: GraphNode, snippet = ""): Item => ({ id: node.id, node, kind: kindOf(node), snippet });

  const out = createMemo(() => (graph()?.nodes ?? []).filter((n) => n.side === "out" && n.step === 1).map((n) => item(n)));
  const hereNodes = createMemo(() => {
    const nodes = (graph()?.nodes ?? []).filter((n) => n.step === 1 && (n.side === "in" || n.both));
    const seen = new Set(nodes.map((n) => n.id));
    for (const link of found()) {
      const core = parseCoreRef(link.ref);
      const id = core?.kind === "note" ? core.id : link.ref;
      if (seen.has(id) || id === props.pageId) continue;
      seen.add(id);
      nodes.push({ id, kind: link.kind, label: link.label, side: "in", step: 1, parent: null });
    }
    return nodes;
  });
  // The page list carries no bodies, so the notes that link here are loaded
  // as opening them would (store.loadPage, which opens sealed ones) for their
  // snippet line, at most SNIPPET_FETCHES of them per note. Locked notes stay shut.
  const [bodies, setBodies] = createSignal<ReadonlyMap<string, Page>>(new Map());
  createEffect(on(() => hereNodes().filter((n) => n.kind === "note").map((n) => n.id).join(" "), (ids) => {
    let live = true;
    onCleanup(() => { live = false; });
    for (const id of ids.split(" ").filter(Boolean).slice(0, SNIPPET_FETCHES)) {
      const known = store().pages.get(id);
      if (bodies().has(id) || !known || typeof known.body === "string" || known.locked) continue;
      void props.store.loadPage(id).then((full) => {
        if (live) setBodies((was) => new Map(was).set(id, full));
      }, () => null);
    }
  }));
  const here = createMemo(() => {
    const self = centre();
    const resolve = store().linkResolver();
    const bodyOf = (id: string) => { const p = store().pages.get(id); return typeof p?.body === "string" ? p : bodies().get(id); };
    return hereNodes().map((n) => item(n, n.kind === "note" && self ? linkSnippet(bodyOf(n.id), self, resolve) : ""));
  });

  let canvas: HTMLDivElement | undefined;
  const [box, setBox] = createSignal<HTMLDivElement>();
  const size = useBox(box);
  const open = (e: MouseEvent, node: GraphNode) => {
    e.preventDefault();
    openNode(props.store, props.nav, node, e.ctrlKey || e.metaKey);
    props.onOpen?.();
  };
  const row = (i: Item) => (
    <li>
      <a href={i.node.kind === "note" ? `#/page/${i.id}` : "#"} class={i.node.kind === "missing" ? "missing" : undefined} onClick={(e) => open(e, i.node)}>{i.node.label}</a>
      <Show when={i.kind}><span class="kind">{i.kind}</span></Show>
      <Show when={i.snippet}><p class="snippet">{i.snippet}</p></Show>
    </li>
  );

  return (
    <Show when={out().length || here().length}>
      <section class="note-links" aria-labelledby={heading}>
        <header>
          <h2 id={heading}>Links</h2>
          <Segmented label="Show links as" options={[["list", "List"], ["graph", "Graph"]]} value={view()} onChange={pick} />
        </header>
        <Show when={view() === "graph"} fallback={
          <div class="note-links-lists">
            <Show when={out().length}>
              <div>
                <h3>In this note</h3>
                <ul><For each={out()}>{row}</For></ul>
              </div>
            </Show>
            <Show when={here().length}>
              <div>
                <h3>Links here</h3>
                <ul><For each={here()}>{row}</For></ul>
              </div>
            </Show>
          </div>
        }>
          <div class="note-links-graph" ref={(el) => { canvas = el; setBox(el); }}>
            <Show when={size().width}>
              <LinkGraph store={props.store} nav={props.nav} pageId={props.pageId} depth={1} width={size().width} height={GRAPH_HEIGHT}
                orientation={size().width < 480 ? "stacked" : "across"} onEscape={() => canvas?.closest<HTMLElement>(".note-links")?.querySelector<HTMLElement>(".segment button[aria-pressed=true]")?.focus()} onOpen={() => props.onOpen?.()} />
            </Show>
          </div>
        </Show>
      </section>
    </Show>
  );
}

// The line of `from`'s body that links to `to`, as plain text cut at a word
// before SNIPPET characters; empty when the body is not on this device, or
// the line says no more than the link.
export function linkSnippet(from: Page | undefined, to: Page, resolve: (name: string) => Page | null): string {
  if (!from || typeof from.body !== "string") return "";
  const ref = `aquamarine:${coreRef("note", to.id)}`;
  const line = from.body.split("\n").find((l) => l.includes(ref) || [...l.matchAll(/\[\[([^\]|#^\n]+)/g)].some((m) => resolve(m[1])?.id === to.id));
  if (!line) return "";
  const text = line
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[((?:\\.|[^\]\\])*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+|#{1,6}\s+|>\s*)/, "")
    .replace(/[*_`~]/g, "")
    .trim();
  if (!text || text === to.title) return "";
  if (text.length <= SNIPPET) return text;
  const cut = text.lastIndexOf(" ", SNIPPET);
  return `${text.slice(0, cut > 0 ? cut : SNIPPET)}…`;
}
