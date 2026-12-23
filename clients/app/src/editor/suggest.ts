import { partText, planText, type Block, type Extra, type Frame, type Line, type Plan, type Result, type SuggestionTracker } from "../suggestions";
import { NO_VALUES, placeValues, type ValueFrame, type ValueHooks } from "./line_values";

// Underlines and the plan label of suggestions while writing, for the rich
// editor (ProseMirror, suggest_rich.ts) and the source editor (CodeMirror,
// suggest_source.ts). Both only add decorations: the document is never
// changed by them. This part imports neither editor, so each stays in its
// own chunk.

export interface SuggestHooks {
  tracker: SuggestionTracker;
  on: () => boolean;
  focused: () => boolean;
  composing: () => boolean;
  // Adds what the tracker does not find (the AI's proposals, status lines)
  // to its result.
  layer?: (frame: Frame, result: Result) => Result;
  // The suggestions now shown, for the menu to find the one clicked.
  onResult: (result: Result) => void;
  // An underline was clicked; `key` is the suggestion's.
  onPick: (key: string, anchor: DOMRect) => void;
  // A line's button was clicked.
  onLine?: (key: string) => void;
  // A plan item about the underline `key` was clicked.
  onPlan?: (key: string, anchor: DOMRect) => void;
  // Answers of calculation lines; shown whether or not underlines are on.
  values?: ValueHooks;
}

// The answer offered at the caret, and the line whose answer was turned
// down, for one editor.
export interface ValueState { frame: ValueFrame; dismissed: string | null }

export function valueFrame(hooks: SuggestHooks, vs: ValueState, blocks: Block[], caret: number | null) {
  vs.frame = hooks.values ? placeValues(blocks, caret, hooks.values, vs.dismissed) : NO_VALUES;
  if (vs.frame.ghostLine !== vs.dismissed) vs.dismissed = null;
  return vs.frame;
}

export const EMPTY: Result = { visible: [], plan: null };

export const unchecked = { spellcheck: "false" };

export type Change = Pick<Frame, "history" | "pasted" | "edits">;

// A frame scans the whole note, which on a long one costs more than a
// keystroke may. Typing gets its frame once the keys pause for TYPING_PAUSE
// ms, or TYPING_MAX ms after the first key still waiting; meanwhile the
// last frame's underlines move with the text. Typing: a change of at most
// TYPED_SIZE characters.
export const TYPING_PAUSE = 120;
export const TYPING_MAX = 500;
export const TYPED_SIZE = 8;

// When the waiting typed edits get their frame, from when the first came.
export function typingWait(firstAt: number) {
  return Math.max(0, Math.min(TYPING_PAUSE, firstAt + TYPING_MAX - Date.now()));
}

// The plan label; an item with a key opens its underline's menu or card.
// Hidden from screen readers: Alt+Enter on the underline does the same.
function planElement(plan: Plan, hooks: SuggestHooks) {
  const el = document.createElement("span");
  el.className = "suggest-plan";
  el.contentEditable = "false";
  el.setAttribute("aria-hidden", "true");
  el.title = planText(plan);
  plan.items.forEach((item, i) => {
    if (i > 0) el.append(" · ");
    const span = document.createElement("span");
    for (const part of item.parts) {
      if (typeof part === "string") { span.append(part); continue; }
      const add = document.createElement("span");
      add.className = "suggest-add";
      add.textContent = partText(part);
      span.append(add);
    }
    const key = item.key;
    if (key && hooks.onPlan) {
      span.dataset.plan = key;
      span.addEventListener("mousedown", (e) => e.preventDefault());
      span.addEventListener("click", (e) => { e.preventDefault(); hooks.onPlan?.(key, span.getBoundingClientRect()); });
    }
    el.append(span);
  });
  return el;
}

const planId = (plan: Plan) => plan.items.map((i) => `${i.key ?? ""}=${i.parts.map(partText).join("")}`).join("\n");

// When each fading line was first drawn. Its element is redrawn whenever the
// plan label beside it changes, and the fade must not start over. The delay
// matches .suggest-line-fades in app.css.
const FADE_DELAY_MS = 2000;
const firstShown = new Map<string, number>();

function fadeDelay(line: Line) {
  const now = Date.now();
  const id = lineId(line);
  let at = firstShown.get(id);
  if (at === undefined) {
    if (firstShown.size >= 100) firstShown.delete(firstShown.keys().next().value!);
    firstShown.set(id, (at = now));
  }
  return `${FADE_DELAY_MS - (now - at)}ms`;
}

function lineElement(line: Line, hooks: SuggestHooks) {
  const el = document.createElement("span");
  el.className = line.fades ? "suggest-line suggest-line-fades" : "suggest-line";
  if (line.fades) el.style.animationDelay = fadeDelay(line);
  el.contentEditable = "false";
  el.dataset.line = line.key;
  el.append(line.text);
  if (line.title) el.title = line.title;
  const action = (label: string, key: string) => {
    el.append(" · ");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "suggest-line-action";
    button.textContent = label;
    button.addEventListener("mousedown", (e) => e.preventDefault());
    button.addEventListener("click", (e) => { e.preventDefault(); hooks.onLine?.(key); });
    el.append(button);
  };
  if (line.action) {
    action(line.action, line.key);
    if (line.offer) action(line.offer.label, line.offer.key);
  } else {
    el.setAttribute("role", "status");
  }
  return el;
}

const lineId = (line: Line) => `${line.key} ${line.text} ${line.action ?? ""} ${line.offer?.key ?? ""} ${line.title ?? ""}`;

// The plan label and lines after one paragraph, in one element so that on
// a wide page they can stand together in the margin beside it.
export interface Pills { at: number; plan: Plan | null; lines: Line[] }

export function pillsOf(result: Result): Pills[] {
  const out = new Map<number, Pills>();
  const at = (pos: number) => {
    let p = out.get(pos);
    if (!p) out.set(pos, (p = { at: pos, plan: null, lines: [] }));
    return p;
  };
  if (result.plan) at(result.plan.at).plan = result.plan;
  for (const line of result.lines ?? []) at(line.at).lines.push(line);
  return [...out.values()];
}

// The pills never take room in the text: they stand in the left margin when
// it has room for them, else in a small popup by their paragraph. Both
// are absolute (app.css), so the caret entering or leaving a paragraph
// never moves its text.
export const PILLS_GAP = 28;
// The widest a margin label grows before it wraps, and the least room it
// wraps into.
export const PILLS_WIDTH = 200;
const PILLS_MIN = 120;
const PILLS_EDGE = 8;

// Where the pills go, given their unwrapped width and the room between the
// pane's left edge and the text column's, less the gap beside the text.
export function pillsPlace(natural: number, room: number): { place: "margin" | "popup"; width: number } {
  const width = Math.min(natural, PILLS_WIDTH, room);
  return width > 0 && width >= Math.min(natural, PILLS_MIN) ? { place: "margin", width } : { place: "popup", width: 0 };
}

const pillsIds = new WeakMap<Element, { hooks: SuggestHooks; id: string }>();
// The popup the person closed with Escape, per editor, until its contents change.
const escaped = new WeakMap<SuggestHooks, string>();

export function pillsElement(pills: Pills, hooks: SuggestHooks) {
  const el = document.createElement("span");
  el.className = "suggest-pills";
  el.contentEditable = "false";
  // Set here, not only in app.css, so the pills are out of the text's flow
  // before any stylesheet has loaded.
  el.style.position = "absolute";
  el.addEventListener("mousedown", (e) => e.preventDefault());
  if (pills.plan) el.append(planElement(pills.plan, hooks));
  for (const line of pills.lines) el.append(lineElement(line, hooks));
  const id = pillsId(pills);
  pillsIds.set(el, { hooks, id });
  if (escaped.get(hooks) === id) el.dataset.escaped = "";
  // The editor puts the element in its paragraph after this returns.
  queueMicrotask(() => placePills(el));
  return el;
}

export const pillsId = (pills: Pills) => [pills.plan ? planId(pills.plan) : "", ...pills.lines.map(lineId)].join("\n");

const paneOf = (el: Element) => el.closest(".main, .widget-body") ?? el.closest(".doc");
const columnOf = (el: Element) => el.closest(".ProseMirror, .cm-content");

export function placePills(el: HTMLElement) {
  const block = el.parentElement;
  const column = columnOf(el);
  if (!el.isConnected || !block || !column) return;
  watch(column);
  const pane = paneOf(el)?.getBoundingClientRect();
  const col = column.getBoundingClientRect();
  const textLeft = col.left + (parseFloat(getComputedStyle(column).paddingLeft) || 0);
  el.dataset.place = "measure";
  el.style.removeProperty("left");
  el.style.removeProperty("width");
  const natural = Math.ceil(el.getBoundingClientRect().width);
  const room = pane ? Math.floor(textLeft - PILLS_GAP - PILLS_EDGE - pane.left) : 0;
  const { place, width } = pillsPlace(natural, room);
  el.dataset.place = place;
  if (place === "margin") {
    el.style.width = `${width}px`;
    el.style.left = `${textLeft - PILLS_GAP - width - block.getBoundingClientRect().left}px`;
    return;
  }
  // Over the line above the paragraph, where the person is not typing,
  // unless the pane's top edge leaves no room there.
  const top = block.getBoundingClientRect().top - (pane?.top ?? 0);
  el.dataset.side = top >= el.getBoundingClientRect().height + PILLS_EDGE ? "above" : "below";
}

// Places every pills element again when the text column or its pane resizes.
let observer: ResizeObserver | null = null;
const watched = new WeakSet<Element>();
function watch(column: Element) {
  if (watched.has(column) || typeof ResizeObserver !== "function") return;
  observer ??= new ResizeObserver((entries) => {
    for (const e of entries) {
      if (!e.target.isConnected) { observer!.unobserve(e.target); watched.delete(e.target); continue; }
      e.target.querySelectorAll<HTMLElement>(".suggest-pills").forEach(placePills);
    }
  });
  watched.add(column);
  observer.observe(column);
  const pane = paneOf(column);
  if (pane && !watched.has(pane)) { watched.add(pane); observer.observe(pane); }
}

export const plainEscape = (e: KeyboardEvent) => e.key === "Escape" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;

// Escape closes the plan label's popup. True when it did.
export function escapePills(root: Element) {
  let closed = false;
  for (const el of root.querySelectorAll<HTMLElement>('.suggest-pills[data-place="popup"]:not([data-escaped])')) {
    const known = pillsIds.get(el);
    if (!known || !el.querySelector(".suggest-plan")) continue;
    escaped.set(known.hooks, known.id);
    el.dataset.escaped = "";
    closed = true;
  }
  return closed;
}

// A press on a match of the device or on a mistake opens it. The words of the
// AI's proposals and outdated records only place the caret: their dot in the
// margin opens those.
export function picked(event: Event, hooks: SuggestHooks) {
  const e = event as MouseEvent;
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const target = e.target as HTMLElement | null;
  const local = target?.closest?.<HTMLElement>(".suggest[data-suggest]");
  if (local) { hooks.onPick(local.dataset.suggest!, local.getBoundingClientRect()); return; }
  const check = target?.closest?.<HTMLElement>(".suggest-check[data-suggest-extra]");
  if (check) hooks.onPick(check.dataset.suggestExtra!, check.getBoundingClientRect());
}

// The tracker's frame, with the layer's additions.
export function resultFor(hooks: SuggestHooks, frame: Frame) {
  const result = hooks.tracker.update(frame);
  return hooks.layer ? hooks.layer(frame, result) : result;
}

export const extraClass = (x: Extra) => `suggest-${x.style}`;
