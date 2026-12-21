// Scripted AI for the demo. A fixture is one recorded answer: the reply's
// paragraphs, shown one after another, and the changes it proposes, in the
// tool vocabulary of S/routes/ai/toolbox.rs. Records are named by title and
// dates as starter sets name them (starter.ts), so a fixture fits any day
// the demo is opened. The loop recorder (M3) writes more files like these.
import type { AiAction } from "../types";
import { fmtTime } from "../format";
import { addDays, at, eventDay, ymd } from "./starter";
import planWeek from "./fixtures/plan-hackathon-week.json";
import lectureTasks from "./fixtures/lecture-note-to-tasks.json";
import waiting from "./fixtures/whats-waiting.json";

export type DayRef = number | { weekday: string; week?: number };

export interface FixtureAction {
  tool: "tasks_create" | "tasks_update" | "events_create";
  // tasks_update: the title of the task it changes.
  target?: string;
  // Overrides the summary built from the arguments.
  summary?: string;
  arguments: {
    title?: string;
    minutes?: number;
    project?: string;
    note?: string;
    due?: DayRef;
    scheduled?: { day: DayRef; time: string };
    // events_create
    day?: DayRef;
    start?: string;
    end?: string;
    location?: string;
  };
}

export interface Fixture {
  version: 1;
  id: string;
  // The button that plays it.
  label: string;
  // What the person is taken to have asked.
  prompt: string;
  // The note the question is about, opened before the answer plays.
  note?: string;
  reply: string[];
  actions: FixtureAction[];
}

export const FIXTURES: Fixture[] = [planWeek, lectureTasks, waiting] as unknown as Fixture[];

// The records a fixture's titles are looked up in.
export interface Lookup {
  task(title: string): { id: string; title: string } | undefined;
  project(name: string): string | undefined;
  note(title: string): string | undefined;
}

function day(today: Date, ref: DayRef): Date | null {
  return typeof ref === "number" ? addDays(today, ref) : eventDay(today, ref);
}

const quoted = (text: string) => `“${text}”`;
const weekday = (d: Date) => d.toLocaleDateString(undefined, { weekday: "short" });
const onDay = (date: string) => new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

// Whether the records a fixture is about are in the workspace: its note,
// and at least one open task it changes. A question about records the
// person deleted is not offered.
export function playable(fixture: Fixture, lookup: Lookup) {
  if (fixture.note && !lookup.note(fixture.note)) return false;
  const targets = fixture.actions.flatMap((a) => (a.tool === "tasks_update" && a.target ? [a.target] : []));
  return !targets.length || targets.some((title) => lookup.task(title));
}

// The proposals a fixture makes today, as /ai/actions answers them, minus
// the fields the backend fills in. An action whose task is missing (the
// person deleted it) is left out. Each summary is "<what>: <when>", which
// the answer panel shows as the change and, muted, its new time.
export function resolve(fixture: Fixture, today: Date, lookup: Lookup, timeFormat = "24h"): Pick<AiAction, "tool" | "summary" | "arguments">[] {
  const when = (iso: string) => `${weekday(new Date(iso))} ${fmtTime(iso, timeFormat)}`;
  const out: Pick<AiAction, "tool" | "summary" | "arguments">[] = [];
  for (const action of fixture.actions) {
    const a = action.arguments;
    const args: Record<string, unknown> = {};
    if (a.title) args.title = a.title;
    if (a.minutes != null) args.duration_minutes = a.minutes;
    if (a.project) args.project_id = lookup.project(a.project) ?? null;
    if (a.note) args.page_id = lookup.note(a.note) ?? null;
    const due = a.due != null ? day(today, a.due) : null;
    if (due) args.due_on = ymd(due);
    const scheduledDay = a.scheduled ? day(today, a.scheduled.day) : null;
    if (a.scheduled && scheduledDay) args.scheduled_at = at(scheduledDay, a.scheduled.time);
    let summary: string;
    if (action.tool === "tasks_update") {
      const task = action.target ? lookup.task(action.target) : undefined;
      if (!task) continue;
      args.id = task.id;
      const fields = [
        args.scheduled_at ? when(args.scheduled_at as string) : null,
        args.due_on ? `due ${onDay(args.due_on as string)}` : null,
        a.minutes != null ? `${a.minutes} min` : null
      ].filter(Boolean);
      const only = args.scheduled_at && fields.length === 1;
      summary = `${only ? "Schedule" : "Change"} ${quoted(task.title)}: ${fields.join(", ")}`;
    } else if (action.tool === "events_create") {
      const date = a.day != null ? day(today, a.day) : null;
      if (!date || !a.start || !a.end) continue;
      args.starts_at = at(date, a.start);
      args.ends_at = at(date, a.end);
      if (a.location) args.location = a.location;
      summary = `Add event ${quoted(a.title ?? "")}: ${when(args.starts_at as string)}`;
    } else {
      summary = `Add ${quoted(a.title ?? "")}${args.due_on ? `: due ${onDay(args.due_on as string)}` : ""}`;
    }
    out.push({ tool: action.tool, summary: action.summary ?? summary, arguments: args });
  }
  return out;
}
