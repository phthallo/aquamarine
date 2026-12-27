import { createSignal, untrack } from "solid-js";
import type { Store } from "./store";
import { isNoteOrCanvas } from "./page_kind";
import type { CalendarEvent, Page, Task } from "./types";

// The notes, tasks and events opened on this device, newest first, which
// Search and the palette offer before anything is typed. Kept per server and
// workspace, and never sent.

export type Opened = { kind: "page" | "task" | "event"; id: string };
const KINDS: string[] = ["page", "task", "event"];

const OPENED = 8;
const [version, setVersion] = createSignal(0);

const key = (store: Store) => `aquamarine.opened:${store.server}|${store.accountId}`;

const isOpened = (v: unknown): v is Opened =>
  !!v && typeof v === "object" && KINDS.includes((v as Opened).kind) && typeof (v as Opened).id === "string";

export function noteOpened(store: Store, kind: Opened["kind"], id: string) {
  if (!store.accountId) return;
  // Untracked: a screen opened inside an effect would otherwise re-run it.
  const list = untrack(() => openedRecently(store));
  try {
    localStorage.setItem(key(store), JSON.stringify([{ kind, id }, ...list.filter((o) => !(o.kind === kind && o.id === id))].slice(0, OPENED * 2)));
  } catch { /* storage unavailable */ }
  setVersion((v) => v + 1);
}

// Kept beyond what is shown, since an archived or deleted record drops out.
export function openedRecently(store: Store): Opened[] {
  version();
  try {
    const list: unknown = JSON.parse(localStorage.getItem(key(store)) || "[]");
    return Array.isArray(list) ? list.filter(isOpened) : [];
  } catch { return []; }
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
