// Drag and drop between the workspace's parts, on pointer events. HTML5
// drag events do not reach the page reliably in WebKitGTK (Tauri on Linux),
// so a drag is pointerdown, a move past a small threshold, and pointerup,
// with the element under the pointer found by hit test. Shared task views
// still use HTML5 drag for their cards; the workspace bridges those here.

import type { LeafNode } from "./layout";
import { nextTask } from "./next_task";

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
}

interface Drag {
  payload: Payload;
  source: Element | null;
  ghost: HTMLElement;
  target: { el: Element; handlers: DropHandlers } | null;
  doc: Document;
  // The pointer that started the drag; an HTML5 drag has none.
  pointer?: number | undefined;
}

export const TASK_TYPE = "application/x-aquamarine-task";
const THRESHOLD = 5;
// A touch drag starts only after a press this long without movement, so a
// swipe over tabs and sidebar rows still scrolls them.
const HOLD_MS = 400;

const targets = new WeakMap<Element, DropHandlers>();
let drag: Drag | null = null;
// The element a drag just started from: the click the browser fires on it
// after pointerup must not open or activate it.
let swallow: Element | null = null;

// A second finger sends its own pointer events, which must not move, drop
// or cancel the drag.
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
// touch waits for `HOLD_MS` first, unless the element is a drag handle
// (`handle`, or `touch-action: none`), where a swipe has nothing else to do.
export function draggable(payload: Payload | (() => Payload), label: string | (() => string), handle = false) {
  return {
    get "data-ref"() { return refOf(typeof payload === "function" ? payload() : payload); },
    // Routines are not records the AI reads, so they get their own attribute, for the right-click menu.
    get "data-routine"() { const p = typeof payload === "function" ? payload() : payload; return p.type === "routine" ? p.routine_id : undefined; },
    // Links and images start a native drag on their own, which ends the
    // pointer events this drag runs on.
    ondragstart: (e: DragEvent) => e.preventDefault(),
    ontouchstart: blockTouchScroll,
    onpointerdown: (e: PointerEvent) => {
      if (e.button !== 0 || e.isPrimary === false || (e.target as Element).closest(".close, input, textarea")) return;
      const el = e.currentTarget as Element;
      const data = typeof payload === "function" ? payload() : payload;
      const text = typeof label === "function" ? label() : label;
      const start = { x: e.clientX, y: e.clientY };
      const win = el.ownerDocument.defaultView!;
      const touch = e.pointerType === "touch";
      let held = handle || !touch || win.getComputedStyle(el).touchAction === "none";
      const timer = held ? undefined : setTimeout(() => {
        held = true;
        holdScroll(true);
      }, HOLD_MS);
      const arm = (ev: PointerEvent) => {
        if (ev.pointerId !== e.pointerId || Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < THRESHOLD) return;
        const drags = held;
        cancel();
        if (!drags) return;
        begin(data, text, el, e.pointerId);
        track(ev);
      };
      const lift = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) cancel(); };
      const cancel = () => {
        clearTimeout(timer);
        if (!drag) holdScroll(false);
        win.removeEventListener("pointermove", arm);
        win.removeEventListener("pointerup", lift);
        win.removeEventListener("pointercancel", lift);
        win.removeEventListener("contextmenu", menu);
      };
      // A long press that opens the row's menu is not a drag. Android opens
      // it after the hold has fired; by then the press is a drag.
      const menu = (ev: Event) => {
        if (touch && held) ev.preventDefault();
        else cancel();
      };
      win.addEventListener("pointermove", arm);
      win.addEventListener("pointerup", lift);
      win.addEventListener("pointercancel", lift);
      win.addEventListener("contextmenu", menu);
    }
  };
}

// While a touch drag is held or running, moving the finger must not scroll
// the page, which would cancel the pointer and end the drag. The listener
// goes on at touchstart, as iOS decides then whether the touch's moves can
// be cancelled, and comes off when the last finger lifts, so other touches
// scroll without waiting for the main thread.
let scrollHeld = false;
function holdScroll(on: boolean) {
  scrollHeld = on;
}
const stopScroll = (e: TouchEvent) => { if (scrollHeld) e.preventDefault(); };
function blockTouchScroll(e: TouchEvent) {
  const doc = (e.target as Node).ownerDocument ?? document;
  const release = (ev: TouchEvent) => {
    if (ev.touches.length) return;
    doc.removeEventListener("touchmove", stopScroll);
    doc.removeEventListener("touchend", release);
    doc.removeEventListener("touchcancel", release);
  };
  doc.addEventListener("touchmove", stopScroll, { passive: false });
  doc.addEventListener("touchend", release);
  doc.addEventListener("touchcancel", release);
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
export function dropInto(el: Element, handlers: Pick<DropHandlers, "accepts" | "drop">) {
  return dropTarget(el, {
    ...handlers,
    over: () => el.classList.add("drop-into"),
    leave: () => el.classList.remove("drop-into")
  });
}

export function begin(payload: Payload, label = "", source: Element | null = null, pointer?: number) {
  if (drag) end();
  const doc = source?.ownerDocument || document;
  const ghost = doc.createElement("div");
  ghost.className = "drag-ghost";
  ghost.textContent = label;
  doc.body.append(ghost);
  drag = { payload, source, ghost, target: null, doc, pointer };
  doc.documentElement.classList.add("layout-drag", `drag-${payload.type}`);
  source?.classList.add("drag-source");
  const win = doc.defaultView!;
  win.addEventListener("pointermove", track);
  win.addEventListener("pointerup", finish);
  win.addEventListener("pointercancel", abort);
  win.addEventListener("keydown", escape);
  win.addEventListener("contextmenu", stopMenu, true);
  holdScroll(true);
}

function escape(e: KeyboardEvent) {
  if (e.key === "Escape") end();
}

function abort(e: Event) {
  if (!foreign(e)) end();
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

// The ghost sits below and right of the pointer, and flips to the other side
// of it near the window's edge so the label stays on screen.
const GHOST_OFFSET = 12;
const GHOST_MARGIN = 4;
function ghostAt(pointer: number, size: number, view: number) {
  const after = pointer + GHOST_OFFSET;
  if (!view || after + size <= view - GHOST_MARGIN) return after;
  return Math.max(GHOST_MARGIN, Math.min(pointer - GHOST_OFFSET - size, view - GHOST_MARGIN - size));
}

export function track(e: MouseEvent) {
  if (!drag || foreign(e)) return;
  drag.ghost.style.transform = `translate(${ghostAt(e.clientX, drag.ghost.offsetWidth, drag.doc.documentElement.clientWidth)}px, ${ghostAt(e.clientY, drag.ghost.offsetHeight, drag.doc.documentElement.clientHeight)}px)`;
  const next = targetAt(e);
  if (drag.target && drag.target.el !== next?.el) drag.target.handlers.leave();
  drag.target = next;
  next?.handlers.over(drag.payload, e);
}

function finish(e: MouseEvent) {
  if (!drag || foreign(e)) return;
  const { target, payload, source } = drag;
  if (source) {
    swallow = source;
    nextTask(() => { if (swallow === source) swallow = null; });
  }
  if (target) target.handlers.drop(payload, e);
  end();
}

export function end() {
  if (!drag) return;
  const { doc, ghost, source, target } = drag;
  const win = doc.defaultView!;
  win.removeEventListener("pointermove", track);
  win.removeEventListener("pointerup", finish);
  win.removeEventListener("pointercancel", abort);
  win.removeEventListener("keydown", escape);
  win.removeEventListener("contextmenu", stopMenu, true);
  holdScroll(false);
  target?.handlers.leave();
  ghost.remove();
  source?.classList.remove("drag-source");
  doc.documentElement.className = doc.documentElement.className.replace(/\blayout-drag\b|\bdrag-\w+/g, "").trim();
  drag = null;
}

document.addEventListener("click", (e) => {
  if (swallow && swallow.contains(e.target as Node)) { e.stopPropagation(); e.preventDefault(); }
  swallow = null;
}, true);

// A task card from the shared task views arrives as an HTML5 drag; `root`
// turns it into a drag of a task payload over the same targets. A view's own
// drop zone (a Kanban column) runs first and cancels the event; then the
// drag belongs to the view, not to the workspace.
export function bridgeTaskDrag(root: HTMLElement) {
  root.addEventListener("dragover", (e) => {
    if (![...(e.dataTransfer?.types || [])].includes(TASK_TYPE)) return;
    if (e.defaultPrevented) {
      if (drag?.payload.type === "task") end();
      return;
    }
    if (!drag) begin({ type: "task", task_id: null });
    e.preventDefault();
    track(e);
  });
  root.addEventListener("dragleave", (e) => {
    if (drag && !root.contains(e.relatedTarget as Node)) end();
  });
  root.addEventListener("drop", (e) => {
    if (!drag) return;
    if (e.defaultPrevented) {
      if (drag.payload.type === "task") end();
      return;
    }
    e.preventDefault();
    if (drag.payload.type === "task") drag.payload.task_id = e.dataTransfer?.getData(TASK_TYPE) || null;
    finish(e);
  });
  document.addEventListener("dragend", () => { if (drag?.payload.type === "task" && drag.payload.task_id === null) end(); });
}
