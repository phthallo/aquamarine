import { createMemo, createResource, createSignal, onCleanup, type Accessor } from "solid-js";
import type { Store } from "../../store";
import type { Nav as FullNav } from "../../screens/shell";
import type { CalendarEvent, Page, Task } from "../../types";
import { useNow, useStore } from "../../solid";
import { attempt, errorText, finishTask, saveWithUndo, skipTask, undoNote } from "../../notify";
import { isClosed } from "../../task_status";
import { ARRIVING_MS, hostFor } from "../../extensions/hosts";
import { isOwn } from "../../extensions/kept_views";
import { openEvent, openRecord } from "../../screens/open_reference";
import { filterClock, filterTasks, ownedTasks, tagNames } from "../task_filters";
import { taskDay } from "../task_day";
import { applyMove, type Patch } from "../task_views";
import { isoDate, noteTitle, workspaceToday } from "../../format";
import { fieldsOf } from "./model.js";
import { filterItems } from "./view_items";
import { OWN_FIELDS } from "./fields";
import type { Part, SavedView, ViewField, ViewItem, ViewSource } from "./types";

// What opening an item takes.
type Nav = Pick<FullNav, "go" | "task" | "page">;

// What a view draws from: the source's fields, its items as the view reads
// them, how to open one, and, for fields a drag between board columns may
// change, how to move an item into a group.
export interface Source {
  name: string;
  fields: ViewField[];
  items: Accessor<ViewItem[]>;
  // The tags its items carry, whatever the view's filter.
  tags: Accessor<string[]>;
  loading: Accessor<boolean>;
  failed?: { error: Accessor<string>; retry: () => void };
  // What an own collection calls its first field, and what it says while it
  // has no records.
  titleLabel?: string | undefined;
  empty?: string | undefined;
  // What to do or what happened, when the collection isn't here.
  missing: (where?: "list") => string | null;
  open(item: ViewItem): void;
  // Field ids a board may move items between.
  movable: ReadonlySet<string>;
  move(item: ViewItem, field: ViewField, key: string): void;
}

// The days an events view reads: the calendar's limit for one request.
export const EVENT_DAYS = 31;

export function sourceName(store: Store, source: ViewSource) {
  if (source.kind === "tasks") return "Tasks";
  if (source.kind === "notes") return "Notes";
  if (source.kind === "events") return "Events";
  const found = hostFor(store)?.collections().find((c) => c.extensionId === source.extension && c.collection === source.collection);
  if (isOwn(source.extension)) return found?.extensionName ?? "Collection";
  return found ? `${found.extensionName}: ${humanize(found.collection)}` : humanize(source.collection);
}

const goneText = (store: Store, extensionId: string, name: string, where = "view") =>
  (isOwn(extensionId) && hostFor(store)?.ownMissing()) || `Turn on the extension that keeps ${name} to see this ${where}.`;

type Properties = Record<string, Record<string, unknown>> | undefined;

// `view` by the fields its collection has now: a field whose type changed is
// a new one in its place. A filter by a checkbox that isn't one any more, or
// that was removed, stays, and the source says so. The saved view stays as it
// is, so it is right again once the field is back.
export function followed(store: Store, view: SavedView): SavedView {
  const { source } = view;
  if (source.kind !== "records" || !isOwn(source.extension)) return view;
  const entry = hostFor(store)?.collections().find((c) => c.extensionId === source.extension);
  const moved = entry?.moved;
  if (!moved || !Object.keys(moved).length) return view;
  const now = (id: string) => (Object.hasOwn(moved, id) ? moved[id] ?? id : id);
  const part = (p: Part): Part => (p.part === "row" ? { ...p, parts: p.parts.map(part) } : p.part === "title" ? p : { ...p, field: now(p.field) });
  const out = { ...view };
  for (const key of ["group", "date", "end", "image", "subtitle", "measure"] as const) if (out[key]) out[key] = now(out[key]);
  if (out.columns) out.columns = out.columns.map(now);
  if (out.sort) out.sort = { ...out.sort, field: now(out.sort.field) };
  const checkbox = (id: string) => (entry.schema.properties as Properties)?.[id]?.type === "boolean";
  if (out.filter) out.filter = Object.fromEntries(Object.entries(out.filter).map(([id, value]) => [checkbox(now(id)) ? now(id) : id, value]));
  if (out.layout) out.layout = { ...out.layout, parts: out.layout.parts.map(part) };
  return out;
}

export function humanize(key: string) {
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

// `from` is the first day an events view reads, the month or week its
// calendar or timeline shows; other views read from today.
export function useSource(store: Store, nav: Nav, view: Accessor<SavedView>, from: Accessor<string | null>): Accessor<Source> {
  const s = useStore(store);
  // Any other change to the view keeps the source, which would read its
  // records again.
  const of = createMemo(() => view().source, undefined, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const kind = () => of().kind;
  const tasks = createMemo(() => (kind() === "tasks" ? taskSource(store, nav, s, view) : null));
  const notes = createMemo(() => (kind() === "notes" ? noteSource(nav, s, view) : null));
  const events = createMemo(() => (kind() === "events" ? eventSource(store, nav, view, from) : null));
  const records = createMemo(() => {
    const v = of();
    return v.kind === "records" ? recordSource(store, nav, s, view, v.extension, v.collection) : null;
  });
  return () => (tasks() || notes() || events() || records())!;
}

const tagsOf = (items: ViewItem[]) => [...new Set(items.flatMap((i) => (i.values.tags as string[] | undefined) ?? []))].sort();
const always = () => false;
const none = () => null;

function taskSource(store: Store, nav: Nav, s: Accessor<Store>, view: Accessor<SavedView>): Source {
  const projects = () => s().projectList.map((p) => ({ value: p.id, label: p.name }));
  const fields = OWN_FIELDS.tasks.map((f): ViewField => (f.id === "project" ? { ...f, get options() { return projects(); } } : f));
  // A change of anything else, as each save of a note is, leaves these the
  // same, so the tasks are not filtered and sorted again.
  const all = createMemo(() => ownedTasks(s(), [...s().tasks.values()] as Task[]).filter((t) => !t.parent_id), undefined,
    { equals: (a, b) => a.length === b.length && a.every((t, i) => t === b[i]) });
  const now = useNow();
  const clock = createMemo(() => filterClock(s(), Math.max(now(), Date.now())), undefined, { equals: (a, b) => a.tz === b.tz && a.weekStart === b.weekStart && Math.abs(a.now! - b.now!) < 30_000 });
  const items = createMemo(() => {
    const { tz } = clock();
    const shown = filterTasks(all(), view().filter, clock());
    // A table with no sort chosen lists by day and time, then as the Tasks
    // list orders them, tasks with no day last. A board or gallery keeps
    // position order, which dragging sets.
    const at = (t: Task) => { const ms = t.scheduled_at ? Date.parse(t.scheduled_at) : NaN; return Number.isNaN(ms) ? "~" : new Date(ms).toISOString(); };
    const ordered = view().kind !== "table" ? shown : shown.map((t) => ({ t, k: `${taskDay(t, tz) ?? "~"} ${at(t)}` }))
      .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : (a.t.position ?? 0) - (b.t.position ?? 0)))
      .map(({ t }) => t);
    return ordered.map((t): ViewItem => ({
      id: t.id,
      title: t.title,
      done: isClosed(t),
      values: {
        title: t.title, status: t.status, priority: String(t.priority || 0), column: String(isClosed(t) ? 3 : t.board_column ?? 0),
        project: t.project_id ?? "", tags: t.tags || [], day: taskDay(t, tz), due_on: t.due_on ?? null, scheduled_at: t.scheduled_at ?? null,
        duration: t.duration_minutes ?? null
      }
    }));
  });
  const live = (id: string) => store.tasks.get(id) as Task | undefined;
  return {
    name: "Tasks",
    fields,
    items,
    tags: () => tagNames([...s().tasks.values()] as Task[]).filter((name) => !s().heldTags.has(name)),
    loading: always,
    missing: none,
    open: (item) => nav.task(item.id),
    movable: new Set(["status", "priority", "column", "project"]),
    move(item, field, key) {
      const task = live(item.id);
      if (!task) return;
      if (field.id === "status") {
        if (key === task.status) return;
        if (key === "done") return void finishTask(store, task.id);
        if (key === "wont_do") return void skipTask(store, task.id);
        // Inbox and planned follow from the task's time, so only a closed task moves.
        if (!isClosed(task)) return;
      }
      const patch: Patch = field.id === "status" ? { board_column: 2 } : field.id === "priority" ? { priority: Number(key) || 0 }
        : field.id === "column" ? { board_column: Number(key) || 0 }
        : { project_id: key || null };
      void attempt(() => saveWithUndo(store, task, patch, (fields) => applyMove(store, live(store.serverId(task.id)) ?? task, fields), `${field.id === "status" ? "Reopened" : "Moved"} ${task.title}`));
    }
  };
}

function noteSource(nav: Nav, s: Accessor<Store>, view: Accessor<SavedView>): Source {
  // Every page that holds a note, by id.
  const folders = createMemo(() => {
    const holds = new Set((s().pageList as Page[]).map((p) => p.parent_id));
    return new Map(([...s().pages.values()] as Page[]).filter((p) => holds.has(p.id) && !p.archived_at).map((p) => [p.id, noteTitle(p)]));
  });
  const fields = OWN_FIELDS.notes.map((f): ViewField => (f.id === "folder" ? { ...f, get options() { return [...folders()].map(([value, label]) => ({ value, label })); } } : f));
  const all = createMemo(() => (s().pageList as Page[])
    .filter((p) => !p.archived_at && !p.template && !/^\d{4}-\d{2}-\d{2}$/.test(p.title))
    .map((p): ViewItem => ({
      id: p.id,
      title: noteTitle(p),
      values: { title: noteTitle(p), folder: p.parent_id && folders().has(p.parent_id) ? p.parent_id : "", tags: p.tags || [], edited: p.edited_at || p.updated_at || null }
    })));
  return {
    name: "Notes", fields, items: createMemo(() => filterItems(all(), view().filter)), tags: () => tagsOf(all()), loading: always, missing: none,
    open: (item) => nav.page(item.id),
    movable: new Set(),
    move() {}
  };
}

function eventSource(store: Store, nav: Nav, view: Accessor<SavedView>, from: Accessor<string | null>): Source {
  const fields = OWN_FIELDS.events;
  const range = () => {
    const first = from() || workspaceToday();
    const d = new Date(`${first}T00:00:00`);
    d.setDate(d.getDate() + EVENT_DAYS - 1);
    return [first, isoDate(d)] as const;
  };
  const [calendar] = createResource(range, ([a, b]) => store.calendar(a, b).catch(() => null));
  const seen = new Map<string, CalendarEvent>();
  const all = createMemo(() => {
    const cal = calendar.latest;
    if (!cal) return [];
    const out: ViewItem[] = [];
    const ids = new Set<string>();
    for (const day of cal.days) for (const e of day.events) {
      const key = `${e.id} ${e.starts_at}`;
      if (ids.has(key) || e.locked) continue;
      ids.add(key);
      seen.set(key, e);
      out.push({ id: key, title: e.title, values: { title: e.title, starts_at: e.starts_at, ends_at: e.ends_at, all_day: !!e.all_day, location: e.location ?? "", tags: e.tags || [] } });
    }
    return out;
  });
  return {
    name: "Events", fields, items: createMemo(() => filterItems(all(), view().tag ? { tag: view().tag! } : undefined)), tags: () => tagsOf(all()), loading: () => calendar.loading, missing: none,
    open: (item) => { const e = seen.get(item.id); if (e) void openEvent(store, nav, e); },
    movable: new Set(),
    move() {}
  };
}

// The server lists 500 records at once (extension_records.rs); a view reads
// at most 5,000.
const RECORD_PAGE = 500;
const RECORD_LIMIT = 5000;

// Reads now running, so that two views of one collection share one.
const reading = new WeakMap<Store, Map<string, ReturnType<typeof readRecords>>>();
export function allRecords(store: Store, extensionId: string, collection: string) {
  const key = [store.generation, store.extensionRecordsVersion, extensionId, collection].join(" ");
  const running = reading.get(store) ?? new Map<string, ReturnType<typeof readRecords>>();
  reading.set(store, running);
  const read = running.get(key) ?? readRecords(store, extensionId, collection).finally(() => running.delete(key));
  running.set(key, read);
  return read;
}

async function readRecords(store: Store, extensionId: string, collection: string) {
  const host = hostFor(store);
  if (!host) return [];
  const out = [];
  for (let offset = 0; offset < RECORD_LIMIT; offset += RECORD_PAGE) {
    const rows = await host.collectionRecords(extensionId, collection, { limit: RECORD_PAGE, offset, whole: true });
    out.push(...rows);
    // More than a page is all of them.
    if (rows.length !== RECORD_PAGE) break;
  }
  return out;
}

// The picture that an image field of an item names.
export function pictures(store: Store, source: Accessor<ViewSource>) {
  return (item: { values: Record<string, unknown> }, field: string) => {
    const src = source();
    const handle = item.values[field];
    if (src.kind !== "records" || typeof handle !== "string" || !handle) return Promise.resolve(null);
    return hostFor(store)?.image(src.extension, handle, 480) ?? Promise.resolve(null);
  };
}

// The fields a collection's records are shown by: its schema's, and the tags.
export function recordFields(entry: { extensionId: string; schema: Record<string, unknown> } | null | undefined): ViewField[] {
  const own = !!entry && isOwn(entry.extensionId);
  const listed = fieldsOf(entry?.schema).filter((f) => f.id !== "tags").map((f): ViewField => (own && (entry.schema.properties as Properties)?.[f.id]?.["x-due"] ? { ...f, due: true } : f));
  return [...listed, { id: "tags", label: "Tags", type: "tags" }];
}

const PEOPLE = "people";
export const isPerson = (value: unknown): value is string => typeof value === "string" && value.startsWith(`${PEOPLE}/`);

// What the people that fields of own collections link to are called. One that
// this device can't look up is unknown, not deleted.
export async function personNames(store: Store, refs: string[]): Promise<Map<string, string>> {
  const host = hostFor(store);
  const nameOf = (data: Record<string, unknown> | undefined) => (typeof data?.name === "string" && data.name.trim() ? data.name : "Unknown person");
  const people = refs.length && host?.running.has(PEOPLE) ? await allRecords(store, PEOPLE, PEOPLE).catch(() => null) : null;
  const known = new Map(people?.map((p) => [`${PEOPLE}/${p.id}`, nameOf(p.data)]));
  return new Map(await Promise.all([...new Set(refs)].map(async (ref): Promise<[string, string]> => {
    if (!people || known.has(ref)) return [ref, known.get(ref) ?? "Unknown person"];
    // Merged into another person, or deleted.
    const one = await host!.record(PEOPLE, PEOPLE, ref.slice(PEOPLE.length + 1)).catch(() => undefined);
    return [ref, one === null ? "Deleted person" : nameOf(one?.data)];
  })));
}

// The end of `name` that means several of `singular`: "books" of "Lent books"
// for "book". Where the name has other words, one is named.
function severalOf(name: string, singular: string) {
  const end = name.split(" ").slice(-singular.split(" ").length).join(" ");
  return end.toLowerCase().startsWith(singular.toLowerCase().slice(0, 3)) ? end : singular;
}

function recordSource(store: Store, nav: Nav, s: Accessor<Store>, view: Accessor<SavedView>, extensionId: string, collection: string): Source {
  const entry = () => (s(), hostFor(store))?.collections().find((c) => c.extensionId === extensionId && c.collection === collection) ?? null;
  const [waited, setWaited] = createSignal(false);
  const waiting = setTimeout(() => setWaited(true), ARRIVING_MS);
  onCleanup(() => clearTimeout(waiting));
  const starting = () => { const h = (s(), hostFor(store)); return !waited() && !entry() && (!h || h.arriving(extensionId)); };
  // Without its field a filter would keep every record, or none.
  const unfiltered = () => {
    const e = entry();
    const id = e && Object.entries(view().filter ?? {}).find(([id, value]) => value && id !== "tag" && !property(id))?.[0];
    if (!id) return null;
    const now = e.moved?.[id];
    const name = now ? property(now)?.title : e.removed?.[id]?.property?.title;
    return `This view filters by ${name ? `“${name}”, which` : "a field that"} ${now ? "has another type now" : "was deleted"}.`;
  };
  const property = (id: string) => (entry()?.schema.properties as Properties)?.[id];
  const fields = createMemo(() => recordFields(entry()));
  // An encrypted collection this device has no key for, or one never read
  // here while offline. What was read before stays.
  const [error, setError] = createSignal("");
  const [rows, { refetch }] = createResource(() => [s().extensionRecordsVersion, entry() != null, !s().offline] as const, async (_, { value }: { value: Awaited<ReturnType<typeof allRecords>> | undefined }) => {
    try {
      const read = await allRecords(store, extensionId, collection);
      setError("");
      return read;
    } catch (e) {
      setError(errorText(e));
      return value ?? [];
    }
  });
  const titleOf = (data: Record<string, unknown>) => {
    const key = entry()?.title;
    const v = (key && data[key]) ?? data.name ?? data.title;
    return typeof v === "string" && v.trim() ? v : "Untitled";
  };
  // A view of an own collection sorts, groups and shows people by name.
  const linked = (data: Record<string, unknown> | undefined) => (isOwn(extensionId) ? Object.entries(data ?? {}).filter(([id, value]) => isPerson(value) && property(id)?.["x-ref"]) : []);
  const refs = createMemo(() => [...new Set((rows.latest ?? []).flatMap((r) => linked(r.data).map(([, value]) => value as string)))].sort(), [], { equals: (a, b) => a.join() === b.join() });
  const [names] = createResource(() => refs().length > 0 && ([refs(), s().extensionRecordsVersion, !!hostFor(store)?.running.has(PEOPLE)] as const), ([wanted]) => personNames(store, wanted));
  const people = (data: Record<string, unknown> | undefined) => Object.fromEntries(linked(data).map(([id, value]) => [id, names.latest?.get(value as string) ?? ""]));
  const all = createMemo(() => (rows.latest ?? []).map((r): ViewItem => ({ id: r.id, title: titleOf(r.data || {}), values: { ...(r.data || {}), ...people(r.data), tags: r.tags || [] } })));
  const listing = () => (isOwn(extensionId) ? entry()?.listing : null);
  return {
    name: sourceName(store, { kind: "records", extension: extensionId, collection }),
    get titleLabel() { return listing() ? fields().find((f) => f.id === "title")?.label : undefined; },
    get empty() { const l = listing(); return l ? `No ${severalOf(l.name, l.singular)} yet` : undefined; },
    get fields() { return fields(); },
    items: createMemo(() => filterItems(all(), view().filter)),
    tags: () => tagsOf(all()),
    loading: () => rows.loading || starting(),
    failed: { error, retry: () => void refetch() },
    missing: (where) => (entry() || starting() ? unfiltered() : goneText(store, extensionId, sourceName(store, { kind: "records", extension: extensionId, collection }), where)),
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
