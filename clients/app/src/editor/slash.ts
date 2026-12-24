import { Plugin, PluginKey, type EditorState } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { schema } from "./markdown_doc";
import { bareTrigger } from "./triggers";

// Trigger characters: `/` starts the insert menu, `@` and `+` (and the
// prefixes extensions claim) the record picker. One is typed at a line
// start or after a space, never in code or a link. A trigger alone shows
// a hint after it; Tab acts and Esc leaves it as text (the Incipit rule:
// a trigger character never acts on its own).

// The text of the caret's block before the caret, or null where no
// trigger is read: with a selection, in a code block, code span or link.
export function textBeforeCaret(state: EditorState): string | null {
  const { selection } = state;
  const $from = selection.$from;
  if (!selection.empty || !$from.parent.isTextblock || $from.parent.type.spec.code) return null;
  const marks = [...$from.marks(), ...($from.nodeBefore?.marks ?? [])];
  if (marks.some((m) => m.type === schema.marks.code || m.type === schema.marks.link)) return null;
  return $from.parent.textBetween(0, $from.parentOffset, undefined, "￼");
}

export interface Slash { from: number; query: string }

// The slash before the caret and what has been typed after it.
export function slashAt(state: EditorState): Slash | null {
  const before = textBeforeCaret(state);
  const m = before == null ? null : /(?:^|\s)\/([\w ]{0,24})$/.exec(before);
  return m ? { from: state.selection.from - m[1].length - 1, query: m[1] } : null;
}

// A hint after the trigger character at `at(state)`, and Tab and Esc while
// it shows. `shown` is false where there is no Tab key (touch screens).
// `name` keeps the hints of different triggers apart.
export function caretHint(options: { name: string; text: string; at: (state: EditorState) => number | null; shown: () => boolean; onOpen: (from: number) => void }) {
  // The trigger whose hint was dismissed, by Esc or by acting on it.
  const key = new PluginKey<number | null>(options.name);
  const active = (state: EditorState) => {
    const from = options.at(state);
    return from != null && from !== key.getState(state) && options.shown() ? from : null;
  };
  return new Plugin<number | null>({
    key,
    state: {
      init: () => null,
      // Until the trigger is deleted, so no later edit brings its hint back.
      apply(tr, dismissed) {
        const meta = tr.getMeta(key) as number | null | undefined;
        if (meta !== undefined) return meta;
        if (dismissed == null) return null;
        const { pos, deletedAfter } = tr.mapping.mapResult(dismissed);
        return deletedAfter ? null : pos;
      }
    },
    props: {
      decorations(state) {
        const from = active(state);
        if (from == null) return null;
        const hint = () => {
          const span = document.createElement("span");
          span.className = "slash-hint";
          span.textContent = options.text;
          span.setAttribute("aria-hidden", "true");
          return span;
        };
        return DecorationSet.create(state.doc, [Decoration.widget(state.selection.from, hint, { side: 1, key: `${options.name}-hint`, ignoreSelection: true })]);
      },
      handleKeyDown(view, event) {
        const from = active(view.state);
        if (from == null) return false;
        if (event.key === "Tab" && !event.shiftKey) {
          view.dispatch(view.state.tr.setMeta(key, from));
          options.onOpen(from);
          return true;
        }
        if (event.key === "Escape") {
          view.dispatch(view.state.tr.setMeta(key, from));
          return true;
        }
        return false;
      }
    }
  });
}

// `matches` tells whether the insert menu has a row for what follows the
// slash; with none the slash is text, as in "/etc".
export function slashHint(options: { shown: () => boolean; matches: (query: string) => boolean; onOpen: (from: number) => void }) {
  return caretHint({
    ...options,
    name: "slash",
    text: "Tab to insert",
    at: (state) => {
      const slash = slashAt(state);
      return slash && (!slash.query || (slash.query === slash.query.trim() && options.matches(slash.query))) ? slash.from : null;
    }
  });
}

// The hint after a record picker's trigger typed alone; `chars` are the
// trigger characters in use.
export function triggerHint(options: { chars: () => string; shown: () => boolean; onOpen: (from: number) => void }) {
  return caretHint({
    ...options,
    name: "trigger",
    text: "Tab to link",
    at: (state) => {
      const before = textBeforeCaret(state);
      return before != null && bareTrigger(before, options.chars()) ? state.selection.from - 1 : null;
    }
  });
}
