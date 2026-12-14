import { Plugin, PluginKey, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import { schema } from "./markdown_doc";

// The `/` that starts the insert menu: typed at a line start or after a
// space, never in code. It shows "Tab to insert" after it; Tab opens the
// menu and Esc leaves the slash as text (the Incipit rule: a trigger
// character never acts on its own).

export interface Slash { from: number; query: string }

// The slash before the caret and what has been typed after it.
export function slashAt(state: EditorState): Slash | null {
  const { selection } = state;
  const $from = selection.$from;
  if (!selection.empty || !$from.parent.isTextblock || $from.parent.type.spec.code) return null;
  const marks = [...$from.marks(), ...($from.nodeBefore?.marks ?? [])];
  if (marks.some((m) => m.type === schema.marks.code)) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "￼");
  const m = /(?:^|\s)\/([\w ]{0,24})$/.exec(before);
  return m ? { from: selection.from - m[1].length - 1, query: m[1] } : null;
}

// The slash whose hint was dismissed, by Esc or by opening the menu.
const key = new PluginKey<number | null>("slash");

export function dismissSlash(view: EditorView, from: number) {
  view.dispatch(view.state.tr.setMeta(key, from));
}

// The hint after a fresh slash, and Tab and Esc while it shows. `shown`
// is false where there is no Tab key (touch screens).
export function slashHint(options: { shown: () => boolean; onOpen: (from: number) => void }) {
  const active = (state: EditorState) => {
    const slash = slashAt(state);
    return slash && slash.query === "" && slash.from !== key.getState(state) && options.shown() ? slash : null;
  };
  return new Plugin<number | null>({
    key,
    state: {
      init: () => null,
      apply(tr, dismissed, _old, state) {
        const meta = tr.getMeta(key) as number | null | undefined;
        if (meta !== undefined) return meta;
        if (dismissed == null) return null;
        const at = tr.mapping.map(dismissed);
        return slashAt(state)?.from === at ? at : null;
      }
    },
    props: {
      decorations(state) {
        const slash = active(state);
        if (!slash) return null;
        const hint = () => {
          const span = document.createElement("span");
          span.className = "slash-hint";
          span.textContent = "Tab to insert";
          span.setAttribute("aria-hidden", "true");
          return span;
        };
        return DecorationSet.create(state.doc, [Decoration.widget(slash.from + 1, hint, { side: 1, key: "slash-hint", ignoreSelection: true })]);
      },
      handleKeyDown(view, event) {
        const slash = active(view.state);
        if (!slash) return false;
        if (event.key === "Tab" && !event.shiftKey) {
          dismissSlash(view, slash.from);
          options.onOpen(slash.from);
          return true;
        }
        if (event.key === "Escape") {
          dismissSlash(view, slash.from);
          return true;
        }
        return false;
      }
    }
  });
}
