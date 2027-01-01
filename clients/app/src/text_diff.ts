import { unescaped } from "./references";

// `hunk` numbers each run of changed lines, so it can be kept or skipped
// alone; text both sides share inside a changed line carries it too.
export type Part = { op: "eq" | "del" | "ins"; text: string; hunk?: number };

// Past this many cells the table gets too big to build on every render;
// the diff falls back to one replacement.
const MAX_CELLS = 2_000_000;

type Op = { op: "eq"; i: number; j: number } | { op: "del"; i: number } | { op: "ins"; j: number };

// The changes from `before` to `after`, line by line. A changed line that
// is mostly the same as the one replacing it shows the words that changed;
// a moved line reads as one removal and one addition.
export function diffText(before: string, after: string): Part[] {
  const a = lines(before), b = lines(after);
  const ops = align(a.map(bare), b.map(bare));
  if (!ops) return [{ op: "del" as const, text: before, hunk: 0 }, { op: "ins" as const, text: after, hunk: 0 }].filter((p) => p.text);
  const out: Part[] = [];
  let hunk = 0;
  let dels: string[] = [], inss: string[] = [];
  const flush = () => {
    if (!dels.length && !inss.length) return;
    out.push(...block(dels, inss, hunk++));
    dels = [];
    inss = [];
  };
  for (const op of ops) {
    if (op.op === "del") dels.push(a[op.i]);
    else if (op.op === "ins") inss.push(b[op.j]);
    else {
      flush();
      const x = a[op.i], y = b[op.j];
      if (x === y) out.push({ op: "eq", text: x });
      else {
        // The same line, with a line break on one side only: the last one.
        out.push({ op: "eq", text: bare(x) });
        (x.endsWith("\n") ? dels : inss).push("\n");
      }
    }
  }
  flush();
  return join(out);
}

// How many separate changes there are.
export function hunks(parts: Part[]) {
  return new Set(parts.filter((p) => p.op !== "eq").map((p) => p.hunk)).size;
}

// `after`, with the hunks in `skipped` left as they were in `before`.
export function compose(parts: Part[], skipped: ReadonlySet<number>) {
  return parts.map((p) => {
    if (p.op === "eq") return p.text;
    const keep = p.hunk === undefined || !skipped.has(p.hunk);
    return (p.op === "ins") === keep ? p.text : "";
  }).join("");
}

function lines(s: string) {
  const out = s.split("\n").map((line, i, all) => (i < all.length - 1 ? `${line}\n` : line));
  if (out.at(-1) === "") out.pop();
  return out;
}

const bare = (line: string) => (line.endsWith("\n") ? line.slice(0, -1) : line);
// A link is one word, so that a change never cuts one. `a[0](b)` is code.
const LINK = String.raw`(?<![\w\`])(?:!?\[\[[^[\]|\n]+\|[^[\]\n]+\]\]|!?\[(?:\\.|[^[\]\\\n])*\]\((?:[^()\n]|\([^()\n]*\))*\))`;
const WORDS = new RegExp(String.raw`\s+|${LINK}|(?:[^\s![]|(?!${LINK})\S)+`, "g");
const words = (s: string) => s.match(WORDS) || [];

const CODE_OR_LINK = new RegExp(`\`[^\`\\n]*\`|${LINK}`, "g");
const labelOf = (found: string) => (found[0] === "`" ? found
  : unescaped(found.match(/^!?\[\[[^|]+\|(.+)\]\]$/)?.[1] ?? found.match(/^!?\[((?:\\.|[^\]\\])*)\]/)![1]!).trim() || found);

// The parts to show: a link as its label, without its address. One whose
// address alone changed stays as a removal and an addition. Code stays as it
// is written.
export function labelled(parts: Part[]): Part[] {
  // Whether a code block is open in each text, and whether its line has begun.
  const sides = { del: { code: false, begun: false }, ins: { code: false, begun: false } };
  return parts.map((part) => {
    const mine = part.op === "eq" ? [sides.del, sides.ins] : [sides[part.op]];
    const text = lines(part.text).map((line) => {
      const edge = /^[\s>]*(?:(?:[*+-]|\d+[.)])\s+)*(?:```|~~~)/.test(line);
      const code = mine.some((side) => side.code) || edge;
      for (const side of mine) {
        if (edge && !side.begun) side.code = !side.code;
        side.begun = !line.endsWith("\n");
      }
      return code ? line : line.replace(CODE_OR_LINK, labelOf);
    }).join("");
    return { ...part, text };
  });
}

// One run of changed lines. Removed and added lines are paired in order;
// a pair that is mostly the same shows its words, the rest show whole.
function block(dels: string[], inss: string[], hunk: number): Part[] {
  const out: Part[] = [];
  let del = "", ins = "";
  const flush = () => {
    if (del) out.push({ op: "del", text: del, hunk });
    if (ins) out.push({ op: "ins", text: ins, hunk });
    del = ins = "";
  };
  for (let k = 0; k < Math.max(dels.length, inss.length); k++) {
    const x = dels[k], y = inss[k];
    const inLine = x !== undefined && y !== undefined ? wordDiff(x, y) : null;
    if (inLine) {
      flush();
      out.push(...inLine.map((p) => ({ ...p, hunk })));
    } else {
      del += x ?? "";
      ins += y ?? "";
    }
  }
  flush();
  return out;
}

// The words that changed between two lines, or null when they share less
// than half their words.
function wordDiff(x: string, y: string): Part[] | null {
  const a = words(x), b = words(y);
  const ops = align(a, b);
  if (!ops) return null;
  const solid = (t: string) => /\S/.test(t);
  const shared = ops.filter((o) => o.op === "eq" && solid(a[o.i])).length;
  const total = a.filter(solid).length + b.filter(solid).length;
  if (!total || (2 * shared) / total < 0.5) return null;
  return merge(ops.map((o): Part => (o.op === "ins" ? { op: "ins", text: b[o.j] } : { op: o.op, text: a[o.i] })));
}

// A longest common subsequence of two token lists, as the steps from `a`
// to `b`; null when the lists are too long to compare.
function align(a: string[], b: string[]): Op[] | null {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const n = endA - start, m = endB - start;
  if ((n + 1) * (m + 1) > MAX_CELLS) return null;

  // lengths[i][j]: the longest common run of a[start + i..] and b[start + j..].
  const w = m + 1;
  const lengths = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lengths[i * w + j] = a[start + i] === b[start + j] ? lengths[(i + 1) * w + j + 1] + 1 : Math.max(lengths[(i + 1) * w + j], lengths[i * w + j + 1]);
    }
  }
  const out: Op[] = [];
  for (let k = 0; k < start; k++) out.push({ op: "eq", i: k, j: k });
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[start + i] === b[start + j]) { out.push({ op: "eq", i: start + i, j: start + j }); i++; j++; }
    else if (j < m && (i === n || lengths[i * w + j + 1] >= lengths[(i + 1) * w + j])) out.push({ op: "ins", j: start + j++ });
    else out.push({ op: "del", i: start + i++ });
  }
  for (let k = 0; k < a.length - endA; k++) out.push({ op: "eq", i: endA + k, j: endB + k });
  return out;
}

// Joins neighbours of the same kind, and puts each deletion before the
// insertion that replaces it. A space between two changed words joins
// them into one change, so a rewritten sentence reads as one.
function merge(parts: Part[]): Part[] {
  const out: Part[] = [];
  let del = "", ins = "";
  const flush = () => {
    if (del) out.push({ op: "del", text: del });
    if (ins) out.push({ op: "ins", text: ins });
    del = ins = "";
  };
  for (const [i, part] of parts.entries()) {
    const gap = part.op === "eq" && /^[^\S\n]+$/.test(part.text) && (del || ins) && parts[i + 1] && parts[i + 1].op !== "eq";
    if (gap) { del += part.text; ins += part.text; }
    else if (part.op === "del") del += part.text;
    else if (part.op === "ins") ins += part.text;
    else {
      flush();
      const last = out.at(-1);
      if (last?.op === "eq") last.text += part.text;
      else out.push({ ...part });
    }
  }
  flush();
  return out.filter((p) => p.text);
}

// Joins neighbours of the same kind and hunk.
function join(parts: Part[]): Part[] {
  const out: Part[] = [];
  for (const part of parts) {
    const last = out.at(-1);
    if (last && last.op === part.op && last.hunk === part.hunk) last.text += part.text;
    else if (part.text) out.push({ ...part });
  }
  return out;
}
