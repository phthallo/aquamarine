import { Plugin, PluginKey, type EditorState as RichState, type Transaction } from "prosemirror-state";
import { Decoration as RichDecoration, DecorationSet as RichDecorations, type EditorView as RichView } from "prosemirror-view";
import type { Node } from "prosemirror-model";
import { isHistoryTransaction } from "prosemirror-history";
import { schema, touches, wikiTarget } from "./markdown_doc";
import { entryAnchor, stampLength } from "../journal";
import { mergeDateWords } from "../note_dates";
import { MASK, dateSpans, inJournal, isTodo, type Block } from "../suggestions";
import { countElement, ghostElement, ghostKey, NO_VALUES, noteTotalsElement, totalElement, totalId, valueElement, valueId, type ValueFrame } from "./line_values";
import { EMPTY, extraClass, picked, resultFor, TYPED_SIZE, typingWait, unchecked, valueFrame, type Change, type SuggestHooks, type ValueState } from "./suggest";

// The rich editor's (ProseMirror) suggestions.

const NO_STAMP = { stamp: 0, entry: null };

// The time that Capture wrote, in bold, at the start of a journal entry, and
// the length it takes there.
function stampIn(node: Node): { stamp: number; entry: string | null } {
  const time = node.firstChild;
  if (!time?.isText || !time.marks.some((m) => m.type === schema.marks.strong)) return NO_STAMP;
  const line = `**${time.text}**${node.textBetween(time.nodeSize, node.content.size, "", MASK)} `;
  return { stamp: Math.min(Math.max(stampLength(line) - "****".length, 0), node.content.size), entry: entryAnchor(line) };
}

// The text blocks of a rich document, without code blocks. Linked and code
// text and inline nodes (wikilinks, references) are masked. A journal entry's
// block starts after the time that Capture wrote.
export function richBlocks(doc: Node): Block[] {
  const blocks: Block[] = [];
  let journal = false;
  // The journal entry that the top-level block before belongs to.
  let last: string | null = null;
  doc.descendants((node, pos, parent, index) => {
    const top = parent === doc;
    const before = last;
    if (top) last = null;
    if (!node.isTextblock) return true;
    if (node.type.spec.code) return false;
    // A captured line that starts with "#" is text of the entry, and so are
    // the lines right below it, which are a block of their own here.
    const captured = top && node.type === schema.nodes.heading && !!node.attrs.indent && node.attrs.level <= 2;
    if (top && node.type === schema.nodes.heading && !captured) journal = inJournal(journal, node.attrs.level as number, node.textContent);
    const paragraph = top && node.type === schema.nodes.paragraph;
    const { stamp, entry: stamped } = journal && paragraph ? stampIn(node) : NO_STAMP;
    const entry = stamped ?? (before && (captured || paragraph) && touches(doc, index) ? before : null);
    if (top) last = entry;
    let text = "";
    let struck = node.childCount > 0;
    const linked: NonNullable<Block["linked"]> = [];
    const code: { at: number; text: string }[] = [];
    node.forEach((child, _, i) => {
      if (child.isText && child.text!.trim() && !(stamp && i === 0) && !child.marks.some((m) => m.type === schema.marks.strike)) struck = false;
      const hidden = !child.isText || child.marks.some((m) => m.type === schema.marks.link || m.type === schema.marks.code);
      const mark = child.marks.find((m) => m.type === schema.marks.link);
      if (child.type === schema.nodes.reference) linked.push({ at: text.length, size: child.nodeSize, text: String(child.attrs.label), href: String(child.attrs.href) });
      else if (child.isText && mark) linked.push({ at: text.length, size: child.nodeSize, text: child.text!, href: String(mark.attrs.href) });
      else if (child.isText && hidden) code.push({ at: text.length, text: child.text! });
      else if (child.type === schema.nodes.wikilink) {
        linked.push({ at: text.length, size: child.nodeSize, text: wikiTarget(String(child.attrs.raw)), href: "" });
        // The day in words before a bare daily-note link is the link's.
        const title = /^\[\[(\d{4}-\d{2}-\d{2})\]\]$/.exec(String(child.attrs.raw))?.[1];
        const merged = title ? mergeDateWords(text, title) : null;
        if (merged) text = merged.before + MASK.repeat(text.length - merged.before.length);
      }
      text += child.type === schema.nodes.hard_break ? "\n" : hidden ? MASK.repeat(child.nodeSize) : child.text!;
    });
    const words = code.reduce((all, c) => all.slice(0, c.at) + c.text + all.slice(c.at + c.text.length), text).slice(stamp);
    text = text.slice(stamp);
    for (const l of linked) l.at -= stamp;
    const box = parent?.type === schema.nodes.list_item && parent.attrs.checked === false && parent.firstChild === node;
    const task = box || isTodo(text);
    const at = doc.resolve(pos);
    let level = 0;
    for (let d = at.depth; d > 0; d--) if (at.node(d).type === schema.nodes.list_item) level++;
    const shape = level ? { level } : node.type === schema.nodes.heading && !entry ? { heading: node.attrs.level as number } : {};
    const head = node.type === schema.nodes.table_cell && node.attrs.header === true;
    const checked = parent?.type === schema.nodes.list_item && parent.attrs.checked === true && parent.firstChild === node;
    blocks.push({ from: pos + 1 + stamp, text, ...(code.length ? { words } : {}), task, ...(box ? { box } : {}), ...shape, ...(checked || (struck && text.trim()) ? { done: true } : {}), ...(checked ? { ticked: true } : {}), ...(head ? { head } : {}), ...(entry ? { entry } : {}), ...(stamped ? { stamped: true } : {}), ...(linked.length ? { linked } : {}) });
    return false;
  });
  return blocks;
}

export const richSuggestKey = new PluginKey<RichDecorations>("suggest");

function richValues(frame: ValueFrame) {
  const decos = frame.values.filter((v) => v.label).map((v) => RichDecoration.widget(v.at, () => valueElement(v), { side: 2, key: `value ${valueId(v)}`, ignoreSelection: true, stopEvent: () => !!v.ai }));
  const g = frame.ghost;
  if (g) decos.push(RichDecoration.widget(g.at, () => ghostElement(g), { side: 1, key: `ghost ${g.insert}`, ignoreSelection: true }));
  for (const t of frame.totals) decos.push(RichDecoration.widget(t.at, () => totalElement(t), { side: 3, key: `total ${totalId(t)}`, ignoreSelection: true, stopEvent: () => true }));
  for (const c of frame.counts) decos.push(RichDecoration.widget(c.at, () => countElement(c), { side: 4, key: `count ${c.text}`, ignoreSelection: true }));
  const note = frame.note;
  if (note) decos.push(RichDecoration.widget(note.at, () => noteTotalsElement(note.text), { side: -1, key: `note-totals ${note.text}`, ignoreSelection: true }));
  return decos;
}

// Each range a transaction inserted, in positions of its result.
function insertedRanges(tr: Transaction) {
  const out: { from: number; to: number }[] = [];
  tr.mapping.maps.forEach((map, i) => map.forEach((_a, _b, from, to) => {
    const rest = tr.mapping.slice(i + 1);
    out.push({ from: rest.map(from, -1), to: rest.map(to, 1) });
  }));
  return out;
}

function richDecorations(state: RichState, hooks: SuggestHooks, changed: boolean, vs: ValueState, change: Change = {}) {
  const blocks = richBlocks(state.doc);
  const sel = state.selection;
  const caret = hooks.focused() && sel.empty ? sel.head : null;
  const days = [...dateSpans(blocks).map((d) => RichDecoration.inline(d.from, d.to, unchecked)), ...richValues(valueFrame(hooks, vs, blocks, caret))];
  if (!hooks.on()) { hooks.onResult(EMPTY); return RichDecorations.create(state.doc, days); }
  const result = resultFor(hooks, { blocks, caret: hooks.focused() ? sel.head : null, changed, ...change });
  hooks.onResult(result);
  const decos = [...days, ...result.visible.map((s) => RichDecoration.inline(s.from, s.to, { "data-suggest": s.key, spellcheck: "false" }))];
  for (const x of result.extra ?? []) decos.push(RichDecoration.inline(x.from, x.to, { class: extraClass(x), "data-suggest-extra": x.key, spellcheck: "false" }));
  return RichDecorations.create(state.doc, decos);
}

export function refreshRichSuggestions(view: RichView) {
  if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(richSuggestKey, true));
}

// A few characters typed or deleted by hand, not a paste, an undo or a
// replacement made by code.
function typing(tr: Transaction) {
  if (!tr.docChanged || tr.steps.length > 2 || isHistoryTransaction(tr) || tr.getMeta("paste") || tr.getMeta("uiEvent")) return false;
  let size = 0;
  tr.mapping.maps.forEach((map) => map.forEach((from, to, newFrom, newTo) => { size += to - from + newTo - newFrom; }));
  return size <= TYPED_SIZE;
}

// Recomputed on each edit and caret move, and by refreshRichSuggestions
// after focus or the known names change; typing waits (see TYPING_PAUSE in
// suggest.ts).
export function richSuggestions(hooks: SuggestHooks) {
  const vs: ValueState = { frame: NO_VALUES, dismissed: null };
  // Typed edits since the last frame, and when the first of them came.
  let typed = 0;
  let firstAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let editor: RichView | null = null;
  const frameNow = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (typed && editor) refreshRichSuggestions(editor);
  };
  return new Plugin<RichDecorations>({
    key: richSuggestKey,
    state: {
      init: (_config, state) => richDecorations(state, hooks, false, vs),
      apply(tr, old, _before, state) {
        if (hooks.composing()) return old.map(tr.mapping, tr.doc);
        const asked = tr.getMeta(richSuggestKey);
        if (!asked && editor && typing(tr)) {
          if (!typed) firstAt = Date.now();
          typed++;
          return old.map(tr.mapping, tr.doc);
        }
        // A caret move while typed edits wait comes with their frame.
        if (!asked && typed && !tr.docChanged) return old.map(tr.mapping, tr.doc);
        if (tr.docChanged || tr.selectionSet || asked) {
          const edits = typed + (tr.docChanged ? 1 : 0);
          typed = 0;
          return richDecorations(state, hooks, edits > 0, vs, { history: isHistoryTransaction(tr), ...(tr.getMeta("paste") ? { pasted: insertedRanges(tr) } : {}), ...(edits > 1 ? { edits } : {}) });
        }
        return old.map(tr.mapping, tr.doc);
      }
    },
    view(view) {
      editor = view;
      return {
        update() {
          if (!typed) return;
          if (timer) clearTimeout(timer);
          timer = setTimeout(frameNow, typingWait(firstAt));
        },
        destroy() {
          if (timer) clearTimeout(timer);
          timer = null;
          editor = null;
        }
      };
    },
    props: {
      decorations: (state) => richSuggestKey.getState(state),
      handleKeyDown(view, event) {
        if (view.composing || event.isComposing) return false;
        const action = ghostKey(event);
        // Tab inserts at the ghost's place, which only a new frame has for the typed text.
        if (action === "insert" && typed) frameNow();
        const ghost = vs.frame.ghost;
        if (!ghost) return false;
        if (action === "insert") {
          event.preventDefault();
          view.dispatch(view.state.tr.insertText(ghost.insert, ghost.at).scrollIntoView());
          return true;
        }
        if (action === "dismiss") {
          vs.dismissed = ghost.key;
          if (event.key === "Escape") {
            refreshRichSuggestions(view);
            return true;
          }
        }
        return false;
      },
      handleDOMEvents: {
        click: (_view, event) => { picked(event, hooks); return false; },
        focus: (view) => { queueMicrotask(() => refreshRichSuggestions(view)); return false; },
        blur: (view) => { queueMicrotask(() => refreshRichSuggestions(view)); return false; }
      }
    }
  });
}
