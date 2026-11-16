import { EditorState, EditorSelection, Prec, type Extension } from "@codemirror/state";
import { EditorView, keymap, placeholder, type KeyBinding } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { indentUnit } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { toggleInline, setHeading, toggleBlock, insertLink, type Edit } from "./format";

// The source view: the page's Markdown as plain text, with the same
// formatting shortcuts as the rich editor applied as text edits.

function bind(key: string, edit: (text: string, from: number, to: number) => Edit): KeyBinding {
  return {
    key,
    run(view) {
      const { from, to } = view.state.selection.main;
      const result = edit(view.state.doc.toString(), from, to);
      view.dispatch({ changes: result.changes, selection: EditorSelection.single(result.selection.from, result.selection.to), scrollIntoView: true, userEvent: "input.format" });
      return true;
    }
  };
}

const formatKeymap: KeyBinding[] = [
  bind("Mod-b", (t, a, b) => toggleInline(t, a, b, "bold")),
  bind("Mod-i", (t, a, b) => toggleInline(t, a, b, "italic")),
  bind("Mod-Shift-x", (t, a, b) => toggleInline(t, a, b, "strike")),
  bind("Mod-`", (t, a, b) => toggleInline(t, a, b, "code")),
  bind("Mod-k", insertLink),
  bind("Mod-Alt-0", (t, a, b) => setHeading(t, a, b, 0)),
  bind("Mod-Alt-1", (t, a, b) => setHeading(t, a, b, 1)),
  bind("Mod-Alt-2", (t, a, b) => setHeading(t, a, b, 2)),
  bind("Mod-Alt-3", (t, a, b) => setHeading(t, a, b, 3)),
  bind("Mod-Shift-8", (t, a, b) => toggleBlock(t, a, b, "bullet")),
  bind("Mod-Shift-7", (t, a, b) => toggleBlock(t, a, b, "ordered")),
  bind("Mod-Shift-9", (t, a, b) => toggleBlock(t, a, b, "task")),
  bind("Mod-Shift-.", (t, a, b) => toggleBlock(t, a, b, "quote"))
];

export function createSource(parent: HTMLElement, doc: string, options: { placeholder: string; onChange: (doc: string) => void; onKey?: (event: KeyboardEvent) => boolean; onCursor?: (view: EditorView) => void; extensions?: Extension[] }) {
  return new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        ...(options.extensions ?? []),
        Prec.highest(EditorView.domEventHandlers({ keydown: (event) => options.onKey?.(event) ?? false })),
        history(),
        keymap.of([...formatKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
        indentUnit.of("  "),
        // Enter continues lists and quotes; no highlighting, so the text
        // reads as written.
        markdown({ base: markdownLanguage }),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ spellcheck: "true" }),
        placeholder(options.placeholder),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) options.onChange(update.state.doc.toString());
          if (update.docChanged || update.selectionSet || update.focusChanged) options.onCursor?.(update.view);
        })
      ]
    })
  });
}

// Replaces the text with `doc` by changing only the span that differs, so
// the cursor stays put when the property fields change the frontmatter.
export function syncSource(view: EditorView, doc: string) {
  const current = view.state.doc.toString();
  if (current === doc) return;
  let start = 0;
  while (start < current.length && start < doc.length && current[start] === doc[start]) start++;
  let endA = current.length;
  let endB = doc.length;
  while (endA > start && endB > start && current[endA - 1] === doc[endB - 1]) { endA--; endB--; }
  view.dispatch({ changes: { from: start, to: endA, insert: doc.slice(start, endB) } });
}
