import { stampLength } from "./journal";
import { matches } from "./text_merge";

const BOX = /^(\s*(?:(?:[-*+]|\d+[.)])\s+)+\[)[ xX](?=\])/;

// A checkbox line of a note, or of a journal entry after its stamp, ticked or
// cleared. Any other line is answered as it is.
export function withMark(line: string, done: boolean) {
  const from = stampLength(line);
  return line.slice(0, from) + line.slice(from).replace(BOX, (_, before: string) => before + (done ? "x" : " "));
}

// The line of `now` that line `at` of `was` became, whatever its box says.
// Null when it is gone, or when lines like it came or went, which leaves open
// which one it is.
export function lineNow(was: string, now: string, at: number): number | null {
  if (was === now) return at;
  const [a, b] = [was, now].map((body) => body.split("\n").map((line) => withMark(line, false)));
  const alike = (lines: string[]) => lines.filter((line) => line === a[at]).length;
  return alike(a) === alike(b) ? matches(a, b)?.get(at) ?? null : null;
}

// `theirs` with the boxes that `mine` ticked or cleared since `base`. Null when
// `mine` changed anything else, or when one of those lines is not in `theirs`.
export function mergeMarks(base: string, mine: string, theirs: string): string | null {
  const [was, now, out] = [base, mine, theirs].map((body) => body.split("\n"));
  if (was.length !== now.length) return null;
  for (const [i, line] of now.entries()) {
    if (line === was[i]) continue;
    const open = withMark(line, false);
    const at = open === withMark(was[i], false) ? lineNow(base, theirs, i) : null;
    if (at == null) return null;
    out[at] = withMark(out[at], line !== open);
  }
  return out.join("\n");
}
