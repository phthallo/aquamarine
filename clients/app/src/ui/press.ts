// The touch side of picking things up, the same for every draggable row and
// the canvas. A finger or a pen first holds still for HOLD_MS: the element
// gets `data-pressed` at once and `data-lifted` at the hold, with a haptic
// tick. Moving more than SLOP after the hold drags; lifting without moving
// opens the element's menu. Moving more than SLOP before the hold leaves the
// gesture to the browser, which scrolls. Also what a running drag does
// beyond following the pointer: edge scrolling and resting on a target.
// dnd.ts loads this module only once a touch screen or a drag turns up, and
// starts a mouse drag without it.
import type { DropHandlers, Payload } from "../dnd";
import { bump, tick } from "./haptics";
import "./press.css";

export { bump };

export const HOLD_MS = 400;
export const SLOP = 8;

export interface PressHandlers {
  // The move that started the drag.
  onDragStart(ev: PointerEvent): void;
  // Held and lifted without moving. Without it, a `contextmenu` event goes
  // to the pressed element at the finger, which opens the record menu and
  // Kobalte menu triggers; iOS sends none of its own.
  onMenu?(at: { x: number; y: number }): void;
  // Shows the hold in place of the element's pressed and lifted states, for
  // an element too big to tint, such as a calendar day: true at the hold,
  // false when the press ends, before `onDragStart` or `onMenu`.
  onHold?(held: boolean): void;
}

// While a finger holds or drags something, moving it must not scroll the
// page, which would cancel the pointer and end the drag. The listener goes
// on at touchstart, as iOS decides then whether the touch's moves can be
// cancelled, and comes off when the last finger lifts, so other touches
// scroll without waiting for the main thread.
let scrollHeld = false;
export function holdScroll(on: boolean) {
  scrollHeld = on;
}
const stopScroll = (e: TouchEvent) => { if (scrollHeld) e.preventDefault(); };
export function blockTouchScroll(e: TouchEvent) {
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

// The pointers a press follows now.
const pressing = new Set<number>();

// A touch or pen press on a record (`menuTarget`) or a menu trigger that no
// draggable took: the hold and lift opens its menu there too. A tree row or
// a record shows the press; a trigger around other content
// (`data-menu-hold`) does not. A canvas (role=application) has its own hold.
export function holdForMenu(e: PointerEvent, menuTarget: (el: Element) => { el: HTMLElement } | null) {
  if (e.pointerType === "mouse" || !e.isPrimary || pressing.has(e.pointerId) || !(e.target instanceof Element) || e.target.closest("[role=application]")) return;
  const el = e.target.closest<HTMLElement>("[data-menu-trigger]") ?? menuTarget(e.target)?.el;
  const scope = el ? null : e.target.closest<HTMLElement>("[data-menu-hold]");
  if (el) press(e, el, { onDragStart() {} });
  else if (scope) press(e, scope, { onDragStart() {}, onHold() {} });
}

// Follows the touch or pen press `e` starts on `el`.
export function press(e: PointerEvent, el: HTMLElement, h: PressHandlers) {
  const win = el.ownerDocument.defaultView!;
  let held = false;
  const marks = !h.onHold;
  pressing.add(e.pointerId);
  if (marks) el.dataset.pressed = "";
  const timer = setTimeout(() => {
    held = true;
    if (marks) el.dataset.lifted = "";
    h.onHold?.(true);
    holdScroll(true);
    tick();
  }, HOLD_MS);
  const mine = (ev: Event) => (ev as PointerEvent).pointerId === e.pointerId;
  const move = (ev: PointerEvent) => {
    if (!mine(ev) || Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) <= SLOP) return;
    stop();
    if (held) h.onDragStart(ev);
  };
  const up = (ev: PointerEvent) => {
    if (!mine(ev)) return;
    stop();
    if (!held) return;
    const eat = (c: Event) => { c.preventDefault(); c.stopPropagation(); };
    win.addEventListener("click", eat, { capture: true, once: true });
    setTimeout(() => win.removeEventListener("click", eat, true), HOLD_MS);
    // A row's menu opens under the row, which stays lifted until the next
    // press or key closes the menu.
    const box = el.getBoundingClientRect();
    const at = marks ? { x: box.left, y: box.bottom } : { x: ev.clientX, y: ev.clientY };
    if (h.onMenu) return h.onMenu(at);
    // A PointerEvent, as browsers send it, so the menu can tell a finger's.
    const init: PointerEventInit = { bubbles: true, cancelable: true, composed: true, clientX: at.x, clientY: at.y, pointerType: e.pointerType };
    const menu = typeof PointerEvent === "function" ? new PointerEvent("contextmenu", init) : new MouseEvent("contextmenu", init);
    (e.target as Element).dispatchEvent(menu);
    if (!marks || !menu.defaultPrevented) return;
    el.dataset.lifted = "";
    const drop = () => {
      delete el.dataset.lifted;
      win.removeEventListener("pointerdown", drop, true);
      win.removeEventListener("keydown", drop, true);
    };
    win.addEventListener("pointerdown", drop, true);
    win.addEventListener("keydown", drop, true);
  };
  // A second finger, a system gesture or Escape cancels; so does a scroll
  // before the hold. Android's own long-press menu, sent while the finger is
  // still down, goes nowhere: the menu waits for the lift.
  const on: [string, (ev: never) => void][] = [
    ["pointermove", move],
    ["pointerup", up],
    ["pointercancel", (ev: PointerEvent) => { if (mine(ev)) stop(); }],
    ["pointerdown", (ev: PointerEvent) => { if (!mine(ev)) stop(); }],
    ["keydown", (ev: KeyboardEvent) => { if (ev.key === "Escape") stop(); }],
    ["scroll", () => { if (!held) stop(); }],
    ["contextmenu", (ev: Event) => { ev.preventDefault(); ev.stopPropagation(); }]
  ];
  function stop() {
    clearTimeout(timer);
    pressing.delete(e.pointerId);
    delete el.dataset.pressed;
    delete el.dataset.lifted;
    for (const [type, fn] of on) win.removeEventListener(type, fn as EventListener, true);
    holdScroll(false);
    if (held) h.onHold?.(false);
  }
  for (const [type, fn] of on) win.addEventListener(type, fn as EventListener, true);
}

// The parts of a running drag (dnd.ts) that `moved` and `stopped` keep up.
export interface Moving {
  doc: Document;
  payload: Payload;
  target: { el: Element; handlers: DropHandlers } | null;
  // A pointer drag; an HTML5 drag scrolls on its own.
  pointer?: number | undefined;
  last?: MouseEvent;
  // Where the drag came to rest, and the timer for the target's `rest`.
  still?: { x: number; y: number; timer: ReturnType<typeof setTimeout> };
  // Cancels the pending edge scroll.
  frame?: (() => void) | undefined;
  lifted?: Lifted;
}

interface Lifted { row: HTMLElement; css: string; box: DOMRect; from?: { x: number; y: number }; tx: number; ty: number }

// A list row (`data-lift`) that a finger drags follows it itself, out of
// the list's flow, so the list closes behind it.
export function lift(d: Moving, row: HTMLElement) {
  const box = row.getBoundingClientRect();
  d.lifted = { row, css: row.style.cssText, box, tx: 0, ty: 0 };
  Object.assign(row.style, { position: "fixed", left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, margin: "0", zIndex: "var(--z-toast)", pointerEvents: "none" });
  row.dataset.lifted = "";
}

// Keeps the lifted row where the finger has taken it. An ancestor with
// layout containment or a transform holds fixed elements in place of the
// window, so the row is measured and corrected on every move.
function follow(l: Lifted, e: MouseEvent) {
  l.from ??= { x: e.clientX, y: e.clientY };
  const now = l.row.getBoundingClientRect();
  l.tx += l.box.left + e.clientX - l.from.x - now.left;
  l.ty += l.box.top + e.clientY - l.from.y - now.top;
  l.row.style.translate = `${l.tx}px ${l.ty}px`;
}

const REST_MS = 700;

// After each move of a drag: restarts the rest timer unless the pointer
// stayed within SLOP of where it came to rest on the same target, and
// scrolls near an edge. `again` tracks the drag once more after a scroll,
// as the target under a still finger changes; `live` says the drag is on.
export function moved(d: Moving, e: MouseEvent, changed: boolean, again: (e: MouseEvent) => void, live: () => boolean) {
  d.last = e;
  if (d.lifted) follow(d.lifted, e);
  if (changed || !d.still || Math.hypot(e.clientX - d.still.x, e.clientY - d.still.y) > SLOP) {
    clearTimeout(d.still?.timer);
    const target = d.target;
    d.still = {
      x: e.clientX,
      y: e.clientY,
      timer: setTimeout(() => { if (live() && target && d.target?.el === target.el) target.handlers.rest?.(d.payload, d.last ?? e); }, REST_MS)
    };
  }
  if (d.pointer === undefined || d.frame) return;
  d.frame = edgeStep(d.doc, () => {
    d.frame = undefined;
    if (live() && d.last && edgeScroll(d.doc, d.last.clientX, d.last.clientY)) again(d.last);
  });
}

export function stopped(d: Moving) {
  clearTimeout(d.still?.timer);
  d.frame?.();
  holdScroll(false);
  if (d.lifted) {
    d.lifted.row.style.cssText = d.lifted.css;
    delete d.lifted.row.dataset.lifted;
  }
}

// E-ink turns a page at the edge, then waits PAGE_MS before the next, as
// every frame of a smooth scroll costs the panel a refresh.
export const PAGE_MS = 700;
let turned = -Infinity;
export const paging = (doc: Document) => doc.documentElement.dataset.eink === "on";
export function pageTurned() {
  turned = performance.now();
}

// Runs `fn` when the next edge scroll or pan may: the next frame, or on
// e-ink once the wait after the last page is over. Returns the cancel.
export function edgeStep(doc: Document, fn: () => void): () => void {
  const wait = paging(doc) ? turned + PAGE_MS - performance.now() : 0;
  if (wait > 0) {
    const timer = setTimeout(fn, wait);
    return () => clearTimeout(timer);
  }
  const frame = requestAnimationFrame(fn);
  return () => cancelAnimationFrame(frame);
}

// Scrolls the nearest area under the pointer that can still scroll towards
// the edge the pointer is within EDGE of, or the page, by up to STEP px,
// more the nearer the edge; on e-ink by the area's size less EDGE. Returns
// whether anything moved.
const EDGE = 48;
const STEP = 16;
export function edgeScroll(doc: Document, x: number, y: number) {
  const win = doc.defaultView!;
  const pages = paging(doc);
  const speed = (d: number, size: number) => (d >= EDGE ? 0 : pages ? Math.max(STEP, size - EDGE) : Math.ceil(STEP * Math.min(1, (EDGE - d) / EDGE)));
  for (let el = doc.elementFromPoint?.(x, y) ?? null; el; el = el.parentElement) {
    const page = el === doc.scrollingElement;
    const box = page ? { top: 0, left: 0, bottom: win.innerHeight, right: win.innerWidth } : el.getBoundingClientRect();
    const style = win.getComputedStyle(el);
    const h = box.bottom - box.top, w = box.right - box.left;
    const dy = page || /auto|scroll/.test(style.overflowY) ? speed(box.bottom - y, h) || -speed(y - box.top, h) : 0;
    const dx = page || /auto|scroll/.test(style.overflowX) ? speed(box.right - x, w) || -speed(x - box.left, w) : 0;
    if (!dx && !dy) continue;
    const { scrollTop, scrollLeft } = el;
    el.scrollBy({ left: dx, top: dy, behavior: "instant" });
    if (el.scrollTop === scrollTop && el.scrollLeft === scrollLeft) continue;
    if (pages) pageTurned();
    return true;
  }
  return false;
}
