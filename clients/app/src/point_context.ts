import type { AiContext } from "./types";
import { collectContext, parseRef } from "./screens/ai_bar";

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
  anchor?: string;
  route: string;
  // An empty spot of a canvas, in canvas units, where "Place on canvas"
  // puts the answer.
  spot?: CanvasSpot;
  // The selection was read from a note, such as a canvas's cards. Where
  // notes are encrypted, that text goes only under the capture opt-in.
  noteText?: boolean;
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
const LABEL_LIMIT = 48;
const BLOCKS = "p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, td, th, .cm-line";
// Containers that stand for one thing on a screen, when nothing closer does.
const PARTS = "[role=row], [role=listitem], [role=group][aria-label], article, .tile, .card, section[aria-label], tr, li";
const ANCHORS = ".content, .sidebar, aside, footer, body";

const squash = (s: string | null | undefined) => (s || "").replace(/\s+/g, " ").trim();
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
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

function dayLabel(date: string) {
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
const KIND_NAMES: Record<string, string> = { task: "Task", event: "Calendar", page: "Note", project: "Project", day: "Day", record: "Record" };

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
function refContext(context: AiContext, ref: NonNullable<ReturnType<typeof parseRef>>, label = "") {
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
    return { context, label: cut(labelOf(part), LABEL_LIMIT), el: part, route };
  }

  const pane = el.closest(".leaf");
  const heading = squash(pane?.querySelector(".wtab[aria-selected=true] .title, h1")?.textContent) || squash(document.querySelector(".content h1")?.textContent);
  return { context, label: heading || "This screen", el: pane || el, route };
}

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
  doc.addEventListener("pointermove", move, { passive: true });
  doc.addEventListener("mouseout", out, { passive: true });
  return {
    // The element under the pointer, skipping AI surfaces and their lines.
    element(): Element | null {
      if (frame?.isConnected) return frame;
      if (!at) return null;
      return doc.elementsFromPoint(at.x, at.y).find((e) => e && !e.closest("[data-ai-ui], .ai-wires")) || null;
    },
    stop() {
      doc.removeEventListener("pointermove", move);
      doc.removeEventListener("mouseout", out);
    }
  };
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

// What Ctrl+J asks about, in order: the picked records, else what a point
// source around the pointer says, else the record or day under it, else
// the same for the focused element. Empty when none of them is
// one, and the AI bar opens as before. While typing, the pointer is left
// out: it often rests on something unrelated to the text being written.
export function pointTargets(o: { picked: Pointed[]; under: Element | null; focused: Element | null; route: string }): Pointed[] {
  if (o.picked.length) return o.picked;
  const typing = !!o.focused?.closest("input, textarea, select, [contenteditable=true], .cm-editor");
  for (const el of typing ? [o.focused] : [o.under, o.focused]) {
    if (!el || el.closest("[data-ai-ui]")) continue;
    const own = fromSource(el);
    if (own) return own;
    const record = recordAt(el);
    const pointed = record && contextAt(record, o.route);
    if (pointed) return [pointed];
  }
  return [];
}
