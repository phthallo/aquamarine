// Whether an open task covers a record just made in the write box: found here
// by the words of the titles, then asked of the member's model once
// (crates/aquamarine-server/src/routes/ai/near_tasks/made.rs). The record is
// saved before this and stays unless the answer is a sure yes, so nothing that
// goes wrong before the request that takes it is told or tried again.
import { createSignal, type Accessor } from "solid-js";
import type { Landed } from "./screens/landed";
import type { Store } from "./store";
import type { CalendarEvent, Task } from "./types";
import { ApiError } from "./api";
import { CORE, keysFor } from "./collection_keys";
import { notice, sameValue } from "./notify";
import { openedRecently } from "./recent";
import { isLocal } from "./store/shared";
import { notesSealed } from "./suggest_setting";
import { isClosed } from "./task_status";
import { near_open } from "./wasm/aquamarine_wasm.js";
import { dayOf } from "./zone";

// "taking" while the server may already have taken the record away, and
// "closed" once the line has nothing to say: Undo brought the record back, or
// the server can't be asked whether it is still there.
export type Covered = { id: string; title: string } | "taking" | "closed" | null;

// Each record made, with what covers it. Its line can go from one tray to another.
const asked = new WeakMap<Landed, Accessor<Covered>>();
// The records whose line is on screen.
export const shownLines = new Set<Landed>();

export function coveredBy(store: Store, made: Landed): Accessor<Covered> {
  let covered = asked.get(made);
  if (!covered) {
    const [now, set] = createSignal<Covered>(null);
    asked.set(made, covered = now);
    void check(store, made, set).catch(() => {}).finally(() => set((c) => (c === "taking" ? null : c)));
  }
  return covered;
}

// One line, in lower case and without accents, as the server compares titles.
const fold = (title: string) => title.normalize("NFD").replace(/\p{M}/gu, "").replaceAll("\n", " ").toLowerCase();

// A snoozed task and one in an archived project are out of the lists, and the
// record would go there with it.
function nearTasks(store: Store, title: string, id: string) {
  const mine = ({ assignee_id }: Task) => !assignee_id || assignee_id === store.me?.user.id;
  const open = [...store.tasks.values(), ...[...store.subtasks.values()].flat()].filter((t) => t.id !== id && !isClosed(t) && !t.snoozed_until && !store.projects.get(t.project_id ?? "")?.archived_at && mine(t));
  return [...near_open(fold(title), open.map((t) => fold(t.title)).join("\n"))].map((i) => open[i].id);
}

async function eventsSealed(store: Store) {
  const keys = keysFor(store);
  try { await keys.ready(); } catch { return true; }
  return keys.encrypted(CORE, "calendar_events");
}

// An editor saves only at its end, and what is typed in it is nowhere else.
const editing = () => !!document.querySelector(".task-editor, .event-editor");

const until = (store: Store, done: () => boolean) => new Promise<void>((go) => {
  const stop = store.subscribe(() => { if (done()) { stop(); go(); } });
});

const gone = (e: unknown) => e instanceof ApiError && [404, 410].includes(e.status);

// What the server gives an open task for this record.
function givenBy(store: Store, made: Task | CalendarEvent): Partial<Task> {
  if (!("starts_at" in made)) return made;
  const { starts_at, ends_at, tags = [] } = made;
  if (made.all_day) return { due_on: dayOf(new Date(starts_at), store.timezone), tags };
  return { scheduled_at: starts_at, duration_minutes: (Date.parse(ends_at) - Date.parse(starts_at)) / 60000, reminder_minutes: Number(made.reminder ?? store.pref("event_reminder")), tags };
}
const GIVEN = ["due_on", "scheduled_at", "duration_minutes", "reminder_minutes", "priority", "project_id", "tags"] as const;

// The open task as it is once the record went, and which fields it got.
type Taken = { task: Task; added: (keyof Task)[] };

async function check(store: Store, made: Landed, set: (covered: Covered) => void) {
  const { generation } = store;
  if (made.kind === "events") return;
  const event = made.kind === "event";
  if (!store.aiEnabled || store.offline || (!event && made.ids.length > 1)) return;
  const local = event ? made.id : made.ids[0];
  const now = () => (event ? store.eventNow(store.serverId(local)) : store.knownTask(store.serverId(local)));
  const title = now()?.title;
  if (!title || !nearTasks(store, title, local).length) return;
  if ((await notesSealed(store)) || (event && (await eventsSealed(store))) || !(await store.api.aiSettings()).ready) return;
  await store.flush();
  const id = store.serverId(local);
  if (store.stale(generation) || isLocal(id)) return;

  const { change } = made.undo;
  const undoAdd = change.undo;
  let undone = false;
  let answer: Promise<Taken | null> | undefined;
  change.undo = async () => {
    undone = true;
    // Until it is known what the server did, this can't say that it is undone.
    try { await answer; } catch (e) { undone = false; throw e; }
    return undoAdd();
  };
  const near = nearTasks(store, title, id).filter((t) => !isLocal(t));
  if (!near.length) return;
  const about = event ? { event_id: id } : { task_id: id };
  const { same_as } = await store.api.post<{ same_as: string | null }>("/ai/covers", { ...about, near });
  if (!same_as || store.stale(generation)) return;
  // An edit made meanwhile reaches the server first, which then keeps the record.
  await store.flush();
  const record = now();
  const before = store.knownTask(same_as);
  // A write that names the record can still wait to be sent.
  const unsent = JSON.stringify(store.outbox);
  // Not every way to a record notes that it was opened.
  const opened = editing() || openedRecently(store).some((o) => o.id === id || o.id === local);
  if (undone || !record || !before || store.offline || store.stale(generation) || opened || unsent.includes(id) || unsent.includes(local)) return;

  // Whether the record went, when the answer to the request that takes it was
  // lost. Null when it is still there.
  const ask = async (): Promise<Taken | null> => {
    try {
      await (event ? store.api.event(id) : store.api.task(id));
      return null;
    } catch (e) { if (!gone(e)) throw e; }
    const { subtasks: _, ...task } = await store.api.task(same_as).catch((e) => { if (gone(e)) return { ...before, subtasks: [] }; throw e; });
    const given = givenBy(store, record);
    return { task, added: GIVEN.filter((k) => sameValue(store, k, before[k], null) && !sameValue(store, k, task[k], null) && sameValue(store, k, task[k], given[k])) };
  };
  // The server refuses what is written in the record from here on once it is gone.
  const written: Partial<Task & CalendarEvent> = {};
  const stop = store.subscribe(() => {
    for (const e of store.outbox) {
      if ((e.kind === "task.update" || e.kind === "event.update") && e.id === id) Object.assign(written, e.attrs);
      else if (e.kind === "task.complete" && e.id === id) written.status = "done";
    }
  });
  set("taking");
  answer = store.api.post<{ task: Task | null; added?: (keyof Task)[] }>("/ai/covers", { ...about, same_as })
    .then(({ task, added = [] }) => task && { task, added }, ask);
  let taken: Taken | null;
  try {
    for (;;) {
      try { taken = await answer; break; } catch {
        set("closed");
        const at = store.syncedAt;
        await until(store, () => store.syncedAt !== at);
        if (store.stale(generation)) return;
        answer = ask();
      }
    }
    if (taken && editing()) await until(store, () => !editing());
  } finally { stop(); }
  if (!taken || store.stale(generation)) return;
  const { task, added } = taken;

  const giveBack = async () => {
    const has = store.knownTask(task.id);
    const back: Partial<Task> = Object.fromEntries(added.filter((k) => has && sameValue(store, k, has[k], task[k])).map((k) => [k, k === "tags" ? [] : k === "priority" ? 0 : null]));
    // It follows a length that is set, not one that is cleared.
    if ("duration_minutes" in back) back.estimated_minutes = before.estimated_minutes ?? null;
    if (Object.keys(back).length) await store.updateTask(task.id, back);
  };
  if (store.tasks.has(task.id)) store.tasks.set(task.id, task);
  // Undone here while the server was taking it, which deletes the record too.
  const edited = Object.keys(written).length > 0;
  if (undone && !edited) return giveBack();
  store.tasks.delete(id);
  store.changed();
  const bringBack = async () => {
    if (event) store.createEvent({ ...made.attrs, ...written }, undefined, [id]);
    else await store.remakeTask({ ...record as Task, ...written });
    await giveBack();
    set("closed");
  };
  Object.assign(change, { text: `Already a task: ${task.title}`, redo: undefined, undo: bringBack });
  if (edited) {
    if (!(await made.undo())) await bringBack();
    return;
  }
  set({ id: task.id, title: task.title });
  if (!shownLines.has(made)) notice({ text: change.text, action: { label: "Undo", run: () => void made.undo() } });
  void store.sync();
}
