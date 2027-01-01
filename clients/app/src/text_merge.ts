// Three-way merge of a note's text, line by line, as `git merge-file`
// does: where only one side changed a run of lines, that side's lines win.
// Null when both sides changed the same lines differently, or when the
// texts are too far apart to compare cheaply.

// Past this many cells the comparison of the changed middle gives up.
const MAX_CELLS = 2_000_000;

export function lines(s: string) {
  if (!s) return [];
  const out = s.split("\n").map((line) => `${line}\n`);
  // The last piece has no line break after it.
  out[out.length - 1] = out[out.length - 1].slice(0, -1);
  if (out[out.length - 1] === "") out.pop();
  return out;
}

// For each line of `a` kept in `b`, its index in `b`: a longest common
// subsequence, after the lines both share at the start and end.
export function matches(a: string[], b: string[]): Map<number, number> | null {
  const out = new Map<number, number>();
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    out.set(start, start);
    start++;
  }
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  for (let i = endA; i < a.length; i++) out.set(i, i - endA + endB);
  const n = endA - start, m = endB - start;
  if (!n || !m) return out;
  // Myers' O((N+M)D) diff of the middle, keeping each round's furthest
  // points to walk back through.
  const max = n + m, size = 2 * max + 1;
  const v = new Int32Array(size);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    if ((d + 1) * size > MAX_CELLS) return null;
    trace.push(v.slice());
    for (let diag = -d; diag <= d; diag += 2) {
      let x = diag === -d || (diag !== d && v[max + diag - 1] < v[max + diag + 1]) ? v[max + diag + 1] : v[max + diag - 1] + 1;
      let y = x - diag;
      while (x < n && y < m && a[start + x] === b[start + y]) { x++; y++; }
      v[max + diag] = x;
      if (x >= n && y >= m) { found = d; break; }
    }
  }
  let x = n, y = m;
  for (let d = found; d > 0; d--) {
    const before = trace[d], diag = x - y;
    const prev = diag === -d || (diag !== d && before[max + diag - 1] < before[max + diag + 1]) ? diag + 1 : diag - 1;
    const px = before[max + prev], py = px - prev;
    while (x > px && y > py) { x--; y--; out.set(start + x, start + y); }
    x = px;
    y = py;
  }
  while (x > 0 && y > 0) { x--; y--; out.set(start + x, start + y); }
  return out;
}

export const same = (x: string[], y: string[]) => x.length === y.length && x.every((line, i) => line === y[i]);

// What a line is to the ones around it: its indent and quotes, its bullet or
// number, and whether it is a table's, a fence, a marker or HTML.
const shapeOf = (line: string) => {
  const [, lead, mark, rest] = /^((?:[ \t]|>)*)([-*+](?=\s)|\d+[.)](?=\s))?(.*)/.exec(line)!;
  const own = /^\s*(?:`{3,}|~{3,}|%%|\$\$|<|\||#{1,6}(?=\s)|(?:[-*_=]\s*){2,}$)/.exec(rest);
  return `${lead}\0${mark?.replace(/\d+/, "1") ?? ""}\0${own?.[0].trim() ?? ""}\0${rest.trim() ? "" : "blank"}`;
};
const sameShape = (x: string[], y: string[]) => x.length === y.length
  && x.every((line, i) => shapeOf(line) === shapeOf(y[i]) && line.endsWith("\n") === y[i].endsWith("\n"));

// A paragraph that only one side added right above or below lines that the
// other side changed the words of, with the changed ones. Null when `added`
// isn't that: a line added without a blank one between may belong with the line
// it is at. So may one beside lines that were split, joined, removed or made
// something else, which can change what the paragraph is part of.
const beside = (was: string[], changed: string[], added: string[]) => {
  const more = added.length - was.length;
  if (!was.length || more <= 0 || !sameShape(was, changed)) return null;
  if (!added[more - 1].trim() && same(added.slice(more), was)) return [...added.slice(0, more), ...changed];
  if (!added[was.length].trim() && same(added.slice(0, was.length), was)) return [...changed, ...added.slice(was.length)];
  return null;
};

export const mergeLines = (base: string, mine: string, theirs: string) =>
  merge(lines(base), lines(mine), lines(theirs), ([was, m, t]) => (same(m, t) ? m : beside(was, m, t) ?? beside(was, t, m)));

// `both` settles a run that both sides changed: it takes the run in `b`, `m`
// and `t` and where each starts, and returns the merged run, or null to give up.
export function merge(b: string[], m: string[], t: string[], both: (runs: string[][], starts: number[]) => string[] | null): string | null {
  const inMine = matches(b, m), inTheirs = matches(b, t);
  if (!inMine || !inTheirs) return null;
  const out: string[] = [];
  let i = 0, j = 0, k = 0;
  for (;;) {
    // The next base line both sides kept, past where each side is.
    let x = i;
    while (x < b.length && !(inMine.has(x) && inTheirs.has(x) && inMine.get(x)! >= j && inTheirs.get(x)! >= k)) x++;
    const jx = x < b.length ? inMine.get(x)! : m.length;
    const kx = x < b.length ? inTheirs.get(x)! : t.length;
    const was = b.slice(i, x), mineNow = m.slice(j, jx), theirsNow = t.slice(k, kx);
    if (same(mineNow, was)) out.push(...theirsNow);
    else if (same(theirsNow, was)) out.push(...mineNow);
    else {
      const merged = both([was, mineNow, theirsNow], [i, j, k]);
      if (!merged) return null;
      out.push(...merged);
    }
    if (x >= b.length) break;
    out.push(b[x]);
    i = x + 1;
    j = jx + 1;
    k = kx + 1;
  }
  return out.join("");
}
