// A canvas page: cards on an unbounded surface, panned and zoomed with one
// CSS transform. Only the cards in view and a quarter screen around it are
// in the DOM; past a cap, or zoomed far out, cards are drawn simpler, down to
// rectangles in one 2D canvas (levels in ./viewport.ts).
//
// Pointer: drag empty space to select with a box (Shift adds to the
// selection); Space+drag, the middle button or the Hand tool (H) to pan; the
// wheel pans, Ctrl+wheel zooms. A press with Shift or Ctrl held acts as the
// Select tool whatever tool is on (pressTool in ./pen_input.ts). Touch
// (./touch.ts): one finger pans, a tap selects and a second tap opens, a long
// press adds a card to the selection and drags it, or on empty space draws a
// box, two fingers pinch. Fingers do nothing while a pen draws.
// Keys: + - 0, arrows, Tab, Enter, Escape, Delete, Ctrl+D, Ctrl+G, Ctrl+] and Ctrl+[, Ctrl+Z.
// Pen strokes are selected, moved, copied and deleted like cards. Being
// drawn over the cards, a stroke within HIT of a press takes it first.

import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack, type Accessor, type JSX } from "solid-js";
import { CalendarDays, CircleCheck, Copy, FileText, Folder, Link, Search, Spline, Trash2, Type, User } from "lucide-solid";
import { deleteNote } from "../notify";
import { plainText } from "../markdown";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { COARSE, NARROW, useMedia } from "../ui/responsive";
import { addEdge, nodeId, deleteEdges, deleteNodes, duplicateNodes, extract, freeSpot, groupAround, insert, itemBoxes, labelEdge, moveNodes, moving, newNode, recolour, resizeNode, restack, setBackground, SHAPE_NAMES, snap, type NewKind } from "./edit";
import { readInk, strokeAt, strokeBox, writeInk, type Stroke } from "./ink";
import { addressIn, linkInfo } from "./link_info";
import { colourStyle, customLine } from "./colour";
import { COLOURS, ConnectBar, PointMenu, SelectionBar, ZoomPill, type MenuEntry, type MenuIcon } from "./controls";
import { anchor, arrowPoints, Edges, facingSides, labelAt, snapEnd, type Point } from "./edges";
import { allArrows, freeArrows, isFree, moveEnd, putArrow, writeArrows } from "./arrows";
import { backgroundOf, BACKGROUNDS, baseName, fileNoteTitle, imageOf, nodeField, parseCanvas, presetVar, serializeCanvas, shapeOf, type Arrow, type ArrowEnd, type Canvas, type CanvasNode, type Side } from "./model";
import { pressTool, type Tool } from "./pen_input";
import { palm, PEN_NEAR_MS, TouchGestures, type Gesture } from "./touch";
import { nextTask } from "../next_task";
import { tick } from "../ui/haptics";
import { edgeStep, pageTurned, paging } from "../ui/press";
import { bounds, cull, DOM_CAP, drawnRect, fit, keepMounted, levelFor, openingView, panBy, readingOrder, toCanvas, toScreen, transformCss, wheelFactor, zoomAt, type Box, type Level, type View } from "./viewport";
import "../styles/canvas.css";

// What an ink layer (canvas/ink*) gets to draw in canvas coordinates.
export interface InkSlot {
  view: Accessor<View>;
  // A client point in canvas coordinates.
  toCanvas: (clientX: number, clientY: number) => Point;
  readonly root: HTMLElement;
  readonly canvas: Canvas;
  // One undo step; does nothing while read only.
  commit(next: Canvas): void;
  readonly readOnly: boolean;
  // The ink layer says when a pen stroke starts and ends: fingers are palms
  // meanwhile.
  setDrawing(on: boolean): void;
  // An empty text card at the centre of the view, being edited.
  addText(): void;
  // A new card or frame of `kind` at the centre of the view, being edited.
  addNew(kind: NewKind): void;
  // The kinds of card to add, over the toolbar's `button`.
  openAdd(button: HTMLElement): void;
}

// What the list of kinds adds through the page (SurfaceProps.onAdd): a kind
// of record, a link, or "all" for a search of every kind.
export type AddKind = "note" | "task" | "project" | "person" | "event" | "link" | "all";
const ADD_KINDS: [AddKind, string, MenuIcon][] = [["note", "Note", FileText], ["task", "Task", CircleCheck], ["project", "Project", Folder], ["person", "Person", User], ["event", "Event", CalendarDays], ["link", "Link", Link]];
// Where a card is added: the canvas point it goes to, and the client point its
// menu and search open at, above it for a toolbar button.
export interface AddSpot { at: Point; client: Point; above?: boolean | undefined }

// What a card body (canvas/cards) gets from the surface. Its fields are
// getters, so reading them in JSX tracks them.
// A card body is made once per card; `node` is the card as it is now.
export interface CardSlot {
  readonly node: CanvasNode;
  readonly level: Level;
  readonly selected: boolean;
  readonly editing: boolean;
  // Replaces the node, as one undo step: call it once on commit, not per key.
  change(next: CanvasNode): void;
  stopEditing(): void;
}

// What drops (canvas/cards) use to add to the canvas.
export interface SurfaceApi {
  root: HTMLElement;
  toCanvas(clientX: number, clientY: number): Point;
  // Appends the nodes as one undo step and selects them; a single card is
  // panned into view.
  add(nodes: CanvasNode[]): void;
  edit(id: string): void;
  openKinds(spot: AddSpot): void;
  // The card as it is now, or with `anywhere` as a step of Undo or Redo has it.
  node(id: string, anywhere?: boolean): CanvasNode | undefined;
  // Replaces a card, as one undo step.
  change(next: CanvasNode): void;
  // Changes a card in every step of Undo and Redo too, so the change is no
  // step of its own. False while a card is dragged or resized: try again.
  amend(id: string, change: (node: CanvasNode) => CanvasNode): boolean;
  // The ids of the selected cards and arrows.
  selected(): ReadonlySet<string>;
}

export interface SurfaceProps {
  body: string;
  onBody: (body: string) => void;
  readOnly?: boolean | undefined;
  // Enter or a double-click on a file or link card; text and group cards
  // start editing instead.
  onOpen?: ((node: CanvasNode) => void) | undefined;
  // A card's accessible name; cardTitle without it.
  cardLabel?: ((node: CanvasNode) => string) | undefined;
  // A card's body, and a group's label. At the title level it draws only a
  // heading, and never mounts the full body. Without it, the plain bodies
  // below.
  card?: ((node: CanvasNode, slot: CardSlot) => JSX.Element) | undefined;
  onReady?: ((api: SurfaceApi) => void) | undefined;
  // The pen layer, drawn above the cards.
  ink?: ((slot: InkSlot) => JSX.Element) | undefined;
  // Opens the search for a card of `kind` to put at `spot`.
  onAdd?: ((kind: AddKind, spot: AddSpot) => void) | undefined;
  // Whether there are people to add; the list of kinds has no Person without.
  hasPeople?: (() => boolean) | undefined;
  // Where an open search puts its card, marked on the surface.
  adding?: AddSpot | null | undefined;
  // Puts a link card for a pasted address at `at`.
  onLink?: ((url: string, at: Point) => void) | undefined;
  // Opens a link card's address to be edited, at a client point.
  onEditLink?: ((node: CanvasNode, client: Point) => void) | undefined;
  // Files pasted or dropped on the surface, to be put at `at`.
  onFiles?: ((files: File[], at: Point) => void) | undefined;
  // The canvas the view is kept for: a surface opened again with the same
  // key, such as after the list view, shows the last view, not the opening fit.
  viewKey?: string | null | undefined;
  // The address of the attachment the canvas is drawn over (IMAGE_FIELD),
  // or null while it loads or is missing.
  imageUrl?: ((file: string) => string | null) | undefined;
}

// The last view of each canvas, for this session.
const keptViews = new Map<string, View>();

// A pointerdown inside one of these (a task's checkbox, a link, an editor)
// selects the card but leaves the press to the control. A press on a link
// or a button that then moves past CLICK_SLOP moves the card; in a field it
// never does.
export const LIVE = "[data-canvas-live], .card-prose a[href], .note-drawing :is(button, input, [tabindex])";
const TYPING = "input, textarea, select, [contenteditable], .card-editor";
const FOCUSABLE = "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";
const editable = (n: CanvasNode) => n.type === "text" || n.type === "group";

const ARROW_STEP = 8;
const ARROW_STEP_BIG = 64;
const KEY_ZOOM = 1.25;
const ZOOM_SETTLE_MS = 150;
const DETAIL: Record<Level, number> = { rects: 0, title: 1, full: 2 };
// A press that moves less than this is a click.
const CLICK_SLOP = 4;
// The pointer id of a box drawn by a finger after a long press, which the
// touch gestures drive rather than pointer events.
const TOUCH_BOX = -1;
const SIDES: Side[] = ["top", "right", "bottom", "left"];
const BACKGROUND_NAMES = { dots: "Dots", grid: "Grid", lines: "Lines", none: "None" } as const;
// Room the floating title, toolbar and zoom pill take, kept clear by a fit.
const FIT_PAD = 72;
// How near, in screen pixels, a moved card's edge or middle snaps to another's.
const SNAP = 6;
// How near, in screen pixels, an arrow end dropped outside a card attaches to
// it: wider for a finger, which hides the edge it aims at, and on e-ink.
const END_REACH = { mouse: 16, touch: 28, eink: 32 };
// How near, in screen pixels, a drag must come to the surface's edge to pan
// it, and the most it pans a frame.
const EDGE_PAN = 48;
const PAN_STEP = 16;
// Two taps on empty space this close together zoom in.
const DOUBLE_TAP_MS = 300;
const CHROME = "[data-canvas-chrome]";
// The selection bar's height, in px: a pill of 28 px buttons, or 44 px ones on touch.
const BAR_TALL = { mouse: 36, touch: 50 };
// How near, in screen pixels, a press must be to a pen stroke's edge to take it.
const HIT = 6;
// Room left between a selected stroke and its outline, in canvas pixels.
const STROKE_PAD = 4;

// A text card's first line with words, as a reader sees it.
export function textTitle(text: string) {
  for (const line of text.split("\n")) {
    const plain = line.trim() && plainText(line);
    if (plain) return plain;
  }
  return "";
}

export function cardTitle(node: CanvasNode): string {
  switch (node.type) {
    case "text": return textTitle(node.text) || SHAPE_NAMES[shapeOf(node) ?? "text"];
    case "file": return fileNoteTitle(node.file) ?? baseName(node.file);
    case "link": return linkInfo(node)?.title ?? node.url;
    case "group": return node.label || "Group";
    // A type from an Obsidian plugin, kept as it was.
    default: return String((node as { type: unknown }).type);
  }
}

type Drag =
  | { kind: "pan"; id: number; x: number; y: number; start: View; moved: boolean }
  | { kind: "move"; id: number; x: number; y: number; before: Canvas; ids: string[]; moved: boolean; box: Box | null; others: Box[]; only: string | null }
  | { kind: "resize"; id: number; x: number; y: number; before: Canvas; node: CanvasNode }
  | { kind: "marquee"; id: number; from: Point; to: Point; add: Set<string> }
  // A new arrow from a card's side handle, or an existing arrow's `end`
  // dragged by its handle. `to` is where the end is now, and `target` the
  // card and side it would attach to there.
  | { kind: "edge"; id: number; arrow: Arrow; isNew: boolean; end: ArrowEnd; origin: Point; to: Point; target: { node: string; side?: Side } | null; reach: number };

export default function Surface(props: SurfaceProps) {
  let root!: HTMLDivElement;
  // A signal, so the drawing waits for the element when the canvas opens at this level.
  const [rectsEl, setRectsEl] = createSignal<HTMLCanvasElement>();
  const phone = useMedia(COARSE);
  const narrow = useMedia(NARROW);
  const empty: Canvas = { nodes: [], edges: [] };
  let sent = props.body;
  const [canvas, setCanvas] = createSignal<Canvas>(parseCanvas(props.body) ?? empty);
  const image = createMemo(() => imageOf(canvas()));
  // Fits take in the image the canvas is drawn over.
  const imageBoxes = (): Box[] => { const i = image(); return i ? [{ x: 0, y: 0, width: i.width, height: i.height }] : []; };
  const [size, setSize] = createSignal({ width: 0, height: 0 });
  // Surface px from the top that the page's floating title and actions
  // (.canvas-head, screens/pages.tsx) cover, plus a gap; the selection bar stays below.
  const [headRoom, setHeadRoom] = createSignal(8);
  const [view, setFittedView] = createSignal<View>({ x: 0, y: 0, zoom: 1 });
  // A zoom or pan before the surface has a size skips the opening fit, which
  // would otherwise replace it once the size arrives.
  const setView = (v: View) => { fitted = true; setFittedView(v); };
  const [selected, setSelected] = createSignal<ReadonlySet<string>>(new Set());
  const [drag, setDrag] = createSignal<Drag | null>(null);
  const [labelling, setLabelling] = createSignal<string | null>(null);
  const [editing, setEditing] = createSignal<string | null>(null);
  const [space, setSpace] = createSignal(false);
  const undos: Canvas[] = [];
  const redos: Canvas[] = [];
  let fitted = false;
  let closed!: () => void;
  const gone = new Promise<void>((r) => (closed = r));
  onCleanup(() => closed());

  // A body from elsewhere (sync, another tab) replaces the cards; the view
  // stays where it is.
  createEffect(on(() => props.body, (body) => {
    if (body === sent) return;
    sent = body;
    const next = parseCanvas(body);
    if (!next) return;
    setCanvas(next);
    undos.length = 0;
    redos.length = 0;
    const ids = new Set([...next.nodes.map((n) => n.id), ...allArrows(next).map((e) => e.id)]);
    const edited = editing(), label = labelling(), link = linking();
    if (edited && !ids.has(edited)) setEditing(null);
    if (label && !ids.has(label)) setLabelling(null);
    if (link && !(ids.has(link.from) && ids.has(link.to))) setLinking(null);
  }, { defer: true }));

  function commit(next: Canvas, before = canvas()) {
    if (props.readOnly || next === before) return;
    undos.push(before);
    redos.length = 0;
    setCanvas(next);
    sent = serializeCanvas(next);
    props.onBody(sent);
  }
  function step(from: Canvas[], to: Canvas[]) {
    const prev = from.pop();
    if (!prev) return;
    to.push(canvas());
    setCanvas(prev);
    sent = serializeCanvas(prev);
    props.onBody(sent);
  }

  const byId = createMemo(() => new Map(canvas().nodes.map((n) => [n.id, n])));
  const strokes = createMemo(() => readInk(canvas()));
  const strokeById = createMemo(() => new Map(strokes().map((s) => [s.id, s])));
  // What can be moved, copied and deleted: cards and strokes, not arrows.
  const selectedItems = () => [...selected()].filter((id) => byId().has(id) || strokeById().has(id));
  // What a drag or the arrow keys move: those, and selected free arrows.
  const movable = () => [...selectedItems(), ...freeArrows(canvas()).filter((a) => selected().has(a.id)).map((a) => a.id)];
  const selectedStrokeIds = createMemo(() => strokes().filter((s) => selected().has(s.id)).map((s) => s.id), [], { equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]) });
  // The topmost stroke under a client point.
  const strokeHit = (clientX: number, clientY: number) => strokeAt(strokes(), at(clientX, clientY), HIT / view().zoom);
  const node = (id: string) => byId().get(id);
  const isSelected = (id: string) => selected().has(id);
  // Connect mode, from C, Connect or a tap on a side handle: a tap or click
  // on a card connects to it and one on empty space leaves a free end
  // there; Tab or the arrow keys pick a card (`to`, `from` until picked) and
  // Enter connects. `side` is the handle's.
  const [linking, setLinking] = createSignal<{ from: string; to: string; side?: Side | undefined } | null>(null);
  // Read by screen readers from a live region: what is selected, and what
  // the last keyboard step did.
  const [said, say] = createSignal("");
  const selectedNodes = () => canvas().nodes.filter((n) => selected().has(n.id));

  // The cards in the view and a margin around it.
  const drawn = createMemo(() => {
    const s = size();
    const nodes = canvas().nodes;
    const picked = s.width ? cull(nodes, drawnRect(view(), s.width, s.height)) : nodes.map((_, i) => i);
    return picked.map((i) => nodes[i]);
  });
  // A zoom adds detail and restyles cards only once it settles, so cards
  // scale as they are instead of mounting bodies mid-gesture. Less detail
  // comes at once.
  const [settledZoom, setSettledZoom] = createSignal(view().zoom);
  let settling: ReturnType<typeof setTimeout> | undefined;
  createEffect(on(() => view().zoom, (zoom) => {
    clearTimeout(settling);
    settling = setTimeout(() => setSettledZoom(zoom), ZOOM_SETTLE_MS);
  }, { defer: true }));
  onCleanup(() => clearTimeout(settling));
  const cap = () => (phone() ? DOM_CAP.phone : DOM_CAP.desktop);
  const level = createMemo<Level>(() => {
    const now = levelFor(view().zoom, drawn().length, cap());
    const settled = levelFor(settledZoom(), drawn().length, cap());
    return DETAIL[now] <= DETAIL[settled] ? now : settled;
  });
  // Cards being selected, edited or dragged are never hidden.
  const pinned = createMemo(() => {
    const ids = new Set(selected());
    const e = editing();
    if (e) ids.add(e);
    return ids;
  });
  const sameIds = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((id) => b.has(id));
  const shown = createMemo<ReadonlySet<string>>(() => new Set([...drawn().map((n) => n.id), ...pinned()]), new Set<string>(), { equals: sameIds });
  // A card once drawn stays mounted, hidden while out of view, so a pan back
  // and forth does not rebuild it; past the cap the least recently shown
  // card is unmounted.
  let seen = new Map<string, number>();
  let pass = 0;
  const mounted = createMemo<ReadonlySet<string>>(() => {
    const ids = byId();
    seen = keepMounted(seen, [...shown()].filter((id) => ids.has(id)), cap(), ++pass);
    for (const id of seen.keys()) if (!ids.has(id)) seen.delete(id);
    return new Set(seen.keys());
  }, new Set<string>(), { equals: sameIds });
  // Ids, not nodes, and equal while the same cards stay mounted in the same
  // order, so a drag or an edit does not walk the cards' elements again.
  const domIdList = createMemo(() => (level() === "rects" ? [] : canvas().nodes.filter((n) => mounted().has(n.id)).map((n) => n.id)), [], { equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]) });
  const domIds = createMemo<ReadonlySet<string>>(() => new Set(domIdList()));
  createEffect(() => {
    const show = shown();
    domIds();
    for (const el of root.querySelectorAll<HTMLElement>(".canvas-world > [data-node]")) el.style.display = show.has(el.dataset.node ?? "") ? "" : "none";
    for (const el of root.querySelectorAll<SVGElement>(".canvas-edges > [data-edge]")) {
      const e = edgeById().get(el.dataset.edge ?? "");
      el.style.display = e && (show.has(e.fromNode as string) || show.has(e.toNode as string) || (!e.fromNode && !e.toNode)) ? "" : "none";
    }
  });
  // Edge positions by the cards they touch. Moving cards keeps the edges
  // list, so this is rebuilt only when edges change, and a pan, zoom or drag
  // looks up the cards in the page instead of filtering every edge. Free
  // arrows are in the list too.
  const edgeList = createMemo(() => allArrows(canvas()));
  const edgeById = createMemo(() => new Map(edgeList().map((e) => [e.id, e])));
  // What is gone (undone, erased, changed elsewhere) leaves the selection.
  createEffect(() => {
    const sel = selected();
    const there = (id: string) => byId().has(id) || edgeById().has(id) || strokeById().has(id);
    if ([...sel].some((id) => !there(id))) setSelected(new Set([...sel].filter(there)));
  });
  const edgesOf = createMemo(() => {
    const by = new Map<string, number[]>();
    const put = (id: string, i: number) => { const list = by.get(id); if (list) list.push(i); else by.set(id, [i]); };
    // An arrow with no card at either end is always drawn, under "".
    edgeList().forEach((e, i) => {
      const a = e.fromNode as string | undefined, b = e.toNode as string | undefined;
      if (a) put(a, i);
      if (b && b !== a) put(b, i);
      if (!a && !b) put("", i);
    });
    return by;
  });
  const domEdges = createMemo(() => {
    if (level() === "rects") return [];
    const at = new Set<number>(edgesOf().get("") ?? []);
    for (const id of domIds()) for (const i of edgesOf().get(id) ?? []) at.add(i);
    const edges = edgeList();
    return [...at].sort((a, b) => a - b).map((i) => edges[i]);
  });

  let ro: ResizeObserver | undefined;
  let swallowClick = false;
  let head: HTMLElement | null = null;
  const measure = () => {
    const r = root.getBoundingClientRect();
    setSize({ width: r.width, height: r.height });
    if (!head) {
      for (let el = root.parentElement; el && !head; el = el.parentElement) head = el.querySelector<HTMLElement>(":scope > .canvas-head");
      // A wrap to two rows changes the head's size, not the surface's.
      if (head) ro?.observe(head);
    }
    const h = head?.getBoundingClientRect();
    setHeadRoom(h?.height ? Math.max(8, h.bottom - r.top + 8) : 8);
    if (!fitted && r.width && r.height) {
      fitted = true;
      const nodes = canvas().nodes;
      const kept = props.viewKey ? keptViews.get(props.viewKey) : undefined;
      setFittedView(kept ?? openingView([...nodes, ...imageBoxes()], nodes.filter((n) => n.type !== "group"), r.width, r.height, narrow(), 16, FIT_PAD));
    }
  };
  createEffect(() => {
    const v = view();
    if (fitted && props.viewKey) keptViews.set(props.viewKey, v);
  });
  onMount(() => {
    ro = new ResizeObserver(measure);
    measure();
    ro.observe(root);
    // Not passive, so the page itself never scrolls or zooms under the canvas.
    root.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("aquamarine-pinch", onPinch);
    // Capture, ahead of the control's own handler; a keyboard click (detail 0) still acts.
    const onClickCapture = (e: MouseEvent) => {
      if (!swallowClick || !e.detail || (e.target as Element).closest?.(CHROME)) return;
      swallowClick = false;
      e.preventDefault();
      e.stopPropagation();
    };
    root.addEventListener("click", onClickCapture, true);
    onCleanup(() => { ro?.disconnect(); root.removeEventListener("wheel", onWheel); root.removeEventListener("click", onClickCapture, true); window.removeEventListener("aquamarine-pinch", onPinch); });
    // A phone's keyboard opening over a card being written in: the browser
    // would scroll the page to the caret. Undo that and pan the card into the
    // part left above the keyboard instead. Not while a pen draws: the
    // stroke would move away from the pen.
    const vv = window.visualViewport;
    if (!vv) return;
    const keyboard = () => {
      const id = editing();
      if (!id || drawing) return;
      for (let el: HTMLElement | null = root.parentElement; el; el = el.parentElement) if (el.scrollTop) el.scrollTop = 0;
      const n = canvas().nodes.find((x) => x.id === id);
      if (n) reveal(n);
    };
    vv.addEventListener("resize", keyboard);
    onCleanup(() => vv.removeEventListener("resize", keyboard));
  });

  // The far zoom level: every card a rectangle in one 2D canvas.
  createEffect(() => {
    const rects = rectsEl();
    if (level() !== "rects" || !rects) return;
    const { width, height } = size();
    const dpr = window.devicePixelRatio || 1;
    rects.width = Math.round(width * dpr);
    rects.height = Math.round(height * dpr);
    const ctx = rects.getContext("2d");
    if (!ctx) return;
    const v = view();
    const styles = getComputedStyle(root);
    ctx.setTransform(dpr * v.zoom, 0, 0, dpr * v.zoom, dpr * v.x, dpr * v.y);
    ctx.clearRect(-v.x / v.zoom, -v.y / v.zoom, width / v.zoom, height / v.zoom);
    const css = (name: string) => styles.getPropertyValue(name).trim();
    const surface = css("--surface"), line = css("--line-strong"), accent = css("--accent");
    for (const n of drawn()) {
      // The same look as the cards up close: a card fill, a tint for a preset
      // colour (stronger on a sticky note), a 1 px border, the card's shape,
      // and only a dashed outline for a group. Corners stay square: below the
      // title zoom they would round by under 2 px.
      const preset = presetVar(n.color);
      const tint = preset ? css(preset) : n.color;
      const edge = preset ? css(`${preset}-line`) : n.color && customLine(n.color, css("--ink"), surface);
      const shape = shapeOf(n);
      const path = shape === "ellipse" || shape === "diamond";
      if (path) {
        ctx.beginPath();
        if (shape === "ellipse") ctx.ellipse(n.x + n.width / 2, n.y + n.height / 2, n.width / 2, n.height / 2, 0, 0, Math.PI * 2);
        else {
          ctx.moveTo(n.x + n.width / 2, n.y);
          ctx.lineTo(n.x + n.width, n.y + n.height / 2);
          ctx.lineTo(n.x + n.width / 2, n.y + n.height);
          ctx.lineTo(n.x, n.y + n.height / 2);
          ctx.closePath();
        }
      }
      const fill = () => (path ? ctx.fill() : ctx.fillRect(n.x, n.y, n.width, n.height));
      if (n.type !== "group") {
        ctx.fillStyle = surface;
        fill();
        if (tint) {
          ctx.globalAlpha = shape === "sticky" ? 0.35 : 0.14;
          ctx.fillStyle = tint;
          fill();
          ctx.globalAlpha = 1;
        }
      }
      ctx.setLineDash(n.type === "group" ? [6 / v.zoom, 4 / v.zoom] : []);
      ctx.strokeStyle = isSelected(n.id) ? accent : edge || line;
      ctx.lineWidth = (isSelected(n.id) ? 2 : 1) / v.zoom;
      if (path) ctx.stroke();
      else ctx.strokeRect(n.x, n.y, n.width, n.height);
    }
    ctx.setLineDash([]);
  });

  const local = (clientX: number, clientY: number): Point => {
    const r = root.getBoundingClientRect();
    return { x: clientX - r.left, y: clientY - r.top };
  };
  const at = (clientX: number, clientY: number): Point => {
    const p = local(clientX, clientY);
    return toCanvas(view(), p.x, p.y);
  };

  const zoomAround = (clientX: number, clientY: number, factor: number) => {
    const p = local(clientX, clientY);
    setView(zoomAt(view(), p.x, p.y, factor));
  };

  // Chromium and Firefox send a touchpad pinch as Ctrl+wheel.
  function onWheel(e: WheelEvent) {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) zoomAround(e.clientX, e.clientY, wheelFactor(e.deltaY, e.deltaMode));
    else {
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? size().height : 1;
      // Shift turns a mouse wheel sideways.
      const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
      const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
      setView(panBy(view(), -dx * unit, -dy * unit));
    }
  }

  // The desktop app on Linux passes on a touchpad pinch itself (src-tauri/src/pinch.rs).
  function onPinch(e: Event) {
    const { factor, x, y } = (e as CustomEvent<{ factor: number; x: number; y: number }>).detail;
    if (!(factor > 0) || !root.contains(document.elementFromPoint(x, y))) return;
    zoomAround(x, y, factor);
  }

  function select(id: string, add: boolean) {
    const next = new Set(add ? selected() : []);
    if (add && next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  }

  // A drag of the selection, snapping to the cards that stay put.
  function moveDrag(id: number, x: number, y: number, only: string | null = null): Drag {
    const ids = movable();
    const all = moving(canvas(), ids);
    const box = bounds(itemBoxes(canvas(), all));
    const near = box ? drawnRect(view(), size().width, size().height) : null;
    const others = near ? canvas().nodes.filter((n) => !all.has(n.id) && n.x < near.x + near.width && near.x < n.x + n.width && n.y < near.y + near.height && near.y < n.y + n.height) : [];
    return { kind: "move", id, x, y, before: canvas(), ids, moved: false, box, others, only };
  }

  const reachFor = (pointerType: string) => (document.documentElement.dataset.eink === "on" ? END_REACH.eink : pointerType === "mouse" ? END_REACH.mouse : END_REACH.touch);

  // Starts dragging `end` of `arrow`, a new one when `isNew`.
  function endDrag(e: PointerEvent, arrow: Arrow, end: ArrowEnd, isNew: boolean, to: Point) {
    setDrag({ kind: "edge", id: e.pointerId, arrow, isNew, end, origin: to, to, target: null, reach: reachFor(e.pointerType) });
  }

  // A pointer down on a selected arrow's end handle.
  function onArrowEnd(id: string, end: ArrowEnd, e: PointerEvent) {
    lastPointer = e.pointerType;
    const arrow = edgeById().get(id);
    const p = arrow && arrowPoints(arrow, node);
    if (props.readOnly || drawing || (e.pointerType === "touch" && isPalm(e)) || !arrow || !p || (e.pointerType === "mouse" && e.button !== 0)) return;
    if (e.pointerType === "touch") touches.add(e.pointerId);
    pointer = pressAt = { x: e.clientX, y: e.clientY };
    dragged = false;
    e.preventDefault();
    root.setPointerCapture?.(e.pointerId);
    endDrag(e, arrow, end, false, end === "from" ? p[0] : p[p.length - 1]);
  }

  const panPress = (e: PointerEvent) => e.button === 1 || space() || pressTool((root.dataset.inkTool ?? "select") as Tool, e) === "hand";

  function onPointerDown(e: PointerEvent) {
    lastPointer = e.pointerType;
    pointer = pressAt = { x: e.clientX, y: e.clientY };
    lastMove = null;
    if ((e.target as Element).closest(CHROME)) return;
    // A press in connect mode connects, so a link or button it lands on must not act too.
    // Nor may a press with Space held, which pans.
    swallowClick = !!linking() || space();
    if (e.pointerType === "pen") {
      pens.add(e.pointerId);
      gesture(fingers.penDown());
      dropPalms();
    }
    if (e.pointerType === "touch") {
      if (isPalm(e)) return;
      touches.add(e.pointerId);
    }
    dragged = false;
    if (linking()) {
      // A finger's tap connects (gesture), so it can still pan and pinch.
      if (e.pointerType === "touch") {
        root.setPointerCapture?.(e.pointerId);
        gesture(fingers.down(e, performance.now()));
        return;
      }
      if (e.button === 0 && !panPress(e)) {
        e.preventDefault();
        connectAt(e.clientX, e.clientY);
        return;
      }
      if (!panPress(e)) setLinking(null);
    }
    if (labelling()) return;
    const target = e.target as Element;
    const editingId = editing();
    if (editingId) {
      if (target.closest("[data-node]")?.getAttribute("data-node") === editingId) return;
      setEditing(null);
    }
    const live = target.closest(LIVE)?.closest<HTMLElement>("[data-node]");
    if (e.pointerType === "touch") liveTouch = !!live;
    const panning = panPress(e);
    if (live && (!panning || e.pointerType === "touch" || target.closest(TYPING))) {
      if (!isSelected(live.dataset.node!)) setSelected(new Set([live.dataset.node!]));
      if (props.readOnly || target.closest(TYPING)) return;
      // No pointer capture yet: a press that does not move is a click on
      // the control, which capture would send to the surface instead.
      if (e.pointerType === "touch") gesture(fingers.down(e, performance.now()));
      else if (e.pointerType !== "mouse" || e.button === 0) setDrag(moveDrag(e.pointerId, e.clientX, e.clientY));
      return;
    }
    // A finger on a selected card's handle resizes or connects like a mouse;
    // every other finger goes to the gesture model.
    if (e.pointerType === "touch" && !onSelectedHandle(target)) {
      root.setPointerCapture?.(e.pointerId);
      gesture(fingers.down(e, performance.now()));
      return;
    }
    if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 1) return;
    // A pan from a control is captured once it moves, so a middle click still
    // reaches the link.
    if (!live) root.setPointerCapture?.(e.pointerId);
    const handle = target.closest<HTMLElement>("[data-handle]");
    const card = target.closest<HTMLElement>("[data-node]");
    if (!panning && handle && card && !props.readOnly) {
      e.preventDefault();
      const id = card.dataset.node!;
      const n = node(id);
      if (!n) return;
      const which = nearestHandle(n, handle.dataset.handle!, e);
      if (which === "resize") setDrag({ kind: "resize", id: e.pointerId, x: e.clientX, y: e.clientY, before: canvas(), node: n });
      else endDrag(e, { id: "", fromNode: id, fromSide: which as Side }, "to", true, anchor(n, which as Side));
      return;
    }
    const hit = panning ? null : strokeHit(e.clientX, e.clientY) ?? card?.dataset.node;
    if (hit) {
      const id = hit;
      // A click that does not move on an item of a larger selection selects
      // only that item when it lifts; a drag moves the whole selection.
      const only = !e.shiftKey && isSelected(id) && selected().size > 1 ? id : null;
      if (e.shiftKey) select(id, true);
      else if (!isSelected(id)) setSelected(new Set([id]));
      if (isSelected(id)) setDrag(moveDrag(e.pointerId, e.clientX, e.clientY, only));
      return;
    }
    // A drag on empty space selects with a box, Shift adding to the
    // selection; a click there clears it.
    if (!panning) {
      const p = at(e.clientX, e.clientY);
      setDrag({ kind: "marquee", id: e.pointerId, from: p, to: p, add: new Set(e.shiftKey ? selected() : []) });
      return;
    }
    setDrag({ kind: "pan", id: e.pointerId, x: e.clientX, y: e.clientY, start: view(), moved: false });
  }

  // At a far zoom a card's handles overlap on screen, and the resize
  // corner's touch area covers the side handles' ends. A finger takes the
  // handle whose middle is nearest it.
  function nearestHandle(n: CanvasNode, hit: string, e: PointerEvent): string {
    if (e.pointerType === "mouse") return hit;
    const p = local(e.clientX, e.clientY);
    const spots: [string, Point][] = [["resize", { x: n.x + n.width, y: n.y + n.height }], ...(n.type === "group" ? [] : SIDES.map((s): [string, Point] => [s, anchor(n, s)]))];
    let best = hit, gap = Infinity;
    for (const [name, c] of spots) {
      const s = toScreen(view(), c.x, c.y);
      const d = Math.hypot(s.x - p.x, s.y - p.y);
      if (d < gap || (d === gap && name === hit)) { best = name; gap = d; }
    }
    return best;
  }

  function onPointerMove(e: PointerEvent) {
    if (e.pointerType === "touch") gesture(fingers.move(e, performance.now()));
    const d = drag();
    if (!d || e.pointerId !== d.id) return;
    lastMove = e;
    dragged ||= Math.hypot(e.clientX - pressAt.x, e.clientY - pressAt.y) >= CLICK_SLOP;
    if (dragged && d.kind !== "pan") autoPan();
    dragTo(e);
  }

  // A pointer drag at `e`.
  function dragTo(e: PointerEvent) {
    const d = drag();
    if (!d || e.pointerId !== d.id) return;
    const far = "x" in d && Math.hypot(e.clientX - d.x, e.clientY - d.y) >= CLICK_SLOP;
    switch (d.kind) {
      case "pan":
        if (far || d.moved) {
          setView(panBy(d.start, e.clientX - d.x, e.clientY - d.y));
          if (!d.moved) {
            root.setPointerCapture?.(e.pointerId);
            setDrag({ ...d, moved: true });
          }
        }
        break;
      case "move":
        if (!props.readOnly && (far || d.moved)) {
          const z = view().zoom;
          let dx = (e.clientX - d.x) / z, dy = (e.clientY - d.y) / z;
          // Alt moves freely.
          if (d.box && !e.altKey) ({ dx, dy } = snap(d.box, d.others, dx, dy, SNAP / z));
          setCanvas(moveNodes(d.before, d.ids, dx, dy));
          if (!d.moved) {
            // A press that started on a link or a button is captured only now.
            root.setPointerCapture?.(e.pointerId);
            setDrag({ ...d, moved: true });
          }
        }
        break;
      case "resize": {
        const z = view().zoom;
        setCanvas(resizeNode(d.before, d.node.id, d.node.width + (e.clientX - d.x) / z, d.node.height + (e.clientY - d.y) / z));
        break;
      }
      case "marquee":
        setDrag({ ...d, to: at(e.clientX, e.clientY) });
        break;
      case "edge": {
        const to = at(e.clientX, e.clientY);
        // Alt leaves the end free.
        const other = d.arrow[nodeField(d.end === "from" ? "to" : "from")] as string | undefined;
        const target = e.altKey ? null : snapEnd(canvas().nodes, to, d.reach / view().zoom, other);
        setDrag({ ...d, to, target });
        break;
      }
    }
  }

  // The arrow a drag of one of its ends would leave, or null when the end
  // is back on the card at the other end, which cancels the drag.
  const draggedArrow = (d: Extract<Drag, { kind: "edge" }>) =>
    moveEnd(d.arrow, d.end, d.target ?? { point: [d.to.x, d.to.y] });

  function onPointerUp(e: PointerEvent) {
    pens.delete(e.pointerId);
    touches.delete(e.pointerId);
    if (e.pointerType === "touch") gesture(fingers.up(e, performance.now()));
    const d = drag();
    if (!d || e.pointerId !== d.id) return;
    setDrag(null);
    switch (d.kind) {
      case "pan":
        if (!d.moved && !e.shiftKey) setSelected(new Set<string>());
        break;
      case "move":
        if (d.moved) commit(canvas(), d.before);
        else if (d.only) setSelected(new Set([d.only]));
        break;
      case "resize":
        commit(canvas(), d.before);
        break;
      case "marquee":
        boxSelect(d);
        break;
      case "edge": {
        // A side handle tapped or clicked without moving starts connect
        // mode from that side; an arrow's end handle changes nothing.
        if (Math.hypot(d.to.x - d.origin.x, d.to.y - d.origin.y) * view().zoom < CLICK_SLOP) {
          const from = d.isNew ? node(d.arrow.fromNode as string) : undefined;
          if (from) startLinking(from, false, d.arrow.fromSide);
          break;
        }
        const next = draggedArrow(d);
        if (!next) break;
        const arrow = d.isNew ? { ...next, id: nodeId() } : next;
        commit(putArrow(canvas(), arrow));
        setSelected(new Set([arrow.id]));
        break;
      }
    }
  }

  function onPointerCancel(e: PointerEvent) {
    pens.delete(e.pointerId);
    touches.delete(e.pointerId);
    if (e.pointerType === "touch") gesture(fingers.cancel(e));
    const d = drag();
    if (!d || d.id !== e.pointerId) return;
    if (d.kind === "move" || d.kind === "resize") setCanvas(d.before);
    setDrag(null);
  }

  // Touch: ./touch.ts decides the gesture, this applies it. A press adds the
  // card under the finger to the selection, and the drag after it moves the
  // selection as one undo step.
  const fingers = new TouchGestures();
  let drawing = false;
  let lastPointer = "mouse";
  let pressTimer: ReturnType<typeof setTimeout> | undefined;
  let held: { before: Canvas; ids: string[]; dx: number; dy: number } | null = null;
  const [touchMoving, setTouchMoving] = createSignal(false);
  let pressedAt: Point | null = null;
  let lastTap: { x: number; y: number; at: number } | null = null;
  // The last finger came down on a link or a button, whose own click
  // answers a tap.
  let liveTouch = false;
  onCleanup(() => clearTimeout(pressTimer));
  // Pens and fingers down on the surface, by pointer id. A pen on the
  // Select tool reaches the surface; one that draws sets `drawing` instead.
  const pens = new Set<number>();
  const touches = new Set<number>();
  const penDown = () => drawing || pens.size > 0;
  // The time of the pen's last event over the surface, hover included.
  let penAt = -Infinity;
  const isPalm = (e: PointerEvent) => palm(e, performance.now(), penAt, penDown());
  // Every pen event, a drawing pen's too, which the ink layer keeps from
  // the surface's own handlers. A pen coming near ends what the fingers
  // were doing, as a pen coming down does.
  function penSeen(e: PointerEvent) {
    if (e.pointerType !== "pen") return;
    const now = performance.now();
    if (now - penAt >= PEN_NEAR_MS && !penDown()) {
      gesture(fingers.penDown());
      dropPalms();
    }
    penAt = now;
  }
  const PEN_EVENTS = ["pointerover", "pointermove", "pointerdown", "pointerup", "pointerout", "pointerleave", "pointercancel"] as const;
  onMount(() => {
    for (const t of PEN_EVENTS) root.addEventListener(t, penSeen, true);
    onCleanup(() => { for (const t of PEN_EVENTS) root.removeEventListener(t, penSeen, true); });
  });
  // A pen came down: a finger's resize or arrow drag was a palm, and is
  // put back. The gesture model drops the fingers it follows itself.
  function dropPalms() {
    const d = drag();
    if (!d || !touches.has(d.id)) return;
    if (d.kind === "move" || d.kind === "resize") setCanvas(d.before);
    setDrag(null);
  }

  // Auto-pan: while a card, a box, a handle or an arrow end is dragged
  // within EDGE_PAN of the surface's edge, the view pans towards it each
  // frame, faster nearer the edge (on e-ink a screen at a time, with a
  // wait between), and the dragged thing stays under the pointer.
  let pressAt: Point = { x: 0, y: 0 };
  // The pointer has moved past CLICK_SLOP since it came down.
  let dragged = false;
  let lastMove: PointerEvent | null = null;
  let panFrame: (() => void) | undefined;
  onCleanup(() => panFrame?.());
  const edgeDrag = () => {
    const d = drag();
    if (held) return touchMoving();
    if (!d || d.kind === "pan") return false;
    return d.id === TOUCH_BOX ? !pressedAt : dragged;
  };
  function autoPan() {
    if (panFrame || !edgeDrag()) return;
    panFrame = edgeStep(document, () => {
      panFrame = undefined;
      if (!pointer || !edgeDrag()) return;
      const p = local(pointer.x, pointer.y);
      const { width, height } = size();
      const pages = paging(document);
      const speed = (gap: number, length: number) => (gap >= EDGE_PAN ? 0 : pages ? Math.max(PAN_STEP, length - EDGE_PAN) : Math.ceil(PAN_STEP * Math.min(1, (EDGE_PAN - gap) / EDGE_PAN)));
      const px = -(speed(width - p.x, width) || -speed(p.x, width));
      const py = -(speed(height - p.y, height) || -speed(p.y, height));
      if (!px && !py) return;
      if (pages) pageTurned();
      setView(panBy(view(), px, py));
      const z = view().zoom;
      const d = drag();
      if (d?.kind === "move" || d?.kind === "resize") setDrag({ ...d, x: d.x + px, y: d.y + py });
      else if (d?.kind === "marquee" && d.id === TOUCH_BOX) setDrag({ ...d, to: { x: d.to.x - px / z, y: d.to.y - py / z } });
      if (held) {
        held.dx -= px / z;
        held.dy -= py / z;
        setCanvas(moveNodes(held.before, held.ids, held.dx, held.dy));
      }
      if (lastMove) dragTo(lastMove);
      autoPan();
    });
  }

  function onSelectedHandle(target: Element) {
    const id = target.closest("[data-handle]") && target.closest<HTMLElement>("[data-node]")?.dataset.node;
    return !!id && isSelected(id);
  }

  // The stroke or card under a client point, the stroke first, as it is drawn over the cards.
  function itemAt(clientX: number, clientY: number) {
    const el = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>("[data-node]");
    return strokeHit(clientX, clientY) ?? (el && root.contains(el) ? el.dataset.node! : null);
  }

  function gesture(out: Gesture[]) {
    for (const g of out) {
      switch (g.type) {
        case "tap": {
          if (linking()) { connectAt(g.x, g.y); break; }
          if (liveTouch) break;
          const id = itemAt(g.x, g.y);
          if (id && strokeById().has(id)) { setSelected(new Set([id])); break; }
          const n = id ? node(id) : undefined;
          const now = performance.now();
          if (!n) {
            setSelected(new Set<string>());
            // A double tap on empty space zooms in on it, or fits once close.
            if (lastTap && now - lastTap.at < DOUBLE_TAP_MS && Math.hypot(g.x - lastTap.x, g.y - lastTap.y) < 24) {
              const c = local(g.x, g.y);
              setView(view().zoom >= 2 ? fitView() : zoomAt(view(), c.x, c.y, 2));
              lastTap = null;
            } else lastTap = { x: g.x, y: g.y, at: now };
          } else if (isSelected(n.id) && selected().size === 1) open(n);
          else setSelected(new Set([n.id]));
          break;
        }
        case "pan":
          setView(panBy(view(), g.dx, g.dy));
          break;
        case "pinch": {
          const c = local(g.cx, g.cy);
          setView(panBy(zoomAt(view(), c.x, c.y, g.scale), g.dx, g.dy));
          break;
        }
        case "press": {
          setLinking(null);
          pressedAt = { x: g.x, y: g.y };
          const id = itemAt(g.x, g.y);
          // On empty space the drag after a long press selects with a box.
          if (!id) {
            const p = at(g.x, g.y);
            setDrag({ kind: "marquee", id: TOUCH_BOX, from: p, to: p, add: new Set<string>() });
            break;
          }
          if (!byId().has(id) && !strokeById().has(id)) break;
          if (!isSelected(id)) setSelected(new Set([...selected(), id]));
          tick();
          if (!props.readOnly) held = { before: canvas(), ids: movable(), dx: 0, dy: 0 };
          break;
        }
        case "drag": {
          pressedAt = null;
          const box = drag();
          if (box?.kind === "marquee" && box.id === TOUCH_BOX) {
            const z = view().zoom;
            setDrag({ ...box, to: { x: box.to.x + g.dx / z, y: box.to.y + g.dy / z } });
          }
          if (held) {
            const z = view().zoom;
            held.dx += g.dx / z;
            held.dy += g.dy / z;
            setTouchMoving(true);
            setCanvas(moveNodes(held.before, held.ids, held.dx, held.dy));
          }
          autoPan();
          break;
        }
        case "release": {
          if (held && (held.dx || held.dy)) commit(canvas(), held.before);
          held = null;
          setTouchMoving(false);
          const box = drag();
          if (box?.kind === "marquee" && box.id === TOUCH_BOX) {
            setDrag(null);
            if (!pressedAt) boxSelect(box);
          }
          // A long press that lifts without moving opens the menu there.
          if (pressedAt) openMenu(pressedAt.x, pressedAt.y);
          pressedAt = null;
          break;
        }
        case "cancel":
          if (held) setCanvas(held.before);
          held = null;
          setTouchMoving(false);
          if (drag()?.id === TOUCH_BOX) setDrag(null);
          pressedAt = null;
          break;
      }
    }
    clearTimeout(pressTimer);
    const deadline = fingers.deadline();
    if (deadline !== null) pressTimer = setTimeout(() => gesture(fingers.tick(performance.now())), Math.max(0, deadline - performance.now()));
  }

  const marqueeBox = (d: { from: Point; to: Point }): Box => ({
    x: Math.min(d.from.x, d.to.x), y: Math.min(d.from.y, d.to.y),
    width: Math.abs(d.to.x - d.from.x), height: Math.abs(d.to.y - d.from.y)
  });
  // Selects the cards and strokes wholly inside the box, and the free arrows
  // whose point ends all are, besides those in `add`.
  function boxSelect(d: { from: Point; to: Point; add: Set<string> }) {
    const box = marqueeBox(d);
    const next = new Set(d.add);
    const inside = (n: Box) => n.x >= box.x && n.y >= box.y && n.x + n.width <= box.x + box.width && n.y + n.height <= box.y + box.height;
    for (const n of canvas().nodes) if (inside(n)) next.add(n.id);
    for (const s of strokes()) if (inside(strokeBox(s))) next.add(s.id);
    for (const a of freeArrows(canvas())) {
      const points = [a.from, a.to].filter((p) => p !== undefined);
      if (points.every(([x, y]) => inside({ x, y, width: 0, height: 0 }))) next.add(a.id);
    }
    setSelected(next);
  }

  function removeSelected() {
    const ids = [...selected()];
    if (!ids.length || props.readOnly) return;
    const before = canvas();
    const next = deleteEdges(deleteNodes(before, selectedItems()), ids);
    const kept = new Set<unknown>([...next.nodes, ...allArrows(next)]);
    const removedNodes = before.nodes.filter((n) => !kept.has(n));
    const removedEdges = allArrows(before).filter((e) => !kept.has(e));
    const removedStrokes = strokes().filter((s) => selected().has(s.id));
    commit(next, before);
    setSelected(new Set<string>());
    const count = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);
    const text = `Deleted ${removedNodes.length ? count(removedNodes.length, "a card", "cards") : removedStrokes.length ? count(removedStrokes.length, "a pen stroke", "pen strokes") : count(removedEdges.length, "an arrow", "arrows")}`;
    // Undo puts back what was deleted, leaving later changes as they are.
    deleteNote(text, { undo: () => commit(putBack(canvas(), before, removedNodes, removedEdges, removedStrokes)), settled: gone });
  }

  function onKeyDown(e: KeyboardEvent) {
    const target = e.target as HTMLElement;
    if (target.closest(CHROME)) return;
    const editingId = editing();
    if (editingId && target.closest("[data-node]")?.getAttribute("data-node") === editingId) {
      if (e.key === "Escape") { e.preventDefault(); stopEditing(); }
      return;
    }
    if (labelling() || target.closest("input, textarea, [contenteditable=true]")) return;
    const mod = e.ctrlKey || e.metaKey;
    const done = () => { e.preventDefault(); e.stopPropagation(); };
    const link = linking();
    if (link) {
      done();
      if (e.key === "Escape") { cancelLinking(); return; }
      if (e.key === "Enter") { if (link.to !== link.from) connect(link.from, link.to); return; }
      const step = e.key === "Tab" ? (e.shiftKey ? -1 : 1) : e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
      if (step) pickTarget(step);
      return;
    }
    if (!mod && !e.altKey && e.key.toLowerCase() === "c" && !props.readOnly) {
      const only = selectedNodes();
      if (only.length === 1 && only[0].type !== "group" && targets(only[0].id).length) {
        done();
        startLinking(only[0]);
        return;
      }
    }
    const center = () => ({ x: size().width / 2, y: size().height / 2 });
    if (e.key === " " && !e.repeat) { setSpace(true); done(); return; }
    if (mod && e.key.toLowerCase() === "z") {
      done();
      if (e.shiftKey) step(redos, undos); else step(undos, redos);
      return;
    }
    if (mod && e.key.toLowerCase() === "y") { done(); step(redos, undos); return; }
    if (mod && e.key.toLowerCase() === "a") {
      done();
      selectAll();
      const cards = canvas().nodes.length, pen = strokes().length;
      say(`${cards} ${cards === 1 ? "card" : "cards"}${pen ? ` and ${pen} ${pen === 1 ? "pen stroke" : "pen strokes"}` : ""} selected`);
      return;
    }
    if (mod && e.key.toLowerCase() === "d") { done(); duplicate(); return; }
    if (mod && e.key.toLowerCase() === "g") { done(); group(); return; }
    if (mod && (e.key === "]" || e.key === "[")) {
      done();
      const ids = selectedNodes().map((n) => n.id);
      if (ids.length) commit(restack(canvas(), ids, e.key === "]" ? "front" : "back"));
      return;
    }
    if (mod) return;
    // Shift+1, Shift+2 and Shift+0 by the key itself, whatever the layout types.
    if (e.shiftKey && e.code === "Digit1") { done(); setView(fitView()); return; }
    if (e.shiftKey && e.code === "Digit2") { done(); zoomToSelection(); return; }
    if (e.shiftKey && e.code === "Digit0") { done(); zoomActual(); return; }
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      done();
      const sel = bounds(itemBoxes(canvas(), selectedItems()));
      const r = root.getBoundingClientRect();
      if (!sel && !props.readOnly) { openKinds(middleSpot(), true); return; }
      const p = sel ? toScreen(view(), sel.x + sel.width, sel.y) : { x: size().width / 2, y: size().height / 2 };
      openMenu(r.left + p.x, r.top + p.y, true);
      return;
    }
    if (e.key === "[" && !props.readOnly && props.onAdd) {
      // [[ opens the search of every kind, as in a note.
      if (bracketAt && performance.now() - bracketAt < 1000) { done(); bracketAt = 0; props.onAdd("all", pointer ? spotAt(pointer.x, pointer.y) : middleSpot()); return; }
      bracketAt = performance.now();
    }
    switch (e.key) {
      case "+": case "=": done(); setView(zoomAt(view(), center().x, center().y, KEY_ZOOM)); return;
      case "-": case "_": done(); setView(zoomAt(view(), center().x, center().y, 1 / KEY_ZOOM)); return;
      case "0": done(); setView(fitView()); return;
      case "Escape":
        if (editing()) { done(); stopEditing(); return; }
        if (selected().size) { done(); setSelected(new Set<string>()); root.focus(); }
        return;
      case "Delete": case "Backspace": done(); removeSelected(); return;
      case "Enter": {
        const only = selectedNodes();
        if (only.length === 1) { done(); open(only[0]); return; }
        const edge = selected().size === 1 && !props.readOnly ? edgeList().find((x) => selected().has(x.id)) : undefined;
        if (edge) { done(); setLabelling(edge.id); }
        return;
      }
      case "Tab":
        // From the empty canvas's Add text card, Tab moves on as usual:
        // leave() would find that button again and keep the focus there.
        if (target.closest(".canvas-empty")) return;
        if (tabTo(e.shiftKey ? -1 : 1) || leave(!e.shiftKey)) done(); else root.focus({ preventScroll: true });
        return;
    }
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const arrow = arrows[e.key];
    if (arrow) {
      done();
      const ids = movable();
      const by = e.shiftKey ? ARROW_STEP_BIG : ARROW_STEP;
      if (ids.length && !props.readOnly) commit(moveNodes(canvas(), ids, arrow[0] * by, arrow[1] * by));
      else setView(panBy(view(), -arrow[0] * by * 4, -arrow[1] * by * 4));
    }
  }

  function onKeyUp(e: KeyboardEvent) {
    if (e.key === " ") setSpace(false);
  }

  // Moves focus to the next control outside the cards (the pen tools, then
  // the page), so leaving the canvas skips the links and buttons inside cards.
  function leave(forward: boolean) {
    const world = root.querySelector(".canvas-world");
    const side = forward ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING;
    const all = [...document.querySelectorAll<HTMLElement>(FOCUSABLE)]
      .filter((el) => el !== root && !el.contains(root) && !world?.contains(el) && root.compareDocumentPosition(el) & side);
    for (const el of forward ? all : all.reverse()) {
      el.focus();
      if (document.activeElement === el) return true;
    }
    return false;
  }

  // Tab and Shift+Tab go through the cards in reading order, then the pen
  // strokes in reading order, bringing each into view and selecting it.
  // Strokes come last so handwriting does not put many stops between cards.
  // False past the last item or before the first, so Tab can leave the canvas.
  function tabTo(dir: 1 | -1) {
    const cards = canvas().nodes;
    const pen = strokes().map((s) => ({ ...strokeBox(s), id: s.id }));
    const order = [...readingOrder(cards).map((i) => cards[i]), ...readingOrder(pen).map((i) => pen[i])];
    const now = order.findIndex((n) => isSelected(n.id));
    const next = order[now < 0 ? (dir > 0 ? 0 : order.length - 1) : now + dir];
    if (!next) return false;
    setSelected(new Set([next.id]));
    reveal(next);
    const id = CSS.escape(next.id);
    queueMicrotask(() => root.querySelector<HTMLElement>(`[data-node="${id}"], [data-stroke="${id}"]`)?.focus({ preventScroll: true }));
    return true;
  }

  // The arrows are drawn in an SVG that screen readers skip, so each card
  // names its own: "Selected. Arrow to B: label. Arrow from C."
  // Card titles by id. A move keeps each card's text, so the last pass's
  // titles are found by text and the map stays equal: a drag rebuilds no
  // arrow names.
  let textTitles = new Map<string, string>();
  const titles = createMemo(() => {
    const out = new Map<string, string>();
    const seen = new Map<string, string>();
    for (const n of canvas().nodes) {
      if (n.type !== "text") { out.set(n.id, cardTitle(n)); continue; }
      const key = `${shapeOf(n) ?? ""}\n${n.text}`;
      const title = seen.get(key) ?? textTitles.get(key) ?? cardTitle(n);
      seen.set(key, title);
      out.set(n.id, title);
    }
    textTitles = seen;
    return out;
  }, new Map<string, string>(), { equals: (a, b) => a.size === b.size && [...a].every(([id, t]) => b.get(id) === t) });
  const arrows = createMemo(() => {
    const by = new Map<string, string[]>();
    const add = (id: string, s: string) => { const l = by.get(id); if (l) l.push(s); else by.set(id, [s]); };
    const title = titles();
    // An end with no card reads as "a point".
    for (const e of edgeList()) {
      const from = e.fromNode as string | undefined, to = e.toNode as string | undefined;
      const a = from === undefined ? "a point" : title.get(from), b = to === undefined ? "a point" : title.get(to);
      if (a === undefined || b === undefined) continue;
      const label = e.label ? `: ${e.label}` : "";
      if (from !== undefined) add(from, `Arrow to ${b}${label}.`);
      if (to !== undefined) add(to, `Arrow from ${a}${label}.`);
    }
    return by;
  });
  const described = (n: CanvasNode) => [isSelected(n.id) ? "Selected." : "", ...(arrows().get(n.id) ?? [])].filter(Boolean).join(" ");

  // Cards an arrow from `from` may go to, in reading order starting after
  // it. Groups are left out, as the connect handles are.
  function targets(from: string) {
    const cards = canvas().nodes;
    const order = readingOrder(cards).map((i) => cards[i]);
    const at = order.findIndex((n) => n.id === from);
    return [...order.slice(at + 1), ...order.slice(0, at)].filter((n) => n.type !== "group");
  }

  function pickTarget(dir: 1 | -1) {
    const link = linking();
    if (!link) return;
    const list = targets(link.from);
    if (!list.length) return;
    const now = list.findIndex((n) => n.id === link.to);
    const next = list[(now + dir + list.length) % list.length];
    setLinking({ ...link, to: next.id });
    reveal(next);
    say(cardTitle(next));
  }

  function connect(from: string, to: string) {
    setLinking(null);
    const made = addEdge(canvas(), from, to);
    const a = node(from), b = node(to);
    if (!made || !a || !b) return;
    commit(made.canvas);
    setSelected(new Set([made.id]));
    root.focus({ preventScroll: true });
    say(`Arrow from ${cardTitle(a)} to ${cardTitle(b)}. Enter adds a label, Delete removes it.`);
  }

  // The part of the surface above a phone's keyboard and the editor's
  // toolbar docked over it.
  function shownHeight() {
    const vv = window.visualViewport;
    const { height } = size();
    const bar = document.querySelector(".format-menu.docked")?.getBoundingClientRect().top ?? Infinity;
    const bottom = Math.min(vv ? vv.offsetTop + vv.height : Infinity, bar);
    if (bottom === Infinity) return height;
    return Math.max(80, Math.min(height, bottom - root.getBoundingClientRect().top));
  }

  // Pans so the card is in view, zooming to where cards are drawn in full
  // when the view is further out.
  function reveal(n: Box) {
    const { width } = size();
    const height = shownHeight();
    if (!width || !height) return;
    let v = view();
    if (v.zoom < 0.5) v = zoomAt(v, width / 2, height / 2, 0.5 / v.zoom);
    const a = { x: n.x * v.zoom + v.x, y: n.y * v.zoom + v.y };
    const b = { x: a.x + n.width * v.zoom, y: a.y + n.height * v.zoom };
    const pad = 24;
    const dx = a.x < pad ? pad - a.x : b.x > width - pad ? Math.max(width - pad - b.x, pad - a.x) : 0;
    const dy = a.y < pad ? pad - a.y : b.y > height - pad ? Math.max(height - pad - b.y, pad - a.y) : 0;
    setView(panBy(v, dx, dy));
  }

  function open(n: CanvasNode) {
    if (editable(n) && !props.readOnly) setEditing(n.id);
    else props.onOpen?.(n);
  }

  function stopEditing() {
    const id = editing();
    setEditing(null);
    if (id) root.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  }

  function add(nodes: CanvasNode[]) {
    if (!nodes.length || props.readOnly) return;
    commit({ ...canvas(), nodes: [...canvas().nodes, ...nodes] });
    setSelected(new Set(nodes.map((n) => n.id)));
  }

  const fitView = (boxes: readonly Box[] = [...canvas().nodes, ...imageBoxes()]) => fit(boxes, size().width, size().height, FIT_PAD);
  function zoomToSelection() {
    const sel = itemBoxes(canvas(), selectedItems());
    if (sel.length) setView(fitView(sel));
  }
  const selectAll = () => setSelected(new Set([...canvas().nodes.map((n) => n.id), ...strokes().map((s) => s.id)]));
  const zoomActual = () => setView(zoomAt(view(), size().width / 2, size().height / 2, 1 / view().zoom));
  // The middle of the view, in canvas units.
  const middle = () => toCanvas(view(), size().width / 2, size().height / 2);
  let bracketAt = 0;
  const spotAt = (x: number, y: number): AddSpot => ({ at: at(x, y), client: { x, y } });
  const middleSpot = () => {
    const r = root.getBoundingClientRect();
    return spotAt(r.left + r.width / 2, r.top + r.height / 2);
  };

  // A new card of `kind` at `at` (canvas units), stepped past any card
  // already there; text and shapes start being edited.
  function addNew(kind: NewKind, at = middle(), step = true) {
    if (props.readOnly) return;
    const made = newNode(kind, at);
    // From a toolbar or menu, the card goes to the nearest free spot, so a
    // run of new stickies lays out instead of piling up. A frame goes where
    // asked, as it is meant to go round cards.
    if (step && kind !== "frame") Object.assign(made, freeSpot(made, canvas().nodes));
    add([made]);
    reveal(made);
    // Before editing starts, so a card editor that takes focus keeps it; the
    // empty-state button that called this is about to unmount with focus.
    root.focus({ preventScroll: true });
    setEditing(made.id);
  }

  // Copy and paste go through the system clipboard as JSON Canvas text, so
  // cards move between canvases, tabs and Obsidian alike.
  async function copySelection(cut = false) {
    const ids = selectedItems();
    if (!ids.length) return false;
    const text = serializeCanvas(extract(canvas(), ids));
    clipboard = text;
    await navigator.clipboard?.writeText(text).catch(() => {});
    if (cut) removeSelected();
    return true;
  }
  let clipboard = "";
  // Text from the clipboard: a canvas piece, a web address, or plain text.
  function pasteText(text: string, at = middle()) {
    if (props.readOnly || !text.trim()) return;
    const piece = text.trim().startsWith("{") ? parseCanvas(text.trim()) : null;
    if (piece && (piece.nodes.length || readInk(piece).length)) {
      const made = insert(canvas(), piece, at);
      commit(made.canvas);
      setSelected(new Set(made.ids));
      return;
    }
    const url = /^https?:\/\/\S+$/i.test(text.trim()) ? addressIn(text) : null;
    if (url && props.onLink) { props.onLink(url, at); return; }
    const box = { id: nodeId(), x: Math.round(at.x - 120), y: Math.round(at.y - 60), width: 240, height: url ? 60 : 120 };
    add([url ? { ...box, type: "link", url } : { ...box, type: "text", text }]);
  }
  async function pasteFromMenu(at: Point) {
    const text = await navigator.clipboard?.readText().catch(() => clipboard) ?? clipboard;
    pasteText(text || clipboard, at);
  }
  function onPaste(e: ClipboardEvent) {
    if ((e.target as Element).closest("input, textarea, [contenteditable=true]") || editing()) return;
    const files = [...(e.clipboardData?.files ?? [])];
    const spot = pointer ? at(pointer.x, pointer.y) : middle();
    if (files.length && props.onFiles && !props.readOnly) { e.preventDefault(); props.onFiles(files, spot); return; }
    const text = e.clipboardData?.getData("text/plain") ?? "";
    if (text) { e.preventDefault(); pasteText(text, spot); }
  }
  function onCopy(e: ClipboardEvent) {
    const ids = selectedItems();
    if ((e.target as Element).closest("input, textarea, [contenteditable=true]") || editing() || !ids.length) return;
    e.preventDefault();
    const text = serializeCanvas(extract(canvas(), ids));
    clipboard = text;
    e.clipboardData?.setData("text/plain", text);
    if (e.type === "cut") removeSelected();
  }
  // The pointer over the surface, in client pixels, for where a paste goes.
  let pointer: Point | null = null;

  const setColour = (ids: string[], value: string) => commit(recolour(canvas(), ids, value === "none" ? undefined : value));
  const colourOf = (ids: string[]) => {
    const items = [...canvas().nodes, ...edgeList()].filter((x) => ids.includes(x.id));
    const first = items[0]?.color ?? "none";
    return items.every((x) => (x.color ?? "none") === first) ? first : "";
  };
  const colourEntry = (ids: string[]): MenuEntry => ({ label: "Colour", value: colourOf(ids), options: COLOURS, choose: (v) => setColour(ids, v) });

  // The menu for what is at a client point: the card or arrow under it, the
  // selection when the point is on it, or the empty surface.
  const [menu, setMenu] = createSignal<{ at: Point; label: string; entries: MenuEntry[]; spot?: AddSpot } | null>(null);
  // The kinds of card to add at `spot`, with the canvas's own menu under them
  // when `full`.
  function openKinds(spot: AddSpot, full = false) {
    if (props.readOnly) return;
    setSelected(new Set<string>());
    // Once the closing menu has handed the focus back, which would close the search.
    const search = (kind: AddKind) => () => nextTask(() => props.onAdd!(kind, spot));
    setMenu({
      at: spot.client, label: "Add a card", spot,
      entries: [
        { label: "Text", icon: Type, run: () => addNew("text", spot.at, !!spot.above) },
        ...(props.onAdd ? [
          ...ADD_KINDS.filter(([kind]) => kind !== "person" || props.hasPeople?.()).map(([kind, label, icon]) => ({ label, icon, run: search(kind) })),
          { label: "Search every kind", icon: Search, run: search("all"), keys: "[[" }
        ] : []),
        ...(full ? canvasEntries(spot.at) : [])
      ]
    });
  }
  // The empty surface's own menu, for a card put at `at`.
  function canvasEntries(at: Point): MenuEntry[] {
    const ro = !!props.readOnly;
    const shape: MenuEntry = { label: "Add shape", items: (["rectangle", "ellipse", "diamond", "sticky", "frame"] as const).map((k) => ({ label: SHAPE_NAMES[k], run: () => addNew(k, at) })) };
    const paste: MenuEntry = { label: "Paste", run: () => void pasteFromMenu(at), keys: "Mod+V" };
    const rest: MenuEntry[] = [
      { label: "Select all", run: selectAll, keys: "Mod+A" },
      { label: "Zoom to fit", run: () => setView(fitView()), keys: "Shift+1" },
      ...(ro ? [] : [{ label: "Background", value: backgroundOf(canvas()), options: BACKGROUNDS.map((b) => [b, BACKGROUND_NAMES[b]] as const), choose: (v: string) => commit(setBackground(canvas(), v as (typeof BACKGROUNDS)[number])) }])
    ];
    if (ro) return rest;
    // On a phone the kinds take most of the sheet.
    return narrow() ? ["-", paste, { label: "More", items: [shape, ...rest] }] : ["-", shape, paste, "-", ...rest];
  }
  function openMenu(clientX: number, clientY: number, fromKeys = false, under?: Element) {
    const el = fromKeys ? null : under ?? document.elementFromPoint(clientX, clientY);
    const edgeId = el?.closest<SVGElement>("[data-edge]")?.dataset.edge;
    const itemId = fromKeys ? null : strokeHit(clientX, clientY) ?? el?.closest<HTMLElement>("[data-node]")?.dataset.node;
    if (edgeId) { if (!isSelected(edgeId)) setSelected(new Set([edgeId])); }
    else if (itemId) { if (!isSelected(itemId)) setSelected(new Set([itemId])); }
    else if (!fromKeys) setSelected(new Set<string>());
    const nodes = selectedNodes();
    const edges = edgeList().filter((x) => selected().has(x.id));
    const pen = selectedStrokeIds().length;
    const ro = !!props.readOnly;
    let entries: MenuEntry[];
    let label: string;
    if (!nodes.length && pen) {
      label = pen === 1 ? "Pen stroke" : `${pen} pen strokes`;
      entries = [
        { label: "Copy", run: () => void copySelection(), keys: "Mod+C" },
        ...(ro ? [] : [
          { label: "Duplicate", run: duplicate, keys: "Mod+D" },
          ...(pen > 1 ? [{ label: "Group", run: group, keys: "Mod+G" }] : []),
          "-" as const,
          { label: "Delete", run: removeSelected, keys: "Delete", danger: true }
        ])
      ];
    } else if (nodes.length) {
      const ids = nodes.map((n) => n.id);
      const one = nodes.length === 1 ? nodes[0] : null;
      label = one ? cardTitle(one) : `${nodes.length} cards`;
      entries = [
        ...(one && (one.type === "file" || one.type === "link") ? [{ label: "Open", run: () => open(one), keys: "Enter" }] : []),
        ...(one?.type === "link" && props.onEditLink && !ro ? [{ label: "Edit", run: () => void nextTask(() => props.onEditLink!(one, { x: clientX, y: clientY })) }] : []),
        ...(one && editable(one) && !ro ? [{ label: one.type === "group" ? "Rename" : "Edit", run: () => open(one), keys: "Enter" }] : []),
        { label: "Copy", run: () => void copySelection(), keys: "Mod+C" },
        ...(ro ? [] : [
          { label: "Duplicate", run: duplicate, keys: "Mod+D" },
          colourEntry([...ids, ...edges.map((x) => x.id)]),
          "-" as const,
          { label: "Bring to front", run: () => commit(restack(canvas(), ids, "front")), keys: "Mod+]" },
          { label: "Send to back", run: () => commit(restack(canvas(), ids, "back")), keys: "Mod+[" },
          ...(nodes.length + pen > 1 ? [{ label: "Group", run: group, keys: "Mod+G" }] : []),
          ...(one && one.type !== "group" ? [{ label: "Connect to…", run: () => startLinking(one, fromKeys), keys: "C" }] : []),
          "-" as const,
          { label: "Delete", run: removeSelected, keys: "Delete", danger: true }
        ])
      ];
    } else if (edges.length) {
      label = edges.length === 1 ? "Arrow" : `${edges.length} arrows`;
      entries = ro ? [] : [
        ...(edges.length === 1 ? [{ label: edges[0].label ? "Edit label" : "Add label", run: () => setLabelling(edges[0].id), keys: "Enter" }] : []),
        colourEntry(edges.map((x) => x.id)),
        "-",
        { label: "Delete", run: removeSelected, keys: "Delete", danger: true }
      ];
    } else {
      if (!ro) return openKinds(spotAt(clientX, clientY), true);
      label = "Canvas";
      entries = canvasEntries(middle());
    }
    if (entries.length) setMenu({ at: { x: clientX, y: clientY }, label, entries });
  }
  function onContextMenu(e: MouseEvent) {
    const target = e.target as Element;
    // Text being edited keeps the browser's own menu, for spelling and paste.
    if (target.closest(CHROME) || target.closest("input, textarea, [contenteditable=true]")) return;
    e.preventDefault();
    // A touch long press is the surface's own gesture (touch.ts).
    if (lastPointer === "touch") return;
    openMenu(e.clientX, e.clientY, false, target);
  }

  function duplicate() {
    const ids = selectedItems();
    if (!ids.length || props.readOnly) return;
    const copy = duplicateNodes(canvas(), ids);
    commit(copy.canvas);
    setSelected(new Set(copy.ids));
  }
  function group() {
    const made = props.readOnly ? null : groupAround(canvas(), selectedItems());
    if (made) { commit(made.canvas); setSelected(new Set([made.id])); }
  }
  // `pick`: from the keyboard, the first card in reading order is picked.
  function startLinking(from: CanvasNode, pick = true, side?: Side) {
    setSelected(new Set([from.id]));
    setLinking({ from: from.id, to: from.id, side });
    if (pick) pickTarget(1);
    root.focus({ preventScroll: true });
    const to = linking()!.to;
    say(to === from.id
      ? `Connect ${cardTitle(from)}: ${phone() ? "tap" : "click"} a card or a spot, or pick a card with Tab. Escape cancels.`
      : `Connect ${cardTitle(from)} to ${cardTitle(node(to)!)}. Tab or arrow keys pick another card, Enter connects, Escape cancels.`);
  }

  // Connect mode's tap or click at a client point: onto the card there or
  // within reach of one, else a free end at the point.
  function connectAt(clientX: number, clientY: number) {
    const link = linking();
    if (!link || props.readOnly) return;
    const p = at(clientX, clientY);
    const target = snapEnd(canvas().nodes, p, reachFor(lastPointer) / view().zoom, link.from);
    // A tap on the card it starts from leaves the mode on.
    if (target?.node === link.from) return;
    const next = moveEnd({ id: "", fromNode: link.from, ...(link.side ? { fromSide: link.side } : {}) }, "to", target ?? { point: [p.x, p.y] });
    if (!next) return;
    setLinking(null);
    const arrow = { ...next, id: nodeId() };
    commit(putArrow(canvas(), arrow));
    setSelected(new Set([arrow.id]));
    root.focus({ preventScroll: true });
    const a = node(link.from), b = target && node(target.node);
    if (a) say(`Arrow from ${cardTitle(a)} to ${b ? cardTitle(b) : "a point"}.`);
  }
  function cancelLinking() {
    setLinking(null);
    say("Connecting cancelled");
    root.focus({ preventScroll: true });
  }

  // Where the selection bar sits: centred over the selection's top edge in
  // surface pixels, or under the selection when the top is too near.
  const bar = createMemo(() => {
    const d = drag();
    if (props.readOnly || editing() || labelling() || (d && d.kind !== "pan") || touchMoving() || menu()) return null;
    const nodes = selectedNodes();
    const edges = edgeList().filter((x) => selected().has(x.id));
    const pen = selectedStrokeIds().length;
    if (!nodes.length && !edges.length && !pen) return null;
    const arrowBoxes = edges.flatMap((a) => {
      const p = arrowPoints(a, node);
      if (!p) return [];
      const xs = p.map((q) => q.x), ys = p.map((q) => q.y);
      const x = Math.min(...xs), y = Math.min(...ys);
      return [{ x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }];
    });
    const b = bounds([...itemBoxes(canvas(), selectedItems()), ...arrowBoxes]);
    if (!b) return { x: size().width / 2, y: headRoom(), below: true, nodes, edges, pen };
    const top = toScreen(view(), b.x + b.width / 2, b.y);
    const bottom = toScreen(view(), b.x, b.y + b.height);
    const below = top.y - 12 - (phone() ? BAR_TALL.touch : BAR_TALL.mouse) < headRoom();
    // The bar's width, roughly: its buttons and padding; kept on screen.
    const half = linking() ? (phone() ? 120 : 100) : ((!nodes.length ? 3 : nodes.length === 1 ? 5 : 4) * (phone() ? 44 : 28) + 12) / 2;
    const x = Math.max(8 + half, Math.min(size().width - 8 - half, top.x));
    const y = below ? Math.max(headRoom(), Math.min(bottom.y + 12, size().height - 120)) : top.y - 12;
    if (y < 0 || y > size().height || bottom.x > size().width + b.width * view().zoom) return null;
    return { x, y, below, nodes, edges, pen };
  });
  // The bar's buttons change only with what kind of selection it is, not as
  // the bar follows a pan, zoom or drag.
  const barKind = createMemo(() => {
    const b = bar();
    if (!b) return null;
    return b.nodes.length === 1 && b.nodes[0].type !== "group" && !b.edges.length && !b.pen ? "card" : b.nodes.length || b.pen ? "cards" : "arrows";
  });
  const barActions = createMemo(() => {
    const kind = barKind();
    return [
      ...(kind === "card" ? [{ label: "Connect", icon: <Spline size={16} />, run: (e?: MouseEvent) => { const one = bar()?.nodes[0]; if (one) startLinking(one, e?.detail === 0); }, keys: "C" }] : []),
      ...(kind !== "arrows" ? [{ label: "Duplicate", icon: <Copy size={16} />, run: duplicate, keys: "Mod+D" }] : []),
      { label: "Delete", icon: <Trash2 size={16} />, run: removeSelected, keys: "Delete" }
    ];
  });

  const slotFor = (n: () => CanvasNode, level: () => Level): CardSlot => ({
    get node() { return n(); },
    get level() { return level(); },
    get selected() { return isSelected(n().id); },
    get editing() { return editing() === n().id; },
    change(next) {
      if (props.readOnly) return;
      changeNode(next);
    },
    stopEditing
  });

  const nodeNow = (id: string, anywhere = false) => node(id)
    ?? (anywhere ? [...redos, ...undos].flatMap((c) => c.nodes).find((n) => n.id === id) : undefined);
  const changeNode = (next: CanvasNode) => commit({ ...canvas(), nodes: canvas().nodes.map((x) => (x.id === next.id ? next : x)) });
  function amend(id: string, change: (node: CanvasNode) => CanvasNode) {
    if (props.readOnly) return true;
    const kind = drag()?.kind;
    if (held || kind === "move" || kind === "resize") return false;
    const amended = (c: Canvas): Canvas => {
      const i = c.nodes.findIndex((n) => n.id === id);
      const next = i < 0 ? null : change(c.nodes[i]);
      return !next || next === c.nodes[i] ? c : { ...c, nodes: c.nodes.map((n, j) => (j === i ? next : n)) };
    };
    for (const steps of [undos, redos]) steps.forEach((c, i) => { steps[i] = amended(c); });
    const next = amended(canvas());
    if (next === canvas()) return true;
    setCanvas(next);
    sent = serializeCanvas(next);
    props.onBody(sent);
    return true;
  }

  // One card added from outside, such as an AI answer, is panned into view.
  const addShown = (nodes: CanvasNode[]) => { add(nodes); if (nodes.length === 1 && !props.readOnly) reveal(nodes[0]); };
  onMount(() => props.onReady?.({ root, toCanvas: at, add: addShown, edit: (id) => { if (!props.readOnly) setEditing(id); }, openKinds, node: nodeNow, change: changeNode, amend, selected }));

  const inkSlot: InkSlot = {
    view,
    toCanvas: at,
    get root() { return root; },
    get canvas() { return canvas(); },
    commit: (next) => commit(next),
    get readOnly() { return !!props.readOnly; },
    setDrawing(on) {
      drawing = on;
      if (on) {
        gesture(fingers.penDown());
        dropPalms();
      }
    },
    addText,
    addNew: (kind) => addNew(kind),
    openAdd(button) {
      const r = button.getBoundingClientRect();
      openKinds({ at: middle(), client: { x: r.left, y: r.top }, above: true });
    }
  };
  function addText() {
    addNew("text");
  }
  const background = createMemo(() => backgroundOf(canvas()));
  // The pattern moves and scales with the canvas, as the cards do.
  const patternStyle = () => {
    const v = view();
    let size = 24 * v.zoom;
    // Far out the pattern would turn to noise: every fourth line is kept.
    while (size < 12) size *= 4;
    return { "background-size": `${size}px ${size}px`, "background-position": `${v.x}px ${v.y}px` };
  };

  return (
    <div
      ref={root}
      class="canvas-surface"
      classList={{ panning: drag()?.kind === "pan" || space() }}
      tabindex="0"
      role="application"
      aria-roledescription="canvas"
      aria-label={`Canvas, ${canvas().nodes.length} ${canvas().nodes.length === 1 ? "card" : "cards"}`}
      data-background={background()}
      style={background() === "none" ? undefined : patternStyle()}
      onPointerDown={onPointerDown}
      onPointerMove={(e) => { pointer = { x: e.clientX, y: e.clientY }; onPointerMove(e); }}
      onPointerLeave={() => { if (!drag()) pointer = null; }}
      onContextMenu={onContextMenu}
      onCopy={onCopy}
      onCut={onCopy}
      onPaste={onPaste}
      // A link or image in a card would start the browser's own drag, with a
      // URL ghost, instead of the card moving.
      onDragStart={(e) => { if ((e.target as Element).closest?.("[data-node]:not(.editing)")) e.preventDefault(); }}
      onDragOver={(e) => { if (props.onFiles && !props.readOnly && e.dataTransfer?.types.includes("Files")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } }}
      onDrop={(e) => {
        const files = [...(e.dataTransfer?.files ?? [])];
        if (!files.length || !props.onFiles || props.readOnly) return;
        e.preventDefault();
        props.onFiles(files, at(e.clientX, e.clientY));
      }}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onDblClick={(e) => {
        // A press captures the pointer to the surface, so the browser aims
        // the double-click at the surface itself; find what is under it.
        const target = (e.target === root ? document.elementFromPoint?.(e.clientX, e.clientY) : e.target as Element) ?? root;
        if (target.closest(LIVE) || target.closest(".canvas-edge") || strokeHit(e.clientX, e.clientY)) return;
        const id = target.closest<HTMLElement>("[data-node]")?.dataset.node;
        const n = id ? node(id) : undefined;
        if (n) { if (editing() !== n.id) open(n); return; }
        // The second press became a drag, such as a selection box.
        if (dragged) return;
        const p = at(e.clientX, e.clientY);
        // Far out a card is only painted, with no element to find.
        const painted = level() === "rects" ? [...canvas().nodes].reverse().find((c) => c.type !== "group" && p.x >= c.x && p.x <= c.x + c.width && p.y >= c.y && p.y <= c.y + c.height) : undefined;
        if (painted) { setSelected(new Set([painted.id])); reveal(painted); open(painted); return; }
        // A double-click on empty space adds a card there. Not a double-tap:
        // two quick taps while panning are common on phones.
        if (lastPointer !== "touch") openKinds(spotAt(e.clientX, e.clientY));
      }}
    >
      <Show when={level() === "rects"}>
        <canvas ref={setRectsEl} class="canvas-rects" style={{ width: `${size().width}px`, height: `${size().height}px` }} />
      </Show>
      <div class="canvas-world" data-level={level()} style={{ transform: transformCss(view()), "--canvas-zoom": String(settledZoom()) }}>
        <Show when={image()}>{(img) => (
          <Show when={props.imageUrl?.(img().file)} fallback={<div class="canvas-image canvas-image-missing" style={{ width: `${img().width}px`, height: `${img().height}px` }} />}>{(url) => (
            <img class="canvas-image" src={url()} alt="" draggable={false} style={{ width: `${img().width}px`, height: `${img().height}px` }} />
          )}</Show>
        )}</Show>
        {/* By id, so a moved or edited card keeps its element and what is in it. */}
        <For each={domIdList()}>
          {(id) => {
            // One memo per card, so a selection or edit redraws only the
            // cards it changes and not every card's attributes.
            const isOn = createMemo(() => isSelected(id));
            const isEditing = createMemo(() => editing() === id);
            const isTarget = createMemo(() => { const d = drag(), link = linking(); return (link?.to === id && link.from !== id) || (d?.kind === "edge" && d.target?.node === id && !!draggedArrow(d)); });
            const handles = createMemo(() => !props.readOnly && !isEditing() && isOn() && selected().size === 1);
            return (
              <Show when={byId().get(id)}>
                {(n) => {
                  const label = createMemo(() => props.cardLabel?.(n()) ?? cardTitle(n()));
                  const told = createMemo(() => described(n()));
                  return <Card node={n()} label={label()} level={level()} selected={isOn()} target={isTarget()} described={told()} editing={isEditing()} handles={handles()} body={props.card && ((node) => props.card!(node, slotFor(n, level)))} />;
                }}
              </Show>
            );
          }}
        </For>
        <Edges
          edges={domEdges()}
          node={node}
          selected={isSelected}
          onSelect={(id, add) => select(id, add)}
          onLabel={(id) => { if (!props.readOnly) setLabelling(id); }}
          onEnd={props.readOnly ? undefined : onArrowEnd}
          hide={(() => { const d = drag(); return d?.kind === "edge" && !d.isNew ? d.arrow.id : undefined; })()}
          draft={(() => {
            const link = linking();
            const a = link && node(link.from), b = link && node(link.to);
            if (a && b && a !== b) { const [s, t] = facingSides(a, b); return { points: [anchor(a, s), anchor(b, t)], dot: null }; }
            const d = drag();
            if (d?.kind !== "edge") return null;
            // Back on the card at the other end: the drop would cancel.
            const next = draggedArrow(d);
            const points = next ? arrowPoints(next, node) : null;
            if (!points) return null;
            return { points, dot: d.target ? (d.end === "to" ? points[points.length - 1] : points[0]) : null };
          })()}
        />
        <Show when={labelling()}>{(id) => <EdgeLabel canvas={canvas()} id={id()} onDone={(label) => { const edge = id(); setLabelling(null); if (label != null) commit(labelEdge(canvas(), edge, label)); root.focus(); }} />}</Show>
        <Show when={(() => { const d = drag(); return d?.kind === "marquee" ? marqueeBox(d) : null; })()}>
          {(b) => <div class="canvas-marquee" style={{ left: `${b().x}px`, top: `${b().y}px`, width: `${b().width}px`, height: `${b().height}px`, "border-width": `${1 / view().zoom}px` }} />}
        </Show>
        {/* A selected stroke's outline, which also takes focus for the keyboard
            and screen readers: the strokes' own SVG is hidden from them. */}
        <For each={selectedStrokeIds()}>
          {(id) => {
            const b = createMemo(() => { const s = strokeById().get(id); return s ? strokeBox(s) : null; });
            return (
              <Show when={b()}>
                {(b) => <div class="canvas-stroke-box" data-stroke={id} tabindex="-1" role="img" aria-label="Pen stroke" aria-description="Selected."
                  style={{ left: `${b().x - STROKE_PAD}px`, top: `${b().y - STROKE_PAD}px`, width: `${b().width + STROKE_PAD * 2}px`, height: `${b().height + STROKE_PAD * 2}px` }} />}
              </Show>
            );
          }}
        </For>
        {props.ink?.(inkSlot)}
      </div>
      <Show when={!canvas().nodes.length && !image()}>
        <EmptyState
          size="line"
          class="canvas-empty"
          title="Drag notes or records here."
          action={props.readOnly ? undefined : <Button size="sm" variant="outline" onPointerDown={(e: PointerEvent) => e.stopPropagation()} onClick={addText}>Add text card</Button>}
        />
      </Show>
      <div class="sr-only" role="status">{said()}</div>
      <ZoomPill zoom={view().zoom} onStep={(f) => setView(zoomAt(view(), size().width / 2, size().height / 2, f))} onFit={() => setView(fitView())} onActual={zoomActual}
        onSelection={selectedItems().length ? zoomToSelection : undefined} />
      <Show when={bar()}>{(b) => (
        <Show when={linking()} fallback={
          <SelectionBar x={b().x} y={b().y} below={b().below}
            // For cards and arrows only: strokes keep the colour they were drawn in.
            colour={b().nodes.length || b().edges.length ? { value: colourOf([...b().nodes, ...b().edges].map((x) => x.id)) || "none", choose: (v) => setColour([...b().nodes, ...b().edges].map((x) => x.id), v) } : undefined}
            actions={barActions()}
            onMore={(p) => openMenu(p.x, p.y, true)} />
        }>
          <ConnectBar x={b().x} y={b().y} below={b().below} hint={phone() ? "Tap a card or a spot" : "Click a card or a spot"} onCancel={cancelLinking} />
        </Show>
      )}</Show>
      <Show when={(() => { const s = menu()?.spot ?? props.adding; return s && !s.above ? toScreen(view(), s.at.x, s.at.y) : null; })()}>
        {(p) => <span class="canvas-spot" style={{ left: `${p().x}px`, top: `${p().y}px` }} />}
      </Show>
      <Show when={menu()} keyed>{(m) => <PointMenu at={m.at} above={m.spot?.above} sheet={m.spot ? m.label : undefined} first={!!m.spot} label={m.label} entries={m.entries} onClose={() => { setMenu(null); root.focus({ preventScroll: true }); }} />}</Show>
    </div>
  );
}

function Card(props: { node: CanvasNode; label: string; level: Level; selected: boolean; target: boolean; described: string; editing: boolean; handles: boolean; body?: ((node: CanvasNode) => JSX.Element) | undefined }) {
  const n = () => props.node;
  return (
    <div
      class="canvas-card"
      classList={{ selected: props.selected, target: props.target, editing: props.editing, group: n().type === "group", unknown: !["text", "file", "link", "group"].includes(n().type) }}
      data-node={n().id}
      data-type={n().type}
      data-shape={shapeOf(n()) ?? undefined}
      data-color={n().color}
      tabindex="-1"
      role="group"
      aria-roledescription={n().type === "group" ? "group" : "card"}
      aria-label={props.label}
      aria-description={props.described || undefined}
      style={{ left: `${n().x}px`, top: `${n().y}px`, width: `${n().width}px`, height: `${n().height}px`, ...colourStyle(n().color) }}
    >
      {/* A diamond's outline: a border cannot follow a clipped box. */}
      <Show when={shapeOf(n()) === "diamond"}>
        <svg class="canvas-diamond" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><polygon points="50,1 99,50 50,99 1,50" /></svg>
      </Show>
      {/* A body switches itself between the full and title levels (slot.level). */}
      <Show when={n().type === "group"} fallback={props.body ? untrack(() => props.body!(n())) :
        <Show when={props.level === "full"} fallback={<div class="canvas-card-title">{cardTitle(n())}</div>}>
          <CardBody node={n()} />
        </Show>
      }>
        {props.body ? untrack(() => props.body!(n())) : <div class="canvas-group-label">{cardTitle(n())}</div>}
      </Show>
      <Show when={props.handles}>
        <Show when={n().type !== "group"}>
          <For each={SIDES}>{(side) => <span class="canvas-handle edge" data-handle={side} data-side={side} title="Drag to another card to connect them" />}</For>
        </Show>
        <span class="canvas-handle resize" data-handle="resize" title="Drag to resize" />
      </Show>
    </div>
  );
}

// The plain content of a card until phase 4's cards draw notes and records.
function CardBody(props: { node: CanvasNode }) {
  const n = props.node;
  switch (n.type) {
    case "text": return <div class="canvas-card-text">{n.text}</div>;
    case "file": return <div class="canvas-card-title">{cardTitle(n)}</div>;
    case "link": return <div class="canvas-card-title canvas-card-link">{n.url}</div>;
    default: return <div class="canvas-card-title">{String(n.type)}</div>;
  }
}

function EdgeLabel(props: { canvas: Canvas; id: string; onDone: (label: string | null) => void }) {
  const edge = allArrows(props.canvas).find((e) => e.id === props.id);
  const points = edge && arrowPoints(edge, (id) => props.canvas.nodes.find((n) => n.id === id));
  if (!edge || !points) {
    queueMicrotask(() => props.onDone(null));
    return null;
  }
  const spot = labelAt(points);
  let done = false;
  const finish = (label: string | null) => { if (!done) { done = true; props.onDone(label); } };
  return (
    <input
      class="canvas-inline-input canvas-edge-input"
      aria-label="Arrow label"
      value={edge.label ?? ""}
      style={{ left: `${spot.x}px`, top: `${spot.y}px` }}
      ref={(el) => queueMicrotask(() => { el.focus(); el.select(); })}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(e.currentTarget.value);
        if (e.key === "Escape") finish(null);
      }}
      onBlur={(e) => finish(e.currentTarget.value)}
    />
  );
}

// `current` with the deleted nodes, edges and strokes back, each node and
// stroke at its old place in the drawing order, and nothing else changed.
export function putBack(current: Canvas, before: Canvas, nodes: readonly CanvasNode[], edges: readonly Arrow[], strokes: readonly Stroke[] = []): Canvas {
  const out = restore(current.nodes, before.nodes, nodes);
  const have = new Set(out.map((n) => n.id));
  const edgeIds = new Set(allArrows(current).map((e) => e.id));
  // An end with no card is a point, which is always there to go back to.
  const ends = (e: Arrow) => (["fromNode", "toNode"] as const).every((k) => e[k] === undefined || have.has(e[k] as string));
  const back = edges.filter((e) => !edgeIds.has(e.id) && ends(e));
  let next: Canvas = { ...current, nodes: out, edges: [...current.edges, ...back.filter((e) => !isFree(e))] as Canvas["edges"] };
  if (back.some(isFree)) next = writeArrows(next, [...freeArrows(current), ...back.filter(isFree)]);
  return strokes.length ? writeInk(next, restore(readInk(current), readInk(before), strokes)) : next;
}

// `current` with `gone` put back, each after the nearest item that was below
// it in `before` and is still there.
function restore<T extends { id: string }>(current: readonly T[], before: readonly T[], gone: readonly T[]): T[] {
  const have = new Set(current.map((n) => n.id));
  const out = [...current];
  for (const n of gone) {
    if (have.has(n.id)) continue;
    const prev = before.findIndex((x) => x.id === n.id);
    let at = 0;
    for (let i = prev - 1; i >= 0; i--) {
      const j = out.findIndex((x) => x.id === before[i].id);
      if (j >= 0) { at = j + 1; break; }
    }
    out.splice(at, 0, n);
    have.add(n.id);
  }
  return out;
}
