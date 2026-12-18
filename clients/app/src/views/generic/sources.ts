import { createMemo, createResource, type Accessor } from "solid-js";
import type { Store } from "../../store";
import type { Nav } from "../../screens/shell";
import type { CalendarEvent, Page, Task } from "../../types";
import { useStore } from "../../solid";
import { attempt, finishTask, undoNote } from "../../notify";
import { hostFor } from "../../extensions/hosts";
import { openEvent, openRecord } from "../../screens/open_reference";
import { filterTasks, ownedTasks } from "../task_filters";
import { planMove, taskDay, type Patch } from "../task_views";
import { isoDate, noteTitle } from "../../format";
import { fieldsOf } from "./model.js";
import type { SavedView, ViewField, ViewItem, ViewSource } from "./types";

// What a view draws from: the source's fields, its items as the view reads
// them, how to open one, and, for fields a drag between board columns may
// change, how to move an item into a group.
export interface Source {
  name: string;
  fields: ViewField[];
  items: Accessor<ViewItem[]>;
  loading: Accessor<boolean>;
  // Null when the extension that owns the collection isn't running.
  missing: Accessor<string | null>;
  open(item: ViewItem): void;
  // Field ids a board may move items between.
  movable: ReadonlySet<string>;
  move(item: ViewItem, field: ViewField, key: string): void;
}

const TASK_STATUS = [{ value: "inbox", label: "Unscheduled" }, { value: "planned", label: "Planned" }, { value: "done", label: "Done" }];
const PRIORITY = [{ value: "0", label: "None" }, { value: "1", label: "Low" }, { value: "2", label: "Medium" }, { value: "3", label: "High" }];
const COLUMNS = ["Backlog", "Next", "Doing", "Done"].map((label, i) => ({ value: String(i), label }));

// The days an events view reads: the calendar's limit for one request.
const EVENT_DAYS = 31;

export function sourceName(store: Store, source: ViewSource) {
  if (source.kind === "tasks") return "Tasks";
  if (source.kind === "notes") return "Notes";
  if (source.kind === "events") return "Events";
  const found = hostFor(store)?.collections().find((c) => c.extensionId === source.extension && c.collection === source.collection);
  return found ? `${found.extensionName}: ${humanize(found.collection)}` : humanize(source.collection);
}

function humanize(key: string) {
  const text = key.replace(/[_-]+/g, " ").trim();
  return text ? text[0].toUpperCase() + text.slice(1) : key;
}

// Every source a new view can show: the app's own and each collection of
// a running extension.
export function sourceChoices(store: Store): { source: ViewSource; name: string }[] {
  const own: ViewSource[] = [{ kind: "tasks" }, { kind: "notes" }, { kind: "events" }];
  const records: ViewSource[] = (hostFor(store)?.collections() ?? []).map((c) => ({ kind: "records", extension: c.extensionId, collection: c.collection }));
  return [...own, ...records].map((source) => ({ source, name: sourceName(store, source) }));
}

export const sameSource = (a: ViewSource, b: ViewSource) =>
  a.kind === b.kind && (a.kind !== "records" || (b.kind === "records" && a.extension === b.extension && a.collection === b.collection));

// `from` is the first day an events view reads, the month or week its
// calendar or timeline shows; other views read from today.
export function useSource(store: Store, nav: Nav, view: Accessor<SavedView>, from: Accessor<string | null>): Accessor<Source> {
  const s = useStore(store);
  const kind = () => view().source.kind;
  const tasks = createMemo(() => (kind() === "tasks" ? taskSource(store, nav, s, view) : null));
  const notes = createMemo(() => (kind() === "notes" ? noteSource(nav, s) : null));
  const events = createMemo(() => (kind() === "events" ? eventSource(store, nav, view, from) : null));
  const records = createMemo(() => {
    const v = view().source;
    return v.kind === "records" ? recordSource(store, nav, s, v.extension, v.collection) : null;
  });
  return () => (tasks() || notes() || events() || records())!;
}

const always = () => false;
const none = () => null;

function taskSource(store: Store, nav: Nav, s: Accessor<Store>, view: Accessor<SavedView>): Source {
  const projects = () => s().projectList.map((p) => ({ value: p.id, label: p.name }));
  const fields: ViewField[] = [
    { id: "title", label: "Title", type: "text" },
    { id: "status", label: "Status", type: "choice", options: TASK_STATUS },
    { id: "priority", label: "Priority", type: "choice", options: PRIORITY },
    { id: "column", label: "Board column", type: "choice", options: COLUMNS },
    { id: "project", label: "Project", type: "choice", get options() { return projects(); } } as ViewField,
    { id: "tags", label: "Tags", type: "tags" },
    { id: "day", label: "Day", type: "date" },
    { id: "due_on", label: "Due", type: "date" },
    { id: "scheduled_at", label: "Scheduled", type: "datetime" },
    { id: "duration", label: "Minutes", type: "number" }
  ];
  const items = createMemo(() => {
    const tz = s().pref("timezone");
    const all = ownedTasks(s(), [...s().tasks.values()] as Task[]).filter((t) => !t.parent_id);
    return filterTasks(all, view().filter, tz).map((t): ViewItem => ({
      id: t.id,
      title: t.title,
      done: t.status === "done",
      values: {
        title: t.title, status: t.status, priority: String(t.priority || 0), column: String(t.status === "done" ? 3 : t.board_column ?? 0),
        project: t.project_id ?? "", tags: t.tags || [], day: taskDay(t, tz), due_on: t.due_on ?? null, scheduled_at: t.scheduled_at ?? null,
        duration: t.duration_minutes ?? null
      }
    }));
  });
  const apply = async (task: Task, patch: Patch) => {
    for (const step of planMove(task, patch)) {
      if (step[0] === "complete") await store.completeTask(task.id);
      else if (step[0] === "reopen") await store.reopenTask(task.id);
      else await store.updateTask(task.id, step[1]);
    }
  };
  const live = (id: string) => store.tasks.get(id) as Task | undefined;
  return {
    name: "Tasks",
    fields,
    items,
    loading: always,
    missing: none,
    open: (item) => nav.task(item.id),
    movable: new Set(["status", "priority", "column", "project"]),
    move(item, field, key) {
      const task = live(item.id);
      if (!task) return;
      if (field.id === "status") {
        if ((key === "done") === (task.status === "done")) return;
        if (key === "done") return void finishTask(store, task.id);
        return void attempt(async () => {
          await store.reopenTask(task.id);
          undoNote(`Reopened ${task.title}`, () => finishTask(store, task.id));
        });
      }
      const patch: Patch = field.id === "priority" ? { priority: Number(key) || 0 }
        : field.id === "column" ? { board_column: Number(key) || 0 }
        : { project_id: key || null };
      const before = Object.fromEntries(Object.keys(patch).map((k) => [k, task[k as keyof Task] ?? null])) as Patch;
      void attempt(async () => {
        await apply(task, patch);
        undoNote(`Moved ${task.title}`, () => apply(live(task.id) ?? task, field.id === "column" && task.status === "done" ? { board_column: 3 } : before), () => apply(live(task.id) ?? task, patch));
      });
    }
  };
}

function noteSource(nav: Nav, s: Accessor<Store>): Source {
  const folders = () => (s().pageList as Page[]).filter((p) => (s().pageList as Page[]).some((c) => c.parent_id === p.id)).map((p) => ({ value: p.id, label: noteTitle(p) }));
  const fields: ViewField[] = [
    { id: "title", label: "Title", type: "text" },
    { id: "folder", label: "Folder", type: "choice", get options() { return folders(); } } as ViewField,
    { id: "tags", label: "Tags", type: "tags" },
    { id: "edited", label: "Edited", type: "datetime" }
  ];
  const items = createMemo(() => (s().pageList as Page[])
    .filter((p) => !p.archived_at && !p.template && !/^\d{4}-\d{2}-\d{2}$/.test(p.title))
    .map((p): ViewItem => ({
      id: p.id,
      title: noteTitle(p),
      values: { title: noteTitle(p), folder: p.parent_id ?? "", tags: p.tags || [], edited: p.edited_at || p.updated_at || null }
    })));
  return {
    name: "Notes", fields, items, loading: always, missing: none,
    open: (item) => nav.page(item.id),
    movable: new Set(),
    move() {}
  };
}

function eventSource(store: Store, nav: Nav, view: Accessor<SavedView>, from: Accessor<string | null>): Source {
  const fields: ViewField[] = [
    { id: "title", label: "Title", type: "text" },
    { id: "starts_at", label: "Starts", type: "datetime" },
    { id: "ends_at", label: "Ends", type: "datetime" },
    { id: "all_day", label: "All day", type: "boolean" },
    { id: "location", label: "Location", type: "text" },
    { id: "tags", label: "Tags", type: "tags" }
  ];
  const range = () => {
    const first = from() || isoDate(new Date());
    const d = new Date(`${first}T00:00:00`);
    d.setDate(d.getDate() + EVENT_DAYS - 1);
    return [first, isoDate(d)] as const;
  };
  const [calendar] = createResource(range, ([a, b]) => store.calendar(a, b).catch(() => null));
  const seen = new Map<string, CalendarEvent>();
  const items = createMemo(() => {
    const cal = calendar.latest;
    if (!cal) return [];
    const tag = view().tag || "";
    const out: ViewItem[] = [];
    const ids = new Set<string>();
    for (const day of cal.days) for (const e of day.events) {
      const key = `${e.id} ${e.starts_at}`;
      if (ids.has(key) || e.locked || (tag && !(e.tags || []).includes(tag))) continue;
      ids.add(key);
      seen.set(key, e);
      out.push({ id: key, title: e.title, values: { title: e.title, starts_at: e.starts_at, ends_at: e.ends_at, all_day: !!e.all_day, location: e.location ?? "", tags: e.tags || [] } });
    }
    return out;
  });
  return {
    name: "Events", fields, items, loading: () => calendar.loading, missing: none,
    open: (item) => { const e = seen.get(item.id); if (e) void openEvent(store, nav, e); },
    movable: new Set(),
    move() {}
  };
}

// The server lists 500 records at once (extension_records.rs); a view reads
// at most 5,000.
const RECORD_PAGE = 500;
const RECORD_LIMIT = 5000;

async function allRecords(store: Store, extensionId: string, collection: string) {
  const host = hostFor(store);
  if (!host) return [];
  const out = [];
  for (let offset = 0; offset < RECORD_LIMIT; offset += RECORD_PAGE) {
    const rows = await host.collectionRecords(extensionId, collection, { limit: RECORD_PAGE, offset });
    out.push(...rows);
    if (rows.length < RECORD_PAGE) break;
  }
  return out;
}

function recordSource(store: Store, nav: Nav, s: Accessor<Store>, extensionId: string, collection: string): Source {
  const entry = () => hostFor(store)?.collections().find((c) => c.extensionId === extensionId && c.collection === collection) ?? null;
  const fields = createMemo(() => {
    const e = entry();
    const own = e ? fieldsOf(e.schema) : [];
    return [...own.filter((f) => f.id !== "tags"), { id: "tags", label: "Tags", type: "tags" } as ViewField];
  });
  const [rows] = createResource(() => [s().extensionRecordsVersion, entry() != null] as const, () => allRecords(store, extensionId, collection));
  const titleOf = (data: Record<string, unknown>) => {
    const key = entry()?.title;
    const v = (key && data[key]) ?? data.name ?? data.title;
    return typeof v === "string" && v.trim() ? v : "Untitled";
  };
  const items = createMemo(() => (rows.latest ?? []).map((r): ViewItem => ({ id: r.id, title: titleOf(r.data || {}), values: { ...(r.data || {}), tags: r.tags || [] } })));
  return {
    name: sourceName(store, { kind: "records", extension: extensionId, collection }),
    get fields() { return fields(); },
    items,
    loading: () => rows.loading,
    missing: () => (entry() ? null : sourceName(store, { kind: "records", extension: extensionId, collection })),
    open: (item) => openRecord(store, nav, extensionId, item.id),
    get movable() { return new Set(fields().filter((f) => f.type === "choice" || f.type === "boolean").map((f) => f.id)); },
    move(item, field, key) {
      const before = item.values[field.id] ?? null;
      const value = field.type === "boolean" ? key === "true" : key || null;
      const set = (v: unknown) => hostFor(store)!.updateRecord(extensionId, collection, item.id, { [field.id]: v });
      void attempt(async () => {
        await set(value);
        undoNote(`Moved ${item.title}`, () => set(before), () => set(value));
      });
    }
  };
}
