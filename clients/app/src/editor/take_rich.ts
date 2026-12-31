import { Fragment, type Node } from "prosemirror-model";
import { isHistoryTransaction } from "prosemirror-history";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import { matches } from "../text_merge";
import { keptPosition } from "./kept_position";
import { fromMarkdown, keepNodes, schema, toMarkdown, type Parsed } from "./markdown_doc";

// Text from outside the editor (an agent, another device) put into the open
// document as one change of only the blocks that differ, so the caret, the
// undo list and what is typed in the other blocks stay.

export interface Taken {
  tr: Transaction;
  // What the editor remembers of its text from then on.
  parsed: Parsed;
  // The parts of the document as it was that `tr` replaces, in order.
  ranges: { from: number; to: number }[];
}

const NOTHING: Parsed = { doc: schema.topNodeType.create(null, [schema.nodes.paragraph.create()]), groups: new WeakMap(), items: new WeakMap(), order: [], all: [], source: "" };
const written = (node: Node) => toMarkdown(schema.topNodeType.create(null, node), NOTHING).trim();
const empty = (node: Node) => node.type === schema.nodes.paragraph && !node.content.size;

// The text of a block without the spaces at its ends, which Markdown drops.
function trimmed(content: Fragment): Fragment {
  const first = content.firstChild, last = content.lastChild;
  if (!first || !last) return content;
  const from = first.isText ? first.text!.length - first.text!.trimStart().length : 0;
  const to = last.isText ? last.text!.length - last.text!.trimEnd().length : 0;
  return from || to ? content.cut(from, Math.max(from, content.size - to)) : content;
}

// `next` with the spaces that the member typed at the end of a line, which its
// Markdown reads without: a word typed after one must not join the last word.
function withSpaces(doc: Node, next: Node[]): Node[] {
  const typed: { plain: Fragment; content: Fragment }[] = [];
  doc.descendants((node) => {
    if (!node.isTextblock || node.type.spec.code) return;
    const plain = trimmed(node.content);
    if (plain !== node.content && plain.size) typed.push({ plain, content: node.content });
  });
  if (!typed.length) return next;
  const put = (node: Node): Node => {
    if (node.isTextblock) {
      const at = node.type.spec.code ? -1 : typed.findIndex((t) => t.plain.eq(node.content));
      return at < 0 ? node : node.copy(typed.splice(at, 1)[0].content);
    }
    let changed = false;
    const children = node.children.map((child) => { const now = put(child); changed ||= now !== child; return now; });
    return changed ? node.copy(Fragment.from(children)) : node;
  };
  return next.map(put);
}

interface Block { node: Node; from: number; to: number }

// For each block of `now`, the one of `next` that says the same. A block being
// typed can differ from what its text reads as, by a space at its end.
function sameBlocks(now: Block[], next: readonly Node[], key: (node: Node) => string): Map<number, number> {
  const out = new Map<number, number>();
  const least = Math.min(now.length, next.length);
  let top = 0, end = 0;
  while (top < least && now[top].node.eq(next[top])) { out.set(top, top); top++; }
  while (end < least - top && now[now.length - 1 - end].node.eq(next[next.length - 1 - end])) {
    end++;
    out.set(now.length - end, next.length - end);
  }
  const middle = matches(now.slice(top, now.length - end).map((b) => key(b.node)), next.slice(top, next.length - end).map(key));
  middle?.forEach((j, i) => out.set(i + top, j + top));
  return out;
}

const blocksOf = (parent: Node, start: number) => {
  const out: Block[] = [];
  parent.forEach((node, at) => { out.push({ node, from: start + at, to: start + at + node.nodeSize }); });
  return out;
};
const exact = (node: Node) => JSON.stringify(node.toJSON());
const holdsBlocks = (node: Node) => !node.isTextblock && !node.isLeaf;

// The change that makes `state` read as `markdown`, or null when that can't be
// done to the byte.
export function takeMarkdown(state: EditorState, markdown: string): Taken | null {
  const parsed = fromMarkdown(markdown);
  // An empty line being started says nothing in the Markdown, so it stays.
  const now = blocksOf(state.doc, 0).filter((b) => !empty(b.node));
  const read: Node[] = [];
  parsed.doc.forEach((node) => { if (!empty(node)) read.push(node); });
  const next = withSpaces(state.doc, read);
  if (!now.length || !next.length) return null;
  const same = sameBlocks(now, next, written);
  // `fine` replaces only the part of the blocks that differs.
  const build = (fine: boolean) => {
    const { tr } = state;
    const ranges: Taken["ranges"] = [];
    const put = (blocks: Block[], i: number, k: number, nodes: Node[]) => {
      if (i === k && !nodes.length) return;
      // The same item, quote or cell on both sides: only what differs in it, so
      // that a line between two changed ones stays, with the caret in it.
      if (fine && k - i === nodes.length && nodes.every((node, n) => holdsBlocks(node) && node.sameMarkup(blocks[i + n].node))) {
        nodes.forEach((node, n) => {
          const inside = blocksOf(blocks[i + n].node, blocks[i + n].from + 1);
          walk(inside, node.children, sameBlocks(inside, node.children, exact));
        });
        return;
      }
      const from = i < k ? blocks[i].from : i ? blocks[i - 1].to : blocks[0].from;
      const to = i < k ? blocks[k - 1].to : from;
      const slice = Fragment.from(nodes);
      const was = state.doc.slice(from, to).content;
      const start = fine && i < k && nodes.length ? was.findDiffStart(slice) : null;
      let a = to - from, b = slice.size;
      if (start != null) {
        ({ a, b } = was.findDiffEnd(slice)!);
        const overlap = start - Math.min(a, b);
        if (overlap > 0) { a += overlap; b += overlap; }
      }
      ranges.push({ from: from + (start ?? 0), to: from + a });
      const at = (pos: number) => tr.mapping.map(pos, -1);
      if (start == null) tr.replaceWith(at(from), at(to), nodes);
      else tr.replace(at(from + start), at(from + a), schema.topNodeType.create(null, slice).slice(start, b));
    };
    const walk = (blocks: Block[], nodes: readonly Node[], pairs: Map<number, number>) => {
      let i = 0, j = 0;
      for (let k = 0; k <= blocks.length; k++) {
        const to = k < blocks.length ? pairs.get(k) : nodes.length;
        if (to == null) continue;
        put(blocks, i, k, nodes.slice(j, to));
        i = k + 1;
        j = to + 1;
      }
    };
    walk(now, next, same);
    return { tr, ranges };
  };
  for (const fine of [true, false]) {
    try {
      const { tr, ranges } = build(fine);
      const kept: [Node, Node][] = [];
      let at = 0, fits = true;
      tr.doc.forEach((node) => {
        if (empty(node)) return;
        const same = next[at];
        if (same && node.eq(same)) kept.push([node, read[at]]);
        else if (!same || written(node) !== written(same)) fits = false;
        at++;
      });
      if (!fits || at !== next.length) continue;
      keepNodes(parsed, kept);
      return toMarkdown(tr.doc, parsed) === markdown ? { tr: tr.setMeta("addToHistory", false).setMeta(outsideKey, true), parsed, ranges } : null;
    } catch { /* The parts don't fit so; the next way replaces whole blocks. */ }
  }
  return null;
}

// The parts of the document that came from outside, and the text of those the
// member deleted, which undo can bring back.
interface Outside { parts: { from: number; to: number }[]; deleted: string[] }
const outsideKey = new PluginKey<Outside>("outside");
const DELETED_KEPT = 50;
const textIn = (doc: Node, from: number, to: number) => doc.textBetween(from, to, "\n", "\ufffc");

// The words of `parts` that step `i` of `tr` deletes.
const deletedIn = (tr: Transaction, i: number, parts: Outside["parts"]) => {
  const out: string[] = [];
  tr.mapping.maps[i].forEach((start, end) => {
    for (const p of parts) {
      const text = p.from < end && p.to > start ? textIn(tr.docs[i], Math.max(p.from, start), Math.min(p.to, end)).trim() : "";
      if (text) out.push(text);
    }
  });
  return out;
};

// What came from outside after step `i` of `tr`.
function afterStep(tr: Transaction, i: number, { parts, deleted }: Outside): Outside {
  const map = tr.mapping.maps[i];
  const outside = !!tr.getMeta(outsideKey);
  if (!outside) deleted = [...deleted, ...deletedIn(tr, i, parts)].slice(-DELETED_KEPT);
  // What the member puts inside a part is theirs, so it splits the part.
  const next = parts.flatMap((p) => {
    const cuts = [p.from];
    map.forEach((start, end) => { if (start < p.to && end > p.from) cuts.push(Math.max(start, p.from), Math.min(end, p.to)); });
    cuts.push(p.to);
    const out: Outside["parts"] = [];
    for (let c = 0; c < cuts.length; c += 2) {
      const from = map.map(cuts[c], 1), to = map.map(cuts[c + 1], -1);
      if (cuts[c + 1] > cuts[c] && to > from) out.push({ from, to });
    }
    return out;
  });
  map.forEach((_start, _end, from, to) => {
    if (to === from) return;
    // What undo puts back is the other side's again.
    const back = !outside && deleted.length && isHistoryTransaction(tr) ? textIn(tr.docs[i + 1] ?? tr.doc, from, to) : "";
    if (outside || (back && deleted.some((text) => back.includes(text)))) next.push({ from, to });
  });
  return { parts: next, deleted };
}

// Undo and redo take back what the member did, never what came from outside
// into the middle of it: a step that would delete some of that isn't made, so
// the undo list ends there.
export const outsideStays = () => new Plugin<Outside>({
  key: outsideKey,
  state: {
    init: () => ({ parts: [], deleted: [] }),
    apply(tr, value) {
      if (!tr.docChanged || !(value.parts.length || value.deleted.length || tr.getMeta(outsideKey))) return value;
      return tr.steps.reduce((now, _, i) => afterStep(tr, i, now), value);
    }
  },
  filterTransaction(tr, state) {
    let now = outsideKey.getState(state);
    if (!(now?.parts.length || now?.deleted.length) || !isHistoryTransaction(tr)) return true;
    // Doing again what the member did to the other side's words is theirs to do.
    const again = (tr.getMeta("history$") as { redo?: boolean } | undefined)?.redo ? now.deleted : [];
    for (let i = 0; i < tr.steps.length; i++) {
      if (deletedIn(tr, i, now.parts).some((text) => !again.some((was) => was.includes(text)))) return false;
      now = afterStep(tr, i, now);
    }
    return true;
  }
});

// Whether the change is in the paragraph, item or cell that holds the
// selection. Text put between two of them is in neither.
export function touchesSelection(state: EditorState, { ranges }: Taken) {
  const { $from, $to } = state.selection;
  const start = $from.depth ? $from.before() : $from.pos, end = $to.depth ? $to.after() : $to.pos;
  return ranges.some(({ from, to }) => from < end && to > start);
}

// `tr` with the selection as it is now: the member may have moved it since the
// change was made ready. In text that is replaced it stays beside the same words.
function withSelection({ selection, storedMarks, doc }: EditorState, { tr, ranges }: Taken) {
  const lost = (pos: number) => ranges.some(({ from, to }) => pos > from && pos < to);
  if (selection instanceof TextSelection && (lost(selection.anchor) || lost(selection.head))) {
    const kept = keptPosition(doc, tr.doc);
    const [anchor, head] = [selection.anchor, selection.head].map((pos) => tr.doc.resolve(kept(pos, pos < selection.to)));
    tr.setSelection(TextSelection.between(anchor, head, -1));
  } else tr.setSelection(selection.map(tr.doc, tr.mapping));
  return tr.setStoredMarks(storedMarks);
}

// Room under a block that got shorter, so that the line being typed on stays
// where it is while the note can't scroll further. It goes with the focus.
const roomKey = new PluginKey<DecorationSet>("room");
const roomKept = () => new Plugin<DecorationSet>({
  key: roomKey,
  state: {
    init: () => DecorationSet.empty,
    apply(tr, set) {
      const room = tr.getMeta(roomKey) as { at: number; px: number } | null | undefined;
      if (room === null) return DecorationSet.empty;
      const kept = set.map(tr.mapping, tr.doc);
      const node = room && tr.doc.nodeAt(room.at);
      if (!node) return kept;
      const to = room.at + node.nodeSize;
      const old = kept.find(room.at, to).filter((d) => d.from === room.at && d.to === to);
      const px = old.reduce((sum, d) => sum + (d.spec.px as number), room.px);
      if (px < 1) return kept.remove(old);
      return kept.remove(old).add(tr.doc, [Decoration.node(room.at, to, { style: `padding-bottom:${px}px` }, { px })]);
    }
  },
  props: {
    decorations: (state) => roomKey.getState(state),
    handleDOMEvents: {
      blur(view) {
        if (roomKey.getState(view.state)!.find().length) view.dispatch(view.state.tr.setMeta(roomKey, null).setMeta("addToHistory", false));
        return false;
      }
    }
  }
});

export const takesOutside = () => [outsideStays(), roomKept()];

// Makes the change with the member's line, or else the first block in view,
// kept where it is on the screen.
export function dispatchStill(view: EditorView, taken: Taken, scroller: HTMLElement | null) {
  const { ranges } = taken;
  const box = scroller?.getBoundingClientRect() ?? new DOMRect(0, 0, innerWidth, innerHeight);
  const caret = () => { try { return view.coordsAtPos(view.state.selection.head).top; } catch { return null; } };
  const line = view.hasFocus() ? caret() : null;
  const typing = line != null && line >= box.top && line < box.bottom;
  const block = typing || !scroller?.scrollTop ? null : [...view.dom.children].find((el) => el.getBoundingClientRect().top >= box.top);
  const was = typing ? line : block?.getBoundingClientRect().top;
  view.dispatch(withSelection(view.state, taken));
  if (was == null) return;
  const off = () => { const at = typing ? caret() : block!.isConnected ? block!.getBoundingClientRect().top : null; return at == null ? 0 : at - was; };
  const moved = off();
  if (moved && scroller) scroller.scrollTop += moved;
  let left = typing ? off() : 0;
  const room = (at: number, px: number) => view.dispatch(view.state.tr.setMeta(roomKey, { at, px }).setMeta("addToHistory", false));
  if (left < -0.5) {
    const $at = view.state.doc.resolve(ranges[0].from);
    room($at.depth ? $at.before(1) : $at.pos, -left);
  } else if (left > 0.5) {
    // Longer text takes the room that shorter text left above the line.
    for (const d of roomKey.getState(view.state)!.find(0, view.state.selection.from)) {
      const px = Math.min(left, d.spec.px as number);
      room(d.from, -px);
      if ((left -= px) < 0.5) break;
    }
  }
}
