import { Plugin, PluginKey } from "prosemirror-state";
import type { PasteWatch } from "./paste";

const counter = new PluginKey<number>("paste-offers");

// Reports the rich editor's pastes, with the clipboard's plain text, and
// every other edit or caret move, to `watch`; and gives it the keys first
// while its row shows. List it before the keymaps so Tab reaches it.
export function pasteOffersPlugin(watch: PasteWatch): Plugin<number> {
  let text: string | null = null;
  return new Plugin<number>({
    key: counter,
    state: {
      init: () => 0,
      apply: (tr, n) => (tr.getMeta("paste") || tr.getMeta("uiEvent") === "paste" ? n + 1 : n)
    },
    props: {
      handleDOMEvents: {
        paste(_view, event) {
          text = event.clipboardData?.getData("text/plain") ?? null;
          return false;
        }
      },
      handleKeyDown: (_view, event) => watch.key(event)
    },
    view: () => ({
      update(view, prev) {
        if (counter.getState(view.state) !== counter.getState(prev)) {
          if (text != null) watch.pasted(text);
          text = null;
        } else if (view.state.doc !== prev.doc || !view.state.selection.eq(prev.selection)) {
          watch.changed();
        }
      },
      destroy: () => watch.close()
    })
  });
}
