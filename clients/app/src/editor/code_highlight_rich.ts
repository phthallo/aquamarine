import { Plugin, PluginKey, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type { Node as PMNode } from "prosemirror-model";
import { wasmLoaded, wasmReady } from "../wasm";
import { codeTokens, type CodeToken } from "./code_highlight";

const key = new PluginKey<DecorationSet>("codeHighlight");

// Tokens per code block node. Nodes are immutable, so an unchanged block
// is not read again after an edit elsewhere.
const cache = new WeakMap<PMNode, CodeToken[]>();

function decorations(state: EditorState) {
  const found: Decoration[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name !== "code_block") return true;
    let tokens = cache.get(node);
    if (!tokens) {
      tokens = codeTokens(String(node.attrs.params ?? ""), node.textContent);
      if (wasmLoaded()) cache.set(node, tokens);
    }
    for (const t of tokens) found.push(Decoration.inline(pos + 1 + t.from, pos + 1 + t.to, { class: t.className }));
    return false;
  });
  return DecorationSet.create(state.doc, found);
}

// Colours the code blocks of the rich editor. The text itself is never changed.
export function codeHighlight() {
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: (_, state) => decorations(state),
      apply: (tr, set, _old, state) => (tr.docChanged || tr.getMeta(key) ? decorations(state) : set)
    },
    props: { decorations: (state) => key.getState(state) },
    view(view) {
      let live = true;
      if (!wasmLoaded()) void wasmReady.then(() => { if (live) view.dispatch(view.state.tr.setMeta(key, true)); });
      return { destroy: () => { live = false; } };
    }
  });
}
