// Find and replace in a note. The rich editor, the Markdown editor and the
// reader each have a finder; screens/note_find.tsx drives whichever is open.

export interface FindQuery { text: string; matchCase: boolean }

// `now` is the current match's place from 1, or 0 with no match. `fixed`:
// Replace leaves the current match as it is.
export interface FindStatus { count: number; now: number; fixed: boolean }

export interface Replaced {
  replaced: number;
  links: number;
  // Other places left, such as a block shown from its Markdown.
  others: number;
  // Each answers how many places it left, edited since.
  undo: () => number;
  redo: () => number;
  // Settles once the editor no longer holds the text that was changed.
  gone: Promise<void>;
}

export interface Finder {
  search(query: FindQuery | null): void;
  // `loaded`: the text was replaced by one from elsewhere.
  watch(report: (status: FindStatus, loaded?: boolean) => void): void;
  step(by: 1 | -1): void;
  // Absent where the text can't be edited.
  replace?(text: string): void;
  replaceAll?(text: string): Replaced | null;
  // Shows the current match, such as by unfolding the text it is in, and
  // answers its place in the window.
  rect(): DOMRect | null;
  selected(): string;
  // Puts focus in the note at the current match.
  focus(): void;
  // The reader's, once its text is gone: takes its marks away.
  stop?(): void;
}

// How long typing pauses before an editor searches its text again.
export const PAUSE = 150;

// Combining accents. Other marks are vowels of their own, as in हिन्दी.
const ACCENTS = "\\u0300-\\u036F\\u1AB0-\\u1AFF\\u1DC0-\\u1DFF\\u20D0-\\u20FF\\u3099\\u309A\\uFE20-\\uFE2F";

// Any space matches any other, such as a non-breaking one. Part of a
// character is no match: 👍 in 👍🏽, or e in an é of two characters. The
// selector that makes ❤ an emoji goes with it.
export function pattern(query: FindQuery | null): RegExp | null {
  if (!query?.text) return null;
  const words = query.text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&").replace(/[^\S\r\n]/g, "[^\\S\\r\\n]");
  return new RegExp(`(?<!\\u200D)${words}\\uFE0F?(?![${ACCENTS}\\p{Emoji_Modifier}\\u200D\\uFE0F])`, query.matchCase ? "gu" : "giu");
}

export function* occurrences(text: string, find: RegExp): Generator<[from: number, to: number]> {
  for (const m of text.matchAll(find)) yield [m.index, m.index + m[0].length];
}

// The first match at or after `anchor`, or the first of all.
export function indexAt(matches: { from: number }[], anchor: number) {
  const at = matches.findIndex((m) => m.from >= anchor);
  return at < 0 ? (matches.length ? 0 : -1) : at;
}

export const stepped = (at: number, by: number, count: number) => (count ? (at + by + count) % count : -1);

// The match a search again starts from. Not the anchor while the matches are
// up to date: typing can then have moved the match past other text.
export const placeOf = (s: { stale: boolean; matches: { from: number }[]; at: number; anchor: number }) => (s.stale ? s.anchor : s.matches[s.at]?.from ?? s.anchor);

// A place that Replace all changed: the text it put there, the text that was
// there before, and the text there at the moment. Matches that touch are one
// spot of several `places`: the editor's own undo puts them back as one text.
export interface Spot { from: number; to: number; now: string; before: string; text: string; places: number }
export const placesIn = (all: { places: number }[]) => all.reduce((sum, s) => sum + s.places, 0);
export interface Edit { from: number; to: number; text: string }

// Follows `spots`, in order, through edits made one after the other. A spot
// is dropped once an edit takes away text across one of its ends. Text typed
// right beside a spot stays outside it, unless it brings back `now` or
// `before`, as the editor's own undo and redo do.
export function follow<S extends Spot>(spots: S[], edits: Edit[]): S[] {
  let left = spots.map((s) => ({ ...s }));
  for (const { from, to, text } of edits) {
    const by = text.length - (to - from);
    let dropped = false;
    for (const s of left) {
      if (from > s.to) continue;
      if (to < s.from) { s.from += by; s.to += by; continue; }
      const inside = from >= s.from && to <= s.to;
      if (s.text ? !inside && from < s.to && to > s.from : from < to) { s.from = -1; dropped = true; continue; }
      const known = (t: string) => t === s.now || t === s.before;
      const whole = inside ? s.text.slice(0, from - s.from) + text + s.text.slice(to - s.from) : "";
      const beside = from === to && (from === s.from || from === s.to);
      if (inside && (!beside || (known(whole) && !(s.text && known(s.text))))) { s.to += by; s.text = whole; }
      else if (s.text && to === s.from) { s.from += by; s.to += by; }
    }
    if (dropped) left = left.filter((s) => s.from >= 0);
  }
  return left;
}

// The place `rect` answers, once a code block or table that scrolls sideways
// around `el` shows it.
export function sideways(el: Element, rect: () => DOMRect) {
  for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
    if (box.scrollWidth <= box.clientWidth || !/auto|scroll/.test(getComputedStyle(box).overflowX)) continue;
    const at = rect();
    const seen = box.getBoundingClientRect();
    if (at.left < seen.left || at.right > seen.right) box.scrollLeft += at.left - seen.left - seen.width / 4;
    break;
  }
  return rect();
}

export function ending() {
  let end!: () => void;
  const gone = new Promise<void>((done) => { end = done; });
  return { gone, end };
}
