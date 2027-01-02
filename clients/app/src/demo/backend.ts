// The demo's server: a fetch stand-in that answers the /api/v1 routes the
// app uses from records kept in this browser's storage. Nothing leaves the
// page: every request is answered here, and a route the demo doesn't have
// is refused here too.
import { answerFiles } from "./files";
import type { AiAction, AiRun, CalendarEvent, Change, FocusSession, Me, Page, Project, StoredAttachment, Task, Workflow } from "../types";
import { STARTER_SETS, SET_NAMES, addDays, at, eventDay, noteBody, ymd, type StarterSet } from "./starter";
import { RUN_AT, seedStudy, WORKFLOW_TOOLS } from "./study_seed";
import { activityPage, itemOf, keepActions, keepReceipt, type KeptItem, type KeptReceipt } from "./receipts";
import { FIXTURES, resolve, type Fixture } from "./fixtures";
import { LENT_BOOKS } from "./collections";
import { planTasks } from "./plan";
import type { Given } from "../claims";
import { answerChannels, foundMessages, seedChannels, waitingQuestions, type DemoChannel } from "./channels";
import type { Claim } from "../claims";
import type { RecordRequest } from "./extension_records";
import type { StoredRecord } from "../collection_keys";
import { CLIENT_VERSION } from "../diagnostics";
import { isClosed } from "../task_status";
import { withTime } from "../task_time_edits";
import { timesOf } from "../task_times";
import { withApprovals } from "../store/shared";

const STATE_KEY = "demo_state";
// Changes kept for /changes; a cursor older than these resets the client.
const CHANGES_KEPT = 500;
// Between reply paragraphs of a scripted answer.
export const PARAGRAPH_MS = 450;
export const NOT_IN_DEMO = "This isn't part of the demo.";
export const DEMO_USER = "demo-user";
export const DEMO_ACCOUNT = "demo-workspace";
// The extensions that are part of the demo's build (extensions.ts).
export const DEMO_EXTENSIONS = ["people", "recipes", "study"];

type Kind = "Task" | "Project" | "Page" | "CalendarEvent" | "FocusSession";
type Row = Task | Project | Page | CalendarEvent | FocusSession;

// `after`: the record as the change left it, as JSON.
interface Undo { type: Kind; id: string; before: Row | null; after: string }

// A workspace kept by a page with another number starts over.
const VERSION = 4;

interface DemoState {
  version: number;
  day: string;
  cursor: number;
  changes: Change[];
  tasks: Task[];
  projects: Project[];
  pages: Page[];
  events: CalendarEvent[];
  focus: FocusSession[];
  // Groups of handwriting.
  ink?: { id: string; target_kind: string; target_id: string; field: string; data: unknown; extension_id?: string }[];
  // The extensions' records, made when one is first asked for.
  records?: StoredRecord[];
  workflows: Workflow[];
  runs: AiRun[];
  // By the project's id, or "general", and the tasks that agents have.
  channels: Record<string, DemoChannel>;
  given?: Given[];
  lead?: string | null;
  claims: Omit<Claim, "report">[];
  // What changed since the seeding, newest first, for Activity.
  receipts: KeptReceipt[];
  files?: StoredAttachment[];
  actions: AiAction[];
  undo: Record<string, Undo[]>;
  preferences: Record<string, unknown>;
  // Writes the person made, which decide when the demo offers an account.
  writes: number;
  // New with each seeding. The workspace id carries it, so the app's copy
  // of an earlier seeding (other record ids, queued writes) is never used.
  epoch: string;
}

// The server's defaults for Settings, Workday (preferences.rs).
const WORKDAY = {
  work_start: "09:00", work_end: "17:00", work_days: ["monday", "tuesday", "wednesday", "thursday", "friday"],
  focus_minutes: 25, default_task_minutes: 30, focus_floor_hours: 6, ask_task_actuals: true
};

const now = () => new Date().toISOString();
const id = () => crypto.randomUUID();
const json = (body: unknown, status = 200) =>
  new Response(status === 204 || body === null ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const refuse = (status: number, error: string) => json({ error }, status);

// Whether Markdown links the record `ref`, "<extension>/<record id>".
const refers = (text: string | null | undefined, ref: string) => !!text?.includes(`](aquamarine:${ref})`);

// [[Title]] and [[Title|text]] links, and #tags outside code, as the
// server's pages/text.rs reads the common cases.
export function linksAndTags(body: string) {
  const text = body.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  const links = [...text.matchAll(/\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g)].map((m) => m[1].trim().toLowerCase());
  const tags = [...text.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)/gu)].map((m) => m[1].toLowerCase());
  return { links: [...new Set(links)], tags: [...new Set(tags)] };
}

function pageRow(fields: Partial<Page> & { title: string }): Page {
  const body = fields.body ?? "";
  const kind = fields.kind ?? "page";
  const parsed = kind === "canvas" ? { links: [], tags: [] } : linksAndTags(body);
  const stamp = now();
  return {
    id: id(), kind, icon: null, parent_id: null, position: 0, template: false, favorite: false, archived_at: null,
    aliases: [], category: null, date: null, publication: null, updated_at: stamp, edited_at: stamp,
    ...fields, body, links: parsed.links, tags: parsed.tags
  };
}

function taskStatus(task: Task): Task["status"] {
  if (isClosed(task)) return task.status;
  return task.scheduled_at ? "planned" : "inbox";
}

function taskRow(fields: Partial<Task> & { title: string }): Task {
  const task: Task = {
    id: id(), status: "inbox", position: 0, parent_id: null, project_id: null, page_id: null, tags: [], priority: 0,
    notes: null, due_on: null, scheduled_at: null, duration_minutes: null, recurrence: null, completed_at: null,
    created_by: null, created_by_kind: null, subtasks_done: 0, subtasks_total: 0, ...fields
  };
  task.status = taskStatus(task);
  return task;
}

// A tablet or phone with no mouse or trackpad, and so without a keyboard.
const touchOnly = () => typeof matchMedia === "function" && matchMedia("(any-hover: none)").matches;

// A new workspace's records: both starter sets, dated from `today`.
export function seededState(today: Date, zone: string): DemoState {
  const state: DemoState = {
    version: VERSION, day: ymd(today), cursor: 1, changes: [], tasks: [], projects: [], pages: [], events: [], focus: [], workflows: [], runs: [], channels: {}, claims: [], receipts: [], actions: [], undo: {},
    // The host turns off an extension that has no approval here.
    preferences: { ...WORKDAY, timezone: zone, time_format: "24h", theme: "system", start_page: "today", extensions: Object.fromEntries(DEMO_EXTENSIONS.map((name) => [name, { scopes: [], source: "official" }])) },
    writes: 0, epoch: id()
  };
  state.pages.push(pageRow({ title: "Start here", icon: "🌊", body: `Pages hold notes. Link one with [[double brackets]], tag it by typing # before a word.\n\n- Tasks live in Lists until you plan them onto a day.\n${touchOnly() ? "" : "- Press ? anywhere for the keyboard shortcuts.\n"}` }));
  for (const name of SET_NAMES) addSet(state, STARTER_SETS[name], today);
  seedStudy(state, today, { task: taskRow, page: pageRow });
  state.pages.push(pageRow({ title: "Judges", body: "Dear judge,\n\nDriftwood Hack is on Saturday, in the hall at the harbour. We ask you to look at the projects from 18:00 and to choose three.\n" }));
  seedChannels(state, taskRow);
  state.actions.push(callRequest(today));
  return state;
}

// What a visitor of a booking page asked for (public_form/booking.rs). Needs
// you shows it before the questions of programs.
function callRequest(today: Date): AiAction {
  const title = "Mentor call with Priya", day = [4, 5, 6].map((n) => addDays(today, n)).find((d) => d.getDay() % 6)!;
  return {
    id: id(), tool: "events_create", summary: `Create event “${title}”`, booking: "Booking request from Priya",
    arguments: { title, starts_at: at(day, "17:00"), ends_at: at(day, "17:30"), description: "Requested by Priya.\n\n> I can help with the soldering workshop. Could we go through the kit list?\n" },
    status: "proposed", error: null, result: null, remote: false, server: null, undoable: true, client: null, created_at: now()
  };
}

function addSet(state: DemoState, set: StarterSet, today: Date) {
  for (const name of set.projects) state.projects.push({ id: id(), name, color: "blue", keyword: null, page_id: null, position: state.projects.length, archived_at: null, updated_at: now() });
  const folders = new Map<string, string>();
  for (const folder of set.folders) {
    const row = pageRow({ title: folder.title, icon: folder.icon ?? null, kind: "folder" });
    folders.set(folder.title, row.id);
    state.pages.push(row);
  }
  for (const note of set.notes) {
    state.pages.push(pageRow({
      title: note.title, icon: note.icon ?? null, kind: (note.kind as Page["kind"]) ?? "page", body: noteBody(note),
      parent_id: note.folder ? folders.get(note.folder) ?? null : null
    }));
  }
  let daily = state.pages.find((p) => p.kind === "folder" && p.title === "Daily notes");
  if (set.daily.length && !daily) state.pages.push(daily = pageRow({ title: "Daily notes", kind: "folder" }));
  for (const entry of set.daily) {
    const title = ymd(addDays(today, entry.day));
    const known = state.pages.find((p) => p.title === title && p.kind === "page");
    if (known) Object.assign(known, pageRow({ ...known, body: `${known.body}\n${entry.body}` }));
    else state.pages.push(pageRow({ title, body: entry.body, parent_id: daily!.id, date: title }));
  }
  const project = (name?: string | null) => (name ? state.projects.find((p) => p.name === name)?.id ?? null : null);
  const note = (title?: string | null) => (title ? state.pages.find((p) => p.title === title)?.id ?? null : null);
  for (const sample of set.tasks) {
    const due = sample.due != null ? addDays(today, sample.due) : null;
    const done = !!sample.done;
    state.tasks.push(taskRow({
      title: sample.title, duration_minutes: sample.minutes ?? null, position: state.tasks.length,
      project_id: project(sample.project), page_id: note(sample.note), due_on: due ? ymd(due) : null,
      scheduled_at: sample.scheduled ? at(addDays(today, sample.scheduled.day), sample.scheduled.time) : null,
      ...(done ? { status: "done" as const, completed_at: at(due && due < today ? due : today, "17:00") } : {})
    }));
  }
  for (const event of set.events) {
    const day = eventDay(today, event);
    if (!day) continue;
    state.events.push({
      id: id(), title: event.title, starts_at: at(day, event.start), ends_at: at(day, event.end), all_day: false,
      location: event.location ?? null, description: null, source: "aquamarine", tags: [], record_refs: [], updated_at: now()
    });
  }
}

const sameDay = (iso: string | null | undefined, date: string) => !!iso && ymd(new Date(iso)) === date;
const overlaps = (event: CalendarEvent, date: string) => ymd(new Date(event.starts_at)) <= date && date <= ymd(new Date(new Date(event.ends_at).getTime() - 1));

type DemoVerb = "apply" | "reject" | "undo" | "reopen";
interface Started { fixture: Fixture; run: AiRun; at: number }

export class DemoBackend extends EventTarget {
  state: DemoState;
  private storage: Storage & { written?(): Promise<void> };
  // Runs of this page load; a reload starts the conversation over, as the app does.
  private runs = new Map<string, Started>();
  private counted = { kind: "", at: 0 };
  // What the request being answered changed, for its receipt.
  private touched = new Map<string, KeptItem>();

  constructor(storage: Storage & { written?(): Promise<void> }, today = new Date(), zone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
    super();
    this.storage = storage;
    let kept: DemoState | null = null;
    try { kept = JSON.parse(storage.getItem(STATE_KEY) || "null"); } catch { /* starts over */ }
    if (kept?.version === VERSION) this.state = { ...kept, preferences: { ...WORKDAY, ...kept.preferences } };
    else {
      if (kept) storage.clear();
      this.state = seededState(today, zone);
    }
    this.save();
  }

  // The workspace's id, which changes when the demo starts over.
  get account() { return `${DEMO_ACCOUNT}-${this.state.epoch}`; }

  // Back to the starter sets, dated from today. The app's copy of the old
  // workspace and its unsent writes go with it.
  reset(today = new Date()) {
    this.storage.clear();
    this.state = seededState(today, String(this.state.preferences.timezone || "UTC"));
    this.save();
  }

  // Resolves once the workspace is kept, for a reload to find it.
  written() { return this.storage.written?.() ?? Promise.resolve(); }

  get writes() { return this.state.writes; }

  private save() {
    try { this.storage.setItem(STATE_KEY, JSON.stringify(this.state)); } catch { /* a full storage keeps this tab's copy only */ }
  }

  private log(type: Kind, record: Row, action: Change["action"]) {
    const change: Change = { id: ++this.state.cursor, type, record_id: record.id, record: action === "deleted" ? null : (record as unknown as Record<string, unknown>), action };
    this.state.changes.push(change);
    if (this.state.changes.length > CHANGES_KEPT) this.state.changes.splice(0, this.state.changes.length - CHANGES_KEPT);
  }

  private list(type: Kind): Row[] {
    return ({ Task: this.state.tasks, Project: this.state.projects, Page: this.state.pages, CalendarEvent: this.state.events, FocusSession: this.state.focus } as Record<Kind, Row[]>)[type];
  }

  private me(): Me {
    return {
      user: { id: DEMO_USER, name: "You", ai_enabled: false, diagnostics_consent: "declined" },
      account: { id: this.account, name: "Demo", onboarded: true, role: "owner", setup_pending: false, preferences: this.state.preferences },
      accounts: [{ id: this.account, name: "Demo", onboarded: true }],
      tag_colors: {},
      cursor: this.state.cursor
    };
  }

  private today(date = ymd(new Date())) {
    const open = this.state.tasks.filter((t) => !t.parent_id);
    const scheduled = open.flatMap((t) => timesOf(t)).filter((t) => sameDay(t.scheduled_at, date)).sort((a, b) => String(a.scheduled_at).localeCompare(String(b.scheduled_at)));
    const upcoming = scheduled.find((t) => !isClosed(t) && new Date(t.scheduled_at!) >= new Date());
    return {
      date,
      scheduled,
      due: open.filter((t) => t.due_on === date && !t.scheduled_at && !isClosed(t)),
      overdue: open.filter((t) => t.due_on != null && t.due_on < date && !isClosed(t) && !t.scheduled_at),
      events: this.state.events.filter((e) => overlaps(e, date)),
      routines: [],
      inbox_count: open.filter((t) => t.status === "inbox").length,
      next_task: upcoming ?? null
    };
  }

  private calendar(from: string, to: string) {
    const days = [];
    const [y, m, d] = from.split("-").map(Number);
    for (let day = new Date(y, m - 1, d); ymd(day) <= to; day = addDays(day, 1)) {
      const date = ymd(day);
      days.push({
        date,
        events: this.state.events.filter((e) => overlaps(e, date)),
        scheduled: this.state.tasks.flatMap((t) => timesOf(t)).filter((t) => sameDay(t.scheduled_at, date)),
        due: this.state.tasks.filter((t) => t.due_on === date && (!t.scheduled_at || (!isClosed(t) && !sameDay(t.scheduled_at, date))))
      });
    }
    return { from, to, today: ymd(new Date()), hours: [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18], days };
  }

  // Makes, changes or deletes a record and logs it, keeping what it was
  // in `undo` when an AI action made the change.
  private write<T extends Row>(type: Kind, record: T, action: Change["action"], undo?: Undo[]) {
    const rows = this.list(type);
    const at = rows.findIndex((r) => r.id === record.id);
    undo?.push({ type, id: record.id, before: at >= 0 ? structuredClone(rows[at]) : null, after: JSON.stringify(record) });
    const item = type === "FocusSession" ? null : action === "deleted" ? { record_type: type, record_id: record.id, action, fields: [] } : itemOf(type, rows[at], record);
    if (item) this.touched.set(record.id, item);
    if (action === "deleted") { if (at >= 0) rows.splice(at, 1); }
    else if (at >= 0) rows[at] = record;
    else rows.push(record);
    this.log(type, record, action);
    if (type === "Task") this.countSubtasks((record as unknown as Task).parent_id);
    return record;
  }

  private countSubtasks(parentId: string | null | undefined) {
    const parent = parentId && this.state.tasks.find((t) => t.id === parentId);
    if (!parent) return;
    const counted = this.state.tasks.filter((t) => t.parent_id === parentId && t.status !== "wont_do");
    parent.subtasks_total = counted.length;
    parent.subtasks_done = counted.filter((t) => t.status === "done").length;
    this.log("Task", parent, "updated");
  }

  private changeTask(task: Task, attrs: Partial<Task>, undo?: Undo[]) {
    const next = { ...task, ...attrs };
    next.status = taskStatus(next);
    if (next.status !== "done") next.completed_at = null;
    return this.write("Task", next, "updated", undo);
  }

  private changePage(page: Page, attrs: Partial<Page>) {
    const next = pageRow({ ...page, ...attrs, updated_at: now(), edited_at: "body" in attrs || "title" in attrs ? now() : page.edited_at! });
    return this.write("Page", next, "updated");
  }

  // Proposals of a fixture, as if a run had just made them.
  play(fixture: Fixture): AiAction[] {
    const s = this.state;
    const lookup = {
      task: (title: string) => s.tasks.find((t) => t.title === title),
      project: (name: string) => s.projects.find((p) => p.name === name)?.id,
      note: (title: string) => s.pages.find((p) => p.title === title && p.kind !== "folder")?.id
    };
    // One time for the whole answer: Activity groups its changes by it.
    const created_at = now();
    const made = resolve(fixture, new Date(), lookup, String(s.preferences.time_format || "24h")).map((a): AiAction => ({
      ...a, id: id(), status: "proposed", error: null, result: null, remote: false, server: null, undoable: true, client: null, created_at
    }));
    s.actions.push(...made);
    this.save();
    return made;
  }

  private apply(action: AiAction): AiAction {
    const args = action.arguments as Record<string, any>;
    const undo: Undo[] = [];
    let result: Row | null = null;
    if (action.tool === "tasks_create") {
      result = this.write("Task", taskRow({ title: args.title, duration_minutes: args.duration_minutes ?? null, project_id: args.project_id ?? null, page_id: args.page_id ?? null, due_on: args.due_on ?? null, scheduled_at: args.scheduled_at ?? null, position: this.state.tasks.length, created_by: "Demo AI" }), "created", undo);
    } else if (action.tool === "tasks_update") {
      const task = this.state.tasks.find((t) => t.id === args.id);
      if (!task) return { ...action, status: "failed", error: "That task is gone." };
      const { id: _id, ...attrs } = args;
      result = this.changeTask(task, attrs, undo);
    } else if (action.tool === "events_create") {
      result = this.write("CalendarEvent", { id: id(), title: args.title, starts_at: args.starts_at, ends_at: args.ends_at, location: args.location ?? null, description: args.description ?? null, all_day: false, source: "aquamarine", tags: [], updated_at: now() } as CalendarEvent, "created", undo);
    }
    this.state.undo[action.id] = undo;
    return { ...action, status: "applied", result: result ? { id: result.id } : null };
  }

  // One decision on one action, as a single or batch request answers it.
  private decide(actionId: string, verb: DemoVerb): { status: number; action?: AiAction; error?: string } {
    const s = this.state;
    const at = s.actions.findIndex((a) => a.id === actionId);
    const action = s.actions[at];
    if (!action) return { status: 404, error: "Not found" };
    const from = verb === "undo" ? "applied" : verb === "reopen" ? "rejected" : "proposed";
    if (action.status !== from) return { status: 409, action, error: "This change was already decided." };
    const refused = verb === "undo" && this.undoRefusal(action);
    if (refused) return { status: 409, action, error: refused };
    const next = verb === "apply" ? this.apply(action) : verb === "undo" ? this.undo(action) : { ...action, status: verb === "reject" ? "rejected" as const : "proposed" as const };
    s.actions[at] = next;
    if (verb === "apply") keepActions(s.receipts, [next]);
    // Undoing a workflow's change makes the workflow ask again, as on the server.
    if (verb === "undo") for (const w of s.workflows) if (w.name === action.workflow_name && w.level === "auto") w.level = "ask";
    return { status: 200, action: next };
  }

  // A scripted run as it stands: one more reply paragraph every
  // PARAGRAPH_MS, then the fixture's proposals once the reply is whole.
  private runNow(started: Started): AiRun {
    if (started.run.status !== "running") return started.run;
    const paragraphs = started.fixture.reply;
    const shown = Math.min(paragraphs.length, Math.floor((Date.now() - started.at) / PARAGRAPH_MS));
    const reply = shown ? paragraphs.slice(0, shown).join("\n\n") : null;
    started.run = shown < paragraphs.length
      ? { ...started.run, reply }
      : { ...started.run, reply, status: "done", actions: this.play(started.fixture) };
    return started.run;
  }

  // Why a change can't be undone, in the server's words (`undo` in
  // routes/ai/executor.rs).
  private undoRefusal(action: AiAction): string | undefined {
    const steps = (this.state.undo[action.id] ?? []).map((step) => ({ ...step, row: this.list(step.type).find((r) => r.id === step.id) }));
    if (steps.some(({ row }) => !row)) return "What this change touched no longer exists.";
    if (steps.some(({ row, after }) => JSON.stringify(row) !== after)) return "This was edited after the change, so undo would lose that edit.";
    return undefined;
  }

  private undo(action: AiAction): AiAction {
    for (const step of (this.state.undo[action.id] ?? []).reverse()) {
      if (step.before) this.write(step.type, { ...step.before, updated_at: now() }, "updated");
      else {
        const row = this.list(step.type).find((r) => r.id === step.id);
        if (row) this.write(step.type, row, "deleted");
      }
    }
    delete this.state.undo[action.id];
    return { ...action, status: "undone" };
  }

  // One action can send a request for each task, as Undo does after Autoplan,
  // so requests of one kind less than a second apart count once.
  private count(kind: string) {
    if (kind !== this.counted.kind || Date.now() - this.counted.at > 1000) this.state.writes++;
    this.counted = { kind, at: Date.now() };
  }

  // The fetch stand-in.
  fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const method = (init.method || "GET").toUpperCase();
    const prefix = url.pathname.indexOf("/api/v1");
    const path = prefix >= 0 ? url.pathname.slice(prefix + "/api/v1".length) : url.pathname;
    let body: any = null;
    if (typeof init.body === "string") {
      try { body = JSON.parse(init.body); } catch { body = null; }
    }
    const file = path.match(/^\/attachments(?:\/([^/]+))?$/);
    if (file) {
      const answer = await answerFiles(this.storage, this.state.files ?? [], method, file[1], url.searchParams, init);
      if (!answer) return refuse(method === "GET" ? 404 : 403, NOT_IN_DEMO);
      if (answer.files) { this.state.files = answer.files; this.save(); }
      if (answer.status === 413) this.dispatchEvent(new CustomEvent("filerefused", { detail: url.searchParams.get("id") }));
      return new Response(answer.body, { status: answer.status, headers: { "Content-Type": answer.type ?? "application/json" } });
    }
    const records = path.match(/^\/extensions\/([^/]+)\/records\/([^/]+)(?:\/([^/]+))?$/);
    const headers = new Headers(init.headers);
    const byExtension = headers.get("X-Aquamarine-Extension") || headers.get("Authorization")?.match(/^Bearer demo-ext-(.+)/)?.[1] || null;
    if (records || path === "/about" || path === "/search") await this.loadRecords();
    // Nothing below waits, so `touched` holds this request's changes only.
    this.touched.clear();
    const answer = records
      ? this.records({ method, extension: records[1], collection: records[2], record: records[3], query: url.searchParams, body: body ?? {} })
      : this.answer(method, path, url.searchParams, body ?? {});
    if (method !== "GET" && answer.status < 400) {
      if (!path.startsWith("/ai/")) keepReceipt(this.state.receipts, { kind: byExtension ? "extension" : "you", name: byExtension, extension_id: byExtension }, [...this.touched.values()]);
      if (!byExtension && /^\/(tasks|pages|projects|calendar_events|captures)\b/.test(path) && !/\/suggestion_decisions\b/.test(path) && !body?.preview) this.count(`${method} ${path.replace(/^(\/\w+\/)[^/]+/, "$1")}`);
      this.save();
      this.dispatchEvent(new Event("write"));
    }
    return answer;
  };

  private samples: typeof import("./extension_records") | undefined;
  private async loadRecords() {
    this.samples ??= await import("./extension_records");
    if (this.state.records) return;
    this.state.records = this.samples.sampleRecords(this.state.day, this.state.tasks, this.state.events);
    this.save();
  }

  private records(request: RecordRequest): Response {
    const { method, extension, collection, record } = request;
    const { status, body } = this.samples!.answerRecords(this.state.records!, request);
    const action = ({ POST: "created", PATCH: "updated", DELETE: "deleted" } as const)[method];
    const changed = record ?? (status === 201 ? (body as StoredRecord).id : undefined);
    if (action && changed) this.touched.set(changed, { record_type: "ExtensionRecord", record_id: changed, action, fields: [], extension_id: extension, collection });
    return json(body, status);
  }

  // A record's present name and whether it is still there.
  private named = ({ record_type, record_id }: KeptItem) => {
    if (record_type === "ExtensionRecord") {
      const data = this.state.records?.find((r) => r.id === record_id)?.data;
      return { title: (data?.title ?? data?.name ?? null) as string | null, present: !!data };
    }
    const row = this.list(record_type as Kind).find((r) => r.id === record_id) as { title?: string; name?: string; archived_at?: string | null } | undefined;
    return { title: row?.title || row?.name || null, present: !!row && !row.archived_at };
  };

  // A run with its changes as they stand now, and its workflow with its last run and next start.
  private workflowRun(run: AiRun): AiRun {
    return { ...run, actions: run.actions.map((a) => this.state.actions.find((x) => x.id === a.id) ?? a) };
  }

  private workflow(w: Workflow): Workflow {
    const next = at(new Date(), RUN_AT);
    const last = this.state.runs.find((r) => r.id === w.last_run?.id);
    return {
      ...w, level: w.enabled ? w.level : "off", next_run_at: !w.enabled || w.level === "off" ? null : new Date(next) > new Date() ? next : at(addDays(new Date(), 1), RUN_AT),
      last_run: w.last_run && { ...w.last_run, undoable: !!last && this.workflowRun(last).actions.some((a) => a.status === "applied") }
    };
  }

  // Every sample run is done, so the filter "Done" keeps them all.
  private runsFor(q: URLSearchParams) {
    const text = (q.get("q") ?? "").toLowerCase();
    const since = q.get("days") ? Date.now() - Number(q.get("days")) * 86_400_000 : 0;
    if (q.get("before") || (q.get("result") && q.get("result") !== "done")) return [];
    return this.state.runs.filter((r) => (!q.get("workflow") || r.workflow?.id === q.get("workflow")) && new Date(r.created_at).getTime() >= since
      && `${r.workflow?.name} ${r.reply}`.toLowerCase().includes(text)).map((r) => this.workflowRun(r));
  }

  private answer(method: string, path: string, q: URLSearchParams, body: any): Response {
    const s = this.state;
    // The page's own build, so the app never asks to reload for a newer one.
    if (path.replace(/^\/demo/, "") === "/version") return json({ version: CLIENT_VERSION.version, commit: CLIENT_VERSION.commit, built_at: CLIENT_VERSION.builtAt, web_commit: CLIENT_VERSION.commit });
    if (path === "/channels" || path.startsWith("/channels/")) {
      const answer = answerChannels(s, method, path, q, body);
      return json(answer.body, answer.status);
    }
    if (method === "GET") {
      switch (path) {
        case "/server": return json({ name: "Aquamarine demo", sign_in: {}, sign_up: "closed" });
        case "/me": return json(this.me());
        case "/onboarding": return json({ done: true, at: null, answers: { uses: [], hours: null }, projects: s.projects.map((p) => p.name), preferences: s.preferences, member: { at: 0, answers: {}, follow_ups: {}, facts: [], done: true } });
        case "/today": return json(this.today(q.get("date") || undefined));
        case "/calendar": return json(this.calendar(q.get("from")!, q.get("to")!));
        case "/about": {
          const ref = q.get("ref") ?? "";
          const note = s.pages.find((p) => ref === `aquamarine/note-${p.id}`);
          const wiki = (body?: string | null) => !!note && linksAndTags(body ?? "").links.some((l) => l.toLowerCase() === note.title.toLowerCase());
          const row = (kind: string) => (r: { id: string; title?: string; name?: string }) => ({ kind, id: r.id, title: r.title ?? r.name ?? null });
          return json({ connections: [
            ...s.pages.filter((p) => p !== note && !p.archived_at && (refers(p.body, ref) || wiki(p.body))).map(row("note")),
            ...s.tasks.filter((t) => refers(t.notes, ref)).map(row("task")),
            ...s.projects.filter((p) => note && !p.archived_at && p.page_id === note.id).map(row("project")),
            // As on the server, a person's own hangouts and gifts aren't
            // listed for them.
            ...(s.records ?? []).filter(({ data = {} }) => ref === `people/${data.introduced_by}` || [data.credits, data.refs].some((refs) => Array.isArray(refs) && refs.includes(ref)))
              .map(({ id, extension_id, collection, data = {} }) => ({
                kind: `${extension_id}/${collection}`, id, title: data.name ?? data.summary ?? null,
                ...(Array.isArray(data.person_ids) && { of: `people/${data.person_ids[0]}` })
              }))
          ] });
        }
        case "/tasks": {
          const ref = q.get("reference");
          return json(s.tasks.filter((t) => (ref ? refers(t.notes, ref) : !t.parent_id)));
        }
        case "/projects": return json(q.get("archived") ? s.projects : s.projects.filter((p) => !p.archived_at));
        case "/pages": {
          if (Number(q.get("offset") || 0) > 0) return json([]);
          const ref = q.get("reference");
          return json(s.pages.filter((p) => (q.get("archived") || !p.archived_at) && (!ref || refers(p.body, ref))).map(({ body: _b, ...p }) => p));
        }
        case "/pages/daily": {
          const title = ymd(new Date());
          const page = s.pages.find((p) => p.title === title && p.kind === "page");
          if (page) return json({ ...page, created: false });
          let folder = s.pages.find((p) => p.kind === "folder" && p.title === "Daily notes");
          if (!folder) folder = this.write("Page", pageRow({ title: "Daily notes", kind: "folder" }), "created");
          const made = this.write("Page", pageRow({ title, parent_id: folder.id, date: title }), "created");
          this.save();
          return json({ ...made, created: true }, 201);
        }
        case "/changes": {
          const since = Number(q.get("since") || 0);
          const oldest = s.changes[0]?.id ?? s.cursor + 1;
          if (since < oldest - 1 && since < s.cursor) return json({ reset: true, cursor: s.cursor, more: false, changes: [] });
          return json({ cursor: s.cursor, changes: s.changes.filter((c) => c.id > since), more: false });
        }
        case "/search": {
          const query = (q.get("q") || "").toLowerCase();
          const hit = (text?: string | null) => !!query && (text || "").toLowerCase().includes(query);
          return json({
            query,
            pages: s.pages.filter((p) => !p.archived_at && (hit(p.title) || (p.kind !== "canvas" && hit(p.body)))),
            tasks: s.tasks.filter((t) => hit(t.title) || hit(t.notes)),
            projects: s.projects.filter((p) => hit(p.name)),
            routines: [],
            events: s.events.filter((e) => hit(e.title) || hit(e.location)),
            records: this.samples!.foundRecords(s.records!, q),
            messages: query ? foundMessages(s, query) : []
          });
        }
        case "/settings/tags": {
          const uses = new Map<string, number>();
          for (const tag of [...s.pages, ...s.tasks].flatMap((r) => r.tags || [])) uses.set(tag, (uses.get(tag) || 0) + 1);
          return json([...uses].map(([name, n]) => ({ id: name, name, color: "gray", uses: n })));
        }
        case "/settings/members": return json({ members: [{ id: "demo-member", role: "owner", user_id: DEMO_USER, name: "You", email_address: null, you: true, created_at: now() }], invitations: [], files: { used: 0, limit: 0 } });
        case "/extensions": return json([]);
        case "/collections": return json([LENT_BOOKS]);
        case "/collection_keys": return json({ public_key: null, keys: [], holders: [], people: [], collections_to_rekey: [] });
        case "/identity_key": return json({ identity_id: DEMO_USER, keys: [], grant: null, recovery_grant: null, devices: [], members: [], collection_keys: [] });
        case "/ai/settings": return json({ ai_enabled: false, ready: false, providers: [], servers: [], ai_instructions: "" });
        case "/ai/actions": {
          const status = q.get("status");
          if (q.get("auto_apply")) return json([]);
          return json(s.actions.filter((a) => (status === "undoable" ? a.status === "applied" : !status || a.status === status)));
        }
        case "/focus_sessions": return json(this.list("FocusSession"));
        case "/routines": case "/notifications": case "/calendar_feeds": case "/publishing_domains":
        case "/settings/connections": case "/settings/devices": case "/settings/webhooks": case "/settings/runners":
        case "/settings/passkeys": case "/web/watches": case "/view_feeds": case "/ai/services":
          return json([]);
        // The extensions that can be installed: none, beside those built in.
        case "/demo/extensions/index.json": return json([]);
        case "/workflows": return json(s.workflows.map((w) => this.workflow(w)));
        case "/workflows/tools": return json(WORKFLOW_TOOLS);
        case "/workflows/runs": return json(this.runsFor(q));
        // Every event is in /calendar; an extension reads its own here.
        case "/calendar_events": return json(!q.get("extension_id") ? [] : (s.events as (CalendarEvent & { record_id?: string })[])
          .filter((e) => ["extension_id", "record_id", "id"].every((k) => !q.has(k) || e[k as "id"] === q.get(k))));
        case "/agents": return json({ agents: [], next: null, workspace_count: 0 });
        case "/suggestion_decisions/counts": return json({});
        case "/corrections": return json([]);
        case "/rates": return json({ base: "EUR", date: null, rates: {} });
        case "/needs": return json({ items: waitingQuestions(s) });
        // What agents and other members do: the demo has none of them, so
        // these are always empty rather than refused, which would put an
        // error where the screen's list goes.
        case "/working": return json({ count: 0, items: [], next: null, finished: [] });
        case "/presence/away": return json({ away_since: null, held: [], waiting_for_device: 0, brief: null });
        case "/best_hours": return json({ best_hours: null });
        case "/stuck_tasks": return json({ stuck: [] });
        case "/follow_ups": return json({ follow_ups: [] });
        case "/related": return json({ notes: [] });
        case "/records/unseen": return json({ pages: [] });
        case "/activity": return json(activityPage(s.receipts, s.actions, this.named, q));
      }
      const workflowRuns = path.match(/^\/workflows\/([^/]+)\/(runs|try)$/);
      if (workflowRuns) return json(workflowRuns[2] === "try" ? null : this.runsFor(new URLSearchParams({ workflow: workflowRuns[1], before: q.get("before") ?? "" })));
      if (/^\/records\/[^/]+\/[^/]+\/marks$/.test(path)) return json({ seen_at: null, unseen: 0, marks: [] });
      const focus = path.match(/^\/focus_sessions\/([^/]+)$/);
      if (focus) {
        const found = this.list("FocusSession").find((f) => f.id === focus[1]);
        return found ? json(found) : refuse(404, "Not found");
      }
      const page = path.match(/^\/pages\/([^/]+)$/);
      if (page) {
        const found = s.pages.find((p) => p.id === page[1]);
        return found ? json(found) : refuse(404, "Not found");
      }
      if (/^\/pages\/[^/]+\/(suggestion_decisions|captures|ai_comments|versions)$/.test(path)) return json([]);
      if (path === "/ink") {
        const is = (key: "target_kind" | "target_id" | "extension_id", g: Record<string, unknown>) => !q.get(key) || g[key] === q.get(key);
        return json((s.ink ?? []).filter((g) => is("target_kind", g) && is("target_id", g) && is("extension_id", g) && g.id > (q.get("after") ?? ""))
          .sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, Number(q.get("limit")) || 50));
      }
      const task = path.match(/^\/tasks\/([^/]+)$/);
      if (task) {
        const found = s.tasks.find((t) => t.id === task[1]);
        return found ? json({ ...found, subtasks: s.tasks.filter((t) => t.parent_id === found.id) }) : refuse(404, "Not found");
      }
      const event = path.match(/^\/calendar_events\/([^/]+)$/);
      if (event) {
        const found = s.events.find((e) => e.id === event[1]);
        return found ? json(found) : refuse(404, "Not found");
      }
      const project = path.match(/^\/projects\/([^/]+)$/);
      if (project) {
        const found = s.projects.find((p) => p.id === project[1]);
        return found ? json(found) : refuse(404, "Not found");
      }
      const run = path.match(/^\/ai\/runs\/([^/]+)$/);
      if (run) {
        const found = this.runs.get(run[1]);
        return found ? json(this.runNow(found)) : refuse(404, "Not found");
      }
      return refuse(404, NOT_IN_DEMO);
    }
    return this.change(method, path, body);
  }

  private change(method: string, path: string, body: any): Response {
    const s = this.state;
    const known = <T extends Row>(rows: T[]) => (body?.id ? rows.find((r) => r.id === body.id) : undefined);
    if (path === "/me" && method === "PATCH") {
      if (body.preferences) s.preferences = { ...s.preferences, ...body.preferences };
      if (body.extension_approvals) s.preferences = { ...s.preferences, extensions: withApprovals(s.preferences.extensions, body.extension_approvals) };
      return json(this.me());
    }
    // An extension turned on again asks for a new token.
    if (path === "/settings/devices" && body.extension_id) return json({ id: id(), token: `demo-ext-${body.extension_id}` }, 201);
    if (path === "/tasks" && method === "POST") {
      const kept = known(s.tasks);
      if (kept) return json(kept);
      const { tag_names: _t, subtasks: sent = [], ...attrs } = body;
      const task = this.write("Task", taskRow({ position: s.tasks.length, ...attrs, title: String(attrs.title || "").trim() || "Untitled" }), "created");
      const subtasks = sent.map((sub: { id: string; title: string }) => this.write("Task", taskRow({ position: s.tasks.length, ...sub, parent_id: task.id }), "created"));
      return json(sent.length ? { ...task, subtasks } : task, 201);
    }
    if (path === "/tasks/reorder") {
      for (const t of s.tasks) if (body.ids?.includes(t.id)) this.changeTask(t, { position: body.ids.indexOf(t.id), ...(body.board_column != null ? { board_column: body.board_column } : {}) });
      return json(null, 204);
    }
    if (path === "/tasks/autoplan") {
      const plan = planTasks(s.tasks, s.events, s.preferences, body);
      if (!plan.preview) {
        for (const p of plan.placements) this.changeTask(s.tasks.find((t) => t.id === p.id)!, { scheduled_at: p.scheduled_at, duration_minutes: p.duration_minutes });
      }
      return json(plan);
    }
    if (path === "/captures") {
      const bullet = /^\s*(?:[-*•]|\d+[.)]|\[ \]|\[x\])\s+/i;
      const lines = String(body.text || "").split("\n").map((l) => l.trim()).filter(Boolean);
      const picked = lines.some((l) => bullet.test(l)) ? lines.filter((l) => bullet.test(l)) : lines;
      const tasks = picked.map((line) => this.write("Task", taskRow({ title: line.replace(bullet, ""), position: s.tasks.length, page_id: body.page_id ?? null, source_anchor: body.source_anchor ?? null }), "created"));
      return json({ tasks }, 201);
    }
    if (path === "/parse") {
      return json({ title: String(body.text || "").trim(), due_on: null, scheduled_at: null, duration_minutes: null, priority: 0, tags: [], project_id: null, recurrence: null, location: null });
    }
    const taskAction = path.match(/^\/tasks\/([^/]+)\/(complete|wont_do|reopen|pause|resume|unschedule)$/);
    if (taskAction) {
      const task = s.tasks.find((t) => t.id === taskAction[1]);
      if (!task) return refuse(404, "Not found");
      const attrs: Record<string, Partial<Task>> = {
        complete: { status: "done", completed_at: now(), paused_at: null },
        wont_do: { status: "wont_do", completed_at: null, paused_at: null },
        reopen: { status: "inbox", completed_at: null },
        pause: { paused_at: now() }, resume: { paused_at: null },
        unschedule: { scheduled_at: null }
      };
      return json(this.changeTask(task, attrs[taskAction[2]]));
    }
    const time = path.match(/^\/tasks\/([^/]+)\/times(?:\/([^/]+))?$/);
    if (time) {
      const task = s.tasks.find((t) => t.id === time[1]);
      if (!task) return refuse(404, "Not found");
      const { id: added, ...set } = body ?? {};
      return json(this.changeTask(task, withTime(task, time[2] ?? added ?? id(), method === "DELETE" ? null : set, !time[2])));
    }
    const task = path.match(/^\/tasks\/([^/]+)$/);
    if (task) {
      const found = s.tasks.find((t) => t.id === task[1]);
      if (!found) return refuse(404, "Not found");
      if (method === "DELETE") {
        const subtasks = s.tasks.filter((t) => t.parent_id === found.id);
        if (body?.only_subtasks && (body.only_subtasks.includes(found.parent_id) || subtasks.some((t) => !body.only_subtasks.includes(t.id)))) return refuse(409, "This was edited after the change, so undo would lose that edit.");
        for (const sub of subtasks) this.write("Task", sub, "deleted");
        this.write("Task", found, "deleted");
        return json(null, 204);
      }
      const { base_updated_at: _b, tag_names: _t, time_id: _i, this_one_only: _o, ...attrs } = body;
      return json(this.changeTask(found, attrs));
    }
    if (path === "/projects" && method === "POST") {
      const kept = known(s.projects);
      if (kept) return json(kept);
      return json(this.write("Project", { id: body.id || id(), name: body.name || "Untitled", color: body.color || "blue", keyword: null, page_id: null, position: s.projects.length, archived_at: null, updated_at: now() } as Project, "created"), 201);
    }
    if (path === "/projects/reorder") {
      for (const p of s.projects) if (body.ids?.includes(p.id)) this.write("Project", { ...p, position: body.ids.indexOf(p.id) }, "updated");
      return json(null, 204);
    }
    const project = path.match(/^\/projects\/([^/]+)(?:\/(archive|restore))?$/);
    if (project) {
      const found = s.projects.find((p) => p.id === project[1]);
      if (!found) return refuse(404, "Not found");
      if (method === "DELETE") {
        for (const t of s.tasks.filter((t) => t.project_id === found.id)) this.changeTask(t, { project_id: null });
        this.write("Project", found, "deleted");
        return json(null, 204);
      }
      const attrs = project[2] === "archive" ? { archived_at: now() } : project[2] === "restore" ? { archived_at: null } : body;
      return json(this.write("Project", { ...found, ...attrs, updated_at: now() }, "updated"));
    }
    if (path === "/pages" && method === "POST") {
      const kept = known(s.pages);
      if (kept) return json(kept);
      return json(this.write("Page", pageRow({ ...(body.id ? { id: body.id } : {}), title: body.title ?? "", body: body.body ?? "", kind: body.kind ?? "page", parent_id: body.parent_id ?? null, position: s.pages.length }), "created"), 201);
    }
    const pageAction = path.match(/^\/pages\/([^/]+)\/(archive|restore|favorite|duplicate)$/);
    if (pageAction) {
      const page = s.pages.find((p) => p.id === pageAction[1]);
      if (!page) return refuse(404, "Not found");
      const verb = pageAction[2];
      if (verb === "duplicate") return json(this.write("Page", pageRow({ ...page, id: id(), title: `${page.title} copy` }), "created"), 201);
      const attrs = verb === "archive" ? { archived_at: now() } : verb === "restore" ? { archived_at: null } : { favorite: !page.favorite };
      return json(this.changePage(page, attrs));
    }
    const page = path.match(/^\/pages\/([^/]+)$/);
    if (page) {
      const found = s.pages.find((p) => p.id === page[1]);
      if (!found) return refuse(404, "Not found");
      if (method === "DELETE") {
        this.write("Page", found, "deleted");
        return json(null, 204);
      }
      const { base_updated_at: _b, tag_names: _t, ...attrs } = body;
      return json(this.changePage(found, attrs));
    }
    if (path === "/calendar_events" && method === "POST") {
      const kept = known(s.events);
      if (kept) return json(kept);
      return json(this.write("CalendarEvent", { tags: [], all_day: false, location: null, description: null, ...body, id: body.id || id(), source: "aquamarine", updated_at: now() } as CalendarEvent, "created"), 201);
    }
    const event = path.match(/^\/calendar_events\/([^/]+)$/);
    if (event) {
      const found = s.events.find((e) => e.id === event[1]);
      if (!found) return refuse(404, "Not found");
      if (method === "DELETE") {
        this.write("CalendarEvent", found, "deleted");
        return json(null, 204);
      }
      return json(this.write("CalendarEvent", { ...found, ...body, id: found.id, updated_at: now() }, "updated"));
    }
    if (path === "/ink" && method === "POST") {
      const field = { page: "body", task: "notes", event: "block" }[body.target_kind as string] ?? "record";
      const group = { field, ...body, id: body.id || id(), user_id: DEMO_USER, updated_at: now() };
      s.ink = [...(s.ink ?? []).filter((g) => g.id !== group.id), group];
      return json(group, 201);
    }
    if (path.startsWith("/ink/") && method === "DELETE") {
      s.ink = (s.ink ?? []).filter((g) => g.id !== path.slice("/ink/".length));
      return json(null, 204);
    }
    // Reports that a note is on screen or was read, for other members and
    // agents; the demo has neither, so there is nothing to keep.
    if (/^\/records\/[^/]+\/[^/]+\/(viewing|seen)$/.test(path)) return json(null, 204);
    const workflow = path.match(/^\/workflows\/([^/]+)$/);
    if (workflow && (method === "PATCH" || method === "DELETE")) {
      const n = s.workflows.findIndex((w) => w.id === workflow[1]);
      if (n < 0) return refuse(404, "Not found");
      if (method === "DELETE") {
        const [gone] = s.workflows.splice(n, 1);
        s.runs = s.runs.filter((r) => r.workflow?.id !== gone.id);
        return json(null, 204);
      }
      s.workflows[n] = { ...s.workflows[n], ...body };
      return json(this.workflow(s.workflows[n]));
    }
    if (path === "/notifications/read_all") return json([]);
    if (/^\/notifications\/[^/]+$/.test(path)) return json(null, 204);
    const decisions = path.match(/^\/pages\/([^/]+)\/suggestion_decisions(?:\/([^/]+))?$/);
    if (decisions) return method === "DELETE" ? json(null, 204) : json({ id: decisions[2] ?? id(), page_id: decisions[1], ...body, created_at: now() }, decisions[2] ? 200 : 201);
    if (path === "/focus_sessions" && method === "POST") {
      const task = body.task_id ? s.tasks.find((t) => t.id === body.task_id) : undefined;
      const session: FocusSession = {
        id: id(), task_id: task?.id ?? null, task_title: task?.title ?? null, started_at: body.started_at || now(), ended_at: null,
        planned_minutes: Number(body.planned_minutes) || 25, outcome: null, auto_extend: false, task_scheduled_at: task?.scheduled_at ?? null
      };
      return json(this.write("FocusSession", session, "created"), 201);
    }
    const focus = path.match(/^\/focus_sessions\/([^/]+)(\/finish)?$/);
    if (focus) {
      const found = this.list("FocusSession").find((f) => f.id === focus[1]) as FocusSession | undefined;
      if (!found) return refuse(404, "Not found");
      if (focus[2]) {
        const ended = this.write("FocusSession", { ...found, ended_at: body.ended_at || now(), outcome: body.outcome === "finished" ? "finished" : "stopped" }, "updated");
        const task = found.task_id ? s.tasks.find((t) => t.id === found.task_id) : undefined;
        if (task && (body.then === "done" || body.then === "done_now")) this.changeTask(task, { status: "done", completed_at: now() });
        return json(ended);
      }
      const planned = body.delta != null && (body.if_planned_minutes == null || body.if_planned_minutes === found.planned_minutes)
        ? found.planned_minutes + Number(body.delta) : found.planned_minutes;
      return json(this.write("FocusSession", { ...found, planned_minutes: planned, ...(body.auto_extend != null ? { auto_extend: !!body.auto_extend } : {}) }, "updated"));
    }
    if (path === "/ai/runs" && method === "POST") {
      const fixture = FIXTURES.find((f) => f.prompt === body.prompt);
      if (!fixture) return refuse(403, NOT_IN_DEMO);
      const run: AiRun = { id: id(), conversation_id: id(), prompt: fixture.prompt, reply: null, status: "running", error: null, question: null, actions: [], created_at: now() };
      const started = { fixture, run, at: Date.now() };
      this.runs.set(run.id, started);
      return json(this.runNow(started), 201);
    }
    const cancel = path.match(/^\/ai\/runs\/([^/]+)\/cancel$/);
    if (cancel && method === "POST") {
      const found = this.runs.get(cancel[1]);
      if (!found) return refuse(404, "Not found");
      if (this.runNow(found).status === "running") found.run = { ...found.run, status: "cancelled" };
      return json(found.run);
    }
    if (path === "/ai/actions/batch" && method === "POST") {
      const verbs: Record<string, DemoVerb> = { accept: "apply", skip: "reject", undo: "undo", reopen: "reopen" };
      const verb = verbs[body.decision];
      if (!verb || !Array.isArray(body.ids)) return refuse(422, "Unknown decision.");
      return json({ results: (body.ids as string[]).map((actionId) => ({ id: actionId, ...this.decide(actionId, verb) })) });
    }
    const edited = path.match(/^\/ai\/actions\/([^/]+)$/);
    if (edited && method === "PATCH") {
      const at = s.actions.findIndex((a) => a.id === edited[1]);
      const action = s.actions[at];
      if (!action) return refuse(404, "Not found");
      if (action.status !== "proposed") return json({ error: "This change was already decided.", action }, 409);
      s.actions[at] = { ...action, arguments: { ...action.arguments, ...body.arguments } };
      return json(s.actions[at]);
    }
    const decided = path.match(/^\/ai\/actions\/([^/]+)\/(apply|reject|undo)$/);
    if (decided) {
      const out = this.decide(decided[1], decided[2] as DemoVerb);
      return out.status === 404 ? refuse(404, "Not found") : json(out.status === 200 ? out.action : { error: out.error, action: out.action }, out.status);
    }
    // The app keeps these itself while `/needs` names none.
    if (/^\/needs\/snoozes\/[^/]+$/.test(path)) return json(null, 204);
    return refuse(403, NOT_IN_DEMO);
  }
}
