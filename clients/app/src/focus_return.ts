import { dropped, focusFieldOf, keepsFocus } from "./keep_focus";
import { nextTask } from "./next_task";

// Lists and the timeline draw their rows again when a record changes, and
// menus, popovers and dialogs can close with their trigger gone. The browser
// then drops focus to the page, and a keyboard user starts again from the
// top. A spot names the focused control by its row's record and its place in
// the row, so focus can go to the same control in the row drawn for that
// record, or to a row beside it when the record left the list.
const ROW = "[data-focus-key], [data-task-id], [data-ref]";
const CONTROLS = "a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])";
// Controls that keep their meaning when the row is drawn differently, such
// as a Now row that became a done row, or in the row beside it.
const NAMED = ["check-btn", "open-task", "tl-title", "tl-now-title", "tl-pick", "tl-add", "tl-do-now", "question-remove"];
// What opens a row's record. In the row beside one that went, the same control
// may finish or change another record, so its title takes focus, not its circle.
const TITLE = ".open-task, .tl-title, .tl-now-title, button.title";
const FINISHES = ".check-btn, [type=checkbox], [role=checkbox]";
// Focus in these comes back to where it was before them. A menu opened at
// the pointer hands focus back to a hidden stand-in for its trigger.
const OVERLAY = "[role=dialog], [role=alertdialog], [role=menu], [role=listbox], [data-popper-positioner], #note, [aria-hidden=true]";

// `around` is the element's ancestors, nearest first: the nearest one still
// on the page after a change holds the new rows, so a task shown in two
// panes gets focus back in the pane it had it in.
// `heading`: the spot is a screen whose heading is to take focus.
export interface Spot { el: Element; around: Element[]; key: string; control: string | number | null; after: string[]; before: string[]; heading?: boolean }

// Lists mark a task row with data-task-id, the timeline with data-ref.
function keyOf(row: Element) {
  const task = row.getAttribute("data-task-id");
  return row.getAttribute("data-focus-key") || (task ? `task:${task}` : row.getAttribute("data-ref") || "");
}
function rowFor(key: string, scope: ParentNode) {
  const task = key.startsWith("task:") ? `, [data-task-id="${key.slice(5)}"]` : "";
  return scope.querySelector<HTMLElement>(`[data-focus-key="${key}"], [data-ref="${key}"]${task}`);
}
const rowsIn = (root: ParentNode) => [...root.querySelectorAll(ROW)].filter((r) => !r.parentElement?.closest(ROW));
const lost = () => !document.activeElement || document.activeElement === document.body;

export function spotOf(el: Element): Spot {
  const around: Element[] = [];
  for (let at = el.parentElement; at && at !== document.body; at = at.parentElement) around.push(at);
  const row = el.closest(ROW);
  if (!row) return { el, around, key: "", control: null, after: [], before: [] };
  const outer = rowsIn(row.closest("main, [role=dialog]") ?? document);
  const at = outer.findIndex((r) => r.contains(row));
  const top = at >= 0 ? outer[at] : row;
  const named = el === top ? null : NAMED.find((c) => el.classList.contains(c));
  const control = el === top ? null : named ? `.${named}` : [...top.querySelectorAll(CONTROLS)].indexOf(el);
  const keys = outer.map(keyOf);
  return { el, around, key: keyOf(top), control, after: at >= 0 ? keys.slice(at + 1) : [], before: at >= 0 ? keys.slice(0, at).reverse() : [] };
}

function focusIn(row: HTMLElement, control: Spot["control"]) {
  const controls = [...row.querySelectorAll<HTMLElement>(CONTROLS)];
  const target = control == null ? row : typeof control === "string" ? row.querySelector<HTMLElement>(control) : controls[control];
  for (const el of [target, controls[0], row]) {
    el?.focus();
    if (el && document.activeElement === el) return true;
  }
  return false;
}

function focusBeside(row: HTMLElement, control: Spot["control"]) {
  const named = typeof control === "string" && control !== ".check-btn" ? row.querySelector<HTMLElement>(control) : null;
  const other = [...row.querySelectorAll<HTMLElement>(CONTROLS)].find((el) => !el.matches(FINISHES));
  for (const el of [control == null ? row : named, row.querySelector<HTMLElement>(TITLE), row, other]) {
    el?.focus();
    if (el && document.activeElement === el) return true;
  }
  return false;
}

// The element itself while it is still shown, else the same control in its
// record's new row, else the row after it, else the row before, else the
// screen's heading.
export function returnTo(spot: Spot) {
  if (spot.heading) return focusHeading(spot.el);
  if (spot.el.isConnected && spot.el instanceof HTMLElement && reachable(spot.el)) {
    spot.el.focus();
    if (document.activeElement === spot.el) return true;
  }
  const scope = spot.around.find((a) => a.isConnected) ?? document;
  for (const key of [spot.key, ...spot.after, ...spot.before]) {
    const row = key ? rowFor(key, scope) : null;
    if (row && reachable(row) && (key === spot.key ? focusIn : focusBeside)(row, spot.control)) return true;
  }
  const main = spot.around.find((a) => a.isConnected && a.matches("main"));
  if (main && reachable(main)) focusHeading(main);
  return !lost();
}
// The text selected now, to put back in the note once it has focus again. The
// browser puts the caret of a note given focus at its start, and the editor
// then scrolls to where the caret was. A place redrawn since is left alone.
export function keepSelection() {
  const { anchorNode: from, anchorOffset = 0, focusNode: to, focusOffset = 0 } = getSelection() ?? {};
  const [first, last] = [from?.textContent, to?.textContent];
  const holds = (node: Node, offset: number) => offset <= (node instanceof CharacterData ? node.length : node.childNodes.length);
  return (el: Element) => {
    if (!from || !to || !el.contains(from) || !el.contains(to) || from.textContent !== first || to.textContent !== last) return;
    if (holds(from, anchorOffset) && holds(to, focusOffset)) getSelection()?.setBaseAndExtent(from, anchorOffset, to, focusOffset);
  };
}
// An answer draws its text again with each piece that arrives, records it lists
// included: focus goes to the same record's new row in `box`.
function refocusRow(spot: Spot, box: Element) {
  const row = spot.key ? rowFor(spot.key, box) : null;
  return !!row && row !== spot.el && !spot.around.includes(row) && focusIn(row, spot.control);
}
// Nothing behind an open modal menu or dialog, which hides the rest of the page.
const reachable = (el: Element) => !el.closest("[aria-hidden=true], [inert]");

let last: Spot | null = null;

// Where Ctrl+J was pressed, for an Escape in the field it went to. It holds
// until the focus or a press goes anywhere but a place to ask.
const ASKS = "[data-ai-ui], .today-tray";
let asked: (() => void) | null = null;
export const askedFrom = () => asked;
export function holdAsked() {
  const el = document.activeElement;
  if (el?.closest(ASKS)) return;
  asked = null;
  if (!(el instanceof HTMLElement) || el === document.body) return;
  const spot = spotOf(el), select = keepSelection();
  asked = () => {
    asked = null;
    if (el.isConnected) el.focus({ preventScroll: true });
    if (document.activeElement === el) select(el);
    else returnTo(spot);
  };
}

// After a change of screen focus goes to the new screen, not to a row there.
export function forgetFocus() {
  last = asked = null;
}

// A field marked autofocus, such as a new note's title, takes focus before the heading.
function focusHeading(root: Element) {
  if (!lost()) return false;
  const wanted = root.querySelector<HTMLElement>("[autofocus]");
  wanted?.focus();
  if (wanted && document.activeElement === wanted) return true;
  // A heading in a note's text is the editor's to draw: marking it redraws
  // it, which drops focus and starts this again.
  const heading = [...root.querySelectorAll<HTMLElement>("h1")].find((h) => !h.closest("[contenteditable]"));
  if (!heading) return false;
  if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
  return document.activeElement === heading;
}

// Focus on the screen's heading when the change of screen took it from a
// control on the old one, such as Start focus on Today. A screen that is
// still loading has no heading yet; the watcher puts focus on it once drawn.
export function focusScreen(root: Element) {
  last = focusHeading(root) ? null : { el: root, around: [], key: "", control: null, after: [], before: [], heading: true };
}

// Watches for focus dropping to the page after a change to it and puts it
// back. A click outside any control leaves focus on the page on purpose, so
// a pointer press forgets the spot. Returns the function that stops it.
// Only the newest watcher on a document runs: a shell left mounted, or a
// second copy of this module (tests that share one document load one per
// file), would otherwise move focus by its own spot as well.
const ACTIVE = Symbol.for("aquamarine.watchFocus");
type Watched = Document & { [ACTIVE]?: () => void };
export function watchFocus() {
  (document as Watched)[ACTIVE]?.();
  // Whether focus went on from the spot into a menu, popover, dialog or the note.
  let away = false;
  const focused = (e: FocusEvent) => {
    const el = e.target;
    if (!(el instanceof Element)) return;
    if (!el.closest(ASKS)) asked = null;
    away = !!el.closest(OVERLAY);
    if (!away) last = spotOf(el);
  };
  const press = (e: PointerEvent) => {
    if (!(e.target instanceof Element)) return void (last = null);
    if (!e.target.closest(ASKS)) asked = null;
    // No focusin follows a press on the control that already has focus.
    const again = last && !last.heading && last.el === document.activeElement && last.el.contains(e.target);
    if (!again && !e.target.closest(OVERLAY)) last = null;
  };
  // Tabbing out to the browser's own controls also leaves the page focused.
  const left = () => { last = null; };
  // A control still shown that lost focus with nothing opened from it was
  // blurred on purpose, as Escape on a card does.
  // One try per task: moving focus can change the page, which calls this
  // again before the browser draws or takes input.
  let tried = false;
  const changed = () => {
    if (!last || tried) return;
    const spot = last;
    const el = spot.el;
    const usable = el.isConnected && !el.matches(":disabled");
    const box = usable ? undefined : spot.around.find(keepsFocus);
    if (!(box ? dropped() : lost())) return;
    if (!spot.heading && !away && usable && (el.checkVisibility?.() ?? true)) { last = null; return; }
    if (box && !reachable(box)) return;
    tried = true;
    nextTask(() => {
      tried = false;
      // A field that goes when it is left is taken out before focus is on
      // what was pressed or tabbed to, so the box waits for that.
      if (box && last === spot && dropped() && !refocusRow(spot, box)) focusFieldOf(box);
    });
    if (!box) returnTo(spot);
  };
  // A modal menu or dialog hides the rest of the page until it has closed,
  // so the spot can only take focus once aria-hidden or inert goes.
  const watcher = new MutationObserver(changed);
  watcher.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "disabled", "class", "style", "aria-hidden", "inert"] });
  document.addEventListener("focusin", focused);
  document.addEventListener("pointerdown", press, true);
  window.addEventListener("blur", left);
  const stop = () => {
    watcher.disconnect();
    document.removeEventListener("focusin", focused);
    document.removeEventListener("pointerdown", press, true);
    window.removeEventListener("blur", left);
    last = null;
    if ((document as Watched)[ACTIVE] === stop) delete (document as Watched)[ACTIVE];
  };
  (document as Watched)[ACTIVE] = stop;
  return stop;
}
