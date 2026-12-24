// mergeLines, and where both sides changed the same one line, the same merge
// on that line's words. Null when an unchanged word does not separate every
// two edits, or when the line's text may not be prose.
import { lines, merge, same } from "./text_merge";

// A word with the white space after it, so that edits to neighbouring words
// touch. A link or code span is one word, since a mix of two edits to one
// would point somewhere neither side chose.
const words = (line: string) => line.match(/^\s+|(?:\[\[[^\]]*\]\]|\[[^\]]*\]\([^)]*\)|`[^`]*`|\S)+\s*/g) ?? [];

const FENCE = /^[\s>]*(?:[-*+]\s+|\d+[.)]\s+)*(`{3,}|~{3,})(.*)/;

// Whether line `at` is outside frontmatter, code fences and tables.
function prose(text: string[], at: number) {
  let front = text[0].trimEnd() === "---", fence = "";
  for (let i = front ? 1 : 0; i <= at; i++) {
    if (front) {
      if (text[i].trimEnd() === "---") front = false;
      if (i === at) return false;
      continue;
    }
    const [, mark, rest] = FENCE.exec(text[i]) ?? [];
    if (mark && (fence ? mark.startsWith(fence) && !rest.trim() : !rest.includes("`"))) {
      fence = fence ? "" : mark;
      if (i === at) return false;
    }
  }
  return !front && !fence && !text[at].replace(/\[\[[^\]]*\]\]/g, "").includes("|");
}

type Texts = [string[], string[], string[]];

function settleWords(texts: Texts, runs: string[][], starts: number[]) {
  if (same(runs[1], runs[2])) return runs[1];
  if (runs.some((run) => run.length !== 1) || !texts.every((text, i) => prose(text, starts[i]))) return null;
  // Words that both sides changed are never merged, even to the same text:
  // a sentence both moved would otherwise appear twice.
  const [b, m, t] = runs.map(([line]) => words(line));
  const merged = merge(b, m, t, () => null);
  return merged == null ? null : [merged];
}

export function mergeWords(base: string, mine: string, theirs: string): string | null {
  const texts = [base, mine, theirs].map(lines) as Texts;
  return merge(...texts, (runs, starts) => settleWords(texts, runs, starts));
}

function counts(list: string[]) {
  const out = new Map<string, number>();
  for (const item of list) out.set(item, (out.get(item) ?? 0) + 1);
  return out;
}

// `a` without the items of `b`. Each copy in `b` takes out one copy.
function without(a: string[], b: string[]) {
  const left = counts(b);
  return a.filter((item) => {
    const n = left.get(item) ?? 0;
    left.set(item, n - 1);
    return n <= 0;
  });
}

// This side's lines, without the ones the other side took out, then the
// lines that only the other side added.
const bothRuns = ([was, mine, theirs]: string[][]) =>
  [...without(mine, without(was, theirs)), ...without(without(theirs, was), without(mine, was))];

// A run that both sides changed. Lines are paired one by one where neither
// side moved any, so each keeps its place.
function settleRun(texts: Texts, known: Set<string>, runs: string[][], starts: number[]) {
  const [was, mine, theirs] = runs;
  if (same(mine, theirs)) return mine;
  const moved = (side: string[]) => side.length !== was.length || side.some((line, i) => line !== was[i] && known.has(line));
  if (moved(mine) || moved(theirs)) return bothRuns(runs);
  return was.flatMap((line, i) => {
    if (mine[i] === line) return theirs[i];
    if (theirs[i] === line) return mine[i];
    return settleWords(texts, runs.map((run) => [run[i]]), starts.map((at) => at + i)) ?? [mine[i], theirs[i]];
  });
}

// A line that one side moved can be left out of one run and not be in
// another, or be in two. This gives each line of `base` the number of copies
// that the two edits leave it.
function settleCounts(out: string[], [base, mine, theirs]: Texts) {
  const [had, here, there, got] = [base, mine, theirs, out].map(counts);
  for (const [line, n] of had) {
    if (!line.trim()) continue;
    const m = here.get(line) ?? 0, t = there.get(line) ?? 0;
    const both = m + t - n;
    // Two sides that both took copies out, or both added some, may have done
    // it to the same copy.
    const least = m <= n && t <= n ? Math.min(m, t) : m >= n && t >= n ? Math.max(m, t) : both;
    const most = Math.max(least, both);
    const side = t > m ? theirs : mine;
    let now = got.get(line) ?? 0;
    for (; now > most; now--) out.splice(out.lastIndexOf(line), 1);
    for (; now < least; now++) {
      let at = side.lastIndexOf(line) - 1;
      while (at >= 0 && !out.includes(side[at])) at--;
      out.splice(at < 0 ? 0 : out.lastIndexOf(side[at]) + 1, 0, line);
    }
  }
  return out;
}

// Windows line breaks are no difference. A line added after an unfinished
// last line is not an edit to that line.
const noteLines = (text: string) => lines(text.replace(/\r\n/g, "\n").replace(/[^\n]$/, "$&\n"));

// mergeWords for text with no conflict copy: where both sides changed the
// same words, both versions stay, this side's first. A line that neither
// side took out always stays. Texts too far apart to compare in order get the
// lines added in `theirs` at the end.
export function mergeKeepingBoth(base: string, mine: string, theirs: string): string {
  const texts = [base, mine, theirs].map(noteLines) as Texts;
  const known = new Set(texts[0]);
  const merged = merge(...texts, (runs, starts) => settleRun(texts, known, runs, starts));
  const out = settleCounts(merged == null ? bothRuns(texts) : lines(merged), texts).join("");
  return (mine || theirs).endsWith("\n") ? out : out.replace(/\n$/, "");
}

// Whether `theirs` was written on top of `mine`: it has none of the lines
// `mine` took out of `base`, and each line `mine` added, as it was or with
// more words after it.
export function holdsEdit(base: string, mine: string, theirs: string) {
  const [was, sent, now] = [base, mine, theirs].map(noteLines);
  const plain = (line: string) => line.trim().split(/\s+/);
  const added = without(sent, was).filter((line) => line.trim());
  const others = without(now, was).map(plain);
  return added.length > 0 && !without(without(was, sent), without(was, now)).length
    && added.every((line) => others.some((other) => plain(line).every((word, at) => word === other[at])));
}
