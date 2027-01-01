import { Compartment, EditorState, EditorSelection, Prec, RangeSetBuilder, StateField, Transaction, type EditorStateConfig, type Extension } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, keymap, placeholder, type Command, type DecorationSet, type KeyBinding, type ViewUpdate } from "@codemirror/view";
import { regions } from "../columns";
import { calloutHeader, calloutType } from "../callout";
import { lines, matches } from "../text_merge";
import { defaultKeymap, history, historyField, historyKeymap, indentWithTab } from "@codemirror/commands";
import { indentUnit, syntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { toggleInline, setHeading, toggleBlock, insertLink, type Edit } from "./format";
import { pastedFiles } from "./paste";
import { claimed, noteShortcut } from "../shortcuts";

// The source view: the page's Markdown as plain text, with the same
// formatting shortcuts as the rich editor applied as text edits.

// The numbers of the lines the other views read as layout markers.
function markerLines(lines: string[]): number[] {
  const found: number[] = [];
  const layouts = (from: number, to: number) => {
    for (const region of regions(lines.slice(from, to))) {
      const marks = [region.start, ...region.breaks, region.end].map((line) => line + from);
      found.push(...marks);
      region.breaks.forEach((line, k) => layouts(from + line + 1, marks[k + 2]));
    }
  };
  layouts(0, lines.length);
  return found.sort((a, b) => a - b);
}

const markerLine = Decoration.line({ class: "cm-column-marker" });

function markers(state: EditorState) {
  return Decoration.set(markerLines(state.doc.toString().split("\n")).map((line) => markerLine.range(state.doc.line(line + 1).from)));
}

// Which lines are markers depends on the lines that are markers or open or
// close fenced code, and each of those holds one of these.
const MARKER_TEXT = /%%|```|~~~/;

const markerField = StateField.define<DecorationSet>({
  create: markers,
  update(value, tr) {
    if (!tr.docChanged) return value;
    let structural = false;
    // An edit of other lines only moves the markers.
    tr.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
      const old = tr.startState.doc;
      const now = tr.state.doc;
      structural ||= MARKER_TEXT.test(old.sliceString(old.lineAt(fromA).from, old.lineAt(toA).to))
        || MARKER_TEXT.test(now.sliceString(now.lineAt(fromB).from, now.lineAt(toB).to));
    });
    return structural ? markers(tr.state) : value.map(tr.changes);
  },
  provide: (field) => EditorView.decorations.from(field)
});

const tableLine = Decoration.line({ class: "cm-table-line" });

// The first line of each quote on screen that is a callout's title, and
// each line of a table, which is drawn in the monospace font so its columns
// line up. The quotes come from the editor's own reading of the Markdown,
// so a later line of a quote that looks like a title is not one.
function calloutTitles(view: EditorView) {
  const { doc } = view.state;
  const found = new RangeSetBuilder<Decoration>();
  let last = -1;
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from, to,
      enter(node) {
        if (node.name === "Table") {
          for (let n = doc.lineAt(node.from).number; n <= doc.lineAt(node.to).number; n++) {
            const line = doc.line(n);
            if (line.from <= last) continue;
            last = line.from;
            found.add(line.from, line.from, tableLine);
          }
          return false;
        }
        if (node.name !== "Blockquote") return;
        const line = doc.lineAt(node.from);
        const head = line.from > last && calloutHeader(doc.sliceString(node.from, line.to).replace(/^> ?/, ""));
        if (!head) return;
        last = line.from;
        found.add(line.from, line.from, Decoration.line({ class: "cm-callout-line", attributes: { "data-callout": calloutType(head.kind) } }));
      }
    });
  }
  return found.finish();
}

const calloutLines = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = calloutTitles(view); }
  update(update: ViewUpdate) {
    if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) this.decorations = calloutTitles(update.view);
  }
}, { decorations: (plugin) => plugin.decorations });

// What each note shortcut does to the text.
const EDITS: Record<string, (text: string, from: number, to: number) => Edit> = {
  bold: (t, a, b) => toggleInline(t, a, b, "bold"),
  italic: (t, a, b) => toggleInline(t, a, b, "italic"),
  strike: (t, a, b) => toggleInline(t, a, b, "strike"),
  code: (t, a, b) => toggleInline(t, a, b, "code"),
  link: insertLink,
  paragraph: (t, a, b) => setHeading(t, a, b, 0),
  h1: (t, a, b) => setHeading(t, a, b, 1),
  h2: (t, a, b) => setHeading(t, a, b, 2),
  h3: (t, a, b) => setHeading(t, a, b, 3),
  bullet: (t, a, b) => toggleBlock(t, a, b, "bullet"),
  ordered: (t, a, b) => toggleBlock(t, a, b, "ordered"),
  task: (t, a, b) => toggleBlock(t, a, b, "task"),
  quote: (t, a, b) => toggleBlock(t, a, b, "quote")
};

function format(view: EditorView, event: KeyboardEvent): boolean {
  const edit = EDITS[noteShortcut(event) ?? ""];
  if (!edit) return false;
  const { from, to } = view.state.selection.main;
  const result = edit(view.state.doc.toString(), from, to);
  view.dispatch({ changes: result.changes, selection: EditorSelection.single(result.selection.from, result.selection.to), scrollIntoView: true, userEvent: "input.format" });
  return true;
}

// CodeMirror's keys, without those of the app's shortcuts: its Ctrl+Shift+K
// deletes a line. A binding is not told the key pressed, so `pressed` says.
function libraryKeys(pressed: () => KeyboardEvent | null): KeyBinding[] {
  const unless = (command?: Command, taken = false): Command | undefined => command && ((view) => {
    const event = pressed();
    return !(event && claimed(event)) && (command(view) || taken);
  });
  return [...defaultKeymap, ...historyKeymap].map(({ run, shift, preventDefault, ...binding }) => {
    const [guardedRun, guardedShift] = [unless(run, preventDefault), unless(shift, preventDefault)];
    return { ...binding, ...(guardedRun && { run: guardedRun }), ...(guardedShift && { shift: guardedShift }) };
  });
}

// A closing editor's text and selection, for `kept` of the next, and with
// `undo` its undo list. `syncSource` then brings in text changed since.
const KEPT = { history: historyField };
const undoList = new Compartment();
export const keepSource = (view: EditorView, undo: boolean): unknown => view.state.toJSON(undo ? KEPT : {});

// `onFiles`: files pasted or dropped in; `at` is where a drop landed.
export function createSource(parent: HTMLElement, doc: string, options: { placeholder: string; onChange: (doc: string) => void; onKey?: (event: KeyboardEvent) => boolean; onCursor?: (view: EditorView) => void; onFiles?: ((files: File[], at: number | null) => void) | undefined; extensions?: Extension[]; kept?: unknown }) {
  const files = (data: DataTransfer | null) => (data ? [...data.files] : []);
  let pressed: KeyboardEvent | null = null;
  const open = (config: EditorStateConfig) => (options.kept ? EditorState.fromJSON(options.kept, config, KEPT) : EditorState.create(config));
  return new EditorView({
    parent,
    state: open({
      doc,
      extensions: [
        ...(options.extensions ?? []),
        Prec.highest(EditorView.domEventHandlers({
          keydown: (event, view) => {
            pressed = event;
            return (options.onKey?.(event) ?? false) || format(view, event);
          },
          // The browser's own Ctrl+B.
          beforeinput: (event) => {
            if (!event.inputType.startsWith("format")) return false;
            event.preventDefault();
            return true;
          },
          paste: (event) => {
            const found = pastedFiles(event.clipboardData);
            if (!found.length || !options.onFiles) return false;
            event.preventDefault();
            options.onFiles(found, null);
            return true;
          },
          drop: (event, view) => {
            const found = files(event.dataTransfer);
            if (!found.length || !options.onFiles) return false;
            event.preventDefault();
            options.onFiles(found, view.posAtCoords({ x: event.clientX, y: event.clientY }));
            return true;
          }
        })),
        undoList.of(history()),
        keymap.of([...libraryKeys(() => pressed), indentWithTab]),
        indentUnit.of("  "),
        // Enter continues lists and quotes; no highlighting, so the text
        // reads as written.
        markdown({ base: markdownLanguage }),
        markerField,
        calloutLines,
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

// The part of `old`, which starts at `at`, that differs from `next`.
function changed(at: number, old: string, next: string) {
  let start = 0;
  while (start < old.length && start < next.length && old[start] === next[start]) start++;
  let endA = old.length;
  let endB = next.length;
  while (endA > start && endB > start && old[endA - 1] === next[endB - 1]) { endA--; endB--; }
  return { from: at + start, to: at + endA, insert: next.slice(start, endB) };
}

// Whether making the text `doc` changes the paragraph that the selection is in.
export function changesParagraph(state: EditorState, doc: string) {
  const now = state.doc.toString();
  if (now === doc) return false;
  let from = 0, end = now.length, to = doc.length;
  while (from < end && from < to && now[from] === doc[from]) from++;
  while (end > from && to > from && now[end - 1] === doc[to - 1]) { end--; to--; }
  const { main } = state.selection;
  let first = state.doc.lineAt(main.from), last = state.doc.lineAt(main.to);
  while (first.number > 1 && state.doc.line(first.number - 1).text.trim()) first = state.doc.line(first.number - 1);
  while (last.number < state.doc.lines && state.doc.line(last.number + 1).text.trim()) last = state.doc.line(last.number + 1);
  // New lines put before or after it leave it as it is.
  if (from === end && ((from === last.to && doc[from] === "\n") || from === first.from)) return false;
  return from <= last.to && end >= first.from;
}

// Writes `next` over the link `markdown`, in the text and in every step of the
// undo list. The list would take a changed link for other text and, undone
// over it, leave the link beside the words. That needs both to be one length,
// as links to two records are.
export function relinkSource(view: EditorView, markdown: string, next: string) {
  const at = view.state.doc.toString().indexOf(markdown);
  const kept = view.state.toJSON(KEPT);
  if (at >= 0) view.dispatch({ changes: { from: at, to: at + markdown.length, insert: next }, annotations: Transaction.addToHistory.of(false) });
  if (next.length !== markdown.length) return;
  const inText = (link: string) => JSON.stringify(link).slice(1, -1);
  const steps = JSON.parse(JSON.stringify(kept.history).replaceAll(inText(markdown), () => inText(next)));
  const list = EditorState.fromJSON({ ...kept, history: steps }, {}, KEPT).field(historyField);
  view.dispatch({ effects: undoList.reconfigure([]) });
  view.dispatch({ effects: undoList.reconfigure([history(), historyField.init(() => list)]) });
}

// Replaces the text with `doc` by changing only what differs in each run of
// changed lines, so the cursor and the match that find shows stay put. The
// editor keeps every line break as \n. Undo leaves these changes in place.
export function syncSource(view: EditorView, doc: string) {
  const current = view.state.doc.toString();
  const text = doc.replace(/\r\n?/g, "\n");
  if (current === text) return;
  const a = lines(current);
  const b = lines(text);
  // Null for texts too different to compare by line: then it is one run.
  const kept = matches(a, b) ?? new Map<number, number>();
  const changes: ReturnType<typeof changed>[] = [];
  let old = "";
  let at = 0;
  let next = 0;
  const run = (end: number) => {
    const insert = b.slice(next, end).join("");
    if (old || insert) changes.push(changed(at, old, insert));
  };
  a.forEach((line, i) => {
    const same = kept.get(i);
    if (same === undefined) { old += line; return; }
    run(same);
    at += old.length + line.length;
    old = "";
    next = same + 1;
  });
  run(b.length);
  view.dispatch({ changes, annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)] });
}
