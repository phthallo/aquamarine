import { createSignal, untrack } from "solid-js";
import type { Store } from "./store";
import { isNoteOrCanvas } from "./page_kind";
import type { Page, Task } from "./types";

// The notes and tasks opened on this device and the searches made on it,
// newest first, which Search and the palette offer before anything is typed.
// Kept per server and workspace, and never sent.

export type Opened = { kind: "page" | "task"; id: string };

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
  !!v && typeof v === "object" && ((v as Opened).kind === "page" || (v as Opened).kind === "task") && typeof (v as Opened).id === "string";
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

// The notes and tasks opened lately that are still there: archived and
// deleted ones drop out.
export function recentRecords(store: Store) {
  const rows: ({ kind: "page"; page: Page } | { kind: "task"; task: Task })[] = [];
  for (const o of openedRecently(store)) {
    if (o.kind === "page") {
      const page = store.pages.get(o.id);
      if (page && !page.archived_at && isNoteOrCanvas(page)) rows.push({ kind: "page", page });
    } else {
      const task = store.tasks.get(o.id);
      if (task) rows.push({ kind: "task", task });
    }
    if (rows.length === OPENED) break;
  }
  return rows;
}
