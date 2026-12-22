import type { Node } from "prosemirror-model";
import { matches } from "../text_merge";

// A word, a run of white space, or the start or end of a node.
type Token = { key: string; from: number; to: number; text: boolean };

function tokens(doc: Node) {
  const out: Token[] = [];
  const add = (key: string, from: number, size: number, text = false) => out.push({ key, from, to: from + size, text });
  const walk = (parent: Node, start: number) => parent.forEach((node, offset) => {
    const at = start + offset;
    if (node.isText) {
      for (const m of node.text!.matchAll(/\s+|\S+/g)) add(m[0], at + m.index, m[0].length, true);
    } else if (node.isLeaf) {
      add(`\0${node.type.name}${JSON.stringify(node.attrs)}`, at, node.nodeSize);
    } else {
      add(`\0<${node.type.name}`, at, 1);
      walk(node, at + 1);
      add(`\0>${node.type.name}`, at + node.nodeSize - 1, 1);
    }
  });
  walk(doc, 0);
  return out;
}

// Where a position in `before` is in `after`: beside the same word, or
// beside the nearest one that both have. Between two words it stays with
// the one before it, or with `next` the one after it.
export function keptPosition(before: Node, after: Node): (pos: number, next?: boolean) => number {
  const a = tokens(before), b = tokens(after);
  const kept = matches(a.map((t) => t.key), b.map((t) => t.key));
  if (kept) {
    return (pos, next) => {
      let best = 0, distance = Infinity, besideText = false;
      a.forEach((token, i) => {
        const to = kept.has(i) ? b[kept.get(i)!] : undefined;
        if (!to) return;
        const inside = pos > token.from && pos < token.to;
        const away = inside ? 0 : pos >= token.to ? pos - token.to : token.from - pos;
        // Between a node's edge and a word, the word decides: an edit can
        // add a node of the same type before this one.
        if (away > distance || (away === distance && (!token.text || (besideText && !next)))) return;
        distance = away;
        besideText = token.text;
        best = inside ? to.from + pos - token.from : pos >= token.to ? to.to : to.from;
      });
      return best;
    };
  }
  // Too different to compare by word: only the ends that both share count.
  const start = before.content.findDiffStart(after.content);
  const end = before.content.findDiffEnd(after.content);
  if (start == null || !end) return (pos) => pos;
  return (pos) => (pos <= start ? pos : pos >= end.a ? pos + end.b - end.a : start);
}
