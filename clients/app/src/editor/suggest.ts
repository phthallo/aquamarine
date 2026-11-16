import { Plugin, PluginKey, type EditorState as RichState } from "prosemirror-state";
import { Decoration as RichDecoration, DecorationSet as RichDecorations, type EditorView as RichView } from "prosemirror-view";
import type { Node } from "prosemirror-model";
import { StateEffect, StateField, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { schema } from "./markdown_doc";
import { MASK, planText, sourceBlocks, type Block, type Plan, type Result, type SuggestionTracker } from "../suggestions";

// Underlines and the plan label of suggestions while writing, for the rich
// editor (ProseMirror) and the source editor (CodeMirror). Both only add
// decorations: the document is never changed by them.

export interface SuggestHooks {
  tracker: SuggestionTracker;
  on: () => boolean;
  focused: () => boolean;
  composing: () => boolean;
  // The suggestions now shown, for the menu to find the one clicked.
  onResult: (result: Result) => void;
  // An underline was clicked; `key` is the suggestion's.
  onPick: (key: string, anchor: DOMRect) => void;
}

const EMPTY: Result = { visible: [], plan: null };

function planElement(plan: Plan) {
  const el = document.createElement("span");
  el.className = "suggest-plan";
  el.contentEditable = "false";
  el.setAttribute("aria-hidden", "true");
  el.title = planText(plan);
  plan.items.forEach((item, i) => {
    if (i > 0) el.append(" · ");
    for (const part of item) {
      if (part != null) { el.append(part); continue; }
      const blank = document.createElement("span");
      blank.className = "blank";
      el.append(blank);
    }
  });
  return el;
}

function picked(event: Event, hooks: SuggestHooks) {
  const e = event as MouseEvent;
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
  const el = (e.target as HTMLElement | null)?.closest?.<HTMLElement>(".suggest[data-suggest]");
  if (el) hooks.onPick(el.dataset.suggest!, el.getBoundingClientRect());
}

// The text blocks of a rich document, without code blocks. Linked and code
// text and inline nodes (wikilinks, references, breaks) are masked.
export function richBlocks(doc: Node): Block[] {
  const blocks: Block[] = [];
  doc.descendants((node, pos, parent) => {
    if (!node.isTextblock) return true;
    if (node.type.spec.code) return false;
    let text = "";
    node.forEach((child) => {
      const hidden = !child.isText || child.marks.some((m) => m.type === schema.marks.link || m.type === schema.marks.code);
      text += hidden ? MASK.repeat(child.nodeSize) : child.text!;
    });
    const task = parent?.type === schema.nodes.list_item && parent.attrs.checked === false && parent.firstChild === node;
    blocks.push({ from: pos + 1, text, task });
    return false;
  });
  return blocks;
}

export const richSuggestKey = new PluginKey<RichDecorations>("suggest");

function richDecorations(state: RichState, hooks: SuggestHooks, changed: boolean) {
  if (!hooks.on()) { hooks.onResult(EMPTY); return RichDecorations.empty; }
  const sel = state.selection;
  const result = hooks.tracker.update({ blocks: richBlocks(state.doc), caret: hooks.focused() ? sel.head : null, changed });
  hooks.onResult(result);  const decos = result.visible.map((s) => RichDecoration.inline(s.from, s.to, { class: "suggest", "data-suggest": s.key }));
  const plan = result.plan;
  if (plan) decos.push(RichDecoration.widget(plan.at, () => planElement(plan), { side: 1, key: `plan ${planText(plan)}`, ignoreSelection: true }));
  return RichDecorations.create(state.doc, decos);
}

export function refreshRichSuggestions(view: RichView) {
  if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(richSuggestKey, true));
}

// Recomputed on each edit and caret move, and by refreshRichSuggestions
// after focus or the known names change.
export function richSuggestions(hooks: SuggestHooks) {
  return new Plugin<RichDecorations>({
    key: richSuggestKey,
    state: {
      init: (_config, state) => richDecorations(state, hooks, false),
      apply(tr, old, _before, state) {
        if (hooks.composing()) return old.map(tr.mapping, tr.doc);
        if (tr.docChanged || tr.selectionSet || tr.getMeta(richSuggestKey)) return richDecorations(state, hooks, tr.docChanged);
        return old.map(tr.mapping, tr.doc);
      }
    },
    props: {
      decorations: (state) => richSuggestKey.getState(state),
      handleDOMEvents: {
        click: (_view, event) => { picked(event, hooks); return false; },
        focus: (view) => { queueMicrotask(() => refreshRichSuggestions(view)); return false; },
        blur: (view) => { queueMicrotask(() => refreshRichSuggestions(view)); return false; }
      }
    }
  });
}

class PlanWidget extends WidgetType {
  constructor(readonly plan: Plan) { super(); }
  eq(other: PlanWidget) { return planText(other.plan) === planText(this.plan); }
  toDOM() { return planElement(this.plan); }
  ignoreEvent() { return true; }
}

const refreshSource = StateEffect.define<null>();

export function refreshSourceSuggestions(view: EditorView) {
  if (view.dom.isConnected) view.dispatch({ effects: refreshSource.of(null) });
}

// The source editor's version; dispatch `refreshSource` to recompute it.
export function sourceSuggestions(hooks: SuggestHooks) {
  const compute = (doc: string, head: number, changed: boolean): DecorationSet => {
    if (!hooks.on()) { hooks.onResult(EMPTY); return Decoration.none; }
    const result = hooks.tracker.update({ blocks: sourceBlocks(doc), caret: hooks.focused() ? head : null, changed });
    hooks.onResult(result);
    const ranges: Range<Decoration>[] = result.visible.map((s) => Decoration.mark({ class: "suggest", attributes: { "data-suggest": s.key } }).range(s.from, s.to));
    if (result.plan) ranges.push(Decoration.widget({ widget: new PlanWidget(result.plan), side: 1 }).range(result.plan.at));
    return Decoration.set(ranges, true);
  };
  const field = StateField.define<DecorationSet>({
    create: (state) => compute(state.doc.toString(), state.selection.main.head, false),
    update(value, tr) {
      const refresh = tr.effects.some((e) => e.is(refreshSource));
      if (hooks.composing() || !(tr.docChanged || tr.selection || refresh)) return value.map(tr.changes);
      return compute(tr.state.doc.toString(), tr.state.selection.main.head, tr.docChanged);
    },
    provide: (f) => EditorView.decorations.from(f)
  });
  const events = EditorView.domEventHandlers({
    click: (event) => { picked(event, hooks); return false; },
    focus: (_e, view) => { queueMicrotask(() => refreshSourceSuggestions(view)); return false; },
    blur: (_e, view) => { queueMicrotask(() => refreshSourceSuggestions(view)); return false; }
  });
  return [field, events];
}
