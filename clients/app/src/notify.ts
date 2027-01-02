// A short status line at the bottom of the window, for saves and failures.
import type { Store } from "./store";
import type { AiAction, CalendarEvent, Task } from "./types";
import { ApiError, Superseded } from "./api";
import { columnOf, isClosed } from "./task_status";
import { timeEdits } from "./task_times";
import { NARROW } from "./ui/responsive";
import { madeFields } from "./task_restore";
import { blockedText, openBlockers } from "./views/task_meta";

let noteTimer: ReturnType<typeof setTimeout> | undefined;
// The change whose Undo the note shows, if any.
let noteChange: Change | null = null;

const ACTION_MS = 8000;
// How long a change that can't be undone for ever stays undoable: past the
// Undo note's own time, so its button never acts on a change already gone.
const UNDO_WINDOW_MS = ACTION_MS + 2000;

// While the pointer is over the note or focus is in it, its time and the
// Undo window of the change it shows stop running, so a held delete is not
// sent while the person reaches for Undo. Other windows run on. The pause
// ends when the window loses focus or the note shows something else, and
// after 30 seconds in all.
const PAUSE_MAX_MS = 30000;
interface UndoWindow { left: number; started: number; timer?: ReturnType<typeof setTimeout>; done: () => void }
let paused = false;
let pausedAt = 0;
let pausedFor = 0;
let pauseCap: ReturnType<typeof setTimeout> | undefined;
// The newest window, taken by the next note with a button, and the window
// of the note shown.
let fresh: UndoWindow | null = null;
let noteWindow: UndoWindow | null = null;
function runWindow(w: UndoWindow) {
  w.started = Date.now();
  w.timer = setTimeout(() => { if (noteWindow === w) noteWindow = null; w.done(); }, w.left);
}
const windows = new WeakMap<Promise<void>, UndoWindow>();
export const undoWindow = () => {
  let w!: UndoWindow;
  const ended = new Promise<void>((done) => {
    w = { left: UNDO_WINDOW_MS, started: 0, done };
    // Its note is shown in the same turn; a window no note took is not paused.
    fresh = w;
    queueMicrotask(() => { if (fresh === w) fresh = null; });
    runWindow(w);
  });
  windows.set(ended, w);
  return ended;
};

// Whether an Undo window has run its time by the clock. A page in the
// background may have its timers stopped, so its end can be late.
export function undoWindowOver(ended: Promise<unknown>) {
  const w = windows.get(ended as Promise<void>);
  if (!w) return false;
  const running = !(paused && noteWindow === w);
  return w.left - (running ? Date.now() - w.started : 0) <= 0;
}
function pauseNote(on: boolean) {
  if (on === paused || (on && pausedFor >= PAUSE_MAX_MS)) return;
  paused = on;
  const w = noteWindow;
  if (on) {
    pausedAt = Date.now();
    pauseCap = setTimeout(() => pauseNote(false), PAUSE_MAX_MS - pausedFor);
    if (w) {
      clearTimeout(w.timer);
      w.left = Math.max(0, w.left - (Date.now() - w.started));
    }
    clearTimeout(noteTimer);
    noteLeft = Math.max(0, noteLeft - (Date.now() - noteStarted));
  } else {
    clearTimeout(pauseCap);
    pausedFor += Date.now() - pausedAt;
    if (w) runWindow(w);
    startNoteTimer(false);
  }
}

const CLOSE_ICON = '<svg class="lucide" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

// Counts the notes shown, so a note's own hide function leaves a later one up.
let noteCount = 0;
let noteStays = false;
// The line `holdNote` shows, which stays under whatever note is shown.
let held: HTMLElement | null = null;
// The element this module shows notes in. The timers and the document's
// listeners act on it alone: tests that share one document load the module
// more than once, and each copy keeps its own state.
let noteBox: HTMLElement | null = null;
let listening = false;

// Kobalte's modal dialogs hide the rest of the page from screen readers and
// close on a click there, except for elements with this attribute.
const TOP_LAYER = "data-kb-top-layer";

// Screen readers hear a note from a live region of its own. The note itself
// is made when first needed and hides between notes, and a region that is
// new or was hidden when its words change is not reliably read out. The
// words go in a moment after the region is emptied, so the same words twice,
// such as "Task done" for two ticks, are read both times.
let liveBox: HTMLElement | null = null;
let liveTimer: ReturnType<typeof setTimeout> | undefined;
const LIVE_DELAY = 50;
function announce(text: string) {
  let live = liveBox?.isConnected ? liveBox : null;
  if (!live) {
    live = document.createElement("div");
    live.id = "note-live";
    live.className = "sr-only";
    live.setAttribute("aria-live", "polite");
    live.setAttribute("aria-atomic", "true");
    live.setAttribute(TOP_LAYER, "");
    document.body.append(live);
    liveBox = live;
  }
  const region = live;
  region.textContent = "";
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => { region.textContent = text; }, LIVE_DELAY);
}

// One notice system for the whole app (plan U11). Every status line goes
// through `notice`:
// - done: what was done, in the past tense; 2.5 s, 8 s with a button.
// - failed: what went wrong and the one next step; 6 s.
// - warning: something to know that is not a failure, such as offline; 6 s.
// One shows at a time; a new one replaces the old, except the line of
// `holdNote`. Offline and sync state live in the status bar, and what needs
// a decision in Needs you, not here.
export type NoticeKind = "done" | "failed" | "warning";
type Action = { label: string; run: () => void };
export interface Notice {
  kind?: NoticeKind;
  text: string;
  action?: Action | undefined;
  // The Activity receipt of the write the notice reports (`a:<run>` or
  // `c:<change>`). A done notice with no other button gets "View", which
  // opens the receipt in Activity.
  receipt?: string | null | undefined;
  // Undo for the change the notice reports, also reached with Ctrl+Z. Done
  // notices with the same `merge` key within MERGE_MS of each other become
  // one, worded by `merge.text` with their count, whose Undo undoes them all.
  undo?: { run: () => unknown; redo?: (() => unknown) | undefined; until?: Promise<unknown> | undefined; gone?: string; within?: Placed["within"]; stale?: Placed["stale"]; newest?: boolean } | undefined;
  // `unit`: what one of them is called where Undo leaves some.
  merge?: { key: string; text: (count: number) => string; unit?: string } | undefined;
  // Stays until one of its buttons is pressed or another notice replaces it.
  stay?: boolean;
  onDone?: () => void;
  primary?: boolean;
}

const MERGE_MS = 2000;
let merging: { key: string; at: number; change: Change; parts: Change[] } | null = null;

export function notice(n: Notice): () => void {
  const kind = n.kind ?? "done";
  if (n.undo) return noticeUndo(n);
  merging = null;
  const receipt = n.receipt;
  const action = n.action ?? (receipt && kind === "done" ? { label: "View", run: () => { location.hash = `#/activity/receipt/${encodeURIComponent(receipt)}`; } } : undefined);
  return show(n.text, kind === "done" ? "" : kind === "failed" ? "error" : "warning", action, { stay: n.stay, onDone: n.onDone, primary: n.primary });
}

function noteElement() {
  let el = noteBox?.isConnected ? noteBox : null;
  if (!el) {
    // index.html carries the element: putting it first in a full page's body
    // recalculates the style of the whole page.
    el = document.getElementById("note") ?? document.createElement("div");
    el.id = "note";
    el.setAttribute("role", "region");
    el.setAttribute("aria-label", "Message");
    el.setAttribute(TOP_LAYER, "");
    const box = el;
    box.addEventListener("pointerenter", () => pauseNote(true));
    box.addEventListener("pointerleave", () => { if (!box.contains(document.activeElement)) pauseNote(false); });
    box.addEventListener("focusin", () => pauseNote(true));
    box.addEventListener("focusout", (e) => { if (!box.contains(e.relatedTarget as Node | null) && !box.matches(":hover")) pauseNote(false); });
    // First in the body: popovers share its layer and, mounted after it,
    // draw over it.
    if (!el.isConnected) document.body.prepend(el);
    // On phones the app moves down by the note's height (app.css), so the
    // note covers nothing. Unset on wide screens and while it is hidden: a
    // property set on the root restyles every element of the page.
    if (typeof ResizeObserver === "function") {
      const narrow = window.matchMedia?.(NARROW);
      let pushed = 0;
      const lower = () => {
        const height = narrow?.matches ? Math.round(box.getBoundingClientRect().height) : 0;
        if (height === pushed) return;
        pushed = height;
        if (height) document.documentElement.style.setProperty("--note-h", `${height}px`);
        else document.documentElement.style.removeProperty("--note-h");
      };
      new ResizeObserver(lower).observe(box);
      narrow?.addEventListener?.("change", lower);
    }
    noteBox = el;
    if (!listening) {
      listening = true;
      document.addEventListener("visibilitychange", () => startNoteTimer());
      // A pointer resting on the note gets no pointerleave when the window goes.
      window.addEventListener("blur", () => pauseNote(false));
    }
  }
  return el;
}

function actionButton(label: string) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  return button;
}

// A line with one button that nothing but that button and the function
// returned takes away: it has no close button, and a note shown meanwhile
// goes above it. One at a time.
export function holdNote(text: string, action: Action): () => void {
  const shown = noteElement();
  const line = document.createElement("div");
  line.className = "note-held";
  const button = actionButton(action.label);
  const release = () => {
    if (held !== line) return;
    held = null;
    line.remove();
    // The button gone, its focusout or pointerleave may never come.
    if (shown.hasChildNodes()) pauseNote(false);
    else hideNote(shown);
    queuePlace();
  };
  button.addEventListener("click", () => { release(); action.run(); }, { once: true });
  line.append(text, button);
  announce(text);
  if (shown.hidden) clearLine(shown);
  else if (!held && !shown.querySelector(".note-line")) {
    const above = document.createElement("div");
    above.className = "note-line";
    above.append(...shown.childNodes);
    shown.append(above);
  }
  held?.remove();
  held = line;
  shown.append(line);
  shown.hidden = false;
  queuePlace();
  return release;
}

// Takes the note's own content out. The held line is not moved, so a press
// on its button goes on.
function clearLine(shown: HTMLElement) {
  for (const node of [...shown.childNodes]) if (node !== held) node.remove();
  shown.className = "note";
}

// `action` adds a button, such as Undo, and a close button; the line then
// stays up longer. Closing only hides the line: it does not run the action
// or end an Undo window. `stay` keeps the line until one of its buttons is
// pressed or another note takes its place, and `onDone` runs when a button
// is pressed. Returns a function that hides this note if it is still shown.
function show(text: string, kind = "", action?: Action, opts: { stay?: boolean | undefined; quiet?: boolean; onDone?: (() => void) | undefined; primary?: boolean | undefined } = {}) {
  if (!opts.quiet) announce(text);
  const shown = noteElement();
  // New content gets no focusout or pointerleave for the old.
  pauseNote(false);
  pausedFor = 0;
  noteWindow = action ? fresh : null;
  fresh = null;
  noteChange = null;
  clearLine(shown);
  let line = shown;
  if (held) {
    line = document.createElement("div");
    line.className = "note-line";
    shown.prepend(line);
  }
  line.append(text);
  if (action) {
    const button = actionButton(action.label);
    if (opts.primary) button.className = "primary";
    button.addEventListener("click", () => { hideNote(shown); action.run(); opts.onDone?.(); }, { once: true });
    const close = document.createElement("button");
    close.type = "button";
    close.className = "note-close";
    close.setAttribute("aria-label", "Dismiss");
    close.innerHTML = CLOSE_ICON;
    close.addEventListener("click", () => { hideNote(shown); opts.onDone?.(); }, { once: true });
    line.append(button, close);
  }
  shown.className = `note ${kind}`;
  shown.hidden = false;
  queuePlace();
  noteMs = action ? ACTION_MS : kind === "error" || kind === "warning" ? 6000 : 2500;
  noteStays = !!opts.stay;
  const count = ++noteCount;
  startNoteTimer();
  return () => { if (count === noteCount && !shown.hidden) hideNote(shown); };
}

// The note's time on screen does not run while the tab is hidden, so a note
// shown then is still there to read; it starts over when the tab shows again.
// After a pause it runs on for what was left.
let noteMs = 0;
let noteLeft = 0;
let noteStarted = 0;
function startNoteTimer(over = true) {
  clearTimeout(noteTimer);
  const el = noteBox;
  if (over) noteLeft = noteMs;
  if (document.hidden || !el?.isConnected || el.hidden || paused || noteStays) return;
  noteStarted = Date.now();
  noteTimer = setTimeout(() => hideNote(el), noteLeft);
}

// A warning that stays until the function returned is called. Another note
// takes its place for that note's time, then the warning shows again and is
// not read out a second time.
let standing: { text: string; hide: () => void } | null = null;
export function standingWarning(text: string): () => void {
  const mine = { text, hide: show(text, "warning", undefined, { stay: true }) };
  standing = mine;
  return () => {
    if (standing !== mine) return;
    standing = null;
    mine.hide();
  };
}

// A hidden note gets no pointerleave, so hiding it ends a pause.
function hideNote(el: HTMLElement) {
  if (standing) {
    standing.hide = show(standing.text, "warning", undefined, { stay: true, quiet: true });
    return;
  }
  noteChange = null;
  if (held?.parentNode === el) clearLine(el);
  else el.hidden = true;
  pauseNote(false);
}

// A note from another workspace, such as "Added to Mon 21 Dec · Show", has
// nothing to act on in this one.
export function clearNote() {
  if (noteBox && !noteBox.hidden) hideNote(noteBox);
}

// On wide screens the note moves up off the bars along the bottom: Today's
// tray, a document's status line, the first-run foot, an open dialog. Phones
// show the note as a strip along the top instead (app.css). Only the bars
// listed here are measured, never the whole page: hit-testing a long list
// takes about 10 ms a point. A new bar along the bottom carries
// data-bottom-chrome. Screens change under a note that stays, so it is
// placed again on resize and when a bar comes, goes or changes, once that
// has stopped for QUIET_MS.
const BARS = ".gate-foot, .gate-actions, [role=dialog], [role=alertdialog], [data-bottom-chrome], .doc-status, .ai-pill-ask, .workflow-pane .form-actions";
// Under a modal dialog only the dialog counts: the page behind takes no
// pointer events and the dialog's scrim covers it.
const DIALOGS = "[role=dialog], [role=alertdialog]";
const CONTROLS = "a[href], button, input, textarea, select, [contenteditable], [role=button], [tabindex]:not([tabindex='-1'])";
const TALL_BAR = 200;
const NOTE_GAP = 8;
const QUIET_MS = 150;
let watching: MutationObserver | null = null;
let queued = false;
let quiet: ReturnType<typeof setTimeout> | undefined;

function placeWhenQuiet() {
  clearTimeout(quiet);
  // The timer can outlive the page in tests, where the frame API is then gone.
  quiet = setTimeout(() => { if (noteBox?.isConnected && typeof requestAnimationFrame === "function") queuePlace(); }, QUIET_MS);
}

// The bars on the page, kept from one note to the next: searching a long
// list for them takes about 10 ms. `stale` is set when a bar may have come;
// one that went or no longer matches is dropped when the note is placed.
let known: Element[] = [];
let stale = true;
let watched: HTMLElement | null = null;

function addsBar(record: MutationRecord) {
  const target = record.target;
  if (record.type === "attributes") return target instanceof Element && target.matches(BARS) && !known.includes(target);
  for (const n of record.addedNodes) if (n instanceof Element && (n.matches(BARS) || n.querySelector(BARS))) return true;
  return false;
}

// True when a change may have moved, added or removed a bar.
function touchesBar(record: MutationRecord, note: HTMLElement) {
  const target = record.target;
  if (!(target instanceof Element) || note.contains(target)) return false;
  if (target.closest(BARS)) return true;
  // A class or style on an ancestor can show, hide or move the bars in it.
  const holds = (n: Element) => known.some((bar) => n.contains(bar));
  if (record.type === "attributes") return holds(target);
  for (const n of record.removedNodes) if (n instanceof Element && holds(n)) return true;
  for (const n of record.addedNodes) if (n instanceof Element && (n.matches(BARS) || n.querySelector(BARS))) return true;
  return false;
}

function unwatch() {
  watching?.disconnect();
  watching = null;
}

function isBar(el: Element, note: HTMLElement) {
  if (note.contains(el)) return false;
  // A popover draws over the note (app.css), so the note stays where it is.
  return !el.closest("[data-popper-positioner]");
}

function queuePlace() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(placeNote);
}

function placeNote() {
  queued = false;
  const el = noteBox?.isConnected ? noteBox : null;
  if (!el || el.hidden) {
    clearTimeout(quiet);
    window.removeEventListener("resize", queuePlace);
    if (stale) unwatch();
    return;
  }
  window.addEventListener("resize", queuePlace);
  if (watched !== document.body) unwatch();
  // The watch goes on after the note hides, so the next note knows whether
  // any bar came in between. Once one has, the next note searches again
  // anyway, so the watch stops until then.
  if (!watching && typeof MutationObserver === "function") {
    watched = document.body;
    stale = true;
    watching = new MutationObserver((records) => {
      if (!stale && records.some(addsBar)) stale = true;
      const shown = noteBox?.isConnected && !noteBox.hidden ? noteBox : null;
      if (shown) { if (records.some((r) => touchesBar(r, shown))) placeWhenQuiet(); }
      else if (stale) unwatch();
    });
    watching.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden", "open", "role", "data-bottom-chrome"] });
  }
  if (stale || !watching) {
    known = [...document.querySelectorAll(BARS)];
    stale = false;
  } else known = known.filter((bar) => bar.isConnected && bar.matches(BARS));
  if (getComputedStyle(el).bottom === "auto") return;
  const note = el.getBoundingClientRect();
  // Measured where the note would be with no lift; the lift moves it up only.
  const lifted = Number.parseFloat(el.style.getPropertyValue("--note-lift")) || 0;
  const bottom = note.bottom + lifted;
  const across = (r: DOMRect) => r.width > 0 && r.height > 0 && r.left < note.right && r.right > note.left;
  // aria-modal is only valid on a dialog role, so the known bars hold any modal.
  const dialogs = known.filter((b) => b.matches(DIALOGS));
  const modal = dialogs.some((b) => b.getAttribute("aria-modal") === "true");
  const bars: Element[] = [];
  for (const bar of modal ? dialogs : known) {
    if (!isBar(bar, el)) continue;
    const r = bar.getBoundingClientRect();
    if (across(r) && r.top < bottom + NOTE_GAP && r.bottom > bottom - note.height) bars.push(bar);
  }
  // A short bar is cleared whole. A tall one, such as Today's side column or
  // a long dialog, only of its controls, so the note does not end up at the
  // top of it.
  const blocks: DOMRect[] = [];
  for (const bar of bars) {
    const r = bar.getBoundingClientRect();
    if (r.height <= TALL_BAR) blocks.push(r);
    else for (const control of bar.querySelectorAll(CONTROLS)) {
      const c = control.getBoundingClientRect();
      if (across(c)) blocks.push(c);
    }
  }
  // Never off the top of the window.
  const most = Math.max(0, bottom - note.height - NOTE_GAP);
  let lift = 0;
  for (let moved = true; moved && lift < most;) {
    moved = false;
    for (const r of blocks) {
      if (r.top < bottom - lift + NOTE_GAP && r.bottom > bottom - lift - note.height - NOTE_GAP) {
        lift = bottom - r.top + NOTE_GAP;
        moved = true;
      }
    }
  }
  lift = Math.round(Math.min(lift, most));
  if (lift !== lifted) el.style.setProperty("--note-lift", `${lift}px`);
}

// The changes made outside the editor, newest last, for Undo and Redo. The
// note shows the newest; Ctrl+Z (⌘Z) outside a text field walks back through
// the list however long ago a change was made. A change without `redo` can
// be undone but not done again.
interface Change extends Placed { text: string; undo: () => unknown; redo?: (() => unknown) | undefined; gone: string; route?: string }
// `within`: the element the change was made on, for Undo in a dialog, which
// reaches only that dialog's changes. `dropped` runs when the change leaves
// the list because it is full or cleared. `stale` answers whether the change
// was undone elsewhere or never made: Ctrl+Z drops it and takes the one before.
// `again`: answers whether it is
// still offered where it was made once its undo was refused, so the list keeps it.
// `newest`: a change of the window, not of a record. Ctrl+Z takes it on every
// screen, but only while no other change was made after it.
interface Placed { within?: (() => Element) | undefined; dropped?: (() => void) | undefined; stale?: (() => boolean) | undefined; newest?: boolean | undefined; again?: (() => boolean) | undefined }
const UNDO_KEPT = 100;
export const GONE = "That can no longer be undone.";
const undos: Change[] = [];
const redos: Change[] = [];

// The shell's route, kept with each change: in a note, Undo and Redo reach
// only the changes made there (`Here`).
let routeNow = () => "";
export function changesAt(route: () => string) {
  routeNow = route;
}
export type Here = (route: string) => boolean;

// After a workspace switch or sign-out nothing from before can be undone.
export function clearUndo() {
  for (const change of [...undos.splice(0), ...redos.splice(0)]) change.dropped?.();
  merging = null;
}

// The note's Undo button undoes the change it was shown for, which may no
// longer be the newest by the time it is pressed.
function offerUndo(text: string, change: Change, label = "Undo") {
  const hide = show(text, "", { label, run: () => { void undoChange(change); } });
  noteChange = change;
  return hide;
}

function remember(change: Change) {
  change.route = routeNow();
  undos.push(change);
  if (undos.length > UNDO_KEPT) undos.shift()!.dropped?.();
  redos.length = 0;
}

// Why an undo or redo can never be done, however often it is tried.
export class Refused extends Error {}

// The refusal of one that would overwrite a newer edit, in the words of the
// server's undo of an AI change (`EDITED_SINCE` in tasks.rs).
export class EditedSince extends Refused {
  constructor(verb: "undo" | "redo") {
    super(verb === "undo" ? "This was edited after the change, so undo would lose that edit." : "This was edited after the undo, so redo would lose that edit.");
  }
}

// What the undo or redo of a set of changes answers: how many it left as
// they were, each edited since, the words for the others, and what they are.
export class Partly {
  constructor(readonly kept: number, readonly text: string, readonly unit = "task") {}
}

// What an undo answers when nothing was left to undo, so no notice says it did.
export const NOTHING = Symbol("nothing undone");

export const exceptText = (done: "Undone" | "Redone", kept: number, unit = "task") => `${done}, except ${kept === 1 ? `1 ${unit}` : `${kept} ${unit}s`} edited since.`;

// What the undo of AI changes, given as the server answered it, left alone.
// A field that several of them set counts once.
export const partly = (actions: AiAction[], text = "") => {
  const left = new Set(actions.flatMap((a) => a.left ?? []));
  return new Partly(left.size, text, [...left].every((of) => of.endsWith(" record")) ? "record" : "field");
};
export function noticePartly(actions: AiAction[]) {
  const { kept, unit } = partly(actions);
  if (kept) notice({ text: exceptText("Undone", kept, unit) });
  return kept;
}

// `attempt` for an undo or redo, which answers what to say, or null when it
// did nothing. A change that failed goes back on `list` to be tried again.
// One that was `Refused` doesn't: it would be refused each time, and Ctrl+Z
// would never reach the changes before it. One still offered elsewhere goes
// before those, so that it is tried again after them.
async function turn(done: "Undone" | "Redone", run: () => unknown, list: Change[], at: number, change: Change) {
  let refused = false;
  let nothing = false;
  let kept = 0;
  let unit: string | undefined;
  const ran = await attempt(async () => {
    try {
      const answer = await run();
      nothing = answer === NOTHING;
      if (answer instanceof Partly) ({ kept, unit, text: change.text } = answer);
    } catch (e) {
      refused = e instanceof Refused;
      throw e;
    }
  });
  if (!ran && (!refused || change.again?.())) list.splice(refused ? 0 : Math.min(at, list.length), 0, change);
  if (!ran || nothing) return null;
  return kept ? exceptText(done, kept, unit) : `${done}: ${change.text}`;
}

// Several changes as one: undone newest first, redone in order. One edited
// since keeps that edit and drops out of `parts`, and `text` words the rest.
export function together(parts: Pick<Change, "undo" | "redo">[], text: (left: number) => string, unit?: string): Step {
  const all = (verb: keyof Step) => async () => {
    const before = parts.length;
    let some = 0;
    const ran = await runAll(verb === "undo" ? [...parts].reverse() : [...parts], async (p) => {
      const answer = await p[verb]?.();
      // With a unit, one that was undone in part counts as left.
      if (unit && answer instanceof Partly && answer.kept) some++;
    });
    parts.splice(0, before, ...parts.filter((p) => ran.includes(p)));
    return new Partly(before - ran.length + some, text(ran.length), unit);
  };
  return { undo: all("undo"), redo: all("redo") };
}

// Records a change and shows it with an Undo button. A failed undo shows as
// an error note and leaves the change on the list. Once `until` settles the
// change can no longer be undone: it leaves the list, and its note goes if
// still shown. `gone` is what Undo says after that.
export function undoNote(text: string, undo: () => unknown, redo?: () => unknown, until?: Promise<unknown>, gone = GONE) {
  notice({ text, undo: { run: undo, redo, until, gone } });
}

// A change whose Undo is shown somewhere other than a notice, such as the
// sheet a new record opens in: Ctrl+Z still undoes it. Answers the undo to
// run from that button, which resolves true once the change is undone, with
// the change on it.
export function silentUndo(text: string, undo: () => unknown, redo?: () => unknown, placed: Placed = {}) {
  const change: Change = { text, undo, redo, gone: GONE, ...placed };
  remember(change);
  return Object.assign(() => undoChange(change), { change });
}

function noticeUndo(n: Notice) {
  const u = n.undo!;
  const at = Date.now();
  const last = merging;
  const shown = noteBox?.isConnected && !noteBox.hidden;
  // Only changes that stay undoable for good merge: one with an end would
  // take the others with it.
  if (n.merge && !u.until && last && last.key === n.merge.key && at - last.at < MERGE_MS && shown && noteChange === last.change && undos.includes(last.change)) {
    const part: Change = { text: n.text, undo: u.run, redo: u.redo, gone: last.change.gone };
    last.parts.push(part);
    last.at = at;
    last.change.text = n.merge.text(last.parts.length);
    if (!part.redo) last.change.redo = undefined;
    return offerUndo(last.change.text, last.change, "Undo all");
  }
  const change: Change = { text: n.text, undo: u.run, redo: u.redo, gone: u.gone ?? GONE, within: u.within, stale: u.stale, newest: u.newest };
  remember(change);
  const hide = offerUndo(n.text, change);
  merging = null;
  if (n.merge && !u.until) {
    const { text, unit } = n.merge;
    const parts = [{ ...change }];
    const { undo, redo } = together(parts, (left) => (left === 1 ? n.text : text(left)), unit);
    change.undo = undo;
    if (change.redo) change.redo = redo;
    merging = { key: n.merge.key, at, change, parts };
  }
  const until = u.until;
  void until?.then(() => {
    for (const list of [undos, redos]) {
      const at = list.indexOf(change);
      if (at >= 0) list.splice(at, 1);
    }
    if (noteChange !== change) return;
    noteChange = null;
    clearTimeout(noteTimer);
    const el = noteBox?.isConnected ? noteBox : null;
    if (el) hideNote(el);
  });
  return hide;
}

// A delete the store holds back until its Undo window ends (Store.holdDelete).
export function deleteNote(text: string, held: { undo: () => void; settled: Promise<void> }) {
  undoNote(text, held.undo, undefined, held.settled, "It was already deleted.");
}

// A delete held back until the Undo window ends: `hide` runs now, `commit`
// when the window ends, and Undo before then runs `show` instead. The
// returned function commits at once, for a screen that closes first.
export function holdDelete(text: string, step: { hide: () => void; show: () => void; commit: () => unknown }) {
  let settle!: () => void;
  const settled = new Promise<void>((done) => (settle = done));
  let pending = true;
  const commit = async () => {
    if (!pending) return;
    pending = false;
    settle();
    await step.commit();
  };
  step.hide();
  void undoWindow().then(commit);
  deleteNote(text, {
    undo: () => {
      if (!pending) throw new Error("It was already deleted, so it can't be brought back.");
      pending = false;
      settle();
      step.show();
    },
    settled
  });
  return commit;
}

// Messages that go out after a wait: until then Ctrl+Z cancels the newest one
// before it undoes any change. The function answered ends that.
const waits: { cancel: () => void; within?: Placed["within"] }[] = [];
export function undoFirst(cancel: () => void, within?: Placed["within"]) {
  const wait = { cancel, within };
  waits.push(wait);
  return () => { waits.splice(waits.indexOf(wait), 1); };
}

// Undo in a dialog: the newest of the change whose Undo the note on screen
// offers and those made on an element of the dialog. Answers whether there
// is one.
export function undoIn(dialog: Element) {
  const inside = (c: Placed) => !!c.within && dialog.contains(c.within());
  const wait = waits.filter(inside).at(-1);
  if (wait) { wait.cancel(); return true; }
  const change = noteChange;
  const own = undos.filter(inside).at(-1);
  if (own && own !== change && undos.indexOf(own) > undos.indexOf(change!)) {
    void undoChange(own);
    return true;
  }
  if (!change) return false;
  // As its button does, so a second press finds nothing to undo.
  hideNote(noteBox!);
  void undoChange(change);
  return true;
}

// With `here`, for the note on screen, only the newest change made there. One
// made elsewhere is undone only while the message on screen offers its Undo.
export async function undoLast(here?: Here) {
  const wait = waits.at(-1);
  if (wait) { wait.cancel(); return true; }
  while (redoing) await redoing;
  for (const c of undos.filter((c) => c.stale?.())) undos.splice(undos.indexOf(c), 1)[0].dropped?.();
  const change = undos.filter((c, i) => (c.newest ? i === undos.length - 1 : !here || c === noteChange || here(c.route!))).at(-1);
  if (!change) { notice({ text: here ? "Nothing to undo in this note outside its text" : "Nothing to undo" }); return false; }
  return undoChange(change);
}

// The undo and the redo under way. A change is in neither list until its turn
// ends, so a key pressed meanwhile would pass over it.
let undoing: Promise<boolean> | null = null;
let redoing: Promise<boolean> | null = null;

function undoChange(change: Change) {
  const mine = undoNow(change).finally(() => { if (undoing === mine) undoing = null; });
  return undoing = mine;
}

async function undoNow(change: Change) {
  const at = undos.indexOf(change);
  if (at < 0) { notice({ text: change.gone }); return false; }
  undos.splice(at, 1);
  if (merging?.change === change) merging = null;
  // Where it was undone, its Redo is reached too.
  const route = routeNow();
  const text = await turn("Undone", change.undo, undos, at, change);
  if (!text) return false;
  change.route = route;
  // The changes undone before this one were made after it, and may be to a
  // record this undo removed.
  if (change.redo) redos.push(change);
  else redos.length = 0;
  notice({ text, action: change.redo ? { label: "Redo", run: () => { void redoChange(change); } } : undefined });
  return true;
}

export async function redoLast(here?: Here) {
  while (undoing) await undoing;
  const change = redos.filter((c, i) => (c.newest ? i === redos.length - 1 && !c.stale!() : !here || here(c.route!))).at(-1);
  if (!change) { notice({ text: here ? "Nothing to redo in this note outside its text" : "Nothing to redo" }); return false; }
  return redoChange(change);
}

function redoChange(change: Change) {
  const mine = redoNow(change).finally(() => { if (redoing === mine) redoing = null; });
  return redoing = mine;
}

async function redoNow(change: Change) {
  const at = redos.indexOf(change);
  if (at < 0) { notice({ text: "Nothing to redo" }); return false; }
  redos.splice(at, 1);
  const text = await turn("Redone", change.redo!, redos, at, change);
  if (!text) return false;
  undos.push(change);
  offerUndo(text, change);
  return true;
}

// Undo of a change to a task's fields, which never overwrites a newer edit
// of the same fields. It is here and not in a file of its own because one
// that small changes which chunks the build joins, and 4 kB more loads at
// start (script/bundle-size.mjs).
type Fields = Partial<Task>;
export type Step = { undo: () => unknown; redo: () => unknown };

const pick = (task: Task, fields: Fields) => Object.fromEntries(Object.keys(fields).map((k) => [k, k === "board_column" ? columnOf(task) : task[k as keyof Task] ?? null])) as Fields;

// Called right after `saved` was written to a task: answers whether one of
// those fields has been given another value since, apart from those in `but`.
export function editedSince(store: Store, id: string, saved: Fields) {
  // Closing or reopening a task moves it between columns, and done and won't
  // do share one.
  const values = (task: Task) => ({ ...pick(task, saved), ...("board_column" in saved && isClosed(task) && { board_column: task.status }) }) as Record<string, unknown>;
  const now = () => store.knownTask(store.serverId(id));
  // Until the server has answered, the store may show another value than was sent.
  const shown = now();
  const left: Record<string, unknown>[] = shown ? [saved, values(shown)] : [saved];
  return (but?: Set<string>) => {
    const task = now();
    return !!task && Object.entries(values(task)).some(([k, v]) => !but?.has(k) && !left.some((l) => sameValue(store, k, l[k], v)));
  };
}

// The server may write a value in another form: a record made on this device
// takes the server's id, also inside a text or a reference, tags are
// normalized, and an empty field can be null, "", 0 or false.
export function sameValue(store: Store, key: string, a: unknown, b: unknown) {
  const comparable = (value: unknown): unknown => {
    if (value && ["scheduled_at", "starts_at", "ends_at"].includes(key)) return Date.parse(String(value));
    if (Array.isArray(value)) return value.map(comparable).sort().join("\n");
    if (typeof value !== "string") return value || null;
    if (key === "tags") return value.toLowerCase().replaceAll(" ", "-");
    return store.serverId(value.replace(/local-[0-9a-f-]{36}/g, (id) => store.serverId(id))) || null;
  };
  return (comparable(a) || null) === (comparable(b) || null);
}

const subtasksOf = (store: Store, id: string) => store.subtasks.get(store.serverId(id)) ?? [];

// `taskEditedSince` for a task that was made in an earlier visit, with `attrs`
// and no subtasks.
export function differsFrom(store: Store, task: Task, attrs: Fields) {
  const made = { ...madeFields(attrs as Task), ...("assignee_id" in attrs && { assignee_id: attrs.assignee_id ?? null }) };
  return isClosed(task) || !!task.subtasks_total || !!subtasksOf(store, task.id).length
    || Object.entries(pick(task, made)).some(([k, v]) => !sameValue(store, k, made[k as keyof Task], v));
}

// Called right after a task was made, with its subtasks: answers whether it
// or one of them was edited or finished since, which undoing the add would
// lose. `but`: fields of the task that something other than a person set; its
// subtasks are then left out too.
export function taskEditedSince(store: Store, id: string) {
  const task = () => store.knownTask(store.serverId(id));
  const made = task();
  if (!made) return () => false;
  const edited = editedSince(store, id, madeFields(made));
  const closed = isClosed(made);
  // One moved under another task stays in the list (Store.keepSubtask).
  const steps = () => subtasksOf(store, id).map((t) => JSON.stringify([store.serverId(t.parent_id ?? "") === store.serverId(id), t.title, isClosed(t), t.notes || "", t.due_on || ""])).sort().join("\n");
  const madeSteps = steps();
  // One gone from its parent's list went under a task whose list isn't here.
  const gone = () => !task() && !!made.parent_id && !!store.knownTask(store.serverId(made.parent_id));
  return (but?: Set<string>) => gone() || edited(but) || (!closed && !but?.has("status") && !!task() && isClosed(task()!)) || (!but && !!task() && steps() !== madeSteps);
}

const EVENT_KEPT = ["title", "starts_at", "ends_at", "all_day", "location", "meeting_url", "description", "recurrence", "excluded_dates", "reminder", "tags", "record_refs"] as const;

// `taskEditedSince` for an event.
export function eventEditedSince(store: Store, id: string) {
  const made = store.eventNow(id);
  return () => {
    const now = store.eventNow(store.serverId(id));
    return !!made && !!now && !now.locked && EVENT_KEPT.some((k) => !sameValue(store, k, made[k], now[k]));
  };
}

// The undo and redo of an event just added with `attrs`.
export function addedEvent(store: Store, id: string, attrs: Partial<CalendarEvent>): Step {
  let edited = eventEditedSince(store, id);
  return {
    undo() {
      if (edited()) throw new EditedSince("undo");
      store.deleteEvent(store.serverId(id));
    },
    redo() {
      id = store.createEvent(attrs);
      edited = eventEditedSince(store, id);
    }
  };
}

// A task an action made and the ids of the subtasks it made under it.
export interface MadeTask { id: string; edited: () => boolean; subtasks?: string[] }

// Called right after the task was made, with its subtasks.
export function madeTask(store: Store, id: string): MadeTask {
  return { id, edited: taskEditedSince(store, id), subtasks: tree(store, store.knownTask(store.serverId(id))).slice(1).map((t) => t.id) };
}

// A task and all under it, a parent before its subtasks.
function tree(store: Store, task: Task | undefined, seen = new Set<string>()): Task[] {
  if (!task || seen.has(task.id)) return [];
  seen.add(task.id);
  return [task, ...subtasksOf(store, task.id).flatMap((t) => tree(store, t, seen))];
}

// Undo of added tasks: deletes those not edited since, nor given a subtask
// that wasn't made with them, and answers them. Refuses when that is none.
// `whenRefused` runs for one that the server refuses later. `unless` and
// `queued` as for Store.deleteMadeTasks.
export async function deleteMade<T extends MadeTask>(store: Store, made: T[], whenRefused?: (task: T) => void, unless?: string[], queued?: () => unknown) {
  const { deleted, refused } = await store.deleteMadeTasks(made.filter((m) => !m.edited()), whenRefused, unless, queued);
  if (made.length && !deleted.length) throw refused ?? new EditedSince("undo");
  return deleted;
}

// The undo and redo of tasks just added: redo makes the ones that undo
// deleted again, with their subtasks, each under the task it was under. One
// that is under another of `ids` goes or stays with it. `whenRefused` hears
// the ids of a task and those under it that the server refuses later.
export function addedTasks(store: Store, ids: string[]) {
  const made = ids.map((id) => madeTask(store, id));
  const known = ({ id }: MadeTask) => store.knownTask(store.serverId(id));
  const label = (tasks: (Task | undefined)[]) => (tasks.length === 1 ? `Added task ${tasks[0]?.title ?? ""}`.trim() : `Added ${tasks.length} tasks`);
  let undone: (MadeTask & { of: MadeTask[]; added: (Task | undefined)[]; tasks: Task[] })[] = [];
  return {
    made,
    text: label(made.map(known)),
    async undo(whenRefused?: (ids: string[]) => void) {
      const all = made.map((of) => ({ of, tasks: tree(store, known(of)) }));
      const inside = (m: MadeTask, tasks: Task[]) => tasks.some((t) => t.id === store.serverId(m.id));
      const tops = all.filter(({ of }) => !all.some((o) => o.of !== of && inside(of, o.tasks))).map(({ of: top, tasks }) => {
        const of = [top, ...made.filter((m) => m !== top && inside(m, tasks))];
        return { id: top.id, edited: () => of.some((m) => m.edited()), subtasks: of.flatMap((m) => [m.id, ...m.subtasks!]), of, added: of.map(known), tasks };
      });
      undone = await deleteMade(store, tops, (top) => {
        undone = undone.filter((u) => u !== top);
        whenRefused?.(top.of.map((m) => m.id));
      });
      const added = undone.flatMap((u) => u.added);
      return new Partly(made.length - added.length, label(added));
    },
    async redo() {
      for (const { of, tasks } of undone) {
        for (const task of tasks) await store.remakeTask(task, task.parent_id ? { parent_id: store.serverId(task.parent_id) } : {});
        for (const m of of) m.edited = taskEditedSince(store, m.id);
      }
      // One this device doesn't know can't be made again.
      const added = undone.flatMap((u) => u.added.filter(Boolean));
      return added.length ? new Partly(0, label(added)) : NOTHING;
    }
  };
}

// Saves `patch` on `task` with `save` and answers how to undo and redo it.
// The task's create may be answered in between, so `save` looks its id up
// each time.
export async function undoable(store: Store, task: Task, patch: Fields, save: (fields: Fields) => unknown): Promise<Step> {
  if (task.other_times?.length && ("scheduled_at" in patch || "duration_minutes" in patch)) return (await timeEdits()).undoableTime(store, task, patch, save);
  // Done and won't do share a column, so a closed task's status goes with it.
  const before = { ...pick(task, patch), ...("board_column" in patch && isClosed(task) && { status: task.status }) };
  let edited = () => false;
  const write = async (fields: Fields) => {
    await save(fields);
    edited = editedSince(store, task.id, fields);
  };
  const back = (verb: "undo" | "redo", fields: Fields) => async () => {
    if (edited()) throw new EditedSince(verb);
    await write(fields);
  };

  await write(patch);
  return { undo: back("undo", before), redo: back("redo", patch) };
}

// Runs `run` on every one of `items` and answers those it ran on, without
// the ones refused for a newer edit. Refuses when that is all of them.
export async function runAll<T>(items: T[], run: (item: T) => unknown) {
  const ran: T[] = [];
  let refused: EditedSince | undefined;
  for (const item of items) {
    try {
      await run(item);
      ran.push(item);
    } catch (e) {
      if (!(e instanceof EditedSince)) throw e;
      refused = e;
    }
  }
  if (refused && !ran.length) throw refused;
  return ran;
}

// As `undoable`, with the change put on the undo list under `text`.
export async function saveWithUndo(store: Store, task: Task, patch: Fields, save: (fields: Fields) => unknown, text: string) {
  const { undo, redo } = await undoable(store, task, patch, save);
  undoNote(text, undo, redo);
}

// `saveWithUndo` for a plain update, with a failure shown as a note.
export function updateWithUndo(store: Store, task: Task, patch: Fields, text: string) {
  return attempt(() => saveWithUndo(store, task, patch, (fields) => store.updateTask(store.serverId(task.id), fields), text));
}

// Closes a task and answers how to undo and redo that. The server moves a
// closed task to the Done column and a reopened one to the column before
// that, so undo puts its own column back too.
export function closing(store: Store, id: string, close: "completeTask" | "wontDoTask"): Promise<Step> {
  const task = store.tasks.get(id) ?? { id, board_column: 2 } as Task;
  return undoable(store, task, { board_column: 3 }, async ({ board_column = 2, status }) => {
    const now = store.serverId(id);
    if (board_column === 3) return store[status === "wont_do" ? "wontDoTask" : status ? "completeTask" : close](now);
    await store.reopenTask(now);
    if (board_column !== 2) await store.updateTask(now, { board_column });
  });
}

// Completes a task and offers to reopen it. Resolves true on success. `task`
// and `others`, which can block it, are read from the server when this device
// doesn't hold them.
export function finishTask(store: Store, id: string, anyway = false, task = store.tasks.get(id), others: Task[] = []): Promise<boolean> {
  const blockers = task && !anyway ? openBlockers(task, (b) => store.tasks.get(b) ?? others.find((t) => t.id === b)) : [];
  if (blockers.length) {
    notice({ kind: "warning", text: blockedText(blockers.map((b) => b.title)), action: { label: "Done anyway", run: () => void finishTask(store, id, true, task) } });
    return Promise.resolve(false);
  }
  return attempt(async () => {
    // Completing a repeating task makes its next occurrence, which a reopen would leave behind.
    const repeats = !!task?.recurrence;
    const { undo, redo } = await closing(store, id, "completeTask");
    if (repeats) notice({ text: "Task done" });
    else notice({ text: "Task done", undo: { run: undo, redo }, merge: { key: "task.done", text: (n) => `${n} tasks done` } });
  });
}

// Closes a task as won't do and offers to reopen it, as finishTask does.
// Nothing waits on a task nobody will do, so blockers don't stop it.
export function skipTask(store: Store, id: string): Promise<boolean> {
  const task = store.tasks.get(id);
  return attempt(async () => {
    const repeats = !!task?.recurrence;
    const { undo, redo } = await closing(store, id, "wontDoTask");
    if (repeats) notice({ text: "Marked as won't do" });
    else notice({ text: "Marked as won't do", undo: { run: undo, redo }, merge: { key: "task.wont_do", text: (n) => `${n} tasks marked as won't do` } });
  });
}

// The words to show for a failure. The Api already words its errors for
// people (see UNREACHABLE and SERVER_FAULT in api.ts), so this only fills
// in for an error without a message.
export function errorText(e: unknown) {
  return (e as Error)?.message || "That didn't work. Try again.";
}

// Runs an action and shows an API failure as a note. Resolves true on
// success. A write that met a concurrent change gets "Try again", which
// sends it once more.
export async function attempt(action: () => unknown) {
  try {
    await action();
    return true;
  } catch (e) {
    if (e instanceof ApiError && e.retryable) notice({ kind: "failed", text: errorText(e), action: { label: "Try again", run: () => void attempt(action) } });
    else if (!(e instanceof Superseded)) notice({ kind: "failed", text: errorText(e) });
    return false;
  }
}
