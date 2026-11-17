import { EditorState, Plugin, type Command, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, EditorView, type NodeView } from "prosemirror-view";
import type { MarkType, Node, NodeType } from "prosemirror-model";
import { baseKeymap, chainCommands, exitCode, lift, setBlockType, toggleMark, wrapIn } from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { InputRule, inputRules, textblockTypeInputRule, wrappingInputRule, undoInputRule } from "prosemirror-inputrules";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "prosemirror-schema-list";
import { schema } from "./markdown_doc";
import { fillPill } from "../extensions/icons";
import type { Pill } from "../links";
import { isRawLabel, urlLabel } from "../link_label";

// Commands, keys and input rules of the rich editor. Every command maps to
// Markdown the serializer can write.

const { nodes: n, marks: m } = schema;

export type Format =
  | "bold" | "italic" | "strike" | "code" | "link"
  | "paragraph" | "h1" | "h2" | "h3"
  | "bullet" | "ordered" | "task" | "quote";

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

export function active(state: EditorState, format: Format): boolean {
  const mark = MARK[format];
  if (mark) return markActive(state, mark);
  const parent = state.selection.$from.parent;
  switch (format) {
    case "link": return markActive(state, m.link);
    case "paragraph": return parent.type === n.paragraph && !ancestor(state, (x) => x.type === n.list_item || x.type === n.blockquote);
    case "h1": case "h2": case "h3": return parent.type === n.heading && parent.attrs.level === Number(format[1]);
    case "quote": return !!ancestor(state, (x) => x.type === n.blockquote);
    case "task": return !!ancestor(state, (x) => x.type === n.list_item && x.attrs.checked != null);
    case "bullet": return listKind(state) === n.bullet_list && !active(state, "task");
    case "ordered": return listKind(state) === n.ordered_list;
  }
  return false;
}

function listKind(state: EditorState): NodeType | null {
  return ancestor(state, (x) => x.type === n.bullet_list || x.type === n.ordered_list)?.type ?? null;
}

function heading(level: number): Command {
  return (state, dispatch) => {
    const parent = state.selection.$from.parent;
    if (parent.type === n.heading && parent.attrs.level === level) return setBlockType(n.paragraph)(state, dispatch);
    return setBlockType(n.heading, { level })(state, dispatch);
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
  switch (format) {
    case "paragraph": return setBlockType(n.paragraph);
    case "h1": return heading(1);
    case "h2": return heading(2);
    case "h3": return heading(3);
    case "bullet": return list(n.bullet_list);
    case "ordered": return list(n.ordered_list);
    case "task": return list(n.bullet_list, true);
    case "quote": return quote();
  }
  return () => false;
}

export const KEYS: Record<string, Format> = {
  "Mod-b": "bold",
  "Mod-i": "italic",
  "Mod-Shift-x": "strike",
  "Mod-`": "code",
  "Mod-Alt-0": "paragraph",
  "Mod-Alt-1": "h1",
  "Mod-Alt-2": "h2",
  "Mod-Alt-3": "h3",
  "Mod-Shift-8": "bullet",
  "Mod-Shift-7": "ordered",
  "Mod-Shift-9": "task",
  "Mod-Shift-.": "quote"
};

// Typing Markdown at the start of a line or around a word formats it, the
// way the source would read.
function markRule(pattern: RegExp, type: MarkType) {
  return new InputRule(pattern, (state, match, start, end) => {
    const text = match[2];
    const lead = match[1].length;
    const tr = state.tr.replaceWith(start + lead, end, schema.text(text, [type.create()]));
    return tr.removeStoredMark(type);
  });
}

function rules() {
  return inputRules({
    rules: [
      textblockTypeInputRule(/^(#{1,6})\s$/, n.heading, (match) => ({ level: match[1].length })),
      wrappingInputRule(/^\s*>\s$/, n.blockquote),
      wrappingInputRule(/^\s*([-+*])\s$/, n.bullet_list, (match) => ({ bullet: match[1] })),
      wrappingInputRule(/^(\d+)\.\s$/, n.ordered_list, (match) => ({ order: +match[1] }), (match, node) => node.childCount + node.attrs.order === +match[1]),
      new InputRule(/^\[([ xX])\]\s$/, (state, match, start, end) => {
        const item = ancestor(state, (x) => x.type === n.list_item);
        if (!item || state.selection.$from.parentOffset !== match[0].length - 1) return null;
        const tr = state.tr.delete(start, end);
        const pos = state.selection.$from.before(state.selection.$from.depth - 1);
        return tr.setNodeMarkup(pos, undefined, { ...item.attrs, checked: match[1] !== " " });
      }),
      textblockTypeInputRule(/^```([\w-]*)\s$/, n.code_block, (match) => ({ params: match[1] || "" })),
      markRule(/(^|[^*])\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, m.strong),
      markRule(/(^|[^*\w])\*([^*\s](?:[^*]*[^*\s])?)\*$/, m.em),
      markRule(/(^|[^_\w])_([^_\s](?:[^_]*[^_\s])?)_$/, m.em),
      markRule(/(^|[^~])~~([^~\s](?:[^~]*[^~\s])?)~~$/, m.strike),
      markRule(/(^|[^`])`([^`]+)`$/, m.code)
    ]
  });
}

export interface RichOptions {
  placeholder: string;
  renderRaw: (source: string) => string;
  onChange: (doc: Node) => void;
  onSelection: (view: EditorView) => void;
  onLinkKey: (view: EditorView) => void;
  onOpen: (link: { wiki?: string; href?: string; text?: string }) => void;
  // Runs before the editor's own keys; true when it handled the key.
  onKey?: (event: KeyboardEvent) => boolean;
  // The current name of a referenced record, or null when it cannot be read.
  referenceLabel?: (href: string, saved: string) => Promise<Pill | null>;
  // The pill shown from the saved label until referenceLabel answers.
  referenceSaved?: (href: string, saved: string) => Pill;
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

// A link labelled with its own address shows a readable label instead,
// until the cursor enters it; the text in the page stays as written.
function urlLabels() {
  return new Plugin({
    props: {
      decorations(state) {
        const { from: at, to: end } = state.selection;
        const found: Decoration[] = [];
        state.doc.descendants((node, pos) => {
          if (!node.isText) return;
          const link = m.link.isInSet(node.marks);
          if (!link) return;
          const href = String(link.attrs.href);
          const to = pos + node.nodeSize;
          if (end >= pos && at <= to) return;
          const label = isRawLabel(node.text!, href) && urlLabel(href);
          if (!label) return;
          found.push(Decoration.inline(pos, to, { class: "url-raw" }));
          found.push(Decoration.widget(pos, () => {
            const span = document.createElement("span");
            span.className = "url-label";
            span.title = href;
            span.textContent = label;
            return span;
          }, { marks: [link], key: `${href}\n${label}` }));
        });
        return found.length ? DecorationSet.create(state.doc, found) : null;
      }
    }
  });
}

export function createState(doc: Node, options: Pick<RichOptions, "placeholder"> & { plugins?: Plugin[] }) {
  const keys: Record<string, Command> = {};
  for (const [key, format] of Object.entries(KEYS)) keys[key] = command(format);
  return EditorState.create({
    doc,
    plugins: [
      ...(options.plugins ?? []),
      urlLabels(),
      rules(),
      history(),
      keymap({
        ...keys,
        "Mod-z": undo,
        "Mod-y": redo,
        "Mod-Shift-z": redo,
        Backspace: undoInputRule,
        Enter: splitListItem(n.list_item),
        "Shift-Enter": chainCommands(exitCode, (state, dispatch) => {
          if (dispatch) dispatch(state.tr.replaceSelectionWith(n.hard_break.create()).scrollIntoView());
          return true;
        }),
        Tab: sinkListItem(n.list_item),
        "Shift-Tab": liftListItem(n.list_item)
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

export function createView(parent: HTMLElement, state: EditorState, options: RichOptions) {
  const view: EditorView = new EditorView(parent, {
    state,
    nodeViews: {
      list_item: (node, v, getPos) => new TaskView(node, v, getPos),
      raw: (node) => new RawView(node, options.renderRaw),
      reference: (node) => new ReferenceView(node, options.referenceLabel, options.referenceSaved)
    },
    handleKeyDown(v, event) {
      if (options.onKey?.(event)) return true;
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key === "k") {
        event.preventDefault();
        options.onLinkKey(v);
        return true;
      }
      return false;
    },
    handleClickOn(_v, _pos, _node, _nodePos, event) {
      if (!(event.ctrlKey || event.metaKey)) return false;
      const el = (event.target as HTMLElement).closest<HTMLElement>("[data-wiki], [data-ref], a[href]");
      if (!el) return false;
      if (el.dataset.wiki != null) options.onOpen({ wiki: el.dataset.wiki });
      else if (el.dataset.ref != null) options.onOpen({ href: `aquamarine:${el.dataset.ref}`, text: el.dataset.label || "" });
      else options.onOpen({ href: el.getAttribute("href") || "", text: el.textContent || "" });
      return true;
    },
    dispatchTransaction(tr) {
      const next = view.state.apply(tr);
      view.updateState(next);
      if (tr.docChanged) options.onChange(next.doc);
      options.onSelection(view);
    }
  });
  return view;
}

export function runFormat(view: EditorView, format: Format) {
  command(format)(view.state, view.dispatch, view);
  view.focus();
}
