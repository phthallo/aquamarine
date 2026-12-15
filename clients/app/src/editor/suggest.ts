import { Plugin, PluginKey, type EditorState as RichState, type Transaction } from "prosemirror-state";
import { Decoration as RichDecoration, DecorationSet as RichDecorations, type EditorView as RichView } from "prosemirror-view";
import type { Node } from "prosemirror-model";
import { isHistoryTransaction } from "prosemirror-history";
import { Prec, StateEffect, StateField, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { schema } from "./markdown_doc";
import { mergeDateWords } from "../note_links";
import { MASK, dateSpans, isTodo, partText, planText, sourceBlocks, type Block, type Extra, type Frame, type Line, type Plan, type Result, type SuggestionTracker } from "../suggestions";
import { ghostElement, ghostKey, NO_VALUES, noteTotalsElement, placeValues, totalElement, totalId, valueElement, valueId, type Ghost, type PlacedTotal, type PlacedValue, type ValueFrame, type ValueHooks } from "./line_values";

// Underlines and the plan label of suggestions while writing, for the rich
// editor (ProseMirror) and the source editor (CodeMirror). Both only add
// decorations: the document is never changed by them.

export interface SuggestHooks {
  tracker: SuggestionTracker;
  on: () => boolean;
  focused: () => boolean;
  composing: () => boolean;
  // Adds what the tracker does not find (the AI's proposals, status lines)
  // to its result.
  layer?: (frame: Frame, result: Result) => Result;
  // The suggestions now shown, for the menu to find the one clicked.
  onResult: (result: Result) => void;
  // An underline was clicked; `key` is the suggestion's.
  onPick: (key: string, anchor: DOMRect) => void;
  // A line's button was clicked.
  onLine?: (key: string) => void;
  // A plan item about the underline `key` was clicked.
  onPlan?: (key: string, anchor: DOMRect) => void;
  // Answers of calculation lines; shown whether or not underlines are on.
  values?: ValueHooks;
}

// The answer offered at the caret, and the line whose answer was turned
// down, for one editor.
interface ValueState { frame: ValueFrame; dismissed: string | null }

function valueFrame(hooks: SuggestHooks, vs: ValueState, blocks: Block[], caret: number | null) {
  vs.frame = hooks.values ? placeValues(blocks, caret, hooks.values, vs.dismissed) : NO_VALUES;
  if (vs.frame.ghostLine !== vs.dismissed) vs.dismissed = null;
  return vs.frame;
}

const EMPTY: Result = { visible: [], plan: null };

// The plan label; an item with a key opens its underline's menu or card.
// Hidden from screen readers: Alt+Enter on the underline does the same.
function planElement(plan: Plan, hooks: SuggestHooks) {
  const el = document.createElement("span");
  el.className = "suggest-plan";
  el.contentEditable = "false";
  el.setAttribute("aria-hidden", "true");
  el.title = planText(plan);
  plan.items.forEach((item, i) => {
    if (i > 0) el.append(" · ");
    const span = document.createElement("span");
    for (const part of item.parts) {
      if (typeof part === "string") { span.append(part); continue; }
      const add = document.createElement("span");
      add.className = "suggest-add";
      add.textContent = partText(part);
      span.append(add);
    }
    const key = item.key;
    if (key && hooks.onPlan) {
      span.dataset.plan = key;
      span.addEventListener("mousedown", (e) => e.preventDefault());
      span.addEventListener("click", (e) => { e.preventDefault(); hooks.onPlan?.(key, span.getBoundingClientRect()); });
    }
    el.append(span);
  });
  return el;
}

const planId = (plan: Plan) => plan.items.map((i) => `${i.key ?? ""}=${i.parts.map(partText).join("")}`).join("\n");

// When each fading line was first drawn. Its element is redrawn whenever the
// plan label beside it changes, and the fade must not start over. The delay
// matches .suggest-line-fades in app.css.
const FADE_DELAY_MS = 2000;
const firstShown = new Map<string, number>();

function fadeDelay(line: Line) {
  const now = Date.now();
  const id = lineId(line);
  let at = firstShown.get(id);
  if (at === undefined) {
    if (firstShown.size >= 100) firstShown.delete(firstShown.keys().next().value!);
    firstShown.set(id, (at = now));
  }
  return `${FADE_DELAY_MS - (now - at)}ms`;
}

function lineElement(line: Line, hooks: SuggestHooks) {
  const el = document.createElement("span");
  el.className = line.fades ? "suggest-line suggest-line-fades" : "suggest-line";
  if (line.fades) el.style.animationDelay = fadeDelay(line);
  el.contentEditable = "false";
  el.dataset.line = line.key;
  el.append(line.text);
  if (line.title) el.title = line.title;
  if (line.action) {
    el.append(" · ");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "suggest-line-action";
    button.textContent = line.action;
    button.addEventListener("mousedown", (e) => e.preventDefault());
    button.addEventListener("click", (e) => { e.preventDefault(); hooks.onLine?.(line.key); });
    el.append(button);
  } else {
    el.setAttribute("role", "status");
  }
  return el;
}

const lineId = (line: Line) => `${line.key} ${line.text} ${line.action ?? ""} ${line.title ?? ""}`;

// The plan label and lines after one paragraph, in one element so that on
// a wide page they can stand together in the margin beside it.
interface Pills { at: number; plan: Plan | null; lines: Line[] }

function pillsOf(result: Result): Pills[] {
  const out = new Map<number, Pills>();
  const at = (pos: number) => {
    let p = out.get(pos);
    if (!p) out.set(pos, (p = { at: pos, plan: null, lines: [] }));
    return p;
  };
  if (result.plan) at(result.plan.at).plan = result.plan;
  for (const line of result.lines ?? []) at(line.at).lines.push(line);
  return [...out.values()];
}

function pillsElement(pills: Pills, hooks: SuggestHooks) {
  const el = document.createElement("span");
  el.className = "suggest-pills";
  el.contentEditable = "false";
  if (pills.plan) el.append(planElement(pills.plan, hooks));
  for (const line of pills.lines) el.append(lineElement(line, hooks));
  return el;
}

const pillsId = (pills: Pills) => [pills.plan ? planId(pills.plan) : "", ...pills.lines.map(lineId)].join("\n");

function picked(event: Event, hooks: SuggestHooks) {
  const e = event as MouseEvent;
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const target = e.target as HTMLElement | null;
  const local = target?.closest?.<HTMLElement>(".suggest[data-suggest]");
  if (local) { hooks.onPick(local.dataset.suggest!, local.getBoundingClientRect()); return; }
  const extra = target?.closest?.<HTMLElement>("[data-suggest-extra]");
  if (extra) hooks.onPick(extra.dataset.suggestExtra!, extra.getBoundingClientRect());
}

// The tracker's frame, with the layer's additions.
function resultFor(hooks: SuggestHooks, frame: Frame) {
  const result = hooks.tracker.update(frame);
  return hooks.layer ? hooks.layer(frame, result) : result;
}

const extraClass = (x: Extra) => `suggest-${x.style}`;

// The text blocks of a rich document, without code blocks. Linked and code
// text and inline nodes (wikilinks, references, breaks) are masked.
export function richBlocks(doc: Node): Block[] {
  const blocks: Block[] = [];
  doc.descendants((node, pos, parent) => {
    if (!node.isTextblock) return true;
    if (node.type.spec.code) return false;
    let text = "";
    let struck = node.childCount > 0;
    const linked: NonNullable<Block["linked"]> = [];
    node.forEach((child) => {
      if (child.isText && child.text!.trim() && !child.marks.some((m) => m.type === schema.marks.strike)) struck = false;
      const hidden = !child.isText || child.marks.some((m) => m.type === schema.marks.link || m.type === schema.marks.code);
      const mark = child.marks.find((m) => m.type === schema.marks.link);
      if (child.type === schema.nodes.reference) linked.push({ at: text.length, size: child.nodeSize, text: String(child.attrs.label), href: String(child.attrs.href) });
      else if (child.isText && mark) linked.push({ at: text.length, size: child.nodeSize, text: child.text!, href: String(mark.attrs.href) });
      else if (child.type === schema.nodes.wikilink) {
        // The day in words before a bare daily-note link is the link's.
        const title = /^\[\[(\d{4}-\d{2}-\d{2})\]\]$/.exec(String(child.attrs.raw))?.[1];
        const merged = title ? mergeDateWords(text, title) : null;
        if (merged) text = merged.before + MASK.repeat(text.length - merged.before.length);
      }
      text += hidden ? MASK.repeat(child.nodeSize) : child.text!;
    });
    const box = parent?.type === schema.nodes.list_item && parent.attrs.checked === false && parent.firstChild === node;
    const task = box || isTodo(text);
    const at = doc.resolve(pos);
    let level = 0;
    for (let d = at.depth; d > 0; d--) if (at.node(d).type === schema.nodes.list_item) level++;
    const shape = level ? { level } : node.type === schema.nodes.heading ? { heading: node.attrs.level as number } : {};
    const checked = parent?.type === schema.nodes.list_item && parent.attrs.checked === true && parent.firstChild === node;
    blocks.push({ from: pos + 1, text, task, ...(box ? { box } : {}), ...shape, ...(checked || (struck && text.trim()) ? { done: true } : {}), ...(linked.length ? { linked } : {}) });
    return false;
  });
  return blocks;
}

export const richSuggestKey = new PluginKey<RichDecorations>("suggest");

const unchecked = { spellcheck: "false" };

function richValues(frame: ValueFrame) {
  const decos = frame.values.filter((v) => v.label).map((v) => RichDecoration.widget(v.at, () => valueElement(v), { side: 2, key: `value ${valueId(v)}`, ignoreSelection: true, stopEvent: () => !!v.ai }));
  const g = frame.ghost;
  if (g) decos.push(RichDecoration.widget(g.at, () => ghostElement(g), { side: 1, key: `ghost ${g.insert}`, ignoreSelection: true }));
  for (const t of frame.totals) decos.push(RichDecoration.widget(t.at, () => totalElement(t), { side: 3, key: `total ${totalId(t)}`, ignoreSelection: true, stopEvent: () => true }));
  const note = frame.note;
  if (note) decos.push(RichDecoration.widget(note.at, () => noteTotalsElement(note.text), { side: -1, key: `note-totals ${note.text}`, ignoreSelection: true }));
  return decos;
}

type Change = Pick<Frame, "history" | "pasted">;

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
  const decos = [...days, ...result.visible.map((s) => RichDecoration.inline(s.from, s.to, { class: "suggest", "data-suggest": s.key, spellcheck: "false" }))];
  for (const x of result.extra ?? []) decos.push(RichDecoration.inline(x.from, x.to, { class: extraClass(x), "data-suggest-extra": x.key, spellcheck: "false" }));
  for (const pills of pillsOf(result)) decos.push(RichDecoration.widget(pills.at, () => pillsElement(pills, hooks), { side: 1, key: `pills ${pillsId(pills)}`, ignoreSelection: true, stopEvent: () => true }));
  return RichDecorations.create(state.doc, decos);
}

export function refreshRichSuggestions(view: RichView) {
  if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(richSuggestKey, true));
}

// Recomputed on each edit and caret move, and by refreshRichSuggestions
// after focus or the known names change.
export function richSuggestions(hooks: SuggestHooks) {
  const vs: ValueState = { frame: NO_VALUES, dismissed: null };
  return new Plugin<RichDecorations>({
    key: richSuggestKey,
    state: {
      init: (_config, state) => richDecorations(state, hooks, false, vs),
      apply(tr, old, _before, state) {
        if (hooks.composing()) return old.map(tr.mapping, tr.doc);
        if (tr.docChanged || tr.selectionSet || tr.getMeta(richSuggestKey)) {
          return richDecorations(state, hooks, tr.docChanged, vs, { history: isHistoryTransaction(tr), ...(tr.getMeta("paste") ? { pasted: insertedRanges(tr) } : {}) });
        }
        return old.map(tr.mapping, tr.doc);
      }
    },
    props: {
      decorations: (state) => richSuggestKey.getState(state),
      handleKeyDown(view, event) {
        const ghost = vs.frame.ghost;
        if (!ghost || view.composing || event.isComposing) return false;
        const action = ghostKey(event);
        if (action === "insert") {
          event.preventDefault();
          view.dispatch(view.state.tr.insertText(ghost.insert, ghost.at).scrollIntoView());
          return true;
        }
        if (action === "dismiss") {
          vs.dismissed = ghost.key;
          if (event.key === "Escape") refreshRichSuggestions(view);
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

class PillsWidget extends WidgetType {
  constructor(readonly pills: Pills, readonly hooks: SuggestHooks) { super(); }
  eq(other: PillsWidget) { return pillsId(other.pills) === pillsId(this.pills); }
  toDOM() { return pillsElement(this.pills, this.hooks); }
  ignoreEvent() { return true; }
}

class ValueWidget extends WidgetType {
  constructor(readonly value: PlacedValue) { super(); }
  eq(other: ValueWidget) { return valueId(other.value) === valueId(this.value); }
  toDOM() { return valueElement(this.value); }
  ignoreEvent() { return true; }
}

class GhostWidget extends WidgetType {
  constructor(readonly ghost: Ghost) { super(); }
  eq(other: GhostWidget) { return other.ghost.insert === this.ghost.insert; }
  toDOM() { return ghostElement(this.ghost); }
  ignoreEvent() { return true; }
}

class TotalWidget extends WidgetType {
  constructor(readonly total: PlacedTotal) { super(); }
  eq(other: TotalWidget) { return totalId(other.total) === totalId(this.total); }
  toDOM() { return totalElement(this.total); }
  ignoreEvent() { return true; }
}

class NoteTotalsWidget extends WidgetType {
  constructor(readonly text: string) { super(); }
  eq(other: NoteTotalsWidget) { return other.text === this.text; }
  toDOM() { return noteTotalsElement(this.text); }
  ignoreEvent() { return true; }
}

function sourceValues(frame: ValueFrame): Range<Decoration>[] {
  const ranges = frame.values.filter((v) => v.label).map((v) => Decoration.widget({ widget: new ValueWidget(v), side: 2 }).range(v.at));
  if (frame.ghost) ranges.push(Decoration.widget({ widget: new GhostWidget(frame.ghost), side: 1 }).range(frame.ghost.at));
  for (const t of frame.totals) ranges.push(Decoration.widget({ widget: new TotalWidget(t), side: 3 }).range(t.at));
  if (frame.note) ranges.push(Decoration.widget({ widget: new NoteTotalsWidget(frame.note.text), side: -1, block: true }).range(frame.note.at));
  return ranges;
}

const refreshSource = StateEffect.define<null>();

export function refreshSourceSuggestions(view: EditorView) {
  if (view.dom.isConnected) view.dispatch({ effects: refreshSource.of(null) });
}

// The source editor's version; dispatch `refreshSource` to recompute it.
export function sourceSuggestions(hooks: SuggestHooks) {
  const vs: ValueState = { frame: NO_VALUES, dismissed: null };
  const compute = (doc: string, head: number, empty: boolean, changed: boolean, change: Change = {}): DecorationSet => {
    const blocks = sourceBlocks(doc);
    const caret = hooks.focused() && empty ? head : null;
    const days = [...dateSpans(blocks).map((d) => Decoration.mark({ attributes: unchecked }).range(d.from, d.to)), ...sourceValues(valueFrame(hooks, vs, blocks, caret))];
    if (!hooks.on()) { hooks.onResult(EMPTY); return Decoration.set(days, true); }
    const result = resultFor(hooks, { blocks, caret: hooks.focused() ? head : null, changed, ...change });
    hooks.onResult(result);
    const ranges: Range<Decoration>[] = [...days, ...result.visible.map((s) => Decoration.mark({ class: "suggest", attributes: { "data-suggest": s.key, spellcheck: "false" } }).range(s.from, s.to))];
    for (const x of result.extra ?? []) ranges.push(Decoration.mark({ class: extraClass(x), attributes: { "data-suggest-extra": x.key, spellcheck: "false" } }).range(x.from, x.to));
    for (const pills of pillsOf(result)) ranges.push(Decoration.widget({ widget: new PillsWidget(pills, hooks), side: 1 }).range(pills.at));
    return Decoration.set(ranges, true);
  };
  const field = StateField.define<DecorationSet>({
    create: (state) => compute(state.doc.toString(), state.selection.main.head, state.selection.main.empty, false),
    update(value, tr) {
      const refresh = tr.effects.some((e) => e.is(refreshSource));
      if (hooks.composing() || !(tr.docChanged || tr.selection || refresh)) return value.map(tr.changes);
      const sel = tr.state.selection.main;
      const pasted: { from: number; to: number }[] = [];
      if (tr.isUserEvent("input.paste")) tr.changes.iterChangedRanges((_fa, _ta, from, to) => pasted.push({ from, to }));
      return compute(tr.state.doc.toString(), sel.head, sel.empty, tr.docChanged, { history: tr.isUserEvent("undo") || tr.isUserEvent("redo"), ...(pasted.length ? { pasted } : {}) });
    },
    provide: (f) => EditorView.decorations.from(f)
  });
  const events = EditorView.domEventHandlers({
    click: (event) => { picked(event, hooks); return false; },
    focus: (_e, view) => { queueMicrotask(() => refreshSourceSuggestions(view)); return false; },
    blur: (_e, view) => { queueMicrotask(() => refreshSourceSuggestions(view)); return false; }
  });
  // Ahead of the editor's own Tab, which indents.
  const keys = Prec.highest(EditorView.domEventHandlers({
    keydown: (event, view) => {
      const ghost = vs.frame.ghost;
      if (!ghost || view.composing || event.isComposing) return false;
      const action = ghostKey(event);
      if (action === "insert") {
        event.preventDefault();
        view.dispatch({ changes: { from: ghost.at, insert: ghost.insert }, selection: { anchor: ghost.at + ghost.insert.length }, scrollIntoView: true });
        return true;
      }
      if (action === "dismiss") {
        vs.dismissed = ghost.key;
        if (event.key === "Escape") refreshSourceSuggestions(view);
      }
      return false;
    }
  }));
  return [field, events, keys];
}
