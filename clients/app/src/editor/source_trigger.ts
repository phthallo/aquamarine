import { Prec, StateEffect, StateField, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, keymap } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { bareTrigger } from "./triggers";

// The source view's side of the trigger rule (triggers.ts): where code and
// addresses are, from the editor's own reading of the Markdown, and the
// "Tab to link" hint after a trigger typed alone, as slash.ts draws it in
// the rich editor.

type SyntaxNode = ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]>;

// Not "Link": lezer reads the inside of a [[wikilink]] as one, and `[[`
// is typed there.
const NO_TRIGGER = new Set(["InlineCode", "FencedCode", "CodeBlock", "CodeText", "CodeInfo", "URL", "Autolink", "HTMLBlock", "HTMLTag", "Comment", "CommentBlock"]);

// Whether `pos` is in code, an address or HTML, where no trigger is read.
export function noTriggerAt(state: EditorState, pos: number): boolean {
  for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) {
    if (NO_TRIGGER.has(node.name)) return true;
  }
  return false;
}

// The line's text up to the cursor, or null with a selection or where no
// trigger is read.
export function sourceTextBefore(state: EditorState): string | null {
  const head = state.selection.main;
  if (!head.empty || noTriggerAt(state, head.head)) return null;
  const line = state.doc.lineAt(head.head);
  return state.sliceDoc(line.from, head.head);
}

class Hint extends WidgetType {
  eq() { return true; }
  toDOM() {
    const span = document.createElement("span");
    span.className = "slash-hint";
    span.textContent = "Tab to link";
    span.setAttribute("aria-hidden", "true");
    return span;
  }
  ignoreEvent() { return true; }
}

const dismiss = StateEffect.define<number | null>();

// `chars` are the trigger characters in use; `shown` is false where there
// is no Tab key; `onOpen` opens the picker on the trigger before the cursor.
export function sourceTriggerHint(options: { chars: () => string; shown: () => boolean; onOpen: (view: EditorView) => void }): Extension {
  const at = (state: EditorState) => {
    const before = sourceTextBefore(state);
    return before != null && bareTrigger(before, options.chars()) ? state.selection.main.head - 1 : null;
  };
  // The trigger whose hint was dismissed, by Esc or by Tab.
  const dismissed = StateField.define<number | null>({
    create: () => null,
    update(value, tr) {
      for (const e of tr.effects) if (e.is(dismiss)) return e.value;
      if (value == null) return null;
      const mapped = tr.changes.mapPos(value);
      return at(tr.state) === mapped ? mapped : null;
    }
  });
  const active = (state: EditorState) => {
    const from = at(state);
    return from != null && from !== state.field(dismissed) && options.shown() ? from : null;
  };
  const hint = EditorView.decorations.compute(["doc", "selection", dismissed], (state) => {
    const from = active(state);
    return from == null ? Decoration.none : Decoration.set([Decoration.widget({ widget: new Hint(), side: 1 }).range(from + 1)]);
  });
  const act = (open: boolean) => (view: EditorView) => {
    const from = active(view.state);
    if (from == null) return false;
    view.dispatch({ effects: dismiss.of(from) });
    if (open) options.onOpen(view);
    return true;
  };
  return [dismissed, hint, Prec.highest(keymap.of([{ key: "Tab", run: act(true) }, { key: "Escape", run: act(false) }]))];
}
