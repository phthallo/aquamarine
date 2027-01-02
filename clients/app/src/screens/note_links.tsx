// The Links section at the end of a note: what the note mentions ("In this
// note") and what links to it ("Links here"), with a link to the graph.
// The same lists are the Links widget's List mode. Both come from
// linksAround, the graph's own data, so the list and the graph agree; what
// links here is filled in from the server's answer too, for records this
// device holds no index of.
import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, Show, type Accessor, type JSX } from "solid-js";
import { ChevronRight } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Page } from "../types";
import { isDaily, linksAround, nodeKind, type GraphNode } from "../link_graph";
import { parseCoreRef, type Backlink } from "../links";
import { coreRef, linkedFrom } from "../link_search";
import { plainText } from "../markdown";
import { hostFor } from "../extensions/hosts";
import { firstRows, linkRows } from "../link_list";
import { openNode, showGraph, type GraphNav } from "../link_open";
import { signalPer } from "../signal_per";
import { LinkKind } from "./link_kind";
import "../styles/later/note_editor.css";
import "../styles/note_links.css";

const SNIPPET = 160;
const SNIPPET_FETCHES = 12;

// One row of either list. `id` is a note's id or a record's ref, as in the graph.
// `own` is set for one whose kind has an icon: a workflow, or one that only
// holds the same thing as the note.
export interface LinkItem { id: string; node: GraphNode; kind: string; snippet: string; own?: Backlink | undefined }

// The two lists of note `pageId`, kept up to date with the store.
// `more` counts what links here that the server left off a long list.
export function useNoteLinks(store: Store, pageId: () => string): { out: Accessor<LinkItem[]>; here: Accessor<LinkItem[]>; more: Accessor<number> } {
  const s = useStore(store);
  const near = createMemo(() => linksAround(s(), pageId()), undefined,
    { equals: (a, b) => a === b || (!!a && !!b && JSON.stringify(a) === JSON.stringify(b)) });
  const centre = () => s().pages.get(pageId());

  // What links here that this device has no node for, from the server.
  const [found, setFound] = createSignal<Backlink[]>([]);
  const [whole, setWhole] = createSignal(0);
  createEffect(on(pageId, (id) => {
    let live = true;
    onCleanup(() => { live = false; });
    setFound([]);
    setWhole(0);
    void linkedFrom(store, coreRef("note", id), (part) => { if (live) setFound(part); })
      .catch(() => null).then((all) => {
        if (!live || !all) return;
        setFound(all.links);
        // A record listed twice, such as a person with two hangouts, gets one row.
        if (all.more) setWhole(new Set(all.links.map((l) => l.ref)).size + all.more);
      });
  }));

  const kindOf = (node: GraphNode) => {
    if (node.kind === "note") return node.date ? "daily note" : "note";
    if (node.kind === "missing") return "not created yet";
    const core = parseCoreRef(node.id);
    if (core) return core.kind;
    const slash = node.id.indexOf("/");
    return hostFor(store)?.referenceFor(node.id.slice(0, slash), node.label)?.extensionName ?? "";
  };
  const item = (node: GraphNode, snippet = ""): LinkItem => ({ id: node.id, node, kind: kindOf(node), snippet });

  const out = createMemo(() => (near()?.first ?? []).filter((n) => n.side === "out").map((n) => item(n)));
  const own = new Map<string, Backlink>();
  const hereNodes = createMemo(() => {
    const first = near()?.first ?? [];
    const nodes = first.filter((n) => n.side === "in" || n.both);
    const seen = new Set(nodes.map((n) => n.id));
    own.clear();
    for (const link of found()) {
      const core = parseCoreRef(link.ref);
      const id = core?.kind === "note" ? core.id : link.ref;
      if (seen.has(id) || id === pageId() || (link.through && first.some((n) => n.id === id))) continue;
      seen.add(id);
      if (link.through || link.kind === "workflow") own.set(id, link);
      const page = core?.kind === "note" ? s().pages.get(id) : undefined;
      nodes.push({ id, kind: nodeKind(core?.kind), label: link.label, side: "in", step: 1, parent: null, date: page && isDaily(page) ? page.title.trim() : undefined });
    }
    return nodes;
  });
  // The page list carries no bodies, so the notes that link here are loaded
  // as opening them would (store.loadPage, which opens sealed ones) for their
  // snippet line, at most SNIPPET_FETCHES of them per note. Locked notes stay shut.
  const [bodies, setBodies] = createSignal<ReadonlyMap<string, Page>>(new Map());
  createEffect(on(() => hereNodes().filter((n) => n.kind === "note" && !own.has(n.id)).map((n) => n.id).join(" "), (ids) => {
    let live = true;
    onCleanup(() => { live = false; });
    for (const id of ids.split(" ").filter(Boolean).slice(0, SNIPPET_FETCHES)) {
      const known = s().pages.get(id);
      if (bodies().has(id) || !known || typeof known.body === "string" || known.locked) continue;
      void store.loadPage(id).then((full) => {
        if (live) setBodies((was) => new Map(was).set(id, full));
      }, () => null);
    }
  }));
  const here = createMemo(() => {
    const self = centre();
    const resolve = s().linkResolver();
    const bodyOf = (id: string) => { const p = s().pages.get(id); return typeof p?.body === "string" ? p : bodies().get(id); };
    return hereNodes().map((n) => ({ ...item(n, n.kind === "note" && self ? linkSnippet(bodyOf(n.id), self, resolve) : ""), own: own.get(n.id) }));
  });
  // This device may list some that the server left out.
  const more = () => Math.max(0, whole() - hereNodes().length);
  return { out, here, more };
}

// "In this note" and "Links here", side by side where there is room.
export function LinkLists(props: { store: Store; nav: GraphNav; pageId: string; out: LinkItem[]; here: LinkItem[]; more: number; onOpen?: (() => void) | undefined }) {
  const open = (e: MouseEvent, node: GraphNode) => {
    e.preventDefault();
    openNode(props.store, props.nav, node, e.ctrlKey || e.metaKey);
    props.onOpen?.();
  };
  const row = (i: LinkItem, inDays = false) => (
    <li>
      <a href={i.node.kind === "note" ? `#/page/${i.id}` : "#"} class={i.node.kind === "missing" ? "missing" : undefined} onClick={(e) => open(e, i.node)}>{i.node.label}</a>
      <Show when={i.own} fallback={<Show when={i.kind && !inDays}><span class="kind">{i.kind}</span></Show>}>{(link) => <LinkKind link={link()} lower />}</Show>
      <Show when={i.snippet}><p class="snippet">{i.snippet}</p></Show>
    </li>
  );
  return (
    <div class="note-links-lists">
      <Show when={props.out.length}>
        <LinkGroup title="In this note" items={props.out} pageId={props.pageId} row={row} />
      </Show>
      <Show when={props.here.length}>
        <LinkGroup title="Links here" items={props.here} left={props.more} pageId={props.pageId} row={row} />
      </Show>
    </div>
  );
}

// One list: daily notes newest first, folded into one row past a few, and
// the first rows only until "Show N more". `left` counts those not in `items`.
function LinkGroup(props: { title: string; items: LinkItem[]; left?: number; pageId: string; row: (i: LinkItem, inDays?: boolean) => JSX.Element }) {
  const [all, setAll] = signalPer(() => props.pageId, false);
  const [daysOpen, setDaysOpen] = signalPer(() => props.pageId, false);
  const rows = createMemo(() => firstRows(linkRows(props.items, (i) => i.node.date), all()));
  const days = createUniqueId();
  return (
    <div>
      <h3>{props.title}</h3>
      <ul>
        <For each={rows().shown}>{(r) => (
          <Show when={r.kind === "days" && r} fallback={props.row((r as { item: LinkItem }).item)}>{(d) => (
            <li class="note-links-days">
              <button type="button" class="note-links-toggle" aria-expanded={daysOpen()} aria-controls={days} onClick={() => setDaysOpen(!daysOpen())}>
                {d().items.length} daily notes<ChevronRight size={12} aria-hidden="true" />
              </button>
              <Show when={daysOpen()}>
                <ul id={days}><For each={d().items}>{(i) => props.row(i, true)}</For></ul>
              </Show>
            </li>
          )}</Show>
        )}</For>
        <Show when={props.left && !rows().more}><li class="kind">{props.left} more</li></Show>
      </ul>
      <Show when={rows().more}>
        <button type="button" class="note-links-toggle" onClick={() => setAll(true)}>Show {rows().more} more</button>
      </Show>
    </div>
  );
}

export function NoteLinks(props: { store: Store; nav: GraphNav; pageId: string; onOpen?: () => void }) {
  const heading = createUniqueId();
  const { out, here, more } = useNoteLinks(props.store, () => props.pageId);
  const graph = (e: MouseEvent) => {
    e.preventDefault();
    props.onOpen?.();
    void showGraph(props.store, props.nav, props.pageId);
  };
  return (
    <Show when={out().length || here().length}>
      <section class="note-links" aria-labelledby={heading}>
        <header>
          <h2 id={heading}>Links</h2>
          <a href="#" class="note-links-open" onClick={graph}>Open graph</a>
        </header>
        <LinkLists store={props.store} nav={props.nav} pageId={props.pageId} out={out()} here={here()} more={more()} onOpen={props.onOpen} />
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
  const text = plainText(line);
  if (!text || text === to.title) return "";
  if (text.length <= SNIPPET) return text;
  const cut = text.lastIndexOf(" ", SNIPPET);
  return `${text.slice(0, cut > 0 ? cut : SNIPPET)}…`;
}
