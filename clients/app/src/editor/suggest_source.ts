import { Prec, StateEffect, StateField, type Range, type Transaction } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet } from "@codemirror/view";
import { dateSpans, sourceBlocks } from "../suggestions";
import { countElement, ghostElement, ghostKey, NO_VALUES, noteTotalsElement, totalElement, totalId, valueElement, valueId, type Ghost, type PlacedCount, type PlacedTotal, type PlacedValue, type ValueFrame } from "./line_values";
import { EMPTY, escapePills, extraClass, picked, pillsElement, plainEscape, pillsId, pillsOf, resultFor, TYPED_SIZE, typingWait, unchecked, valueFrame, type Change, type Pills, type SuggestHooks, type ValueState } from "./suggest";

// The source editor's (CodeMirror) suggestions.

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

class CountWidget extends WidgetType {
  constructor(readonly count: PlacedCount) { super(); }
  eq(other: CountWidget) { return other.count.text === this.count.text; }
  toDOM() { return countElement(this.count); }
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
  for (const c of frame.counts) ranges.push(Decoration.widget({ widget: new CountWidget(c), side: 4 }).range(c.at));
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
  // Typed edits since the last frame, and when the first of them came
  // (see TYPING_PAUSE).
  let typed = 0;
  let firstAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let editor: EditorView | null = null;
  const frameNow = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (typed && editor) refreshSourceSuggestions(editor);
  };
  const typing = (tr: Transaction) => {
    if (!tr.docChanged || !(tr.isUserEvent("input.type") || tr.isUserEvent("delete"))) return false;
    let size = 0;
    tr.changes.iterChanges((fromA, toA, fromB, toB) => { size += toA - fromA + toB - fromB; });
    return size <= TYPED_SIZE;
  };
  const field = StateField.define<DecorationSet>({
    create: (state) => compute(state.doc.toString(), state.selection.main.head, state.selection.main.empty, false),
    update(value, tr) {
      const refresh = tr.effects.some((e) => e.is(refreshSource));
      if (hooks.composing() || !(tr.docChanged || tr.selection || refresh)) return value.map(tr.changes);
      if (!refresh && editor && typing(tr)) {
        if (!typed) firstAt = Date.now();
        typed++;
        return value.map(tr.changes);
      }
      // A caret move while typed edits wait comes with their frame.
      if (!refresh && typed && !tr.docChanged) return value.map(tr.changes);
      const edits = typed + (tr.docChanged ? 1 : 0);
      typed = 0;
      const sel = tr.state.selection.main;
      const pasted: { from: number; to: number }[] = [];
      if (tr.isUserEvent("input.paste")) tr.changes.iterChangedRanges((_fa, _ta, from, to) => pasted.push({ from, to }));
      return compute(tr.state.doc.toString(), sel.head, sel.empty, edits > 0, { history: tr.isUserEvent("undo") || tr.isUserEvent("redo"), ...(pasted.length ? { pasted } : {}), ...(edits > 1 ? { edits } : {}) });
    },
    provide: (f) => EditorView.decorations.from(f)
  });
  const waiting = ViewPlugin.define((view) => {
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
  });
  const events = EditorView.domEventHandlers({
    click: (event) => { picked(event, hooks); return false; },
    focus: (_e, view) => { queueMicrotask(() => refreshSourceSuggestions(view)); return false; },
    blur: (_e, view) => { queueMicrotask(() => refreshSourceSuggestions(view)); return false; }
  });
  // Ahead of the editor's own Tab, which indents.
  const keys = Prec.highest(EditorView.domEventHandlers({
    keydown: (event, view) => {
      if (view.composing || event.isComposing) return false;
      if (plainEscape(event) && escapePills(view.contentDOM)) { event.preventDefault(); return true; }
      const action = ghostKey(event);
      // Tab inserts at the ghost's place, which only a new frame has for the typed text.
      if (action === "insert" && typed) frameNow();
      const ghost = vs.frame.ghost;
      if (!ghost) return false;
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
  return [field, waiting, events, keys];
}
