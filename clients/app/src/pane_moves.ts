// Moving the workspace's panes with a drag that shows the result first.
// Loaded once a wide window has a second pane (screens/workspace.tsx).
import { dragging, dropTarget, end, markAt, type DropHandlers, type Payload } from "./dnd";
import { keep, leaves, moveWidget, type Layout, type LayoutNode, type LeafNode, type MainNode, type Side, type Target, type Widget } from "./layout";
import "./pane_moves.css";

// A length along the workspace: a share of it plus a number of gaps.
export type Length = [share: number, gaps: number];
export interface Rect { x: Length; y: Length; w: Length; h: Length }
interface Px { x: number; y: number; w: number; h: number }
type WidgetDrag = Extract<Payload, { type: "widget" }>;
type Pane = LeafNode | MainNode;

export interface Workspace {
  // The box that holds the panes and the dividers.
  tiles: HTMLElement;
  layout: () => Layout;
  // A pane is shown full screen, or one at a time.
  covered: () => boolean;
  rects: () => Map<LayoutNode, Rect>;
  style: (r: Rect | undefined) => Record<string, string>;
  paneEl: (node: LayoutNode) => HTMLElement | undefined;
  order: () => LayoutNode[];
  // The main view's tab strip, where a pane with a screen becomes a tab.
  strip: () => DropHandlers;
  // While held, neither a save nor a sync touches the layout.
  hold: (on: boolean) => void;
  move: (p: WidgetDrag, target: Target) => void;
}

// How far the pointer goes before the panes move again, and how near the
// workspace's edge it takes the whole edge.
const MOVED = 16;
// Past the edge by this much the drag points nowhere.
const OUTSIDE = 24;
const SLIDE_MS = 200;

// Where a drag points: a side of a pane or of the whole workspace, a place in
// a pane's tab row, or the main view's tab strip.
type Place = { node: LayoutNode; side: Side } | { leaf: LeafNode; at: number } | "strip";
interface Drag {
  leaf: LeafNode;
  only: boolean;
  // The panes as they were at the press. Places are read from these, so panes
  // that move aside don't change the answer.
  panes: { node: Pane; el: HTMLElement; box: Px; head: number; tabs: number[] }[];
  left: number;
  top: number;
  w: number;
  h: number;
  x: number;
  y: number;
  // The pointer has been away from the edges, so one is meant when reached.
  armed: boolean;
  to: Place | null;
  spots?: Map<string, Place>;
}

export function paneMoves(ws: Workspace) {
  const { tiles } = ws;
  let drag: Drag | null = null;
  let sliding: ReturnType<typeof setTimeout> | undefined;
  const gap = document.createElement("div");
  gap.className = "pane-gap";

  // Without a size (hidden, or a test) the panes' own drop targets decide.
  const on = () => tiles.clientWidth > 0 && !ws.covered() && !dragging()?.keys;

  function metrics() {
    const g = parseFloat(getComputedStyle(tiles).getPropertyValue("--split-gap")) || 0;
    const across = ([share, gaps]: Length) => share * tiles.clientWidth + gaps * g;
    const down = ([share, gaps]: Length) => share * tiles.clientHeight + gaps * g;
    return (r: Rect): Px => ({ x: across(r.x), y: down(r.y), w: across(r.w), h: down(r.h) });
  }

  // Panes slide from `slide` until just after `settle`, and at no other time:
  // a window or a divider that moves takes them along at once.
  function slide() {
    clearTimeout(sliding);
    tiles.classList.add("pane-slide");
  }
  function settle() {
    clearTimeout(sliding);
    sliding = setTimeout(() => tiles.classList.remove("pane-slide"), SLIDE_MS);
  }

  // Where an element goes for now, in properties of its own (pane_moves.css):
  // the workspace sets a pane's own rectangle again with each store change.
  function put(el: HTMLElement, r?: Rect) {
    const style = ws.style(r);
    for (const k of ["x", "y", "w", "h"]) {
      if (r) el.style.setProperty(`--to-${k}`, style[`--${k}`]);
      else el.style.removeProperty(`--to-${k}`);
    }
  }

  function start(p: WidgetDrag): Drag {
    const rects = ws.rects(), px = metrics();
    const box = tiles.getBoundingClientRect();
    const panes = ws.order().flatMap((node) => {
      const el = ws.paneEl(node), rect = rects.get(node);
      if (!el || !rect || node.type === "split") return [];
      const head = el.querySelector<HTMLElement>(":scope > .leaf-head, :scope > .tabs");
      const tabs = [...head?.querySelectorAll(".wtab") ?? []].map((t) => { const r = t.getBoundingClientRect(); return r.left + r.width / 2 - box.left; });
      return [{ node, el, box: px(rect), head: head?.offsetHeight ?? 0, tabs }];
    });
    ws.hold(true);
    tiles.classList.add("pane-drag");
    window.addEventListener("resize", end);
    slide();
    return { leaf: p.leaf, only: p.leaf.widgets.length === 1, panes, left: box.left, top: box.top, w: box.width, h: box.height, x: -MOVED, y: -MOVED, armed: false, to: null };
  }

  const target = (to: Exclude<Place, "strip">): Target => ("side" in to ? to : { leaf: to.leaf, at: to.at });

  // The layout with the dragged widget at `to`: where every pane goes, or null
  // when that changes nothing.
  function tried(p: WidgetDrag, to: Exclude<Place, "strip">) {
    const layout = ws.layout(), widget = p.leaf.widgets[p.index];
    const back = keep(layout.root), was = shape(layout.root);
    moveWidget(layout, p.leaf, p.index, target(to));
    const now = shape(layout.root), rects = ws.rects();
    const at = leaves(layout).find((n) => n.type === "leaf" && n.widgets.includes(widget));
    layout.root = back();
    return now === was || !at ? null : { shape: now, rects, at };
  }

  // Which widgets are where, without the sizes.
  const ids = new WeakMap<Widget, number>();
  let last = 0;
  function shape(node: LayoutNode): string {
    if (node.type === "main") return "main";
    if (node.type === "split") return `${node.dir}(${node.children.map(shape).join()})`;
    return `[${node.widgets.map((w) => { if (!ids.has(w)) ids.set(w, ++last); return ids.get(w); }).join()}]`;
  }

  function placeAt(p: WidgetDrag, e: MouseEvent): Place | null {
    const d = drag!;
    let x = e.clientX - d.left, y = e.clientY - d.top;
    const edges = [x, d.w - x, y, d.h - y], nearest = Math.min(...edges);
    if (nearest < -OUTSIDE) return null;
    if (nearest >= MOVED) d.armed = true;
    else if (d.armed) return { node: ws.layout().root, side: SIDES[edges.indexOf(nearest)] };
    x = Math.max(0, Math.min(d.w - 1, x));
    y = Math.max(0, Math.min(d.h - 1, y));
    // The pane under the pointer, or the nearest across a gap.
    const away = ({ box: b }: Drag["panes"][number]) => Math.hypot(Math.max(b.x - x, x - b.x - b.w, 0), Math.max(b.y - y, y - b.y - b.h, 0));
    const pane = d.panes.reduce((a, b) => (away(b) < away(a) ? b : a));
    const { node, box: b } = pane;
    if (y < b.y + pane.head) {
      if (node.type === "main") { if (ws.strip().accepts(p, e)) return "strip"; }
      else if (node !== d.leaf || !d.only) {
        const at = node.widgets.length > 1 || node === d.leaf ? pane.tabs.findIndex((middle) => x < middle) : x < b.x + b.w / 2 ? 0 : 1;
        return { leaf: node, at: at < 0 ? node.widgets.length : at };
      }
    }
    if (node === d.leaf && d.only) return null;
    const part = [(x - b.x) / b.w, 1 - (x - b.x) / b.w, (y - b.y) / b.h, 1 - (y - b.y) / b.h];
    return { node, side: SIDES[part.indexOf(Math.min(...part))] };
  }

  const same = (a: Place | null, b: Place | null) => a === b || (!!a && !!b && a !== "strip" && b !== "strip" && ("side" in a ? "side" in b && a.node === b.node && a.side === b.side : "at" in b && a.leaf === b.leaf && a.at === b.at));

  // Shows where the drag points; null puts the panes back.
  function point(p: WidgetDrag, to: Place | null, e?: MouseEvent) {
    const d = drag!;
    if (d.to === "strip" && to !== "strip") ws.strip().leave();
    const next = to && to !== "strip" ? tried(p, to) : null;
    const moves = next && "side" in (to as object) ? next : null;
    d.to = next || to === "strip" ? to : null;
    for (const { node, el } of d.panes) {
      put(el, moves?.rects.get(node));
      const own = node === d.leaf && d.only;
      el.classList.toggle("pane-gap", !!moves && own);
      el.classList.toggle("pane-home", !moves && own);
      const head = el.querySelector(":scope > .leaf-head");
      const into = !!d.to && !moves && d.to !== "strip" && "leaf" in d.to && d.to.leaf === node;
      head?.classList.toggle("drop-active", into);
      if (head) markAt(head.querySelectorAll(".wtab"), into ? (d.to as { at: number }).at : null);
    }
    if (moves && !d.only) {
      put(gap, moves.rects.get(moves.at));
      tiles.append(gap);
    } else gap.remove();
    if (d.to === "strip" && e) ws.strip().over(p, e);
  }

  // `then` runs with the panes back in place and the layout still held.
  function leave(then?: () => void) {
    if (!drag) return;
    const d = drag;
    if (d.to === "strip") ws.strip().leave();
    for (const { el } of d.panes) {
      put(el);
      el.classList.remove("pane-gap", "pane-home");
      const head = el.querySelector(":scope > .leaf-head");
      head?.classList.remove("drop-active");
      if (head) markAt(head.querySelectorAll(".wtab"), null);
    }
    gap.remove();
    drag = null;
    tiles.classList.remove("pane-drag");
    window.removeEventListener("resize", end);
    then?.();
    settle();
    ws.hold(false);
  }

  // On the document, since a drag thrown at the window's edge still means the
  // workspace's edge.
  const root = document.documentElement;
  const stop = dropTarget(root, {
    accepts: (p) => p.type === "widget" && on() && leaves(ws.layout()).includes(p.leaf),
    over(p, e) {
      if (p.type !== "widget") return;
      const d = (drag ??= start(p));
      const to = placeAt(p, e);
      if (to === "strip" && d.to === "strip") return ws.strip().over(p, e);
      if (same(to, d.to) || Math.hypot(e.clientX - d.x, e.clientY - d.y) < MOVED) return;
      d.x = e.clientX;
      d.y = e.clientY;
      point(p, to, e);
    },
    leave: () => leave(),
    drop(p, e) {
      if (p.type !== "widget" || !drag) return;
      const { to } = drag;
      leave(() => {
        if (to === "strip") ws.strip().drop(p, e);
        else if (to) ws.move(p, target(to));
      });
    }
  });

  return {
    on,
    dispose() {
      if (drag) end();
      clearTimeout(sliding);
      stop();
    }
  };
}

const SIDES: Side[] = ["left", "right", "top", "bottom"];
