// A canvas page: cards on an unbounded surface, panned and zoomed with one
// CSS transform. Only the cards in view and a quarter screen around it are
// in the DOM; past a cap, or zoomed far out, cards are drawn simpler, down to
// rectangles in one 2D canvas (levels in ./viewport.ts).
//
// Pointer: drag empty space, Space+drag or the middle button to pan;
// Shift+drag on empty space to select with a box; the wheel pans, Ctrl+wheel
// zooms. Touch (./touch.ts): one finger pans, a tap selects and a second tap
// opens, a long press adds a card to the selection and drags it, two fingers
// pinch. Fingers do nothing while a pen draws.
// Keys: + - 0, arrows, Tab, Enter, Escape, Delete, Ctrl+D, Ctrl+G, Ctrl+] and Ctrl+[, Ctrl+Z.

import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack, type Accessor, type JSX } from "solid-js";
import { deleteNote } from "../notify";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { COARSE, NARROW, useMedia } from "../ui/responsive";
import { addEdge, nodeId, deleteEdges, deleteNodes, duplicateNodes, groupAround, labelEdge, moveNodes, resizeNode, restack } from "./edit";
import { colourStyle, customLine } from "./colour";
import { anchor, edgePoints, Edges, facingSides, labelAt, type Point } from "./edges";
import { baseName, fileNoteTitle, parseCanvas, presetVar, serializeCanvas, type Canvas, type CanvasEdge, type CanvasNode, type Side } from "./model";
import { TouchGestures, type Gesture } from "./touch";
import { cull, DOM_CAP, drawnRect, fit, keepMounted, levelFor, openingView, panBy, readingOrder, toCanvas, transformCss, wheelFactor, zoomAt, type Box, type Level, type View } from "./viewport";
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
}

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
  // Appends the nodes as one undo step and selects them.
  add(nodes: CanvasNode[]): void;
  edit(id: string): void;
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
  // A card's body at the full level, and a group's label. Without it, the
  // plain bodies below.
  card?: ((node: CanvasNode, slot: CardSlot) => JSX.Element) | undefined;
  onReady?: ((api: SurfaceApi) => void) | undefined;
  // The pen layer, drawn above the cards.
  ink?: ((slot: InkSlot) => JSX.Element) | undefined;
  // The canvas the view is kept for: a surface opened again with the same
  // key, such as after the list view, shows the last view, not the opening fit.
  viewKey?: string | null | undefined;
}

// The last view of each canvas, for this session.
const keptViews = new Map<string, View>();

// A pointerdown inside one of these (a task's checkbox, a link, an editor)
// selects the card but leaves the press to the control.
const LIVE = "[data-canvas-live]";
const NEW_TEXT = { width: 240, height: 120 };
// The same step as a duplicate.
const ADD_STEP = 24;
const FOCUSABLE = "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";
const editable = (n: CanvasNode) => n.type === "text" || n.type === "group";

const ARROW_STEP = 8;
const ARROW_STEP_BIG = 64;
const KEY_ZOOM = 1.25;
// A press that moves less than this is a click.
const CLICK_SLOP = 4;
const SIDES: Side[] = ["top", "right", "bottom", "left"];

export function cardTitle(node: CanvasNode): string {
  switch (node.type) {
    case "text": return (node.text.split("\n").find((l) => l.trim()) ?? "").replace(/^#+\s*/, "").trim() || "Text";
    case "file": return fileNoteTitle(node.file) ?? baseName(node.file);
    case "link": return node.url;
    case "group": return node.label || "Group";
    // A type from an Obsidian plugin, kept as it was.
    default: return String((node as { type: unknown }).type);
  }
}

type Drag =
  | { kind: "pan"; id: number; x: number; y: number; start: View; moved: boolean }
  | { kind: "move"; id: number; x: number; y: number; before: Canvas; ids: string[]; moved: boolean }
  | { kind: "resize"; id: number; x: number; y: number; before: Canvas; node: CanvasNode }
  | { kind: "marquee"; id: number; from: Point; to: Point; add: Set<string> }
  | { kind: "edge"; id: number; from: string; side: Side; to: Point };

export default function Surface(props: SurfaceProps) {
  let root!: HTMLDivElement;
  // A signal, so the drawing waits for the element when the canvas opens at this level.
  const [rectsEl, setRectsEl] = createSignal<HTMLCanvasElement>();
  const phone = useMedia(COARSE);
  const narrow = useMedia(NARROW);
  const empty: Canvas = { nodes: [], edges: [] };
  let sent = props.body;
  const [canvas, setCanvas] = createSignal<Canvas>(parseCanvas(props.body) ?? empty);
  const [size, setSize] = createSignal({ width: 0, height: 0 });
  const [view, setView] = createSignal<View>({ x: 0, y: 0, zoom: 1 });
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
    const ids = new Set([...next.nodes.map((n) => n.id), ...next.edges.map((e) => e.id)]);
    setSelected(new Set([...selected()].filter((id) => ids.has(id))));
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
    const ids = new Set([...prev.nodes.map((n) => n.id), ...prev.edges.map((e) => e.id)]);
    setSelected(new Set([...selected()].filter((id) => ids.has(id))));
  }

  const byId = createMemo(() => new Map(canvas().nodes.map((n) => [n.id, n])));
  const node = (id: string) => byId().get(id);
  const isSelected = (id: string) => selected().has(id);
  // Keyboard connect: C on a selected card, then Tab or the arrow keys pick
  // the card the arrow goes to.
  const [linking, setLinking] = createSignal<{ from: string; to: string } | null>(null);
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
  const cap = () => (phone() ? DOM_CAP.phone : DOM_CAP.desktop);
  const level = createMemo<Level>(() => levelFor(view().zoom, drawn().length, cap()));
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
  const domNodes = createMemo(() => (level() === "rects" ? [] : canvas().nodes.filter((n) => mounted().has(n.id))));
  const domIds = createMemo(() => new Set(domNodes().map((n) => n.id)));
  createEffect(() => {
    const show = shown();
    domIds();
    for (const el of root.querySelectorAll<HTMLElement>(".canvas-world > [data-node]")) el.style.display = show.has(el.dataset.node ?? "") ? "" : "none";
    for (const el of root.querySelectorAll<SVGElement>(".canvas-edges > [data-edge]")) {
      const e = edgeById().get(el.dataset.edge ?? "");
      el.style.display = e && (show.has(e.fromNode) || show.has(e.toNode)) ? "" : "none";
    }
  });
  // Edge positions by the cards they touch. Moving cards keeps the edges
  // list, so this is rebuilt only when edges change, and a pan, zoom or drag
  // looks up the cards in the page instead of filtering every edge.
  const edgeList = createMemo(() => canvas().edges);
  const edgeById = createMemo(() => new Map(edgeList().map((e) => [e.id, e])));
  const edgesOf = createMemo(() => {
    const by = new Map<string, number[]>();
    const put = (id: string, i: number) => { const list = by.get(id); if (list) list.push(i); else by.set(id, [i]); };
    edgeList().forEach((e, i) => { put(e.fromNode, i); if (e.toNode !== e.fromNode) put(e.toNode, i); });
    return by;
  });
  const domEdges = createMemo(() => {
    if (level() === "rects") return [];
    const at = new Set<number>();
    for (const id of domIds()) for (const i of edgesOf().get(id) ?? []) at.add(i);
    const edges = edgeList();
    return [...at].sort((a, b) => a - b).map((i) => edges[i]);
  });

  const measure = () => {
    const r = root.getBoundingClientRect();
    setSize({ width: r.width, height: r.height });
    if (!fitted && r.width && r.height) {
      fitted = true;
      const nodes = canvas().nodes;
      const kept = props.viewKey ? keptViews.get(props.viewKey) : undefined;
      setView(kept ?? openingView(nodes, nodes.filter((n) => n.type !== "group"), r.width, r.height, narrow()));
    }
  };
  createEffect(() => {
    const v = view();
    if (fitted && props.viewKey) keptViews.set(props.viewKey, v);
  });
  onMount(() => {
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    // Not passive, so the page itself never scrolls or zooms under the canvas.
    root.addEventListener("wheel", onWheel, { passive: false });
    onCleanup(() => { ro.disconnect(); root.removeEventListener("wheel", onWheel); });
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
      // colour, a 1 px border, and only a dashed outline for a group.
      const preset = presetVar(n.color);
      const tint = preset ? css(preset) : n.color;
      const edge = preset ? css(`${preset}-line`) : n.color && customLine(n.color, css("--ink"), surface);
      if (n.type !== "group") {
        ctx.fillStyle = surface;
        ctx.fillRect(n.x, n.y, n.width, n.height);
        if (tint) {
          ctx.globalAlpha = 0.14;
          ctx.fillStyle = tint;
          ctx.fillRect(n.x, n.y, n.width, n.height);
          ctx.globalAlpha = 1;
        }
      }
      ctx.setLineDash(n.type === "group" ? [6 / v.zoom, 4 / v.zoom] : []);
      ctx.strokeStyle = isSelected(n.id) ? accent : edge || line;
      ctx.lineWidth = (isSelected(n.id) ? 2 : 1) / v.zoom;
      ctx.strokeRect(n.x, n.y, n.width, n.height);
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

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const p = local(e.clientX, e.clientY);
    if (e.ctrlKey || e.metaKey) setView(zoomAt(view(), p.x, p.y, wheelFactor(e.deltaY, e.deltaMode)));
    else {
      const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? size().height : 1;
      // Shift turns a mouse wheel sideways.
      const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
      const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
      setView(panBy(view(), -dx * unit, -dy * unit));
    }
  }

  function select(id: string, add: boolean) {
    const next = new Set(add ? selected() : []);
    if (add && next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  }

  function onPointerDown(e: PointerEvent) {
    lastPointer = e.pointerType;
    setLinking(null);
    if (labelling()) return;
    const target = e.target as Element;
    const editingId = editing();
    if (editingId) {
      if (target.closest("[data-node]")?.getAttribute("data-node") === editingId) return;
      setEditing(null);
    }
    const live = target.closest(LIVE)?.closest<HTMLElement>("[data-node]");
    if (live) {
      if (!isSelected(live.dataset.node!)) setSelected(new Set([live.dataset.node!]));
      return;
    }
    // A finger on a selected card's handle resizes or connects like a mouse;
    // every other finger goes to the gesture model.
    if (e.pointerType === "touch" && !onSelectedHandle(target)) {
      if (drawing) return;
      root.setPointerCapture?.(e.pointerId);
      gesture(fingers.down(e, performance.now()));
      return;
    }
    if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 1) return;
    root.setPointerCapture?.(e.pointerId);
    const panning = e.button === 1 || space();
    const handle = target.closest<HTMLElement>("[data-handle]");
    const card = target.closest<HTMLElement>("[data-node]");
    if (!panning && handle && card && !props.readOnly) {
      e.preventDefault();
      const id = card.dataset.node!;
      const n = node(id);
      if (!n) return;
      if (handle.dataset.handle === "resize") setDrag({ kind: "resize", id: e.pointerId, x: e.clientX, y: e.clientY, before: canvas(), node: n });
      else {
        const side = handle.dataset.handle as Side;
        setDrag({ kind: "edge", id: e.pointerId, from: id, side, to: anchor(n, side) });
      }
      return;
    }
    if (!panning && card) {
      const id = card.dataset.node!;
      if (e.shiftKey) select(id, true);
      else if (!isSelected(id)) setSelected(new Set([id]));
      if (!props.readOnly && isSelected(id)) setDrag({ kind: "move", id: e.pointerId, x: e.clientX, y: e.clientY, before: canvas(), ids: [...selected()].filter((s) => byId().has(s)), moved: false });
      return;
    }
    if (!panning && e.shiftKey) {
      const p = at(e.clientX, e.clientY);
      setDrag({ kind: "marquee", id: e.pointerId, from: p, to: p, add: new Set(selected()) });
      return;
    }
    setDrag({ kind: "pan", id: e.pointerId, x: e.clientX, y: e.clientY, start: view(), moved: false });
  }

  function onPointerMove(e: PointerEvent) {
    if (e.pointerType === "touch") gesture(fingers.move(e, performance.now()));
    const d = drag();
    if (!d || e.pointerId !== d.id) return;
    const far = "x" in d && Math.hypot(e.clientX - d.x, e.clientY - d.y) >= CLICK_SLOP;
    switch (d.kind) {
      case "pan":
        if (far || d.moved) {
          setView(panBy(d.start, e.clientX - d.x, e.clientY - d.y));
          if (!d.moved) setDrag({ ...d, moved: true });
        }
        break;
      case "move":
        if (far || d.moved) {
          const z = view().zoom;
          setCanvas(moveNodes(d.before, d.ids, (e.clientX - d.x) / z, (e.clientY - d.y) / z));
          if (!d.moved) setDrag({ ...d, moved: true });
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
      case "edge":
        setDrag({ ...d, to: at(e.clientX, e.clientY) });
        break;
    }
  }

  function onPointerUp(e: PointerEvent) {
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
        break;
      case "resize":
        commit(canvas(), d.before);
        break;
      case "marquee": {
        const box = marqueeBox(d);
        const next = new Set(d.add);
        for (const n of canvas().nodes) if (n.x >= box.x && n.y >= box.y && n.x + n.width <= box.x + box.width && n.y + n.height <= box.y + box.height) next.add(n.id);
        setSelected(next);
        break;
      }
      case "edge": {
        const card = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-node]");
        const to = card?.dataset.node;
        const made = to ? addEdge(canvas(), d.from, to, d.side) : null;
        if (made) {
          commit(made.canvas);
          setSelected(new Set([made.id]));
        }
        break;
      }
    }
  }

  function onPointerCancel(e: PointerEvent) {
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
  onCleanup(() => clearTimeout(pressTimer));

  function onSelectedHandle(target: Element) {
    const id = target.closest("[data-handle]") && target.closest<HTMLElement>("[data-node]")?.dataset.node;
    return !!id && isSelected(id);
  }

  function cardAt(clientX: number, clientY: number) {
    const el = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>("[data-node]");
    return el && root.contains(el) ? el.dataset.node! : null;
  }

  function gesture(out: Gesture[]) {
    for (const g of out) {
      switch (g.type) {
        case "tap": {
          const id = cardAt(g.x, g.y);
          const n = id ? node(id) : undefined;
          if (!n) setSelected(new Set<string>());
          else if (isSelected(n.id) && selected().size === 1) open(n);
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
          const id = cardAt(g.x, g.y);
          if (!id || !byId().has(id)) break;
          if (!isSelected(id)) setSelected(new Set([...selected(), id]));
          navigator.vibrate?.(10);
          if (!props.readOnly) held = { before: canvas(), ids: [...selected()].filter((s) => byId().has(s)), dx: 0, dy: 0 };
          break;
        }
        case "drag":
          if (held) {
            const z = view().zoom;
            held.dx += g.dx / z;
            held.dy += g.dy / z;
            setCanvas(moveNodes(held.before, held.ids, held.dx, held.dy));
          }
          break;
        case "release":
          if (held && (held.dx || held.dy)) commit(canvas(), held.before);
          held = null;
          break;
        case "cancel":
          if (held) setCanvas(held.before);
          held = null;
          break;
      }
    }
    clearTimeout(pressTimer);
    const at = fingers.deadline();
    if (at !== null) pressTimer = setTimeout(() => gesture(fingers.tick(performance.now())), Math.max(0, at - performance.now()));
  }

  const marqueeBox = (d: { from: Point; to: Point }): Box => ({
    x: Math.min(d.from.x, d.to.x), y: Math.min(d.from.y, d.to.y),
    width: Math.abs(d.to.x - d.from.x), height: Math.abs(d.to.y - d.from.y)
  });

  function removeSelected() {
    const ids = [...selected()];
    if (!ids.length || props.readOnly) return;
    const before = canvas();
    const nodeIds = ids.filter((id) => byId().has(id));
    const next = deleteEdges(deleteNodes(before, nodeIds), ids);
    const removedNodes = before.nodes.filter((n) => nodeIds.includes(n.id));
    const removedEdges = before.edges.filter((e) => !next.edges.some((x) => x.id === e.id));
    commit(next, before);
    setSelected(new Set<string>());
    const text = removedNodes.length ? `Deleted ${removedNodes.length === 1 ? "a card" : `${removedNodes.length} cards`}` : `Deleted ${removedEdges.length === 1 ? "an arrow" : `${removedEdges.length} arrows`}`;
    // Undo puts back what was deleted, leaving later changes as they are.
    deleteNote(text, { undo: () => commit(putBack(canvas(), before, removedNodes, removedEdges)), settled: gone });
  }

  function onKeyDown(e: KeyboardEvent) {
    const target = e.target as HTMLElement;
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
      if (e.key === "Escape") { setLinking(null); say("Connecting cancelled"); return; }
      if (e.key === "Enter") { connect(link.from, link.to); return; }
      const step = e.key === "Tab" ? (e.shiftKey ? -1 : 1) : e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
      if (step) pickTarget(step);
      return;
    }
    if (!mod && !e.altKey && e.key.toLowerCase() === "c" && !props.readOnly) {
      const only = selectedNodes();
      if (only.length === 1 && only[0].type !== "group" && targets(only[0].id).length) {
        done();
        setLinking({ from: only[0].id, to: only[0].id });
        pickTarget(1);
        say(`Connect ${cardTitle(only[0])} to ${cardTitle(node(linking()!.to)!)}. Tab or arrow keys pick another card, Enter connects, Escape cancels.`);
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
      setSelected(new Set(canvas().nodes.map((n) => n.id)));
      say(`${canvas().nodes.length} ${canvas().nodes.length === 1 ? "card" : "cards"} selected`);
      return;
    }
    if (mod && e.key.toLowerCase() === "d") {
      done();
      const ids = selectedNodes().map((n) => n.id);
      if (!ids.length || props.readOnly) return;
      const copy = duplicateNodes(canvas(), ids);
      commit(copy.canvas);
      setSelected(new Set(copy.ids));
      return;
    }
    if (mod && e.key.toLowerCase() === "g") {
      done();
      const made = props.readOnly ? null : groupAround(canvas(), selectedNodes().map((n) => n.id));
      if (made) { commit(made.canvas); setSelected(new Set([made.id])); }
      return;
    }
    if (mod && (e.key === "]" || e.key === "[")) {
      done();
      const ids = selectedNodes().map((n) => n.id);
      if (ids.length) commit(restack(canvas(), ids, e.key === "]" ? "front" : "back"));
      return;
    }
    if (mod) return;
    switch (e.key) {
      case "+": case "=": done(); setView(zoomAt(view(), center().x, center().y, KEY_ZOOM)); return;
      case "-": case "_": done(); setView(zoomAt(view(), center().x, center().y, 1 / KEY_ZOOM)); return;
      case "0": done(); setView(fit(canvas().nodes, size().width, size().height)); return;
      case "Escape":
        if (editing()) { done(); stopEditing(); return; }
        if (selected().size) { done(); setSelected(new Set<string>()); root.focus(); }
        return;
      case "Delete": case "Backspace": done(); removeSelected(); return;
      case "Enter": {
        const only = selectedNodes();
        if (only.length === 1) { done(); open(only[0]); return; }
        const edge = selected().size === 1 && !props.readOnly ? canvas().edges.find((x) => selected().has(x.id)) : undefined;
        if (edge) { done(); setLabelling(edge.id); }
        return;
      }
      case "Tab": if (tabTo(e.shiftKey ? -1 : 1) || leave(!e.shiftKey)) done(); else root.focus({ preventScroll: true }); return;
    }
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const arrow = arrows[e.key];
    if (arrow) {
      done();
      const ids = selectedNodes().map((n) => n.id);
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

  // Tab and Shift+Tab go through the cards in reading order, bringing each
  // into view and selecting it.
  // False past the last card or before the first, so Tab can leave the canvas.
  function tabTo(dir: 1 | -1) {
    const cards = canvas().nodes;
    const order = readingOrder(cards).map((i) => cards[i]);
    const now = order.findIndex((n) => isSelected(n.id));
    const next = order[now < 0 ? (dir > 0 ? 0 : order.length - 1) : now + dir];
    if (!next) return false;
    setSelected(new Set([next.id]));
    reveal(next);
    queueMicrotask(() => root.querySelector<HTMLElement>(`[data-node="${CSS.escape(next.id)}"]`)?.focus({ preventScroll: true }));
    return true;
  }

  // The arrows are drawn in an SVG that screen readers skip, so each card
  // names its own: "Selected. Arrow to B: label. Arrow from C."
  const arrows = createMemo(() => {
    const by = new Map<string, string[]>();
    const add = (id: string, s: string) => { const l = by.get(id); if (l) l.push(s); else by.set(id, [s]); };
    for (const e of canvas().edges) {
      const a = node(e.fromNode), b = node(e.toNode);
      if (!a || !b) continue;
      const label = e.label ? `: ${e.label}` : "";
      add(a.id, `Arrow to ${cardTitle(b)}${label}.`);
      add(b.id, `Arrow from ${cardTitle(a)}${label}.`);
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

  // Pans so the card is in view, zooming to where cards are drawn in full
  // when the view is further out.
  function reveal(n: CanvasNode) {
    const { width, height } = size();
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

  const slotFor = (n: () => CanvasNode, level: () => Level): CardSlot => ({
    get node() { return n(); },
    get level() { return level(); },
    get selected() { return isSelected(n().id); },
    get editing() { return editing() === n().id; },
    change(next) {
      if (props.readOnly) return;
      commit({ ...canvas(), nodes: canvas().nodes.map((x) => (x.id === next.id ? next : x)) });
    },
    stopEditing
  });

  onMount(() => props.onReady?.({ root, toCanvas: at, add, edit: (id) => { if (!props.readOnly) setEditing(id); }, selected }));

  // A new empty text card centred on a client point, being edited.
  function write(clientX: number, clientY: number, clear = false) {
    const p = at(clientX, clientY);
    let x = Math.round(p.x - NEW_TEXT.width / 2), y = Math.round(p.y - NEW_TEXT.height / 2);
    // Steps down and right past cards already sitting on that spot, so
    // repeated Add presses don't stack.
    while (clear && canvas().nodes.some((n) => n.x === x && n.y === y)) { x += ADD_STEP; y += ADD_STEP; }
    const made: CanvasNode = { id: nodeId(), type: "text", text: "", x, y, ...NEW_TEXT };
    add([made]);
    // Before editing starts, so a card editor that takes focus keeps it; the
    // empty-state button that called this is about to unmount with focus.
    root.focus({ preventScroll: true });
    setEditing(made.id);
  }

  const inkSlot: InkSlot = {
    view,
    toCanvas: at,
    get root() { return root; },
    get canvas() { return canvas(); },
    commit: (next) => commit(next),
    get readOnly() { return !!props.readOnly; },
    setDrawing(on) {
      drawing = on;
      if (on) gesture(fingers.penDown());
    },
    addText
  };
  function addText() {
    if (props.readOnly) return;
    const r = root.getBoundingClientRect();
    write(r.left + r.width / 2, r.top + r.height / 2, true);
  }

  return (
    <div
      ref={root}
      class="canvas-surface"
      classList={{ panning: drag()?.kind === "pan" || space() }}
      tabindex="0"
      role="application"
      aria-roledescription="canvas"
      aria-label={`Canvas, ${canvas().nodes.length} ${canvas().nodes.length === 1 ? "card" : "cards"}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      onDblClick={(e) => {
        // A press captures the pointer to the surface, so the browser aims
        // the double-click at the surface itself; find what is under it.
        const target = (e.target === root ? document.elementFromPoint?.(e.clientX, e.clientY) : e.target as Element) ?? root;
        if (target.closest(LIVE) || target.closest(".canvas-edge")) return;
        const id = target.closest<HTMLElement>("[data-node]")?.dataset.node;
        const n = id ? node(id) : undefined;
        if (n) { if (editing() !== n.id) open(n); return; }
        // A double-click on empty space starts a text card there. Not a
        // double-tap: two quick taps while panning are common on phones.
        if (!props.readOnly && lastPointer !== "touch") write(e.clientX, e.clientY);
      }}
    >
      <Show when={level() === "rects"}>
        <canvas ref={setRectsEl} class="canvas-rects" style={{ width: `${size().width}px`, height: `${size().height}px` }} />
      </Show>
      <div class="canvas-world" data-level={level()} style={{ transform: transformCss(view()), "--canvas-zoom": String(view().zoom) }}>
        {/* By id, so a moved or edited card keeps its element and what is in it. */}
        <For each={domNodes().map((n) => n.id)}>
          {(id) => (
            <Show when={byId().get(id)}>
              {(n) => <Card node={n()} label={props.cardLabel?.(n()) ?? cardTitle(n())} level={level()} selected={isSelected(id)} target={linking()?.to === id} described={described(n())} editing={editing() === id} handles={!props.readOnly && editing() !== id && selected().size === 1 && isSelected(id)} body={props.card && ((node) => props.card!(node, slotFor(n, level)))} />}
            </Show>
          )}
        </For>
        <Edges
          edges={domEdges()}
          node={node}
          selected={isSelected}
          onSelect={(id, add) => select(id, add)}
          onLabel={(id) => { if (!props.readOnly) setLabelling(id); }}
          draft={(() => {
            const link = linking();
            const a = link && node(link.from), b = link && node(link.to);
            if (a && b && a !== b) { const [s, t] = facingSides(a, b); return [anchor(a, s), anchor(b, t)] as [Point, Point]; }
            const d = drag(); const from = d?.kind === "edge" ? node(d.from) : undefined; return d?.kind === "edge" && from ? [anchor(from, d.side), d.to] as [Point, Point] : null;
          })()}
        />
        <Show when={labelling()}>{(id) => <EdgeLabel canvas={canvas()} id={id()} onDone={(label) => { const edge = id(); setLabelling(null); if (label != null) commit(labelEdge(canvas(), edge, label)); root.focus(); }} />}</Show>
        <Show when={(() => { const d = drag(); return d?.kind === "marquee" ? marqueeBox(d) : null; })()}>
          {(b) => <div class="canvas-marquee" style={{ left: `${b().x}px`, top: `${b().y}px`, width: `${b().width}px`, height: `${b().height}px`, "border-width": `${1 / view().zoom}px` }} />}
        </Show>
        {props.ink?.(inkSlot)}
      </div>
      <Show when={!canvas().nodes.length}>
        <EmptyState
          size="line"
          class="canvas-empty"
          title="Drag notes or records here."
          action={props.readOnly ? undefined : <Button size="sm" variant="outline" onPointerDown={(e: PointerEvent) => e.stopPropagation()} onClick={addText}>Add text card</Button>}
        />
      </Show>
      <div class="sr-only" role="status">{said()}</div>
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
      data-color={n().color}
      tabindex="-1"
      role="group"
      aria-roledescription={n().type === "group" ? "group" : "card"}
      aria-label={props.label}
      aria-description={props.described || undefined}
      style={{ left: `${n().x}px`, top: `${n().y}px`, width: `${n().width}px`, height: `${n().height}px`, ...colourStyle(n().color) }}
    >
      <Show when={n().type === "group"} fallback={
        <Show when={props.level === "full"} fallback={<div class="canvas-card-title">{cardTitle(n())}</div>}>
          {props.body ? untrack(() => props.body!(n())) : <CardBody node={n()} />}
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
  const edge = props.canvas.edges.find((e) => e.id === props.id);
  const from = edge && props.canvas.nodes.find((n) => n.id === edge.fromNode);
  const to = edge && props.canvas.nodes.find((n) => n.id === edge.toNode);
  if (!edge || !from || !to) {
    queueMicrotask(() => props.onDone(null));
    return null;
  }
  const spot = labelAt(edgePoints(edge, from, to));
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

// `current` with the deleted nodes and edges back, each node at its old
// place in the drawing order, and nothing else changed.
export function putBack(current: Canvas, before: Canvas, nodes: readonly CanvasNode[], edges: readonly CanvasEdge[]): Canvas {
  const have = new Set(current.nodes.map((n) => n.id));
  const out = [...current.nodes];
  for (const n of nodes) {
    if (have.has(n.id)) continue;
    const prev = before.nodes.findIndex((x) => x.id === n.id);
    // After the nearest node that was below it and is still there.
    let at = 0;
    for (let i = prev - 1; i >= 0; i--) {
      const j = out.findIndex((x) => x.id === before.nodes[i].id);
      if (j >= 0) { at = j + 1; break; }
    }
    out.splice(at, 0, n);
    have.add(n.id);
  }
  const edgeIds = new Set(current.edges.map((e) => e.id));
  const back = edges.filter((e) => !edgeIds.has(e.id) && have.has(e.fromNode) && have.has(e.toNode));
  return { ...current, nodes: out, edges: [...current.edges, ...back] };
}
