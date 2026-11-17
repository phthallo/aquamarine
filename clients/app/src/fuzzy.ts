// Typo tolerance for words people write quickly: the edit distance with
// adjacent swaps (optimal string alignment), and the most a word of a given
// length may be off by.

// Edits from `a` to `b`, counting a swap of two neighbours as one; stops
// early and answers `max + 1` once it is over `max`.
export function typoDistance(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let least = i;
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, before[j - 2] + 1);
      row.push(d);
      least = Math.min(least, d);
    }
    if (least > max) return max + 1;
    before = last;
    last = row;
  }
  return last[b.length];
}

// One edit for words of 4 to 6 letters, two from 7; shorter words none.
export function typoAllowance(word: string, target: string) {
  const n = Math.min(word.length, target.length);
  return n >= 7 ? 2 : n >= 4 ? 1 : 0;
}

// Whether `typed` is the name `name` with one typo, in any case: both at
// least 4 letters, the same first letter.
export function typoName(typed: string, name: string) {
  const [a, b] = [typed.toLowerCase(), name.trim().toLowerCase()];
  if (a === b || Math.min(a.length, b.length) < 4 || a[0] !== b[0]) return false;
  return typoDistance(a, b, 1) <= 1;
}

// Whether `word` is `target` with a typo: same first letter, within the
// allowance, and not the target with an "s" added (a plural is another word).
export function typoOf(word: string, target: string) {
  const allow = typoAllowance(word, target);
  if (!allow || word === target || word[0] !== target[0] || word === `${target}s`) return false;
  return typoDistance(word, target, allow) <= allow;
}
