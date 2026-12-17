import { createSignal, untrack } from "solid-js";
import type { Store } from "./store";
import { isNoteOrCanvas } from "./page_kind";
import type { CalendarEvent, Page, Task } from "./types";

// The notes, tasks and events opened on this device and the searches made on
// it, newest first, which Search and the palette offer before anything is
// typed. Kept per server and workspace, and never sent.

export type Opened = { kind: "page" | "task" | "event"; id: string };
const KINDS: string[] = ["page", "task", "event"];

const OPENED = 8;
const SEARCHES = 5;
const [version, setVersion] = createSignal(0);

const key = (store: Store, part: string) => `aquamarine.${part}:${store.server}|${store.accountId}`;

function read<T>(store: Store, part: string, valid: (v: unknown) => v is T): T[] {
  version();
  try {
    const list: unknown = JSON.parse(localStorage.getItem(key(store, part)) || "[]");
    return Array.isArray(list) ? list.filter(valid) : [];
  } catch { return []; }
}

// Untracked: a screen opened inside an effect would otherwise re-run it.
function update<T>(store: Store, part: string, valid: (v: unknown) => v is T, next: (list: T[]) => T[]) {
  untrack(() => write(store, part, next(read(store, part, valid))));
}

function write(store: Store, part: string, list: unknown[]) {
  try { localStorage.setItem(key(store, part), JSON.stringify(list)); } catch { /* storage unavailable */ }
  setVersion((v) => v + 1);
}

const isOpened = (v: unknown): v is Opened =>
  !!v && typeof v === "object" && KINDS.includes((v as Opened).kind) && typeof (v as Opened).id === "string";
const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

export function noteOpened(store: Store, kind: Opened["kind"], id: string) {
  if (!store.accountId) return;
  update(store, "opened", isOpened, (list) => [{ kind, id }, ...list.filter((o) => !(o.kind === kind && o.id === id))].slice(0, OPENED * 2));
}

// Kept beyond what is shown, since an archived or deleted record drops out.
function openedRecently(store: Store): Opened[] {
  return read(store, "opened", isOpened);
}

export function noteSearched(store: Store, query: string) {
  const q = query.trim();
  if (!store.accountId || !q) return;
  update(store, "searches", isText, (list) => [q, ...list.filter((s) => s.toLowerCase() !== q.toLowerCase())].slice(0, SEARCHES));
}

export function searchedRecently(store: Store): string[] {
  return read(store, "searches", isText);
}

export type RecentRow = { kind: "page"; page: Page } | { kind: "task"; task: Task } | { kind: "event"; event: CalendarEvent };

// The notes, tasks and events opened lately that are still there: archived
// and deleted ones drop out, and so do events outside the days this device
// has fetched.
export function recentOpened(store: Store, limit = OPENED): RecentRow[] {
  const rows: RecentRow[] = [];
  let events: Map<string, CalendarEvent> | undefined;
  for (const o of openedRecently(store)) {
    if (o.kind === "page") {
      const page = store.pages.get(o.id);
      if (page && !page.archived_at && isNoteOrCanvas(page)) rows.push({ kind: "page", page });
    } else if (o.kind === "task") {
      const task = store.tasks.get(o.id);
      if (task) rows.push({ kind: "task", task });
    } else {
      events ??= new Map(store.cachedEvents().map((e) => [e.id, e]));
      const event = events.get(o.id);
      if (event) rows.push({ kind: "event", event });
    }
    if (rows.length === limit) break;
  }
  return rows;
}

// The notes and tasks opened lately, for lists that hold no events.
export function recentRecords(store: Store) {
  const rows: Exclude<RecentRow, { kind: "event" }>[] = [];
  for (const row of recentOpened(store, OPENED * 2)) {
    if (row.kind !== "event") rows.push(row);
    if (rows.length === OPENED) break;
  }
  return rows;
}
