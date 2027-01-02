import type { Store } from "./store";
import type { AiRun, CalendarEvent, Parsed, Task, Workflow, WorkflowStart } from "./types";
import { fmtDay, fmtTimeSpan } from "./format";
import { cut } from "./point_context";
import { describeParsed, readContext, readingsOf, readingsWhole, takeMember, taskLinesOf, workflowsNamed, type IntentEvent, type IntentTask, type Reading } from "./quick_parse";
import { repeatLabel } from "./repeat";
import { instant, toInput } from "./zone";
import { localId } from "./store/shared";
import { firstDay, parseRule, shiftDay, withRule } from "./recurrence";
import { todayOf } from "./needs_keys";

// What the composer can do with the words in it. Task and Event come from
// the core's readings (quick_parse.ts); Journal and Ask AI are the app's
// own. The chips show them in this order whatever their scores.
// `ext:<extension>:<keyword>` is an extension's reading. Workflow opens a
// new workflow's form filled from the core's reading (plan W2), and
// `run:<id>` starts the workflow the line names. `whole` makes one task of a
// line that Task makes several of.
export type ReadingId = "task" | "whole" | "event" | "journal" | "ask" | "workflow" | `ext:${string}` | `run:${string}`;

export interface ComposerReading {
  id: ReadingId;
  // The chip: "Task Fri 15:00".
  label: string;
  // The whole name, when the chip cuts it short.
  title?: string | undefined;
  // The line above the chips naming what will be made, and its fields; for
  // several tasks, a line for each instead.
  preview: { head: string; parts: string[]; lines?: string[] } | null;
}

export type TaskReading = Extract<Reading, { kind: "task" }>;
type EventReading = Extract<Reading, { kind: "event" | "events" }>;
export type WorkflowReading = Extract<Reading, { kind: "workflow" }>;

// `assignees`: the member an "@name" gives each of `task`'s tasks to, by user
// id. Lines of several task boxes name none.
interface Tasks {
  task: TaskReading | null;
  assignees: (string | null)[];
  // For each of `task`'s tasks, the place of the one it is a subtask of.
  under?: (number | null)[];
}

export interface Readings extends Tasks {
  list: ComposerReading[];
  // Picked when the person has not picked one.
  fallback: ReadingId;
  // The line as one task, when `task` makes several of it.
  whole: Tasks | null;
  // The events that Event makes, and the words of each when it makes several.
  events: IntentEvent[];
  eventParts: string[];
  workflow: WorkflowReading | null;
  // The workflows the line names.
  run: Workflow[];
  // The line says more than the workflow to start, so the note keeps it too.
  runMore: boolean;
}

// The tasks that picking `id` makes, or null when it makes none.
export function tasksFor(r: Readings, id: ReadingId): Tasks | null {
  return id === "task" ? r : id === "whole" ? r.whole : null;
}

// A core reading at or above this is what the line most likely is. Below
// it, a plain line such as "buy milk" scores 60 as a task and stays prose.
const SURE = 70;

// Workflows to start and extension readings go between Event and Journal.
const ORDER = ["task", "whole", "event", "run", "ext", "journal", "ask", "workflow"];
const rank = (id: ReadingId) => ORDER.indexOf(id.split(":")[0]);

export interface ReadOptions {
  // Ask AI is offered (the person turned the AI on).
  ai: boolean;
  // The day a journal line goes to, and a task or an event without a day is
  // on; null for today.
  day: string | null;
  // The AI answer is open, so a follow-up goes to it.
  asking?: boolean;
  // Extension readings whose keyword starts the text, with the line under
  // the chips each one's preview gave in time.
  extensions?: { id: `ext:${string}`; label: string; preview: ComposerReading["preview"] }[];
  // The member's workflows, for a line that names one.
  workflows?: Workflow[];
  // They arrived after the words were typed: offer them, but pick none, so
  // that the pick never changes without a keystroke.
  workflowsLate?: boolean;
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const taskIn = (core: Reading[]) => (core.find((r) => r.kind === "task") as TaskReading | undefined) ?? null;

interface Name { user: string; at: number; said: string }

// An event has no assignee, so the names taken out of its words go back in
// its title: after the title's words that stood before each of them in `text`.
function withNames(title: string, text: string, names: Pick<Name, "at" | "said">[]) {
  return names.reduceRight((title, { at, said }) => {
    const before = text.slice(0, at).toLowerCase().split(/\s+/);
    const words = title.split(" ").filter(Boolean);
    let seen = 0;
    let count = 0;
    for (const word of words) {
      const found = before.indexOf(word.toLowerCase(), seen);
      if (found < 0) break;
      seen = found + 1;
      count++;
    }
    return [...words.slice(0, count), said.slice(1), ...words.slice(count)].join(" ");
  }, title);
}

// The names taken out of a line of several sentences: those that stood in its
// notes go back there, and the others are the title's. `line` is the line with
// them, which the notes are when the title stood between them.
function notesWith(notes: string | undefined, line: string, text: string, names: Name[]) {
  if (!notes || !names.length) return { notes, titled: names };
  const start = text.indexOf(notes);
  if (start < 0) return { notes: line, titled: names };
  const within = names.filter(({ at }) => (start ? at >= start - 1 : at < notes.length));
  return {
    titled: names.filter((n) => !within.includes(n)),
    notes: within.reduceRight((all, { at, said }) => {
      const before = all.slice(0, Math.max(0, at - start));
      return before ? `${before.trimEnd()} ${said}${all.slice(before.length)}` : `${said} ${all}`;
    }, notes)
  };
}

// One line's readings with its "@name"s taken out, and who they give each
// task to. In a line of several tasks, a name belongs to the part it stands
// in; two in one part keep the line whole, where only the first counts.
function readLine(store: Store, line: string, box: boolean, day: string | null): { core: Reading[]; assignees: (string | null)[]; whole?: Tasks } {
  const cx = readContext(store);
  const first = takeMember(line, store.members);
  const name = (taken: NonNullable<typeof first>): Name => ({ user: taken.member.user_id, at: taken.at, said: taken.said });
  const named = (core: Reading[], text: string, names: Name[]) => core.map((r) => {
    const of = r.kind === "event" ? r : r.kind === "task" ? r.tasks[0] : null;
    if (!of) return r;
    const { notes, titled } = notesWith(of.notes, line, text, names);
    if (notes) of.notes = notes;
    return r.kind === "event" ? { ...r, title: withNames(r.title, text, titled) } : r;
  });
  const one = () => ({ core: named(readingsWhole(first?.title ?? line, cx, day), first?.title ?? line, first ? [name(first)] : []), assignees: [first?.member.user_id ?? null] });
  if (!box) {
    const names: Name[] = [];
    let rest = line;
    for (let next = first; next; next = takeMember(rest, store.members)) {
      names.push(name(next));
      rest = next.title;
    }
    const core = named(readingsOf(rest, cx, day), rest, names);
    const parts = taskIn(core)?.parts;
    if (parts) {
      let end = 0;
      // A part can start with words shared from the one before it ("email",
      // "CS220:"), which the line doesn't have there.
      const spans = parts.map((part) => {
        let words = part;
        while (words && !rest.includes(words, end)) words = words.replace(/^\S+\s*/, "");
        const from = rest.indexOf(words, end);
        end = from + words.length;
        return { shared: part.length - words.length, from, end };
      });
      const owners = names.map(({ at }) => { const i = spans.findIndex((s) => at <= s.end); return i < 0 ? parts.length - 1 : i; });
      if (new Set(owners).size === owners.length) {
        const whole = one();
        const several = core.find((r) => r.kind === "events");
        // The words of an event that can't be saved go back in the box, so
        // they keep their "@name".
        if (several) parts.forEach((part, i) => {
          const own = names[owners.indexOf(i)];
          if (!own) return;
          const { said } = own;
          const at = spans[i].shared + Math.max(0, own.at - spans[i].from);
          several.events[i].title = withNames(several.events[i].title, part, [{ at, said }]);
          several.parts[i] = [part.slice(0, at).trim(), said, part.slice(at).trim()].filter(Boolean).join(" ");
        });
        return { core, assignees: parts.map((_, i) => names[owners.indexOf(i)]?.user ?? null), whole: { task: taskIn(whole.core), assignees: whole.assignees } };
      }
    }
  }
  return one();
}

// The readings of `text` for the chips, and the one picked when the person
// picks none: a single line the core is sure is a task or an event becomes
// one, or several when each part names its own day; a line that only
// asks to start one of the member's workflows starts it; a question, or a
// line the core reads as a search, a bulk move, a routine or a workflow,
// goes to the AI, and so does one that says something existing changed; an
// event with something else after it is journal while the AI is on, which reads
// it there; the rest, and any text of several
// lines that are not all task boxes, is journal. So is a line that names no
// day on the page of a day already gone. Task boxes ("- [ ] ") are
// read without the box, and a member's "@name" on one line assigns the task
// to them, as /parse does.
export function composerReadings(store: Store, text: string, opts: ReadOptions): Readings {
  const trimmed = text.trim();
  if (!trimmed) return { list: [], fallback: "journal", task: null, whole: null, events: [], eventParts: [], workflow: null, run: [], runMore: false, assignees: [] };
  const lines = trimmed.split("\n").filter((l) => l.trim());
  const made = taskLinesOf(text);
  const boxes = made.length === lines.length;
  // Of several, each keeps a box, so the core makes one task of each.
  const body = !boxes ? trimmed : lines.length === 1 ? made[0].text : made.map((l) => `- [ ] ${l.text}`).join("\n");
  const under = boxes ? made.map((l) => l.under) : [];
  const { core, assignees, whole = null } = lines.length === 1 ? readLine(store, body, boxes, opts.day) : { core: readingsOf(body, readContext(store), opts.day), assignees: [] };
  const task = taskIn(core);
  const event = (core.find((r) => r.kind === "events") ?? core.find((r) => r.kind === "event")) as EventReading | undefined;
  const events = !event ? [] : event.kind === "events" ? event.events : [event];
  const other = Math.max(0, ...core.filter((r) => !["task", "event", "events"].includes(r.kind)).map((r) => r.score));
  // A workflow runs the AI, so it is offered only with the AI on. A repeated
  // chore the core reads weakly as one ("clean the bathroom every saturday")
  // still offers it, after the others.
  const read = core.find((r) => r.kind === "workflow") as WorkflowReading | undefined;
  const workflow = opts.ai && lines.length === 1 && !boxes && read ? read : null;
  // A paused workflow, or one waiting for the member's review, can't start.
  // Its name is still matched, so the line doesn't go to one spelt like it.
  const known = opts.ai && lines.length === 1 && !boxes ? opts.workflows ?? [] : [];
  const asked = workflowsNamed(trimmed, known.map((w) => w.name));
  const run = asked.found.map((at) => known[at]).filter((w) => w.enabled !== false && !w.proposed_by);

  let fallback: ReadingId = "journal";
  if (opts.asking && opts.ai) fallback = "ask";
  else if (boxes) fallback = "task";
  else if (asked.command && run.length && !opts.workflowsLate) fallback = `run:${run[0].id}`;
  else if (lines.length === 1) {
    // An event has nobody to do it, so a line the core is sure is a task stays one.
    const given = assignees.some(Boolean) && !!task && task.score >= SURE;
    const best = [task, given ? null : event, workflow].filter((r): r is TaskReading | EventReading | WorkflowReading => !!r && r.score >= SURE).sort((a, b) => b.score - a.score)[0];
    // What only the AI can act on: a change to something that exists, or more than an event.
    const forAi = opts.ai && core.find((r) => (r.kind === "ask" || r.kind === "journal") && r.score > (best?.score ?? 0));
    if (forAi) fallback = forAi.kind as "ask" | "journal";
    else if (best) fallback = best.kind === "events" ? "event" : best.kind;
    else if (opts.ai && (trimmed.replace(/(\s+https?:\/\/\S+)+$/i, "").endsWith("?") || other >= 80)) fallback = "ask";
  }

  const list: ComposerReading[] = [];
  const today = store.today?.date || undefined;
  if (task?.tasks.length) list.push({ id: "task", label: taskLabel(store, task, today), preview: taskPreview(store, readTasks(store, { task, assignees, under }, opts.day)) });
  if (whole?.task) list.push({ id: "whole", label: "1 task", preview: taskPreview(store, readTasks(store, whole, opts.day)) });
  if (events.length && lines.length === 1) list.push({ id: "event", label: eventLabel(store, events, today), preview: eventPreview(store, events) });
  const short = (w: Workflow) => cut(w.name, 36);
  for (const w of run) {
    // Two that read the same are told apart by when they start.
    const when = run.some((other) => other !== w && short(other) === short(w)) && w.starts?.[0] ? startText(store, w.starts[0]) : "";
    list.push({ id: `run:${w.id}`, label: `Run ${short(w)}${when && `, ${when}`}`, title: short(w) === w.name ? undefined : w.name, preview: null });
  }
  list.push({ id: "journal", label: "Journal", preview: null });
  if (opts.ai) list.push({ id: "ask", label: "Ask AI", preview: null });
  if (workflow) list.push({ id: "workflow", label: "Workflow", preview: { head: `New workflow: ${capital(workflow.instructions)}`, parts: [startText(store, workflow.start)] } });
  // A keyword typed first is picked once its extension's preview says what
  // it would do; "recipe for pasta" stays journal when Recipes wants an address.
  const keyworded = opts.extensions ?? [];
  list.push(...keyworded);
  const sure = keyworded.find((r) => r.preview);
  if (sure && !(opts.asking && opts.ai)) fallback = sure.id;
  list.sort((a, b) => rank(a.id) - rank(b.id));
  if (!list.some((r) => r.id === fallback)) fallback = "journal";
  return { list, fallback, task, whole, events, eventParts: event?.kind === "events" ? event.parts : [], workflow, run, runMore: asked.more, assignees, under };
}

const DAY_NAMES: Record<string, string> = { MO: "Mon", TU: "Tue", WE: "Wed", TH: "Thu", FR: "Fri", SA: "Sat", SU: "Sun" };
const RECORD_NAMES = { Task: "a task", CalendarEvent: "a calendar event", Page: "a note" };
const ACTION_NAMES = { created: "added", updated: "changed", deleted: "deleted", completed: "completed" };

// A start as the Workflows list names it (startPhrase in
// settings/workflow_blocks.tsx, kept out of the startup bundle): "Fri at 16:00".
function startText(store: Store, s: WorkflowReading["start"] | WorkflowStart) {
  if (s.kind === "interval") return s.every_hours === 1 ? "Every hour" : `Every ${s.every_hours} hours`;
  if (s.kind === "change") {
    const record = RECORD_NAMES[s.on_record as keyof typeof RECORD_NAMES];
    const does = s.on_action?.startsWith("tagged:") ? `gets the tag ${s.on_action.slice(7)}` : `is ${ACTION_NAMES[s.on_action as keyof typeof ACTION_NAMES]}`;
    return record ? `When ${record} ${does}` : "";
  }
  if (s.kind !== "schedule" || !s.days) return "";
  const days = s.days === "daily" ? "Every day" : s.days === "weekdays" ? "Weekdays" : s.days.split(",").map((d) => DAY_NAMES[d] ?? d).join(", ");
  return s.run_at ? `${days} at ${store.clock(instant(store.today?.date ?? "2000-01-01", ...(s.run_at.split(":").map(Number) as [number, number]), store.timezone).toISOString())}` : days;
}

// The query that opens the form for a new workflow filled from a reading.
export const workflowDraftQuery = (w: { start?: WorkflowReading["start"] | undefined; instructions: string }) => `workflows?draft=${encodeURIComponent(JSON.stringify({ start: w.start, instructions: capital(w.instructions) }))}`;

// The same for an answer whose button brings no draft: the start its message
// names, and as the instructions what the conversation first asked for.
export function workflowRequestQuery(store: Store, run: AiRun) {
  const first = [run, ...store.ai.threads.flatMap((t) => t.runs)].find((r) => r.id === run.conversation_id);
  const read = (asked: string) => composerReadings(store, asked, { ai: true, day: null }).workflow;
  const from = first && read(first.prompt);
  return workflowDraftQuery({ start: read(run.prompt)?.start ?? from?.start, instructions: from?.instructions ?? first?.prompt ?? "" });
}

// The fields of each task the task reading makes.
export function readTasks(store: Store, r: Tasks, day: string | null): Parsed[] {
  const parents = new Map((r.under ?? []).flatMap((at) => (at == null ? [] : [[at, localId()]])));
  return (r.task?.tasks ?? []).map((t, i) => {
    const id = parents.get(i);
    const parent_id = parents.get(r.under?.[i] ?? -1);
    return { ...asParsed(store, t, day), assignee_id: r.assignees[i] ?? null, ...(id && { id }), ...(parent_id && { parent_id }) };
  });
}

function taskLabel(store: Store, reading: TaskReading, today?: string) {
  if (reading.tasks.length > 1) return `${reading.tasks.length} tasks`;
  const t = nextDue(store, reading.tasks[0]);
  const day = t.scheduled_at?.slice(0, 10) ?? t.due_on;
  if (!day) return "Task";
  const time = t.scheduled_at ? ` ${wallTime(store, t.scheduled_at)}` : "";
  return `Task ${capital(fmtDay(day, today))}${time}`;
}

function eventLabel(store: Store, events: IntentEvent[], today?: string) {
  if (events.length > 1) return `${events.length} events`;
  const [e] = events;
  const span = e.time ? ` ${eventSpan(store, e)}` : "";
  return `Event ${capital(fmtDay(eventDay(store, e), today))}${span}`;
}

// The minutes into its day an event starts, and its length.
function eventMinutes(e: IntentEvent, time: string) {
  const [hour, minute] = time.split(":").map(Number);
  return [hour * 60 + minute, e.duration_minutes && e.duration_minutes > 0 ? e.duration_minutes : 60];
}

// Today's time has gone by, so what repeats starts on a later day.
const isOver = (store: Store, day: string, at: Date) => day === store.today?.date && at.getTime() <= Date.now();

// The day an event starts on, today when its words name none. A repeating
// event takes its times on the clock from its first meeting, so it starts on
// the first one still ahead whose start and end no clock change skips.
function eventDay(store: Store, e: IntentEvent) {
  const day = e.date ?? todayOf(store);
  if (!e.repeat || !e.time) return day;
  const zone = store.timezone;
  const [start, length] = eventMinutes(e, e.time);
  return firstDay(parseRule(e.repeat)!, day, (on) => !isOver(store, on, instant(on, 0, start, zone)) && [start, start + length].every((at) =>
    toInput(instant(on, 0, at, zone), zone) === toInput(instant(on, 0, at, "UTC"), "UTC")));
}

// A repeating task at a time today that has gone by is first due on its
// next day.
function nextDue(store: Store, t: IntentTask): IntentTask {
  if (!t.recurrence || !t.scheduled_at) return t;
  const [day, time] = t.scheduled_at.split("T");
  const on = firstDay(parseRule(t.recurrence)!, day, (at) => !isOver(store, at, new Date(wallInstant(store, `${at}T${time}`))));
  return on === day ? t : { ...t, due_on: on, scheduled_at: `${on}T${time}` };
}

function eventSpan(store: Store, e: IntentEvent) {
  const { starts_at, ends_at } = eventTimes(store, e);
  return fmtTimeSpan(starts_at, ends_at, store.timeFormat, store.timezone);
}

function wallTime(store: Store, wall: string) {
  return store.clock(wallInstant(store, wall));
}

function wallInstant(store: Store, wall: string) {
  const [day, time] = wall.split("T");
  const [hour, minute] = time.split(":").map(Number);
  return instant(day, hour, minute, store.timezone).toISOString();
}

function taskPreview(store: Store, tasks: Parsed[]) {
  const read = tasks.map((t) => describeParsed(store, t).slice(1));
  // An em space, as the browser drops a plain one at the start of a line.
  if (read.length > 1) return { head: `Adds ${read.length} tasks`, parts: [], lines: read.map((fields, i) => (tasks[i].parent_id ? "\u2003" : "") + fields.join(", ")) };
  const [title, ...parts] = read[0];
  return { head: `Adds a task: ${title}`, parts };
}

function eventPreview(store: Store, events: IntentEvent[]) {
  if (events.length > 1) return { head: `Adds ${events.length} events`, parts: [], lines: events.map((e) => [e.title, ...eventFields(store, e)].join(", ")) };
  return { head: `Adds an event: ${events[0].title}`, parts: eventFields(store, events[0]) };
}

function eventFields(store: Store, e: IntentEvent) {
  const parts: string[] = [];
  const today = store.today?.date || undefined;
  const day = fmtDay(eventDay(store, e), today);
  parts.push(e.time ? `${day} ${eventSpan(store, e)}` : day);
  if (e.repeat) parts.push(repeatLabel(e.repeat, today ?? ""));
  if (e.location) parts.push(`@ ${e.location}`);
  parts.push(...e.tags.map((t) => `#${t}`));
  if (e.notes) parts.push(e.notes);
  return parts;
}

// A core task as the fields a new task is made with. A task without a day
// written on another day's note is due that day.
export function asParsed(store: Store, read: IntentTask, day: string | null): Parsed {
  const t = nextDue(store, read);
  return {
    title: t.title, due_on: t.due_on ?? (t.scheduled_at ? t.scheduled_at.slice(0, 10) : day), scheduled_at: t.scheduled_at ? wallInstant(store, t.scheduled_at) : null,
    duration_minutes: t.duration_minutes, priority: t.priority, tags: t.tags, project_id: t.project_id, recurrence: t.recurrence, location: t.location, notes: t.notes, assignee_id: null
  } as Parsed;
}

export function taskAttrs(parsed: Parsed): Partial<Task> {
  const attrs: Partial<Task> = { title: parsed.title, tags: parsed.tags, priority: parsed.priority };
  if (parsed.scheduled_at) Object.assign(attrs, { scheduled_at: parsed.scheduled_at, status: "planned" });
  if (parsed.due_on) attrs.due_on = parsed.due_on;
  if (parsed.duration_minutes) attrs.duration_minutes = parsed.duration_minutes;
  if (parsed.project_id) attrs.project_id = parsed.project_id;
  if (parsed.recurrence) attrs.recurrence = parsed.recurrence;
  if (parsed.location) attrs.location = parsed.location;
  if (parsed.notes) attrs.notes = parsed.notes;
  if (parsed.assignee_id) attrs.assignee_id = parsed.assignee_id;
  if (parsed.id) attrs.id = parsed.id;
  if (parsed.parent_id) attrs.parent_id = parsed.parent_id;
  return attrs;
}

function eventTimes(store: Store, e: IntentEvent) {
  const zone = store.timezone;
  const day = eventDay(store, e);
  if (!e.time) return { all_day: true, starts_at: instant(day, 0, 0, zone).toISOString(), ends_at: instant(shiftDay(day, 1), 0, 0, zone).toISOString() };
  const [at, length] = eventMinutes(e, e.time);
  const start = instant(day, 0, at, zone);
  // Each meeting is as long as the first is on the clock, so a repeating
  // event ends by the clock too.
  const end = e.repeat ? instant(day, 0, at + length, zone) : new Date(start.getTime() + length * 60000);
  return { all_day: false, starts_at: start.toISOString(), ends_at: end.toISOString() };
}

export function eventAttrs(store: Store, e: IntentEvent): Partial<CalendarEvent> {
  const attrs: Partial<CalendarEvent> = { title: e.title, tags: e.tags, location: e.location, ...(e.notes && { description: e.notes }), ...eventTimes(store, e) };
  // Its weekdays are the workspace's, not this device's.
  return e.repeat ? withRule({ ...attrs, ...(store.timezone && { timezone: store.timezone }) }, parseRule(e.repeat)) : attrs;
}
