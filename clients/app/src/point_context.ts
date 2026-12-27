import type { AiContext } from "./types";
import type { Thread } from "./ai_session";
import { collectContext, parseRef, REF_KEYS } from "./ai_refs";

// What an element the user dropped a new AI thread onto is about, on any
// screen: the context sent with the thread's messages, a short label for
// the thread, the element to point at, and a selector that finds that
// element again after the screen draws it anew.
export interface Pointed {
  context: AiContext;
  label: string;
  // What sort of record it is, for the card's head, such as "Calendar".
  kind?: string;
  // Missing for a record asked about from a menu when it isn't on screen.
  el?: Element;
  anchor?: string | undefined;
  route: string;
  // An empty spot of a canvas, in canvas units, where "Place on canvas"
  // puts the answer.
  spot?: CanvasSpot;
  // The selection was, or may have been, read from a note, such as a canvas's cards. Where
  // notes are encrypted, that text goes only under the capture opt-in.
  noteText?: boolean;
  // The words in a note it was read from (point_text.ts), highlighted
  // while it is asked about; `el` is their block, found again with them.
  words?: Words | undefined;
}

export interface CanvasSpot { page: string; x: number; y: number }

// A part of a screen that works out for itself what Ctrl+J points at
// inside it, such as a canvas with its own selection. It returns null to
// leave `el` to the usual records and days.
export type PointSource = (el: Element) => Pointed[] | null;
const sources = new WeakMap<Element, PointSource>();

// Makes `el` a point source. Returns the unregister.
export function pointSource(el: Element, source: PointSource) {
  sources.set(el, source);
  return () => { if (sources.get(el) === source) sources.delete(el); };
}

function fromSource(el: Element | null): Pointed[] | null {
  for (let at = el; at; at = at.parentElement) {
    const source = sources.get(at);
    if (source) return source(el!);
  }
  return null;
}

const TEXT_LIMIT = 2000;
export const LABEL_LIMIT = 48;
export const BLOCKS = "p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, td, th, .cm-line";
// Containers that stand for one thing on a screen, when nothing closer does.
const PARTS = "[role=row], [role=listitem], [role=group][aria-label], article, .tile, .card, section[aria-label], tr, li";
const ANCHORS = ".content, .sidebar, aside, footer, body";

export const squash = (s: string | null | undefined) => (s || "").replace(/\s+/g, " ").trim();
export const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
// A selector matching an attribute's exact value, whatever it contains.
export const attrIs = (name: string, value: string) => `[${name}="${value.replace(/["\\]/g, "\\$&")}"]`;

// The text of `el` with a space between elements, which `textContent` runs
// together ("11:35 amReview").
function wordsOf(el: Element) {
  const parts: string[] = [];
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) parts.push(n.nodeValue || "");
  return squash(parts.join(" "));
}

function labelOf(el: Element) {
  const title = el.querySelector(".title, .vtitle, .tl-title, .tl-now-title, .tl-pick > span, .block > .n, h1, h2, h3, .name");
  return squash(el.getAttribute("data-ref-label")) || squash(el.getAttribute("aria-label")) || squash(title?.textContent) || wordsOf(el);
}

export function dayLabel(date: string) {
  const at = new Date(`${date}T12:00:00`);
  return Number.isNaN(at.getTime()) ? date : at.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}

function dayName(date: string) {
  const at = new Date(`${date}T12:00:00`);
  return Number.isNaN(at.getTime()) ? "" : at.toLocaleDateString("en", { weekday: "long" });
}

// The route of the pane holding `el`, or the shell's.
function routeOf(el: Element, fallback: string) {
  return el.closest<HTMLElement>("[data-route]")?.dataset.route || fallback;
}

// The card-head name of each `data-ref` kind. An extension record's element
// names its extension in `data-ref-kind`.
export const KIND_NAMES: Record<string, string> = { task: "Task", event: "Calendar", page: "Note", project: "Project", day: "Day", record: "Record" };

// The closest element around `el` that stands for a record or a day.
export function recordAt(el: Element | null | undefined): HTMLElement | null {
  if (!el || el.closest("[data-ai-ui]")) return null;
  for (let at = el.closest<HTMLElement>("[data-ref]"); at; at = at.parentElement?.closest<HTMLElement>("[data-ref]") ?? null) {
    if (parseRef(at.dataset.ref)) return at;
  }
  return null;
}

// The context for one record, from its ref. An extension record goes as its
// ref, with the label shown for it: its collection may be end-to-end
// encrypted, and the label then is all the server learns of it. Whether the
// label may go is decided when a message is sent.
export function refContext(context: AiContext, ref: NonNullable<ReturnType<typeof parseRef>>, label = "") {
  context[ref.key] = [ref.id];
  if (ref.kind === "record" && label) context.labels = { [ref.id]: label };
  // Until the server reads `days`, the day also goes as text, as a dropped thread's does.
  if (ref.kind === "day") context.selection = `The day ${ref.id} (${dayName(ref.id)})`;
}

// A record asked about by its ref, such as from a menu; `el` when it shows.
export function pointedRef(ref: string, label: string, route: string, doc: Document = document, kindName?: string): Pointed | null {
  const parsed = parseRef(ref);
  if (!parsed) return null;
  const shown = [...doc.querySelectorAll(attrIs("data-ref", ref))].filter((e) => !e.closest("[data-ai-ui]"));
  const el = shown.find((e) => e.closest(".content")) || shown[0];
  if (el) return contextAt(el, route);
  const context = collectContext(route, false);
  const shownLabel = cut(squash(label), LABEL_LIMIT);
  refContext(context, parsed, shownLabel);
  const name = kindName || KIND_NAMES[parsed.kind];
  return { context, label: shownLabel || name, kind: name, anchor: attrIs("data-ref", ref), route };
}

// Names what a conversation is about after a reload, which kept only ids:
// from the element on screen, else from `titleOf`. Answers whether it could.
export function nameAgain(t: Thread, titleOf: (kind: string, id: string) => string | undefined, fallbackRoute: string): boolean {
  const route = t.route || fallbackRoute;
  const anchored = [t.anchor, ...(t.also || [])].flatMap((a) => {
    const [, name, value] = a?.match(/^\[(data-ref|data-date)="(.*)"\]$/) ?? [];
    return name ? [{ selector: a!, ref: `${name === "data-date" ? "day:" : ""}${value.replace(/\\(.)/g, "$1")}` }] : [];
  });
  // A narrow window's thread has no anchor, only the ids in its context.
  const about = anchored.length ? anchored : Object.entries(REF_KEYS).flatMap(([kind, key]) => (t.context?.[key] ?? []).map((id) => ({ selector: attrIs("data-ref", `${kind}:${id}`), ref: `${kind}:${id}` })));
  const named = about.flatMap(({ selector, ref }) => {
    const el = [...document.querySelectorAll(selector)].find((e) => !e.closest("[data-ai-ui]"));
    if (el) return contextAt(el, route) ?? [];
    const parsed = parseRef(ref)!;
    const title = parsed.kind === "day" ? dayLabel(parsed.id) : titleOf(parsed.kind, parsed.id);
    return (title && pointedRef(ref, title, route)) || [];
  });
  const [first, ...rest] = named;
  if (!first || named.length < about.length) return false;
  const labels = Object.assign({}, ...named.map((p) => p.context.labels));
  t.context = { ...t.context, ...(first.context.selection && { selection: first.context.selection }), ...(Object.keys(labels).length && { labels }) };
  t.label = first.label;
  t.kind = first.kind;
  t.others = rest.length ? rest.map((p) => p.label) : undefined;
  t.unnamed = undefined;
  return true;
}

export function contextAt(target: Element | null, fallbackRoute: string): Pointed | null {
  const el = target?.closest("[data-ai-ui]") ? null : target;
  if (!el || !el.isConnected) return null;
  const route = routeOf(el, fallbackRoute);
  const context = collectContext(route, false);

  const ref = recordAt(el);
  if (ref) {
    const parsed = parseRef(ref.dataset.ref)!;
    const label = parsed.kind === "day" ? dayLabel(parsed.id) : cut(labelOf(ref), LABEL_LIMIT);
    refContext(context, parsed, label);
    const name = ref.dataset.refKind || KIND_NAMES[parsed.kind];
    return { context, label: label || name, kind: name, el: ref, anchor: attrIs("data-ref", ref.dataset.ref!), route };
  }

  const day = el.closest<HTMLElement>("[data-date]");
  if (day?.dataset.date) {
    const date = day.dataset.date;
    context.selection = `The day ${date} (${dayName(date)})`;
    return { context, label: dayLabel(date), el: day, anchor: attrIs("data-date", date), route };
  }

  if (el.tagName === "IFRAME") return { context, label: squash(el.getAttribute("title")) || "This view", el, route };

  const block = el.closest(BLOCKS);
  const part = block && squash(block.textContent) ? block : el.closest(PARTS);
  const text = squash(part?.textContent);
  if (part && text && !part.matches(ANCHORS)) {
    context.selection = cut(text, TEXT_LIMIT);
    // Many screens show a note's text, such as cards, history and lists of
    // links, and nothing marks it there, so any text counts as a note's.
    return { context, label: cut(labelOf(part), LABEL_LIMIT), el: part, route, noteText: true };
  }

  const pane = el.closest(".leaf");
  const heading = squash(pane?.querySelector(".wtab[aria-selected=true] .title, h1")?.textContent) || squash(document.querySelector(".content h1")?.textContent);
  return { context, label: heading || "This screen", el: pane || el, route };
}

// Sent on an extension's frame as the pointer reaches a record in it: Chromium
// tells this document nothing of a pointer that goes into a sandboxed frame.
export const FRAME_POINTED = "frame-pointed";

// Where the pointer last was in the window, or null once it left. An
// iframe it went into stands in for it, since the frame's own pointer
// events never reach this document.
export function trackPointer(doc: Document = document) {
  let at: { x: number; y: number } | null = null;
  let frame: Element | null = null;
  const move = (e: PointerEvent) => { at = { x: e.clientX, y: e.clientY }; frame = null; };
  const out = (e: MouseEvent) => {
    const next = e.relatedTarget as Element | null;
    if (!next) at = null;
    frame = next?.tagName === "IFRAME" ? next : null;
  };
  const into = (e: Event) => { frame = e.target as Element; };
  doc.addEventListener(FRAME_POINTED, into);
  doc.addEventListener("pointermove", move, { passive: true });
  doc.addEventListener("mouseout", out, { passive: true });
  return {
    // The element under the pointer, skipping AI surfaces and their lines.
    element(): Element | null {
      if (frame?.isConnected) return frame;
      if (!at) return null;
      return doc.elementsFromPoint(at.x, at.y).find((e) => e && !e.closest("[data-ai-ui], .ai-wires")) || null;
    },
    // Where the pointer is in the window, or null once it left.
    point() { return frame ? null : at; },
    stop() {
      doc.removeEventListener(FRAME_POINTED, into);
      doc.removeEventListener("pointermove", move);
      doc.removeEventListener("mouseout", out);
    }
  };
}

// The text of `block` with each text node's start in it, so an offset in a
// node becomes one in the block and back.
export function blockText(block: Element) {
  const nodes: { node: Text; start: number }[] = [];
  let text = "";
  const walk = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    nodes.push({ node: n, start: text.length });
    text += n.nodeValue || "";
  }
  return { text, nodes };
}

export function blockRange(block: Element, nodes: { node: Text; start: number }[], from: number, to: number) {
  const range = block.ownerDocument.createRange();
  if (!nodes.length) {
    range.selectNodeContents(block);
    return range;
  }
  const place = (at: number, end: boolean) => {
    let i = nodes.length - 1;
    while (i > 0 && (end ? nodes[i]!.start >= at : nodes[i]!.start > at)) i--;
    const n = nodes[i]!;
    return { node: n.node, offset: Math.max(0, Math.min(at - n.start, n.node.length)) };
  };
  const a = place(from, false), b = place(to, true);
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  return range;
}

// Words in a note's text, kept so they can be found again: an editor draws
// its blocks anew as focus leaves it, and the elements and text nodes found
// before are then gone. `block` is the block's place among the note's
// blocks, `at` where `text` starts in it.
export interface Words { root: Element; block: number; text: string; at: number }

export function wordsAt(root: Element, block: Element, at: number, text: string): Words {
  return { root, block: [...root.querySelectorAll(BLOCKS)].indexOf(block), text, at };
}

// Where `words` are drawn now: the block, and the range of the place
// nearest where they were. Null once the note is closed or they were
// changed.
export function findWords(words: Words): { block: Element; range: Range } | null {
  if (!words.root.isConnected) return null;
  const block = words.block < 0 ? words.root : words.root.querySelectorAll(BLOCKS)[words.block];
  if (!block) return null;
  const { text, nodes } = blockText(block);
  let best = -1;
  for (let i = text.indexOf(words.text); i >= 0; i = text.indexOf(words.text, i + 1)) {
    if (best < 0 || Math.abs(i - words.at) < Math.abs(best - words.at)) best = i;
  }
  return best < 0 ? null : { block, range: blockRange(block, nodes, best, best + words.text.length) };
}

// The words in a note a question is about, tinted with the CSS Custom
// Highlight API (`::highlight(ai-point)` in notes.css), which leaves the
// text and its layout alone, and tinted again each time the editor draws
// them anew. Null clears it.
let watching: MutationObserver | null = null;
export function markWords(words: Words | null | undefined) {
  const highlights = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights;
  const Made = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
  watching?.disconnect();
  watching = null;
  if (!highlights || !Made) return;
  const paint = () => {
    const found = words && findWords(words);
    if (found) highlights.set("ai-point", new Made(found.range));
    else highlights.delete("ai-point");
  };
  paint();
  if (!words || typeof MutationObserver === "undefined") return;
  let queued = false;
  watching = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => { queued = false; paint(); });
  });
  watching.observe(words.root, { subtree: true, childList: true, characterData: true });
}

export const MAX_PICKED = 20;

// The outermost element on screen for each ref, outside AI surfaces: a row
// and the title inside it can carry the same ref.
function shownFor(ref: string, doc: Document) {
  const selector = attrIs("data-ref", ref);
  return [...doc.querySelectorAll(selector)].filter((e) => !e.closest("[data-ai-ui]") && !e.parentElement?.closest(selector));
}

// Records picked with Shift+click or Shift+Space, by ref in the order
// picked, so a record the screen draws anew stays picked. `paint` outlines
// what shows of them.
export function createPicks(doc: Document = document) {
  let refs: string[] = [];
  const paint = () => {
    const shown = new Set(refs.flatMap((ref) => shownFor(ref, doc)));
    for (const el of doc.querySelectorAll(".ai-picked")) if (!shown.has(el)) el.classList.remove("ai-picked");
    for (const el of shown) el.classList.add("ai-picked");
  };
  return {
    get size() { return refs.length; },
    toggle(ref: string) {
      if (refs.includes(ref)) refs = refs.filter((r) => r !== ref);
      else if (refs.length < MAX_PICKED) refs = [...refs, ref];
      paint();
    },
    clear() {
      if (!refs.length) return;
      refs = [];
      paint();
    },
    paint,
    // Each picked record as Ctrl+J asks about it, the first one first.
    pointed(route: string): Pointed[] {
      return refs.flatMap((ref) => {
        const el = shownFor(ref, doc)[0];
        return (el ? contextAt(el, route) : pointedRef(ref, "", route, doc)) || [];
      });
    }
  };
}

// Where a note's text is drawn: the rich editor and the reader (.prose),
// and the Markdown source editor. point_text.ts reads the words in it.
export const NOTE_TEXT = ".prose, .cm-content";

// What the words of a note at `el` stand for (point_text.ts, loaded when
// first needed): from the pointer's place over them, or from the caret.
// `sentence` falls back to the sentence when nothing else is recognised.
export type TextPoint = (el: Element, from: "pointer" | "caret", sentence: boolean) => Pointed | null | Promise<Pointed | null>;

function recordTargets(el: Element | null, route: string): Pointed[] | null {
  if (!el || el.closest("[data-ai-ui]")) return null;
  const own = fromSource(el);
  if (own) return own;
  const record = recordAt(el);
  const pointed = record && contextAt(record, route);
  return pointed ? [pointed] : null;
}

// What Ctrl+J asks about, in order: the picked records, else what a point
// source around the pointer says, else the record or day under it, else
// the words of a note under it, else the same for the focused element and
// the caret. Empty when none of them is one, and the AI bar opens as
// before. While typing, the pointer counts only over the words of the note
// being typed in: elsewhere it often rests on something unrelated.
// Asynchronous only once a note's words are read.
interface PointFrom { picked: Pointed[]; under: Element | null; focused: Element | null; route: string }
export function pointTargets(o: PointFrom): Pointed[];
export function pointTargets(o: PointFrom & { text: TextPoint }): Pointed[] | Promise<Pointed[]>;
export function pointTargets(o: PointFrom & { text?: TextPoint }): Pointed[] | Promise<Pointed[]> {
  if (o.picked.length) return o.picked;
  const typing = !!o.focused?.closest("input, textarea, select, [contenteditable=true], .cm-editor");
  const { under, focused, text } = o;
  const steps: (() => Pointed[] | Pointed | null | Promise<Pointed | null>)[] = [];
  if (!typing) steps.push(() => recordTargets(under, o.route));
  if (text && under && (!typing || focused?.contains(under))) steps.push(() => text(under, "pointer", !typing));
  steps.push(() => recordTargets(focused, o.route));
  if (text && typing && focused) steps.push(() => text(focused, "caret", false));
  const from = (i: number): Pointed[] | Promise<Pointed[]> => {
    for (; i < steps.length; i++) {
      const found = steps[i]();
      if (found instanceof Promise) return found.then((p) => (p ? [p] : from(i + 1)));
      if (found) return Array.isArray(found) ? found : [found];
    }
    return [];
  };
  return from(0);
}
