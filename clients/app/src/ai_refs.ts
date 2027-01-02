import type { AiContext } from "./types";
import { openViewIn } from "./view_routes";
import { calendarZone } from "./zone";

const SELECTION_LIMIT = 8000;
// The server takes at most this many of each list.
export const REFS_LIMIT = 20;

export type RefKey = "task_ids" | "event_ids" | "page_ids" | "project_ids" | "days" | "records";
// The context list each `data-ref` kind goes in.
export const REF_KEYS: Record<string, RefKey> = { task: "task_ids", event: "event_ids", page: "page_ids", project: "project_ids", day: "days", record: "records" };

// A `data-ref` value split at its first colon, when its kind is one the AI
// can be asked about. Note links carry bare "<extension>/<id>" refs.
export function parseRef(ref: string | undefined): { kind: string; id: string; key: RefKey } | null {
  const at = ref?.indexOf(":") ?? -1;
  if (!ref || at < 1) return null;
  const kind = ref.slice(0, at), id = ref.slice(at + 1);
  return Object.hasOwn(REF_KEYS, kind) && id ? { kind, id, key: REF_KEYS[kind] } : null;
}

// Whether the selection is only the words that stand for the day asked about.
export const saysDay = (context: AiContext) => !!context.days?.length && /^The (day|time) [^\n]*$/.test(context.selection ?? "");

// Rows and blocks that stand for a record carry `data-ref="task:<id>"`
// (or event:, page:, project:, day:<date>, record:<extension>/<collection>/<id>).
// A record is selected when the text selection runs through its element,
// or when it has focus or is under the pointer.
export function collectContext(route: string, withSelection: boolean, doc: Document = document): AiContext {
  const [head, id] = route.split("/");
  const context: AiContext = { screen: head };
  if (head === "page" && id) context.page_id = id;
  if (head === "ext" && id) context.extension_id = id;
  const view = head === "view" ? id : openViewIn(route);
  if (view) context.view = view;
  const zone = head === "calendar" ? calendarZone() : undefined;
  if (zone) context.timezone = zone;
  if (!withSelection) return context;

  const selected = doc.getSelection();
  const anchor = selected?.anchorNode;
  // Chromium counts text highlighted in a field as the page's selection. The
  // words in the header's search field are never what a question is about.
  const selection = (anchor instanceof Element ? anchor : anchor?.parentElement)?.closest(".head-search") ? null : selected;
  const text = selection?.toString().trim();
  if (text) context.selection = text.slice(0, SELECTION_LIMIT);

  const refs = new Set<string>();
  const range = selection && selection.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
  if (range) doc.querySelectorAll<HTMLElement>("[data-ref]").forEach((el) => { if (range.intersectsNode(el)) refs.add(el.dataset.ref!); });
  for (const el of [doc.activeElement, ...doc.querySelectorAll(":hover")].reverse()) {
    const ref = (el as HTMLElement | null)?.closest?.<HTMLElement>("[data-ref]")?.dataset.ref;
    if (ref) { refs.add(ref); break; }
  }
  for (const ref of refs) {
    const parsed = parseRef(ref);
    // The open note goes as `page_id`.
    if (!parsed || (parsed.kind === "page" && parsed.id === context.page_id)) continue;
    const list = (context[parsed.key] ||= []);
    if (list.length < REFS_LIMIT) list.push(parsed.id);
  }
  return context;
}
