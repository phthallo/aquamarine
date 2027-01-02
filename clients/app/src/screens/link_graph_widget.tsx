// The Links widget and the graph it draws: the open note's neighbourhood
// as a force-directed graph, like Obsidian's local graph, or as the same
// lists the note's footer shows. Loaded only when a graph or the widget is
// first shown.
import { createEffect, createMemo, createSignal, createUniqueId, For, Index, on, onCleanup, Show } from "solid-js";
import { LocateFixed, SlidersHorizontal } from "lucide-solid";
import { useStore } from "../solid";
import { signalPer } from "../signal_per";
import type { Store } from "../store";
import { noteTitle } from "../format";
import type { Page } from "../types";
import type { Nav } from "./shell";
import type { Widget } from "../layout";
import { motionOff } from "../eink";
import { graphAround, type GraphNode } from "../link_graph";
import {
  createSim, fitView, foldDaily, LABEL_CHAR, LABEL_SIZE, placeLabels, reheat, seedOf, settle, settled, tick, zoomAt,
  type Sim, type View
} from "../link_graph_layout";
import { openNode, PHONE, type GraphNav } from "../link_open";
import { LinkLists, useNoteLinks } from "./note_links";
import { RecordCard } from "~/ui/record_card";
import { Segmented } from "~/ui/segmented";
import { IconButton } from "~/ui/icon-button";
import { WidgetBody, WidgetEmpty, WidgetFailed, WidgetHeading } from "~/ui/widget";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { useBox } from "~/ui/responsive";
import { WidgetMenu } from "./widgets";
import { menuTarget, offerMenu } from "../menu_target";
import "../styles/link_graph.css";

const NO_LINKS = "No links yet. Type [[ in the note to link one.";
// Below this the bar keeps only its menu, and the List/Graph switch moves into it.
const COMPACT_BAR = 300;
// A graph needs at least this much room; a smaller tile shows the lists.
const MIN_GRAPH = { width: 140, height: 100 };

export interface GraphSettings {
  depth: 1 | 2;
  daily: boolean;
  tags: boolean;
  unresolved: boolean;
  arrows: boolean;
}

export const DEFAULT_SETTINGS: GraphSettings = { depth: 1, daily: true, tags: false, unresolved: true, arrows: false };

// The Links widget's saved settings, beside `kind`. Only values that differ
// from DEFAULT_SETTINGS and the Graph mode are written.
type LinksConfig = Widget & { mode?: "list"; daily?: false; tags?: true; unresolved?: false; arrows?: true };

function settingsOf(c: LinksConfig): GraphSettings {
  return { depth: c.depth === 2 ? 2 : 1, daily: c.daily !== false, tags: c.tags === true, unresolved: c.unresolved !== false, arrows: c.arrows === true };
}

function saveSettings(c: LinksConfig, s: GraphSettings) {
  if (s.depth === 2) c.depth = 2; else delete c.depth;
  if (!s.daily) c.daily = false; else delete c.daily;
  if (s.tags) c.tags = true; else delete c.tags;
  if (!s.unresolved) c.unresolved = false; else delete c.unresolved;
  if (s.arrows) c.arrows = true; else delete c.arrows;
}

const sameJSON = <T,>(a: T, b: T) => a === b || (!!a && !!b && JSON.stringify(a) === JSON.stringify(b));

let measureContext: CanvasRenderingContext2D | null | undefined;

// The width of a label as drawn in `el`'s font, or an estimate where text
// can't be measured (jsdom).
function measurer(el: Element): (text: string) => number {
  if (measureContext === undefined) measureContext = /jsdom/i.test(navigator.userAgent) ? null : document.createElement("canvas").getContext("2d");
  const ctx = measureContext;
  if (!ctx) return (text) => [...text].length * LABEL_CHAR;
  const font = `${LABEL_SIZE}px ${getComputedStyle(el).fontFamily}`;
  return (text) => { ctx.font = font; return ctx.measureText(text).width; };
}

function describe(node: GraphNode, centre: string) {
  if (node.id === centre) return `${node.label}, this note`;
  if (node.kind === "daily") return `${node.label}, show each`;
  if (node.kind === "more") return `${node.label}, show the list`;
  if (node.kind === "tag") return `${node.label}, tag`;
  if (node.kind === "missing") return `${node.label}, not created yet`;
  if (node.gone) return `${node.label}, not found`;
  const how = node.both ? "linked both ways" : node.side === "in" ? "links here" : "linked from this note";
  return `${node.label}, ${how}${node.step === 2 ? ", 2 steps" : ""}`;
}

function focusNote() {
  document.querySelector<HTMLElement>(".workspace .main :is(.ProseMirror, .cm-content)")?.focus();
}

export interface LinkGraphProps {
  store: Store;
  nav: GraphNav;
  pageId: string;
  width: number;
  height: number;
  settings: GraphSettings;
  // Bumped to fit the whole graph in view again.
  fitRequest?: () => number;
  // Whether more than DAILY_FOLD daily notes are drawn one by one.
  daysOpen: boolean;
  onDaysOpen: (open: boolean) => void;
  onEscape?: (() => void) | undefined;
  // After a node opened something.
  onOpen?: (() => void) | undefined;
}

// The graph: edges in SVG, nodes as links over it so they take focus and
// the theme's focus ring, and labels as text under them.
export function LinkGraph(props: LinkGraphProps) {
  const store = useStore(props.store);
  const arrow = createUniqueId();
  const raw = createMemo(() => graphAround(store(), props.pageId, {
    depth: props.settings.depth, daily: props.settings.daily, tags: props.settings.tags, unresolved: props.settings.unresolved
  }), undefined, { equals: sameJSON });
  const graph = createMemo(() => { const g = raw(); return g && foldDaily(g, props.daysOpen); });
  const [foldedId, setFoldedId] = signalPer<string | null>(() => props.pageId, null);
  const folded = () => graph()?.nodes.find((n) => n.id === foldedId()) ?? null;

  let el: HTMLDivElement | undefined;
  let sim: Sim | null = null;
  const [frame, setFrame] = createSignal(0);
  const bump = () => setFrame((n) => n + 1);
  const [view, setView] = createSignal<View>({ k: 1, tx: props.width / 2, ty: props.height / 2 });
  // Panned or zoomed by hand: a resize or a changed graph keeps the view.
  let moved = false;
  const fit = () => { if (sim) setView(fitView(sim.nodes, props.width, props.height)); };

  createEffect(on(graph, (g) => {
    const same = sim?.nodes[0]?.id === props.pageId;
    const prev = same ? new Map(sim!.nodes.map((n) => [n.id, { x: n.x, y: n.y }])) : undefined;
    sim = g ? settle(createSim(g, seedOf(props.pageId), prev)) : null;
    if (!same) moved = false;
    if (!moved) fit();
    bump();
  }));
  createEffect(on(() => [props.width, props.height], () => { if (!moved) fit(); }, { defer: true }));
  createEffect(on(() => props.fitRequest?.(), () => { moved = false; fit(); }, { defer: true }));

  // The simulation runs only after a drag, until it settles, and not while
  // the graph is off screen.
  let raf = 0;
  let visible = true;
  const run = () => {
    if (raf || !sim || !visible || settled(sim)) return;
    raf = requestAnimationFrame(function step() {
      raf = 0;
      if (!sim) return;
      tick(sim);
      bump();
      if (!settled(sim) && visible) raf = requestAnimationFrame(step);
    });
  };
  onCleanup(() => cancelAnimationFrame(raf));

  // Where each node is on screen this frame.
  const screen = createMemo(() => {
    frame();
    const v = view();
    const out = new Map<string, { x: number; y: number; r: number }>();
    for (const n of sim?.nodes ?? []) out.set(n.id, { x: n.x * v.k + v.tx, y: n.y * v.k + v.ty, r: Math.max(n.r * Math.sqrt(v.k), 2) });
    return out;
  });
  const at = (id: string) => screen().get(id) ?? { x: 0, y: 0, r: 0 };

  const [hot, setHot] = createSignal<string | null>(null);
  const near = createMemo(() => {
    const id = hot();
    if (!id) return null;
    const set = new Set([id]);
    for (const e of graph()?.edges ?? []) { if (e.from === id) set.add(e.to); if (e.to === id) set.add(e.from); }
    return set;
  });
  const edges = createMemo(() => {
    const s = screen();
    return (graph()?.edges ?? []).flatMap((e) => {
      const a = s.get(e.from), b = s.get(e.to);
      if (!a || !b) return [];
      const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const end = props.settings.arrows ? b.r + 2 : 0;
      return [{ e, x1: a.x, y1: a.y, x2: b.x - ((b.x - a.x) / d) * end, y2: b.y - ((b.y - a.y) / d) * end }];
    });
  });
  let measure: ((text: string) => number) | null = null;
  const labels = createMemo(() => {
    const s = screen(), g = graph(), h = hot(), n = near();
    if (!g) return [];
    const width = measure ?? (el ? (measure = measurer(el)) : (text: string) => [...text].length * LABEL_CHAR);
    const degree = new Map<string, number>();
    for (const e of g.edges) for (const id of [e.from, e.to]) degree.set(id, (degree.get(id) ?? 0) + 1);
    const centreY = at(props.pageId).y;
    return placeLabels(g.nodes.map((node) => ({
      ...at(node.id), id: node.id, text: node.label,
      rank: (n?.has(node.id) ? 1000 : 0) + (degree.get(node.id) ?? 0),
      forced: node.id === props.pageId || node.id === h,
      above: at(node.id).y < centreY
    })).filter((c) => s.has(c.id)), { zoom: view().k, width: props.width, height: props.height, measure: width });
  });

  // Pointer state: a node being dragged, or the view being panned or pinched.
  const pointers = new Map<number, { x: number; y: number }>();
  let drag: { id: string; pointer: number; start: { x: number; y: number }; moved: boolean } | null = null;
  let pan: { start: { x: number; y: number }; view: View } | null = null;
  let pinch: { dist: number; mid: { x: number; y: number }; view: View } | null = null;
  let dragged = false;
  const local = (e: { clientX: number; clientY: number }) => {
    const r = el!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const twoPoints = () => {
    const [a, b] = [...pointers.values()];
    return { dist: Math.hypot(b.x - a.x, b.y - a.y) || 1, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  };

  function nodeDown(e: PointerEvent, node: GraphNode) {
    if (e.button === 1) { e.preventDefault(); return; }
    if (e.button !== 0) return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    drag = { id: node.id, pointer: e.pointerId, start: local(e), moved: false };
  }
  function down(e: PointerEvent) {
    if (e.button !== 0) return;
    el!.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId, local(e));
    if (pointers.size === 2) { pinch = { ...twoPoints(), view: view() }; pan = null; }
    else pan = { start: local(e), view: view() };
  }
  function move(e: PointerEvent) {
    const p = local(e);
    if (drag && e.pointerId === drag.pointer && sim) {
      if (!drag.moved && Math.hypot(p.x - drag.start.x, p.y - drag.start.y) < 4) return;
      drag.moved = true;
      const node = sim.byId.get(drag.id);
      if (!node) return;
      const v = view();
      node.fx = (p.x - v.tx) / v.k;
      node.fy = (p.y - v.ty) / v.k;
      if (motionOff()) { node.x = node.fx; node.y = node.fy; bump(); } else { reheat(sim); run(); }
      return;
    }
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, p);
    if (pinch && pointers.size >= 2) {
      const now = twoPoints();
      const v = zoomAt(pinch.view, now.dist / pinch.dist, pinch.mid);
      setView({ ...v, tx: v.tx + now.mid.x - pinch.mid.x, ty: v.ty + now.mid.y - pinch.mid.y });
      moved = true;
    } else if (pan) {
      setView({ ...pan.view, tx: pan.view.tx + p.x - pan.start.x, ty: pan.view.ty + p.y - pan.start.y });
      moved = true;
    }
  }
  function up(e: PointerEvent) {
    if (drag && e.pointerId === drag.pointer) {
      const node = sim?.byId.get(drag.id);
      if (drag.moved && node && sim) {
        dragged = true;
        // The current note stays where it was put; the rest go back to the forces.
        if (node.id !== props.pageId) {
          if (motionOff()) { node.x = node.fx!; node.y = node.fy!; }
          node.fx = null; node.fy = null;
        }
        if (!motionOff()) { reheat(sim, 0.1); run(); }
      }
      drag = null;
      return;
    }
    pointers.delete(e.pointerId);
    pinch = null;
    const [rest] = pointers.values();
    pan = rest ? { start: rest, view: view() } : null;
  }
  // The drawing is made again after a folded list closes, so its listeners
  // go with each element.
  function attach(node: HTMLDivElement) {
    el = node;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      setView(zoomAt(view(), Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015)), local(e)));
      moved = true;
    };
    node.addEventListener("wheel", wheel, { passive: false });
    const seen = typeof IntersectionObserver === "function" ? new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) run(); else { cancelAnimationFrame(raf); raf = 0; }
    }) : null;
    seen?.observe(node);
    onCleanup(() => { node.removeEventListener("wheel", wheel); seen?.disconnect(); });
  }

  // Labels take no pointer, so a right-click on one reaches the graph
  // behind it: it opens the menu of the node the label names.
  const nodeEls = new Map<string, HTMLElement>();
  function labelMenu(e: MouseEvent) {
    if ((e.target as Element).closest("a.lg-node")) return;
    const p = local(e);
    const hit = labels().find((l) => p.x >= l.left && p.x <= l.right && p.y >= l.top && p.y <= l.bottom);
    const node = hit && nodeEls.get(hit.id);
    const target = node?.isConnected ? menuTarget(node) : null;
    if (target) offerMenu(e, target);
  }

  function activate(e: MouseEvent, node: GraphNode, newTab = e.ctrlKey || e.metaKey) {
    e.preventDefault();
    if (dragged) { dragged = false; return; }
    if (node.kind === "daily") return props.onDaysOpen(true);
    if (node.members) return setFoldedId(node.id);
    openNode(props.store, props.nav, node, newTab);
    props.onOpen?.();
  }

  return (
    <Show when={!folded()} fallback={<FoldedList store={props.store} nav={props.nav} node={folded()!} onBack={() => setFoldedId(null)} onOpen={props.onOpen} />}>
      <div ref={attach} class="lg" classList={{ hovering: !!near() }} role="group" aria-label={`Link graph of ${graph()?.nodes[0]?.label ?? ""}`}
        style={{ width: `${props.width}px`, height: `${props.height}px` }}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onContextMenu={labelMenu}>
        <svg class="lg-edges" width={props.width} height={props.height} aria-hidden="true">
          <defs>
            <marker id={arrow} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto">
              <path d="M0 1L9 5L0 9z" />
            </marker>
          </defs>
          {/* Index, not For: each frame of a drag makes new line and label
              objects, and these update the same elements in place. */}
          <Index each={edges()}>{(l) => (
            <line x1={l().x1} y1={l().y1} x2={l().x2} y2={l().y2}
              classList={{ near: l().e.from === hot() || l().e.to === hot() }}
              marker-end={props.settings.arrows ? `url(#${arrow})` : undefined} />
          )}</Index>
        </svg>
        <For each={graph()?.nodes ?? []}>{(node) => (
          <a href={node.kind === "note" ? `#/page/${node.id}` : "#"} class={`lg-node ${node.kind}`}
            classList={{ centre: node.id === props.pageId, gone: !!node.gone, near: !!near()?.has(node.id) }}
            style={{ transform: `translate(${at(node.id).x - at(node.id).r}px, ${at(node.id).y - at(node.id).r}px)`, width: `${2 * at(node.id).r}px`, height: `${2 * at(node.id).r}px` }}
            aria-label={describe(node, props.pageId)} draggable={false}
            ref={(a) => nodeEls.set(node.id, a)}
            data-ref={node.kind === "note" ? `page:${node.id}` : node.kind === "task" || node.kind === "event" || node.kind === "record" ? node.id : undefined}
            onPointerDown={(e) => nodeDown(e, node)} onClick={(e) => activate(e, node)}
            onAuxClick={(e) => { if (e.button === 1) activate(e, node, true); }}
            onPointerEnter={() => setHot(node.id)} onPointerLeave={() => setHot(null)}
            onFocus={() => setHot(node.id)} onBlur={() => setHot(null)}
            onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); (props.onEscape ?? focusNote)(); } }} />
        )}</For>
        <div class="lg-labels" aria-hidden="true">
          <Index each={labels()}>{(l) => (
            <span classList={{ "lg-label": true, near: !!near()?.has(l().id), centre: l().id === props.pageId }}
              style={{ transform: `translate(${l().left}px, ${l().top}px)`, width: `${l().right - l().left}px` }}>{l().text}</span>
          )}</Index>
        </div>
      </div>
    </Show>
  );
}

// What a "+N more" node folds, as a list.
function FoldedList(props: { store: Store; nav: GraphNav; node: GraphNode; onBack: () => void; onOpen?: (() => void) | undefined }) {
  const isRecord = (n: GraphNode) => n.kind === "task" || n.kind === "event" || n.kind === "record";
  return (
    <div class="lg-folded">
      <button type="button" class="lg-back" onClick={props.onBack}>Back to graph</button>
      <WidgetHeading>{props.node.label}</WidgetHeading>
      <For each={props.node.members}>{(m) => (
        <Show when={isRecord(m)} fallback={
          <a href="#" class={m.kind === "missing" ? "missing" : ""} onClick={(e) => { e.preventDefault(); openNode(props.store, props.nav, m, e.ctrlKey || e.metaKey); props.onOpen?.(); }}>{m.label}</a>
        }>
          <RecordCard store={props.store} nav={props.nav} record={m.id} label={m.label} onOpen={props.onOpen} />
        </Show>
      )}</For>
    </div>
  );
}

type Mode = "graph" | "list";

// The graph's settings as a menu, with the List/Graph switch in it when
// the bar has no room for the switch.
type MenuProps = { settings: GraphSettings; change: (s: GraphSettings) => void; mode: Mode; setMode?: ((m: Mode) => void) | undefined; daysOpen: boolean; onDaysOpen: (open: boolean) => void };

// The graph's settings as menu items, for its own menu and a pane's settings menu.
function GraphMenuItems(props: MenuProps) {
  const set = <K extends keyof GraphSettings>(key: K, value: GraphSettings[K]) => props.change({ ...props.settings, [key]: value });
  return (
    <>
      <Show when={props.setMode}>
        <DropdownMenuRadioGroup value={props.mode} onChange={(m: string) => props.setMode!(m as Mode)}>
          <DropdownMenuRadioItem value="graph" closeOnSelect>Graph</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="list" closeOnSelect>List</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
      </Show>
      <DropdownMenuRadioGroup value={String(props.settings.depth)} onChange={(d: string) => set("depth", d === "2" ? 2 : 1)}>
        <DropdownMenuRadioItem value="1">1 step out</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="2">2 steps out</DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuCheckboxItem checked={props.settings.daily} onChange={(on: boolean) => set("daily", on)}>Daily notes</DropdownMenuCheckboxItem>
      <Show when={props.settings.daily && props.daysOpen}>
        <DropdownMenuItem onSelect={() => props.onDaysOpen(false)}>Group daily notes</DropdownMenuItem>
      </Show>
      <DropdownMenuCheckboxItem checked={props.settings.tags} onChange={(on: boolean) => set("tags", on)}>Tags</DropdownMenuCheckboxItem>
      <DropdownMenuCheckboxItem checked={props.settings.unresolved} onChange={(on: boolean) => set("unresolved", on)}>Notes not created yet</DropdownMenuCheckboxItem>
      <DropdownMenuSeparator />
      <DropdownMenuCheckboxItem checked={props.settings.arrows} onChange={(on: boolean) => set("arrows", on)}>Arrows</DropdownMenuCheckboxItem>
    </>
  );
}

function GraphMenu(props: MenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger as={IconButton} size="sm" label="Graph options"><SlidersHorizontal size={16} aria-hidden="true" /></DropdownMenuTrigger>
      <DropdownMenuContent><GraphMenuItems {...props} /></DropdownMenuContent>
    </DropdownMenu>
  );
}

// The bar, and the graph or the lists under it, sized to whatever holds it.
// `head`: a pane's header, whose settings menu then holds the Graph / List
// switch and the graph's settings.
function LinksView(props: { store: Store; nav: GraphNav; page: Page; mode: Mode; setMode: (m: Mode) => void; settings: GraphSettings; change: (s: GraphSettings) => void; onOpen?: (() => void) | undefined; onEscape?: (() => void) | undefined; head?: (() => HTMLElement | undefined) | undefined; again?: (() => unknown) | undefined }) {
  const [root, setRoot] = createSignal<HTMLDivElement>();
  const [canvas, setCanvas] = createSignal<HTMLDivElement>();
  const box = useBox(root);
  const room = useBox(canvas);
  const [fitRequest, setFitRequest] = createSignal(0);
  const [daysOpen, setDaysOpen] = signalPer(() => props.page.id, false);
  const inPane = () => !!props.head;
  const compact = () => box().width < COMPACT_BAR;
  const { out, here, more } = useNoteLinks(props.store, () => props.page.id);
  const hasLinks = () => out().length > 0 || here().length > 0;
  // Nothing measured yet, as in a test before layout, draws the lists.
  const drawn = () => props.mode === "graph" && room().width >= MIN_GRAPH.width && room().height >= MIN_GRAPH.height;
  return (
    <div class="lg-view" ref={setRoot}>
      <Show when={inPane()}>
        <WidgetMenu head={props.head!}>
          <GraphMenuItems settings={props.settings} change={props.change} mode={props.mode} setMode={props.setMode} daysOpen={daysOpen()} onDaysOpen={setDaysOpen} />
        </WidgetMenu>
      </Show>
      <Show when={!inPane() || (props.mode === "graph" && hasLinks())}>
        <div class="lg-bar">
          <Show when={!inPane() && !compact()}>
            <Segmented label="Show links as" options={[["graph", "Graph"], ["list", "List"]]} value={props.mode} onChange={props.setMode} />
          </Show>
          <Show when={props.mode === "graph" && hasLinks()}>
            <IconButton size="sm" label="Fit graph" onClick={() => setFitRequest((n) => n + 1)}><LocateFixed size={16} aria-hidden="true" /></IconButton>
            <Show when={!inPane()}>
              <GraphMenu settings={props.settings} change={props.change} mode={props.mode} setMode={compact() ? props.setMode : undefined}
                daysOpen={daysOpen()} onDaysOpen={setDaysOpen} />
            </Show>
          </Show>
          <Show when={!inPane() && props.mode === "list" && compact()}>
            <GraphMenu settings={props.settings} change={props.change} mode={props.mode} setMode={props.setMode} daysOpen={false} onDaysOpen={setDaysOpen} />
          </Show>
        </div>
      </Show>
      <Show when={props.page.body != null} fallback={<Show when={props.again} fallback={<WidgetEmpty text="Loading" />}>{(again) => <WidgetFailed text="The note didn't load" retry={again()} />}</Show>}>
        <Show when={hasLinks()} fallback={<WidgetEmpty text={NO_LINKS} />}>
          <div class="lg-room" classList={{ list: props.mode === "list" }} ref={setCanvas}>
            <Show when={drawn()} fallback={<div class="note-links"><LinkLists store={props.store} nav={props.nav} pageId={props.page.id} out={out()} here={here()} more={more()} onOpen={props.onOpen} /></div>}>
              <LinkGraph store={props.store} nav={props.nav} pageId={props.page.id} width={room().width} height={room().height}
                settings={props.settings} fitRequest={fitRequest} daysOpen={daysOpen()} onDaysOpen={setDaysOpen}
                onEscape={props.onEscape} onOpen={props.onOpen} />
            </Show>
          </div>
        </Show>
      </Show>
    </div>
  );
}

// The graph of note `pageId` over the app: a bottom sheet on a phone, a
// dialog elsewhere. Opening a node closes it.
export function openGraph(store: Store, nav: GraphNav, pageId: string) {
  const page = store.pages.get(pageId);
  if (!page) return Promise.resolve();
  const phone = !!window.matchMedia?.(PHONE).matches;
  return openDialog<void>((close) => {
    const [mode, setMode] = createSignal<Mode>("graph");
    const [settings, setSettings] = createSignal(DEFAULT_SETTINGS);
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent class={phone ? "lg-sheet phone" : "lg-sheet"} sheet={false}>
          <DialogTitle>{noteTitle(page)}</DialogTitle>
          <LinksView store={store} nav={nav} page={store.pages.get(pageId) ?? page} mode={mode()} setMode={setMode}
            settings={settings()} change={setSettings} onOpen={() => close()} onEscape={() => close()} />
        </DialogContent>
      </Dialog>
    );
  });
}

export function LinkGraphWidget(props: { store: Store; nav: Nav; page: () => Page | null; config: Widget; tools: { save(): void }; head: () => HTMLElement | undefined; again?: (() => unknown) | undefined }) {
  const config = props.config as LinksConfig;
  const [mode, setModeSignal] = createSignal<Mode>(config.mode === "list" ? "list" : "graph");
  const [settings, setSettings] = createSignal(settingsOf(config));
  const setMode = (m: Mode) => {
    setModeSignal(m);
    if (m === "list") config.mode = "list"; else delete config.mode;
    props.tools.save();
  };
  const change = (s: GraphSettings) => {
    setSettings(s);
    saveSettings(config, s);
    props.tools.save();
  };
  return (
    <WidgetBody class="links-widget">
      <Show when={!props.page()?.locked && props.page()} fallback={<WidgetEmpty text="No note open" />}>{(p) => (
        <LinksView store={props.store} nav={props.nav} page={p()} mode={mode()} setMode={setMode} settings={settings()} change={change} head={props.head} again={props.again} />
      )}</Show>
    </WidgetBody>
  );
}
