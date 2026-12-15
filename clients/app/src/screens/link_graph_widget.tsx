// The Links widget: the open note's neighbourhood as a graph, or as two
// lists when the tile is too narrow to draw it.
import { createMemo, createSignal, createUniqueId, For, Show } from "solid-js";
import { Ellipsis, type LucideProps } from "lucide-solid";
import type { Component } from "solid-js";
import { useStore } from "../solid";
import { signalPer } from "../signal_per";
import type { Store } from "../store";
import { noteTitle } from "../format";
import type { Page } from "../types";
import type { Nav } from "./shell";
import type { Widget } from "../layout";
import { draggable } from "../dnd";
import { graphAround, layoutLocal, LABEL_SIZE, type GraphNode, type Orientation, type PlacedNode } from "../link_graph";
import { openRecord } from "./open_reference";
import { RecordCard, recordIcon } from "~/ui/record_card";
import { Segmented } from "~/ui/segmented";
import { WidgetBody, WidgetEmpty, WidgetHeading } from "~/ui/widget";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { NARROW_WIDTH, SHORT_HEIGHT, TILE_WIDTHS, useBox } from "~/ui/responsive";

const NO_LINKS = "No links";
const BAR = 32;
const MIN_HEIGHT = 200;

export function linkCounts(out: number, linkedIn: number) {
  return `Links out ${out} · Linked from ${linkedIn}`;
}

const isRecord = (node: GraphNode) => node.kind === "task" || node.kind === "event" || node.kind === "record";

function nodeIcon(store: Store, node: GraphNode): Component<LucideProps> | null {
  if (node.kind === "more" || node.kind === "daily") return Ellipsis;
  return isRecord(node) ? recordIcon(store, node.id, node.label) : null;
}

const RELATION: Record<string, string> = { centre: "this note", out: "a link out of this note", in: "links to this note" };

function describe(node: GraphNode) {
  if (node.kind === "missing") return `${node.label}, not created yet`;
  if (node.gone) return `${node.label}, not found`;
  if (node.side === "centre") return `${node.label}, ${RELATION.centre}`;
  return `${node.label}, ${node.both ? "linked both ways" : RELATION[node.side]}`;
}

// Opens what a node stands for, as the Links list did: a note, a new note
// for a missing one, or the task, event or record.
// A note screen's nav has no tabs; a new-tab click opens the note there.
type GraphNav = Pick<Nav, "page" | "newPage" | "go"> & Partial<Pick<Nav, "openTab">>;

function openNode(store: Store, nav: GraphNav, node: GraphNode, newTab: boolean) {
  if (node.kind === "note") return newTab && nav.openTab ? nav.openTab(`page/${node.id}`) : nav.page(node.id);
  if (node.kind === "missing") return nav.newPage(node.label);
  const slash = node.id.indexOf("/");
  openRecord(store, nav, node.id.slice(0, slash), node.id.slice(slash + 1), node.label);
}

function focusNote() {
  document.querySelector<HTMLElement>(".workspace .main :is(.ProseMirror, .cm-content)")?.focus();
}

// The node nearest `from` in the direction of an arrow key.
function nearest(nodes: PlacedNode[], from: PlacedNode, key: string) {
  const [dx, dy] = key === "ArrowRight" ? [1, 0] : key === "ArrowLeft" ? [-1, 0] : key === "ArrowDown" ? [0, 1] : [0, -1];
  let best: PlacedNode | null = null, score = Infinity;
  for (const p of nodes) {
    const along = (p.x - from.x) * dx + (p.y - from.y) * dy;
    if (p === from || along <= 0) continue;
    const s = along + 2 * Math.abs((p.x - from.x) * dy + (p.y - from.y) * dx);
    if (s < score) { score = s; best = p; }
  }
  return best;
}

export interface LinkGraphProps {
  store: Store;
  nav: GraphNav;
  pageId: string;
  depth: 1 | 2;
  width: number;
  height: number;
  orientation?: Orientation;
  // Escape from a node; the default focuses the open note.
  onEscape?: () => void;
  // After a node opened something.
  onOpen?: () => void;
}

// The graph drawn: edges in SVG, nodes as links over it so they take focus,
// drag and the theme's focus ring like any other link.
export function LinkGraph(props: LinkGraphProps) {
  const store = useStore(props.store);
  const arrow = createUniqueId();
  // A sync fires a change for any record; keeping an unchanged graph keeps
  // its nodes, so focus and a drag in progress survive it.
  const graph = createMemo(() => graphAround(store(), props.pageId, props.depth), undefined,
    { equals: (a, b) => a === b || (!!a && !!b && JSON.stringify(a) === JSON.stringify(b)) });
  const layout = createMemo(() => { const g = graph(); return g && layoutLocal(g, props.width, props.height, props.orientation); });
  const [foldedId, setFoldedId] = signalPer<string | null>(() => props.pageId, null);
  const folded = () => graph()?.nodes.find((n) => n.id === foldedId()) ?? null;
  const [current, setCurrent] = createSignal(props.pageId);
  const refs = new Map<string, HTMLElement>();
  const focusable = () => (layout()?.nodes.some((p) => p.node.id === current()) ? current() : props.pageId);

  function activate(e: MouseEvent, node: GraphNode) {
    e.preventDefault();
    if (node.members) return setFoldedId(node.id);
    openNode(props.store, props.nav, node, e.ctrlKey || e.metaKey);
    props.onOpen?.();
  }

  function onKey(e: KeyboardEvent, from: PlacedNode) {
    if (e.key === "Escape") {
      e.preventDefault();
      (props.onEscape ?? focusNote)();
      return;
    }
    if (!e.key.startsWith("Arrow")) return;
    e.preventDefault();
    const to = nearest(layout()!.nodes, from, e.key);
    if (!to) return;
    setCurrent(to.node.id);
    refs.get(to.node.id)?.focus();
  }

  const line = (from: PlacedNode, to: PlacedNode) => {
    const d = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    const ux = (to.x - from.x) / d, uy = (to.y - from.y) / d;
    return { x1: from.x + ux * (from.r + 1), y1: from.y + uy * (from.r + 1), x2: to.x - ux * (to.r + 2), y2: to.y - uy * (to.r + 2) };
  };

  return (
    <Show when={!folded()} fallback={<FoldedList store={props.store} nav={props.nav} node={folded()!} onBack={() => setFoldedId(null)} onOpen={props.onOpen} />}>
      <Show when={layout()}>{(l) => (
        <div class="link-graph-canvas" role="group" aria-label={`Link graph of ${graph()!.nodes[0].label}: ${linkCounts(graph()!.out, graph()!.in)}`} style={{ width: `${l().width}px`, height: `${l().height}px` }}>
          <svg width={l().width} height={l().height} aria-hidden="true">
            <defs>
              <marker id={arrow} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M0 1L9 5L0 9z" />
              </marker>
            </defs>
            <For each={l().edges}>{(e) => (
              <line {...line(e.from, e.to)} class={e.from.node.kind === "missing" || e.to.node.kind === "missing" ? "missing" : undefined}
                marker-end={`url(#${arrow})`} marker-start={e.both ? `url(#${arrow})` : undefined} />
            )}</For>
          </svg>
          <For each={l().nodes}>{(p) => {
            const Icon = nodeIcon(props.store, p.node);
            const page = p.node.kind === "note" ? p.node.id : null;
            return (
              <a href="#" ref={(el) => refs.set(p.node.id, el)} class={`gnode ${p.node.kind} ${p.node.side}${p.node.gone ? " gone" : ""}`}
                style={{ left: `${p.x - p.r}px`, top: `${p.y - p.r}px`, width: `${2 * p.r}px`, height: `${2 * p.r}px` }}
                tabindex={focusable() === p.node.id ? 0 : -1} title={p.node.label} aria-label={describe(p.node)}
                onFocus={() => setCurrent(p.node.id)} onClick={(e) => activate(e, p.node)} onKeyDown={(e) => onKey(e, p)}
                {...(page ? draggable({ type: "page", page_id: page }, p.node.label) : {})}>
                <Show when={Icon && p.r >= 5}><span class="gicon">{Icon && <Icon size={Math.round(p.r * 1.4)} aria-hidden="true" />}</span></Show>
                <Show when={p.label}>{(label) => (
                  <span class="glabel" aria-hidden="true" style={{
                    left: `${label().anchor === "start" ? label().x - p.x + p.r : label().anchor === "end" ? label().x - label().width - p.x + p.r : label().x - label().width / 2 - p.x + p.r}px`,
                    top: `${label().y - p.y + p.r - 7 * label().lines}px`, width: `${label().width}px`, "text-align": label().anchor === "middle" ? "center" : label().anchor === "end" ? "right" : "left", "font-size": `${LABEL_SIZE}px`
                  }}>{label().text}</span>
                )}</Show>
              </a>
            );
          }}</For>
          <GraphText nodes={l().nodes.map((p) => p.node)} activate={activate} onEscape={props.onEscape ?? focusNote} />
        </div>
      )}</Show>
    </Show>
  );
}

// The drawn nodes as text for screen readers: the note, then what links to
// it and what it links, one step out before two. Hidden until a link in it
// has keyboard focus.
function GraphText(props: { nodes: GraphNode[]; activate: (e: MouseEvent, node: GraphNode) => void; onEscape: () => void }) {
  const entry = (node: GraphNode) =>
    node.kind === "missing" ? `${node.label}, not created yet` : node.both ? `${node.label}, linked both ways` : node.label;
  const groups = () => {
    const of = (side: GraphNode["side"], step: number) => props.nodes.filter((n) => n.side === side && n.step === step);
    const all: [string, GraphNode[]][] = [
      ["This note", of("centre", 0)],
      ["Linked from", of("in", 1)],
      ["Linked from, 2 steps", of("in", 2)],
      ["Links out", of("out", 1)],
      ["Links out, 2 steps", of("out", 2)]
    ];
    return all.filter(([, nodes]) => nodes.length);
  };
  return (
    <div class="link-graph-text" onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); props.onEscape(); } }}>
      <For each={groups()}>{([heading, nodes]) => (
        <>
          <h4>{heading}</h4>
          <ul>
            <For each={nodes}>{(node) => <li><a href="#" onClick={(e) => props.activate(e, node)}>{entry(node)}</a></li>}</For>
          </ul>
        </>
      )}</For>
    </div>
  );
}

// What a "+N more" or "N daily notes" node folds, as a list.
function FoldedList(props: { store: Store; nav: GraphNav; node: GraphNode; onBack: () => void; onOpen?: (() => void) | undefined }) {
  return (
    <div class="link-graph-folded">
      <button type="button" class="link-graph-back" onClick={props.onBack}>Back</button>
      <WidgetHeading>{props.node.label}</WidgetHeading>
      <For each={props.node.members}>{(m) => (
        <Show when={isRecord(m)} fallback={
          <a href="#" class={m.kind === "missing" ? "missing" : ""} onClick={(e) => { e.preventDefault(); openNode(props.store, props.nav, m, e.ctrlKey || e.metaKey); props.onOpen?.(); }}
            {...(m.kind === "note" ? draggable({ type: "page", page_id: m.id }, m.label) : {})}>{m.label}</a>
        }>
          <RecordCard store={props.store} nav={props.nav} record={m.id} label={m.label} onOpen={props.onOpen} />
        </Show>
      )}</For>
    </div>
  );
}

// The narrow form: links out and in as lists, as the Links widget was.
export function LinkList(props: { store: Store; nav: Nav; page: Page }) {
  const store = useStore(props.store);
  const out = () => store().linksOf(props.page);
  const back = () => store().backlinksOf(props.page);
  const target = createMemo(() => store().linkResolver());
  const Link = (p: { label: string; target: Page | null }) => (
    <a href="#" class={p.target ? "" : "missing"} onClick={(e) => { e.preventDefault(); p.target ? props.nav.page(p.target.id) : props.nav.newPage(p.label); }} {...(p.target ? draggable({ type: "page", page_id: p.target.id }, noteTitle(p.target)) : {})}>{p.target ? noteTitle(p.target) : p.label}</a>
  );
  return (
    <>
      <WidgetHeading>Links out {out().length}</WidgetHeading>
      <For each={out()} fallback={<WidgetEmpty text="None" />}>{(t) => <Link label={t} target={target()(t)} />}</For>
      <WidgetHeading>Linked from {back().length}</WidgetHeading>
      <For each={back()} fallback={<WidgetEmpty text="None" />}>{(p) => <Link label={noteTitle(p)} target={p} />}</For>
    </>
  );
}

// Below this the graph opens as a sheet from the bottom, links out above
// the note and links in below it.
const PHONE = "(max-width: 599.98px)";

// The graph of note `pageId` over the app: a bottom sheet on a phone, a
// dialog elsewhere. Opening a node closes it.
export function openGraph(store: Store, nav: GraphNav, pageId: string) {
  const page = store.pages.get(pageId);
  if (!page) return Promise.resolve();
  const phone = !!window.matchMedia?.(PHONE).matches;
  const width = phone ? window.innerWidth - 32 : Math.min(window.innerWidth - 96, 464);
  const height = phone ? Math.min(Math.round(window.innerHeight * 0.6), 480) : 400;
  return openDialog<void>((close) => {
    const graph = graphAround(store, pageId, 1);
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent class={phone ? "link-graph-sheet phone" : "link-graph-sheet"} sheet={false}>
          <DialogTitle>{noteTitle(page)}</DialogTitle>
          <Show when={graph && graph.nodes.length > 1} fallback={<p class="empty">{NO_LINKS}</p>}>
            <span class="link-graph-count">{linkCounts(graph!.out, graph!.in)}</span>
            <LinkGraph store={store} nav={nav} pageId={pageId} depth={1} width={width} height={height}
              orientation={phone ? "stacked" : "across"} onEscape={() => close()} onOpen={() => close()} />
          </Show>
        </DialogContent>
      </Dialog>
    );
  });
}

export function LinkGraphWidget(props: { store: Store; nav: Nav; page: () => Page | null; config: Widget; tools: { save(): void } }) {
  const store = useStore(props.store);
  const [root, setRoot] = createSignal<HTMLDivElement>();
  const box = useBox(root);
  const [depth, setDepth] = createSignal<1 | 2>(props.config.depth === 2 ? 2 : 1);
  // Nothing measured yet, as in a test or before the pane lays out, counts
  // as narrow, so the lists always show something.
  const narrow = () => box().width < NARROW_WIDTH;
  const roomy = () => box().width >= TILE_WIDTHS.compact || box().height >= SHORT_HEIGHT;
  const shownDepth = () => (roomy() ? depth() : 1);
  const counts = createMemo(() => { const p = props.page(); return p && !narrow() ? graphAround(store(), p.id, 1) : null; });
  const pick = (value: "1" | "2") => {
    const next = value === "2" ? 2 : 1;
    setDepth(next);
    if (next === 2) props.config.depth = 2; else delete props.config.depth;
    props.tools.save();
  };
  return (
    <WidgetBody class="link-graph" ref={setRoot}>
      <Show when={!props.page()?.locked && props.page()} fallback={<WidgetEmpty text="No note open" />}>{(p) => (
        <Show when={!narrow()} fallback={<LinkList store={props.store} nav={props.nav} page={p()} />}>
          <Show when={p().body != null} fallback={<WidgetEmpty text="Loading" />}>
            <Show when={counts() && counts()!.nodes.length > 1} fallback={<WidgetEmpty text={NO_LINKS} />}>
              <div class="link-graph-bar">
                <span class="link-graph-count" title={linkCounts(counts()!.out, counts()!.in)}>{linkCounts(counts()!.out, counts()!.in)}</span>
                <Show when={roomy()}>
                  <Segmented label="Steps out" value={String(depth()) as "1" | "2"} onChange={pick}
                    options={[["1", "1 step"], ["2", "2 steps"]]} />
                </Show>
              </div>
              <LinkGraph store={props.store} nav={props.nav} pageId={p().id} depth={shownDepth()}
                width={box().width - 24} height={Math.max(box().height - 16 - BAR, MIN_HEIGHT)} />
            </Show>
          </Show>
        </Show>
      )}</Show>
    </WidgetBody>
  );
}
