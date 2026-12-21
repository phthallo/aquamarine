import { createSignal } from "solid-js";
import type { FocusSession, Project, Task } from "../types";
import { dayLabel, fmtDay, fmtMinutes, fmtTime } from "../format";
import { dayOf } from "../zone";
import { wasmLoaded } from "../wasm";
import { isClosed } from "../task_status";
import { task_bias, task_estimate } from "../wasm/aquamarine_wasm.js";

// Whether the task is snoozed at `now`: it stays off Today and the task
// lists until then.
export function isSnoozed(task: Task, now = Date.now()) {
  const until = task.snoozed_until ? Date.parse(task.snoozed_until) : NaN;
  return until > now;
}

// The open tasks among the ones `task` waits for, in its order. A blocker
// that is closed, or that this device doesn't have, doesn't block.
export function openBlockers(task: Task, find: (id: string) => Task | undefined) {
  return (task.blocked_by || []).map(find).filter((t): t is Task => !!t && !isClosed(t));
}

// The records AI work is on now, by id, with the writer's name: filled by
// working.ts while Today or the Working now widget shows.
export const [workingOn, setWorkingOn] = createSignal<ReadonlyMap<string, string>>(new Map());

// "AI is on it" for a task or note a run is working on; null otherwise.
export function workingMeta(id: string): string | null {
  const writer = workingOn().get(id);
  return writer ? `${writer} is on it` : null;
}

// How many done tasks an estimate looks through, as the server's autoplan.
const ESTIMATE_PAST = 500;

// The done tasks an estimate reads, newest first, with what each took as
// whole minutes (NaN for none), in the columns aquamarine-wasm takes.
function pastColumns(tasks: Iterable<Task>, sessions: Iterable<FocusSession>) {
  const focus = new Map<string, number>();
  for (const s of sessions) {
    if (!s.task_id || !s.ended_at) continue;
    focus.set(s.task_id, (focus.get(s.task_id) || 0) + (Date.parse(s.ended_at) - Date.parse(s.started_at)) / 60000);
  }
  const done = [...tasks].filter((t) => t.status === "done")
    .sort((a, b) => (b.completed_at || "").localeCompare(a.completed_at || ""))
    .slice(0, ESTIMATE_PAST);
  const whole = (v: number | null | undefined) => (v == null || Number.isNaN(v) ? NaN : Math.round(v));
  const elapsed = (t: Task) => (t.completed_at && t.scheduled_at ? (Date.parse(t.completed_at) - Date.parse(t.scheduled_at)) / 60000 : NaN);
  return {
    titles: done.map((t) => t.title.replace(/\n/g, " ")).join("\n"),
    projects: done.map((t) => t.project_id || "").join("\n"),
    actual: Float64Array.from(done, (t) => whole(t.actual_minutes)),
    focus: Float64Array.from(done, (t) => whole(focus.get(t.id))),
    elapsed: Float64Array.from(done, (t) => whole(elapsed(t))),
    lengths: Float64Array.from(done, (t) => whole(t.duration_minutes)),
    estimated: Float64Array.from(done, (t) => whole(t.estimated_minutes))
  };
}

// The estimated minutes for a task titled `title`, from the done tasks like
// it (core `estimate::task_estimate`, the length autoplan gives a task with
// none); null without one.
export function estimateMinutes(tasks: Iterable<Task>, sessions: Iterable<FocusSession>, title: string): number | null {
  if (!wasmLoaded() || !title.trim()) return null;
  const c = pastColumns(tasks, sessions);
  const minutes = task_estimate(title, c.titles, c.actual, c.focus, c.elapsed, c.lengths);
  return minutes > 0 ? Math.min(1440, minutes) : null;
}

export type BiasScope = "similar" | "project" | "all";
export interface DurationBias { ratio: number; count: number; scope: BiasScope }

// How long tasks like this one really take against the length set for
// them (core `estimate::bias`); null when there is nothing to say.
export function durationBias(tasks: Iterable<Task>, sessions: Iterable<FocusSession>, title: string, projectId: string | null | undefined): DurationBias | null {
  if (!wasmLoaded()) return null;
  const c = pastColumns(tasks, sessions);
  const out = task_bias(title, projectId || "", c.titles, c.projects, c.actual, c.focus, c.elapsed, c.lengths, c.estimated);
  if (out.length < 3) return null;
  return { ratio: out[0], count: out[1], scope: (["similar", "project", "all"] as const)[out[2]] ?? "all" };
}

// `minutes` scaled by `bias`, to the nearest 5 minutes (core `estimate::biased`).
export function biasedMinutes(minutes: number, bias: DurationBias) {
  return Math.min(1440, Math.max(5, Math.round((minutes * bias.ratio) / 5) * 5));
}

// Where a suggested length comes from, as the start of a sentence.
export function biasSource(bias: Pick<DurationBias, "scope">, project: string | null | undefined) {
  if (bias.scope === "similar") return "Tasks like this";
  if (bias.scope === "project" && project) return `Tasks in ${project}`;
  return "Your tasks";
}

// The pieces shown under a task's title. View cards and list rows draw them
// differently, but agree on what they say.
export type MetaPart =
  | { kind: "planned"; text: string; late: boolean }
  | { kind: "due"; text: string; late: boolean }
  | { kind: "blocked"; text: string }
  | { kind: "minutes"; text: string }
  | { kind: "subtasks"; text: string }
  | { kind: "project"; project: Project }
  | { kind: "tag"; tag: string };

export type MetaOptions = {
  today: string;
  tz?: string | undefined;
  timeFormat?: string | undefined;
  project?: Project | undefined;
  // The planned day and time, as "Wed 16 09:00".
  planned?: boolean;
  due?: boolean | undefined;
  // The day a view groups the task under: left out of the planned label, and
  // a due date on it is not repeated.
  groupDay?: string | undefined;
  // The titles of the open tasks it waits for (openBlockers).
  blockers?: string[] | undefined;
};

// "Blocked by A", or "Blocked by A +2" for more.
export function blockedText(titles: string[]) {
  return `Blocked by ${titles[0]}${titles.length > 1 ? ` +${titles.length - 1}` : ""}`;
}

// Only the "blocked" part of taskMeta, for rows that show no other meta
// (Today's timeline); null when nothing open blocks the task.
export function blockedMeta(task: Task, find: (id: string) => Task | undefined): string | null {
  const part = taskMeta(task, { today: "", blockers: openBlockers(task, find).map((b) => b.title) }).find((p) => p.kind === "blocked");
  return part?.kind === "blocked" ? part.text : null;
}

export function taskMeta(task: Task, o: MetaOptions): MetaPart[] {
  const open = !isClosed(task);
  const out: MetaPart[] = [];
  const at = task.scheduled_at ? new Date(task.scheduled_at) : null;
  const planned = at && !Number.isNaN(at.getTime()) ? dayOf(at, o.tz) : null;
  if (o.planned && planned) {
    const time = fmtTime(task.scheduled_at, o.timeFormat, o.tz);
    out.push({ kind: "planned", text: planned === o.groupDay ? time : `${dayLabel(planned, o.today)} ${time}`, late: open && planned < o.today });
  }
  // A task can be planned for a day before the one it is due, so the due
  // date shows apart unless it is the same day.
  const due = task.due_on;
  if (o.due && due && !(o.planned && due === planned) && due !== o.groupDay) {
    out.push({ kind: "due", text: `due ${fmtDay(due, o.today)}`, late: open && due < o.today });
  }
  if (open && o.blockers?.length) out.push({ kind: "blocked", text: blockedText(o.blockers) });
  if (task.duration_minutes) out.push({ kind: "minutes", text: fmtMinutes(task.duration_minutes) });
  if (task.subtasks_total) out.push({ kind: "subtasks", text: `${task.subtasks_done ?? 0}/${task.subtasks_total}` });
  if (o.project) out.push({ kind: "project", project: o.project });
  for (const tag of task.tags || []) out.push({ kind: "tag", tag });
  return out;
}
