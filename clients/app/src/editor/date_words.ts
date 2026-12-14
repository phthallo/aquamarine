import { Plugin, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { Node } from "prosemirror-model";
import { mergeDateWords } from "../note_links";

// "on 21 November [[2026-11-21]]" shows as "on 21 November", the words
// styled as the link, as the reader shows it. Only the display changes: the
// text keeps both, and while the selection is in or next to the words and
// the link, both show, so the caret never steps over something hidden.

interface Merged { words: number; gap: number; link: number; end: number; title: string }

// The merges in one textblock that starts at `start` (its content's first
// position).
function mergesIn(block: Node, start: number): Merged[] {
  const out: Merged[] = [];
  let text = "";
  let textFrom = start;
  block.forEach((child, offset) => {
    const pos = start + offset;
    if (child.isText) {
      if (!text) textFrom = pos;
      // Words in code are code, and stay as typed.
      text += child.marks.some((m) => m.type.spec.code) ? "\u0000".repeat(child.text!.length) : child.text!;
      return;
    }
    const raw = child.type.name === "wikilink" ? String(child.attrs.raw) : "";
    const title = /^\[\[([^\]|#\\]+)\]\]$/.exec(raw)?.[1];
    const merged = title ? mergeDateWords(text, title) : null;
    if (merged) {
      const words = textFrom + merged.before.length;
      out.push({ words, gap: words + merged.words.length, link: pos, end: pos + child.nodeSize, title: title! });
    }
    text = "";
  });
  return out;
}

function decorations(state: EditorState): DecorationSet {
  const { from, to } = state.selection;
  const decos: Decoration[] = [];
  state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    for (const m of mergesIn(node, pos + 1)) {
      if (to >= m.words && from <= m.end) continue;
      // Ctrl- or Cmd-click opens it, as on any link (rich.ts).
      decos.push(Decoration.inline(m.words, m.gap, { class: "wikilink date-words", "data-day": m.title }));
      if (m.link > m.gap) decos.push(Decoration.inline(m.gap, m.link, { class: "merged-away" }));
      decos.push(Decoration.node(m.link, m.end, { class: "merged-away" }));
    }
    return false;
  });
  return DecorationSet.create(state.doc, decos);
}

export function dateWords() {
  return new Plugin({ props: { decorations } });
}
