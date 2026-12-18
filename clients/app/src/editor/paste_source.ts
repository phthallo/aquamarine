import { Prec, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin } from "@codemirror/view";
import type { PasteWatch } from "./paste";

// Reports the source editor's pastes, with the text they inserted, and
// every other edit or caret move, to `watch`; and gives it the keys first
// while its row shows.
export function pasteOffersExtension(watch: PasteWatch): Extension {
  return [
    Prec.highest(EditorView.domEventHandlers({ keydown: (event) => watch.key(event) })),
    EditorView.updateListener.of((update) => {
      const paste = update.transactions.find((tr) => tr.isUserEvent("input.paste"));
      if (paste) {
        let text = "";
        paste.changes.iterChanges((_fa, _ta, _fb, _tb, inserted) => { text += inserted.toString(); });
        watch.pasted(text);
      } else if (update.docChanged || update.selectionSet) {
        watch.changed();
      }
    }),
    ViewPlugin.define(() => ({ destroy: () => watch.close() }))
  ];
}
