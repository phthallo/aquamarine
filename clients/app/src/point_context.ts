import type { AiContext } from "./types";
import { collectContext } from "./screens/ai_bar";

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

function labelOf(el: Element) {
  return squash(el.getAttribute("aria-label")) || squash(el.querySelector(".title, .vtitle, .tl-title, .block > .n, h1, h2, h3, .name")?.textContent) || squash(el.textContent);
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

// The context key and card-head name of each `data-ref` kind.
const REF_KINDS: Record<string, { key: "task_ids" | "event_ids" | "page_ids" | null; name: string }> = {
  task: { key: "task_ids", name: "Task" },
  event: { key: "event_ids", name: "Calendar" },
  page: { key: "page_ids", name: "Note" },
  day: { key: null, name: "Day" }
};

// A `data-ref` value split at its first colon, when its kind is one the AI
// can be asked about. Note links carry bare "<extension>/<id>" refs.
export function parseRef(ref: string | undefined): { kind: string; id: string } | null {
  const at = ref?.indexOf(":") ?? -1;
  if (!ref || at < 1) return null;
  const kind = ref.slice(0, at), id = ref.slice(at + 1);
  return Object.hasOwn(REF_KINDS, kind) && id ? { kind, id } : null;
}

// The closest element around `el` that stands for a record or a day.
export function recordAt(el: Element | null | undefined): HTMLElement | null {
  if (!el || el.closest("[data-ai-ui]")) return null;
  for (let at = el.closest<HTMLElement>("[data-ref]"); at; at = at.parentElement?.closest<HTMLElement>("[data-ref]") ?? null) {
    if (parseRef(at.dataset.ref)) return at;
  }
  return null;
}

// The context for one record, from its ref alone.
function refContext(context: AiContext, kind: string, id: string) {
  const key = REF_KINDS[kind].key;
  if (key) context[key] = [id];
  // Until the server reads `days`, the day goes as text, as a dropped thread's does.
  if (kind === "day") context.selection = `The day ${id} (${dayName(id)})`;
}

// A record asked about by its ref, such as from a menu; `el` when it shows.
export function pointedRef(ref: string, label: string, route: string, doc: Document = document): Pointed | null {
  const parsed = parseRef(ref);
  if (!parsed) return null;
  const shown = [...doc.querySelectorAll(attrIs("data-ref", ref))].filter((e) => !e.closest("[data-ai-ui]"));
  const el = shown.find((e) => e.closest(".content")) || shown[0];
  if (el) return contextAt(el, route);
  const context = collectContext(route, false);
  refContext(context, parsed.kind, parsed.id);
  return { context, label: cut(squash(label), LABEL_LIMIT) || REF_KINDS[parsed.kind].name, kind: REF_KINDS[parsed.kind].name, anchor: attrIs("data-ref", ref), route };
}

export function contextAt(target: Element | null, fallbackRoute: string): Pointed | null {
  const el = target?.closest("[data-ai-ui]") ? null : target;
  if (!el || !el.isConnected) return null;
  const route = routeOf(el, fallbackRoute);
  const context = collectContext(route, false);

  const ref = recordAt(el);
  if (ref) {
    const { kind, id } = parseRef(ref.dataset.ref)!;
    refContext(context, kind, id);
    const label = kind === "day" ? dayLabel(id) : cut(labelOf(ref), LABEL_LIMIT);
    const name = ref.dataset.refKind || REF_KINDS[kind].name;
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
      return doc.elementsFromPoint(at.x, at.y).find((e) => !e.closest("[data-ai-ui], .ai-wires")) || null;
    },
    stop() {
      doc.removeEventListener("pointermove", move);
      doc.removeEventListener("mouseout", out);
    }
  };
}

// What Ctrl+J asks about, in order: the picked records, else the record or
// day under the pointer, else the focused one. Empty when none of them is
// one, and the AI bar opens as before. While typing, the pointer is left
// out: it often rests on something unrelated to the text being written.
export function pointTargets(o: { picked: Element[]; under: Element | null; focused: Element | null; route: string }): Pointed[] {
  if (o.picked.length) return o.picked.flatMap((el) => contextAt(el, o.route) || []);
  const typing = !!o.focused?.closest("input, textarea, select, [contenteditable=true], .cm-editor");
  for (const el of typing ? [o.focused] : [o.under, o.focused]) {
    const record = recordAt(el);
    const pointed = record && contextAt(record, o.route);
    if (pointed) return [pointed];
  }
  return [];
}
