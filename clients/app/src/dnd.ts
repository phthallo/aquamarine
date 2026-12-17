// Drag and drop between the workspace's parts, on pointer events. HTML5
// drag events do not reach the page reliably in WebKitGTK (Tauri on Linux),
// so a drag is pointerdown, a move past a small threshold, and pointerup,
// with the element under the pointer found by hit test.

import type { LeafNode } from "./layout";
import { menuTarget } from "./menu_target";
import { nextTask } from "./next_task";
import type { Moving } from "./ui/press";

export type Payload =
  | { type: "widget"; leaf: LeafNode; index: number }
  | { type: "kind"; kind: string }
  | { type: "page"; page_id: string }
  // A folder moving within the page tree; it opens nowhere else.
  | { type: "folder"; page_id: string }
  | { type: "project"; project_id: string }
  | { type: "task"; task_id: string | null }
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
  | { type: "record"; kind: "task" | "event" | "note"; id: string; title: string };

export interface DropHandlers {
  accepts(payload: Payload, e: MouseEvent): boolean;
  over(payload: Payload, e: MouseEvent): void;
  leave(): void;
  drop(payload: Payload, e: MouseEvent): void;
  // The drag has rested on this target for a while (ui/press.ts): a closed
  // folder opens, a tab is switched to.
  rest?(payload: Payload, e: MouseEvent): void;
}

interface Drag extends Moving {
  source: Element | null;
  ghost: HTMLElement;
  touch: boolean;
}

const THRESHOLD = 5;

const targets = new WeakMap<Element, DropHandlers>();
let drag: Drag | null = null;
// The element a drag just started from: the click the browser fires on it
// after pointerup must not open or activate it.
let swallow: Element | null = null;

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

// Attributes for an element that starts a drag of `payload` (a record or
// a function returning one) when the pointer moves while pressed on it. A
// touch holds first (ui/press.ts), unless the element is a drag handle
// (`handle`, or `touch-action: none`).
export function draggable(payload: Payload | (() => Payload), label: string | (() => string), handle = false) {
  return {
    get "data-ref"() { return refOf(typeof payload === "function" ? payload() : payload); },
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
  return () => targets.delete(el);
}

// A drop target that the whole drag lands in, marked with the shared
// `drop-into` tint while the drag hovers it.
export function dropInto(el: Element, handlers: Pick<DropHandlers, "accepts" | "drop" | "rest">) {
  return dropTarget(el, {
    ...handlers,
    over: () => el.classList.add("drop-into"),
    leave: () => el.classList.remove("drop-into")
  });
}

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
export function begin(payload: Payload, label = "", source: Element | null = null, pointer?: number, touch = false) {
  if (drag) end();
  const doc = source?.ownerDocument || document;
  const ghost = doc.createElement("div");
  ghost.className = "drag-ghost";
  ghost.textContent = label;
  doc.body.append(ghost);
  drag = { payload, source, ghost, target: null, doc, pointer, touch };
  doc.documentElement.classList.add("layout-drag", `drag-${payload.type}`);
  const row = source instanceof HTMLElement && source.dataset.lift !== undefined ? source : null;
  if (row) doc.documentElement.style.setProperty("--drag-gap", `${row.offsetHeight}px`);
  if (row && touch && kit) {
    kit.lift(drag, row);
    ghost.hidden = true;
  } else source?.classList.add("drag-source");
  const win = doc.defaultView!;
  win.addEventListener("pointermove", track);
  win.addEventListener("pointerup", finish);
  win.addEventListener("pointercancel", abort);
  win.addEventListener("pointerdown", abort);
  win.addEventListener("keydown", escape);
  win.addEventListener("contextmenu", stopMenu, true);
  if (touch) kit?.holdScroll(true);
  loadKit();
}

function escape(e: KeyboardEvent) {
  if (e.key === "Escape") end();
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
  if (source) {
    swallow = source;
    nextTask(() => { if (swallow === source) swallow = null; });
  }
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
  win.removeEventListener("keydown", escape);
  win.removeEventListener("contextmenu", stopMenu, true);
  target?.handlers.leave();
  ghost.remove();
  source?.classList.remove("drag-source");
  doc.documentElement.style.removeProperty("--drag-gap");
  doc.documentElement.className = doc.documentElement.className.replace(/\blayout-drag\b|\bdrag-\w+/g, "").trim();
  drag = null;
}

document.addEventListener("click", (e) => {
  if (swallow && swallow.contains(e.target as Node)) { e.stopPropagation(); e.preventDefault(); }
  swallow = null;
}, true);
