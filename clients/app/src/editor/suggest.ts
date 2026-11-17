import { Plugin, PluginKey, type EditorState as RichState } from "prosemirror-state";
import { Decoration as RichDecoration, DecorationSet as RichDecorations, type EditorView as RichView } from "prosemirror-view";
import type { Node } from "prosemirror-model";
import { StateEffect, StateField, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { schema } from "./markdown_doc";
import { MASK, dateSpans, isTodo, partText, planText, sourceBlocks, type Block, type Extra, type Frame, type Line, type Plan, type Result, type SuggestionTracker } from "../suggestions";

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

const extraClass = (x: Extra) => (x.style === "ai" ? "suggest-ai" : "suggest-outdated");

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
      text += hidden ? MASK.repeat(child.nodeSize) : child.text!;
    });
    const task = (parent?.type === schema.nodes.list_item && parent.attrs.checked === false && parent.firstChild === node) || isTodo(text);
    const at = doc.resolve(pos);
    let level = 0;
    for (let d = at.depth; d > 0; d--) if (at.node(d).type === schema.nodes.list_item) level++;
    const shape = level ? { level } : node.type === schema.nodes.heading ? { heading: node.attrs.level as number } : {};
    const checked = parent?.type === schema.nodes.list_item && parent.attrs.checked === true && parent.firstChild === node;
    blocks.push({ from: pos + 1, text, task, ...shape, ...(checked || (struck && text.trim()) ? { done: true } : {}), ...(linked.length ? { linked } : {}) });
    return false;
  });
  return blocks;
}

export const richSuggestKey = new PluginKey<RichDecorations>("suggest");

const unchecked = { spellcheck: "false" };

function richDecorations(state: RichState, hooks: SuggestHooks, changed: boolean) {
  const blocks = richBlocks(state.doc);
  const days = dateSpans(blocks).map((d) => RichDecoration.inline(d.from, d.to, unchecked));
  if (!hooks.on()) { hooks.onResult(EMPTY); return RichDecorations.create(state.doc, days); }
  const sel = state.selection;
  const result = resultFor(hooks, { blocks, caret: hooks.focused() ? sel.head : null, changed });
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

class PillsWidget extends WidgetType {
  constructor(readonly pills: Pills, readonly hooks: SuggestHooks) { super(); }
  eq(other: PillsWidget) { return pillsId(other.pills) === pillsId(this.pills); }
  toDOM() { return pillsElement(this.pills, this.hooks); }
  ignoreEvent() { return true; }
}

const refreshSource = StateEffect.define<null>();

export function refreshSourceSuggestions(view: EditorView) {
  if (view.dom.isConnected) view.dispatch({ effects: refreshSource.of(null) });
}

// The source editor's version; dispatch `refreshSource` to recompute it.
export function sourceSuggestions(hooks: SuggestHooks) {
  const compute = (doc: string, head: number, changed: boolean): DecorationSet => {
    const blocks = sourceBlocks(doc);
    const days = dateSpans(blocks).map((d) => Decoration.mark({ attributes: unchecked }).range(d.from, d.to));
    if (!hooks.on()) { hooks.onResult(EMPTY); return Decoration.set(days, true); }
    const result = resultFor(hooks, { blocks, caret: hooks.focused() ? head : null, changed });
    hooks.onResult(result);
    const ranges: Range<Decoration>[] = [...days, ...result.visible.map((s) => Decoration.mark({ class: "suggest", attributes: { "data-suggest": s.key, spellcheck: "false" } }).range(s.from, s.to))];
    for (const x of result.extra ?? []) ranges.push(Decoration.mark({ class: extraClass(x), attributes: { "data-suggest-extra": x.key, spellcheck: "false" } }).range(x.from, x.to));
    for (const pills of pillsOf(result)) ranges.push(Decoration.widget({ widget: new PillsWidget(pills, hooks), side: 1 }).range(pills.at));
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
