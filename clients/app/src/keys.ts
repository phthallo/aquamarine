// Keyboard handling shared by the list screens and Focus.
import { listShortcut } from "./shortcuts";

// Escape held down does the first step and no more: the key's repeats reach
// nothing. Added before any other listener on the window.
globalThis.window?.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || !e.repeat || e.isComposing) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}, true);

// Rows that arrow keys move between. Each must be focusable.
export const ROW = ".task, .project-row, .routine-row, .page-row, [data-row]";

const TEXT_FIELD = "input:not([type=checkbox], [type=radio], [type=button]), textarea, select";
export function isTyping(target: EventTarget | null) {
  // The rows of a live list are no text, though the note around them is.
  return target instanceof Element && !!target.closest(target.closest(".live-list, .live-composer") ? TEXT_FIELD : `${TEXT_FIELD}, [contenteditable=true], .cm-editor`);
}

// Key presses relayed from an extension's frame (./extensions/frame_host.ts)
// that were made in one of its fields, which the app can't see.
export const inFrameField = new WeakSet<Event>();

// A dialog or menu that owns the keyboard.
export function overlayOpen() {
  return !!document.querySelector("dialog[open], [role=dialog], [role=menu], [role=listbox]");
}

// Keys pressed on an AI card, bar or box belong to it, not the screen.
export const inAi = (target: EventTarget | null) => target instanceof Element && !!target.closest("[data-ai-ui]");

// Free for single-letter shortcuts: nothing else has handled the key and no
// field, dialog, menu or AI surface would take it.
export function screenKey(e: KeyboardEvent) {
  return !e.defaultPrevented && !isTyping(e.target) && !inAi(e.target) && !overlayOpen();
}

// The search key: focuses the screen's search field, which `find` answers and
// may have to show first.
export function searchKey(e: KeyboardEvent, find: () => HTMLInputElement | undefined) {
  const field = listShortcut(e) === "search-collection" && screenKey(e) ? find() : undefined;
  if (!field?.isConnected) return false;
  e.preventDefault();
  field.focus();
  field.select();
  return true;
}

// A row held in place after a tick (data-settling) is skipped, so the cursor,
// Focus and the other row keys never land on a task that is already done.
const rowsIn = (scope: HTMLElement) =>
  [...scope.querySelectorAll<HTMLElement>(ROW)].filter((r) => !r.closest("[hidden], [inert]") && !r.hasAttribute("data-settling") && (r.checkVisibility?.() ?? r.isConnected));

// The pane the keyboard is in: the one holding focus, also on its bar, else
// `fallback`.
export function activePane(fallback: HTMLElement) {
  const at = document.activeElement, pane = ".main, .widget-body";
  return at?.closest<HTMLElement>(pane) ?? at?.closest(".leaf")?.querySelector<HTMLElement>(`.leaf-body :is(${pane})`) ?? fallback;
}

// Up and Down (or the member's keys, K and J at first) move between rows,
// Home and End jump, Enter opens the focused row, Space or X checks off its
// task and Escape leaves the list. The Focus shortcut starts focus on the
// task. Returns whether it handled the key.
export function listKey(e: KeyboardEvent, scope: HTMLElement, actions: { focusTask?: (id: string) => void } = {}) {
  if (!screenKey(e)) return false;
  const asked = listShortcut(e);
  if (!asked && (e.ctrlKey || e.metaKey || e.altKey)) return false;
  const rows = rowsIn(scope);
  const at = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const row = at?.closest<HTMLElement>(ROW);
  const current = row && scope.contains(row) ? rows.indexOf(row) : -1;
  const onRow = current >= 0 && at === row;
  const key = asked ? "" : e.key.length === 1 ? e.key.toLowerCase() : e.key;
  let next = -1;
  if (key === "ArrowDown" || asked === "next") next = current < 0 ? 0 : Math.min(rows.length - 1, current + 1);
  else if (key === "ArrowUp" || asked === "previous") next = current < 0 ? rows.length - 1 : Math.max(0, current - 1);
  else if (key === "Home" && current >= 0) next = 0;
  else if (key === "End" && current >= 0) next = rows.length - 1;
  else if (onRow && key === "Enter" && !(row instanceof HTMLButtonElement || row instanceof HTMLAnchorElement)) {
    // Buttons and links already open on Enter.
    e.preventDefault();
    row!.click();
    return true;
  } else if (onRow && (key === " " || key === "x") && row!.querySelector(".check-btn, [data-check]")) {
    e.preventDefault();
    row!.querySelector<HTMLElement>(".check-btn, [data-check]")!.click();
    return true;
  } else if (onRow && asked === "focus" && row!.dataset.taskId && actions.focusTask) {
    e.preventDefault();
    actions.focusTask(row!.dataset.taskId);
    return true;
  } else if (onRow && key === "Escape") {
    e.preventDefault();
    row!.blur();
    return true;
  } else return false;
  if (!rows.length) return false;
  e.preventDefault();
  rows[next].focus();
  rows[next].scrollIntoView?.({ block: "nearest" });
  return true;
}
