import { Plugin, PluginKey, TextSelection, type Command, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import { closeHistory } from "prosemirror-history";
import { schema } from "./markdown_doc";

// Where a live list is being made: a place between two blocks of the page or
// of a column, drawn beside the text and not part of it.

export type DrawComposer = (el: HTMLElement, hooks: { insert: (text: string) => void; cancel: () => void }) => () => void;

const key = new PluginKey<number | null>("list-composer");
const n = schema.nodes;

// After the caret's block, or, in a quote, list or callout, after all of it.
function place(state: EditorState) {
  const { $from, to } = state.selection;
  let depth = $from.depth;
  while (depth > 0 && $from.node(depth).type !== n.column) depth--;
  return $from.depth > depth ? $from.after(depth + 1) : to;
}

export const composeList: Command = (state, dispatch) => {
  dispatch?.(state.tr.setMeta(key, place(state)).setMeta("addToHistory", false));
  return true;
};

function insert(view: EditorView, source: string) {
  const { state } = view;
  const at = key.getState(state);
  if (at == null) return;
  const $at = state.doc.resolve(at);
  const before = $at.nodeBefore;
  // An empty line the caret was on becomes the list.
  const from = before?.type === n.paragraph && !before.content.size ? at - before.nodeSize : at;
  const list = n.live_list.create({ source });
  const next = $at.nodeAfter;
  const tr = state.tr.replaceWith(from, at, next?.isTextblock ? list : [list, n.paragraph.create()]);
  tr.setSelection(TextSelection.create(tr.doc, from + list.nodeSize + 1));
  view.dispatch(closeHistory(tr).setMeta(key, null).scrollIntoView());
  view.focus();
}

export function listComposer(draw: DrawComposer) {
  return new Plugin<number | null>({
    key,
    state: {
      init: () => null,
      apply(tr, at) {
        const meta = tr.getMeta(key) as number | null | undefined;
        if (meta !== undefined) return meta;
        return at == null ? null : tr.mapping.map(at);
      }
    },
    props: {
      decorations(state) {
        const at = key.getState(state);
        if (at == null) return null;
        let remove = () => {};
        const el = (view: EditorView) => {
          const dom = document.createElement("div");
          dom.className = "live-composer";
          dom.contentEditable = "false";
          remove = draw(dom, {
            insert: (source) => insert(view, source),
            cancel: () => { view.dispatch(view.state.tr.setMeta(key, null).setMeta("addToHistory", false)); view.focus(); }
          });
          return dom;
        };
        return DecorationSet.create(state.doc, [Decoration.widget(at, el, { key: "list-composer", side: 1, ignoreSelection: true, stopEvent: () => true, destroy: () => remove() })]);
      }
    }
  });
}

// `next`, the state of a note whose text was replaced, with the composer of
// `before` after as many blocks, so that what is typed in it stays.
export function keepComposer(before: EditorState, next: EditorState) {
  const at = key.getState(before);
  if (at == null) return next;
  const blocks = Math.min(before.doc.resolve(at).index(0), next.doc.childCount);
  let to = 0;
  for (let i = 0; i < blocks; i++) to += next.doc.child(i).nodeSize;
  return next.apply(next.tr.setMeta(key, to));
}
