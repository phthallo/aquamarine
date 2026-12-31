// What only a change to one of a task's several times, and the calendar's
// blocks of them, need. Apart from task_times.ts, which loads at startup.
import type { Api } from "./api";
import type { Store } from "./store";
import type { Task, TaskTime } from "./types";
import { fmtDay } from "./format";
import { todayOf } from "./needs";
import { attempt, EditedSince, finishTask, undoable, undoNote, type Step } from "./notify";
import { isClosed } from "./task_status";
import { byStart, dayAt, doneLabel, holding, laterTime, plus, timeId, times } from "./task_times";

// The most times one task has (routes/tasks/times.rs).
export const TIME_LIMIT = 50;

// ", 1 of 2" for one of several times.
export function placeIn(t: Task) {
  const all = times(t);
  return all.length > 1 ? `, ${all.findIndex((x) => x.id === timeId(t)) + 1} of ${all.length}` : "";
}

// The id for a new start of the task: the next time's, or without one an id
// that none of its other times has.
const startId = (t: Task) => (!t.scheduled_at && t.other_times?.some((x) => x.id === t.id) ? crypto.randomUUID() : timeId(t));

// The task with its time `id` changed, added (`add`), or removed (no `set`),
// with the time in `scheduled_at` that the server will put there.
export function withTime(t: Task, id: string, set: Partial<TaskTime> | null, add = false): Task {
  const change = (x: TaskTime) => {
    const next = { ...x, ...set };
    return { ...next, ends_at: plus(next.starts_at, next.minutes || (Date.parse(x.ends_at) - Date.parse(x.starts_at)) / 60_000 || 30) };
  };
  let all = times(t);
  if (!set) all = all.filter((x) => x.id !== id);
  else if (add && !all.some((x) => x.id === id)) all.push(change({ id, starts_at: set.starts_at!, ends_at: set.starts_at!, minutes: null, done: false }));
  else all = all.map((x) => (x.id === id ? change(x) : x));
  all = [...all].sort(byStart);
  const open = all.filter((x) => !x.done);
  const next = open.find((x) => Date.parse(x.ends_at) > Date.now()) ?? open.at(-1);
  const task = next ? holding(t, next, all) : { ...t, time_id: null, scheduled_at: null, scheduled_end: null, other_times: all };
  return isClosed(t) && set?.done !== false ? task : { ...task, status: next ? "planned" : "inbox", completed_at: null };
}

// Store.updateTask with a new start or length for the time `time` of a task
// that has several.
export async function updateTime(store: Store, known: Task, time = startId(known), { scheduled_at: start, duration_minutes: minutes, ...rest }: Partial<Task>, editedNotes?: string, whenRefused?: () => void) {
  const set = start === null ? null : { ...(start && { starts_at: start }), ...(minutes !== undefined && { minutes }) };
  // An Undo brings back a time that was removed.
  const add = !!start && !times(known).some((x) => x.id === time);
  const task = await store.changeTime(known.id, time, set, add);
  return Object.keys(rest).length ? store.updateTask(known.id, rest, editedNotes, whenRefused) : task;
}

// One of a task's times on the server: added, changed, or without `set` removed.
export function sendTime(api: Api, id: string, time: string, set: Partial<TaskTime> | null, add?: boolean) {
  const path = `/tasks/${id}/times`;
  return add ? api.post<Task>(path, { ...set, id: time }) : set ? api.patch<Task>(`${path}/${time}`, set) : api.delete<Task>(`${path}/${time}`);
}

// Done on one time of a task: while a later one remains it ticks that time, and
// the task stays open. `task`: the task with the time in `scheduled_at`
// (timesOf). `minutes`: the length that time took.
export function finishTime(store: Store, task: Task, minutes?: number): Promise<boolean> {
  if (!laterTime(task)) return finishTask(store, task.id);
  const time = timeId(task), today = todayOf(store);
  const day = dayAt(task.scheduled_at!, store.timezone);
  const text = day === today ? doneLabel(task, store.timezone) : `Done for ${fmtDay(day, today)}`;
  const set = (done: boolean, length = task.duration_minutes) =>
    store.changeTime(store.serverId(task.id), store.serverId(time), { done, ...(minutes && { minutes: length }) });
  return attempt(async () => {
    await set(true, minutes);
    undoNote(text, () => set(false), () => set(true, minutes));
  });
}

// Unticks a time that was done, or opens a finished task again.
export const reopenTime = (store: Store, task: Task) => attempt(async () => {
  const known = store.tasks.get(task.id);
  if (!known || isClosed(known)) await store.reopenTask(task.id);
  if (known?.other_times?.some((t) => t.done && t.id === timeId(task))) await store.changeTime(task.id, timeId(task), { done: false });
});

// Gives a task made again from a deleted one the other times that it had.
export async function remakeTimes(store: Store, from: Task, id: string) {
  for (const { starts_at, minutes, done } of from.other_times!) await store.changeTime(id, crypto.randomUUID(), { starts_at, minutes, done }, true);
}

// `undoable` for a new start or length of the time that `task` holds. Undo is
// of that time also once another is the next one, and brings it back when the
// change removed it.
export async function undoableTime(store: Store, task: Task, patch: Partial<Task>, save: (fields: Partial<Task>) => unknown): Promise<Step> {
  // The length of a task without a next time is no time's.
  if (!task.scheduled_at && !patch.scheduled_at) return undoable(store, { ...task, other_times: [] }, patch, save);
  const { scheduled_at = task.scheduled_at ?? null, duration_minutes = task.duration_minutes ?? null, ...rest } = patch;
  const others = Object.keys(rest).length ? await undoable(store, task, rest, save) : null;
  const time_id = startId(task);
  const same = (at: string | null | undefined, minutes: number | null | undefined) => {
    const known = store.knownTask(store.serverId(task.id));
    const now = known && times(known).find((x) => x.id === store.serverId(time_id));
    return !!known && (now ? !!at && Date.parse(now.starts_at) === Date.parse(at) && now.minutes === (minutes ?? null) : !at);
  };
  const write = (at: string | null | undefined, minutes: number | null | undefined) => save(at ? { scheduled_at: at, duration_minutes: minutes ?? null, time_id } : { scheduled_at: null, time_id });
  const was = [task.scheduled_at, task.duration_minutes] as const, now = [scheduled_at, duration_minutes] as const;
  await write(...now);
  return {
    async undo() {
      if (!same(...now)) throw new EditedSince("undo");
      await others?.undo();
      await write(...was);
    },
    async redo() {
      if (!same(...was)) throw new EditedSince("redo");
      await others?.redo();
      await write(...now);
    }
  };
}
