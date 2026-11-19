import type { AiContext } from "./types";
import { collectContext } from "./screens/ai_bar";

// What an element the user dropped a new AI thread onto is about, on any
// screen: the context sent with the thread's messages, a short label for
// the thread, the element to point at, and a selector that finds that
// element again after the screen draws it anew.
export interface Pointed {
  context: AiContext;
  label: string;
  el: Element;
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
  return squash(el.getAttribute("aria-label")) || squash(el.querySelector(".title, h1, h2, h3, .name")?.textContent) || squash(el.textContent);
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

export function contextAt(target: Element | null, fallbackRoute: string): Pointed | null {
  const el = target?.closest("[data-ai-ui]") ? null : target;
  if (!el || !el.isConnected) return null;
  const route = routeOf(el, fallbackRoute);
  const context = collectContext(route, false);

  const ref = el.closest<HTMLElement>("[data-ref]");
  if (ref) {
    const [kind, id] = ref.dataset.ref!.split(":");
    const key = kind === "task" ? "task_ids" : kind === "event" ? "event_ids" : kind === "page" ? "page_ids" : null;
    if (key && id) {
      context[key] = [id];
      return { context, label: cut(labelOf(ref), LABEL_LIMIT) || kind, el: ref, anchor: attrIs("data-ref", ref.dataset.ref!), route };
    }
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
