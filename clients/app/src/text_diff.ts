export type Part = { op: "eq" | "del" | "ins"; text: string };

// Past this many cells the word table gets too big to build on every
// render; the diff falls back to whole lines, then to one replacement.
const MAX_CELLS = 2_000_000;

// The changes from `before` to `after`, word by word.
export function diffText(before: string, after: string): Part[] {
  const words = (s: string) => s.match(/\s+|[^\s]+/g) || [];
  const lines = (s: string) => s.match(/[^\n]*\n|[^\n]+/g) || [];
  return merge(diffTokens(words(before), words(after)) ?? diffTokens(lines(before), lines(after)) ?? [
    { op: "del", text: before },
    { op: "ins", text: after }
  ]);
}

// Runs of changes with unchanged text between them.
export function hunks(parts: Part[]) {
  let count = 0;
  let inside = false;
  for (const part of parts) {
    if (part.op === "eq") inside = false;
    else if (!inside) { count++; inside = true; }
  }
  return count;
}

function diffTokens(a: string[], b: string[]): Part[] | null {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const x = a.slice(start, endA), y = b.slice(start, endB);
  if ((x.length + 1) * (y.length + 1) > MAX_CELLS) return null;

  // lengths[i][j]: the longest common run of x[i..] and y[j..].
  const w = y.length + 1;
  const lengths = new Uint32Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      lengths[i * w + j] = x[i] === y[j] ? lengths[(i + 1) * w + j + 1] + 1 : Math.max(lengths[(i + 1) * w + j], lengths[i * w + j + 1]);
    }
  }
  const out: Part[] = a.slice(0, start).map((text) => ({ op: "eq", text }));
  let i = 0, j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { out.push({ op: "eq", text: x[i] }); i++; j++; }
    else if (j < y.length && (i === x.length || lengths[i * w + j + 1] >= lengths[(i + 1) * w + j])) out.push({ op: "ins", text: y[j++] });
    else out.push({ op: "del", text: x[i++] });
  }
  for (const text of a.slice(endA)) out.push({ op: "eq", text });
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
