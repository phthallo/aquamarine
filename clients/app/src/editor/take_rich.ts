import type { Node } from "prosemirror-model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import { matches } from "../text_merge";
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

interface Block { node: Node; from: number; to: number }

// For each block of `now`, the one of `next` that says the same. A block being
// typed can differ from what its text reads as, by a space at its end.
function sameBlocks(now: Block[], next: Node[]): Map<number, number> {
  const out = new Map<number, number>();
  const least = Math.min(now.length, next.length);
  let top = 0, end = 0;
  while (top < least && now[top].node.eq(next[top])) { out.set(top, top); top++; }
  while (end < least - top && now[now.length - 1 - end].node.eq(next[next.length - 1 - end])) {
    end++;
    out.set(now.length - end, next.length - end);
  }
  const middle = matches(now.slice(top, now.length - end).map((b) => written(b.node)), next.slice(top, next.length - end).map(written));
  middle?.forEach((j, i) => out.set(i + top, j + top));
  return out;
}

// The change that makes `state` read as `markdown`, or null when that can't be
// done to the byte.
export function takeMarkdown(state: EditorState, markdown: string): Taken | null {
  const parsed = fromMarkdown(markdown);
  const now: Block[] = [];
  // An empty line being started says nothing in the Markdown, so it stays.
  state.doc.forEach((node, from) => { if (!empty(node)) now.push({ node, from, to: from + node.nodeSize }); });
  const next: Node[] = [];
  parsed.doc.forEach((node) => { if (!empty(node)) next.push(node); });
  if (!now.length || !next.length) return null;
  const same = sameBlocks(now, next);
  // `fine` replaces only the part of the blocks that differs.
  const build = (fine: boolean) => {
    const { tr } = state;
    const ranges: Taken["ranges"] = [];
    const put = (i: number, k: number, nodes: Node[]) => {
      if (i === k && !nodes.length) return;
      const from = i < k ? now[i].from : i ? now[i - 1].to : now[0].from;
      const to = i < k ? now[k - 1].to : from;
      const slice = schema.topNodeType.create(null, nodes);
      const was = state.doc.slice(from, to).content;
      const start = fine && i < k && nodes.length ? was.findDiffStart(slice.content) : null;
      let a = to - from, b = slice.content.size;
      if (start != null) {
        ({ a, b } = was.findDiffEnd(slice.content)!);
        const overlap = start - Math.min(a, b);
        if (overlap > 0) { a += overlap; b += overlap; }
      }
      ranges.push({ from: from + (start ?? 0), to: from + a });
      const at = (pos: number) => tr.mapping.map(pos, -1);
      if (start == null) tr.replaceWith(at(from), at(to), nodes);
      else tr.replace(at(from + start), at(from + a), slice.slice(start, b));
    };
    let i = 0, j = 0;
    for (let k = 0; k <= now.length; k++) {
      const to = k < now.length ? same.get(k) : next.length;
      if (to == null) continue;
      put(i, k, next.slice(j, to));
      i = k + 1;
      j = to + 1;
    }
    return { tr, ranges };
  };
  for (const fine of [true, false]) {
    try {
      const { tr, ranges } = build(fine);
      const kept: [Node, Node][] = [];
      let at = 0, fits = true;
      tr.doc.forEach((node) => {
        if (empty(node)) return;
        const read = next[at++];
        if (read && node.eq(read)) kept.push([node, read]);
        else if (!read || written(node) !== written(read)) fits = false;
      });
      if (!fits || at !== next.length) continue;
      keepNodes(parsed, kept);
      return toMarkdown(tr.doc, parsed) === markdown ? { tr: tr.setMeta("addToHistory", false), parsed, ranges } : null;
    } catch { /* The parts don't fit so; the next way replaces whole blocks. */ }
  }
  return null;
}

// Whether the change is in the paragraph, item or cell that holds the
// selection. Text put between two of them is in neither.
export function touchesSelection(state: EditorState, { ranges }: Taken) {
  const { $from, $to } = state.selection;
  const start = $from.depth ? $from.before() : $from.pos, end = $to.depth ? $to.after() : $to.pos;
  return ranges.some(({ from, to }) => from < end && to > start);
}

// Room under a block that got shorter, so that the line being typed on stays
// where it is while the note can't scroll further. It goes with the focus.
const roomKey = new PluginKey<DecorationSet>("room");
export const roomKept = () => new Plugin<DecorationSet>({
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

// Makes the change with the member's line, or else the first block in view,
// kept where it is on the screen.
export function dispatchStill(view: EditorView, { tr, ranges }: Taken, scroller: HTMLElement | null) {
  const box = scroller?.getBoundingClientRect() ?? new DOMRect(0, 0, innerWidth, innerHeight);
  const caret = () => { try { return view.coordsAtPos(view.state.selection.head).top; } catch { return null; } };
  const line = view.hasFocus() ? caret() : null;
  const typing = line != null && line >= box.top && line < box.bottom;
  const block = typing || !scroller?.scrollTop ? null : [...view.dom.children].find((el) => el.getBoundingClientRect().top >= box.top);
  const was = typing ? line : block?.getBoundingClientRect().top;
  view.dispatch(tr);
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
