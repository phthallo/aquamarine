// mergeLines, and where both sides changed the same one line, the same merge
// on that line's words. Null when an unchanged word does not separate every
// two edits, or when the line's text may not be prose. Loaded only when
// mergeLines gives up.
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

export function mergeWords(base: string, mine: string, theirs: string): string | null {
  const texts = [base, mine, theirs].map(lines) as [string[], string[], string[]];
  return merge(...texts, (runs, starts) => {
    if (same(runs[1], runs[2])) return runs[1];
    if (runs.some((run) => run.length !== 1) || !texts.every((text, i) => prose(text, starts[i]))) return null;
    // Words that both sides changed are never merged, even to the same text:
    // a sentence both moved would otherwise appear twice.
    const [b, m, t] = runs.map(([line]) => words(line));
    const merged = merge(b, m, t, () => null);
    return merged == null ? null : [merged];
  });
}
