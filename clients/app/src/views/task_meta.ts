import type { Project, Task } from "../types";
import { dayLabel, fmtDay, fmtMinutes, fmtTime } from "../format";
import { dayOf } from "../zone";

// The pieces shown under a task's title. View cards and list rows draw them
// differently, but agree on what they say.
export type MetaPart =
  | { kind: "planned"; text: string; late: boolean }
  | { kind: "due"; text: string; late: boolean }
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
};

export function taskMeta(task: Task, o: MetaOptions): MetaPart[] {
  const open = task.status !== "done";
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
  if (task.duration_minutes) out.push({ kind: "minutes", text: fmtMinutes(task.duration_minutes) });
  if (task.subtasks_total) out.push({ kind: "subtasks", text: `${task.subtasks_done ?? 0}/${task.subtasks_total}` });
  if (o.project) out.push({ kind: "project", project: o.project });
  for (const tag of task.tags || []) out.push({ kind: "tag", tag });
  return out;
}
