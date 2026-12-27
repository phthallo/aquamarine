// Whether an open task covers a record just made in the write box: found here
// by the words of the titles, then asked of the member's model once
// (crates/aquamarine-server/src/routes/ai/near_tasks/made.rs). The record is
// saved before this and stays unless the answer is a sure yes, so nothing that
// goes wrong here is told or tried again.
import { createSignal, type Accessor } from "solid-js";
import type { Landed } from "./screens/landed";
import type { Store } from "./store";
import type { Task } from "./types";
import { CORE, keysFor } from "./collection_keys";
import { notice, sameValue } from "./notify";
import { isLocal } from "./store/shared";
import { notesSealed } from "./suggest_setting";
import { isClosed } from "./task_status";
import { near_open } from "./wasm/aquamarine_wasm.js";

// "taking" while the server may already have taken the record away, and
// "undone" once Undo brought it back.
export type Covered = { id: string; title: string } | "taking" | "undone" | null;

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

// A snoozed task is out of the lists, and the record would go there with it.
function nearTasks(store: Store, title: string, id: string) {
  const mine = ({ assignee_id }: Task) => !assignee_id || assignee_id === store.me?.user.id;
  const open = [...store.tasks.values(), ...[...store.subtasks.values()].flat()].filter((t) => t.id !== id && !isClosed(t) && !t.snoozed_until && mine(t));
  return [...near_open(fold(title), open.map((t) => fold(t.title)).join("\n"))].map((i) => open[i].id);
}

async function eventsSealed(store: Store) {
  const keys = keysFor(store);
  try { await keys.ready(); } catch { return true; }
  return keys.encrypted(CORE, "calendar_events");
}

async function check(store: Store, made: Landed, set: (covered: Covered) => void) {
  const { generation } = store;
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
  change.undo = () => { undone = true; return undoAdd(); };
  const near = nearTasks(store, title, id).filter((t) => !isLocal(t));
  if (!near.length) return;
  const about = event ? { event_id: id } : { task_id: id };
  const { same_as } = await store.api.post<{ same_as: string | null }>("/ai/covers", { ...about, near });
  if (!same_as || store.stale(generation)) return;
  // An edit made meanwhile reaches the server first, which then keeps the record.
  await store.flush();
  const record = now();
  if (undone || !record || store.offline || store.stale(generation)) return;
  set("taking");
  const { task, added = [] } = await store.api.post<{ task: Task | null; added?: (keyof Task)[] }>("/ai/covers", { ...about, same_as });
  if (!task || store.stale(generation)) return;

  const giveBack = async () => {
    const has = store.knownTask(task.id);
    const left = added.filter((k) => has && sameValue(store, k, has[k], task[k]));
    if (left.length) await store.updateTask(task.id, Object.fromEntries(left.map((k) => [k, k === "tags" ? [] : k === "priority" ? 0 : null])));
  };
  store.tasks.delete(id);
  if (store.tasks.has(task.id)) store.tasks.set(task.id, task);
  store.changed();
  // Undone here while the server was taking it.
  if (undone) return giveBack();
  Object.assign(change, {
    text: `Already a task: ${task.title}`, redo: undefined,
    undo: async () => {
      if (event) store.createEvent(made.attrs, undefined, [id]);
      else await store.remakeTask(record as Task);
      await giveBack();
      set("undone");
    }
  });
  set({ id: task.id, title: task.title });
  if (!shownLines.has(made)) notice({ text: change.text, action: { label: "Undo", run: () => void made.undo() } });
  void store.sync();
}
