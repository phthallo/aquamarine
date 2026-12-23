// What Study and its workflow would have left in the workspace by today: the
// tasks of marked work, the midterms on the calendar, and two study sessions
// the workflow found a time for this morning. extension_records.ts makes the
// records these belong to when one is first asked for.
import type { AiAction, AiRun, CalendarEvent, Page, Task, Workflow } from "../types";
import { addDays, at, eventDay, ymd } from "./starter";
import { resolve } from "./fixtures";

// The course's record, which a starter note links to.
export const MARINE_ECOLOGY = "5d0c7a4e-3b1f-4a57-9c86-2f6e8b1d9a30";
export const DONE_WORK = [
  { title: "Lab safety quiz · BIO 214", day: -12 },
  { title: "Field notebook 1 · BIO 214", day: -5 },
  { title: "Problem set 1 · CS 220", day: -17 },
  { title: "Problem set 2 · CS 220", day: -10 }
];
// `record`: the assessment each event is linked to.
export const MIDTERMS = {
  "BIO 214": { record: "1c9e4b72-60d5-4f3a-8a1e-b7d2590c6f41", weekday: "friday", start: "10:00", minutes: 90, location: "Science building, room 2" },
  "CS 220": { record: "8f27d3a6-94eb-4c08-b5d7-0a6c1e83f952", weekday: "thursday", start: "18:00", minutes: 75, location: "Engineering hall, room 104" }
};
export const SESSIONS = ["Study for Midterm (1/2)", "Study for Midterm (2/2)"];
export const RUN_AT = "07:30";

type Seeded<T> = Partial<T> & { title: string };
interface Seed {
  tasks: Task[]; pages: Page[]; events: CalendarEvent[]; actions: AiAction[]; workflows: Workflow[]; runs: AiRun[];
  undo: Record<string, { type: string; id: string; before: object | null; after: string }[]>;
}
interface Rows { task(fields: Seeded<Task>): Task; page(fields: Seeded<Page>): Page }

const id = () => crypto.randomUUID();

export function seedStudy(state: Seed, today: Date, rows: Rows) {
  const addTask = (fields: Seeded<Task>) => {
    const task = rows.task({ position: state.tasks.length, ...fields });
    state.tasks.push(task);
    return task;
  };
  for (const { title, day } of DONE_WORK) addTask({ title, due_on: ymd(addDays(today, day)), status: "done", completed_at: at(addDays(today, day), "17:00") });
  for (const [code, exam] of Object.entries(MIDTERMS)) {
    const starts_at = at(eventDay(today, { weekday: exam.weekday, week: 2 })!, exam.start);
    state.events.push({
      id: id(), title: `Midterm · ${code}`, starts_at, ends_at: new Date(new Date(starts_at).getTime() + exam.minutes * 60_000).toISOString(), all_day: false,
      location: exam.location, description: null, source: "aquamarine", tags: [], record_refs: [], extension_id: "study", record_id: exam.record, updated_at: new Date().toISOString()
    });
  }

  const note = state.pages.findIndex((p) => p.title === "BIO 214 lecture 5, kelp forests");
  if (note >= 0) state.pages[note] = rows.page({ ...state.pages[note], body: `Course: [^Marine Ecology](aquamarine:study/${MARINE_ECOLOGY})\n\n${state.pages[note].body}` });

  // The next two working days after tomorrow.
  const days = [2, 3, 4, 5].filter((n) => addDays(today, n).getDay() % 6 !== 0).slice(0, 2);
  const exam = eventDay(today, { weekday: MIDTERMS["BIO 214"].weekday, week: 2 })!;
  const sessions = SESSIONS.map((title, n) => addTask({ title, duration_minutes: 45, due_on: ymd(addDays(exam, n ? -1 : -4)) }));
  const morning = at(today, RUN_AT);
  const ran = new Date(morning) <= new Date() ? morning : at(addDays(today, -1), RUN_AT);
  const planned = resolve({
    version: 1, id: "study_sessions", label: "", prompt: "", reply: [],
    actions: sessions.map((t, n) => ({ tool: "tasks_update", target: t.title, arguments: { scheduled: { day: days[n], time: "15:00" } } }))
  }, today, { task: (title) => sessions.find((t) => t.title === title), project: () => undefined, note: () => undefined });
  const actions = planned.map((a): AiAction => ({
    ...a, id: id(), status: "applied", error: null, result: { id: String(a.arguments.id) }, remote: false, server: null, undoable: true, client: null, created_at: ran, applied_at: ran, workflow_name: "Study sessions"
  }));
  actions.forEach((action, n) => {
    const before = structuredClone(sessions[n]);
    Object.assign(sessions[n], { scheduled_at: action.arguments.scheduled_at, status: "planned" });
    state.undo[action.id] = [{ type: "Task", id: before.id, before, after: JSON.stringify(sessions[n]) }];
  });
  state.actions.push(...actions);
  const workflow = "study-sessions";
  const run: AiRun = {
    id: id(), conversation_id: id(), prompt: "", reply: `Found times for ${sessions.length} study sessions.`, status: "done", error: null, question: null, actions, created_at: ran,
    workflow: { id: workflow, name: "Study sessions" }
  };
  state.runs.push(run);
  state.workflows.push({
    id: workflow, name: "Study sessions", agent_id: null, instructions: null, tool: "book_study_sessions", tool_arguments: {}, fetches: false, remote_server_ids: [],
    starts: [{ kind: "schedule", days: "daily", run_at: RUN_AT, every_hours: null, on_record: null, on_action: null }], conditions: null, runs_on: "server", level: "auto", auto_since: ran, enabled: true, failures: 0,
    last_run: { id: run.id, status: "done", at: ran, error: null, waiting: 0, undoable: true }
  });
}

export const WORKFLOW_TOOLS = [{
  name: "book_study_sessions", label: "Book study sessions", description: "Find times in the next 2 weeks for Study's study sessions that have none.",
  input_schema: { properties: {} }, server: null, server_id: null
}];
