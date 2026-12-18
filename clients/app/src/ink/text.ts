// The visible text of an inked container, as one string with UTF-16 offsets
// (what aquamarine-core's ink module anchors to), and the boxes of its
// characters as laid out now. A task's notes field is a textarea, which has
// no text nodes to measure, so it is measured through a copy laid out the
// same way (./mirror.ts).

export interface TextModel {
  text: string;
  nodes: Text[];
  // The offset each node starts at.
  starts: number[];
}

// Elements inside the root whose text is not part of what the ink is
// anchored to: the surface's own tools, layer, copy and Loose ink.
const SKIP = "script, style, [data-ink-skip], .ink-surface-layer, .ink-tools, .ink-loose, .ink-mirror";

export function readText(root: Node): TextModel {
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = "";
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => {
      const skipped = n.parentElement?.closest(SKIP);
      return skipped && skipped !== root && root.contains(skipped) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    }
  });
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    nodes.push(n);
    starts.push(text.length);
    text += n.data;
  }
  return { text, nodes, starts };
}

// The node and offset in it of a text offset.
function locate(model: TextModel, offset: number): [Text, number] | null {
  const { nodes, starts } = model;
  if (!nodes.length) return null;
  let lo = 0, hi = nodes.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid; else hi = mid - 1;
  }
  return [nodes[lo], Math.min(offset - starts[lo], nodes[lo].length)];
}

// The text offset of a node and offset in it, or null for a node outside.
function offsetOf(model: TextModel, node: Node, at: number): number | null {
  const i = model.nodes.indexOf(node as Text);
  return i < 0 ? null : model.starts[i] + at;
}

// The text offset under a point in client pixels, or null.
export function offsetAt(model: TextModel, x: number, y: number): number | null {
  const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
  let found: number | null = null;
  if (doc.caretPositionFromPoint) {
    const p = doc.caretPositionFromPoint(x, y);
    if (p) found = offsetOf(model, p.offsetNode, p.offset);
  } else {
    const r = document.caretRangeFromPoint?.(x, y);
    if (r) found = offsetOf(model, r.startContainer, r.startOffset);
  }
  return found ?? nearest(model, x, y);
}

// The character nearest a point, measured one by one: for text the caret
// APIs don't reach, such as the hidden copy of a textarea's value. Text
// nodes farther off than the best so far are skipped whole.
function nearest(model: TextModel, x: number, y: number): number | null {
  const range = document.createRange();
  let best: number | null = null;
  let distance = Infinity;
  for (let n = 0; n < model.nodes.length; n++) {
    const node = model.nodes[n];
    range.selectNodeContents(node);
    const whole = range.getBoundingClientRect();
    const away = y < whole.top ? whole.top - y : y > whole.bottom ? y - whole.bottom : 0;
    if (away * 4 > distance) continue;
    for (let i = 0; i < node.length; i++) {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const r = range.getBoundingClientRect();
      if (!r.width && !r.height) continue;
      const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      // A character on the same line wins over a nearer one above or below.
      const d = dy * 4 + dx;
      if (d < distance) {
        distance = d;
        best = model.starts[n] + i;
        if (!d) return best;
      }
    }
  }
  return best;
}

const ems = new WeakMap<Element, number>();
function emOf(el: Element | null): number {
  if (!el) return 16;
  let em = ems.get(el);
  if (em === undefined) {
    em = parseFloat(getComputedStyle(el).fontSize) || 16;
    ems.set(el, em);
  }
  return em;
}

// Rows of left, right, top, em and line for each character of start..end,
// in pixels from `origin`. A character with no box (collapsed space, hidden)
// takes its neighbour's. Lines are counted from 0 where the text moves back
// left or down past the line before.
export function charBoxes(model: TextModel, start: number, end: number, origin: { left: number; top: number }): Float64Array {
  const n = Math.max(0, end - start);
  const out = new Float64Array(n * 5);
  const range = document.createRange();
  let line = 0;
  let prev: DOMRect | null = null;
  let last = -1;
  let first = -1;
  for (let i = 0; i < n; i++) {
    const at = locate(model, start + i);
    let rect: DOMRect | null = null;
    if (at) {
      const [node, k] = at;
      const code = node.data.charCodeAt(k);
      // The second half of a surrogate pair shares the first one's box.
      if (code >= 0xdc00 && code < 0xe000 && last >= 0) {
        out.copyWithin(i * 5, last * 5, last * 5 + 5);
        continue;
      }
      const width = code >= 0xd800 && code < 0xdc00 ? 2 : 1;
      range.setStart(node, k);
      range.setEnd(node, Math.min(node.length, k + width));
      const rects = range.getClientRects();
      for (const r of rects) if (r.width > 0 || r.height > 0) { rect = r; break; }
      if (rect) {
        if (prev && (rect.left < prev.right - 1 && rect.top >= prev.top + prev.height / 2)) line++;
        else if (prev && rect.top >= prev.bottom - 1) line++;
        prev = rect;
        const em = emOf(node.parentElement);
        // The em square in the middle of the character's box, which also
        // holds the font's ascent and descent: an underline just under the
        // words is then nearer them than the next line.
        out.set([rect.left - origin.left, rect.right - origin.left, rect.top + (rect.height - em) / 2 - origin.top, em, line], i * 5);
        last = i;
        if (first < 0) first = i;
        continue;
      }
    }
    if (last >= 0) out.copyWithin(i * 5, last * 5, last * 5 + 5);
  }
  // Characters before the first with a box take that box.
  for (let i = 0; i < first; i++) out.copyWithin(i * 5, first * 5, first * 5 + 5);
  return out;
}
