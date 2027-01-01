import { createSignal, type Accessor } from "solid-js";
import { EditorState, NodeSelection, Plugin, PluginKey, TextSelection, type Command, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, EditorView, type NodeView } from "prosemirror-view";
import { Slice, type MarkType, type Node, type NodeType, type ResolvedPos } from "prosemirror-model";
import { baseKeymap, chainCommands, exitCode, lift, setBlockType, toggleMark, wrapIn } from "prosemirror-commands";
import { closeHistory, history, redo, undo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { InputRule, inputRules, textblockTypeInputRule, wrappingInputRule, undoInputRule } from "prosemirror-inputrules";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "prosemirror-schema-list";
import { alignsIn, fromMarkdown, schema, wikiTarget, type Align } from "./markdown_doc";
import { EmbedImageView, ImageView } from "./image_view";
import { blockHandles, columnWidths, type LineInsert } from "./blocks";
import { footnotes } from "./footnotes";
import { dateWords } from "./date_words";
import { CellView, TableView, cellAt, deleteColumn, deleteRow, downFromTable, enterInCell, goToCell, newTable, tableFit, markEmptyColumns, pressUnder, EMPTY_LINE, type CellAt } from "./tables";
import { cleanPastedHtml, pastedFiles } from "./paste";
import { pulses } from "./pulse";
import { DESCRIBE_EVENT, type Described } from "./marks";
import { growSelection, scopes, shrinkSelection } from "./scopes";
import { keptPosition } from "./kept_position";
import { outsideStays, takesOutside } from "./take_rich";
import { fillPill } from "../ui/record_card";
import type { Pill } from "../links";
import { isRawLabel, urlLabel } from "../link_label";
import { namesFile, namesImage, type AttachmentLookup } from "../markdown";
import { namesMedia } from "../capture_kinds";
import { EmbedMediaView } from "./media_view";
import { DrawingView, intoDrawing } from "./drawing_view";
import type { Store } from "../store";
import { linkText, pathLinkName } from "../note_links";
import { calloutType, draftHash } from "../callout";
import { noteShortcut } from "../shortcuts";
import { keepComposer } from "./list_composer";
import "../styles/later/note_text.css";

// Commands, keys and input rules of the rich editor. Every command maps to
// Markdown the serializer can write.

const { nodes: n, marks: m } = schema;

export type Format =
  | "bold" | "italic" | "strike" | "code" | "link"
  | "paragraph" | "h1" | "h2" | "h3"
  | "bullet" | "ordered" | "task" | "quote" | "callout"
  | "left" | "center" | "right";

const ALIGNS: Partial<Record<Format, Align>> = { left: "", center: "center", right: "right" };

const MARK: Partial<Record<Format, MarkType>> = { bold: m.strong, italic: m.em, strike: m.strike, code: m.code };

export function markActive(state: EditorState, type: MarkType) {
  const { from, $from, to, empty } = state.selection;
  if (empty) return !!type.isInSet(state.storedMarks || $from.marks());
  return state.doc.rangeHasMark(from, to, type);
}

// The list, quote or heading the selection is in, for the menu's pressed
// states and for toggling off.
function ancestor(state: EditorState, test: (node: Node) => boolean) {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) if (test($from.node(d))) return $from.node(d);
  return null;
}

// The paragraphs and headings of the selection that can be aligned: those
// on the page or in a column.
export function alignable(state: EditorState) {
  const found: { node: Node; pos: number }[] = [];
  const { from, to } = state.selection;
  state.doc.nodesBetween(from, to, (node, pos, parent) => {
    if (!node.isTextblock) return true;
    if ((node.type === n.paragraph || node.type === n.heading) && parent && alignsIn(parent)) found.push({ node, pos });
    return false;
  });
  return found;
}

function setAlign(align: Align): Command {
  return (state, dispatch) => {
    const blocks = alignable(state);
    if (!blocks.length) return false;
    if (dispatch) {
      const tr = state.tr;
      for (const { node, pos } of blocks) tr.setNodeMarkup(pos, undefined, { ...node.attrs, align });
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

export function active(state: EditorState, format: Format): boolean {
  const mark = MARK[format];
  if (mark) return markActive(state, mark);
  const align = ALIGNS[format];
  if (align != null) {
    const blocks = alignable(state);
    return !!blocks.length && blocks.every((b) => (b.node.attrs.align === "left" ? "" : b.node.attrs.align) === align);
  }
  const parent = state.selection.$from.parent;
  switch (format) {
    case "link": return markActive(state, m.link);
    case "paragraph": return parent.type === n.paragraph && !ancestor(state, (x) => x.type === n.list_item || x.type === n.blockquote);
    case "h1": case "h2": case "h3": return parent.type === n.heading && parent.attrs.level === Number(format[1]);
    case "quote": return !!ancestor(state, (x) => x.type === n.blockquote);
    case "callout": return !!ancestor(state, (x) => x.type === n.callout);
    case "task": return !!ancestor(state, (x) => x.type === n.list_item && x.attrs.checked != null);
    case "bullet": return listKind(state) === n.bullet_list && !active(state, "task");
    case "ordered": return listKind(state) === n.ordered_list;
    default: return false;
  }
}

// Plain text that reads as Markdown: a heading, list, quote, fence or table
// line, or a link, bold run or inline code.
const MD_BLOCK = /^(#{1,6} |\s*[-*+] |\s*\d+[.)] |> |```|~~~|\|.*\|\s*$)/m;
const MD_INLINE = /\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\s]+\)|`[^`\n]+`/;
// A clipboard whose HTML only styles the text, as a code editor's does.
const SEMANTIC_HTML = /<(h[1-6]|ul|ol|li|table|strong|b|em|i|a|img|blockquote|p)[\s>]/i;

// Pasted Markdown as the nodes it stands for; null for other text, or
// inside code, where the text goes in as typed.
function markdownSlice(text: string, $at: ResolvedPos): Slice | null {
  if ($at.parent.type.spec.code || !(MD_BLOCK.test(text) || MD_INLINE.test(text))) return null;
  const content = fromMarkdown(text.replace(/\r\n?/g, "\n")).doc.content;
  if (!content.childCount) return null;
  // An outer paragraph joins the text around the caret; a heading, list or
  // table stays whole.
  const open = (node: Node | null) => (node?.type === n.paragraph ? 1 : 0);
  return new Slice(content, open(content.firstChild), open(content.lastChild));
}

function listKind(state: EditorState): NodeType | null {
  return ancestor(state, (x) => x.type === n.bullet_list || x.type === n.ordered_list)?.type ?? null;
}

function heading(level: number): Command {
  return (state, dispatch) => {
    const parent = state.selection.$from.parent;
    const align = parent.attrs.align ?? "";
    if (parent.type === n.heading && parent.attrs.level === level) return setBlockType(n.paragraph, { align })(state, dispatch);
    return setBlockType(n.heading, { level, align })(state, dispatch);
  };
}

// Sets `checked` on the list items around the selection: false makes them
// tasks, null plain items.
function markItems(tr: Transaction, checked: boolean | null) {
  const { from, to } = tr.selection;
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type === n.list_item && (checked === null ? node.attrs.checked != null : node.attrs.checked == null)) {
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, checked });
    }
  });
  return tr;
}

function list(type: NodeType, task = false): Command {
  return (state, dispatch, view) => {
    const kind = listKind(state);
    const isTask = active(state, "task");
    if (kind === type && isTask === task) return liftListItem(n.list_item)(state, dispatch);
    if (kind === n.bullet_list && type === n.bullet_list) {
      // Plain list to task list and back keeps the list.
      if (dispatch) dispatch(markItems(state.tr, task ? false : null));
      return true;
    }
    if (kind) {
      const range = state.selection.$from.blockRange(state.selection.$to, (x) => x.type === kind);
      if (!range) return false;
      if (dispatch) {
        const tr = state.tr.setNodeMarkup(range.$from.before(range.depth), type, type === n.bullet_list ? { tight: range.parent.attrs.tight, bullet: "-" } : { order: 1, tight: range.parent.attrs.tight });
        dispatch(task ? markItems(tr, false) : tr);
      }
      return true;
    }
    return wrapInList(type)(state, dispatch && ((tr) => dispatch(task ? markItems(tr, false) : tr)), view);
  };
}

function quote(): Command {
  return (state, dispatch) => (active(state, "quote") ? lift(state, dispatch) : wrapIn(n.blockquote)(state, dispatch));
}

// Puts the selected blocks in a note callout, or takes them out of the
// callout they are in.
function callout(): Command {
  return (state, dispatch) => {
    if (!active(state, "callout")) return wrapIn(n.callout)(state, dispatch);
    const { $from, $to } = state.selection;
    const range = $from.blockRange($to, (x) => x.type === n.callout);
    if (!range) return false;
    if (dispatch) dispatch(state.tr.lift(range, range.depth - 1).scrollIntoView());
    return true;
  };
}

// Sets or clears a link on the selection. An empty href removes it.
export function setLink(href: string): Command {
  return (state, dispatch) => {
    let { from, to } = state.selection;
    if (state.selection.empty) {
      const range = markRange(state, m.link);
      if (!range) return false;
      ({ from, to } = range);
    }
    if (dispatch) {
      const tr = state.tr.removeMark(from, to, m.link);
      if (href.trim()) tr.addMark(from, to, m.link.create({ href: href.trim() }));
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

// The extent of a mark around the cursor.
export function markRange(state: EditorState, type: MarkType) {
  const { $from } = state.selection;
  const mark = type.isInSet($from.marks()) || ($from.nodeBefore && type.isInSet($from.nodeBefore.marks));
  if (!mark) return null;
  let start = $from.index();
  let end = start;
  const parent = $from.parent;
  while (start > 0 && mark.isInSet(parent.child(start - 1).marks)) start--;
  while (end < parent.childCount && mark.isInSet(parent.child(end).marks)) end++;
  let pos = $from.start();
  let from = pos;
  for (let i = 0; i < end; i++) {
    if (i === start) from = pos;
    pos += parent.child(i).nodeSize;
  }
  return { from, to: pos, href: mark.attrs.href as string };
}

export function command(format: Format): Command {
  const mark = MARK[format];
  if (mark) return toggleMark(mark);
  const align = ALIGNS[format];
  if (align != null) return setAlign(align);
  switch (format) {
    case "paragraph": return (state, dispatch) => setBlockType(n.paragraph, { align: state.selection.$from.parent.attrs.align ?? "" })(state, dispatch);
    case "h1": return heading(1);
    case "h2": return heading(2);
    case "h3": return heading(3);
    case "bullet": return list(n.bullet_list);
    case "ordered": return list(n.ordered_list);
    case "task": return list(n.bullet_list, true);
    case "quote": return quote();
    case "callout": return callout();
    default: return () => false;
  }
}

// The formats with a shortcut, which has the same id.
const KEYED: ReadonlySet<string> = new Set<Format>(["bold", "italic", "strike", "code", "paragraph", "h1", "h2", "h3", "bullet", "ordered", "task", "quote", "left", "center", "right"]);

// The keys are taken even where the format can't apply: the browser may
// have them too, as Ctrl+Shift+R reloads the page.
const formatKeys = () => new Plugin({
  props: {
    handleKeyDown(view, event) {
      const asked = noteShortcut(event);
      if (!asked || !KEYED.has(asked)) return false;
      command(asked as Format)(view.state, view.dispatch, view);
      return true;
    }
  }
});

// Typing Markdown at the start of a line or around a word formats it, the
// way the source would read. Inside inline code what is typed stays as typed.
function markRule(pattern: RegExp, type: MarkType) {
  return new InputRule(pattern, (state, match, start, end) => {
    if (m.code.isInSet(state.storedMarks ?? state.selection.$from.marks())) return null;
    const text = match[2];
    const lead = match[1].length;
    const tr = state.tr.replaceWith(start + lead, end, schema.text(text, [type.create()]));
    return tr.removeStoredMark(type);
  });
}

// A list marker typed at the start of an empty list item, as when the
// writer types "- " on the line Enter continued, is taken as the marker of
// that item rather than a list inside it: the text goes, and a bullet
// marker makes the item a plain one, a number makes the list numbered.
// Tab nests an item.
function itemMarker() {
  return new InputRule(/^([-+*]|\d+[.)])\s$/, (state, match, start, end) => {
    const $from = state.selection.$from;
    const item = $from.depth >= 2 ? $from.node($from.depth - 1) : null;
    if (item?.type !== n.list_item || $from.index($from.depth - 1) !== 0 || $from.parent.content.size !== match[0].length - 1) return null;
    const tr = state.tr.delete(start, end);
    const list = $from.node($from.depth - 2);
    const type = /\d/.test(match[1]) ? n.ordered_list : n.bullet_list;
    if (type === n.bullet_list && item.attrs.checked != null) tr.setNodeMarkup($from.before($from.depth - 1), undefined, { ...item.attrs, checked: null });
    if (list.type !== type) tr.setNodeMarkup($from.before($from.depth - 2), type, type === n.bullet_list ? { tight: list.attrs.tight, bullet: match[1] } : { order: 1, tight: list.attrs.tight, delim: match[1].slice(-1) });
    return tr;
  });
}

function rules() {
  return inputRules({
    rules: [
      textblockTypeInputRule(/^(#{1,6})\s$/, n.heading, (match) => ({ level: match[1].length })),
      wrappingInputRule(/^\s*>\s$/, n.blockquote),
      itemMarker(),
      // A list typed one item per line is tight: no blank lines between items.
      wrappingInputRule(/^\s*([-+*])\s$/, n.bullet_list, (match) => ({ bullet: match[1], tight: true })),
      wrappingInputRule(/^(\d+)\.\s$/, n.ordered_list, (match) => ({ order: +match[1], tight: true }), (match, node) => node.childCount + node.attrs.order === +match[1]),
      // A typed `[[Target]]` or `[[Target|label]]` becomes a link.
      new InputRule(/!?\[\[[^[\]\n]+\]\]$/, (state, match, start, end) => state.tr.replaceWith(start, end, n.wikilink.create({ raw: match[0] })), { inCodeMark: false }),
      new InputRule(/^\[([ xX])\]\s$/, (state, match, start, end) => {
        const item = ancestor(state, (x) => x.type === n.list_item);
        if (!item || state.selection.$from.parentOffset !== match[0].length - 1) return null;
        const tr = state.tr.delete(start, end);
        const pos = state.selection.$from.before(state.selection.$from.depth - 1);
        return tr.setNodeMarkup(pos, undefined, { ...item.attrs, checked: match[1] !== " " });
      }),
      // `[!note] ` at the start of a quote makes it a callout.
      new InputRule(/^\[!([^\]\n]+)\]([+-]?)\s$/, (state, match, start, end) => {
        const $from = state.selection.$from;
        const quote = $from.node($from.depth - 1);
        if ($from.depth < 2 || quote.type !== n.blockquote || $from.index($from.depth - 1) !== 0) return null;
        return state.tr.delete(start, end).setNodeMarkup($from.before($from.depth - 1), n.callout, { kind: match[1], fold: match[2], title: "" });
      }),
      // `[^label]` becomes a footnote reference, and one followed by `: ` at
      // the start of a paragraph makes that paragraph the footnote's text.
      new InputRule(/\[\^([^\]\s]+)\]$/, (state, match, start, end) => state.tr.replaceWith(start, end, n.footnote_ref.create({ label: match[1] })), { inCodeMark: false }),
      new InputRule(/^￼:\s$/, (state, _match, start, end) => {
        const $from = state.selection.$from;
        const ref = $from.parent.firstChild;
        if ($from.parent.type !== n.paragraph || ref?.type !== n.footnote_ref) return null;
        const tr = state.tr.delete(start, end);
        const range = tr.doc.resolve(start).blockRange();
        return range ? tr.wrap(range, [{ type: n.footnote_def, attrs: { label: ref.attrs.label } }]) : null;
      }),
      textblockTypeInputRule(/^```([\w-]*)\s$/, n.code_block, (match) => ({ params: match[1] || "" })),
      // `---`, `***` or `___` as a whole top-level line becomes a divider. The
      // caret stays in the line, now empty, so Backspace can map it back.
      new InputRule(/^(?:---|\*\*\*|___)$/, (state, match, start, end) => {
        const $from = state.selection.$from;
        if ($from.depth !== 1 || $from.parent.type !== n.paragraph || $from.parent.content.size !== match[0].length - 1) return null;
        return state.tr.delete(start, end).insert(start - 1, n.horizontal_rule.create());
      }, { inCodeMark: false }),
      // `![alt](src)` is an image, so a `!` before the bracket is not a link.
      new InputRule(/(^|[^!\\])\[([^[\]\n]+)\]\(([^()\s]+)\)$/, (state, match, start, end) => {
        const from = start + match[1].length;
        return state.tr.replaceWith(from, end, schema.text(match[2], [m.link.create({ href: match[3] })])).removeStoredMark(m.link);
      }, { inCodeMark: false }),
      new InputRule(/(^|[^\\])!\[([^[\]\n]*)\]\(([^()\s]+)\)$/, (state, match, start, end) => {
        const from = start + match[1].length;
        // After an unclosed backtick the words become inline code.
        const $from = state.doc.resolve(from);
        if ((state.doc.textBetween($from.start(), from).split("`").length - 1) % 2) return null;
        return state.tr.replaceWith(from, end, n.image.create({ src: match[3], alt: match[2] || null }));
      }, { inCodeMark: false }),
      markRule(/(^|[^*])\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, m.strong),
      markRule(/(^|[^*\w])\*([^*\s](?:[^*]*[^*\s])?)\*$/, m.em),
      markRule(/(^|[^_\w])_([^_\s](?:[^_]*[^_\s])?)_$/, m.em),
      markRule(/(^|[^~])~~([^~\s](?:[^~]*[^~\s])?)~~$/, m.strike),
      markRule(/(^|[^`])`([^`]+)`$/, m.code)
    ]
  });
}

// A table, HTML block or set of columns next to the caret is selected by the
// first Backspace or Delete and removed by the second, so one key press
// never takes a whole block away unseen. An empty line is still removed
// first, as ProseMirror does.
function selectWhole(dir: -1 | 1): Command {
  return (state, dispatch) => {
    const { $cursor } = state.selection as TextSelection;
    if (!$cursor || !$cursor.parent.content.size) return false;
    if ($cursor.parentOffset !== (dir < 0 ? 0 : $cursor.parent.content.size)) return false;
    for (let d = $cursor.depth - 1; d >= 0; d--) {
      const index = $cursor.index(d);
      if (dir < 0 ? index === 0 : index === $cursor.node(d).childCount - 1) continue;
      const pos = dir < 0 ? $cursor.before(d + 1) : $cursor.after(d + 1);
      const $pos = state.doc.resolve(pos);
      const next = dir < 0 ? $pos.nodeBefore : $pos.nodeAfter;
      if (!next || !((next.isBlock && next.isAtom) || next.type === n.columns || next.type === n.table)) return false;
      if (dispatch) dispatch(state.tr.setSelection(NodeSelection.create(state.doc, dir < 0 ? pos - next.nodeSize : pos)).scrollIntoView());
      return true;
    }
    return false;
  };
}

// Draws a live list into `el` and answers how to take it away. `text` is its
// Markdown now, `set` changes it and `leave` puts the focus back in the note's
// text.
export type DrawList = (el: HTMLElement, list: { text: Accessor<string>; set: (text: string) => void; leave: () => void }) => () => void;

export interface RichOptions {
  placeholder: string;
  renderRaw: (source: string) => string;
  // For the names of the notes that a drawing is made from.
  store?: Store | undefined;
  onChange: (doc: Node) => void;
  onSelection: (view: EditorView) => void;
  onLinkKey: (view: EditorView) => void;
  // `file` marks an embedded file, which is never a note to make.
  onOpen: (link: { wiki?: string; href?: string; text?: string; file?: boolean }) => void;
  // Runs before the editor's own keys; true when it handled the key.
  onKey?: (event: KeyboardEvent) => boolean;
  // The current name of a referenced record, or null when it cannot be read.
  referenceLabel?: (href: string, saved: string) => Promise<Pill | null>;
  // The pill shown from the saved label until referenceLabel answers.
  referenceSaved?: (href: string, saved: string) => Pill;
  // A right click in a table cell: where, and what can be done to its row
  // and column.
  onTableMenu?: (at: { left: number; top: number }, actions: TableAction[]) => void;
  // A right-click on a link, a note link, a reference, an image or a
  // checkbox, which has actions of its own; plain text keeps the browser's menu.
  onObjectMenu?: (event: MouseEvent, el: HTMLElement, view: EditorView) => void;
  // A draft answer was discarded; `hash` is its question's.
  onDraftDiscard?: ((hash: string) => void) | undefined;
  // Files pasted or dropped in; `at` is where a drop landed.
  onFiles?: ((files: File[], at: number | null) => void) | undefined;
  // Without it a live list shows as the callout it is written as.
  liveList?: DrawList | undefined;
  // Where an embedded image's bytes are, or null when there is no such file.
  imageUrl?: ((name: string) => Promise<string | null>) | undefined;
  // Calls `fn` when the files change, so an embed that found none asks
  // again; returns the unwatch.
  watchFiles?: ((fn: () => void) => () => void) | undefined;
  // The file's upload from this device, while it goes up or after it failed.
  uploadState?: ((name: string) => { error: string | null } | null) | undefined;
  // For the length and picture of an embedded video or sound.
  lookupFile?: AttachmentLookup | undefined;
  // The box the editor scrolls in, as a canvas card's: the caret is kept in
  // its view and the page around it is not scrolled.
  scroller?: (() => HTMLElement | null | undefined) | undefined;
}

// Scrolls `box` so the caret is in it. Measured in client pixels, which a
// zoomed canvas scales.
function caretInBox(view: EditorView, box: HTMLElement) {
  if (box.scrollHeight <= box.clientHeight) return;
  const r = box.getBoundingClientRect();
  const scale = r.height / box.offsetHeight || 1;
  const caret = view.coordsAtPos(view.state.selection.head);
  if (caret.bottom > r.bottom) box.scrollTop += (caret.bottom - r.bottom) / scale + 4;
  else if (caret.top < r.top) box.scrollTop -= (r.top - caret.top) / scale + 4;
}

// Enter on a selected image or link starts a new line after it instead of
// replacing it.
const enterAfterSelectedNode: Command = (state, dispatch) => {
  const sel = state.selection;
  if (!(sel instanceof NodeSelection) || !sel.node.isInline) return false;
  if (dispatch) {
    const tr = state.tr.setSelection(TextSelection.create(state.doc, sel.to));
    dispatch(tr.split(sel.to).scrollIntoView());
  }
  return true;
};

// Enter at the end of a line that holds only a code fence, such as "```js",
// starts a code block, as a space after it does.
const enterAfterFence: Command = (state, dispatch) => {
  const { $cursor } = state.selection as TextSelection;
  if (!$cursor || $cursor.parent.type !== n.paragraph || $cursor.parentOffset !== $cursor.parent.content.size) return false;
  const fence = /^```([\w-]*)$/.exec($cursor.parent.textContent);
  if (!fence) return false;
  if (dispatch) {
    const start = $cursor.start();
    dispatch(state.tr.delete(start, $cursor.pos).setBlockType(start, start, n.code_block, { params: fence[1] }).scrollIntoView());
  }
  return true;
};

const PIPE_ROW = /^\s*\|.*\|\s*$/;
const SEPARATOR_ROW = /^\s*\|?(\s*:?-+:?\s*\|)+\s*(:?-+:?\s*)?$/;

// The table Markdown `source` reads as, or null when it is not one.
function tableFrom(source: string): Node | null {
  const first = fromMarkdown(source).doc.firstChild;
  return first?.type === n.table ? first : null;
}

// Table rows typed one line at a time: Enter after a separator row under a
// header row makes them a table, and Enter after a row right below a table
// adds it to the table. The caret goes to a new line after the table.
const enterTypedTable: Command = (state, dispatch) => {
  const { $cursor } = state.selection as TextSelection;
  if (!$cursor || $cursor.parent.type !== n.paragraph || $cursor.parentOffset !== $cursor.parent.content.size) return false;
  const line = $cursor.parent.textContent;
  const index = $cursor.index($cursor.depth - 1);
  const before = index > 0 ? $cursor.node($cursor.depth - 1).child(index - 1) : null;
  let table: Node | null = null;
  if (before?.type === n.paragraph && SEPARATOR_ROW.test(line) && PIPE_ROW.test(before.textContent)) {
    table = tableFrom(`${before.textContent}\n${line}\n`);
  } else if (before?.type === n.table && PIPE_ROW.test(line)) {
    const header = before.firstChild!;
    const width = header.childCount;
    const row = tableFrom(`|${" x |".repeat(width)}\n|${" --- |".repeat(width)}\n${line}\n`)?.child(1);
    if (row) {
      const cells = Array.from({ length: width }, (_, c) => n.table_cell.create({ header: false, align: header.child(c).attrs.align }, row.maybeChild(c)?.content));
      table = n.table.create(before.attrs, [...before.children, n.table_row.create(null, cells)]);
    }
  }
  if (!table || !before) return false;
  if (dispatch) {
    const from = $cursor.before() - before.nodeSize;
    const tr = state.tr.replaceWith(from, $cursor.after(), [table, n.paragraph.create()]);
    dispatch(tr.setSelection(TextSelection.create(tr.doc, from + table.nodeSize + 1)).scrollIntoView());
  }
  return true;
};

function droppedFiles(data: DataTransfer | null): File[] {
  return data ? [...data.files] : [];
}

class ReferenceView implements NodeView {
  dom: HTMLAnchorElement;
  constructor(node: Node, label: RichOptions["referenceLabel"], first: RichOptions["referenceSaved"]) {
    const { href, label: saved } = node.attrs as { href: string; label: string };
    this.dom = document.createElement("a");
    this.dom.className = "ref";
    this.dom.contentEditable = "false";
    this.dom.dataset.ref = href.replace(/^aquamarine:/, "");
    this.dom.dataset.label = saved;
    fillPill(this.dom, first?.(href, saved) ?? { text: saved, icon: null }, saved);
    label?.(href, saved).then((shown) => {
      if (this.dom.isConnected) fillPill(this.dom, shown, saved);
    });
  }
  ignoreMutation() { return true; }
}

class TaskView implements NodeView {
  dom: HTMLLIElement;
  contentDOM: HTMLDivElement;
  box: HTMLInputElement;
  constructor(node: Node, view: EditorView, getPos: () => number | undefined) {
    this.dom = document.createElement("li");
    this.box = document.createElement("input");
    this.box.type = "checkbox";
    this.box.contentEditable = "false";
    this.box.addEventListener("mousedown", (e) => e.preventDefault());
    this.box.addEventListener("click", () => {
      const pos = getPos();
      if (pos == null) return;
      const current = view.state.doc.nodeAt(pos);
      if (current) view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, checked: !current.attrs.checked }));
    });
    this.contentDOM = document.createElement("div");
    this.dom.append(this.box, this.contentDOM);
    this.render(node);
  }
  render(node: Node) {
    const task = node.attrs.checked != null;
    this.dom.className = task ? "todo" : "";
    this.box.hidden = !task;
    this.box.checked = !!node.attrs.checked;
  }
  update(node: Node) {
    if (node.type !== n.list_item) return false;
    this.render(node);
    return true;
  }
  ignoreMutation(mutation: MutationRecord | { type: "selection" }) {
    return mutation.type !== "selection" && mutation.target === this.box;
  }
}

// The types the picker offers; any other type written in a note is kept.
export const CALLOUT_KINDS = ["note", "abstract", "info", "todo", "tip", "success", "question", "warning", "failure", "danger", "bug", "example", "quote"];

const titleCase = (kind: string) => kind.charAt(0).toUpperCase() + kind.slice(1).toLowerCase();

// A callout: a title line with a type picker over the icon and the title as
// a text field, then the blocks inside.
class CalloutView implements NodeView {
  dom: HTMLDivElement;
  contentDOM: HTMLDivElement;
  head: HTMLDivElement;
  kind: HTMLSelectElement;
  title: HTMLInputElement;
  constructor(private node: Node, view: EditorView, getPos: () => number | undefined) {
    this.dom = document.createElement("div");
    this.head = document.createElement("div");
    this.head.className = "callout-title";
    this.head.contentEditable = "false";
    this.kind = document.createElement("select");
    this.kind.className = "callout-kind";
    this.kind.setAttribute("aria-label", "Callout type");
    this.title = document.createElement("input");
    this.title.className = "callout-name";
    this.title.type = "text";
    this.title.setAttribute("aria-label", "Callout title");
    this.head.append(this.kind, this.title);
    this.contentDOM = document.createElement("div");
    this.dom.append(this.head, this.contentDOM);
    const set = (attrs: Record<string, string>) => {
      const pos = getPos();
      if (pos != null) view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, ...attrs }));
    };
    this.kind.addEventListener("change", () => set({ kind: this.kind.value }));
    this.title.addEventListener("input", () => set({ title: this.title.value }));
    this.title.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== "ArrowDown") return;
      e.preventDefault();
      const pos = getPos();
      if (pos == null) return;
      view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos + 1))));
      view.focus();
    });
    this.render(node);
  }
  render(node: Node) {
    const kind = calloutType(String(node.attrs.kind));
    this.dom.className = "callout";
    this.dom.dataset.callout = kind;
    const kinds = CALLOUT_KINDS.includes(kind) ? CALLOUT_KINDS : [...CALLOUT_KINDS, kind];
    if (this.kind.options.length !== kinds.length || !kinds.includes(this.kind.value)) {
      this.kind.replaceChildren(...kinds.map((k) => new Option(titleCase(k), k)));
    }
    this.kind.value = kind;
    this.title.placeholder = titleCase(kind);
    if (this.title.value !== node.attrs.title) this.title.value = node.attrs.title;
  }
  update(node: Node) {
    if (node.type !== n.callout || isDraft(node)) return false;
    this.node = node;
    this.render(node);
    return true;
  }
  stopEvent(event: Event) { return this.head.contains(event.target as globalThis.Node); }
  ignoreMutation(mutation: MutationRecord | { type: "selection"; target: globalThis.Node }) {
    return this.head.contains(mutation.target);
  }
}

export const isDraft = (node: Node) => calloutType(String(node.attrs.kind)) === "draft";
let draftBodies = 0;
const draftViews = new WeakMap<globalThis.Node, DraftCalloutView>();

// Unfolds the drafts around a position in their hidden bodies. The arrow
// keys can move the caret into one, where typing would be out of sight.
export function openDraftAt(view: EditorView, pos: number) {
  const at = view.state.doc.resolve(pos);
  for (let depth = at.depth; depth > 0; depth--) {
    if (at.node(depth).type !== n.callout) continue;
    const dom = view.nodeDOM(at.before(depth));
    const draft = dom ? draftViews.get(dom) : undefined;
    if (draft && !draft.open) {
      draft.open = true;
      draft.render();
    }
  }
}

// The blocks Keep leaves in place of a draft: its title as a paragraph,
// then its body.
function keptDraft(node: Node): Node[] {
  const title = String(node.attrs.title).trim();
  const first = title ? fromMarkdown(title).doc.firstChild : null;
  const lead = first?.type === n.paragraph ? first : title ? n.paragraph.create(null, schema.text(title)) : null;
  const body: Node[] = [];
  node.content.forEach((block) => body.push(block));
  return lead ? [lead, ...body] : body;
}

// A draft answer the question queue wrote under a question, as
// `> [!draft|q-<hash>] First line`: shown as the kit's DraftCard
// (ui/draft-card.tsx), its title folding the rest of the answer in and out.
// Being open is this view's state, never written to the note.
class DraftCalloutView implements NodeView {
  dom: HTMLDivElement;
  contentDOM: HTMLDivElement;
  head: HTMLDivElement;
  toggle: HTMLButtonElement;
  open = false;
  constructor(private node: Node, view: EditorView, getPos: () => number | undefined, onDiscard?: (hash: string) => void) {
    this.dom = document.createElement("div");
    this.dom.className = "callout callout-draft";
    this.dom.dataset.callout = "draft";
    this.head = document.createElement("div");
    this.head.className = "uc-draft uc-draft-bare callout-draft-head";
    this.head.contentEditable = "false";
    this.head.setAttribute("role", "group");
    const text = document.createElement("div");
    text.className = "uc-draft-text";
    const line = document.createElement("p");
    line.className = "uc-draft-head";
    const label = document.createElement("span");
    label.className = "uc-draft-label";
    label.textContent = "Draft";
    this.toggle = document.createElement("button");
    this.toggle.type = "button";
    this.toggle.className = "uc-draft-title uc-draft-open";
    line.append(label, this.toggle);
    text.append(line);
    const actions = document.createElement("div");
    actions.className = "uc-draft-actions";
    const keep = document.createElement("button");
    keep.type = "button";
    keep.className = "btn-primary small";
    keep.textContent = "Keep";
    const discard = document.createElement("button");
    discard.type = "button";
    discard.className = "btn small";
    discard.textContent = "Discard";
    actions.append(keep, discard);
    this.head.append(text, actions);
    this.contentDOM = document.createElement("div");
    this.contentDOM.className = "callout-draft-body";
    this.contentDOM.id = `draft-body-${++draftBodies}`;
    this.toggle.setAttribute("aria-controls", this.contentDOM.id);
    this.dom.append(this.head, this.contentDOM);
    draftViews.set(this.dom, this);

    this.toggle.addEventListener("click", () => { this.open = !this.open; this.render(); });
    keep.addEventListener("click", () => {
      const pos = getPos();
      if (pos == null) return;
      view.dispatch(view.state.tr.replaceWith(pos, pos + this.node.nodeSize, keptDraft(this.node)));
      view.focus();
    });
    discard.addEventListener("click", () => {
      const pos = getPos();
      if (pos == null) return;
      const hash = draftHash(String(this.node.attrs.kind));
      view.dispatch(view.state.tr.delete(pos, pos + this.node.nodeSize));
      view.focus();
      if (hash) onDiscard?.(hash);
    });
    this.render();
  }
  render() {
    const title = fromMarkdown(String(this.node.attrs.title).trim()).doc.textContent.trim() || "Untitled";
    this.toggle.textContent = title;
    this.toggle.setAttribute("aria-expanded", String(this.open));
    this.head.setAttribute("aria-label", `Draft: ${title}`);
    this.contentDOM.hidden = !this.open;
    this.dom.classList.toggle("open", this.open);
  }
  update(node: Node) {
    if (node.type !== n.callout || !isDraft(node)) return false;
    this.node = node;
    this.render();
    return true;
  }
  stopEvent(event: Event) { return this.head.contains(event.target as globalThis.Node); }
  ignoreMutation(mutation: MutationRecord | { type: "selection"; target: globalThis.Node }) {
    return this.head.contains(mutation.target) || (mutation.type === "attributes" && (mutation.target === this.dom || mutation.target === this.contentDOM));
  }
}

class RawView implements NodeView {
  dom: HTMLDivElement;
  constructor(node: Node, render: (source: string) => string) {
    this.dom = document.createElement("div");
    this.dom.className = "raw-block prose";
    this.dom.contentEditable = "false";
    this.dom.title = "Edit in source mode";
    this.dom.innerHTML = render(node.attrs.source);
  }
  stopEvent() { return false; }
  ignoreMutation() { return true; }
}

// A live list. Its rows and controls are the app's, not text of the note, so
// the editor leaves their events alone.
class LiveListView implements NodeView {
  dom: HTMLDivElement;
  private text: Accessor<string>;
  private setText: (text: string) => void;
  private remove: () => void;
  constructor(node: Node, view: EditorView, getPos: () => number | undefined, draw: DrawList) {
    this.dom = document.createElement("div");
    this.dom.className = "live-list";
    this.dom.contentEditable = "false";
    [this.text, this.setText] = createSignal(String(node.attrs.source));
    this.remove = draw(this.dom, {
      text: this.text,
      set: (source) => {
        const pos = getPos();
        if (pos == null || source === this.text()) return;
        const tr = view.state.tr.setNodeMarkup(pos, undefined, { source });
        // A change of the filter is one step to undo; a heading is typed.
        const filter = (text: string) => text.slice(text.indexOf("\n"));
        view.dispatch(filter(source) === filter(this.text()) ? tr : closeHistory(tr));
      },
      leave: () => {
        const pos = getPos();
        if (pos != null) view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
        view.focus();
      }
    });
  }
  update(node: Node) {
    if (node.type !== n.live_list) return false;
    this.setText(node.attrs.source);
    return true;
  }
  // A press beside the rows and controls selects the list.
  stopEvent(event: Event) { return !/^(mouse|pointer|touch|click|drag|drop)/.test(event.type) || !!(event.target as Element).closest("[data-row], button, input, [role=menu]"); }
  ignoreMutation() { return true; }
  destroy() { this.remove(); }
}

// Enter on a selected live list goes to its first row or button.
const enterList: Command = (state, _dispatch, view) => {
  const { selection } = state;
  if (!(selection instanceof NodeSelection) || selection.node.type !== n.live_list) return false;
  (view?.nodeDOM(selection.from) as HTMLElement | null)?.querySelector<HTMLElement>(".check-btn, .page-row, button, input")?.focus();
  return true;
};

// The label shown for a link in place of its text: a readable one for a link
// labelled with its own address, and the day for a Markdown link to a daily
// note named by its title, as a wikilink shows it.
export function readableLabel(text: string, href: string) {
  const note = pathLinkName(href);
  if (!note) return isRawLabel(text, href) ? urlLabel(href) : null;
  const day = text.trim() === note ? linkText(note) : note;
  return day === note ? null : day;
}

// A link shows its readable label until the cursor enters it; the text in
// the page stays as written. Links to notes that do not exist look missing.
function urlLabels(exists?: (title: string) => boolean) {
  return new Plugin({
    props: {
      decorations(state) {
        const { from: at, to: end } = state.selection;
        const found: Decoration[] = [];
        state.doc.descendants((node, pos) => {
          if (exists && node.type === schema.nodes.wikilink) {
            const raw = String(node.attrs.raw);
            const target = wikiTarget(raw);
            if (!raw.startsWith("!") && !namesFile(target) && !exists(target)) found.push(Decoration.node(pos, pos + node.nodeSize, { class: "missing" }));
            return;
          }
          if (!node.isText) return;
          const link = m.link.isInSet(node.marks);
          if (!link) return;
          const href = String(link.attrs.href);
          const to = pos + node.nodeSize;
          const note = pathLinkName(href);
          const missing = !!note && !!exists && !exists(note);
          if (note) found.push(Decoration.inline(pos, to, { class: missing ? "note-link missing" : "note-link" }));
          if (end >= pos && at <= to) return;
          const label = readableLabel(node.text!, href);
          if (!label) return;
          found.push(Decoration.inline(pos, to, { class: "url-raw" }));
          found.push(Decoration.widget(pos, () => {
            const span = document.createElement("span");
            span.className = note ? (missing ? "url-label note-link missing" : "url-label note-link") : "url-label";
            span.title = href;
            span.textContent = label;
            return span;
          }, { marks: [link], key: `${href}\n${label}\n${missing}` }));
        });
        return found.length ? DecorationSet.create(state.doc, found) : null;
      }
    }
  });
}

// Each top-level block with a change mark points at the mark with
// aria-describedby, as the marks' DESCRIBE_EVENT lists them.
const describedKey = new PluginKey<DecorationSet>("described");
function describedBlocks() {
  return new Plugin<DecorationSet>({
    key: describedKey,
    state: {
      init: () => DecorationSet.empty,
      apply: (tr, set) => tr.getMeta(describedKey) as DecorationSet | undefined ?? set.map(tr.mapping, tr.doc)
    },
    view(view) {
      const describe = (e: Event) => {
        const { doc } = view.state;
        const found: Decoration[] = [];
        for (const { el, id } of (e as CustomEvent<Described[]>).detail) {
          if (!view.dom.contains(el)) continue;
          const $at = doc.resolve(view.posAtDOM(el, 0));
          if ($at.depth < 1) continue;
          const from = $at.before(1);
          found.push(Decoration.node(from, from + doc.child($at.index(0)).nodeSize, { "aria-describedby": id }, { id }));
        }
        const shown = describedKey.getState(view.state)!.find();
        const same = shown.length === found.length && found.every((d, i) => shown[i].from === d.from && shown[i].spec.id === d.spec.id);
        if (!same) view.dispatch(view.state.tr.setMeta(describedKey, DecorationSet.create(doc, found)).setMeta("addToHistory", false));
      };
      view.dom.addEventListener(DESCRIBE_EVENT, describe);
      return { destroy: () => view.dom.removeEventListener(DESCRIBE_EVENT, describe) };
    },
    props: { decorations: (state) => describedKey.getState(state) }
  });
}

export function createState(doc: Node, options: Pick<RichOptions, "placeholder"> & { plugins?: Plugin[]; exists?: (title: string) => boolean; insert?: LineInsert }) {
  return EditorState.create({
    doc,
    plugins: [
      ...(options.plugins ?? []),
      urlLabels(options.exists),
      describedBlocks(),
      ...takesOutside(),
      dateWords(),
      footnotes(),
      columnWidths(),
      tableFit(), markEmptyColumns(),
      blockHandles(options.insert),
      rules(),
      history(),
      pulses(),
      scopes(),
      formatKeys(),
      keymap({
        "Mod-z": undo,
        "Mod-y": redo,
        "Mod-Shift-z": redo,
        Backspace: chainCommands(undoInputRule, selectWhole(-1)),
        Delete: selectWhole(1),
        Enter: chainCommands(enterList, enterInCell, enterAfterSelectedNode, enterAfterFence, enterTypedTable, splitListItem(n.list_item)),
        "Shift-Enter": chainCommands(exitCode, (state, dispatch) => {
          if (dispatch) dispatch(state.tr.replaceSelectionWith(n.hard_break.create()).scrollIntoView());
          return true;
        }),
        Tab: chainCommands((_state, _dispatch, v) => !!v && intoDrawing(v), goToCell(1), sinkListItem(n.list_item)),
        "Shift-Tab": chainCommands(goToCell(-1), liftListItem(n.list_item)),
        ArrowDown: downFromTable,
        "Alt-ArrowUp": growSelection,
        "Alt-ArrowDown": shrinkSelection
      }),
      keymap(baseKeymap),
      new Plugin({
        props: {
          attributes: (state) => ({
            class: "rich prose",
            spellcheck: "true",
            "data-placeholder": options.placeholder,
            ...(state.doc.childCount === 1 && state.doc.firstChild!.type === n.paragraph && !state.doc.firstChild!.content.size ? { "data-empty": "" } : {})
          })
        }
      })
    ]
  });
}

// A state for `doc`, which replaces the one in `before`. The text
// selection stays beside the same words.
export function replaceState(before: EditorState, doc: Node, options: Parameters<typeof createState>[1]) {
  const next = keepComposer(before, createState(doc, options));
  const { selection } = before;
  if (!(selection instanceof TextSelection)) return next;
  const kept = keptPosition(before.doc, doc);
  // Each end of a selection stays with the words selected.
  const [anchor, head] = [selection.anchor, selection.head].map((pos) => next.doc.resolve(kept(pos, pos < selection.to)));
  // Where no text can be, the end of the text before it is nearest.
  return next.apply(next.tr.setSelection(TextSelection.between(anchor, head, -1)));
}

// The state of a closed editor for a new one, with its selection and undo
// list, which knows what came from outside. The other plugins start again: what
// they hold belongs to the old editor.
export function reopenState(before: EditorState, options: Parameters<typeof createState>[1]) {
  return before.reconfigure({ plugins: [history(), outsideStays()] }).reconfigure({ plugins: createState(before.doc, options).plugins });
}

// What in a note has a right-click menu of its own (`onObjectMenu`).
const OBJECTS = "[data-wiki], [data-ref], a[href], .image-frame, li.todo > input";

// A caret that Home or End has just moved to the edge of its text, before the
// browser told ProseMirror of it. Backspace or Delete would be left to the
// browser then, which deletes every block without text beside it at once.
function caretAtEdge(view: EditorView) {
  const drawn = document.getSelection(), { selection, doc } = view.state;
  if (!drawn?.isCollapsed || !drawn.anchorNode || !selection.empty || !view.dom.contains(drawn.anchorNode)) return;
  const at = view.posAtDOM(drawn.anchorNode, drawn.anchorOffset);
  if (at !== selection.from && (at === selection.$from.start() || at === selection.$from.end())) view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, at)));
}

export function createView(parent: HTMLElement, state: EditorState, options: RichOptions) {
  // Shift+Ctrl+V pastes plain text. A paste event doesn't say whether Shift
  // was held, so the last key press decides, as ProseMirror's own paste does.
  let shift = false;
  let modified = false;
  let caretFrame = 0;
  // When a whole block was selected last. Between two that hold no text, Chrome
  // then moves its own selection to the start of the note, which ProseMirror
  // would take for the member's.
  let chosen = 0;
  const view: EditorView = new EditorView(parent, {
    state,
    createSelectionBetween: (v) => (Date.now() - chosen < 50 ? v.state.selection : null),
    nodeViews: {
      list_item: (node, v, getPos) => new TaskView(node, v, getPos),
      raw: (node) => new RawView(node, options.renderRaw),
      live_list: (node, v, getPos) => (options.liveList ? new LiveListView(node, v, getPos, options.liveList) : new RawView(node, options.renderRaw)),
      drawing: (node, v, getPos) => new DrawingView(node, v, getPos, options.store),
      table: (_node, v, getPos) => new TableView(v, getPos),
      table_cell: (node) => new CellView(node),
      callout: (node, v, getPos) => (isDraft(node) ? new DraftCalloutView(node, v, getPos, options.onDraftDiscard) : new CalloutView(node, v, getPos)),
      reference: (node) => new ReferenceView(node, options.referenceLabel, options.referenceSaved),
      image: (node, v, getPos) => new ImageView(node, v, getPos),
      ...(options.imageUrl ? {
        wikilink: (node: Node, v: EditorView, getPos: () => number | undefined) => {
          const raw = String(node.attrs.raw);
          const source = { imageUrl: options.imageUrl!, watch: options.watchFiles, uploadState: options.uploadState };
          if (raw.startsWith("!") && namesImage(wikiTarget(raw))) return new EmbedImageView(node, v, getPos, source);
          if (raw.startsWith("!") && options.lookupFile && namesMedia(wikiTarget(raw))) return new EmbedMediaView(node, options.lookupFile, source);
          return undefined as unknown as NodeView;
        }
      } : {})
    },
    handleScrollToSelection(v) {
      const box = options.scroller?.();
      if (!box) return false;
      // At the next frame, so the measuring shares the layout the frame
      // makes instead of forcing one per key.
      if (!caretFrame) caretFrame = requestAnimationFrame(() => { caretFrame = 0; if (!v.isDestroyed) caretInBox(v, box); });
      return true;
    },
    handlePaste(v, event) {
      const files = pastedFiles(event.clipboardData);
      if (files.length && options.onFiles) {
        event.preventDefault();
        options.onFiles(files, null);
        return true;
      }
      // Text copied from a code editor comes with HTML that only colours
      // it; its Markdown is read as Markdown, as when it comes alone.
      const html = event.clipboardData?.getData("text/html") || "";
      if (shift || !html || SEMANTIC_HTML.test(html)) return false;
      const slice = markdownSlice(event.clipboardData?.getData("text/plain") || "", v.state.selection.$from);
      if (!slice) return false;
      event.preventDefault();
      v.dispatch(v.state.tr.replaceSelection(slice).scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste"));
      return true;
    },
    clipboardTextParser: (text, $context, plain) => (plain ? null : markdownSlice(text, $context)) as Slice,
    transformPastedHTML: cleanPastedHtml,
    handleDrop(v, event) {
      const files = droppedFiles(event.dataTransfer);
      if (!files.length || !options.onFiles) return false;
      event.preventDefault();
      const at = v.posAtCoords({ left: event.clientX, top: event.clientY });
      options.onFiles(files, at?.pos ?? null);
      return true;
    },
    handleKeyDown(v, event) {
      if (options.onKey?.(event)) return true;
      if (noteShortcut(event) === "link") {
        event.preventDefault();
        options.onLinkKey(v);
        return true;
      }
      return false;
    },
    handleDOMEvents: {
      keydown(v, event) {
        shift = event.shiftKey;
        modified = event.ctrlKey || event.metaKey;
        if (!v.composing && (event.key === "Backspace" || event.key === "Delete")) caretAtEdge(v);
        // ProseMirror cancels Escape and every Enter, also those that no
        // plugin takes, so the app would never act on them.
        if (v.composing || (event.key !== "Escape" && !noteShortcut(event))) return false;
        if (v.someProp("handleKeyDown", (f) => f(v, event))) event.preventDefault();
        return true;
      },
      keyup(_v, event) { if (event.key === "Shift") shift = false; modified = event.ctrlKey || event.metaKey; return false; },
      // The browser's own Ctrl+B, which must not format once the member has
      // moved or turned off Bold. iOS's selection menu formats without keys.
      beforeinput(_v, event) {
        if (!modified || !event.inputType.startsWith("format")) return false;
        event.preventDefault();
        return true;
      },
      // A day in words shown as its link opens on the press: the caret
      // landing in the words would show the link again before the click.
      mousedown(_v, event) {
        if (!(event.ctrlKey || event.metaKey) || event.button !== 0) return false;
        // Not data-wiki: a span with it would be read back as a link node.
        const words = (event.target as HTMLElement).closest?.<HTMLElement>(".date-words[data-day]");
        if (!words) return false;
        event.preventDefault();
        options.onOpen({ wiki: words.dataset.day! });
        return true;
      },
      click: (v, event) => pressUnder(v, event),
      contextmenu(v, event) {
        const object = (event.target as HTMLElement).closest?.<HTMLElement>(OBJECTS);
        if (object && options.onObjectMenu && v.dom.contains(object)) {
          options.onObjectMenu(event, object, v);
          return false;
        }
        if (!options.onTableMenu || !(event.target as HTMLElement).closest?.("td, th")) return false;
        const hit = v.posAtCoords({ left: event.clientX, top: event.clientY });
        if (!hit) return false;
        v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, hit.pos)));
        const at = cellAt(v.state);
        if (!at) return false;
        event.preventDefault();
        options.onTableMenu({ left: event.clientX, top: event.clientY }, tableActions(at).filter((a) => a.run(v.state)));
        return true;
      }
    },
    handleClickOn(_v, _pos, _node, _nodePos, event) {
      if (!(event.ctrlKey || event.metaKey)) return false;
      const el = (event.target as HTMLElement).closest<HTMLElement>("[data-wiki], [data-ref], a[href]");
      if (!el) return false;
      // An embedded file such as ![[photo.png]] opens in the file viewer.
      if (el.dataset.wiki != null) options.onOpen({ wiki: el.dataset.wiki, ...(el.dataset.embed != null && namesFile(el.dataset.wiki) && { file: true }) });
      else if (el.dataset.ref != null) options.onOpen({ href: `aquamarine:${el.dataset.ref}`, text: el.dataset.label || "" });
      else {
        const href = el.getAttribute("href") || "";
        const note = pathLinkName(href);
        options.onOpen(note ? { wiki: note } : { href, text: el.textContent || "" });
      }
      return true;
    },
    dispatchTransaction(tr) {
      const next = view.state.apply(tr);
      if (tr.selectionSet) chosen = next.selection instanceof NodeSelection && next.selection.node.isBlock ? Date.now() : 0;
      view.updateState(next);
      if (tr.selectionSet) openDraftAt(view, view.state.selection.from);
      if (tr.docChanged && !tr.getMeta(EMPTY_LINE)) options.onChange(next.doc);
      options.onSelection(view);
    }
  });
  return view;
}

// The blocks the insert menu adds at the caret.
export type InsertBlock = "table" | "divider" | "code";

// Puts a new block in place of the caret's empty paragraph, or after its
// block when that has text, with the caret inside it (or after a divider).
export function insertBlock(kind: InsertBlock): Command {
  return (state, dispatch) => {
    const { $from } = state.selection;
    if (!$from.parent.isTextblock || $from.parent.type.spec.code || cellAt(state)) return false;
    const node = kind === "table" ? newTable() : kind === "divider" ? n.horizontal_rule.create() : n.code_block.create({ params: "" });
    if (dispatch) {
      // A list item keeps its first paragraph, so the block goes after it.
      const firstInItem = $from.depth > 1 && $from.node(-1).type === n.list_item && $from.index(-1) === 0;
      const empty = $from.parent.content.size === 0 && !firstInItem;
      const from = empty ? $from.before() : $from.after();
      const tr = state.tr.replaceWith(from, empty ? $from.after() : from, kind === "divider" ? [node, n.paragraph.create()] : node);
      // Inside a table, the first cell; inside a code block, its start; after
      // a divider, the paragraph that follows it.
      const caret = kind === "table" ? from + 3 : from + 1 + (kind === "divider" ? node.nodeSize : 0);
      tr.setSelection(TextSelection.create(tr.doc, caret));
      dispatch(tr.scrollIntoView());
    }
    return true;
  };
}

export interface TableAction { label: string; run: Command }

export function tableActions(at: CellAt): TableAction[] {
  return [
    { label: "Delete row", run: deleteRow(at) },
    { label: "Delete column", run: deleteColumn(at) }
  ];
}

// The touch toolbar's steps a phone keyboard has no key for.
export const STEPS = { undo, redo, indent: sinkListItem(n.list_item), outdent: liftListItem(n.list_item) } satisfies Record<string, Command>;

export function runFormat(view: EditorView, format: Format) {
  command(format)(view.state, view.dispatch, view);
  view.focus();
}
