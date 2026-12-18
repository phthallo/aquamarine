import { createSignal, type JSX } from "solid-js";
import type { Store } from "../store";
import type { AiAction, AutoplanPlacement, Task } from "../types";
import type { Verb } from "../ai_session";
import { ChangeSet } from "~/ui/change-set";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { fmtDay, fmtTime } from "../format";
import { attempt, notice, undoNote } from "../notify";
import { dayOf, validTimezone } from "../zone";
import { addDays, taskDay } from "./task_views";
import { isSnoozed, openBlockers } from "./task_meta";
import { placementEnd } from "../screens/autoplan";
import "../styles/reset_day.css";

// "Reset my day": every overdue task gets a new time today from Autoplan
// (the server's planner, core `plan::free_slot`), or, when today has no
// room left, tomorrow as its date. The changes come as one set: accept
// all, the ticked ones or none, and undo them together.

const MINUTE = 60_000;

// The fields a reset may change.
type Moved = Pick<Task, "scheduled_at" | "duration_minutes" | "due_on">;

interface Change { task: Task; patch: Partial<Moved>; before: Partial<Moved>; at?: AutoplanPlacement }

// Tasks a reset leaves alone: snoozed ones and ones waiting on a task that
// is not done yet.
function resetSkips(task: Task, find: (id: string) => Task | undefined, now: number) {
  return isSnoozed(task, now) || openBlockers(task, find).length > 0;
}

// Open top-level tasks on a day before today, and today's blocks that
// ended before `now` without being done.
function overdueTasks(tasks: Task[], today: string, now: number, tz?: string, defaultMinutes = 30) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return tasks.filter((t) => {
    if (t.status === "done" || t.parent_id != null || resetSkips(t, (id) => byId.get(id), now)) return false;
    const day = taskDay(t, tz);
    if (day != null && day < today) return true;
    if (!t.scheduled_at || day !== today) return false;
    return Date.parse(t.scheduled_at) + (t.duration_minutes || defaultMinutes) * MINUTE <= now;
  });
}

// What the reset would do with `overdue`: Autoplan's place for each one it
// fits today, else tomorrow as its date with no time. A due date before
// today moves to today too, or the task would still count as overdue.
function resetChanges(overdue: Task[], placements: AutoplanPlacement[], today: string, tomorrow: string): Change[] {
  const at = new Map(placements.map((p) => [p.id, p]));
  return overdue.map((task) => {
    const p = at.get(task.id);
    const patch: Partial<Moved> = p
      ? { scheduled_at: p.scheduled_at, duration_minutes: p.duration_minutes, ...(task.due_on && task.due_on < today && { due_on: today }) }
      : { due_on: tomorrow, scheduled_at: null };
    const before = Object.fromEntries(Object.keys(patch).map((k) => [k, task[k as keyof Moved] ?? null])) as Partial<Moved>;
    return { task, patch, before, ...(p && { at: p }) };
  });
}

// A change as a row of the set, in the shape the AI's changes have.
function row(change: Change, summary: string): AiAction {
  return {
    id: change.task.id, tool: "tasks_update", summary, arguments: change.patch, status: "proposed", error: null,
    remote: false, server: null, undoable: true, client: null, created_at: new Date().toISOString()
  };
}

const plural = (n: number, noun: string) => `${n} ${n === 1 ? noun : `${noun}s`}`;

export async function resetDaySheet(store: Store) {
  const tz = validTimezone(store.pref("timezone"));
  const now = Date.now();
  const today = store.today?.date ?? dayOf(new Date(now), tz);
  const tomorrow = addDays(today, 1);
  const overdue = overdueTasks([...store.tasks.values()], today, now, tz, Number(store.pref("default_task_minutes")) || 30);
  if (!overdue.length) { notice({ text: "Nothing is overdue." }); return; }
  let placements: AutoplanPlacement[];
  try {
    placements = (await store.autoplanPreview(today, today, overdue.map((t) => t.id), { replan: true })).placements;
  } catch (e) {
    notice({ kind: "failed", text: (e as Error)?.message || "Couldn't plan the day. Try again." });
    return;
  }
  const changes = resetChanges(overdue, placements, today, tomorrow);
  const time = (p: AutoplanPlacement) => `${fmtTime(p.scheduled_at, store.timeFormat, tz)} – ${fmtTime(placementEnd(p), store.timeFormat, tz)}`;
  const was = (t: Task) => { const day = taskDay(t, tz); return day ? `was ${fmtDay(day, today)}` : ""; };
  const label = (c: Change) => (c.at ? `Plan “${c.task.title}” at ${time(c.at)}` : `Move “${c.task.title}” to tomorrow`);

  await openDialog((close) => {
    const [actions, setActions] = createSignal(changes.map((c) => row(c, label(c))));
    const [busy, setBusy] = createSignal(false);
    const byId = new Map(changes.map((c) => [c.task.id, c]));
    const mark = (ids: Set<string>, status: AiAction["status"]) => setActions((list) => list.map((a) => (ids.has(a.id) ? { ...a, status } : a)));
    const write = async (ids: string[], side: "patch" | "before") => { for (const id of ids) { const c = byId.get(id)!; await store.updateTask(id, c[side]); } };

    const decide = async (picked: AiAction[], verb: Verb) => {
      const ids = picked.map((a) => a.id);
      if (verb === "reject") { close(); return; }
      setBusy(true);
      const ok = await attempt(() => write(ids, verb === "apply" ? "patch" : "before"));
      setBusy(false);
      if (!ok) return;
      mark(new Set(ids), verb === "apply" ? "applied" : "undone");
      if (verb !== "apply") return;
      undoNote(
        `Rescheduled ${plural(ids.length, "overdue task")}`,
        async () => { await write(ids, "before"); mark(new Set(ids), "undone"); },
        async () => { await write(ids, "patch"); mark(new Set(ids), "applied"); }
      );
      close();
    };
    const item = (action: AiAction, tick: JSX.Element | null) => {
      const c = byId.get(action.id)!;
      return (
        <li>
          <label class="plan-row" classList={{ dropped: action.status === "undone" }}>
            {tick}
            <span class="t">{c.at ? time(c.at) : "Tomorrow"}</span>
            <span class="n">{c.task.title || "Untitled"}</span>
            <span class="due">{was(c.task)}</span>
          </label>
        </li>
      );
    };
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent class="autoplan-sheet reset-day">
          <DialogTitle>Reset my day</DialogTitle>
          <ChangeSet label={`Move ${plural(changes.length, "overdue task")}`} actions={actions()} item={item} decide={decide} busy={busy()} inDialog />
        </DialogContent>
      </Dialog>
    );
  });
}
