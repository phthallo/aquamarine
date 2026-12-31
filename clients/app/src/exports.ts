// Files made from what is in front of the person: one note, a selection of
// notes, tasks, calendar events and an extension's records. Made on this
// device from its copy, so encrypted items export too; loaded only when an
// export runs. CSV and .ics come from aquamarine-core through WebAssembly,
// so they match what the server writes.
import { strToU8, zipSync, type Zippable } from "fflate";
import type { Store } from "./store";
import type { CalendarEvent, Page, Task } from "./types";
import { notice } from "./notify";
import { inTauriMobile, saveFile } from "./platform";
import { pageMarkdown, pagePath } from "./vault";
import { isNote } from "./page_kind";
import { listBlocks, markedLists } from "./live_list";
import { shiftDay } from "./recurrence";
import { allDayDays, validTimezone } from "./zone";
import { wasmReady } from "./wasm";
import { csv_write, ics_write } from "./wasm/aquamarine_wasm.js";

export type NoteFormat = "md" | "html" | "pdf";
export type TaskFormat = "csv" | "md" | "ics";

const CSV = "text/csv";
const ICS = "text/calendar";
const MARKDOWN = "text/markdown";

// Letters, digits, spaces and `. _ -` only, so the name is safe on every
// system the file lands on.
export function fileName(base: string, ext: string) {
  const name = base.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9 ._-]+/g, " ").replace(/\s+/g, " ").replace(/^[ .]+|[ .]+$/g, "").slice(0, 80);
  return `${name || "Export"}.${ext}`;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

async function save(name: string, data: string | Uint8Array, type: string, done: string) {
  const bytes = typeof data === "string" ? strToU8(data) : data;
  if (await saveFile(name, bytes, type)) notice({ text: done });
}

// PDF goes through the system's print dialog, which Android's webview
// doesn't have.
export const canPrint = () => !inTauriMobile();

// A time as the workspace's wall clock, ISO 8601 without an offset.
export function localIso(iso: string | null | undefined, zone: string) {
  if (!iso) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(at).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

// Notes ------------------------------------------------------------------------

async function opened(store: Store, page: Page) {
  if (page.locked) return null;
  const full = page.body != null ? page : await store.loadPage(page.id);
  return full.locked || full.body == null ? null : full;
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

// A page that stands on its own: no app styles, no scripts, readable in a
// browser and in print.
const PAGE_CSS = `body{font:16px/1.6 system-ui,sans-serif;color:#1d1d1f;max-width:42rem;margin:2rem auto;padding:0 1rem}
h1,h2,h3{line-height:1.25}pre,code{font-family:ui-monospace,monospace;font-size:.9em}pre{overflow:auto;padding:.75rem;background:#f4f4f5}
blockquote{margin:0;padding-left:1rem;border-left:1px solid #d4d4d8;color:#52525b}table{border-collapse:collapse}td,th{border:1px solid #d4d4d8;padding:.25rem .5rem}
img{max-width:100%}a{color:inherit}
@media print{body{margin:0;max-width:none}a{text-decoration:none}pre{white-space:pre-wrap}}`;

async function noteHtml(store: Store, page: Page) {
  const { render } = await import("./markdown_render");
  const exists = (title: string) => [...store.pages.values()].some((p) => p.title === title);
  const title = page.title || "Untitled";
  const lists = listBlocks((page.body ?? "").split("\n"));
  const drawn = render(lists.length ? markedLists(page.body!) : page.body ?? "", { exists, remoteImages: "keep" });
  const body = lists.length ? await (await import("./live_list_export")).withRows(store, page.id, drawn, lists.map((list) => list.text)) : drawn;
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>${PAGE_CSS}</style></head>\n<body><article><h1>${escapeHtml(title)}</h1>\n${body}\n</article></body></html>\n`;
}

// Prints the page from a frame of its own, so the system's dialog saves
// only the note as a PDF.
function print(html: string) {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;width:0;height:0;border:0;opacity:0";
  frame.srcdoc = html;
  frame.onload = () => {
    const win = frame.contentWindow;
    if (!win) return frame.remove();
    win.addEventListener("afterprint", () => frame.remove());
    win.focus();
    win.print();
  };
  document.body.append(frame);
}

export async function exportNote(store: Store, id: string, format: NoteFormat) {
  const page = store.pages.get(id);
  if (!page) return;
  const full = await opened(store, page);
  if (!full) return notice({ kind: "failed", text: "This note can't be opened on this device" });
  const title = full.title || "Untitled";
  if (format === "md") return save(fileName(title, "md"), pageMarkdown(full), MARKDOWN, "Exported the note as Markdown");
  const html = await noteHtml(store, full);
  if (format === "html") return save(fileName(title, "html"), html, "text/html", "Exported the note as HTML");
  print(html);
}

// The notes as Markdown files in a zip, each at its path in the workspace;
// a canvas keeps its own file.
export async function exportNotes(store: Store, ids: string[]) {
  const files: Zippable = {};
  const used = new Map<string, number>();
  let done = 0;
  let skipped = 0;
  for (const id of ids) {
    const page = store.pages.get(id);
    if (!page || (!isNote(page) && page.kind !== "canvas")) continue;
    const full = await opened(store, page);
    if (!full) { skipped++; continue; }
    files[pagePath(full, store.pages, used)] = strToU8(full.kind === "canvas" ? full.body ?? "" : pageMarkdown(full));
    done++;
  }
  if (!done) return notice({ kind: "failed", text: "None of these notes can be opened on this device" });
  const left = skipped ? ` ${count(skipped, "locked note")} ${skipped === 1 ? "wasn't" : "weren't"} included.` : "";
  await save(fileName(`Notes ${store.today?.date ?? ""}`, "zip"), zipSync(files, { level: 6 }), "application/zip", `Exported ${count(done, "note")} as Markdown.${left}`);
}

// Tasks ------------------------------------------------------------------------

const minutes = (n: number | null | undefined) => (n == null ? "" : String(n));

// The task file's columns, in order.
const TASK_COLUMNS: [string, (t: Task, store: Store, zone: string) => string][] = [
  ["Title", (t) => t.title],
  ["Status", (t) => t.status],
  ["Due", (t) => t.due_on ?? ""],
  ["Scheduled", (t, _, zone) => localIso(t.scheduled_at, zone)],
  ["Duration", (t) => minutes(t.duration_minutes)],
  ["Estimated", (t) => minutes(t.estimated_minutes)],
  ["Actual", (t) => minutes(t.actual_minutes)],
  ["Project", (t, store) => (t.project_id ? store.projects.get(t.project_id)?.name ?? "" : "")],
  ["Tags", (t) => (t.tags ?? []).join(" ")],
  ["Priority", (t) => String(t.priority ?? 0)],
  ["Completed", (t, _, zone) => localIso(t.completed_at, zone)],
  ["Note", (t, store) => (t.page_id ? store.pages.get(t.page_id)?.title ?? "" : "")]
];

export async function tasksCsv(store: Store, tasks: Task[]) {
  await wasmReady;
  const zone = store.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  return csv([TASK_COLUMNS.map(([name]) => name), ...tasks.map((t) => TASK_COLUMNS.map(([, value]) => value(t, store, zone)))]);
}

// The core writer takes text cells only and answers "" for anything else.
function csv(rows: unknown[][]) {
  return csv_write(JSON.stringify(rows.map((row) => row.map((c) => (c == null ? "" : String(c))))));
}

export function tasksMarkdown(tasks: Task[]) {
  return tasks.map((t) => {
    const when = t.due_on ? ` (due ${t.due_on})` : "";
    // `[-]` is the Obsidian Tasks plugin's mark for a cancelled task.
    return `- [${t.status === "done" ? "x" : t.status === "wont_do" ? "-" : " "}] ${t.title.replace(/\s*\n\s*/g, " ")}${when}`;
  }).join("\n") + "\n";
}

// The UIDs name this server, as the feeds the server makes do.
const host = (store: Store) => {
  try { return new URL(store.server || location.href).host; } catch { return location.host; }
};

// An all-day event starting on its first day and ending on the day after its
// last, as the core writer reads one; `home` is the zone of one without its own.
function namedDays(event: CalendarEvent, home?: string): CalendarEvent {
  if (!event.all_day) return event;
  const { first, last } = allDayDays(event.starts_at, event.ends_at, validTimezone(event.timezone) ?? home);
  return { ...event, starts_at: first, ends_at: shiftDay(last, 1) };
}

export async function calendarFile(store: Store, name: string, tasks: Task[], events: CalendarEvent[]) {
  await wasmReady;
  return ics_write(name, JSON.stringify(tasks), JSON.stringify(events.map((e) => namedDays(e, store.timezone))), host(store));
}

export async function exportTasks(store: Store, tasks: Task[], format: TaskFormat, name = "Tasks") {
  // A task this device cannot open has no title.
  const open = tasks.filter((t) => typeof t.title === "string");
  if (!open.length) return notice({ kind: "failed", text: "No tasks to export" });
  if (format === "csv") return save(fileName(name, "csv"), await tasksCsv(store, open), CSV, `Exported ${count(open.length, "task")} as CSV`);
  if (format === "md") return save(fileName(name, "md"), tasksMarkdown(open), MARKDOWN, `Exported ${count(open.length, "task")} as Markdown`);
  const dated = open.filter((t) => t.due_on || t.scheduled_at);
  if (!dated.length) return notice({ kind: "failed", text: "None of these tasks has a date, so none can go in a calendar" });
  const left = open.length - dated.length;
  const note = left ? ` ${count(left, "task")} without a date ${left === 1 ? "wasn't" : "weren't"} included.` : "";
  await save(fileName(name, "ics"), await calendarFile(store, name, dated, []), ICS, `Exported ${count(dated.length, "task")} as .ics.${note}`);
}

// Calendar ---------------------------------------------------------------------

// Each event once, though a calendar lists one on every day it spans.
export function distinctEvents(events: CalendarEvent[]) {
  const seen = new Set<string>();
  return events.filter((e) => {
    const key = `${e.id}|${e.starts_at}`;
    if (e.locked || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function exportEvents(store: Store, events: CalendarEvent[], name = "Calendar") {
  const list = distinctEvents(events);
  if (!list.length) return notice({ kind: "failed", text: "No events to export" });
  await save(fileName(name, "ics"), await calendarFile(store, name, [], list), ICS, `Exported ${count(list.length, "event")} as .ics`);
}

// The calendar from 60 days ago to 400 days ahead, the span a view's feed
// covers.
export async function exportCalendar(store: Store) {
  const today = store.today?.date ?? new Date().toLocaleDateString("en-CA");
  const shift = (days: number) => new Date(Date.parse(`${today}T12:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
  const calendar = await store.calendar(shift(-60), shift(400), store.timezone);
  await exportEvents(store, calendar.days.flatMap((d) => d.events), "Calendar");
}

export async function exportAllTasks(store: Store) {
  await exportTasks(store, [...store.tasks.values()], "csv", "Tasks");
}

// Extension records --------------------------------------------------------------

const PAGE = 500;
const RECORDS_LIMIT = 20000;

// A field as one cell: lists joined with "; ", anything else nested as JSON.
function cell(value: unknown): string {
  if (value == null) return "";
  if (Array.isArray(value) && value.every((v) => typeof v !== "object" || v == null)) return value.map((v) => (v == null ? "" : String(v))).join("; ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function recordRows(records: { id: string; data?: Record<string, unknown> | undefined; tags?: string[] | undefined; created_at: string; updated_at: string }[], schema: Record<string, unknown>) {
  const declared = Object.keys(((schema as { properties?: Record<string, unknown> }).properties) ?? {});
  const fields = [...declared];
  for (const r of records) for (const k of Object.keys(r.data ?? {})) if (!fields.includes(k)) fields.push(k);
  // The record's own columns, named apart from any field an extension declares.
  const header = ["id", ...fields, "workspace_tags", "created_at", "updated_at"];
  return [header, ...records.map((r) => [r.id, ...fields.map((f) => cell(r.data?.[f])), (r.tags ?? []).join(" "), r.created_at ?? "", r.updated_at ?? ""])];
}

export async function exportRecords(store: Store, extensionId: string, collection: string) {
  const { hostFor } = await import("./extensions/hosts");
  const h = hostFor(store);
  if (!h) return;
  const def = h.collections().find((c) => c.extensionId === extensionId && c.collection === collection);
  if (!def) return notice({ kind: "failed", text: `This extension has no ${collection}` });
  const records = [];
  for (let offset = 0; offset < RECORDS_LIMIT; offset += PAGE) {
    const page = await h.collectionRecords(extensionId, collection, { limit: PAGE, offset });
    records.push(...page);
    if (page.length < PAGE) break;
  }
  if (!records.length) return notice({ kind: "failed", text: `No ${collection} to export` });
  await wasmReady;
  const name = `${def.extensionName} ${collection}`;
  await save(fileName(name, "csv"), csv(recordRows(records, def.schema)), CSV, `Exported ${count(records.length, "record")} as CSV`);
}
