// Drag and drop between the workspace's parts, on pointer events. HTML5
// drag events do not reach the page reliably in WebKitGTK (Tauri on Linux),
// so a drag is pointerdown, a move past a small threshold, and pointerup,
// with the element under the pointer found by hit test.

import type { LeafNode } from "./layout";
import { menuTarget } from "./menu_target";
import { nextTask } from "./next_task";
import { listShortcut } from "./shortcuts";
import type { Moving } from "./ui/press";

export type Payload =
  | { type: "widget"; leaf: LeafNode; index: number }
  | { type: "kind"; kind: string }
  | { type: "page"; page_id: string }
  // A folder moving within the page tree; it opens nowhere else.
  | { type: "folder"; page_id: string }
  | { type: "project"; project_id: string }
  | { type: "task"; task_id: string | null; time_id?: string | null | undefined }
  // A calendar event moving to another time on the calendar grid.
  // `starts_at`: which occurrence of a repeating event it is.
  | { type: "event"; event_id: string; starts_at?: string; minutes: number }
  | { type: "tab"; index: number }
  | { type: "routine"; routine_id: string }
  // A card on the Today dashboard, by its place in the saved list.
  | { type: "card"; index: number }
  // A block of a note in the rich editor `view`, by its position there.
  | { type: "block"; view: object; from: number }
  // A route without a tab yet, with the filter a task list opens with.
  | { type: "route"; route: string; filter?: Record<string, unknown> }
  // A text block of an AI answer, by its run and its place in the run's blocks.
  | { type: "answer"; run_id: string; block: number }
  // A record an AI answer listed. Its own type, so a record dragged out of
  // an answer only lands where a copy of it can go (a canvas), never on the
  // calendar or a list that would move the record itself.
  | { type: "record"; kind: "task" | "event" | "note"; id: string; title: string }
  // An item of a saved view's source, moving between its board's columns.
  | { type: "item"; view: string; id: string };

export interface DropHandlers {
  accepts(payload: Payload, e: MouseEvent): boolean;
  over(payload: Payload, e: MouseEvent): void;
  leave(): void;
  drop(payload: Payload, e: MouseEvent): void;
  // The drag has rested on this target for a while (ui/press.ts): a closed
  // folder opens, a tab is switched to.
  rest?(payload: Payload, e: MouseEvent): void;
  // Where a keyboard drag may land on this target, in window coordinates
  // read when called (ui/drag-keys.ts). Without it the keyboard offers a
  // place before each item of the payload's type and after the last, or
  // else the target's centre.
  spots?(payload: Payload): Spot[];
}

export interface Spot {
  x: number;
  y: number;
  // Said by a screen reader and shown beside the dragged item's name.
  label: string;
  // Scrolled into view before the drag points at the spot.
  el?: Element;
}

interface Drag extends Moving {
  source: Element | null;
  ghost: HTMLElement;
  touch: boolean;
  // A drag moved by keys rather than a pointer (ui/drag-keys.ts).
  keys: boolean;
  // Runs once the drag ends, however it ends.
  ended?: () => void;
}

const THRESHOLD = 5;

const targets = new Map<Element, DropHandlers>();
let drag: Drag | null = null;
// A drag just ended: the click the browser fires after it must not open
// the dragged element. After a pointer drag that click comes at the
// pointerup's place, on the nearest element holding both ends of the drag
// (the list or column a card moved within), where it must not add a task
// either. A keyboard drop has no place, so only its element counts.
interface Swallow { el: Element | null; x?: number; y?: number }
let swallow: Swallow | null = null;
const SWALLOW_SLOP = 2;
function swallowClick(at: Swallow) {
  swallow = at;
  nextTask(() => { if (swallow === at) swallow = null; });
}
function swallows(e: MouseEvent) {
  if (!swallow) return false;
  const { el, x, y } = swallow;
  if (el?.contains(e.target as Node)) return true;
  return x !== undefined && y !== undefined && Math.abs(e.clientX - x) <= SWALLOW_SLOP && Math.abs(e.clientY - y) <= SWALLOW_SLOP;
}
// A new press starts a new gesture, whose click is its own.
addEventListener("pointerdown", () => { swallow = null; }, true);

// The hold for fingers and pens, edge scrolling, resting and haptics, kept
// out of the startup bundle. A touch screen loads it at once; elsewhere the
// first drag or touch does, and a touch press before it arrives scrolls.
let kit: typeof import("./ui/press") | undefined;
let loading: Promise<unknown> | undefined;
const loadKit = () => (loading ??= import("./ui/press").then((m) => (kit = m), () => (loading = undefined)));
if (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches) loadKit();
// On the window, after a draggable's own press on the document.
addEventListener("pointerdown", (e) => kit?.holdForMenu(e, menuTarget));
// The pointer events of another finger.
const foreign = (e: Event) => drag?.pointer !== undefined && (e as PointerEvent).pointerId !== drag.pointer;

// The record an element stands for, as the AI bar reads it from a selection.
function refOf(p: Payload) {
  if (p.type === "task" && p.task_id) return `task:${p.task_id}`;
  if (p.type === "page" || p.type === "folder") return `page:${p.page_id}`;
  if (p.type === "project") return `project:${p.project_id}`;
  if (p.type === "event") return `event:${p.event_id}`;
  if (p.type === "record") return `${p.kind === "note" ? "page" : p.kind}:${p.id}`;
  return undefined;
}

// The keyboard drag, kept out of the startup bundle until M is first pressed
// on something draggable.
let keys: Promise<typeof import("./ui/drag-keys")> | undefined;
const loadKeys = () => (keys ??= import("./ui/drag-keys"));

// Attributes for an element that starts a drag of `payload` (a record or
// a function returning one) when the pointer moves while pressed on it. A
// touch holds first (ui/press.ts), unless the element is a drag handle
// (`handle`, or `touch-action: none`). With the element focused, the
// Move shortcut picks it up for the keyboard (WCAG 2.1.1); a handle, which does nothing else
// on Space or Enter, also takes those.
export function draggable(payload: Payload | (() => Payload), label: string | (() => string), handle = false) {
  return {
    get "data-ref"() { return refOf(typeof payload === "function" ? payload() : payload); },
    // Which of a task's several times this is, for the right-click menu.
    get "data-time"() { const p = typeof payload === "function" ? payload() : payload; return p.type === "task" ? p.time_id ?? undefined : undefined; },
    get "data-drag"() { return (typeof payload === "function" ? payload() : payload).type; },
    // No aria-keyshortcuts: it would replace the element's own (Delete on
    // tabs). Move is in the Keyboard shortcuts list.
    "on:keydown": (e: KeyboardEvent) => {
      const el = e.currentTarget as HTMLElement;
      if (drag || e.repeat || e.target !== el) return;
      const move = listShortcut(e) === "move";
      const held = handle && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === " " || e.key === "Enter") ? e.key : null;
      if (!move && !held) return;
      e.preventDefault();
      e.stopPropagation();
      const data = typeof payload === "function" ? payload() : payload;
      const text = typeof label === "function" ? label() : label;
      void loadKeys().then((m) => m.pickUp(data, text, el, held));
    },
    // Routines are not records the AI reads, so they get their own attribute, for the right-click menu.
    get "data-routine"() { const p = typeof payload === "function" ? payload() : payload; return p.type === "routine" ? p.routine_id : undefined; },
    // Links and images start a native drag on their own, which ends the
    // pointer events this drag runs on.
    ondragstart: (e: DragEvent) => e.preventDefault(),
    ontouchstart: (e: TouchEvent) => kit?.blockTouchScroll(e),
    onpointerdown: (e: PointerEvent) => {
      if (e.button !== 0 || e.isPrimary === false || (e.target as Element).closest(".close, input, textarea")) return;
      const el = e.currentTarget as HTMLElement;
      const data = typeof payload === "function" ? payload() : payload;
      const text = typeof label === "function" ? label() : label;
      const finger = e.pointerType === "touch" || e.pointerType === "pen";
      const start = (ev: PointerEvent) => {
        begin(data, text, el, e.pointerId, finger);
        track(ev);
      };
      const win = el.ownerDocument.defaultView!;
      if (finger && !handle && win.getComputedStyle(el).touchAction !== "none") {
        loadKit();
        kit?.press(e, el, { onDragStart: start });
        return;
      }
      const arm = (ev: PointerEvent) => {
        if (ev.pointerId !== e.pointerId || Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < THRESHOLD) return;
        cancel();
        start(ev);
      };
      const lift = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) cancel(); };
      const cancel = () => {
        win.removeEventListener("pointermove", arm);
        win.removeEventListener("pointerup", lift);
        win.removeEventListener("pointercancel", lift);
        win.removeEventListener("contextmenu", cancel);
      };
      win.addEventListener("pointermove", arm);
      win.addEventListener("pointerup", lift);
      win.addEventListener("pointercancel", lift);
      win.addEventListener("contextmenu", cancel);
    }
  };
}

const stopMenu = (e: Event) => { e.preventDefault(); e.stopPropagation(); };

// Registers a drop target: `accepts(payload, e)` says whether the drag may
// land here, `over(payload, e)` draws the preview while it hovers, `leave()`
// clears it and `drop(payload, e)` takes the drag. Returns the unregister.
export function dropTarget(el: Element, handlers: DropHandlers) {
  targets.set(el, handlers);
  return () => { if (targets.get(el) === handlers) targets.delete(el); };
}

// A drop target that the whole drag lands in, marked with the shared
// `drop-into` tint while the drag hovers it. The keyboard lands at its centre.
export function dropInto(el: Element, handlers: Pick<DropHandlers, "accepts" | "drop" | "rest">) {
  return dropTarget(el, {
    ...handlers,
    over: () => el.classList.add("drop-into"),
    leave: () => el.classList.remove("drop-into"),
    spots: () => [centre(el, "")]
  });
}

export function centre(el: Element, label: string): Spot {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, label, el };
}

// The registered targets that accept the current drag, in document order,
// for the keyboard drag. A target whose element left the page is forgotten.
export function keyTargets(): { el: Element; handlers: DropHandlers }[] {
  if (!drag) return [];
  const found: { el: Element; handlers: DropHandlers }[] = [];
  for (const [el, handlers] of targets) {
    if (!el.isConnected) { targets.delete(el); continue; }
    const probe = centre(el, "");
    if (handlers.accepts(drag.payload, new MouseEvent("pointermove", { clientX: probe.x, clientY: probe.y }))) found.push({ el, handlers });
  }
  // Document order, except that a target comes after the ones inside it, so
  // a list's own places come before the edges of the pane around it.
  return found.sort((a, b) => {
    const pos = a.el.compareDocumentPosition(b.el);
    if (pos & Node.DOCUMENT_POSITION_CONTAINED_BY) return 1;
    if (pos & Node.DOCUMENT_POSITION_CONTAINS) return -1;
    return pos & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
  });
}

// The registered target nearest above `el`, itself included.
export function targetOf(el: Element) {
  for (let node: Element | null = el; node; node = node.parentElement) if (targets.has(node)) return node;
  return null;
}

// The keyboard drag points at `spot` on `target` (null: nowhere): the same
// preview and ghost a pointer there would give.
export function pointAt(target: { el: Element; handlers: DropHandlers } | null, spot: Spot | null) {
  if (!drag) return;
  if (drag.target && drag.target.el !== target?.el) drag.target.handlers.leave();
  drag.target = target;
  if (!target || !spot) return;
  const e = new MouseEvent("pointermove", { clientX: spot.x, clientY: spot.y });
  const { ghost, doc } = drag;
  ghost.style.transform = `translate(${ghostAt(spot.x, ghost.offsetWidth, doc.documentElement.clientWidth, false)}px, ${ghostAt(spot.y, ghost.offsetHeight, doc.documentElement.clientHeight, false)}px)`;
  target.handlers.over(drag.payload, e);
}

// Drops the keyboard drag where it points; false when it points nowhere.
export function dropAt(spot: Spot | null) {
  if (!drag) return false;
  const { target, payload, source } = drag;
  const dropped = !!(target && spot);
  if (dropped) target!.handlers.drop(payload, new MouseEvent("pointerup", { clientX: spot!.x, clientY: spot!.y }));
  swallowClick({ el: source });
  end();
  return dropped;
}

export const dragging = () => drag;

// Move up and Move down in a row's menu, the drag's equivalent (WCAG 2.5.7):
// `move(row, by)` gives the move of `row` by one place in `list`, or null
// where it can't go.
type RowMove = (row: Element, by: -1 | 1) => (() => void) | null;
const moves = new WeakMap<Element, RowMove>();
export function rowMoves(list: Element, move: RowMove) {
  moves.set(list, move);
  return () => moves.delete(list);
}
export function rowMove(row: Element, by: -1 | 1) {
  for (let el = row.parentElement; el; el = el.parentElement) if (moves.has(el)) return moves.get(el)!(row, by);
  return null;
}

// Marks where a drag lands among `items` with `mark`: on the item it lands
// before, or with `drop-end` on the last item when it lands after them all.
// `at` null clears the marks.
export function markAt(items: Iterable<Element>, at: number | null, mark = "drop-line") {
  const all = [...items];
  for (const el of all) el.classList.remove(mark, "drop-end");
  const el = at === null ? undefined : all[Math.min(at, all.length - 1)];
  el?.classList.add(mark);
  if (el && at! >= all.length) el.classList.add("drop-end");
}

// `touch`: a finger or a pen, whose ghost goes above the finger. A source
// with `data-lift` (a list row) sets `--drag-gap` to its height for the gap
// a list opens where it will land, and on touch follows the finger itself.
// `keys`: moved by the keyboard, so the pointer's moves don't steer it and
// any press ends it with nothing moved.
export function begin(payload: Payload, label = "", source: Element | null = null, pointer?: number, touch = false, keys = false) {
  if (drag) end();
  const doc = source?.ownerDocument || document;
  const ghost = doc.createElement("div");
  ghost.className = "drag-ghost";
  ghost.textContent = label;
  doc.body.append(ghost);
  drag = { payload, source, ghost, target: null, doc, pointer, touch, keys };
  doc.documentElement.classList.add("layout-drag", `drag-${payload.type}`);
  const row = source instanceof HTMLElement && source.dataset.lift !== undefined ? source : null;
  if (row) doc.documentElement.style.setProperty("--drag-gap", `${row.offsetHeight}px`);
  if (row && touch && kit) {
    kit.lift(drag, row);
    ghost.hidden = true;
  } else source?.classList.add("drag-source");
  const win = doc.defaultView!;
  if (keys) {
    win.addEventListener("pointerdown", end);
    win.addEventListener("contextmenu", stopMenu, true);
    return;
  }
  win.addEventListener("pointermove", track);
  win.addEventListener("pointerup", finish);
  win.addEventListener("pointercancel", abort);
  win.addEventListener("pointerdown", abort);
  win.addEventListener("keydown", escape, true);
  win.addEventListener("contextmenu", stopMenu, true);
  if (touch) kit?.holdScroll(true);
  loadKit();
}

// The pointer is still down, so the click after its release is swallowed too.
function escape(e: KeyboardEvent) {
  if (e.key !== "Escape" || !drag) return;
  e.preventDefault();
  e.stopPropagation();
  const { doc, source } = drag;
  const win = doc.defaultView!;
  const up = (ev: PointerEvent) => {
    win.removeEventListener("pointerup", up, true);
    win.removeEventListener("pointercancel", up, true);
    if (ev.type === "pointerup") swallowClick({ el: source, x: ev.clientX, y: ev.clientY });
  };
  win.addEventListener("pointerup", up, true);
  win.addEventListener("pointercancel", up, true);
  end();
}

// A system gesture on the drag's pointer, or a second finger, puts it back.
function abort(e: Event) {
  if (e.type === "pointerdown" ? foreign(e) : !foreign(e)) end();
}

// The registered target under the pointer, the innermost first.
function targetAt(e: MouseEvent) {
  const doc = drag!.doc;
  const stack: Element[] = [...(doc.elementsFromPoint?.(e.clientX, e.clientY) || [])];
  // Without layout (tests) the event's own target stands in for the hit test.
  if (e.target instanceof Element && !stack.includes(e.target)) stack.push(e.target);
  for (const el of stack) {
    for (let node: Element | null = el; node; node = node.parentElement) {
      const handlers = targets.get(node);
      if (handlers && handlers.accepts(drag!.payload, e)) return { el: node, handlers };
    }
  }
  return null;
}

// The ghost sits below and right of a mouse pointer, and above and left of
// a finger, which would hide it. Near the window's edge it moves to the
// pointer's other side so the label stays on screen.
const GHOST_OFFSET = 12;
const GHOST_TOUCH = 24;
const GHOST_MARGIN = 4;
function ghostAt(pointer: number, size: number, view: number, touch: boolean) {
  const gap = touch ? GHOST_TOUCH : GHOST_OFFSET;
  const after = pointer + gap;
  const before = pointer - gap - size;
  const fitsAfter = !view || after + size <= view - GHOST_MARGIN;
  if (touch ? before < GHOST_MARGIN && fitsAfter : fitsAfter) return after;
  return Math.max(GHOST_MARGIN, Math.min(before, view - GHOST_MARGIN - size));
}

export function track(e: MouseEvent) {
  if (!drag || foreign(e)) return;
  const { ghost, doc, touch } = drag;
  ghost.style.transform = `translate(${ghostAt(e.clientX, ghost.offsetWidth, doc.documentElement.clientWidth, touch)}px, ${ghostAt(e.clientY, ghost.offsetHeight, doc.documentElement.clientHeight, touch)}px)`;
  const next = targetAt(e);
  const changed = drag.target?.el !== next?.el;
  if (drag.target && changed) drag.target.handlers.leave();
  drag.target = next;
  next?.handlers.over(drag.payload, e);
  const d = drag;
  kit?.moved(d, e, changed, track, () => drag === d);
}

function finish(e: MouseEvent) {
  if (!drag || foreign(e)) return;
  const { target, payload, source, touch } = drag;
  swallowClick({ el: source, x: e.clientX, y: e.clientY });
  if (target) {
    target.handlers.drop(payload, e);
    if (touch) kit?.bump();
  }
  end();
}

export function end() {
  if (!drag) return;
  const { doc, ghost, source, target } = drag;
  const win = doc.defaultView!;
  kit?.stopped(drag);
  win.removeEventListener("pointermove", track);
  win.removeEventListener("pointerup", finish);
  win.removeEventListener("pointercancel", abort);
  win.removeEventListener("pointerdown", abort);
  win.removeEventListener("pointerdown", end);
  win.removeEventListener("keydown", escape, true);
  win.removeEventListener("contextmenu", stopMenu, true);
  target?.handlers.leave();
  ghost.remove();
  source?.classList.remove("drag-source");
  doc.documentElement.style.removeProperty("--drag-gap");
  doc.documentElement.className = doc.documentElement.className.replace(/\blayout-drag\b|\bdrag-\w+/g, "").trim();
  const { ended } = drag;
  drag = null;
  ended?.();
}

document.addEventListener("click", (e) => {
  if (swallows(e)) { e.stopPropagation(); e.preventDefault(); }
  swallow = null;
}, true);
