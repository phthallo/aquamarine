import { type Block, type Extra, type Frame, type Result, type SuggestionTracker } from "../suggestions";
import { NO_VALUES, placeValues, type ValueFrame, type ValueHooks } from "./line_values";

// Suggestions while writing, for the rich editor (ProseMirror,
// suggest_rich.ts) and the source editor (CodeMirror, suggest_source.ts).
// Both only add decorations: the document is never changed by them. This
// part imports neither editor, so each stays in its own chunk.

// The part of a rectangle a card is placed by.
export type Anchor = Pick<DOMRect, "top" | "bottom" | "left">;

export interface SuggestHooks {
  tracker: SuggestionTracker;
  on: () => boolean;
  focused: () => boolean;
  composing: () => boolean;
  // Adds what the tracker does not find (the AI's proposals) to its result.
  layer?: (frame: Frame, result: Result) => Result;
  // The suggestions now shown.
  onResult: (result: Result) => void;
  // A mistake's words were clicked; `key` is the mistake's.
  onPick: (key: string, anchor: Anchor) => void;
  // Answers of calculation lines; shown whether or not suggestions are on.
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

export const EMPTY: Result = { visible: [] };

export const unchecked = { spellcheck: "false" };

export type Change = Pick<Frame, "history" | "pasted" | "edits">;

// A frame scans the whole note, which on a long one costs more than a
// keystroke may. Typing gets its frame once the keys pause for TYPING_PAUSE
// ms, or TYPING_MAX ms after the first key still waiting; meanwhile the
// last frame's marks move with the text. Typing: a change of at most
// TYPED_SIZE characters.
export const TYPING_PAUSE = 120;
export const TYPING_MAX = 500;
export const TYPED_SIZE = 8;

// When the waiting typed edits get their frame, from when the first came.
export function typingWait(firstAt: number) {
  return Math.max(0, Math.min(TYPING_PAUSE, firstAt + TYPING_MAX - Date.now()));
}

// A press on a mistake opens it. The words of the other suggestions only
// place the caret: their paragraph's dot in the margin opens those.
export function picked(event: Event, hooks: SuggestHooks) {
  const e = event as MouseEvent;
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const check = (e.target as HTMLElement | null)?.closest?.<HTMLElement>(".suggest-check[data-suggest-extra]");
  if (check) hooks.onPick(check.dataset.suggestExtra!, check.getBoundingClientRect());
}

// The tracker's frame, with the layer's additions.
export function resultFor(hooks: SuggestHooks, frame: Frame) {
  const result = hooks.tracker.update(frame);
  return hooks.layer ? hooks.layer(frame, result) : result;
}

export const extraClass = (x: Extra) => `suggest-${x.style}`;

// The clear room beside text drawn after a paragraph's last word.
const AFTER_GAP = 12;

// Where something `width` wide stands after the last word of the text block
// `el` without covering its text or an answer on that line, `used` past the
// words; null when the line has no room for it. `start` and `end` are the
// caret's places at the block's two ends, which tell right-to-left text.
export function afterText(el: HTMLElement, start: DOMRect, end: DOMRect, width: number, used = 0): { left: number; top: number; height: number } | null {
  const range = el.ownerDocument.createRange();
  if (!range.getClientRects || !width || !end.height) return null;
  range.selectNodeContents(el);
  const box = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const left = box.left + (parseFloat(style.paddingLeft) || 0);
  const right = box.right - (parseFloat(style.paddingRight) || 0);
  const rtl = Math.abs(start.left - right) < Math.abs(start.left - left);
  const along = (x: number) => (rtl ? right - x : x - left);
  const middle = end.top + end.height / 2;
  const taken = [...range.getClientRects()]
    .filter((r) => r.width > 0 && r.top < middle && r.bottom > middle)
    .map((r) => { const a = along(r.left), b = along(r.right); return { from: Math.min(a, b), to: Math.max(a, b) }; })
    .sort((a, b) => a.from - b.from);
  const need = AFTER_GAP + width;
  let at = along(end.left);
  for (const t of taken) if (t.from - at < used + need + AFTER_GAP) at = Math.max(at, t.to);
  at += used;
  if (at + need > right - left) return null;
  return { left: rtl ? right - at - need : left + at + AFTER_GAP, top: end.top, height: end.height };
}
