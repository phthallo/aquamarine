// Where a highlight's passage is on a page's text: the quote, with up to
// CONTEXT characters on each side to tell repeats apart. Whitespace is
// compared collapsed, because a PDF's text layer breaks lines and joins
// spans in ways a new version of the file may not repeat.

export const CONTEXT = 32;

export interface TextAnchor { quote: string; prefix: string; suffix: string }

const squash = (s: string) => s.replace(/\s+/g, " ");

// `text` collapsed, with each collapsed position's index in `text`. A run of
// whitespace becomes one space, at the run's first character.
export function collapse(text: string): { text: string; at: number[] } {
  let out = "";
  const at: number[] = [];
  let space = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (/\s/.test(c)) {
      if (space) continue;
      space = true;
      out += " ";
    } else {
      space = false;
      out += c;
    }
    at.push(i);
  }
  return { text: out, at };
}

// The anchor of `text.slice(start, end)`.
export function anchorOf(text: string, start: number, end: number): TextAnchor {
  return {
    quote: squash(text.slice(start, end)).trim(),
    prefix: squash(text.slice(Math.max(0, start - CONTEXT * 2), start)).slice(-CONTEXT),
    suffix: squash(text.slice(end, end + CONTEXT * 2)).slice(0, CONTEXT)
  };
}

// Characters `a` and `b` share at the end (`fromEnd`) or the start.
function shared(a: string, b: string, fromEnd: boolean) {
  let n = 0;
  const max = Math.min(a.length, b.length);
  while (n < max && (fromEnd ? a[a.length - 1 - n] === b[b.length - 1 - n] : a[n] === b[n])) n++;
  return n;
}

// The range of `text` the anchor marks now: of each place the quote is,
// the one whose surroundings match the kept context best. Null when the
// quote is no longer there.
export function findAnchor(text: string, anchor: TextAnchor): { start: number; end: number } | null {
  const quote = squash(anchor.quote).trim();
  if (!quote) return null;
  const flat = collapse(text);
  let best: { start: number; end: number; score: number } | null = null;
  for (let i = flat.text.indexOf(quote); i !== -1; i = flat.text.indexOf(quote, i + 1)) {
    const before = flat.text.slice(Math.max(0, i - CONTEXT), i);
    const after = flat.text.slice(i + quote.length, i + quote.length + CONTEXT);
    const score = shared(before, anchor.prefix, true) + shared(after, anchor.suffix, false);
    if (!best || score > best.score) {
      const last = i + quote.length - 1;
      best = { start: flat.at[i]!, end: flat.at[last]! + 1, score };
    }
  }
  return best && { start: best.start, end: best.end };
}
