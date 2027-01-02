import type { Calendar, CalendarEvent, FocusThen, JournalSource, Notification, Page, PageKind, Project, Routine, RoutineAttrs, RoutineStep, SheetPress, Task, TaskTime } from "../types";
import { clockNow, parseTime, workspaceToday } from "../format";
import type { OutboxDb } from "../outbox_db";
import { EVENT_FIELDS, PAGE_FIELDS } from "../sealing";
import { occurrencesIn } from "../recurrence";
import { allDayDays, validTimezone } from "../zone";
import { derivedFields, linkTargets } from "../markdown";
import { referencesIn } from "../references";
import { canvasTexts, fileNotes, parseCanvas } from "../canvas/model";
import { NO_FORMS, otherForms, type WordForms } from "../word_forms";
import { blockMinutes } from "../task_times";

export const SYNC_EVERY = 30000;
// While the window is visible and focused, so another member's or device's
// change shows within seconds. Only one tab of a browser has focus, so
// several open tabs add one fast poller at most.
export const FOCUSED_SYNC_EVERY = 5000;
// A snapshot older than this is refetched in full on start; the server
// prunes the change feed after 90 days, and the page list is capped.
export const REFRESH_EVERY = 24 * 60 * 60 * 1000;
export const CALENDARS_KEPT = 12;
// The most days in one answer from the server, which cuts a longer range.
export const CALENDAR_DAYS = 31;
export const RECENT_WORKSPACES = 5;
export const CONFLICT_COPY = " (conflict copy)";
// Preferences whose writes do not draw screens again: the pane layout is
// saved on every change of route, and only the workspace reads it, from
// its own copy. useStore does not hear QUIET_CHANGE; subscribe does.
export const QUIET_PREFS = new Set(["layout"]);
export const QUIET_CHANGE = "quiet-change";
export const UNSENT_NOTE = "Not added: this note has edits that haven't synced yet.";

export function editingText() {
  const el = typeof document === "undefined" ? null : document.activeElement;
  return el instanceof HTMLElement && (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "INPUT");
}
// A focus session started without a task or a length.
export const FOCUS_MINUTES = 25;
// The notification this device adds while crash reports are unanswered.
export const CRASH_NOTICE_ID = "crash-reports-notice";
export const CRASH_NOTICE_KEY = "aquamarine.crash-notice";
// Notifications that only inform, which the bell's count leaves out. Every
// other kind, including ones the server adds later, counts.
export const isRoutineNotification = (n: Notification) => n.kind === "extension_updated";
// The server's longest leads, in milliseconds. A reminder made before the
// server sent `starts_at` counts as started once its lead has passed.
const LEAD_MAX: Record<string, number> = { event_reminder: 60 * 60_000, task_reminder: 7 * 24 * 60 * 60_000 };
// A task with only a due day is "Due …" and never starts.
const legacyStart = (n: Notification) => (n.body?.startsWith("Starts at ") ? (parseTime(n.created_at)?.getTime() ?? NaN) + (LEAD_MAX[n.kind] ?? NaN) : NaN);
// Whether the time a reminder gives has passed.
export const startPassed = (n: Notification) => clockNow() >= (parseTime(n.data?.starts_at)?.getTime() ?? legacyStart(n));
// An event that has started needs nothing more, unlike a task.
export const eventStarted = (n: Notification) => n.kind === "event_reminder" && startPassed(n);
// A reminder without `ends_at` counts as over a day after its event's start.
export const eventEnded = (n: Notification) =>
  n.kind === "event_reminder" && clockNow() >= (parseTime(n.data?.ends_at)?.getTime() ?? (parseTime(n.data?.starts_at)?.getTime() ?? legacyStart(n)) + 24 * 60 * 60_000);
export const needsAttention = (n: Notification, started = eventStarted(n)) => n.read_at == null && !isRoutineNotification(n) && !started;
// Kinds whose notifications of one workflow share a row, and count as one.
const FOLDED = ["workflow_review", "workflow_failed", "workflow_paused"];
// The path of a failure also names its run, which differs each time.
export const notificationRow = (n: Notification) => (FOLDED.includes(n.kind) && n.path ? `${n.kind} ${n.path.replace(/&run=[^&]*/, "")}` : n.id);
// `memory::ALWAYS_LIMIT` on the server, in code points.
export const MEMORY_LIMIT = 2000;

export { blockMinutes };

// A task's calendar block in epoch milliseconds, when it is scheduled.
export function taskBlock(task: Task): { start: number; end: number } | null {
  if (!task.scheduled_at) return null;
  const start = Date.parse(task.scheduled_at);
  return { start, end: start + blockMinutes(task) * 60000 };
}
// The server keeps daily notes under this page and starts them from this
// template; a note made offline follows the same layout.
export const DAILY_FOLDER = "Daily notes";
export const DAILY_TEMPLATE = "Daily note";
// Weekly notes are made only here, the same way.
export const WEEKLY_FOLDER = "Weekly notes";
export const WEEKLY_TEMPLATE = "Weekly note";
// The top-level folder for the notes the app, the assistant and extensions
// keep for themselves, such as the memory note (pages.rs SYSTEM_FOLDER).
export const SYSTEM_FOLDER = "System";
export const MEMORY_TITLE = "Memory";

export interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key?(index: number): string | null;
  readonly length?: number;
}

export function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; }
  };
}

// This device's copy of one workspace, kept per server and workspace: its
// records, where its change feed stands, its encrypted link index, the ids of
// the records merged into another, and its own collections.
export const COPY = ["snapshot", "cursor", "refreshed_at", "link_index", "merges", "own_collections"] as const;
// Sent when a workspace's copy is forgotten, null when every copy is, so
// copies kept elsewhere (extensions/record_copy.ts) go with it.
export const COPY_FORGOTTEN = "copy-forgotten";
export type CopyForgotten = { server: string | null; account: string } | null;
export type CopyPart = (typeof COPY)[number];

// Each tab keeps its outbox under `server|workspace|person|tab-<id>` and
// holds the lock TAB_LOCK + id while it is open. An outbox whose tab holds
// no lock is left over from a closed tab; the next tab for the same
// workspace and person takes it over. One without a tab part is from a
// version before.
export const TAB_LOCK = "aquamarine:tab:";
// Where one window asks the others for the files and changes that only they
// hold (StoreSaved.heldElsewhere). Each window that holds a TAB_LOCK answers,
// also with none.
export const WINDOWS = "aquamarine:windows";
// Each window also holds this lock + `<tab id>|<workspace>` for the workspace
// it has open, which names one that doesn't answer. `|<workspace>` follows for
// each other one that it still holds something of in memory only.
export const WINDOW_LOCK = "aquamarine:window:";
export interface HeldAsk { ask: string; server: string; person: string }
// `unsent`: a window of an earlier version leaves it out.
export interface HeldAnswer { answer: string; tab: string; held: [account: string, files: string[]][]; unsent?: Unkept }
// Lists of changes and captures that a window couldn't keep on this device,
// under the keys they would have, each with what tells its items apart.
export type Unkept = [key: string, items: string[]][];
export const baseOf = (key: string) => key.replace(/\|tab-[^|]*$/, "");
// The person part of an outbox kept on leaving before the person was known;
// the next tab to load an outbox for that workspace takes it over.
export const UNKNOWN_PERSON = "?";
// The person who last used a workspace on this device. It stays through a
// sign-out, and goes with that person's kept writes for the workspace.
export const lastPerson = (server: string, account: string) => `last_person:${server}|${account}`;
interface Locks {
  request(name: string, options: { ifAvailable?: boolean }, run: (lock: unknown) => Promise<unknown>): Promise<unknown>;
  query(): Promise<{ held?: { name?: string; clientId?: string }[] }>;
}
// Without the Web Locks API this is taken to be the only tab.
export function webLocks(): Locks | null {
  return (typeof navigator !== "undefined" && (navigator as { locks?: Locks }).locks) || null;
}
// Joins outboxes in the order their writes were queued (`at`), keeping each
// outbox's own order. Writes kept before `at` was recorded go first.
export function byAge(lists: unknown[][]): unknown[] {
  const at = (e: unknown) => (e as { at?: number }).at ?? 0;
  const next = lists.map(() => 0);
  const out: unknown[] = [];
  for (;;) {
    let pick = -1;
    lists.forEach((list, i) => {
      if (next[i] < list.length && (pick < 0 || at(list[next[i]]) < at(lists[pick][next[pick]]))) pick = i;
    });
    if (pick < 0) return out;
    out.push(lists[pick][next[pick]++]);
  }
}

// Points queued writes at the server's id for a record made on this device.
export function relink(entries: Entry[], local: string, id: string) {
  for (const entry of entries) {
    if ("id" in entry && entry.id === local) entry.id = id;
    if ("ids" in entry) entry.ids = entry.ids.map((i) => (i === local ? id : i));
    if ("made_from" in entry && entry.made_from) entry.made_from = entry.made_from.map((i) => (i === local ? id : i));
    if ("only" in entry && entry.only) entry.only = entry.only.map((i) => (i === local ? id : i));
    if ("unless" in entry && entry.unless) entry.unless = entry.unless.map((i) => (i === local ? id : i));
    if ("task_id" in entry && entry.task_id === local) entry.task_id = id;
    if ("parent_id" in entry && entry.parent_id === local) entry.parent_id = id;
    if (entry.kind === "capture" && entry.from?.pageId === local) entry.from.pageId = id;
    // The filters of Lists and of saved views.
    const filters = entry.kind === "prefs" ? [entry.prefs.task_filter] : entry.kind === "views" ? Object.values(entry.changes).map((view) => view?.filter) : [];
    for (const filter of filters as (Record<string, unknown> | undefined)[]) if (filter?.project_id === local) filter.project_id = id;
    if ("attrs" in entry) {
      const attrs = entry.attrs as Record<string, unknown>;
      for (const key of ["parent_id", "project_id", "page_id", "series_id", "time_id"]) if (attrs[key] === local) attrs[key] = id;
      if (entry.kind === "routine.create" || entry.kind === "routine.update") {
        for (const step of entry.attrs.steps_attributes || []) if (step.page_id === local) step.page_id = id;
      }
    }
  }
}

export function keptEntries(text: string | null): unknown[] | null {
  try {
    const list = JSON.parse(text || "null")?.outbox;
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

// Why a tab leaves its workspace. Only a switch and a sign-out can still
// reach the server for it.
export type Leave = "switch" | "signout" | "unauthenticated" | "gone" | "token";

// See Store.updatePage.
export interface PageWrite { base?: string | undefined; restored?: string | undefined; whenRefused?: (() => void) | undefined }

// The note ids a page links to and the page ids that link to it.
export interface LinkEdges { out: Set<string>; in: Set<string> }

export interface StoreOptions {
  fetch?: typeof globalThis.fetch | undefined;
  deviceName?: string;
  // This tab's own storage (sessionStorage), which a reload keeps.
  session?: Storage | undefined;
  // The workspace the page was opened for, ahead of the one this tab had.
  account?: string | null;
  // A window beside the desktop app's main one (the launcher): it takes
  // over no outbox but its own, as a second copy of the app does.
  ownOutbox?: boolean;
  // Where unsent writes are kept, in place of the app's IndexedDB outbox.
  outbox?: OutboxDb;
}

// Text kept in the snapshot sealed with the workspace's key for pages or
// events, bound to `id`. `loaded`: a page's body is its own, not a blank
// stand-in for one never fetched.
// A queued write this device had no collection key to seal is kept sealed
// to the device key instead: `device` and `ephemeral_public_key` are set,
// and `key_version` is 0.
export interface SavedSeal { id: string; ciphertext: string; key_version: number; loaded?: boolean; device?: string; ephemeral_public_key?: string }
// The records a held delete took out or changed (Store.holds), as they were.
// `under`: the subtask lists it was taken out of, and where. `projectTasks`:
// the tasks a held project's delete took out of it.
export interface Held { tasks: Task[]; children: [string, Task[]][]; under: { parent: string; at: number; sub: Task }[]; projects: Project[]; projectTasks: string[]; routines: Routine[] }
export type Sealable = "pages" | "calendar_events";

// How long leaving a workspace waits for a sealed save of the outbox, a
// capture message being kept, or the kept outbox being read.
export const HOLD_WAIT = 3000;
// How long a plain save's records copy waits after the last change, so a
// run of changes writes it once and after the interaction (see snapshot).
// It then waits for an idle moment, at most RECORDS_IDLE_WAIT.
export const RECORDS_DELAY = 500;
export const RECORDS_IDLE_WAIT = 1000;
// How many newer saves `savesDone` waits for after the one in flight.
export const SAVE_PASSES = 4;
// How long a switch or sign-out waits for the answer to the write being
// sent. A write still unanswered then is kept and sent again later.
export const SEND_WAIT = 10000;
// Marks a queued write that had to be sealed to be kept and could not be.
export const WITHHELD = Symbol("withheld");
export const SWITCHED = "Not saved: the workspace changed.";
// Why a write is held: this device cannot seal it yet. It is sent once the key arrives.
export const KEY_WAIT = "waiting for this device's key";
export const KEY_LOST = "this device no longer has the key this edit was kept for";
export const DROPPED = "dropped_notes";
export const DROPPED_KEPT = 200;
// How many times a locked keychain is asked for the session token at launch.
export const KEYCHAIN_TRIES = 3;
export const KEYCHAIN_LOCKED = "Unlock your keychain to sync.";

// A write waiting for the server. Entries flush in order; an id that
// starts with `local-` is a record made on this device and is replaced by
// the server's id once its create flushes. `sealed`: the entry's text, as
// restored from the snapshot and not yet opened on this device. `uid`: the
// id a create sends on every attempt, so a retry makes no duplicate.
// `tried`: a create, a change of a task's notes or a star that was sent at
// least once, so the server may have it. `refused`: why
// the server refused a create; its record stays on this device as a draft,
// and the create waits until the person tries again or discards it.
// `at`: when it was queued, which orders the outboxes of several tabs.
// `retryAt`: a write the server refused for now, with `retries` so far, is
// not sent again before then.
export type Entry = { sealed?: SavedSeal; tried?: boolean; refused?: string; at?: number; retries?: number; retryAt?: number } & (
  // `made_from`: the tasks and events whose text the new record takes over.
  | { kind: "task.create"; id: string; uid: string; attrs: Partial<Task>; made_from?: string[] }
  | ({ kind: "task.update"; id: string; attrs: Partial<Task> } & NotesEdit)
  | { kind: "task.complete" | "task.wont_do" | "task.reopen" | "task.pause" | "task.resume"; id: string }
  | { kind: "task.unschedule"; id: string; time?: string | undefined }
  | { kind: "task.time"; id: string; time: string; set: Partial<TaskTime> | null; add?: boolean }
  // `only`: refused while it has a subtask not among these. `unless`: not
  // sent once the server refused a write to one of these records.
  | { kind: "task.delete"; id: string; only?: string[]; unless?: string[] }
  | { kind: "task.reorder"; ids: string[] }
  // `more`: the local tasks shown for the second and later lines, in order.
  | { kind: "capture"; id: string; uid: string; text: string; from?: JournalSource; more?: string[] }
  // `unless` as for task.delete.
  | { kind: "page.create"; id: string; uid: string; title: string; body: string; parent_id?: string | null; page_kind?: PageKind; draft?: true; unless?: string[] }
  // `base_body`: the body the edit started from, for a body edit, and
  // `base_updated_at` the server's updated_at for it, when known.
  // `copy_uid`: the id of the conflict copy being made.
  // `keep_version`: the version this restores. The server keeps the replaced
  // text in the history, and that version too. `true` in an outbox from before.
  | { kind: "page.update"; id: string; attrs: Partial<Page>; base_body?: string; base_updated_at?: string | undefined; copy_uid?: string; keep_version?: string | true }
  | { kind: "page.archive"; id: string; confirm_takedown?: boolean }
  // `publish`: whether its public page comes back online; without it, it does
  // unless a restore with `false` left it offline. `unless` as for task.delete.
  | { kind: "page.restore"; id: string; publish?: boolean; unless?: string[] }
  // `on`: whether it is a favorite after this.
  | { kind: "page.favorite"; id: string; on?: boolean }
  | { kind: "project.create"; id: string; uid: string; attrs: Partial<Project> }
  | { kind: "project.update"; id: string; attrs: Partial<Project> }
  | { kind: "project.archive" | "project.restore"; id: string }
  // `unless`: not sent once the server refused to delete one of these tasks.
  | { kind: "project.delete"; id: string; unless?: string[] }
  | { kind: "project.reorder"; ids: string[] }
  | { kind: "routine.create"; id: string; uid: string; attrs: RoutineAttrs }
  | { kind: "routine.update"; id: string; attrs: RoutineAttrs }
  | { kind: "routine.archive" | "routine.restore" | "routine.delete"; id: string }
  | { kind: "focus.start"; id: string; task_id: string | null; planned_minutes: number; started_at: string }
  // `stretch_id`: sent on every attempt, so that the server adds the time once.
  | { kind: "focus.stretch"; id: string; delta: number; if_planned?: number; stretch_id?: string }
  | { kind: "focus.auto_extend"; id: string; on: boolean }
  | { kind: "focus.finish"; id: string; outcome: "finished" | "stopped"; then?: FocusThen | undefined; ended_at: string }
  | { kind: "notification.read"; id: string; read: boolean }
  | { kind: "notification.read_all" }
  | { kind: "event.create"; id: string; uid: string; attrs: Partial<CalendarEvent>; made_from?: string[] }
  // `external`: from a connected calendar, so its text is never encrypted.
  // `skip`: only this day is skipped or, without `on`, no longer skipped,
  // whatever other days the event skips by the time it is sent.
  | { kind: "event.update"; id: string; attrs: Partial<CalendarEvent>; external?: boolean; skip?: { day: string; on: boolean } }
  | { kind: "event.delete"; id: string }
  | { kind: "prefs"; prefs: Record<string, unknown> }
  // Changes to the `extensions` preference by id: an approval, or null to remove it.
  | { kind: "ext_approvals"; approvals: Record<string, unknown> }
  // Changes to the `saved_views` preference by id: the settings changed, a
  // cleared one null, or null for a view that is deleted.
  | { kind: "views"; changes: ViewChanges }
  // A card of Needs you, by key, put off until the day `back_on`; null takes that back.
  | { kind: "need.snooze"; key: string; back_on: string | null }
  // A press on a sheet of the AI. It holds ids and numbers, and no words.
  | { kind: "sheet"; run: string; press: SheetPress }
  | ({ kind: "ext_record" } & ExtensionRecordWrite));

// What a change of a task's notes is merged on. `base_notes`: the notes the
// edit started from, and `base_updated_at` the task's updated_at for them.
// Once the edit is merged with the server's notes these are the server's, and
// `first_notes` keeps the ones it started from, and `own_notes` the ones it
// was made with. `tried`: sent, and not known yet whether the server saved it.
export interface NotesEdit {
  base_notes?: string;
  first_notes?: string;
  own_notes?: string;
  base_updated_at?: string | undefined;
  tried?: boolean;
}

// A write to one of an extension's records, or to a task (collection
// "#tasks"), sent with that extension's own session. `body`: the request
// body as it goes to the server, already sealed for an end-to-end encrypted
// collection.
export interface ExtensionRecordWrite extends NotesEdit {
  ext: string;
  collection: string;
  record: string;
  op: "create" | "update" | "delete";
  body?: Record<string, unknown>;
  // For an update to an end-to-end encrypted record: the fields it changes,
  // sealed, which are merged into the record as the server has it when sent.
  changes?: { ciphertext: string; key_version: number };
}

// Sends queued extension record writes: the extension host, once it runs.
export interface ExtensionRecordSender {
  // Whether this device can send `ext`'s writes now: it runs here.
  ready(ext: string): boolean;
  send(write: ExtensionRecordWrite): Promise<void>;
  // The server refused the write and it was dropped.
  refused(write: ExtensionRecordWrite): void;
}

// Thrown by ExtensionRecordSender.send when the extension stopped meanwhile,
// once ready() answers false for it: its writes stay queued and the others
// go on.
export class ExtensionNotReady extends Error {}

// What Undo of a convert says when what it was made from is gone.
export const ORIGINAL_GONE = "The original was already deleted.";
export const withSkip = (days: string[] | undefined, { day, on }: { day: string; on: boolean }) => [...(days ?? []).filter((d) => d !== day), ...(on ? [day] : [])].sort();
export const isLocal = (id: unknown): id is string => typeof id === "string" && id.startsWith("local-");
export const isCreate = (e: Entry): e is Extract<Entry, { uid: string }> => "uid" in e;
export const localId = () => `local-${crypto.randomUUID()}`;
export const LOCAL_IDS = /local-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
// Every local id a create stands for: a capture of several lines has one per line.
export const madeIds = (e: Extract<Entry, { uid: string }>) => [e.id, ...(e.kind === "capture" ? e.more ?? [] : [])];
// The ids of the tasks a capture makes, as routes/captures.rs `task_id` has them.
export const capturedIds = (uid: string, count: number) => Promise.all(Array.from({ length: count }, async (_, i) => {
  const bytes = new Uint8Array(24);
  uid.replaceAll("-", "").match(/../g)!.forEach((hex, at) => { bytes[at] = parseInt(hex, 16); });
  new DataView(bytes.buffer).setUint32(20, i);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).slice(0, 16);
  hash[6] = (hash[6] & 15) | 64;
  hash[8] = (hash[8] & 63) | 128;
  return [...hash].map((b) => b.toString(16).padStart(2, "0")).join("").replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}));
// The records an entry names, which the server must have before it is sent.
export function names(e: Entry): unknown[] {
  const attrs = ("attrs" in e ? e.attrs : {}) as Record<string, unknown>;
  return ["id" in e ? e.id : null, "task_id" in e ? e.task_id : null, "parent_id" in e ? e.parent_id : null, attrs.parent_id, attrs.project_id, attrs.page_id, e.kind === "capture" ? e.from?.pageId : null, ...("unless" in e ? e.unless ?? [] : [])];
}
// Whether two writes are to the same record: a task's, or one of an
// extension's records.
export function sameRecord(a: Entry, b: Entry) {
  if (a.kind === "ext_record" || b.kind === "ext_record") {
    return a.kind === "ext_record" && b.kind === "ext_record" && a.ext === b.ext && a.collection === b.collection && a.record === b.record;
  }
  return a.kind.startsWith("task.") && b.kind.startsWith("task.") && "id" in a && "id" in b && a.id === b.id;
}
// Writes that change a record already on the server, so a 404 says another
// member deleted it.
const TASK_EDITS = new Set(["task.update", "task.complete", "task.wont_do", "task.reopen", "task.pause", "task.resume", "task.unschedule", "task.time"]);
export const editsRecord = (e: Entry) => TASK_EDITS.has(e.kind) || (e.kind === "ext_record" && e.op === "update");
export const DELETES = new Set(["task.delete", "project.delete", "routine.delete", "event.delete"]);
// How long a write the server refused for now waits before it is sent
// again, doubling each time up to the most.
export const RETRY_FIRST = 5000;
export const RETRY_MOST = 5 * 60 * 1000;
// The kinds of create whose record stays as a draft when refused.
export const DRAFTS = new Set(["task.create", "capture", "page.create"]);
const CAPTURE_BULLET = /^\s*(?:(?:[-*•]|\d+[.)])\s+(?:\[[ x]\]\s+)?|\[[ x]\]\s+)+/i;
// The server's `candidates` (routes/captures.rs): the lines a capture makes
// tasks of, the bulleted ones when any line has a bullet, each with the
// plain line directly above its list as its heading.
export function captureLines(text: string): { text: string; heading: string | null }[] {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.some((l) => CAPTURE_BULLET.test(l))) return lines.map((l) => ({ text: l, heading: null }));
  const picked: { text: string; heading: string | null }[] = [];
  let heading: string | null = null;
  lines.forEach((line, i) => {
    if (CAPTURE_BULLET.test(line)) picked.push({ text: line.replace(CAPTURE_BULLET, ""), heading });
    else if (CAPTURE_BULLET.test(lines[i + 1] ?? "")) heading = line.replace(/^#+/, "").replace(/[:：]+$/, "").trim() || null;
  });
  return picked;
}
// The server's `tag_slug`.
const tagSlug = (text: string) =>
  [...(text.toLowerCase().match(/[\p{Alphabetic}\p{N}_]+/gu) ?? []).join("-")].slice(0, 40).join("").replace(/-+$/, "");
// The server's `heading_context`: the project a heading names, or its tag.
// `projects` are the active ones in their order. The first whose own name or
// keyword it is comes before the only one with it as another name.
export function headingContext(heading: string | null, projects: Project[]): { project_id: string } | { tag: string } | null {
  if (!heading) return null;
  const slug = tagSlug(heading);
  const lower = heading.toLowerCase();
  const called = (name: string) => name.toLowerCase() === lower || (slug && tagSlug(name) === slug);
  const own = projects.find((p) => called(p.name) || (slug && p.keyword === slug));
  const others = own ? [] : projects.filter((p) => p.other_names?.some(called));
  const named = own ?? (others.length === 1 ? others[0] : undefined);
  if (named) return { project_id: named.id };
  return slug ? { tag: slug } : null;
}
// The `extensions` preference with approvals set, or removed where null.
export const withApprovals = (current: unknown, changes: Record<string, unknown>) => {
  const next: Record<string, unknown> = current && typeof current === "object" && !Array.isArray(current) ? { ...current } : {};
  for (const [id, approval] of Object.entries(changes)) {
    if (approval) next[id] = approval;
    else delete next[id];
  }
  return next;
};
export type ViewChanges = Record<string, Record<string, unknown> | null>;
// The same as `change_views` in the server's preferences.rs.
export const withViews = (current: unknown, changes: ViewChanges) => {
  const next = { ...(current as ViewChanges | undefined) };
  for (const [id, change] of Object.entries(changes)) {
    if (!change) delete next[id];
    else if (next[id] || change.source) next[id] = Object.fromEntries(Object.entries({ ...next[id], ...change }).filter(([, value]) => value != null));
  }
  return next;
};
// Page#rendered_body on the server.
export const renderTemplate = (body: string, title: string, date = workspaceToday()) => body.replaceAll("{{date}}", date).replaceAll("{{title}}", title);

// Accepting a device run's change after its note or record changed, as the
// server's actions.rs refuses it.
export const NOTE_READ_STALE = "This note changed after the update read it.";
export const RECORD_READ_STALE = "This record changed after the update read it.";

// Whether two of the server's times are the same instant: it sends milliseconds.
export const sameInstant = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && Date.parse(a) === Date.parse(b);

// What `theirs` has after `text`, when it is `text`, less the white space
// at its end, followed by lines of its own. Null otherwise.
function linesAfter(text: string, theirs: string) {
  const kept = text.trimEnd();
  if (!theirs.startsWith(kept)) return null;
  const added = theirs.slice(kept.length);
  return /^\r?\n/.test(added) && added.trim() ? added : null;
}

// `mine` with the lines `theirs` added after `base`, when that is all
// `theirs` changed. Null for any other change.
export function withAddedLines(base: string, theirs: string, mine: string) {
  const sent = mine.trimEnd();
  // `mine` already reached the server (the answer was lost) and the lines
  // were added to it there. Text cut from the end of `base` is not that.
  if (sent && !base.trimEnd().startsWith(sent) && linesAfter(mine, theirs) != null) return theirs;
  // Where the text of a note that was blank goes among other text is a guess.
  if (!base.trim()) return sent ? null : theirs;
  const added = linesAfter(base, theirs);
  if (added == null) return null;
  return sent ? `${sent}${added}` : added.replace(/^(\r?\n)+/, "");
}


// Resolves when `promise` settles or after `ms`, whichever comes first.
export function within(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); });
  return Promise.race([promise.then(() => {}, () => {}), timeout]).finally(() => clearTimeout(timer));
}

// Whether a saved snapshot holds notes or events sealed, locked, or saved
// without text that failed to seal. Nothing else in it counts.
export function copyKind(text: string): "sealed" | "plain" | null {
  try {
    const data = JSON.parse(text);
    const days = [...(data.today ? [data.today] : []), ...(data.calendars ?? []).flatMap(([, c]: [string, Calendar]) => c.days ?? [])];
    const records = [...(data.pages ?? []), ...days.flatMap((d: { events?: unknown[] }) => d.events ?? [])] as Record<string, unknown>[];
    return records.some((r) => r.sealed || r.locked || r.text_dropped) ? "sealed" : "plain";
  } catch {
    return null;
  }
}

// Adds an event to each day it overlaps, in the server's order: by start,
// and by id at the same start, so a save doesn't reorder them. A repeating one
// once for each of its occurrences in the days. An all-day event is on its
// own days, in `home`, the workspace's zone, when it names none.
export function placeEvent(days: { date: string; events: CalendarEvent[] }[], event: CalendarEvent, home: string) {
  if (!days.length) return;
  const dates = days.map((d) => d.date).sort();
  for (const one of occurrencesIn(event, dates[0], dates[dates.length - 1], home)) {
    const start = new Date(one.starts_at).getTime();
    const end = new Date(one.ends_at).getTime();
    const own = one.all_day && !Number.isNaN(start) ? allDayDays(one.starts_at, one.ends_at, validTimezone(one.timezone) ?? home) : null;
    for (const day of days) {
      const [y, m, d] = day.date.split("-").map(Number);
      const dayStart = new Date(y, m - 1, d).getTime();
      const dayEnd = new Date(y, m - 1, d + 1).getTime();
      if (own ? own.first <= day.date && day.date <= own.last : start < dayEnd && (end > dayStart || start >= dayStart)) {
        day.events = [...day.events, one].sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      }
    }
  }
}

// A command of the desktop app's Rust side (src-tauri/src/session_token.rs,
// lib.rs).
export async function keychain<T = void>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

export function pick(record: object, fields: readonly string[]) {
  return Object.fromEntries(fields.filter((f) => f in record).map((f) => [f, (record as Record<string, unknown>)[f]]));
}

export function withoutText<T extends object>(record: T, fields: readonly string[]) {
  const rest = { ...record } as Record<string, unknown>;
  for (const f of fields) delete rest[f];
  delete rest.locked;
  return rest;
}

// The text a queued write carries, which is kept sealed at rest while its
// collection is encrypted, and the entry without it. Null for a write
// with no text, or with text that is never encrypted.
export function splitEntry(entry: Entry): { collection: Sealable; text: Record<string, unknown>; rest: object } | null {
  if (entry.kind === "page.create") {
    const { title, body, ...rest } = entry;
    return { collection: "pages", text: { title, body }, rest };
  }
  if (entry.kind !== "page.update" && entry.kind !== "event.create" && !(entry.kind === "event.update" && !entry.external)) return null;
  const page = entry.kind === "page.update";
  const attrs = pick(entry.attrs, page ? PAGE_FIELDS : EVENT_FIELDS);
  const base = page && entry.base_body != null ? { base_body: entry.base_body } : {};
  if (!Object.keys(attrs).length && !("base_body" in base)) return null;
  const { base_body: _base, ...rest } = entry as Entry & { base_body?: string };
  return { collection: page ? "pages" : "calendar_events", text: { attrs, ...base }, rest: { ...rest, attrs: withoutText(entry.attrs, page ? PAGE_FIELDS : EVENT_FIELDS) } };
}

// Puts back the text splitEntry took out of `entry`.
export function joinEntry(entry: Entry, text: Record<string, unknown>) {
  if (entry.kind === "page.create") Object.assign(entry, text);
  else if ("attrs" in entry) {
    entry.attrs = { ...entry.attrs, ...(text.attrs as object) };
    if (entry.kind === "page.update" && typeof text.base_body === "string") entry.base_body = text.base_body;
  }
  delete entry.sealed;
}

export function byPosition(a: { position?: number; created_at?: string }, b: { position?: number; created_at?: string }) {
  const p = (a.position || 0) - (b.position || 0);
  return p !== 0 ? p : (a.created_at || "").localeCompare(b.created_at || "");
}

export function byRecent(a: { updated_at?: string }, b: { updated_at?: string }) {
  return (b.updated_at || "").localeCompare(a.updated_at || "");
}

// The words of a query, without the punctuation after them, as views.rs
// `words`. One without a letter or digit counts only when no word has any.
export function queryWords(q: string) {
  const words = q.split(/\s+/).filter(Boolean).map((word) => word.replace(/[,.;:!?]+$/, "") || word);
  const named = words.filter((word) => /[\p{L}\p{N}]/u.test(word));
  return named.length ? named : words;
}

function holdsEach(q: string, texts: (string | null | undefined)[], forms: WordForms) {
  const all = texts.map((t) => t?.toLowerCase() ?? "");
  return queryWords(q).every((word) => all.some((t) => t.includes(word) || forms.get(word)?.whole.test(t)));
}

// Whether `texts` together hold every word of `q`, which is in lower case,
// or another form of it.
export const holdsWords = (q: string, ...texts: (string | null | undefined)[]) => holdsEach(q, texts, otherForms(q));

// How well a record matches, as views.rs `match_rank`: the title is the
// query, then starts with it, then holds it, then the text holds it, then
// the title holds its separate words, then the title and text do together,
// then the same two with other forms of the words.
function matchRank(q: string, title: string | null | undefined, text: string | null | undefined) {
  const t = (title || "").toLowerCase();
  if (t === q) return 0;
  if (t.startsWith(q)) return 1;
  if (t.includes(q)) return 2;
  if (text?.toLowerCase().includes(q)) return 3;
  if (holdsEach(q, [t], NO_FORMS)) return 4;
  if (holdsEach(q, [t, text], NO_FORMS)) return 5;
  return holdsWords(q, t) ? 6 : 7;
}

// `rows` best match first, by the title and text `fields` reads, then in
// the order `then` gives. A row in `days` (ids), a daily note on the date the
// query names, ranks as a title that starts with the query, as views.rs
// `page_rank`.
export function byMatch<T extends { id: string }>(q: string, rows: T[], fields: (row: T) => [title: string | null | undefined, text?: string | null | undefined], then: (a: T, b: T) => number, days: Set<string> = new Set()): T[] {
  return rows
    .map((row) => ({ row, rank: Math.min(matchRank(q, ...fields(row)), days.has(row.id) ? 1 : 7) }))
    .sort((a, b) => a.rank - b.rank || then(a.row, b.row))
    .map(({ row }) => row);
}

// The lowercased names a page links to and its aliases: from the body once
// it is on this device, else from the server's columns, which an encrypted
// note leaves empty. Page objects are replaced, never changed, on update.
const NAMES = new WeakMap<Page, { links: Set<string>; aliases: string[]; refs: string[]; ids?: string[] }>();

// The links and references of one canvas text card, kept by its text: a
// canvas saved after a card moved or a stroke was drawn reads only the
// cards whose text changed.
const CARD_NAMES = new Map<string, { links: Set<string>; refs: string[] }>();
const CARD_NAMES_KEPT = 5000;
function cardNames(text: string) {
  let names = CARD_NAMES.get(text);
  if (!names) {
    if (CARD_NAMES.size >= CARD_NAMES_KEPT) CARD_NAMES.clear();
    CARD_NAMES.set(text, (names = { links: linkTargets(text), refs: referencesIn(text) }));
  }
  return names;
}
export function namesOf(page: Page) {
  let names = NAMES.get(page);
  if (!names && page.kind === "canvas" && page.body != null) {
    // A canvas links the notes on its file cards and those its text cards link.
    const canvas = parseCanvas(page.body);
    const files = canvas ? fileNotes(canvas) : { ids: [], titles: [] };
    const links = new Set(files.titles.map((t) => t.toLowerCase()));
    const refs = new Set<string>();
    for (const text of canvas ? canvasTexts(canvas) : []) {
      const card = cardNames(text);
      for (const l of card.links) links.add(l);
      for (const r of card.refs) refs.add(r);
    }
    names = { links, aliases: [], refs: [...refs], ids: files.ids };
    NAMES.set(page, names);
  }
  if (!names) {
    const loaded = page.body != null;
    const aliases = loaded ? derivedFields(page.body!).aliases : page.aliases ?? [];
    names = {
      links: loaded ? linkTargets(page.body!) : new Set((page.links || []).map((t) => t.trim().toLowerCase())),
      aliases: aliases.map((a) => a.trim().toLowerCase()).filter(Boolean),
      refs: loaded ? referencesIn(page.body!) : []
    };
    NAMES.set(page, names);
  }
  return names;
}

const KIND_ORDER: Record<string, number> = { section: 0, folder: 1, page: 2, canvas: 2 };

export function byTreeOrder(a: Page, b: Page) {
  return KIND_ORDER[a.kind || "page"] - KIND_ORDER[b.kind || "page"]
    || (a.position ?? 0) - (b.position ?? 0)
    || a.title.localeCompare(b.title);
}

// The routine fields as the local record shows them until the server
// answers: `steps_attributes` becomes the steps list, keeping each known
// step's learned prediction.
export function localRoutine(attrs: RoutineAttrs, known: RoutineStep[]): Partial<Routine> {
  const { steps_attributes: sent, ...rest } = attrs;
  if (!sent) return rest;
  const steps: RoutineStep[] = sent.filter((s) => !s._destroy).map((s, position) => {
    const was = known.find((k) => k.id != null && k.id === s.id);
    const estimated = s.estimated_seconds ?? was?.estimated_seconds ?? 300;
    const predicted = was && was.estimated_seconds === estimated ? was.predicted_seconds : estimated;
    return {
      ...(s.id !== undefined && { id: s.id }), name: s.name ?? was?.name ?? "", icon: s.icon ?? was?.icon ?? null, estimated_seconds: estimated, optional: s.optional ?? was?.optional ?? false,
      position, page_id: s.page_id === undefined ? was?.page_id ?? null : s.page_id, ...(predicted !== undefined && { predicted_seconds: predicted })
    };
  });
  return { ...rest, steps, predicted_seconds: steps.reduce((sum, s) => sum + (s.predicted_seconds || 0), 0) };
}
