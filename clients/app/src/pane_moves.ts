// Moving the workspace's panes with a drag that shows the result first, and
// moving the dividers between them.
// Loaded once a wide window has a second pane (screens/workspace.tsx).
import { dragging, dropTarget, end, markAt, type DropHandlers, type Payload, type Spot } from "./dnd";
import { keep, leaves, least, moveWidget, type LayoutNode, type LeafNode, type MainNode, type Side, type SplitNode, type Target, type Widget } from "./layout";
import { paneUndo, type Before, type Panes } from "./pane_undo";
import { paneTabs, type TabHost } from "./pane_tabs";
import { say } from "./ui/drag-keys";
import "./pane_moves.css";

// A length along the workspace: a share of it plus a number of gaps.
export type Length = [share: number, gaps: number];
export interface Rect { x: Length; y: Length; w: Length; h: Length }
interface Px { x: number; y: number; w: number; h: number }
// The divider after child `a` of a split.
interface Divider { split: SplitNode; a: number }
type WidgetDrag = Extract<Payload, { type: "widget" }>;
type Pane = LeafNode | MainNode;

export interface Workspace extends Panes, TabHost {
  // The box that holds the panes and the dividers.
  tiles: HTMLElement;
  // Its size and the gap between panes, in pixels.
  room: () => { width: number; height: number; gap: number };
  // In the order of their elements.
  dividers: () => Divider[];
  // Draws the panes again after a split's sizes changed.
  resized: () => void;
  save: () => void;
  // The pane shown full screen.
  full: () => LayoutNode | null;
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
// A divider takes a stop this near, and one in line is this near.
const SNAP = 8;
const IN_LINE = 2;
const THRESHOLD = 3;
const STOPS: [number, string][] = [[1 / 2, "1/2"], [1 / 3, "1/3"], [2 / 3, "2/3"]];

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
  // The keyboard's places, by the point each stands for.
  spots?: Map<string, Place>;
}

export function paneMoves(ws: Workspace) {
  const { tiles } = ws;
  const undo = paneUndo(ws);
  const tabs = paneTabs(ws);
  let drag: Drag | null = null;
  let sliding: ReturnType<typeof setTimeout> | undefined;
  const gap = document.createElement("div");
  gap.className = "pane-gap";

  // Without a size (hidden, or a test) the panes' own drop targets decide.
  const on = () => tiles.clientWidth > 0 && !ws.full() && !ws.narrow();

  function metrics() {
    const { gap: g } = ws.room();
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
    window.addEventListener("keydown", quiet, true);
    slide();
    return { leaf: p.leaf, only: p.leaf.widgets.length === 1, panes, left: box.left, top: box.top, w: box.width, h: box.height, x: -MOVED, y: -MOVED, armed: false, to: null };
  }

  // While a pointer holds a pane no key does anything but Escape (dnd.ts). The
  // keyboard's own drag (ui/drag-keys.ts) hears its keys first.
  function quiet(e: KeyboardEvent) {
    if (e.key === "Escape" || dragging()?.keys) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  const target = (to: Exclude<Place, "strip">): Target => ("side" in to ? to : { leaf: to.leaf, at: to.at });

  // The layout with the dragged widget at `to`: where every pane goes, or null
  // when that changes nothing or, unless `roomless`, there is no room for it.
  function tried(p: WidgetDrag, to: Exclude<Place, "strip">, roomless = false) {
    const layout = ws.layout(), widget = p.leaf.widgets[p.index];
    const need = (axis: 0 | 1, gap: number) => least(layout.root, axis, gap);
    const back = keep(layout.root), was = shape(layout.root), before = [need(0, ws.room().gap), need(1, ws.room().gap)];
    moveWidget(layout, p.leaf, p.index, target(to));
    const now = shape(layout.root), rects = ws.rects();
    // A move may not leave less room than the panes have now.
    const { width, height, gap } = ws.room();
    const fits = need(0, gap) <= Math.max(width, before[0]) && need(1, gap) <= Math.max(height, before[1]);
    const at = leaves(layout).find((n) => n.type === "leaf" && n.widgets.includes(widget));
    layout.root = back();
    return now === was || !at || !(fits || roomless) ? null : { shape: now, rects, at };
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

  // The keyboard's places (ui/drag-keys.ts): each side of each pane, then the
  // tab rows, without those that come to the same layout.
  let spots = new Map<string, Place>();
  const pointKey = (x: number, y: number) => `${Math.round(x)},${Math.round(y)}`;
  const nameOf = (node: LayoutNode) => ws.paneEl(node)?.getAttribute("aria-label") || "this pane";
  function spotsOf(p: WidgetDrag): Spot[] {
    const rects = ws.rects(), px = metrics(), box = tiles.getBoundingClientRect();
    const order = ws.order().filter((n): n is Pane => n.type !== "split"), found: Spot[] = [], seen = new Set<string>();
    spots = new Map();
    const add = (to: Place, x: number, y: number, label: string) => {
      const spot = { x: Math.round(box.left + x), y: Math.round(box.top + y), label };
      spots.set(pointKey(spot.x, spot.y), to);
      found.push(spot);
    };
    for (const node of order) {
      const b = px(rects.get(node)!);
      const at: Record<Side, [number, number, string]> = { left: [0.25, 0.5, "Left of"], right: [0.75, 0.5, "Right of"], top: [0.5, 0.25, "Above"], bottom: [0.5, 0.75, "Below"] };
      for (const side of SIDES) {
        const next = tried(p, { node, side });
        if (!next || seen.has(next.shape)) continue;
        seen.add(next.shape);
        const [x, y, words] = at[side];
        add({ node, side }, b.x + b.w * x, b.y + b.h * y, `${words} ${nameOf(node)}`);
      }
    }
    for (const node of order) {
      const b = px(rects.get(node)!);
      const to = node.type === "main" ? "strip" as const : { leaf: node, at: node.widgets.length };
      if (to === "strip" ? ws.strip().accepts(p, new MouseEvent("pointermove")) : node !== p.leaf) add(to, b.x + b.w / 2, b.y + 1, `In the tabs of ${nameOf(node)}`);
    }
    return found;
  }

  // Shows where the drag points and answers where that is; null puts the
  // panes back.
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
    if (moves) return metrics()(moves.rects.get(moves.at)!);
    const into = d.panes.find(({ node }) => d.to && (d.to === "strip" ? node.type === "main" : "leaf" in d.to && d.to.leaf === node));
    return into && { ...into.box, h: into.head * 3 };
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
    window.removeEventListener("keydown", quiet, true);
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
      if (dragging()?.keys) d.spots ??= spots;
      if (d.spots) {
        const at = point(p, d.spots.get(pointKey(e.clientX, e.clientY)) ?? null, e);
        // The label stands in the middle of the gap.
        const ghost = dragging()?.ghost;
        if (at && ghost) ghost.style.transform = `translate(${d.left + at.x + at.w / 2}px, ${d.top + at.y + at.h / 2}px) translate(-50%, -50%)`;
        return;
      }
      const to = placeAt(p, e);
      if (to === "strip" && d.to === "strip") return ws.strip().over(p, e);
      if (same(to, d.to) || Math.hypot(e.clientX - d.x, e.clientY - d.y) < MOVED) return;
      d.x = e.clientX;
      d.y = e.clientY;
      point(p, to, e);
    },
    spots: (p) => (p.type === "widget" ? spotsOf(p) : []),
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

  // The dividers as they are drawn: where each is along its split, and how far
  // the panes beside it let it go.
  interface Line extends Divider { el: HTMLElement; row: boolean; px: number[]; from: number; length: number; at: number; low: number; high: number }
  function lines(): Line[] {
    const rects = ws.rects(), px = metrics(), { gap: g } = ws.room();
    const els = tiles.querySelectorAll<HTMLElement>(":scope > .divider");
    return ws.dividers().map(({ split, a }, i) => {
      const row = split.dir === "row", axis = row ? 0 : 1;
      const box = px(rects.get(split)!), boxes = split.children.map((c) => px(rects.get(c)!));
      const each = boxes.map((b) => (row ? b.w : b.h));
      const at = (row ? boxes[a].x : boxes[a].y) + each[a] + g / 2;
      return {
        split, a, el: els[i], row, px: each, from: row ? box.x : box.y, length: row ? box.w : box.h, at,
        low: at - each[a] + least(split.children[a], axis, g), high: at + each[a + 1] - least(split.children[a + 1], axis, g)
      };
    });
  }
  const inLine = (all: Line[], one: Line) => all.filter((l) => l.row === one.row && Math.abs(l.at - one.at) < IN_LINE);
  const lineOf = (all: Line[], d: Divider) => all.find((l) => l.split === d.split && l.a === d.a);

  // Moves the lines of `set`, all at one place, to `at` as far as they go.
  function shift(set: Line[], at: number) {
    const low = Math.max(...set.map((l) => l.low)), high = Math.min(...set.map((l) => l.high));
    if (low > high) return;
    const to = Math.max(low, Math.min(high, at));
    for (const { split, a, px, at: was } of set) {
      if (split.children.length !== px.length) continue;
      const next = [...px];
      next[a] += to - was;
      next[a + 1] -= to - was;
      const total = next.reduce((x, y) => x + y, 0);
      split.sizes = next.map((n) => n / total);
    }
  }
  const reach = (set: Line[], at: number) => set.every((l) => at >= l.low && at <= l.high);

  // Marks the dividers that move together, and names the stop one is at.
  function light(set: Line[], stop = "") {
    tiles.querySelectorAll(":scope > .divider").forEach((el) => {
      const i = set.findIndex((l) => l.el === el);
      el.classList.toggle("dragging", i >= 0);
      el.classList.toggle("snap", i >= 0 && !!stop);
      el.replaceChildren(...(i === 0 && stop ? [Object.assign(document.createElement("span"), { textContent: stop })] : []));
    });
  }

  // Where the panes' shares are, to tell whether a drag changed any.
  const shares = (node: LayoutNode): string => (node.type === "split" ? `${node.sizes.map((s) => s.toFixed(5)).join()}(${node.children.map(shares).join()})` : "");

  // The end of a drag of a divider, while there is one.
  let release: ((keepIt: boolean) => void) | undefined;
  function press(e: PointerEvent, divider: Divider) {
    if (e.button || e.isPrimary === false || release || drag) return;
    const layout = ws.layout(), all = lines(), line = lineOf(all, divider);
    if (!line) return;
    const before = ws.before(), was = shares(layout.root);
    // Only the sizes go back: a pane can be added or closed meanwhile, such as
    // by a command, and stays so.
    const sizes = all.map(({ split }) => ({ split, was: [...split.sizes] }));
    const back = () => { for (const { split, was } of sizes) if (split.children.length === was.length) split.sizes = [...was]; };
    const start = line.row ? e.clientX : e.clientY;
    let pointer = start, alone = e.shiftKey, going = false;
    const together = inLine(all, line);
    ws.hold(true);
    tiles.classList.add(line.row ? "resize-v" : "resize-h");
    line.el.setPointerCapture?.(e.pointerId);
    light(alone ? [line] : together);

    const draw = () => {
      if (!going) return;
      const set = alone ? [line] : together;
      let at = line.at + pointer - start, name = "";
      const near = STOPS.map(([part, text]) => ({ text, at: line.from + line.length * part })).filter((s) => Math.abs(s.at - at) <= SNAP && reach(set, s.at));
      if (!alone && near.length) ({ at, text: name } = near.reduce((a, b) => (Math.abs(b.at - at) < Math.abs(a.at - at) ? b : a)));
      back();
      shift(set, at);
      ws.resized();
      light(set, name);
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      pointer = line.row ? ev.clientX : ev.clientY;
      alone = ev.shiftKey;
      going ||= Math.abs(pointer - start) >= THRESHOLD;
      draw();
    };
    // No key but these does anything while the divider is held.
    const key = (ev: KeyboardEvent) => {
      if (ev.key === "Shift") {
        alone = ev.type === "keydown";
        draw();
      } else if (ev.type === "keydown") {
        ev.preventDefault();
        ev.stopImmediatePropagation();
        if (ev.key === "Escape") release?.(false);
      }
    };
    const up = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) release?.(ev.type === "pointerup"); };
    const cancel = () => release?.(false);
    // On the window, so the drag still ends if the divider leaves the page and
    // takes its pointer capture with it.
    const on: [string, (e: never) => void][] = [["pointermove", move], ["pointerup", up], ["pointercancel", up], ["keydown", key], ["keyup", key], ["blur", cancel], ["resize", cancel]];
    for (const [type, f] of on) window.addEventListener(type, f as EventListener, true);
    release = (keepIt) => {
      release = undefined;
      for (const [type, f] of on) window.removeEventListener(type, f as EventListener, true);
      tiles.classList.remove("resize-v", "resize-h");
      light([]);
      if (!keepIt || !going) back();
      ws.resized();
      // Another workspace may have opened meanwhile.
      if (ws.layout() === layout && shares(layout.root) !== was) done(before);
      ws.hold(false);
    };
  }

  function done(was: Before, keys = false) {
    ws.save();
    undo.record("Panes resized", was, { keys });
  }

  // The divider an event is on.
  function lineAt(e: Event) {
    const el = (e.target as Element).closest(".tiles > .divider");
    const all = el ? lines() : [], line = all.find((l) => l.el === el);
    return line && { line, together: inLine(all, line) };
  }
  let lit = false;
  function over(e: Event) {
    if (release || drag) return;
    const on = e.type === "pointerover" ? lineAt(e)?.together : undefined;
    if (on || lit) light(on ?? []);
    lit = !!on;
  }
  // Both sides of the divider the same size.
  function even(e: MouseEvent) {
    const at = lineAt(e);
    if (!at) return;
    const before = ws.before(), was = shares(ws.layout().root);
    for (const { split, a, px } of e.shiftKey ? [at.line] : at.together) {
      const next = [...px], total = px.reduce((x, y) => x + y, 0);
      next[a] = next[a + 1] = (px[a] + px[a + 1]) / 2;
      split.sizes = next.map((n) => n / total);
    }
    if (shares(ws.layout().root) === was) return;
    ws.resized();
    done(before);
  }
  function keys(e: KeyboardEvent) {
    const at = lineAt(e);
    if (!at || release) return;
    const { line, together } = at;
    const way = ({ [line.row ? "ArrowLeft" : "ArrowUp"]: -1, [line.row ? "ArrowRight" : "ArrowDown"]: 1 } as Record<string, number>)[e.key];
    if (!way || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    const before = ws.before(), was = shares(ws.layout().root);
    // By 5%, stopping at a half and the thirds; with Shift by 1%, and alone.
    let by = line.length * (e.shiftKey ? 0.01 : 0.05);
    if (!e.shiftKey) for (const [part] of STOPS) {
      const far = (line.from + line.length * part - line.at) * way;
      if (far > 0.5 && far < by) by = far;
    }
    shift(e.shiftKey ? [line] : together, line.at + way * by);
    if (shares(ws.layout().root) === was) return;
    ws.resized();
    done(before, true);
    describe(e);
  }
  // What a screen reader says of the divider with the focus.
  function describe(e: Event) {
    const at = lineAt(e);
    if (!at) return;
    const { split, a, px, el } = at.line, part = Math.round((px[a] / (px[a] + px[a + 1])) * 100);
    const name = (node: LayoutNode): string => (node.type === "split" ? node.children.map(name).join(" and ") : nameOf(node));
    el.setAttribute("aria-valuetext", `${name(split.children[a])} ${part}%, ${name(split.children[a + 1])} ${100 - part}%`);
  }
  const heard: [string, (e: never) => void][] = [["pointerover", over], ["pointerleave", over], ["dblclick", even], ["keydown", keys], ["focusin", describe]];
  for (const [type, f] of heard) tiles.addEventListener(type, f as EventListener);

  // Arrow keys on a widget's title walk the titles; with Shift they dock the
  // widget to that edge of the workspace, as a pane of its own.
  function titleKeys(e: KeyboardEvent, leaf: LeafNode, index: number) {
    const side = ({ ArrowLeft: "left", ArrowRight: "right", ArrowUp: "top", ArrowDown: "bottom" } as Record<string, Side>)[e.key];
    if (!side || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    const title = e.currentTarget as HTMLElement;
    if (!e.shiftKey) {
      const titles = ws.order().flatMap((n) => [...(ws.paneEl(n)?.querySelectorAll<HTMLElement>(".wtab") ?? [])]);
      titles[(titles.indexOf(title) + (side === "top" || side === "left" ? -1 : 1) + titles.length) % titles.length]?.focus();
      return;
    }
    const p = { type: "widget" as const, leaf, index }, to = { node: ws.layout().root, side }, widget = leaf.widgets[index];
    if (on() && !tried(p, to)) return say(tried(p, to, true) ? `No room at the ${side} edge.` : `${nameOf(leaf)} is already at the ${side} edge.`);
    slide();
    ws.move(p, to);
    settle();
    const now = leaves(ws.layout()).find((n) => n.type === "leaf" && n.widgets.includes(widget));
    if (now) ws.paneEl(now)?.querySelector<HTMLElement>('.wtab[aria-selected="true"]')?.focus();
  }

  // F6 and Shift+F6 move focus to the next or previous pane on screen.
  function nextPane(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey || ws.narrow()) return false;
    const order = ws.order().map(ws.paneEl).filter((p) => !!p);
    if (order.length < 2) return false;
    e.preventDefault();
    const at = order.findIndex((p) => p.contains(document.activeElement));
    const next = order[at < 0 ? (e.shiftKey ? order.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + order.length) % order.length];
    next.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
    return true;
  }

  return {
    on,
    press,
    nextPane,
    titleKeys,
    record: undo.record,
    scrollBack: tabs.scrollBack,
    unload: tabs.unload,
    adopt: tabs.adopt,
    dispose() {
      if (drag) end();
      release?.(false);
      undo.dispose();
      tabs.dispose();
      for (const [type, f] of heard) tiles.removeEventListener(type, f as EventListener);
      clearTimeout(sliding);
      stop();
    }
  };
}

const SIDES: Side[] = ["left", "right", "top", "bottom"];
