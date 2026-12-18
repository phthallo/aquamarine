import { Api, ApiError, SERVER_ADDRESS_FORMAT, Superseded, serverAddress, type SignInResult } from "./api";
import type { Account, AiAction, AiContext, Calendar, CalendarDay, CalendarEvent, Change, FocusSession, FocusThen, JournalSource, Me, Member, NoticeAction, Notification, Page, PageKind, Project, Routine, RoutineAttrs, RoutineStep, SearchResults, Task, Today } from "./types";
import type { AutoplanPlacement, ImportResult, OnboardingStep, OnboardingUpdate, PagePublication, Publication, PublicationSettings, WebSignInProvider } from "./types";
import { fmtTime, isoDate, setDateFormat } from "./format";
import { canvasLinkTitle, fileName, setLinkStyle, withoutCopyNumber } from "./note_links";
import { dailyNotesOn, dateOrder } from "./date_phrases";
import { wasmLoaded, wasmReady } from "./wasm";
import { addDays, weekTitle } from "./calendar";
import { dayOf, instant, validTimezone } from "./zone";
import { focusMinutes } from "./today_timeline";
import { CORE, forgetKeyAnswers, forgetKeys, keysFor, loadedKeys, type Sealer } from "./collection_keys";
import { forgetLinkIndex } from "./link_index";
import { EVENT_FIELDS, NO_PAGE_KEY, PAGE_FIELDS, Sealing } from "./sealing";
import { occurrencesIn, writtenEvent } from "./recurrence";
import { derivedFields, linkTargets } from "./markdown";
import { referencesIn } from "./references";
import type { ImportPlanItem } from "./vault_import";
import { inTauri } from "./platform";
import { forgetOfflinePages } from "./offline_shell";
import { anyFilter, passes, typedFilters, type SearchFilters } from "./search_filters";
import type { PublishedText, SealedNote } from "./api";
import { AiSession, SEALED_NOTE_WRITES } from "./ai_session";
import { CaptureChat } from "./capture";
import { Attachments, renameLinks, type Placed } from "./attachments";
import { mergeLines } from "./text_merge";
import { canvasTexts, fileNotes, parseCanvas } from "./canvas/model";
import { outboxDb, storageOutbox, type OutboxDb } from "./outbox_db";
import { takeBootMe } from "./boot_me";
import { clearNote, clearUndo, errorText, note, undoWindow, undoWindowOver } from "./notify";
import { noteAppend, noteUpsert, type LogContext } from "./note_log";
import { withSection } from "./note_section";
import { isNote, isNoteOrCanvas } from "./page_kind";
import { prefOf, preferencesOf } from "./preferences";
import { CRASH_SCOPE } from "./crash_queue";
import { nextTask } from "./next_task";

const SYNC_EVERY = 30000;
// While the window is visible and focused, so another member's or device's
// change shows within seconds. Only one tab of a browser has focus, so
// several open tabs add one fast poller at most.
const FOCUSED_SYNC_EVERY = 5000;
// A snapshot older than this is refetched in full on start; the server
// prunes the change feed after 90 days, and the page list is capped.
const REFRESH_EVERY = 24 * 60 * 60 * 1000;
const CALENDARS_KEPT = 12;
const RECENT_WORKSPACES = 5;
export const CONFLICT_COPY = " (conflict copy)";
// Preferences whose writes do not draw screens again: the pane layout is
// saved on every change of route, and only the workspace reads it, from
// its own copy. useStore does not hear QUIET_CHANGE; subscribe does.
const QUIET_PREFS = new Set(["layout"]);
export const QUIET_CHANGE = "quiet-change";
const UNSENT_NOTE = "Not added: this note has edits that haven't synced yet.";

function editingText() {
  const el = typeof document === "undefined" ? null : document.activeElement;
  return el instanceof HTMLElement && (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "INPUT");
}
// A focus session started without a task or a length.
export const FOCUS_MINUTES = 25;
// The notification this device adds while crash reports are unanswered.
export const CRASH_NOTICE_ID = "crash-reports-notice";
const CRASH_NOTICE_KEY = "aquamarine.crash-notice";
// Notifications that only inform, which the bell's count leaves out. Every
// other kind, including ones the server adds later, counts.
export const isRoutineNotification = (n: Notification) => n.kind === "extension_updated";
// A scheduled task without a length, as the calendar draws it.
const BLOCK_MINUTES = 30;
// The server's `MEMORY_LIMIT`, in code points.
const MEMORY_LIMIT = 2000;

// Without its own length a task takes the workspace default, which the
// server's `scheduled_end` reflects.
export function blockMinutes(task: Task) {
  if (task.duration_minutes) return Number(task.duration_minutes);
  if (task.scheduled_at && typeof task.scheduled_end === "string") return Math.round((Date.parse(task.scheduled_end) - Date.parse(task.scheduled_at)) / 60000);
  return BLOCK_MINUTES;
}

// A task's calendar block in epoch milliseconds, when it is scheduled.
export function taskBlock(task: Task): { start: number; end: number } | null {
  if (!task.scheduled_at) return null;
  const start = Date.parse(task.scheduled_at);
  return { start, end: start + blockMinutes(task) * 60000 };
}
// The server keeps daily notes under this page and starts them from this
// template; a note made offline follows the same layout.
const DAILY_FOLDER = "Daily notes";
const DAILY_TEMPLATE = "Daily note";
// Weekly notes are made only here, the same way.
const WEEKLY_FOLDER = "Weekly notes";
const WEEKLY_TEMPLATE = "Weekly note";
// The top-level folder for the notes the app, the assistant and extensions
// keep for themselves, such as the memory note (pages.rs SYSTEM_FOLDER).
export const SYSTEM_FOLDER = "System";
const MEMORY_TITLE = "Memory";

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key?(index: number): string | null;
  readonly length?: number;
}

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}

// This device's copy of one workspace, kept per server and workspace: its
// records, where its change feed stands, and its encrypted link index.
const COPY = ["snapshot", "cursor", "refreshed_at", "link_index"] as const;
// Sent when a workspace's copy is forgotten, null when every copy is, so
// copies kept elsewhere (extensions/record_copy.ts) go with it.
export const COPY_FORGOTTEN = "copy-forgotten";
export type CopyForgotten = { server: string | null; account: string } | null;
type CopyPart = (typeof COPY)[number];

// Each tab keeps its outbox under `server|workspace|person|tab-<id>` and
// holds the lock TAB_LOCK + id while it is open. An outbox whose tab holds
// no lock is left over from a closed tab; the next tab for the same
// workspace and person takes it over. One without a tab part is from a
// version before.
const TAB_LOCK = "aquamarine:tab:";
const baseOf = (key: string) => key.replace(/\|tab-[^|]*$/, "");
// The person part of an outbox kept on leaving before the person was known;
// the next tab to load an outbox for that workspace takes it over.
const UNKNOWN_PERSON = "?";
// The person who last used a workspace on this device. It stays through a
// sign-out, and goes with that person's kept writes for the workspace.
const lastPerson = (server: string, account: string) => `last_person:${server}|${account}`;
interface Locks {
  request(name: string, options: { ifAvailable?: boolean }, run: (lock: unknown) => Promise<unknown>): Promise<unknown>;
  query(): Promise<{ held?: { name?: string }[] }>;
}
// Without the Web Locks API this is taken to be the only tab.
function webLocks(): Locks | null {
  return (typeof navigator !== "undefined" && (navigator as { locks?: Locks }).locks) || null;
}
// Joins outboxes in the order their writes were queued (`at`), keeping each
// outbox's own order. Writes kept before `at` was recorded go first.
function byAge(lists: unknown[][]): unknown[] {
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
function relink(entries: Entry[], local: string, id: string) {
  for (const entry of entries) {
    if ("id" in entry && entry.id === local) entry.id = id;
    if ("ids" in entry) entry.ids = entry.ids.map((i) => (i === local ? id : i));
    if ("task_id" in entry && entry.task_id === local) entry.task_id = id;
    if ("parent_id" in entry && entry.parent_id === local) entry.parent_id = id;
    if (entry.kind === "capture" && entry.from?.pageId === local) entry.from.pageId = id;
    if ("attrs" in entry) {
      const attrs = entry.attrs as Record<string, unknown>;
      for (const key of ["parent_id", "project_id", "page_id", "series_id"]) if (attrs[key] === local) attrs[key] = id;
      if (entry.kind === "routine.create" || entry.kind === "routine.update") {
        for (const step of entry.attrs.steps_attributes || []) if (step.page_id === local) step.page_id = id;
      }
    }
  }
}

function keptEntries(text: string | null): unknown[] | null {
  try {
    const list = JSON.parse(text || "null")?.outbox;
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

// Why a tab leaves its workspace. Only a switch and a sign-out can still
// reach the server for it.
type Leave = "switch" | "signout" | "unauthenticated" | "gone" | "token";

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
}

// Text kept in the snapshot sealed with the workspace's key for pages or
// events, bound to `id`. `loaded`: a page's body is its own, not a blank
// stand-in for one never fetched.
// A queued write this device had no collection key to seal is kept sealed
// to the device key instead: `device` and `ephemeral_public_key` are set,
// and `key_version` is 0.
interface SavedSeal { id: string; ciphertext: string; key_version: number; loaded?: boolean; device?: string; ephemeral_public_key?: string }
// The records a held delete took out or changed (Store.holds), as they were.
// `under`: the subtask lists it was taken out of, and where. `projectTasks`:
// the tasks a held project's delete took out of it.
interface Held { tasks: Task[]; children: [string, Task[]][]; under: { parent: string; at: number; sub: Task }[]; projects: Project[]; projectTasks: string[]; routines: Routine[] }
type Sealable = "pages" | "calendar_events";

// How long leaving a workspace waits for a sealed save of the outbox, a
// capture message being kept, or the kept outbox being read.
const HOLD_WAIT = 3000;
// How long a plain save's records copy waits after the last change, so a
// run of changes writes it once and after the interaction (see snapshot).
// It then waits for an idle moment, at most RECORDS_IDLE_WAIT.
const RECORDS_DELAY = 500;
const RECORDS_IDLE_WAIT = 1000;
// How many newer saves `savesDone` waits for after the one in flight.
const SAVE_PASSES = 4;
// How long a switch or sign-out waits for the answer to the write being
// sent. A write still unanswered then is kept and sent again later, which
// repeats a stretch or a completion the server did take.
const SEND_WAIT = 10000;
// Marks a queued write that had to be sealed to be kept and could not be.
const WITHHELD = Symbol("withheld");
export const SWITCHED = "Not saved: the workspace changed.";
// Why a write is held: this device cannot seal it yet. It is sent once the key arrives.
const KEY_WAIT = "waiting for this device's key";
const KEY_LOST = "this device no longer has the key this edit was kept for";
const DROPPED = "dropped_notes";
const DROPPED_KEPT = 200;
// How many times a locked keychain is asked for the session token at launch.
const KEYCHAIN_TRIES = 3;
const KEYCHAIN_LOCKED = "Unlock your keychain to sync.";

// A write waiting for the server. Entries flush in order; an id that
// starts with `local-` is a record made on this device and is replaced by
// the server's id once its create flushes. `sealed`: the entry's text, as
// restored from the snapshot and not yet opened on this device. `uid`: the
// id a create sends on every attempt, so a retry makes no duplicate.
// `tried`: sent at least once, so the server may have it. `refused`: why
// the server refused a create; its record stays on this device as a draft,
// and the create waits until the person tries again or discards it.
// `at`: when it was queued, which orders the outboxes of several tabs.
// `retryAt`: a write the server refused for now, with `retries` so far, is
// not sent again before then.
type Entry = { sealed?: SavedSeal; tried?: boolean; refused?: string; at?: number; retries?: number; retryAt?: number } & (
  | { kind: "task.create"; id: string; uid: string; attrs: Partial<Task> }
  | { kind: "task.update"; id: string; attrs: Partial<Task> }
  | { kind: "task.complete" | "task.reopen" | "task.delete" | "task.pause" | "task.resume" | "task.unschedule"; id: string }
  | { kind: "task.reorder"; ids: string[] }
  // `more`: the local tasks shown for the second and later lines, in order.
  | { kind: "capture"; id: string; uid: string; text: string; from?: JournalSource; more?: string[] }
  | { kind: "page.create"; id: string; uid: string; title: string; body: string; parent_id?: string | null; page_kind?: PageKind }
  // `base_body`: the body the edit started from, for a body edit, and
  // `base_updated_at` the server's updated_at for it, when known.
  // `copy_uid`: the id of the conflict copy being made.
  | { kind: "page.update"; id: string; attrs: Partial<Page>; base_body?: string; base_updated_at?: string | undefined; copy_uid?: string }
  | { kind: "page.archive"; id: string; confirm_takedown?: boolean }
  | { kind: "page.restore" | "page.favorite"; id: string }
  | { kind: "project.create"; id: string; uid: string; attrs: Partial<Project> }
  | { kind: "project.update"; id: string; attrs: Partial<Project> }
  | { kind: "project.archive" | "project.restore" | "project.delete"; id: string }
  | { kind: "project.reorder"; ids: string[] }
  | { kind: "routine.create"; id: string; uid: string; attrs: RoutineAttrs }
  | { kind: "routine.update"; id: string; attrs: RoutineAttrs }
  | { kind: "routine.archive" | "routine.restore" | "routine.delete"; id: string }
  | { kind: "focus.start"; id: string; task_id: string | null; planned_minutes: number; started_at: string }
  | { kind: "focus.stretch"; id: string; delta: number; if_planned?: number }
  | { kind: "focus.auto_extend"; id: string; on: boolean }
  | { kind: "focus.finish"; id: string; outcome: "finished" | "stopped"; then?: FocusThen | undefined; ended_at: string }
  | { kind: "notification.read"; id: string; read: boolean }
  | { kind: "notification.read_all" }
  | { kind: "event.create"; id: string; uid: string; attrs: Partial<CalendarEvent> }
  // `external`: from a connected calendar, so its text is never encrypted.
  | { kind: "event.update"; id: string; attrs: Partial<CalendarEvent>; external?: boolean }
  | { kind: "event.delete"; id: string }
  | { kind: "prefs"; prefs: Record<string, unknown> }
  // Changes to the `extensions` preference by id: an approval, or null to remove it.
  | { kind: "ext_approvals"; approvals: Record<string, unknown> }
  | ({ kind: "ext_record" } & ExtensionRecordWrite));

// A write to one of an extension's records, or to a task (collection
// "#tasks"), sent with that extension's own session. `body`: the request
// body as it goes to the server, already sealed for an end-to-end encrypted
// collection.
export interface ExtensionRecordWrite {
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

export const isLocal = (id: unknown): id is string => typeof id === "string" && id.startsWith("local-");
const isCreate = (e: Entry): e is Extract<Entry, { uid: string }> => "uid" in e;
const localId = () => `local-${crypto.randomUUID()}`;
const LOCAL_IDS = /local-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
// Every local id a create stands for: a capture of several lines has one per line.
const madeIds = (e: Extract<Entry, { uid: string }>) => [e.id, ...(e.kind === "capture" ? e.more ?? [] : [])];
// The records an entry names, which the server must have before it is sent.
function names(e: Entry): unknown[] {
  const attrs = ("attrs" in e ? e.attrs : {}) as Record<string, unknown>;
  return ["id" in e ? e.id : null, "task_id" in e ? e.task_id : null, "parent_id" in e ? e.parent_id : null, attrs.parent_id, attrs.project_id, attrs.page_id, e.kind === "capture" ? e.from?.pageId : null];
}
// Whether two writes are to the same record: a task's, or one of an
// extension's records.
function sameRecord(a: Entry, b: Entry) {
  if (a.kind === "ext_record" || b.kind === "ext_record") {
    return a.kind === "ext_record" && b.kind === "ext_record" && a.ext === b.ext && a.collection === b.collection && a.record === b.record;
  }
  return a.kind.startsWith("task.") && b.kind.startsWith("task.") && "id" in a && "id" in b && a.id === b.id;
}
// Writes that change a record already on the server, so a 404 says another
// member deleted it.
const TASK_EDITS = new Set(["task.update", "task.complete", "task.reopen", "task.pause", "task.resume", "task.unschedule"]);
const editsRecord = (e: Entry) => TASK_EDITS.has(e.kind) || (e.kind === "ext_record" && e.op === "update");
const DELETES = new Set(["task.delete", "project.delete", "routine.delete", "event.delete"]);
// How long a write the server refused for now waits before it is sent
// again, doubling each time up to the most.
const RETRY_FIRST = 5000;
const RETRY_MOST = 5 * 60 * 1000;
// The kinds of create whose record stays as a draft when refused.
const DRAFTS = new Set(["task.create", "capture", "page.create"]);
const CAPTURE_BULLET = /^\s*(?:(?:[-*•]|\d+[.)])\s+(?:\[[ x]\]\s+)?|\[[ x]\]\s+)+/i;
// The server's `candidates` (routes/captures.rs): the lines a capture makes
// tasks of, the bulleted ones when any line has a bullet, each with the
// plain line directly above its list as its heading.
function captureLines(text: string): { text: string; heading: string | null }[] {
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
function headingContext(heading: string | null, projects: Iterable<Project>): { project_id: string } | { tag: string } | null {
  if (!heading) return null;
  const slug = tagSlug(heading);
  const lower = heading.toLowerCase();
  for (const p of projects) {
    if (p.archived_at) continue;
    if (p.name.toLowerCase() === lower || (slug && (p.keyword === slug || tagSlug(p.name) === slug))) return { project_id: p.id };
  }
  return slug ? { tag: slug } : null;
}
// The `extensions` preference with approvals set, or removed where null.
const withApprovals = (current: unknown, changes: Record<string, unknown>) => {
  const next: Record<string, unknown> = current && typeof current === "object" && !Array.isArray(current) ? { ...current } : {};
  for (const [id, approval] of Object.entries(changes)) {
    if (approval) next[id] = approval;
    else delete next[id];
  }
  return next;
};
// Page#rendered_body on the server.
const renderTemplate = (body: string, title: string, date = isoDate(new Date())) => body.replaceAll("{{date}}", date).replaceAll("{{title}}", title);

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
function withAddedLines(base: string, theirs: string, mine: string) {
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

// One store for the whole app: connection, the signed-in user, the
// workspace's records, and the change-feed sync that keeps them current.
//
// Records are fetched whole on sign-in and then patched from
// GET /changes?since=cursor. The last snapshot is kept in storage so the app
// opens with data before the first sync, and offline.
//
// Writes apply to the local records at once and queue in an outbox that
// flushes in order; a write the server could not be reached for waits for
// the next sync. The server's record wins once it answers.
export class Store extends EventTarget {
  storage: Storage;
  fetchFn: typeof globalThis.fetch | undefined;
  deviceName: string;
  vault: any = null;

  private _me: Me | null = null;
  get me() { return this._me; }
  set me(me: Me | null) {
    this._me = me;
    setDateFormat(this.pref("date_format"));
    setLinkStyle(this.pref("link_style"), (title) => this.noteFolders(title));
  }
  get tagColors(): Record<string, string> { return this._me?.tag_colors || {}; }
  // Settings edits tags through their own endpoint; this keeps the chips in
  // step until the next refresh brings the same map back.
  setTagColor(name: string, color: string | null) {
    if (!this._me) return;
    const next = { ...this.tagColors };
    if (color && color !== "gray") next[name] = color;
    else delete next[name];
    this._me = { ...this._me, tag_colors: next };
    this.changed();
  }
  // Per user, off until they turn it on; nothing calls a model while it is off.
  get aiEnabled() { return !!this._me?.user?.ai_enabled; }
  setAiEnabled(on: boolean) {
    if (!this._me) return;
    this._me = { ...this._me, user: { ...this._me.user, ai_enabled: on } };
    if (on) void this.ai.loadProposals();
    this.changed();
  }
  // Per person: null until they answer the crash report question.
  get diagnosticsConsent() { return this._me?.user?.diagnostics_consent ?? null; }
  // True for the people who run this server, who may open Server stats.
  get operator() { return !!this._me?.user?.operator; }
  async setDiagnosticsConsent(consent: "granted" | "declined") {
    const me = await this.api.setDiagnosticsConsent(consent);
    if (this._me) this._me = { ...this._me, user: { ...this._me.user, diagnostics_consent: me.user.diagnostics_consent ?? consent } };
    this.changed();
  }
  ai = new AiSession(this);
  captureChat = new CaptureChat(this);
  attachments = new Attachments({
    api: () => this.api,
    account: () => this.accountId,
    generation: () => this._generation,
    changed: () => this.changed(),
    noteId: (id) => this.serverId(id),
    editNote: (id, edit) => {
      void (async () => {
        let page = this.pages.get(id);
        if (page && page.body == null && !page.locked) page = await this.loadPage(id);
        if (!page || page.locked || page.body == null) return;
        const body = edit(page.body);
        if (body !== page.body) await this.updatePage(id, { body });
      })().catch(() => {});
    },
    keys: () => {
      const generation = this._generation;
      const current = () => { if (this.stale(generation)) throw new Superseded(); };
      return {
        encrypted: () => this.api.sealing!.encrypts("pages"),
        sealing: () => {
          const keys = keysFor(this);
          return keys.loaded && keys.encrypted(CORE, "pages") && keys.holds(CORE, "pages");
        },
        seal: async (id, data) => {
          current();
          return keysFor(this).seal(CORE, "pages", id, data);
        },
        open: async (rows) => {
          current();
          const records = rows.map((r) => ({ id: r.id, extension_id: CORE, collection: "pages", created_at: r.created_at, updated_at: r.created_at, ...(r.ciphertext !== undefined && { ciphertext: r.ciphertext }), ...(r.key_version !== undefined && { key_version: r.key_version }) }));
          const opened = await keysFor(this).openAll(records);
          current();
          return opened.map((r) => r.data ?? null);
        }
      };
    }
  });
  today: Today | null = null;
  tasks = new Map<string, Task>();
  // Subtasks by parent id, as last loaded or made on this device. They stay
  // out of `tasks`; the parent's editor reads them here while offline.
  subtasks = new Map<string, Task[]>();
  projects = new Map<string, Project>();
  pages = new Map<string, Page>();
  routines = new Map<string, Routine>();
  // The 50 most recent focus sessions, the running one among them.
  focusSessions = new Map<string, FocusSession>();
  notifications = new Map<string, Notification>();
  // Made on this device since it started, with `actions`; never synced.
  private notices = new Map<string, Notification>();
  // The server's last answer per "from:to" range, oldest first.
  calendars = new Map<string, Calendar>();
  // GET /calendar requests in flight, shared by the views asking for the
  // same range before another write is sent or sync lands.
  private calendarRequests = new Map<string, Promise<Calendar>>();
  // Requests other than GET started through `fetchFn`.
  private writesSent = 0;
  accounts: Account[] = [];
  error: string | null = null;
  syncing = false;
  private _idleWaiters: (() => void)[] = [];
  syncedAt: Date | null = null;
  // Notes deleted on this device since the app started.
  readonly deletedPages = new Set<string>();
  // Counts extension record changes from the feed, so an open extension tab
  // knows to render again.
  extensionRecordsVersion = 0;
  // Above zero while an extension command or view action runs: record
  // changes wait for the last one to end, so its writes render once.
  private recordsHeld = 0;
  private recordsWaiting = false;
  holdRecords() { this.recordsHeld++; }
  recordsWritten() { if (this.recordsHeld) this.recordsWaiting = true; }

  extensionSender: ExtensionRecordSender | null = null;
  queueExtensionWrite(write: ExtensionRecordWrite) { this.enqueue({ kind: "ext_record", ...write }); }
  // An extension's writes still queued, oldest first.
  extensionWrites(ext: string, collection?: string): ExtensionRecordWrite[] {
    return this.outbox.filter((e): e is Extract<Entry, { kind: "ext_record" }> => e.kind === "ext_record" && e.ext === ext && (collection == null || e.collection === collection));
  }
  // True when it moved extensionRecordsVersion on.
  releaseRecords() {
    this.recordsHeld = Math.max(0, this.recordsHeld - 1);
    if (this.recordsHeld || !this.recordsWaiting) return false;
    this.recordsWaiting = false;
    this.extensionRecordsVersion++;
    return true;
  }
  // The last request failed to reach the server.
  offline = false;
  outbox: Entry[] = [];
  // Local id to the server id it became once its create flushed.
  adopted = new Map<string, string>();

  private _api: Api | null = null;
  private _timer: ReturnType<typeof setInterval> | null = null;
  private _flushing: Promise<void> | null = null;
  // Set by a switch or sign-out: the flush stops after the write being sent.
  private _flushHalted = false;
  // Why the server refused a dropped create, by local id, until asked.
  private _refusals = new Map<string, string>();
  // A refresh asked for during a sync, run once it ends; `done` resolves
  // after it.
  private _refreshAgain: { promise: Promise<void>; done: () => void } | null = null;
  // From a refresh that showed only the first notes request until one that
  // loaded them all.
  private _notesMissing = false;
  private _notesIn: Promise<void> = Promise.resolve();
  private _notesArrived: (() => void) | null = null;
  // Outbox writes already retried after a refusal for want of encryption.
  private _resealed = new WeakSet<Entry>();
  // The last load of encrypted pages, which gives this device their titles.
  private _encryptedLoad: Promise<void> | null = null;
  // The date at the last sync; `today` is fetched again once it changes, so
  // an app left open overnight moves to the new day.
  private _syncedDay: string | null = null;
  // This workspace's snapshot as last read or written.
  private _snapshot: string | null = null;
  // Counts snapshot() calls; a sealed save writes only if it is the latest.
  private _saveSeq = 0;
  // The last save started before the workspace was left. One started
  // earlier would keep an outbox older than that save's.
  private _leftAt = 0;
  // The last _saveSeq whose save has finished, written or not.
  private _savedSeq = 0;
  private _saving: Promise<void> = Promise.resolve();
  // A plain save's records copy, waiting for writeRecords (see snapshot).
  private _recordsDue: (() => void) | null = null;
  private _recordsWait: (() => void) | null = null;
  // Records restored sealed, standing in for their text until it opens.
  private _unopened = new Map<object, SavedSeal>();
  private _opening: Promise<void> | null = null;
  // Ids of calendar events whose text arrived sealed. Their text is always
  // sent and kept sealed, whatever `source` the server gives them later.
  private _sealedEvents = new Set<string>();
  // The last sealed form of each record's text, reused while it is unchanged.
  private _sealCache = new WeakMap<object, { plain: string; form: SavedSeal }>();
  private _linkCache: { pages: Page[]; resolve: (name: string) => string | undefined; graph: Map<string, LinkEdges>; referrers: Map<string, Set<string>> } | null = null;
  // Bumped on workspace switch and sign-out so a fetch started before
  // the change throws its results away instead of writing them into the
  // new workspace.
  private _generation = 0;
  // The desktop app's session token, held by the system keychain; undefined
  // where localStorage holds it instead.
  private _keychainToken: string | null | undefined = undefined;
  private _tokenDropped: Promise<void> = Promise.resolve();
  // A sign-out in progress, which ends the browser session last.
  private _signingOut: Promise<void> | null = null;
  private _leaving: Promise<number> | null = null;
  // This tab's own: its workspace and, in the web app, its session token.
  // Storage every tab shares names only the ones to open next time.
  private _session: Storage;
  private _account: string | null;
  private _token: string | null;
  private _cursor = 0;
  // This tab's id in outbox keys, and the wait for its lock.
  private _tab: string;
  private _tabHeld: Promise<void> | null = null;
  private _outboxDb: OutboxDb;
  // Where the outbox in memory is kept, once what was kept there has been
  // read into it; null before, when writing would replace that.
  private _outboxKey: string | null = null;
  private _outboxLoad: Promise<void> | null = null;
  // The outbox as last kept, null for none, undefined when unknown.
  private _outboxText: string | null | undefined = null;
  private _outboxWrites: Promise<void> = Promise.resolve();
  // `server|workspace|` of workspaces gone from this device this session.
  private _forgotten = new Set<string>();
  // IndexedDB could not be read, so writes kept there earlier are unread.
  private _outboxUnread = false;
  // By outbox key: writes left out of it because they could not be sealed,
  // held in memory until a session for that key takes them back.
  private _unkept = new Map<string, Entry[]>();
  // The last write of the outbox failed, so unsent changes are only in memory.
  outboxAtRisk = false;

  constructor(storage: Storage, { fetch: fetchFn, deviceName = "Desktop app", session = memoryStorage(), account }: StoreOptions = {}) {
    super();
    this.storage = storage;
    this._session = session;
    this._outboxDb = outboxDb(storage);
    // Extensions' requests go through it too, so every write is counted.
    this.fetchFn = ((input, init) => {
      if (init?.method && init.method !== "GET") this.writesSent++;
      return (fetchFn ?? globalThis.fetch)(input, init);
    }) as typeof globalThis.fetch;
    this.deviceName = deviceName;
    this._token = storage.getItem("token");
    this._account = account ?? session.getItem("account") ?? storage.getItem("account");
    if (account) this.remember("account", account);
    this._tab = this.tabStorage.getItem("tab") ?? this.newTab();
    // Repeating events waiting to be sent, and daily notes a search names
    // by date, show once the WebAssembly has loaded.
    if (!wasmLoaded()) void wasmReady.then(() => this.changed());
  }

  // The desktop app has one window, whose sessionStorage is new on every
  // start, so its tab id is kept across starts and it always reads its own
  // outbox. A second copy of the app running beside it takes an id for this
  // start only.
  private _tabKept = inTauri();
  // A second copy can't see the first copy's Web Locks, so it takes over no
  // outbox but its own: the first may still hold those writes.
  private _secondCopy = false;
  private get tabStorage() { return this._tabKept ? this.storage : this._session; }

  private newTab() {
    const id = crypto.randomUUID();
    try { this.tabStorage.setItem("tab", id); } catch { /* kept in memory for this page */ }
    return id;
  }

  // Holds this tab's lock for as long as the page lives. A duplicated tab
  // starts with this one's session storage, id included, and takes another.
  private holdTab(): Promise<void> {
    this._tabHeld ??= (async () => {
      const locks = webLocks();
      if (!locks) return;
      for (;;) {
        const got = await new Promise<boolean>((resolve) => {
          locks.request(TAB_LOCK + this._tab, { ifAvailable: true }, (lock) => {
            resolve(lock != null);
            return lock == null ? Promise.resolve() : new Promise(() => {});
          }).catch(() => resolve(true));
        });
        if (got) return;
        this._tabKept = false;
        this._tab = this.newTab();
      }
    })();
    return this._tabHeld;
  }

  // Reads this tab's kept outbox, after taking over those of closed tabs
  // for the same workspace and person, merged in the order the writes were
  // made. Without the Web Locks API no tab can tell another is closed, so
  // only an earlier version's outbox and those this tab left are taken.
  // `taken` is the writes taken over, in the order they were made.
  // `takeOnly`: this tab's own is read only when there is something to take.
  private async readOutbox(key: string, takeOnly = false): Promise<{ text: string | null; taken: unknown[] }> {
    const base = baseOf(key);
    const unknown = `${base.slice(0, base.lastIndexOf("|"))}|${UNKNOWN_PERSON}`;
    const run = async () => {
      const all = await this._outboxDb.keys();
      const unknownOurs = this.unknownIsMine(base);
      const ours = (k: string) => k !== key && (k === base || k.startsWith(`${base}|tab-`) || (unknownOurs && k.startsWith(`${unknown}|tab-`)));
      let left = all.filter(ours);
      const locks = webLocks();
      if (this._secondCopy) left = left.filter((k) => k.startsWith(`${key}-`) || k.startsWith(`${unknown}|tab-${this._tab}-`));
      else if (!locks) left = left.filter((k) => k === base || k.startsWith(`${key}-`) || k.startsWith(`${unknown}|tab-${this._tab}-`));
      else if (left.length) {
        const held = new Set(((await locks.query()).held ?? []).map((l) => l.name));
        left = left.filter((k) => k === base || !held.has(TAB_LOCK + k.slice(k.indexOf("|tab-") + "|tab-".length)));
      }
      const taken: string[] = [];
      const lists: unknown[][] = [];
      for (const k of left) {
        const list = keptEntries(await this._outboxDb.read(k));
        // Unreadable: left where it is.
        if (!list) continue;
        taken.push(k);
        lists.push(list);
      }
      if (!taken.length) return { text: takeOnly ? null : await this._outboxDb.read(key), taken: [] };
      const own = await this._outboxDb.read(key);
      const text = JSON.stringify({ outbox: byAge([...lists, keptEntries(own) ?? []]) });
      await this._outboxDb.write(key, text, taken);
      if (this.held?.key === unknown && taken.some((k) => k.startsWith(`${unknown}|`))) this.write("held_writes", null);
      return { text, taken: byAge(lists) };
    };
    const locks = webLocks();
    return locks ? ((await locks.request(`aquamarine:outbox:${base}`, {}, run)) as Awaited<ReturnType<typeof run>>) : run();
  }

  // Takes over the outboxes of tabs closed since this one loaded its own, so
  // their writes are sent now, merged with this tab's in the order they were
  // made, rather than at the next page load. Not in the desktop app: it has
  // one window, and a second copy's Web Locks are not seen by the first.
  private async takeClosedTabs() {
    const key = this._outboxKey;
    if (key == null || !webLocks() || inTauri() || this._secondCopy || this._outboxUnread) return;
    const generation = this._generation;
    // A save in flight would write this tab's outbox back without the
    // writes taken over, after their tab's copy is gone.
    await within(this.savesDone(), HOLD_WAIT);
    if (this.stale(generation) || key !== this._outboxKey) return;
    const { text, taken } = await this.readOutbox(key, true);
    if (!taken.length || this.stale(generation) || key !== this._outboxKey) return;
    this._outboxText = text;
    // Queued in the closed tab against a record this tab has since sent.
    for (const [local, id] of this.adopted) relink(taken as Entry[], local, id);
    this.outbox = byAge([taken, this.outbox]) as Entry[];
    this.changed();
    void this.snapshot();
  }

  // Whether the outboxes kept for workspace and person `base` before the
  // person was known (person "?") are this person's: they were the last
  // person to use the workspace on this device. With no record of who that
  // was, they are no one's.
  private unknownIsMine(base: string) {
    const [server, account, user] = base.split("|");
    const last = this.read(lastPerson(server, account));
    return last === user || last === `${UNKNOWN_PERSON}:${this.read("session_mark")}`;
  }

  // Changes with every sign-in: writes kept in a session whose person was
  // never known are that session's.
  private sessionMark() {
    let mark = this.read("session_mark");
    if (!mark) this.write("session_mark", (mark = crypto.randomUUID()));
    return mark;
  }

  // Storage ----------------------------------------------------------------

  read(key: string) { return this.storage.getItem(key); }
  write(key: string, value: unknown) {
    value == null ? this.storage.removeItem(key) : this.storage.setItem(key, String(value));
  }

  // This tab is signed in and storage still holds its session: no other tab
  // signed out, or in as someone else, since. Only then does this tab write
  // what tabs share.
  private get sessionCurrent() {
    return this._keychainToken !== undefined ? this._keychainToken != null || this.keychainLocked : this._token != null && this.read("token") === this._token;
  }

  copyKey(part: CopyPart, account = this.accountId) { return `${part}:${this.server}|${account}`; }
  // A full storage keeps it for this session only.
  writeCopy(part: CopyPart, value: unknown, account = this.accountId) {
    if (!account || !this.sessionCurrent) return;
    try {
      this.write(this.copyKey(part, account), value);
    } catch (e) {
      console.warn("The offline copy could not be saved", e);
    }
  }
  private forgetCopy(account: string) {
    for (const part of COPY) this.write(this.copyKey(part, account), null);
    this.dispatchEvent(new CustomEvent<CopyForgotten>(COPY_FORGOTTEN, { detail: { server: this.server, account } }));
  }
  // The workspaces on this server with a snapshot on this device.
  private copies() {
    const prefix = `snapshot:${this.server}|`;
    return this.storedKeys().filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
  }
  private storedKeys() {
    return Array.from({ length: this.storage.length ?? 0 }, (_, i) => this.storage.key?.(i)).filter((k): k is string => k != null);
  }

  // See KeyOwner.deviceCopy.
  deviceCopy(): "sealed" | "plain" | null {
    if (!this.accountId || !this.read(this.copyKey("refreshed_at"))) return null;
    const text = this.read(this.copyKey("snapshot"));
    return text ? copyKind(text) : null;
  }

  // See KeyOwner.personId and KeyOwner.online.
  personId() { return this.me?.user?.id ?? null; }
  online() { return this.syncedAt != null && !this.offline; }

  get server() { return this.read("server"); }
  get lastServer() { return this.read("last_server"); }
  get token() { return this._keychainToken !== undefined ? this._keychainToken : this._token; }
  get accountId() { return this._account; }
  get cursor() { return this._cursor; }
  private remember(key: string, value: string | null) {
    try {
      value == null ? this._session.removeItem(key) : this._session.setItem(key, value);
    } catch { /* kept in memory for this page */ }
  }

  get connected() { return this.server != null; }
  get signedIn() { return this.token != null || this.keychainLocked; }
  get hasWorkspace() { return this.accountId != null; }

  // Someone finished setting up a workspace on this device. Kept through
  // sign-out, so signing in again skips the first-run steps.
  get setUpBefore() { return this.read("set_up") === "true"; }

  // Signed in, but the identity has no name or workspace yet.
  get needsProfile() { return this.read("needs_profile") === "true"; }

  // The workspace has not been through onboarding. Unknown until `me` loaded.
  get needsOnboarding() { return this.me?.account?.onboarded === false; }
  // Joined an onboarded workspace: the model and questions steps are theirs to do.
  get needsMemberSetup() { return !!this.me?.account?.onboarded && !!this.me.account.setup_pending; }
  // The open workspace is known by its id alone (no copy on this device and
  // `me` not back yet), so whether it needs onboarding is not known either.
  get workspacePending() { return this.me?.account?.onboarded === undefined && !this.offline && !this.error; }

  // Sign-in methods the server offers, learned when the server was set.
  // A server set before Google sign-in has no `signin_google`, so it is probed again.
  get signInKnown() { return this.read("signin_google") != null; }
  get githubSignIn() { return this.read("signin_github") === "true"; }
  get googleSignIn() { return this.read("signin_google") === "true"; }
  get emailSignIn() { return this.read("signin_email") === "true"; }
  // New people request access instead of signing up.
  get signUpsClosed() { return this.read("signups_closed") === "true"; }
  // The public hosted server, not one someone runs themselves.
  get hostedServer() { return this.read("hosted_server") === "true"; }

  get preferences(): Record<string, unknown> { return preferencesOf(this.me?.account?.preferences); }
  pref(key: string) { return prefOf(this.preferences, key); }
  get timeFormat() { return this.pref("time_format"); }
  get timezone() { return validTimezone(this.pref("timezone")); }
  get focusMinutes() { return Number(this.pref("focus_minutes")) || FOCUS_MINUTES; }
  clock(at: string | null | undefined) { return fmtTime(at, this.timeFormat, this.timezone); }
  get workspaceName() { return this.me?.account?.name || ""; }
  // The owner and admins manage workspace settings; the server refuses
  // everyone else.
  get manager() { return ["owner", "admin"].includes(this.me?.account?.role || ""); }
  get userName() { return this.me?.user?.name || ""; }
  // Writes not yet taken by the server, drafts included, so signing out
  // still warns about them.
  get pending() { return this.outbox.length; }

  // Drafts --------------------------------------------------------------
  // The local ids of records whose create the server refused.
  private draftIds() {
    return new Set(this.outbox.flatMap((e) => (isCreate(e) && e.refused != null ? madeIds(e) : [])));
  }
  // A refused create, a write held for this device's key, or a write naming
  // a record either is about.
  private waitsOnDraft(e: Entry, drafts = this.draftIds()) {
    return e.refused != null || this._unopenable.has(e) || names(e).some((id) => typeof id === "string" && drafts.has(id));
  }
  // The ids of records with an edit held for this device's key.
  private keyWaitIds() {
    return new Set(this.outbox.flatMap((e) => ((e.refused === KEY_WAIT || this._unopenable.has(e)) && "id" in e && typeof e.id === "string" ? [e.id] : [])));
  }
  // Writes kept sealed to a device key this device could not open them with.
  private _unopenable = new WeakSet<Entry>();
  // Why the latest edit to `id` is not saved yet, while it is held for this device's key.
  keyWait(id: string): string | null {
    if (this.keyLostEntries(id).length) return KEY_LOST;
    return this.keyWaitIds().has(id) ? KEY_WAIT : null;
  }
  // Why an event made or changed on this device is not saved on the server
  // yet, while the server can't be reached or the write waits for this
  // device's key.
  eventNotSent(id: string): string | null {
    if (!this.outbox.some((e) => (e.kind === "event.create" || e.kind === "event.update") && e.id === id)) return null;
    return this.keyWait(id) ?? (this.offline ? "waiting for the connection" : null);
  }
  private keyLostEntries(id: string) {
    return this.outbox.filter((e) => this._unopenable.has(e) && "id" in e && e.id === id);
  }
  // Whether `id` has an edit kept for a device key this device no longer
  // has, which only discarding it can clear.
  keyLost(id: string) {
    return this.keyLostEntries(id).length > 0;
  }
  // Drops the edits to `id` kept for a lost device key, so later writes to
  // it are sent; the note goes back to the server's version, and a note
  // the server never had goes.
  discardKeyLost(id: string) {
    const lost = this.keyLostEntries(id);
    if (!lost.length) return;
    this.outbox = this.outbox.filter((e) => !lost.includes(e));
    const create = lost.find(isCreate);
    if (create) this.dropCreate(create);
    // Offline, the next refresh brings the server's version.
    void this.revert(create ?? lost[0], this._generation).catch(() => {}).then(() => this.flush());
  }
  private draftOf(id: string) {
    return this.outbox.find((e): e is Extract<Entry, { uid: string }> => isCreate(e) && e.refused != null && madeIds(e).includes(id));
  }
  // The records whose create the server refused and that are still on this
  // device, by the id each is shown under. A capture made several tasks,
  // and its first may since have been deleted here.
  get notSaved(): { id: string; kind: "task" | "page" }[] {
    return this.outbox.flatMap((e): { id: string; kind: "task" | "page" }[] => {
      if (!isCreate(e) || e.refused == null) return [];
      if (e.kind === "page.create") return this.pages.has(e.id) ? [{ id: e.id, kind: "page" as const }] : [];
      const id = madeIds(e).find((i) => this.tasks.has(i) || [...this.subtasks.values()].some((list) => list.some((t) => t.id === i)));
      return id ? [{ id, kind: "task" as const }] : [];
    });
  }

  // Why the server refused to make this record, while it is a draft.
  draftError(id: string): string | null {
    return this.draftOf(id)?.refused ?? null;
  }

  // Sends a draft's create again with the record as it is now: edits made
  // since the refusal are queued behind the create, which would be refused
  // again with its old text.
  async retryDraft(id: string): Promise<void> {
    const create = this.draftOf(id);
    if (!create) return;
    // Restored sealed, the draft's text is blank until this device opens it.
    if (create.sealed || (this.pages.has(create.id) && this._unopened.has(this.pages.get(create.id)!))) await this.openSaved();
    if (create.sealed || (this.pages.has(create.id) && this._unopened.has(this.pages.get(create.id)!))) return;
    if (create.kind === "task.create") {
      const task = this.tasks.get(create.id) ?? [...this.subtasks.values()].flat().find((t) => t.id === create.id);
      if (task) create.attrs = { ...create.attrs, ...Object.fromEntries(Object.keys(create.attrs).map((k) => [k, task[k as keyof Task]])), title: task.title };
    } else if (create.kind === "page.create") {
      const page = this.pages.get(create.id);
      if (page) Object.assign(create, { title: page.title, body: page.body ?? create.body, parent_id: page.parent_id ?? null });
    } else if (create.kind === "capture") {
      // Lines deleted since go; the rest are sent as their titles now read.
      const ids = madeIds(create).filter((i) => this.tasks.has(i));
      const gone = madeIds(create).filter((i) => !ids.includes(i));
      this.outbox = this.outbox.filter((e) => !("id" in e && e !== create && gone.includes(e.id)));
      if (!ids.length) return this.discardDraft(id);
      create.id = ids[0];
      create.text = ids.map((i) => this.tasks.get(i)!.title).join("\n");
      if (ids.length > 1) create.more = ids.slice(1);
      else delete create.more;
    }
    delete create.refused;
    this.snapshot();
    this.changed();
    // A flush still finishing passed the create over while it was refused.
    await this._flushing;
    await this.flush();
  }

  // Sends the create that made `id`, when the server can be reached, and
  // answers why the server refused it, or null.
  async refusalOf(id: string): Promise<string | null> {
    await this.flush();
    const reason = this._refusals.get(id) ?? null;
    this._refusals.delete(id);
    return reason;
  }

  // Notes made on this device and dropped on purpose (discarded, or refused
  // by the server), by local id, so the workspace folder does not read
  // their files back as notes. The newest DROPPED_KEPT are kept.
  droppedNote(id: string) {
    try {
      return (JSON.parse(this.read(DROPPED) || "[]") as string[]).includes(id);
    } catch {
      return false;
    }
  }

  private dropNote(id: string) {
    if (!isLocal(id) || this.droppedNote(id)) return;
    let ids: string[] = [];
    try { ids = JSON.parse(this.read(DROPPED) || "[]"); } catch { /* starts over */ }
    try {
      this.write(DROPPED, JSON.stringify([...ids, id].slice(-DROPPED_KEPT)));
    } catch (e) {
      console.warn("The dropped notes could not be saved", e);
    }
  }

  // Drops a draft and the writes that wait for it.
  discardDraft(id: string) {
    const create = this.draftOf(id);
    if (!create) return;
    this.dropCreate(create);
    void this.revert(create, this._generation);
  }

  get api(): Api {
    this._api ??= new Api({
      server: this.server!, token: this.token, account: this.accountId, fetch: this.fetchFn,
      onUnauthenticated: (e) => this.fail(e)
    });
    this._api.sealing ??= new Sealing(this, (id) => this._sealedEvents.add(id), this._api.account);
    return this._api;
  }

  changed() {
    this._changes++;
    this.armAutoExtend();
    this.dispatchEvent(new Event("change"));
  }
  private _changes = 0;

  // A write only the outbox count and background work need to know of,
  // such as the pane layout saved on every change of route: screens that
  // read the store are not drawn again for it. See QUIET_PREFS.
  private changedQuietly() {
    this.dispatchEvent(new Event(QUIET_CHANGE));
  }

  // changed() for an outbox entry: quietly for a write of quiet preferences.
  private changedFor(entry: Entry) {
    if (entry.kind === "prefs" && Object.keys(entry.prefs).every((k) => QUIET_PREFS.has(k))) this.changedQuietly();
    else this.changed();
  }

  // A running session with auto-extend gets 15 more minutes each time its
  // planned time runs out, up to 240, whichever screen is open.
  private _extendTimer: ReturnType<typeof setTimeout> | null = null;
  private _extendAt = 0;
  private armAutoExtend() {
    const s = this.runningFocus;
    const at = s?.auto_extend && s.planned_minutes < 240 ? Date.parse(s.started_at) + s.planned_minutes * 60000 : 0;
    if (at === this._extendAt) return;
    if (this._extendTimer) clearTimeout(this._extendTimer);
    this._extendTimer = null;
    this._extendAt = at;
    if (!at) return;
    this._extendTimer = setTimeout(() => {
      this._extendTimer = null;
      this._extendAt = 0;
      const now = this.runningFocus;
      if (now?.id === s!.id && now.auto_extend && now.planned_minutes < 240) void this.stretchFocus(now.id, 15, true);
    }, Math.max(0, at - Date.now()));
  }
  subscribe(fn: () => void) {
    this.addEventListener("change", fn);
    this.addEventListener(QUIET_CHANGE, fn);
    return () => { this.removeEventListener("change", fn); this.removeEventListener(QUIET_CHANGE, fn); };
  }

  static load(storage: Storage, options?: StoreOptions) {
    const store = new Store(storage, options);
    store.begin();
    return store;
  }

  // As load, with the desktop app's session token read from the system
  // keychain first.
  static async open(storage: Storage, options?: StoreOptions) {
    const store = new Store(storage, { session: typeof sessionStorage === "undefined" ? undefined : sessionStorage, ...options });
    // Two copies of the app are separate processes, whose Web Locks don't
    // see each other's.
    if (options?.ownOutbox || (inTauri() && (await keychain<boolean>("first_instance").catch(() => true)) === false)) {
      store._tabKept = false;
      store._secondCopy = true;
      store._tab = store.newTab();
    }
    if (inTauri()) await store.takeKeychainToken();
    store.begin();
    if (typeof window !== "undefined") window.addEventListener("storage", (e) => store.tokenChanged(e));
    return store;
  }

  // Another tab signed out, or in as someone else: this tab signs out too,
  // keeping its unsent writes for the same person's next sign-in. Another
  // tab's switch of workspace changes nothing here.
  private tokenChanged(e: StorageEvent) {
    if (e.storageArea !== this.storage || (e.key !== "token" && e.key !== null) || this._keychainToken !== undefined) return;
    if (!this._token || this.read("token") === this._token) return;
    void this.leave("token", () => {
      this.dropSession();
      this.changed();
    });
  }

  private begin() {
    this.restore();
    // Signed out, possibly in a tab that no longer held storage's session:
    // no token stored. A keychain that could not be read says nothing.
    if (inTauri() ? this._keychainToken === null : !this.signedIn) forgetKeyAnswers(this);
    if (this.signedIn && this.hasWorkspace) {
      if (this._snapshot) void this.openSaved();
      this.start();
    }
  }

  // Unsent changes are kept, however old, while their workspace is still
  // this person's. Once the server's workspace list for the person leaves
  // one out (they left or were removed, or it was deleted), the outboxes
  // and capture lists kept for it on this device go, and the loss is said
  // once per workspace. Other people's and other servers' are left alone.
  private dropLeftWorkspaces(me: Me, known: Account[]) {
    const server = this.server;
    const user = me.user?.id;
    if (!server || !user) return;
    const mine = new Set(me.accounts.map((a) => a.id));
    // The open workspace's own are left to leaveIfGone, which also stops
    // the writes still in memory.
    if (this.accountId) mine.add(this.accountId);
    // Another person's on this server have no session here any more: their
    // sign-out ran in a tab that no longer held storage's session, so it
    // left them.
    const current = this.sessionCurrent;
    forgetKeyAnswers(this, (slot) => {
      const [s, account, person] = slot.split("|");
      return s === server && (person === user ? !mine.has(account) : current);
    });
    // In the outbox chain, so two answers close together, or a leave that
    // already dropped them, do not drop and report the same writes twice.
    this._outboxWrites = this._outboxWrites.then(async () => {
      const lost = new Map<string, number>();
      const names = new Map(known.map((a) => [a.id, a.name]));
      const held = this.held;
      const heldAccount = held?.key.split("|")[1];
      if (held && heldAccount && !names.get(heldAccount)) names.set(heldAccount, held.workspace);
      // Another open tab's own outbox is left to that tab, whose list may be newer.
      const open = new Set(((await webLocks()?.query())?.held ?? []).map((l) => l.name));
      open.delete(TAB_LOCK + this._tab);
      const keys = await this._outboxDb.keys();
      for (const key of keys) {
        const [s, account, person, tab] = key.split("|");
        const theirs = person === user || (person === UNKNOWN_PERSON && this.unknownIsMine(`${server}|${account}|${user}`));
        if (s !== server || !theirs || !account || mine.has(account)) continue;
        if (tab?.startsWith("tab-") && open.has(TAB_LOCK + tab.slice("tab-".length))) continue;
        let kept: { outbox?: unknown[]; captures?: unknown[]; count?: unknown } | null = null;
        try { kept = JSON.parse((await this._outboxDb.read(key)) || "null"); } catch { /* unreadable: nothing to count */ }
        const count = Array.isArray(kept?.outbox) ? kept.outbox.length : Array.isArray(kept?.captures) ? kept.captures.length : Number(kept?.count) || 0;
        lost.set(account, (lost.get(account) ?? 0) + count);
        await this.dropOutboxes(key, true);
      }
      for (const [account, count] of lost) {
        if (this.unknownIsMine(`${server}|${account}|${user}`)) this.write(lastPerson(server, account), null);
        if (count > 0) this.saidDropped(count, names.get(account) ?? "");
      }
    }).catch((e) => {
      console.warn("Unsent changes for a workspace you left could not be cleared", e);
    });
  }

  private saidDropped(count: number, name: string) {
    const changes = count === 1 ? "1 unsent change" : `${count} unsent changes`;
    this.dispatchEvent(new CustomEvent("refused", { detail: `${changes} for ${name || "a workspace"} ${count === 1 ? "was" : "were"} dropped because you no longer have access.` }));
  }

  // Drops the kept outboxes whose key starts with `prefix`: one person's, or
  // with `server|workspace|`, every person's for a workspace. `exact` drops
  // only the key `prefix`.
  private async dropOutboxes(prefix: string, exact = false) {
    const matches = (key: string) => (exact ? key === prefix : key.startsWith(prefix));
    const held = this.held;
    if (held && (matches(held.key) || held.key === baseOf(prefix))) this.write("held_writes", null);
    for (const key of this._unkept.keys()) if (matches(key)) this._unkept.delete(key);
    for (const key of await this._outboxDb.keys()) if (matches(key)) await this._outboxDb.write(key, null);
  }

  // The writes a session that ended left unsent, and the workspace they go
  // to once the same person opens it again.
  private get held(): { count: number; key: string; workspace: string } | null {
    try {
      const held = JSON.parse(this.read("held_writes") || "null");
      return held && typeof held.key === "string" ? held : null;
    } catch {
      return null;
    }
  }
  // Writes kept before the person was known count only while a sign-in can
  // still take them (`unknownIsMine`): a person is on record, or the
  // session that kept them is. Its mark goes with the session.
  get heldWrites() {
    const held = this.held;
    if (!held) return 0;
    const [server, account, person] = held.key.split("|");
    if (person !== UNKNOWN_PERSON) return held.count;
    const last = this.read(lastPerson(server, account));
    const takeable = last != null && (!last.startsWith(`${UNKNOWN_PERSON}:`) || last === `${UNKNOWN_PERSON}:${this.read("session_mark")}`);
    return takeable ? held.count : 0;
  }
  get leaving() { return this._leaving != null; }
  get heldWorkspace() { return this.held?.workspace ?? ""; }

  // Every way off a workspace runs this, before anything of the next
  // workspace or session starts. While the server can still be reached the
  // write being sent gets its answer, so it is not kept and sent twice, and
  // capture messages being written to the note land. Then, in one step,
  // open editors queue their drafts, held deletes are queued, the outbox is
  // kept under this workspace's own key, and the generation changes. A
  // sealed save that takes too long is not waited for; it finishes for this
  // outbox after the change. A workspace that is gone keeps nothing.
  // `after` runs before another leave can start. Answers how many writes
  // were left unsent.
  private leave(reason: Leave, after?: () => void): Promise<number> {
    if (this._leaving) return this._leaving.then(() => this.leave(reason, after));
    const run = this.runLeave(reason).then((unsent) => {
      after?.();
      return unsent;
    });
    const leaving: Promise<number> = run.finally(() => { if (this._leaving === leaving) this._leaving = null; });
    this._leaving = leaving;
    return leaving;
  }

  private async runLeave(reason: Leave): Promise<number> {
    this.stop();
    const online = reason === "switch" || reason === "signout";
    const keep = reason !== "gone";
    let sent: Promise<unknown> = Promise.resolve();
    let saved: Promise<void> | null = null;
    let key = this._outboxKey;
    let unsent = this.outbox.length;
    // A failure here must still end the workspace, or sync stays halted.
    try {
      this._flushHalted = true;
      // After a 401 the write being sent has its answer already; with the
      // token gone it may never get one.
      if (reason !== "token" && this._flushing) await within(this._flushing, online ? SEND_WAIT : HOLD_WAIT);
      const chat = this.captureChat;
      if (chat.keepsPending) {
        if (online) await within(chat.settled, HOLD_WAIT);
        chat.abandonWrites();
        if (chat.keepsPending) await within(chat.keeping, HOLD_WAIT);
      }
      // Read in first, so the save covers what was kept before. Without `me`
      // that needs the server, and there is nothing to keep yet.
      if (keep && (this.me || this.outbox.length)) await within(this.loadOutbox(), HOLD_WAIT);
      if (keep) {
        this.dispatchEvent(new Event("save-drafts"));
        sent = this.commitHolds(false, reason === "token" || reason === "unauthenticated");
      }
      unsent = this.outbox.length;
      // Not read in (the read timed out, or the person is unknown offline):
      // the writes go under a key no outbox has yet. No tab holds its lock,
      // so the next load of an outbox for the workspace takes it over.
      if (keep && this._outboxKey == null && unsent && this.server && this.accountId) {
        this._outboxKey = `${this.server}|${this.accountId}|${this.me?.user?.id ?? UNKNOWN_PERSON}|tab-${this._tab}-${crypto.randomUUID()}`;
        // No one used the workspace here before: the writes are whoever's
        // session this is.
        const last = lastPerson(this.server, this.accountId);
        if (!this.me && this.read(last) == null) this.write(last, `${UNKNOWN_PERSON}:${this.sessionMark()}`);
      }
      key = this._outboxKey;
      saved = keep && unsent ? this.snapshot() : null;
    } catch (e) {
      console.error("Leaving the workspace", e);
    }
    this._leftAt = this._saveSeq;
    this.nextGeneration();
    // A workspace that is gone: the holds end without sending anything.
    if (!keep) this.commitHolds();
    this.clearRecords();
    await within(Promise.all([saved, online ? sent : null]), HOLD_WAIT);
    if (keep && reason !== "switch" && key != null) await this.holdWrites(baseOf(key), key, unsent - (this._unkept.get(key)?.length ?? 0));
    return unsent;
  }

  // Counts the writes a session that ended left on this device for the
  // workspace and person `base`, in every tab's outbox, for the next
  // sign-in. `unsent` and `own`: this tab's, when its save may still be
  // running. Not over another person's session.
  private async holdWrites(base: string, own?: string, unsent = 0) {
    let count = unsent;
    const held = this.held;
    const workspace = held?.key === base ? held.workspace : this.workspaceName;
    try {
      for (const k of await this._outboxDb.keys()) {
        if (k !== own && (k === base || k.startsWith(`${base}|tab-`))) count += keptEntries(await this._outboxDb.read(k))?.length ?? 0;
      }
    } catch { /* counted from this tab's alone */ }
    if (this.read("token") != null && !this.sessionCurrent) return;
    try {
      this.write("held_writes", count > 0 ? JSON.stringify({ count, key: base, workspace }) : null);
    } catch (e) {
      console.warn("The count of unsent changes could not be saved", e);
    }
  }

  // Text kept beside the outbox for the open workspace and person under
  // `name`, which a reload must not lose but which is not a write to send.
  // It is dropped with the outbox (dropLeftWorkspaces, forgetWorkspace),
  // which counts `captures`, or `count` where they are sealed. The key names
  // the workspace open now; callers fix it before any await, so a write
  // after a switch still lands in the workspace it belongs to.
  keptKey(name: string) {
    const user = this.me?.user?.id;
    return user && this.hasWorkspace ? `${this.server}|${this.accountId}|${user}|${name}` : null;
  }
  readKept(key: string): Promise<string | null> { return this._outboxDb.read(key); }
  writeKept(key: string, text: string | null): Promise<void> { return this._outboxDb.write(key, text); }

  // Resolves once a sign-out in progress, if any, has finished.
  whenSignedOut() { return this._signingOut ?? Promise.resolve(); }

  // The desktop keychain refused the token: the device stays signed in, but
  // syncs nothing until the keychain opens.
  keychainLocked = false;

  // Reads the token from the keychain, moving one an earlier version kept
  // in localStorage there. A keychain that cannot be used leaves the token
  // in localStorage. A locked one is asked again before giving up.
  private async takeKeychainToken(tries = KEYCHAIN_TRIES) {
    const legacy = this.read("token");
    for (let attempt = 1; ; attempt++) {
      try {
        let token = await keychain<string | null>("session_token_get");
        if (token == null && legacy) {
          await keychain("session_token_set", { token: legacy });
          token = legacy;
        }
        this._keychainToken = token;
        this.storage.removeItem("token");
        if (this.keychainLocked) {
          this.keychainLocked = false;
          this._api = null;
          if (this.error === KEYCHAIN_LOCKED) this.error = null;
        }
        return;
      } catch (e) {
        if ((e as { kind?: string } | null)?.kind !== "locked") {
          this._keychainToken = undefined;
          return;
        }
        if (attempt >= tries) break;
      }
    }
    // An earlier version's token in localStorage still serves.
    if (legacy) {
      this._keychainToken = undefined;
      return;
    }
    this._keychainToken = null;
    this.keychainLocked = true;
    this.error = KEYCHAIN_LOCKED;
  }

  // False while the keychain stays locked; each call asks it once more.
  private async unlocked() {
    if (!this.keychainLocked) return true;
    await this.takeKeychainToken(1);
    if (this.keychainLocked) this.changed();
    return !this.keychainLocked;
  }

  // Desktop: kept in the keychain. A keychain that fails to store it keeps
  // it in memory, so the next launch asks to sign in again.
  private async setToken(token: string | null) {
    if (this._keychainToken === undefined) {
      this._token = token;
      this.write("token", token);
      return;
    }
    this._keychainToken = token;
    await keychain("session_token_set", { token }).catch(() => {});
  }

  // Connection and sign-in -------------------------------------------------

  // Checks the address is an Aquamarine server and records which sign-in
  // methods it offers. Throws ApiError when it is not reachable.
  async setServer(url: string) {
    const clean = url.trim().replace(/\/+$/, "");
    if (!serverAddress(clean)) throw new ApiError(0, SERVER_ADDRESS_FORMAT);
    const info = await new Api({ server: clean, fetch: this.fetchFn }).serverInfo();
    if (info?.name !== "Aquamarine") throw new ApiError(0, "That address is not an Aquamarine server.");
    const methods = info.sign_in || {};
    this.write("signin_github", methods.github === true);
    this.write("signin_email", methods.email === true);
    this.write("signin_google", methods.google === true);
    this.write("signups_closed", info.sign_up === "closed");
    this.write("hosted_server", info.hosted === true);
    this.write("server", clean);
    this._api = null;
    this.changed();
  }

  // The server screen opens on the address left here.
  clearServer() {
    if (this.server) this.write("last_server", this.server);
    for (const key of ["server", "signin_github", "signin_email", "signin_google", "signups_closed", "hosted_server"]) this.write(key, null);
    this._api = null;
    this.changed();
  }

  requestCode(email: string) { return this.api.requestCode(email); }

  async redeemCode(email: string, code: string, pending: string) {
    await this.finishSignIn(await this.api.redeemCode(email, code, pending, this.deviceName));
  }

  githubDeviceCode() { return this.api.githubDeviceCode(); }

  // One poll of GitHub's device flow. Signed in when the result is `done`;
  // `slow_down` means wait 5 more seconds before the next poll.
  async githubPoll(deviceCode: string) {
    return this.takeSignIn(await this.api.githubToken(deviceCode, this.deviceName));
  }

  // GitHub or Google in the system browser. Returns the page to open and the code to poll with.
  webSignInStart(provider: WebSignInProvider) { return this.api.webSignInStart(provider, this.deviceName); }

  // One poll of the browser sign-in. Signed in when the result is `done`.
  async webSignInPoll(provider: WebSignInProvider, code: string) {
    return this.takeSignIn(await this.api.webSignInToken(provider, code));
  }

  private async takeSignIn(result: SignInResult) {
    if (!result.token) return result.status || "pending";
    await this.finishSignIn(result);
    return "done";
  }

  async finishSignIn(result: SignInResult) {
    await this.setToken(result.token ?? null);
    this.write("needs_profile", result.user == null);
    this._api = null;
    this.takeAccounts(result);
  }

  // First sign-in: name and timezone make the user and their first
  // workspace, named `workspace` or after them.
  async createProfile(name: string, workspace = "") {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const result = await this.api.createProfile(name, timezone, workspace);
    this.write("needs_profile", false);
    this.takeAccounts(result);
    // The server puts a workspace the person was invited to first.
    const first = result.accounts?.[0];
    if (first && this.accounts.length > 1) this.chooseWorkspace(first.id);
  }

  async acceptInvitation(id: string) {
    const account = await this.api.acceptInvitation(id);
    this.accounts = [...this.accounts, account];
    await this.switchWorkspace(account.id);
  }

  async declineInvitation(id: string) {
    await this.api.declineInvitation(id);
    if (this.me) this.me = { ...this.me, invitations: (this.me.invitations || []).filter((i) => i.id !== id) };
    this.changed();
  }

  // In this device's time zone, not the one the person's profile was made in.
  async createWorkspace(name: string) {
    const account = await this.api.createWorkspace(name, Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
    this.accounts = [...this.accounts, account];
    await this.switchWorkspace(account.id);
  }

  async renameWorkspace(name: string) {
    const id = this.accountId;
    if (!id) return;
    const account = await this.api.renameWorkspace(id, name);
    const named = <T extends { id: string }>(a: T) => (a.id === id ? { ...a, name: account.name } : a);
    this.accounts = this.accounts.map(named);
    if (this.me) this.me = { ...this.me, account: named(this.me.account), accounts: this.me.accounts.map(named) };
    this.changed();
  }

  // Deletes the current workspace and moves to another, or to the
  // workspace chooser when none is left.
  async deleteWorkspace(confirmTakedown = false) {
    const id = this.accountId;
    if (!id) return;
    await this.api.deleteWorkspace(id, confirmTakedown);
    await this.leaveWorkspace(id, this.accounts.filter((a) => a.id !== id));
  }

  // Leaving drops what is still unsent for the workspace, so it is sent
  // first and the leave refused while any is left.
  private async sendAllFirst() {
    await this.flush();
    if (this.pending) throw new Error(`${this.pending === 1 ? "1 change hasn't" : `${this.pending} changes haven't`} synced yet. Try again once ${this.pending === 1 ? "it has" : "they have"}.`);
  }

  // The person leaves the open workspace, as a member other than its owner
  // may, and moves to another or to the workspace chooser.
  async leaveMembership(confirmUnopened = false) {
    const id = this.accountId;
    if (!id) return;
    await this.sendAllFirst();
    await this.api.leaveMembership(confirmUnopened);
    await this.leaveWorkspace(id, this.accounts.filter((a) => a.id !== id));
  }

  // Deletes the person's account, then signs this device out.
  async deleteAccount(code: string, pending: string, confirm: { takedown?: boolean; unopenedKeys?: boolean } = {}) {
    await this.sendAllFirst();
    await this.api.deleteProfile(code, pending, confirm);
    await this.signOut();
  }

  // Moves off a workspace that is gone, to the only one left or to the
  // workspace chooser. Answers how many writes for it were dropped.
  private async leaveWorkspace(id: string, accounts: Me["accounts"]) {
    this.forgetWorkspace(id);
    const unsent = await this.leave("gone");
    this.accounts = accounts;
    this.me = null;
    this.error = null;
    this._account = null;
    this.remember("account", null);
    if (this.sessionCurrent) {
      if (this.read("account") === id) this.write("account", null);
      this.forgetCopy(id);
    }
    this._api = null;
    if (this.accounts.length === 1) this.chooseWorkspace(this.accounts[0].id);
    else this.changed();
    return unsent;
  }

  takeAccounts(result: SignInResult) {
    this.accounts = result.accounts || [];
    if (this.accounts.length === 1) this.chooseWorkspace(this.accounts[0].id);
    else this.changed();
  }

  private get recentKey() { return `recent_workspaces:${this.server}`; }

  // Workspace ids on this server, last opened on this device first.
  recentWorkspaces(): string[] {
    try {
      const ids = JSON.parse(this.read(this.recentKey) || "[]");
      return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
    } catch { return []; }
  }

  // Opens `id` in this tab; other tabs stay where they are. The next tab
  // or start opens it too.
  chooseWorkspace(id: string) {
    this.write(this.recentKey, JSON.stringify([id, ...this.recentWorkspaces().filter((r) => r !== id)].slice(0, RECENT_WORKSPACES)));
    this._account = id;
    this.remember("account", id);
    if (this.sessionCurrent) this.write("account", id);
    this._cursor = 0;
    this._api = null;
    this.nextGeneration();
    clearNote();
    const me = this.me;
    const accounts = this.accounts;
    this.clearRecords();
    // The copy on this device shows until the refresh lands, and a save
    // before then keeps it rather than an empty one. Only the same person's:
    // another person's would key this tab's outbox with their id.
    if (me) {
      this.restore();
      if (this.me?.user?.id !== me.user?.id) {
        this.clearRecords();
        this._cursor = 0;
        this.me = me;
        this.accounts = accounts;
      }
    }
    // With no copy here yet, the person stays known, but not the last
    // workspace's settings.
    // A workspace created a moment ago is only in `accounts`, with its name
    // and onboarded false from the create response.
    if (this.me && this.me.account.id !== id) this.me = { ...this.me, account: [...this.me.accounts, ...accounts].find((a) => a.id === id) ?? { id, name: "" } };
    if (this._snapshot) void this.openSaved();
    this.start();
  }

  // `_signingOut` is set before the first change goes out, so the web
  // app's redirect waits for the browser session to end.
  signOut(): Promise<void> {
    if (this._signingOut) return this._signingOut;
    let finish!: () => void;
    this._signingOut = new Promise((resolve) => { finish = resolve; });
    const run = (async () => {
      const api = this.api;
      const server = this.server;
      await this.leave("signout");
      this.dropSession();
      this.changed();
      try {
        await api.signOut();
      } catch {
        // The token is dropped locally either way.
      }
      await this._tokenDropped;
      await this.endBrowserSession(server);
    })();
    const end = () => { this._signingOut = null; finish(); };
    run.then(end, end);
    return run;
  }

  // The web build is opened from the server's own pages, inside a browser
  // session that would sign the app straight back in; that session ends
  // too. The page carries the CSRF token the server wants for it.
  private async endBrowserSession(server: string | null) {
    const csrf = typeof document === "undefined" ? null : document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content;
    if (!csrf || !server || inTauri()) return;
    await forgetOfflinePages().catch(() => {});
    try {
      await (this.fetchFn ?? fetch)(`${server}/session`, {
        method: "DELETE",
        headers: { "X-CSRF-Token": csrf, Accept: "application/json" },
        credentials: "same-origin",
        redirect: "manual"
      });
    } catch {
      // Unreachable: the session ends when it expires.
    }
  }

  // Forgets the token and every workspace's copy on this device. The
  // outbox stays, for the same person's next sign-in. Storage that holds
  // another tab's newer session is left to it.
  dropSession() {
    if (this.sessionCurrent) {
      for (const key of ["account", "needs_profile", "session_mark"]) this.write(key, null);
      for (const key of this.storedKeys()) if (COPY.some((p) => key === p || key.startsWith(`${p}:`))) this.write(key, null);
      this.dispatchEvent(new CustomEvent<CopyForgotten>(COPY_FORGOTTEN, { detail: null }));
      forgetKeyAnswers(this);
      if (this._keychainToken !== undefined) this._tokenDropped = this.setToken(null);
      else this.write("token", null);
    }
    this._token = null;
    this._account = null;
    this.remember("account", null);
    this.keychainLocked = false;
    this._api = null;
    this.nextGeneration();
    this.me = null;
    this.accounts = [];
    this.clearRecords();
    forgetKeys(this)?.catch(() => {});
    forgetLinkIndex(this);
  }

  // The workspace a switch in this session came from, with its preferences,
  // which leaving clears. Setting up the new one offers the way back.
  switchedFrom: { id: string; name: string; preferences: Record<string, unknown> } | null = null;

  async switchWorkspace(id: string) {
    const from = this.accountId;
    if (from && from !== id) this.switchedFrom = { id: from, name: this.workspaceName, preferences: this.preferences };
    await this.leave("switch");
    this.chooseWorkspace(id);
  }

  // Sync -------------------------------------------------------------------

  start() {
    this.stop();
    if (typeof navigator !== "undefined" && navigator.onLine === false) this.offline = true;
    const refreshedAt = Number(this.read(this.copyKey("refreshed_at")) || 0);
    if (this.me && this.cursor > 0 && Date.now() - refreshedAt < REFRESH_EVERY) this.sync({ resume: true });
    else this.refresh();
    let last = Date.now();
    this._timer = setInterval(() => {
      const focused = typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus();
      if (!focused && Date.now() - last < SYNC_EVERY) return;
      last = Date.now();
      this.sync();
    }, FOCUSED_SYNC_EVERY);
    globalThis.addEventListener?.("online", this._onOnline);
    globalThis.addEventListener?.("offline", this._onOffline);
  }

  // A workspace or session change: work started before it is thrown away.
  private nextGeneration() {
    // The waiting copy is the workspace being left's, with its records.
    this.writeRecords();
    this._generation++;
    // The records are cleared next: until a sync loads them again nothing,
    // such as a workspace folder run, may take them for the workspace's.
    this.syncedAt = null;
    // Whatever waited for the last workspace's notes waits on, unanswered:
    // it would find this one's missing.
    this._notesMissing = false;
    this._notesIn = Promise.resolve();
    this._notesArrived = null;
    this.stopSyncing();
    this._flushHalted = false;
    // Undo would queue writes with the last workspace's ids.
    clearUndo();
    const again = this._refreshAgain;
    this._refreshAgain = null;
    again?.done();
  }

  // The workspace was deleted on this device or this person lost access to
  // it: its kept writes, everyone's, have nowhere to go. A save for it
  // still running writes nothing.
  private forgetWorkspace(id: string) {
    const prefix = `${this.server}|${id}|`;
    this._forgotten.add(prefix);
    if (this.server) this.write(lastPerson(this.server, id), null);
    forgetKeyAnswers(this, (slot) => slot.startsWith(prefix));
    this._outboxWrites = this._outboxWrites.then(() => this.dropOutboxes(prefix)).catch((e) => {
      console.warn("Unsent changes for a removed workspace could not be cleared", e);
    });
  }

  // Changes with every workspace or session change.
  get generation() { return this._generation; }
  // True when the workspace or session changed since `generation` was read.
  stale(generation: number) { return generation !== this._generation; }

  stop() {
    this.writeRecords();
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    if (this._retryTimer) clearTimeout(this._retryTimer.id);
    this._retryTimer = null;
    if (this._extendTimer) clearTimeout(this._extendTimer);
    this._extendTimer = null;
    this._extendAt = 0;
    globalThis.removeEventListener?.("online", this._onOnline);
    globalThis.removeEventListener?.("offline", this._onOffline);
  }

  // The browser's own view of the network: back online, the outbox flushes
  // at once instead of waiting for the next timer.
  private _onOnline = () => { this.sync(); };
  private _onOffline = () => { this.offline = true; this.changed(); };

  // Full fetch. Used on sign-in, workspace switch, and sync now. Asked for
  // during a sync, it runs once that sync ends, and the promise resolves
  // after it.
  async refresh(): Promise<void> {
    if (this.syncing) return this.refreshLater();
    const generation = this._generation;
    if (this.keychainLocked && !(await this.unlocked())) return;
    if (this.stale(generation)) return;
    if (this.syncing) return this.refreshLater();
    this.syncing = true;
    this.error = null;
    this.changed();
    try {
      const api = this.api;
      // Before the first sign-in sync, /me names the person whose kept
      // writes to read. Its cursor serves below unless writes go out first.
      // The first refresh of a web page starts from the /me the page carries.
      const booted = this.me || this._outboxKey != null ? null : takeBootMe(this.accountId);
      let me: Me | null = booted ?? (this.me || this._outboxKey != null ? null : await api.me());
      if (this.stale(generation)) return;
      await this.loadOutbox(me?.user?.id);
      if (this.outbox.length) {
        await this.flush();
        me = null;
      }
      if (this.stale(generation)) return;
      // The cursor is read before the lists, so a change committed while
      // they load comes again from the feed and is not skipped.
      me ??= await api.me();
      if (this.stale(generation)) return;
      // With no notes here yet, the screens show the first notes request's
      // notes while the rest load. The refresh goes on until every note is
      // in, so nothing that takes the notes for all of them runs before.
      let firstNotes = null as Page[] | null;
      let firstIn!: () => void;
      const shown = new Promise<void>((resolve) => { firstIn = resolve; });
      const allPages = api.pages(this.pages.size ? undefined : (rows) => { firstNotes = rows; firstIn(); });
      allPages.catch(() => {});
      const [[today, tasks, projects, routines, focusSessions, notifications]] = await Promise.all([
        Promise.all([api.today(), api.tasks(), api.projects(), api.routines(), api.focusSessions(), api.notifications()]),
        Promise.race([shown, allPages])
      ]);
      if (this.stale(generation)) return;
      this.takeMe(me);
      this.today = today;
      this.replaceRecords(this.tasks, tasks);
      this.replaceRecords(this.projects, projects);
      this.replaceRecords(this.routines, routines);
      this.replaceRecords(this.focusSessions, focusSessions);
      this.replaceRecords(this.notifications, notifications);
      if (firstNotes) {
        this.missNotes();
        this.takePages(firstNotes);
        this.changed();
      }
      const pages = await allPages;
      if (this.stale(generation)) return;
      this.takePages(pages);
      this.notesIn();
      this._cursor = me.cursor;
      this.dropLeftWorkspaces(me, this.accounts);
      this.accounts = me.accounts;
      this.offline = false;
      this.syncedAt = new Date();
      this.writeCopy("refreshed_at", Date.now());
      this.snapshot();
      this.loadMembers(generation);
      void this.captureChat.retryWaiting().catch(() => {});
      // The page made its /me when it loaded; ask again once the lists show.
      // The cursor stays the one read before the lists.
      if (booted && me === booted) {
        void api.me().then((fresh) => {
          if (this.stale(generation)) return;
          this.dropLeftWorkspaces(fresh, this.accounts);
          this.takeMe(fresh);
          this.accounts = fresh.accounts;
          this.changed();
        }, () => {});
      }
      // Loading the keys stores this workspace's encrypted collections on
      // this device (CollectionKeys.pin) for a later start with no network.
      // A load that fails is tried again on the next sync.
      void keysFor(this).ready().catch(() => {});
      // Best effort: pages open one at a time without it.
      this._encryptedLoad = this.loadEncryptedBodies(generation).catch(() => {});
      // Notes show without their files until this answers.
      void this.attachments.load().catch(() => {});
    } catch (e) {
      await this.failSync(e, generation);
    } finally {
      if (!this.stale(generation)) this.endSync();
    }
  }

  private async failSync(e: unknown, generation: number) {
    if (!this.stale(generation) && !(await this.leaveIfGone(e)) && !this.stale(generation)) this.fail(e);
    // A 401 signs out before the sync ends.
    await this._leaving;
  }

  // Resolves once no sync or refresh is running, including one that a
  // finished sync starts at once.
  async idle(): Promise<void> {
    while (this.syncing) await new Promise<void>((resolve) => this._idleWaiters.push(resolve));
  }

  private stopSyncing() {
    this.syncing = false;
    for (const resolve of this._idleWaiters.splice(0)) resolve();
  }

  private endSync(quiet = false) {
    this.stopSyncing();
    if (quiet) this.changedQuietly();
    else this.changed();
    const again = this._refreshAgain;
    if (again) {
      this._refreshAgain = null;
      this.refresh().finally(again.done);
    }
    // Not awaited: applying one may itself wait for a refresh.
    if (!this.error) void this.ai.applyWaiting();
  }

  // Whether this workspace's notes are end-to-end encrypted, as far as the
  // keys loaded so far tell.
  get pagesSealed() {
    return !!loadedKeys(this)?.encrypted(CORE, "pages");
  }

  // Whether this device can encrypt a note right now, from the keys already
  // loaded: false while the keychain is locked or the keys are not read yet.
  get holdsNotesKey() {
    const keys = loadedKeys(this);
    return !this.keychainLocked && !!keys && keys.encrypted(CORE, "pages") && keys.holds(CORE, "pages");
  }

  private refreshLater(): Promise<void> {
    if (!this._refreshAgain) {
      let done!: () => void;
      const promise = new Promise<void>((resolve) => { done = resolve; });
      this._refreshAgain = { promise, done };
    }
    return this._refreshAgain.promise;
  }

  // Every request answers 403 or 404 once this person can no longer open
  // the workspace (deleted elsewhere, or they were removed from it). A
  // proxy can answer 404 too, so the workspace list without it must
  // confirm. True when this device left the workspace.
  private async leaveIfGone(e: unknown): Promise<boolean> {
    const account = this.accountId;
    const mine = await this.goneFrom(e);
    if (!mine || !account) return false;
    const known = this.accounts.find((a) => a.id === account)?.name ?? "";
    const unsent = await this.leaveWorkspace(account, mine.accounts);
    if (unsent) this.saidDropped(unsent, known);
    else this.dispatchEvent(new CustomEvent("refused", { detail: `${known || "This workspace"} was deleted, or you no longer have access to it.` }));
    return true;
  }

  // The person's /me when `e` came from the open workspace being gone from
  // their list, else null.
  private async goneFrom(e: unknown) {
    const account = this.accountId;
    if (!(e instanceof ApiError) || !account || !(e.status === 404 || (e.status === 403 && !e.data?.locked))) return null;
    const mine = await new Api({ server: this.server!, token: this.token, fetch: this.fetchFn }).me().catch(() => null);
    return !mine || mine.accounts.some((a) => a.id === account) || account !== this.accountId ? null : mine;
  }

  // Incremental fetch from the change feed, after the outbox flushes.
  // `resume` is the first sync after a restart: the workspace list and
  // Today's date may have moved on without a change in the feed.
  async sync({ resume = false } = {}) {
    if (this.syncing || !this.hasWorkspace) return;
    // The feed brings changes, not the notes a refresh left unloaded.
    if (this._notesMissing) return this.refresh();
    const generation = this._generation;
    if (this.keychainLocked) {
      if (!(await this.unlocked()) || this.stale(generation) || this.syncing) return;
      // Nothing was fetched while the keychain stayed locked.
      if (!this.cursor) return this.refresh();
    }
    this.syncing = true;
    const seen = this._changes;
    const wasDown = !!this.error || this.offline;
    let quiet = false;
    try {
      await this.loadOutbox();
      await this._flushing?.catch(() => {});
      await this.takeClosedTabs().catch((e) => console.warn("The unsent changes of closed tabs could not be read", e));
      if (this.stale(generation)) return;
      // A sync that sent and received nothing leaves the snapshot as it was.
      let received = this.outbox.length > 0;
      if (this.outbox.length) await this.flush();
      if (this.stale(generation)) return;
      let touched = false;
      // Preferences, onboarding and tag colours come from /me, not the feed.
      let meChanged = false;
      let more = true;
      while (more) {
        const feed = await this.api.changes(this.cursor);
        if (this.stale(generation)) return;
        // The server pruned the changes after this cursor, deletions among
        // them: only a full refresh brings this device back in step.
        if (feed.reset) {
          void this.refreshLater();
          return;
        }
        if (feed.changes.length) received = true;
        for (const change of feed.changes) {
          if (change.type === "Account" || change.type === "Tag") meChanged = true;
          else touched = this.apply(change) || touched;
        }
        this._cursor = feed.cursor;
        more = feed.more === true;
      }
      // The list is not kept between runs, and a restart resumes from the
      // feed, which no longer holds the files added before.
      if (resume || !this.attachments.loaded) void this.attachments.load().catch(() => {});
      const day = dayOf(new Date(), this.pref("timezone") || undefined);
      const newDay = this._syncedDay != null && this._syncedDay !== day;
      const [me, today] = await Promise.all([
        meChanged || resume ? this.api.me() : null,
        touched || resume || newDay || this.today == null ? this.api.today() : null
      ]);
      if (this.stale(generation)) return;
      if (me) {
        this.dropLeftWorkspaces(me, this.accounts);
        this.takeMe(me);
        this.accounts = me.accounts;
        this.loadMembers(generation);
      }
      if (today) this.today = today;
      this._syncedDay = day;
      this.error = null;
      this.offline = false;
      this.syncedAt = new Date();
      if (received || me || today) this.snapshot();
      // This runs every five seconds while the app has focus. One that
      // brought nothing, while text is being edited, does not draw every
      // screen again: on an e-ink tablet that held up typing. Otherwise it
      // still does, because screens such as the calendar fetch their range
      // again on a sync, for changes that come in without records.
      quiet = !received && !me && !today && !wasDown && this._changes === seen && editingText();
      void this.captureChat.retryWaiting().catch(() => {});
    } catch (e) {
      await this.failSync(e, generation);
    } finally {
      if (!this.stale(generation)) this.endSync(quiet);
    }
  }

  // The workspace whose `me` this session has had from the server; until
  // then `me` is the copy kept on this device.
  private serverMeFor: string | null = null;
  get meFromServer() { return this.serverMeFor != null && this.serverMeFor === this.accountId; }

  // The server's `me` with the preference writes still queued laid over
  // it, so a change not yet sent does not flicker back to the old value.
  private takeMe(me: Me) {
    this.serverMeFor = me.account.id;
    let preferences = me.account.preferences;
    for (const entry of this.outbox) {
      if (entry.kind === "prefs") preferences = { ...preferences, ...entry.prefs };
      if (entry.kind === "ext_approvals") preferences = { ...preferences, extensions: withApprovals(preferences?.extensions, entry.approvals) };
    }
    this.me = !preferences || preferences === me.account.preferences ? me : { ...me, account: { ...me.account, preferences } };
    if (me.account.onboarded && !me.account.setup_pending && !this.setUpBefore) this.write("set_up", "true");
    if (this.aiEnabled) void this.ai.loadProposals();
  }

  apply(change: Change): boolean {
    const { type, record_id: id, record } = change;
    if (type === "ExtensionRecord") {
      if (this.recordsHeld) this.recordsWaiting = true;
      else this.extensionRecordsVersion++;
      return false;
    }
    if (type === "Attachment") {
      void this.attachments.apply(change).catch(() => {});
      return false;
    }
    const map = ({
      Task: this.tasks, Project: this.projects, Page: this.pages, Routine: this.routines, FocusSession: this.focusSessions, Notification: this.notifications
    } as Record<string, Map<string, any>>)[type];
    if (!map) return type === "CalendarEvent" || type === "RoutineRun";
    const touchesToday = type !== "FocusSession" && type !== "Notification";
    // A record with a write still waiting keeps the local version; the
    // flush brings the server's answer.
    if (this.heldBack(id) || this.outbox.some((e) => "id" in e && e.id === id)) return false;
    if (record == null || change.action === "deleted") {
      map.delete(id);
      if (type === "Task") this.dropSubtask(id);
    } else if (type === "Task" && record.parent_id != null) {
      // Subtasks are not listed on their own; Today is refetched instead.
      map.delete(id);
      this.keepSubtask(record as unknown as Task);
      return true;
    } else {
      map.set(id, type === "Page" ? { ...this.knownPage(id), ...record } : record);
    }
    return touchesToday;
  }

  // The page on this device to lay the server's fields over. One restored
  // sealed is locked only until it opens, so the server's answer decides.
  private knownPage(id: string): Partial<Page> | undefined {
    const page = this.pages.get(id);
    if (!page || !this._unopened.has(page)) return page;
    const { locked: _locked, ...rest } = page;
    return rest;
  }

  // Records a failed request. A 401 signs this device out; the Api calls
  // this for every request, so writes do it too. Without the token, while
  // the keychain is locked, a 401 says nothing about the session.
  fail(e: unknown) {
    if (!(e instanceof ApiError)) throw e;
    if (this.keychainLocked) return;
    this.error = e.message;
    if (e.unreachable) this.offline = true;
    // A 401 while leaving is the leave's to finish.
    if (e.unauthenticated && this.signedIn && !this._leaving) {
      void this.leave("unauthenticated", () => {
        this.dropSession();
        this.changed();
      });
    }
  }

  // Calendar ---------------------------------------------------------------

  // The calendar for a date range, with the event writes still waiting laid
  // over it. With the server unreachable it is built from the tasks on this
  // device and the events last fetched.
  async calendar(from: string, to: string, zone?: string): Promise<Calendar> {
    const generation = this._generation;
    const key = zone ? `${from}:${to}:${zone}` : `${from}:${to}`;
    // The event writes waiting are laid over the answer.
    await this.loadOutbox();
    try {
      // A write being sent lands before the range is read back.
      if (this._flushing) await this._flushing;
      // A request sent before a write or a sync may miss it, so those start another.
      const asked = `${generation}|${this.writesSent}|${this.syncedAt?.getTime()}|${key}`;
      let request = this.calendarRequests.get(asked);
      if (!request) {
        request = this.api.calendar(from, to, zone).then((calendar) => {
          if (this.stale(generation)) return calendar;
          this.calendars.delete(key);
          this.calendars.set(key, calendar);
          for (const old of this.calendars.keys()) {
            if (this.calendars.size <= CALENDARS_KEPT) break;
            this.calendars.delete(old);
          }
          this.snapshot();
          return calendar;
        });
        const sent = request;
        this.calendarRequests.set(asked, sent);
        void sent.catch(() => {}).finally(() => this.calendarRequests.delete(asked));
      }
      const calendar = await request;
      if (this.stale(generation)) return calendar;
      return this.withPendingEvents(calendar);
    } catch (e) {
      if (!(e instanceof ApiError) || !e.unreachable || this.stale(generation)) throw e;
      const wasOffline = this.offline;
      this.fail(e);
      if (!wasOffline) this.changed();
      return this.withPendingEvents(this.localCalendar(from, to));
    }
  }

  // The last answer for exactly this range that this device kept, or null.
  // A screen shows it while `calendar` asks the server again.
  keptCalendar(from: string, to: string, zone?: string): Calendar | null {
    const kept = this.calendars.get(zone ? `${from}:${to}:${zone}` : `${from}:${to}`);
    return kept ? this.withPendingEvents(kept) : null;
  }

  // `id`: a uuid the caller already handed out, which the server then keeps.
  createEvent(attrs: Partial<CalendarEvent>, id = localId()) {
    this.placeOnToday(id, { source: "aquamarine", ...attrs, id } as CalendarEvent);
    this.enqueue({ kind: "event.create", id, uid: isLocal(id) ? crypto.randomUUID() : id, attrs });
    return id;
  }

  updateEvent(id: string, attrs: Partial<CalendarEvent>) {
    const known = this.findEvent(id, []);
    if (known) this.placeOnToday(id, { ...writtenEvent(known, attrs), id });
    const external = known != null && this.plainEvent(known);
    // An encrypted event's text is sealed as a whole, so a change to one
    // field sends them all. A connected calendar's event is never sealed.
    if (known && !external && EVENT_FIELDS.some((f) => f in attrs)) {
      attrs = { ...Object.fromEntries(EVENT_FIELDS.map((f) => [f, known[f] ?? (f === "record_refs" ? [] : "")])), ...attrs };
    }
    this.enqueue({ kind: "event.update", id, attrs, ...(external ? { external } : {}) });
  }

  // A connected calendar's event, whose text stays plain. One whose text
  // arrived sealed since this device last opened the workspace is not, so a
  // server that relabels it cannot have its next edit sent in plain.
  plainEvent(event: CalendarEvent) {
    return event.source != null && event.source !== "aquamarine" && !this._sealedEvents.has(event.id);
  }

  deleteEvent(id: string) {
    this.placeOnToday(id, null);
    this.enqueueDelete({ kind: "event.delete", id });
  }

  // Queues a delete. A record made on this device whose create was never
  // sent is just forgotten; once sent, the server may have it, so the
  // create stays and the delete follows it, moved to the server's id by
  // `adopt`. A capture of several lines also stays for its other lines.
  private enqueueDelete(entry: Entry & { kind: "task.delete" | "project.delete" | "routine.delete" | "event.delete"; id: string }) {
    entry.id = this.serverId(entry.id);
    const id = entry.id;
    if (!isLocal(id)) return this.enqueue(entry);
    const create = this.outbox.find((e) => isCreate(e) && madeIds(e).includes(id)) as Extract<Entry, { uid: string }> | undefined;
    // The server made nothing for a draft: deleting it discards it, or one
    // line of a refused capture.
    if (create?.refused != null && !(create.kind === "capture" && madeIds(create).some((i) => i !== id && this.tasks.has(i)))) {
      return this.discardDraft(id);
    }
    const kept = !!create && create.refused == null && (create.tried || madeIds(create).length > 1);
    this.outbox = this.outbox.filter((e) => (e === create && (kept || create.refused != null)) || !("id" in e && e.id === id));
    if (kept) return this.enqueue(entry);
    this.snapshot();
    this.changed();
  }

  // Deletes held back while Undo is offered: the record is gone here and
  // the server's copy is not shown again, but the delete is only queued
  // once `until` settles, so Undo puts back the same record. The server
  // has no restore for these. Closing the page (saveNow), switching the
  // workspace, signing out and a 401 end the window early and queue them.
  // `closing`: the page is going, so a request sent now must outlive it.
  // `dead`: the session's token no longer works, so nothing is sent.
  // `saved`: the records the delete took out, which the saved copy keeps
  // until the delete is queued, so a crash meanwhile undoes it.
  private holds = new Map<string, { commit: (closing?: boolean, dead?: boolean) => unknown; handle: { undo: () => void; settled: Promise<void>; end?: () => unknown }; until?: Promise<unknown>; saved?: Held }>();

  // Commits the holds whose Undo window has run out while a timer of the
  // page, put in the background, was stopped: a mobile browser may close it
  // there without a pagehide.
  commitEndedHolds() {
    for (const { commit, until } of [...this.holds.values()]) if (until && undoWindowOver(until)) commit(true);
  }

  private heldBack(id: string) {
    for (const key of this.holds.keys()) if (key === id || this.serverId(key) === id) return true;
    return false;
  }

  // Settles once the deletes sent straight to the server are answered.
  private commitHolds(closing = false, dead = false) {
    return Promise.all([...this.holds.values()].map(({ commit }) => commit(closing, dead)));
  }

  holdDelete(kind: "task" | "project" | "routine", id: string, wait?: Promise<unknown>) {
    const already = this.holds.get(id);
    if (already) return already.handle;
    const until = wait ?? undoWindow();
    const generation = this._generation;
    const { restore, saved } = this.removeForHold(kind, id);
    let settle!: () => void;
    const settled = new Promise<void>((done) => (settle = done));
    const current = () => this.holds.get(id)?.commit === commit;
    const commit = () => {
      settle();
      if (!current()) return;
      this.holds.delete(id);
      if (this.stale(generation)) return;
      const now = this.serverId(id);
      void (kind === "task" ? this.deleteTask(now) : kind === "project" ? this.deleteProject(now) : this.deleteRoutine(now));
    };
    const handle = {
      undo: () => {
        if (!current()) throw new Error("It was already deleted, so it can't be brought back.");
        this.holds.delete(id);
        settle();
        if (this.stale(generation)) return;
        restore(this.serverId(id));
        this.snapshot();
        this.changed();
      },
      settled
    };
    this.holds.set(id, { commit, handle, until, saved });
    void until.then(commit, commit);
    this.snapshot();
    this.changed();
    return handle;
  }

  // Tags whose delete waits out its Undo window; tag lists leave them out.
  readonly heldTags = new Set<string>();

  // A tag whose delete is held keeps its name: the delete is still sent
  // when its Undo window ends.
  async renameTag(tag: { id: string; name: string }, name: string) {
    if (this.heldTags.has(tag.name)) throw new Error(`#${tag.name} was deleted. Undo the delete to rename it.`);
    return this.api.updateTag(tag.id, { name });
  }

  // A delete the server cannot undo and that has no outbox entry, held like
  // holdDelete's and sent when its window ends, with the Api of the
  // workspace it was made in. Nothing is sent once the workspace or session
  // changed, or after a leave whose token no longer works. `answer` hears
  // null once the server deleted it (a 404 too: another device did first),
  // the error when it did not, and undefined when it was not sent.
  private holdServerDelete(key: string, send: (api: Api, closing: boolean) => Promise<unknown>, answer: (error: unknown) => unknown, wait?: Promise<unknown>) {
    const already = this.holds.get(key);
    if (already) return already.handle;
    const generation = this._generation;
    const api = this.api;
    let settle!: () => void;
    const settled = new Promise<void>((done) => (settle = done));
    const current = () => this.holds.get(key)?.commit === commit;
    const commit = (closing = false, dead = false) => {
      settle();
      if (!current()) return;
      this.holds.delete(key);
      if (dead || this.stale(generation)) return answer(undefined);
      return send(api, closing).then(() => answer(null), (e) => answer(e instanceof ApiError && e.status === 404 ? null : e));
    };
    const end = () => commit();
    const handle = {
      undo: () => {
        if (!current()) throw new Error("It was already deleted, so it can't be brought back.");
        this.holds.delete(key);
        settle();
        answer(undefined);
      },
      settled,
      end
    };
    const until = wait ?? undoWindow();
    this.holds.set(key, { commit, handle, until });
    void until.then(end, end);
    return handle;
  }

  // A tag's delete. The server cannot bring a tag back: the delete also
  // takes the "#" out of titles and bodies. A failure puts the tag back and
  // says which one.
  holdTagDelete(tag: { id: string; name: string }, wait?: Promise<unknown>) {
    const generation = this._generation;
    const putBack = () => {
      if (this.stale(generation)) return;
      this.heldTags.delete(tag.name);
      this.changed();
    };
    const handle = this.holdServerDelete(`tag:${tag.id}`, (api, closing) => api.deleteTag(tag.id, closing), async (e) => {
      if (e === null && !this.stale(generation)) {
        this.setTagColor(tag.name, null);
        // Items still carry the tag until the refresh brings them back without it.
        await this.refresh().catch(() => {});
      }
      putBack();
      if (e != null) note(`#${tag.name} wasn't deleted: ${errorText(e)}`, "error");
    }, wait);
    this.heldTags.add(tag.name);
    this.changed();
    return handle;
  }

  // A workflow's delete. `sent` answers whether the server deleted it.
  holdWorkflowDelete(id: string, wait?: Promise<unknown>) {
    let answer!: (deleted: boolean) => void;
    const sent = new Promise<boolean>((done) => (answer = done));
    const handle = this.holdServerDelete(`workflow:${id}`, (api, closing) => api.deleteWorkflow(id, closing), (e) => {
      answer(e === null);
      if (e != null) note(`The workflow wasn't deleted: ${errorText(e)}`, "error");
    }, wait);
    return { ...handle, sent, end: handle.end! };
  }

  // Takes a record out of the maps as its delete would, and answers how to
  // put it back under its id at that time.
  private removeForHold(kind: "task" | "project" | "routine", id: string): { restore: (now: string) => void; saved: Held } {
    const saved: Held = { tasks: [], children: [], under: [], projects: [], projectTasks: [], routines: [] };
    if (kind === "routine") {
      const routine = this.routines.get(id);
      if (routine) saved.routines.push(routine);
      this.routines.delete(id);
      return { saved, restore: (now) => { if (routine) this.routines.set(now, { ...routine, id: now }); } };
    }
    if (kind === "project") {
      const project = this.projects.get(id);
      if (project) saved.projects.push(project);
      const tasks = [...this.tasks.values()].filter((t) => t.project_id === id).map((t) => t.id);
      saved.projectTasks = tasks;
      this.projects.delete(id);
      for (const t of tasks) this.tasks.set(t, { ...this.tasks.get(t)!, project_id: null });
      return {
        saved,
        restore: (now) => {
          if (project) this.projects.set(now, { ...project, id: now });
          for (const t of tasks) {
            const task = this.tasks.get(this.serverId(t));
            if (task && task.project_id == null) this.tasks.set(task.id, { ...task, project_id: now });
          }
        }
      };
    }
    const task = this.tasks.get(id);
    const children = this.subtasks.get(id);
    const under = [...this.subtasks].flatMap(([parent, list]) => {
      const at = list.findIndex((t) => t.id === id);
      return at < 0 ? [] : [{ parent, at, sub: list[at] }];
    });
    if (task) saved.tasks.push(task);
    if (children) saved.children.push([id, children]);
    saved.under = under;
    this.tasks.delete(id);
    this.dropSubtask(id);
    return { saved, restore: (now) => {
      if (task) this.tasks.set(now, { ...task, id: now });
      if (children) this.subtasks.set(now, children.map((t) => ({ ...t, parent_id: now })));
      for (const { parent, at, sub } of under) {
        const key = this.serverId(parent);
        const list = this.subtasks.get(key) ?? [];
        if (!list.some((t) => t.id === now)) this.subtasks.set(key, [...list.slice(0, at), { ...sub, id: now, parent_id: key }, ...list.slice(at)]);
      }
    } };
  }

  // The tasks, subtasks, projects and routines to save: held deletes are
  // not queued yet, so their records are saved as they were.
  private withHeld() {
    const tasks = new Map(this.tasks);
    const subtasks = new Map(this.subtasks);
    const projects = new Map(this.projects);
    const routines = new Map(this.routines);
    const now = <T extends { id: string }>(r: T) => ({ ...r, id: this.serverId(r.id) });
    for (const { saved } of this.holds.values()) {
      if (!saved) continue;
      for (const t of saved.tasks) tasks.set(this.serverId(t.id), now(t));
      for (const [parent, list] of saved.children) subtasks.set(this.serverId(parent), list);
      for (const { parent, at, sub } of saved.under) {
        const key = this.serverId(parent);
        const list = subtasks.get(key) ?? [];
        if (!list.some((t) => t.id === this.serverId(sub.id))) subtasks.set(key, [...list.slice(0, at), now(sub), ...list.slice(at)]);
      }
      for (const p of saved.projects) {
        projects.set(this.serverId(p.id), now(p));
        for (const t of saved.projectTasks) {
          const task = tasks.get(this.serverId(t));
          if (task && task.project_id == null) tasks.set(task.id, { ...task, project_id: this.serverId(p.id) });
        }
      }
      for (const r of saved.routines) routines.set(this.serverId(r.id), now(r));
    }
    return { tasks: [...tasks.values()], subtasks: [...subtasks], projects: [...projects.values()], routines: [...routines.values()] };
  }

  // Events of the days this device last fetched, each once.
  cachedEvents(): CalendarEvent[] {
    const all = [...[...this.calendars.values()].flatMap((c) => c.days), ...(this.today ? [{ events: this.today.events }] : [])];
    const byId = new Map<string, CalendarEvent>();
    for (const day of all) for (const e of day.events) if (!byId.has(e.id)) byId.set(e.id, e);
    return [...byId.values()];
  }

  private findEvent(id: string, days: CalendarDay[]): CalendarEvent | undefined {
    const all = [days, ...[...this.calendars.values()].reverse().map((c) => c.days), this.today ? [{ events: this.today.events }] : []];
    for (const list of all) for (const day of list) {
      const event = day.events.find((e) => e.id === id);
      if (event) return event;
    }
    return undefined;
  }

  // A repeating event is placed by its rule, so until the WebAssembly has
  // loaded Today keeps the version it has. The latest placement of an id
  // wins.
  private unplaced = new Map<string, CalendarEvent>();

  private placeOnToday(id: string, event: CalendarEvent | null) {
    if (!this.today) return;
    if (event?.recurrence && !wasmLoaded()) {
      this.unplaced.set(id, event);
      void wasmReady.then(() => {
        if (this.unplaced.get(id) !== event) return;
        this.placeOnToday(id, event);
        this.changed();
      });
      return;
    }
    this.unplaced.delete(id);
    const day = { date: this.today.date, events: this.today.events.filter((e) => e.id !== id) };
    if (event) placeEvent([day], event);
    this.today = { ...this.today, events: day.events };
  }

  // The server's version of an event, or null once deleted, replaces the
  // one in the fetched ranges kept on this device.
  private settleEvent(ids: string[], event: CalendarEvent | null) {
    for (const calendar of this.calendars.values()) {
      for (const day of calendar.days) day.events = day.events.filter((e) => !ids.includes(e.id));
      if (event) placeEvent(calendar.days, event);
    }
    for (const id of ids) this.placeOnToday(id, null);
    if (event) this.placeOnToday(event.id, event);
  }

  withPendingEvents(calendar: Calendar): Calendar {
    const entries = this.outbox.filter((e) => e.kind.startsWith("event."));
    if (!entries.length && !this.holds.size) return calendar;
    // Tasks whose delete is held back leave the days too.
    const shown = (t: Task) => !this.heldBack(t.id);
    const days = calendar.days.map((d) => ({ ...d, events: [...d.events], scheduled: d.scheduled.filter(shown), due: d.due.filter(shown) }));
    for (const entry of entries) {
      if (!("id" in entry)) continue;
      const known = entry.kind === "event.create" ? undefined : this.findEvent(entry.id, days);
      for (const day of days) day.events = day.events.filter((e) => e.id !== entry.id);
      if (entry.kind === "event.create") placeEvent(days, { source: "aquamarine", ...entry.attrs, id: entry.id } as CalendarEvent);
      else if (entry.kind === "event.update" && known) placeEvent(days, { ...writtenEvent(known, entry.attrs), id: entry.id });
    }
    return { ...calendar, days };
  }

  private localCalendar(from: string, to: string): Calendar {
    const cached = [...this.calendars.values()].reverse();
    const roots = [...this.tasks.values()].filter((t) => t.parent_id == null);
    const time = (t: Task) => new Date(t.scheduled_at!).getTime();
    const days: CalendarDay[] = [];
    for (let date = from; date <= to; date = addDays(date, 1)) {
      const events = this.today?.date === date
        ? this.today.events
        : cached.flatMap((c) => c.days).find((d) => d.date === date)?.events || [];
      days.push({
        date,
        events,
        scheduled: roots.filter((t) => t.scheduled_at && isoDate(new Date(t.scheduled_at)) === date).sort((a, b) => time(a) - time(b)),
        due: roots.filter((t) => !t.scheduled_at && t.status !== "done" && t.due_on === date)
      });
    }
    return { from, to, today: this.today?.date || isoDate(new Date()), hours: cached[0]?.hours || [], days };
  }

  // Writes -----------------------------------------------------------------

  // Queues an entry and starts a flush. The local change is already made.
  private enqueue(entry: Entry) {
    entry.at ??= Date.now();
    // A screen may still hold the local id of a record whose create was answered.
    for (const [local, id] of this.adopted) relink([entry], local, id);
    this.outbox.push(entry);
    this.snapshot();
    this.changedFor(entry);
    this.flush();
  }

  // Sends queued writes in order. Stops at the first the server cannot be
  // reached for and leaves it queued; drops one the server refused.
  flush(): Promise<void> {
    this._flushing ??= this.loadOutbox().then(() => this.runFlush()).finally(() => { this._flushing = null; });
    return this._flushing;
  }

  private async runFlush() {
    const generation = this._generation;
    // Writes kept from before go first; until they are read, nothing is sent.
    if (this._outboxKey == null || this.keychainLocked) return;
    // Not awaited when nothing waits: the first write goes out before anything else can run.
    // Writes kept for the device key open first, so their notes show them while they wait.
    if (this.outbox.some((e) => e.sealed?.device && !this._unopenable.has(e))) {
      await this._opening;
      await this.openSaved();
      if (this.stale(generation)) return;
      for (const e of this.outbox) if (e.sealed?.device) this._unopenable.add(e);
    }
    if (this.outbox.some((e) => e.refused === KEY_WAIT)) await this.releaseKeyWaits();
    while (!this.stale(generation) && !this._flushHalted) {
      const drafts = new Set([...this.draftIds(), ...this.keyWaitIds()]);
      // A record's writes wait out a retry it was told to wait for.
      const now = Date.now();
      const waiting = this.outbox.filter((e) => e.retryAt != null && e.retryAt > now);
      // An extension's writes wait until it runs on this device.
      const entry = this.outbox.find((e) => !this.waitsOnDraft(e, drafts) && (e.kind !== "ext_record" || !!this.extensionSender?.ready(e.ext)) && !waiting.some((w) => w === e || sameRecord(w, e)));
      if (!entry) {
        if (waiting.length) this.retryAt(Math.min(...waiting.map((w) => w.retryAt!)));
        break;
      }
      // Restored sealed: it waits until this device can open it. An opening
      // started before the outbox was read does not cover it.
      if (entry.sealed) {
        await this._opening;
        await this.openSaved();
      }
      if (this.stale(generation)) return;
      // Kept for a device key this device no longer has: it waits, with the
      // writes to its record, and the others go on.
      if (entry.sealed?.device) {
        this._unopenable.add(entry);
        continue;
      }
      if (entry.sealed) return;
      if (isCreate(entry) && !entry.tried) {
        entry.tried = true;
        this.snapshot();
      }
      try {
        this._sending = entry;
        await this.send(entry, generation);
        this._sending = null;
        if (this.stale(generation)) return;
        this.offline = false;
      } catch (e) {
        this._sending = null;
        if (this.stale(generation)) return;
        if (e instanceof ExtensionNotReady) continue;
        if (!(e instanceof ApiError)) throw e;
        // Another device turned on end-to-end encryption since this one
        // last looked: read the keys again and seal the write this time.
        if (e.status === 403 && e.data?.locked && !this._resealed.has(entry)) {
          this._resealed.add(entry);
          await this.api.sealing?.reload().catch(() => {});
          continue;
        }
        // Another device deleted the record this create made, after an
        // attempt whose answer was lost.
        if (e.status === 410 && isCreate(entry)) {
          this.dropCreate(entry);
          await this.revert(entry, generation);
          continue;
        }
        // Published from another device after this one queued the archive.
        const refusal = e.status === 409 && entry.kind === "page.archive"
          ? new ApiError(409, "Not archived: this note was published from another device.") : e;
        // A timeout, a rate limit or a write that met another says nothing
        // about the write itself: it stays queued for the next sync.
        if (e.unreachable || e.unauthenticated || e.retryable || [408, 425, 429].includes(e.status)) {
          this.fail(refusal);
          this.changed();
          return;
        }
        // An encrypted record that kept changing while the host merged and
        // resent it: the write stays queued, as a note edit does, and its
        // record's writes wait a while before the next try.
        if (e.status === 409 && entry.kind === "ext_record" && entry.op === "update" && entry.changes) {
          entry.retries = (entry.retries ?? 0) + 1;
          entry.retryAt = Date.now() + Math.min(RETRY_FIRST * 2 ** (entry.retries - 1), RETRY_MOST);
          this.snapshot();
          this.changed();
          continue;
        }
        // Another member deleted the record: every change queued for it
        // goes, said once, and the record is not brought back. A delete of
        // it has nothing left to do.
        if (e.status === 404 && (editsRecord(entry) || DELETES.has(entry.kind))) {
          // The whole workspace may be gone. Leaving it waits for this
          // flush, so it starts once the flush has ended.
          if (await this.goneFrom(e)) {
            void this._flushing?.catch(() => {}).then(() => this.leaveIfGone(e)).catch(() => {});
            return;
          }
          if (this.stale(generation)) return;
          if (DELETES.has(entry.kind)) {
            if (entry.kind === "event.delete") this.settleEvent([entry.id], null);
            this.dequeue(entry);
            this.snapshot();
            this.changedFor(entry);
            continue;
          }
          this.outbox = this.outbox.filter((other) => other === entry || !sameRecord(other, entry));
          this.dequeue(entry);
          this.dispatchEvent(new CustomEvent("refused", { detail: entry.kind === "ext_record" ? e.message : "This task was deleted, so your change wasn't saved." }));
          await this.revert(entry, generation);
          continue;
        }
        // Note or event text this device has no key to seal stays queued,
        // held until the key arrives (releaseKeyWaits), never reverted.
        if (refusal.data?.locked && splitEntry(entry) && (!isCreate(entry) || entry.kind === "event.create" || this.keepsDraft(entry))) {
          entry.refused = KEY_WAIT;
          this.dispatchEvent(new CustomEvent("refused-locked", { detail: `Not saved: ${KEY_WAIT}.` }));
          this.snapshot();
          this.changed();
          continue;
        }
        // A draft says "Not saved" where it is shown and in the sync status,
        // so only a refusal that wants the encryption settings is also told,
        // and the sync is not failed: its Retry would only refresh.
        const draft = isCreate(entry) && this.keepsDraft(entry);
        if (!draft) this.fail(refusal);
        if (refusal.data?.locked) this.dispatchEvent(new CustomEvent("refused-locked", { detail: refusal.message }));
        else if (!draft) this.dispatchEvent(new CustomEvent("refused", { detail: refusal.message }));
        if (draft) {
          entry.refused = refusal.message;
          this.snapshot();
          this.changed();
          continue;
        }
        if (isCreate(entry)) {
          this.dropCreate(entry);
          this._refusals.set(entry.id, refusal.message);
        } else this.dequeue(entry);
        // The typed text outlives the revert as a new note. A copy refused in
        // turn (one too large for the server, say) stays as a draft.
        if (entry.kind === "page.update" && entry.attrs.body != null && !refusal.data?.locked) {
          const title = entry.attrs.title ?? this.pages.get(entry.id)?.title ?? "";
          this.createPage(`${title}${CONFLICT_COPY}`, entry.attrs.body, null, this.pages.get(entry.id)?.kind === "canvas" ? "canvas" : "page");
        }
        await this.revert(entry, generation);
        continue;
      }
      this.dequeue(entry);
      this.snapshot();
      this.changedFor(entry);
    }
  }

  // Writes held for this device's key go again once it can seal their
  // collection, or the collection is no longer encrypted.
  private async releaseKeyWaits() {
    const held = this.outbox.filter((e) => e.refused === KEY_WAIT);
    if (!held.length || !this.api.sealing) return;
    // The key may have been granted since the keys last loaded.
    await this.api.sealing.reload().catch(() => {});
    const open = new Map<Sealable, boolean>();
    for (const entry of held) {
      const collection = splitEntry(entry)?.collection ?? (entry.kind.startsWith("page.") ? "pages" : "calendar_events");
      if (!open.has(collection)) open.set(collection, (await this.api.sealing.blocked(collection).catch(() => "")) == null);
      if (open.get(collection)) delete entry.refused;
    }
    if (held.some((e) => e.refused == null)) {
      this.snapshot();
      this.changed();
    }
  }

  // Flushes again at `at`, unless a flush is already due by then; that
  // flush sets the next one for the writes still waiting.
  private _retryTimer: { id: ReturnType<typeof setTimeout>; at: number } | null = null;
  private retryAt(at: number) {
    if (this._retryTimer && this._retryTimer.at <= at) return;
    if (this._retryTimer) clearTimeout(this._retryTimer.id);
    const id = setTimeout(() => {
      this._retryTimer = null;
      void this.flush().catch(() => {});
    }, Math.max(0, at - Date.now()));
    this._retryTimer = { id, at };
  }

  // Removes the entry that was sent. Deleting a record while its write is in
  // flight already took it out of the queue, so the first entry may be another.
  private dequeue(entry: Entry) {
    const at = this.outbox.indexOf(entry);
    if (at >= 0) this.outbox.splice(at, 1);
  }

  // A create the server will not take: the writes queued for the record
  // would name a local id it never had, so they go with it.
  private dropCreate(create: Extract<Entry, { uid: string }>) {
    const ids = madeIds(create);
    this.outbox = this.outbox.filter((e) => e !== create && !("id" in e && ids.includes(e.id)));
    for (const entry of this.outbox) if ("ids" in entry) entry.ids = entry.ids.filter((i) => !ids.includes(i));
  }

  // Whether a refused create keeps its record as a draft: one of a kind the
  // app shows drafts for, whose record is still here and not being deleted.
  private keepsDraft(create: Extract<Entry, { uid: string }>) {
    if (!DRAFTS.has(create.kind)) return false;
    if (create.kind === "page.create") return this.pages.has(create.id) && !this.pages.get(create.id)!.archived_at;
    // A deleted line of a capture is gone from `tasks`; the others stay.
    if (create.kind === "capture") return madeIds(create).some((id) => this.tasks.has(id));
    const id = create.id;
    if (this.outbox.some((e) => e.kind === "task.delete" && e.id === id)) return false;
    return this.tasks.has(id) || [...this.subtasks.values()].some((list) => list.some((t) => t.id === id));
  }

  // The server refused the write: the local record goes back to the
  // server's version, and a record it never had is dropped.
  private async revert(entry: Entry, generation: number) {
    const api = this.liveApi(generation);
    try {
      if ("id" in entry && isLocal(entry.id)) {
        if (this.pages.has(entry.id)) this.dropNote(entry.id);
        this.placeOnToday(entry.id, null);
        this.tasks.delete(entry.id);
        this.dropSubtask(entry.id);
        this.pages.delete(entry.id);
        this.projects.delete(entry.id);
        this.routines.delete(entry.id);
        this.focusSessions.delete(entry.id);
        if (entry.kind === "capture") {
          for (const more of entry.more ?? []) {
            this.placeOnToday(more, null);
            this.tasks.delete(more);
          }
        }
      } else if ("id" in entry && this.heldBack(entry.id)) {
        // Its delete is held back, so the server's version stays out.
      } else if (entry.kind === "task.reorder") {
        this.replaceRecords(this.tasks, await api.tasks());
      } else if (entry.kind.startsWith("task.") && "id" in entry) {
        const task = await api.task(entry.id);
        if (task.parent_id == null) this.tasks.set(task.id, task);
      } else if (entry.kind.startsWith("page.") && "id" in entry) {
        this.pages.set(entry.id, await api.page(entry.id));
      } else if (entry.kind === "project.reorder") {
        this.replaceRecords(this.projects, await api.projects());
      } else if (entry.kind.startsWith("project.") && "id" in entry) {
        this.projects.set(entry.id, await api.project(entry.id));
      } else if (entry.kind.startsWith("routine.") && "id" in entry) {
        this.routines.set(entry.id, await api.routine(entry.id));
      } else if (entry.kind.startsWith("focus.") && "id" in entry) {
        this.focusSessions.set(entry.id, await api.focusSession(entry.id));
      } else if (entry.kind.startsWith("notification.")) {
        this.replaceRecords(this.notifications, await api.notifications());
      } else if (entry.kind === "prefs" || entry.kind === "ext_approvals") {
        this.takeMe(await api.me());
      } else if (entry.kind === "ext_record") {
        this.extensionSender?.refused(entry);
      } else if (entry.kind.startsWith("event.")) {
        this.today = await api.today();
      }
    } catch (e) {
      if (this.stale(generation)) return;
      // A deleted record answers 404; the next refresh settles it.
      if (!(e instanceof ApiError)) throw e;
      if (e.status === 404 && "id" in entry) {
        this.tasks.delete(entry.id);
        this.dropSubtask(entry.id);
        this.projects.delete(entry.id);
        this.routines.delete(entry.id);
      }
    } finally {
      if (!this.stale(generation)) {
        this.snapshot();
        this.changed();
      }
    }
  }

  // The Api, with each answer thrown away once the workspace or session
  // changed while it was awaited, so it never reaches the new one's records.
  private liveApi(generation: number): Api {
    const api = this.api;
    return new Proxy(api, {
      get: (target, key) => {
        const value = Reflect.get(target, key);
        if (typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          const result = await value.apply(target, args);
          if (this.stale(generation)) throw new Superseded();
          return result;
        };
      }
    });
  }

  // The id a record has on the server, for one made on this device.
  serverId(id: string) {
    let current = id;
    while (this.adopted.has(current)) current = this.adopted.get(current)!;
    return current;
  }

  // The server's answer to the write being sent, unless a later write to
  // the same record is still waiting: its local version stays until that
  // write's own answer, so an older answer never undoes a newer edit.
  // A record whose delete is held back stays out.
  private accept<T extends { id: string }>(map: Map<string, T>, record: T) {
    if (this.heldBack(record.id) || this.outbox.some((e) => e !== this._sending && "id" in e && e.id === record.id)) return;
    map.set(record.id, record);
  }

  // The entry `send` is sending. A refused create ahead of it stays in the
  // outbox, so it is not always the first.
  private _sending: Entry | null = null;

  private acceptTask(task: Task) {
    if (task.parent_id == null) this.accept(this.tasks, task);
    else if (!this.outbox.some((e) => e !== this._sending && "id" in e && e.id === task.id)) this.keepSubtask(task);
  }

  // Puts a subtask in its parent's list when that list is on this device.
  private keepSubtask(task: Task) {
    const list = this.subtasks.get(task.parent_id!);
    if (!list || this.heldBack(task.id)) return;
    this.subtasks.set(task.parent_id!, list.some((t) => t.id === task.id) ? list.map((t) => (t.id === task.id ? task : t)) : [...list, task]);
  }

  // Forgets a deleted task as a subtask, and as a parent.
  private dropSubtask(id: string) {
    this.subtasks.delete(id);
    for (const [parent, list] of this.subtasks) if (list.some((t) => t.id === id)) this.subtasks.set(parent, list.filter((t) => t.id !== id));
  }

  // A task's subtasks from the server, or the ones last seen on this device
  // while the server is unreachable; null when this device never had them.
  async loadSubtasks(parentId: string): Promise<Task[] | null> {
    if (!isLocal(parentId)) {
      try {
        const { subtasks } = await this.api.task(parentId);
        // One with a write still waiting keeps the local version.
        const waiting = (this.subtasks.get(parentId) ?? []).filter((t) => this.outbox.some((e) => "id" in e && e.id === t.id));
        const held = new Set(waiting.map((t) => t.id));
        this.subtasks.set(parentId, [...subtasks.filter((t) => !held.has(t.id) && !this.heldBack(t.id)), ...waiting]);
        this.snapshot();
      } catch (e) {
        if (!(e instanceof ApiError && e.unreachable)) throw e;
      }
    }
    return this.subtasks.get(parentId) ?? (isLocal(parentId) ? [] : null);
  }

  private async send(entry: Entry, generation: number) {
    const api = this.liveApi(generation);
    // The server's answer to an event write is placed by its rule.
    if (entry.kind.startsWith("event.") && !wasmLoaded()) await wasmReady;
    switch (entry.kind) {
      case "task.create": {
        const task = await api.createTask(entry.attrs, entry.uid);
        this.adopt(entry.id, task.id);
        this.acceptTask(task);
        break;
      }
      case "task.update": {
        const task = await api.updateTask(entry.id, entry.attrs);
        this.acceptTask(task);
        break;
      }
      case "task.complete":
      case "task.reopen": {
        const task = await (entry.kind === "task.complete" ? api.completeTask(entry.id) : api.reopenTask(entry.id));
        this.acceptTask(task);
        break;
      }
      case "task.pause":
      case "task.resume":
      case "task.unschedule": {
        const task = await (entry.kind === "task.pause" ? api.pauseTask(entry.id) : entry.kind === "task.resume" ? api.resumeTask(entry.id) : api.unscheduleTask(entry.id));
        this.acceptTask(task);
        break;
      }
      case "task.delete":
        await api.deleteTask(entry.id);
        break;
      case "task.reorder":
        await api.reorderTasks(entry.ids);
        entry.ids.forEach((id, index) => { this.patchTask(id, { position: index }); });
        break;
      case "capture": {
        const result = await api.capture(entry.text, entry.from, entry.uid);
        // The local tasks stand in for the server's in order; one the server
        // did not make goes.
        madeIds(entry).forEach((local, index) => {
          const task = result.tasks[index];
          if (task) this.adopt(local, task.id);
          else this.tasks.delete(local);
        });
        for (const task of result.tasks) this.accept(this.tasks, task);
        break;
      }
      case "page.create": {
        const page = await api.createPage(entry.title, entry.body, entry.parent_id, entry.page_kind, entry.uid);
        this.adopt(entry.id, page.id);
        // A create sent again is answered with the page as it is now.
        this.rebase(page.id, page.updated_at, page.body);
        this.accept(this.pages, page);
        break;
      }
      case "page.update": {
        const body = entry.attrs.body != null && entry.base_body != null;
        // An edit whose base the server's clock never stamped reads it first.
        if (body && entry.base_updated_at == null) await this.settleConflict(api, entry, await api.page(entry.id));
        let page: Page | null = null;
        for (let attempt = 0; !page; attempt++) {
          try {
            page = await api.updatePage(entry.id, entry.attrs, this.pages.get(entry.id)?.tags ?? [], body ? entry.base_updated_at : undefined);
          } catch (e) {
            // The page changed since base_updated_at; the answer has it as it is now.
            if (!(e instanceof ApiError && e.status === 409 && e.data?.page) || attempt >= 2) throw e;
            // A write with no body is sent again on the page as it is now.
            if (body) await this.settleConflict(api, entry, (await api.sealing?.open(e.data.page)) ?? e.data.page);
          }
        }
        this.rebase(page.id, page.updated_at, entry.attrs.body ?? page.body);
        this.accept(this.pages, page);
        break;
      }
      case "page.archive":
      case "page.restore":
      case "page.favorite": {
        const page = await (entry.kind === "page.archive" ? api.archivePage(entry.id, entry.confirm_takedown) : entry.kind === "page.restore" ? api.restorePage(entry.id) : api.favoritePage(entry.id));
        this.rebase(page.id, page.updated_at, page.body);
        this.accept(this.pages, page);
        break;
      }
      case "project.create": {
        const project = await api.createProject(entry.attrs, entry.uid);
        this.adopt(entry.id, project.id);
        this.accept(this.projects, project);
        break;
      }
      case "project.update":
        this.accept(this.projects, await api.updateProject(entry.id, entry.attrs));
        break;
      case "project.archive":
      case "project.restore": {
        const project = await (entry.kind === "project.archive" ? api.archiveProject(entry.id) : api.restoreProject(entry.id));
        this.accept(this.projects, project);
        break;
      }
      case "project.delete":
        await api.deleteProject(entry.id);
        break;
      case "project.reorder":
        await api.reorderProjects(entry.ids);
        // A create that flushed before this answered with the server's
        // position; the order sent is the one that holds now.
        entry.ids.forEach((id, index) => { this.patchProject(id, { position: index }); });
        break;
      case "routine.create": {
        const routine = await api.createRoutine(entry.attrs, entry.uid);
        this.adopt(entry.id, routine.id);
        this.accept(this.routines, routine);
        break;
      }
      case "routine.update":
        this.accept(this.routines, await api.updateRoutine(entry.id, entry.attrs));
        break;
      case "routine.archive":
      case "routine.restore": {
        const routine = await (entry.kind === "routine.archive" ? api.archiveRoutine(entry.id) : api.restoreRoutine(entry.id));
        this.accept(this.routines, routine);
        break;
      }
      case "routine.delete":
        await api.deleteRoutine(entry.id);
        break;
      case "focus.start": {
        const session = await api.startFocus({ task_id: entry.task_id, planned_minutes: entry.planned_minutes, started_at: entry.started_at });
        this.adopt(entry.id, session.id);
        this.accept(this.focusSessions, session);
        break;
      }
      case "focus.stretch": {
        const session = await api.stretchFocus(entry.id, entry.delta, entry.if_planned);
        this.accept(this.focusSessions, session);
        break;
      }
      case "focus.auto_extend": {
        const session = await api.autoExtendFocus(entry.id, entry.on);
        this.accept(this.focusSessions, session);
        break;
      }
      case "focus.finish": {
        const session = await api.finishFocus(entry.id, entry.outcome, entry.then, entry.ended_at);
        this.accept(this.focusSessions, session);
        break;
      }
      case "notification.read": {
        const notification = await api.updateNotification(entry.id, entry.read);
        this.accept(this.notifications, notification);
        break;
      }
      case "notification.read_all":
        this.replaceRecords(this.notifications, await api.readAllNotifications());
        break;
      case "event.create": {
        const event = await api.createEvent(entry.attrs, entry.uid);
        const local = entry.id;
        this.adopt(local, event.id);
        const deleted = this.outbox.some((e) => e !== this._sending && e.kind === "event.delete" && e.id === event.id);
        this.settleEvent([local, event.id], deleted ? null : event);
        break;
      }
      case "event.update":
        this.settleEvent([entry.id], await api.updateEvent(entry.id, entry.attrs, entry.external));
        break;
      case "event.delete":
        await api.deleteEvent(entry.id);
        this.settleEvent([entry.id], null);
        break;
      case "prefs":
        await this.sendPrefs(api, entry.prefs);
        break;
      case "ext_approvals":
        this.takeMe(await api.updateExtensionApprovals(entry.approvals));
        break;
      case "ext_record": {
        const sender = this.extensionSender;
        if (!sender?.ready(entry.ext)) throw new ExtensionNotReady();
        await sender.send(entry);
        if (this.stale(generation)) throw new Superseded();
        break;
      }
    }
  }

  // The server refuses a preference write whole when it refuses one key in
  // it, and the queue folds unrelated changes into one write. After such a
  // refusal each key is sent alone, so only the refused ones are lost.
  private async sendPrefs(api: Api, prefs: Record<string, unknown>) {
    const refused = (e: unknown) => e instanceof ApiError && (e.status === 403 || e.status === 422);
    try {
      this.takeMe(await api.updatePreferences(prefs));
      return;
    } catch (e) {
      if (!refused(e) || Object.keys(prefs).length < 2) throw e;
    }
    let refusal: unknown = null;
    for (const [key, value] of Object.entries(prefs)) {
      try {
        this.takeMe(await api.updatePreferences({ [key]: value }));
      } catch (e) {
        if (!refused(e)) throw e;
        refusal = e;
      }
    }
    if (refusal) throw refusal;
  }

  // `body`: the page's body on the server after a write of it, when known.
  // An edit queued behind that write and made on that body takes the
  // server's updated_at for it as its base. One made on other text (the
  // write was merged with lines added elsewhere, or the body is unknown)
  // loses its stamp, so its send reads the server's body and settles first.
  private rebase(id: string, updatedAt: string | undefined, body?: string | null) {
    for (const entry of this.outbox) {
      if (entry === this._sending || entry.kind !== "page.update" || entry.id !== id || entry.base_body == null) continue;
      if (body != null && entry.base_body === body) entry.base_updated_at = updatedAt;
      else delete entry.base_updated_at;
    }
  }

  // `current`: the page as the server has it now. Lines added to the end
  // of it elsewhere since the edit began (a workflow's append) are added to
  // the end of this device's version, and lines changed elsewhere that this
  // device left alone are merged in. Lines both sides changed are kept as a
  // copy of the server's body, and this device's version goes on the page. The edit is then
  // based on the server's copy, so a retry after a failed send adds the
  // lines once and makes no second copy.
  private async settleConflict(api: Api, entry: Extract<Entry, { kind: "page.update" }>, current: Page) {
    if (current.body != null && current.body !== entry.base_body && current.body !== entry.attrs.body) {
      // A canvas merges card by card; a copy of one would be no use to anyone.
      const canvas = (current.kind ?? this.pages.get(entry.id)?.kind) === "canvas";
      // Loaded here, not at startup: canvases are the rare case.
      const mergeCanvas = canvas && !entry.copy_uid ? (await import("./canvas/merge")).mergeCanvas : null;
      const merged = entry.copy_uid ? null
        : mergeCanvas ? mergeCanvas(entry.base_body ?? "", entry.attrs.body ?? "", current.body)
          : withAddedLines(entry.base_body ?? "", current.body, entry.attrs.body ?? "") ?? mergeLines(entry.base_body ?? "", entry.attrs.body ?? "", current.body);
      if (merged != null) entry.attrs = { ...entry.attrs, body: merged };
      else {
        entry.copy_uid ??= crypto.randomUUID();
        this.snapshot();
        // 410: the copy was made by an attempt whose answer was lost, then deleted.
        const copy = await api.createPage(`${current.title}${CONFLICT_COPY}`, current.body, undefined, canvas ? "canvas" : "page", entry.copy_uid)
          .catch((e) => { if (e instanceof ApiError && e.status === 410) return null; throw e; });
        if (copy) this.pages.set(copy.id, copy);
        delete entry.copy_uid;
      }
    }
    if (current.body != null) entry.base_body = current.body;
    entry.base_updated_at = current.updated_at;
    this.snapshot();
    this.changed();
  }

  // A local record got its server id: the maps and the waiting entries
  // move over to it.
  private adopt(local: string, id: string) {
    this.adopted.set(local, id);
    for (const map of [this.tasks, this.pages, this.projects, this.routines, this.focusSessions] as Map<string, any>[]) {
      const record = map.get(local);
      if (record) {
        map.delete(local);
        map.set(id, { ...record, id });
      }
    }
    const children = this.subtasks.get(local);
    if (children) {
      this.subtasks.delete(local);
      this.subtasks.set(id, children.map((t) => ({ ...t, parent_id: id })));
    }
    for (const [parent, list] of this.subtasks) if (list.some((t) => t.id === local)) this.subtasks.set(parent, list.map((t) => (t.id === local ? { ...t, id } : t)));
    for (const page of this.pages.values()) if (page.parent_id === local) page.parent_id = id;
    for (const record of [...this.tasks.values(), ...this.projects.values()]) if (record.page_id === local) record.page_id = id;
    for (const routine of this.routines.values()) for (const step of routine.steps || []) if (step.page_id === local) step.page_id = id;
    relink(this.outbox, local, id);
  }

  // One task per line the server will make, so an unsent capture of a list
  // shows as that list. The server's answer replaces them in order.
  async capture(text: string, from?: JournalSource) {
    const lines = captureLines(text);
    const made: Task[] = (lines.length ? lines : [{ text, heading: null }]).map(({ text: title, heading }) => {
      const context = headingContext(heading, this.projects.values());
      return {
        id: localId(), title, status: "inbox", position: 1e9, created_at: new Date().toISOString(), page_id: from?.pageId ?? null, source_anchor: from?.anchor ?? null,
        tags: context && "tag" in context ? [context.tag] : [],
        ...(context && "project_id" in context && { project_id: context.project_id })
      };
    });
    for (const task of made) this.tasks.set(task.id, task);
    const more = made.slice(1).map((t) => t.id);
    this.enqueue({ kind: "capture", id: made[0].id, uid: crypto.randomUUID(), text, ...(from && { from }), ...(more.length && { more }) });
    return made;
  }

  async createTask(attrs: Partial<Task>) {
    const task: Task = { status: "inbox", position: 1e9, tags: [], ...attrs, id: localId(), created_at: new Date().toISOString() } as Task;
    // Subtasks stay out of the map, as in the change feed; their parent's
    // editor loads them from the server.
    if (task.parent_id == null) this.tasks.set(task.id, task);
    else if (isLocal(task.parent_id)) this.subtasks.set(task.parent_id, [...(this.subtasks.get(task.parent_id) ?? []), task]);
    else this.keepSubtask(task);
    this.enqueue({ kind: "task.create", id: task.id, uid: crypto.randomUUID(), attrs });
    return task;
  }

  async updateTask(id: string, attrs: Partial<Task>) {
    const task = this.patchTask(id, attrs);
    this.enqueue({ kind: "task.update", id, attrs });
    return task;
  }

  async completeTask(id: string) {
    const task = this.patchTask(id, { status: "done", completed_at: new Date().toISOString() });
    this.enqueue({ kind: "task.complete", id });
    this.syncTaskLines(id, true);
    return task;
  }

  async reopenTask(id: string) {
    // As the server decides: a task with a time is planned again.
    const known = this.tasks.get(id) ?? [...this.subtasks.values()].flat().find((t) => t.id === id);
    const task = this.patchTask(id, { status: known?.scheduled_at ? "planned" : "inbox", completed_at: null });
    this.enqueue({ kind: "task.reopen", id });
    this.syncTaskLines(id, false);
    return task;
  }

  // Imported late: task_lines reaches the store through links. A failed
  // sync leaves the note as it was.
  private syncTaskLines(id: string, done: boolean) {
    void import("./task_lines").then((m) => m.syncTaskLines(this, id, done)).catch(() => {});
  }

  async deleteTask(id: string) {
    this.tasks.delete(id);
    this.dropSubtask(id);
    this.enqueueDelete({ kind: "task.delete", id });
  }

  async pauseTask(id: string) {
    const task = this.patchTask(id, { paused_at: new Date().toISOString() });
    this.enqueue({ kind: "task.pause", id });
    return task;
  }

  async resumeTask(id: string) {
    const task = this.patchTask(id, { paused_at: null });
    this.enqueue({ kind: "task.resume", id });
    return task;
  }

  async unscheduleTask(id: string) {
    const task = this.patchTask(id, { scheduled_at: null, status: "inbox" });
    this.enqueue({ kind: "task.unschedule", id });
    return task;
  }

  // Puts the tasks in the order of `ids`.
  async reorderTasks(ids: string[]) {
    ids.forEach((id, index) => { this.patchTask(id, { position: index }); });
    this.enqueue({ kind: "task.reorder", ids });
  }

  // What Autoplan would place in the days from `from` to `to`, saving
  // nothing. With `taskIds`, only those tasks are considered.
  autoplanPreview(from?: string, to?: string, taskIds?: string[]) {
    return this.api.autoplan(from, to, { preview: true, ...(taskIds && { task_ids: taskIds }) });
  }

  // Schedules unscheduled open tasks into the free time of the days from
  // `from` to `to` on the server and takes the result; answers how many
  // were placed and how many of `placements` had to move. With
  // `placements` from a preview, only those tasks are placed, at those
  // times while they are still free.
  async autoplan(from?: string, to?: string, placements?: AutoplanPlacement[]) {
    const sent = placements?.map(({ id, scheduled_at }) => ({ id, scheduled_at }));
    const result = await this.api.autoplan(from, to, sent ? { placements: sent } : {});
    const [tasks, today] = await Promise.all([this.api.tasks(), this.api.today()]);
    this.replaceRecords(this.tasks, tasks);
    this.today = today;
    this.snapshot();
    this.changed();
    return { planned: result.planned, moved: result.moved };
  }

  private patchTask(id: string, attrs: Partial<Task>): Task {
    const known = this.tasks.get(id);
    let sub: Task | undefined;
    if (!known) for (const list of this.subtasks.values()) if ((sub = list.find((t) => t.id === id))) break;
    const task = { ...(known || sub || { id, title: "", status: "inbox", tags: [] }), ...attrs, id } as Task;
    if (known) this.tasks.set(id, task);
    else if (sub) this.keepSubtask(task);
    return task;
  }

  // Fetches a page with its body; the list endpoint leaves bodies out. A
  // body already on this device stands in while the server is unreachable.
  async loadPage(id: string) {
    const known = this.pages.get(id);
    // An edit still waiting to be sent is newer than the server's copy.
    if (known?.body != null && (isLocal(id) || this.outbox.some((e) => "id" in e && e.id === id))) return known;
    try {
      const page = await this.api.page(id);
      this.pages.set(page.id, page);
      this.changed();
      return page;
    } catch (e) {
      if (!(e instanceof ApiError) || !e.unreachable) throw e;
      // A sealed copy from before the start opens once the keys load,
      // from the cached key answers when the server cannot give them.
      if (known && this._unopened.has(known)) await this.openSaved();
      const saved = this.pages.get(id);
      if (saved?.body != null) {
        this.fail(e);
        this.changed();
        return saved;
      }
      throw e;
    }
  }

  // `id`: as for createEvent.
  createPage(title: string, body: string, parentId: string | null = null, kind: PageKind = "page", id = localId()) {
    const page: Page = { id, kind, title, body, parent_id: parentId, tags: [], links: [], updated_at: new Date().toISOString() };
    this.pages.set(page.id, page);
    this.enqueue({ kind: "page.create", id, uid: isLocal(id) ? crypto.randomUUID() : id, title, body, parent_id: parentId, page_kind: kind });
    return page;
  }

  // Puts a page or folder in a folder or section, or at the top level with
  // `parentId` null. Sections stay at the top level and a folder never goes
  // under a note or inside itself; a move that breaks that is ignored.
  movePage(id: string, parentId: string | null) {
    const page = this.pages.get(id);
    if (!page || (page.parent_id ?? null) === parentId) return;
    if (parentId != null) {
      const parent = this.pages.get(parentId);
      if (!parent || page.kind === "section" || (page.kind === "folder" && isNote(parent))) return;
      for (let p: Page | undefined = parent; p; p = p.parent_id ? this.pages.get(p.parent_id) : undefined) if (p.id === id) return;
    }
    this.patchPage(id, { parent_id: parentId });
    this.enqueue({ kind: "page.update", id, attrs: { parent_id: parentId } });
  }

  // `base`: the body the edit started from, when an editor took it before
  // a change from elsewhere replaced the one on this device. The server's
  // body is kept as a conflict copy when it differs from both that and
  // the body sent.
  async updatePage(id: string, attrs: Partial<Page>, { base }: { base?: string | undefined } = {}) {
    id = this.serverId(id);
    const known = this.pages.get(id);
    const now = new Date().toISOString();
    const edited = attrs.title != null || attrs.body != null || attrs.icon !== undefined;
    const page = { ...(known || { id, title: "", tags: [], links: [] }), ...attrs, id, updated_at: now, ...(edited ? { edited_at: now, edited_by: undefined } : {}) } as Page;
    this.pages.set(id, page);
    const baseBody = attrs.body != null ? base ?? known?.body : undefined;
    // The record's updated_at is the server's while no write to it waits;
    // behind one, the write's answer sets it (`rebase`). An editor's own
    // older base has no stamp here, so the send reads the server's.
    const waiting = [...this.outbox].reverse().find((e) => e.kind.startsWith("page.") && "id" in e && e.id === id);
    const stamp = base != null && base !== known?.body ? undefined
      : waiting ? (waiting.kind === "page.update" ? waiting.base_updated_at : undefined) : known?.updated_at;
    this.enqueue({ kind: "page.update", id, attrs, ...(baseBody != null ? { base_body: baseBody, ...(stamp ? { base_updated_at: stamp } : {}) } : {}) });
    return page;
  }

  // As on the server, what a folder or section held moves up a level.
  // A published page goes offline with it; pass `confirmTakedown` once the
  // user has agreed to that.
  async archivePage(id: string, { confirmTakedown = false } = {}) {
    const known = this.pages.get(id);
    if (known && this.draftOf(id)) {
      this.discardDraft(id);
      return known;
    }
    if (known && !isNote(known)) {
      for (const child of this.pages.values()) if (child.parent_id === id && !child.archived_at) this.patchPage(child.id, { parent_id: known.parent_id ?? null });
    }
    const page = this.patchPage(id, { archived_at: new Date().toISOString() });
    this.enqueue(confirmTakedown ? { kind: "page.archive", id, confirm_takedown: true } : { kind: "page.archive", id });
    return page;
  }

  // Drops a page nobody wrote in. One the server has not been sent yet is
  // forgotten; otherwise it is archived.
  discardPage(id: string) {
    const unsent = isLocal(id) && this.outbox.some((e) => e.kind === "page.create" && e.id === id && !e.tried);
    if (!unsent) return this.archivePage(id);
    this.dropNote(id);
    this.pages.delete(id);
    this.outbox = this.outbox.filter((e) => !("id" in e && e.id === id));
    this.snapshot();
    this.changed();
  }

  // The public address of a published page.
  publicUrl(publication: PagePublication) {
    return publication.domain ? `https://${publication.domain}${publication.path}` : new URL(publication.path, this.server || location.origin).toString();
  }

  // Publishing talks to the server directly: a snapshot taken from a
  // queued, half-sent body would publish the wrong text. Queued edits go
  // first so the snapshot has them.
  async publish(pageId: string, settings: PublicationSettings, confirm: boolean) {
    await this.flush();
    if (this.outbox.some((e) => e.kind.startsWith("page.") && "id" in e && e.id === pageId)) throw new ApiError(0, "Not published: this note has edits that haven't synced yet.");
    return this.keepPublication(pageId, await this.api.publish(pageId, settings, confirm, await this.textToPublish(pageId)));
  }

  publicationCheck(pageId: string) {
    return this.textToPublish(pageId).then((text) => this.api.publicationCheck(pageId, text));
  }

  // The server cannot read an encrypted page, so publishing one sends the
  // title and body this device decrypted, and the note each [[link]] goes
  // to, since the server cannot read the titles to resolve them.
  private async textToPublish(pageId: string): Promise<PublishedText | undefined> {
    if (!(await this.encryptsPages())) return undefined;
    const page = await this.loadPage(pageId);
    if (page.locked || page.body == null) throw new ApiError(403, NO_PAGE_KEY);
    const link_targets: Record<string, string> = {};
    const resolve = this.linkResolver();
    for (const title of derivedFields(page.body).links) {
      const target = resolve(title);
      if (target) link_targets[title.toLowerCase()] = target.id;
    }
    return { title: page.title, body: page.body, link_targets };
  }

  async updatePublication(pageId: string, settings: PublicationSettings) {
    return this.keepPublication(pageId, await this.api.updatePublication(pageId, settings));
  }

  async unpublish(pageId: string, confirmTakedown = false) {
    return this.keepPublication(pageId, await this.api.unpublish(pageId, confirmTakedown));
  }

  private keepPublication(pageId: string, publication: Publication) {
    const known = this.pages.get(pageId);
    if (known) {
      const { path, domain, live, stale, published_at } = publication;
      this.pages.set(pageId, { ...known, publication: { path, ...(domain !== undefined && { domain }), live, stale, published_at } });
      this.changed();
    }
    return publication;
  }

  async restorePage(id: string) {
    const page = this.patchPage(id, { archived_at: null });
    this.enqueue({ kind: "page.restore", id });
    return page;
  }

  // Erases an archived page on the server. Not queued: it cannot be undone.
  async deletePage(id: string) {
    await this.api.delete(`/pages/${id}`);
    this.pages.delete(id);
    this.deletedPages.add(id);
    this.snapshot();
    this.changed();
  }

  async favoritePage(id: string) {
    const page = this.patchPage(id, { favorite: !this.pages.get(id)?.favorite });
    this.enqueue({ kind: "page.favorite", id });
    return page;
  }

  // A copy made on the server, with template placeholders filled in. The
  // server cannot read an encrypted page, so this device copies it.
  pageVersions(id: string) { return this.api.pageVersions(id); }

  // A version's title and body, opened on this device when it was sealed.
  async pageVersion(id: string, versionId: string): Promise<{ title: string; body: string }> {
    const v = await this.api.pageVersion(id, versionId);
    if (v.ciphertext == null) return { title: v.title ?? "", body: v.body ?? "" };
    const opened = await keysFor(this).open({
      id, extension_id: CORE, collection: "pages", created_at: "", updated_at: "", ciphertext: v.ciphertext, key_version: v.key_version!
    }).then((row) => row.data ?? null, () => null);
    if (!opened) throw new ApiError(403, NO_PAGE_KEY);
    return { title: String(opened.title ?? ""), body: String(opened.body ?? "") };
  }

  async duplicatePage(id: string) {
    if (await this.encryptsPages()) {
      const page = await this.loadPage(id);
      if (page.locked || page.body == null) throw new ApiError(403, NO_PAGE_KEY);
      const title = page.title || "Untitled";
      const body = page.template ? renderTemplate(page.body, title, dayOf(new Date(), this.pref("timezone") || undefined)) : page.body;
      const created = await this.api.createPage(page.title, body);
      const copy = page.icon || page.tags.length ? await this.api.updatePage(created.id, { icon: page.icon ?? null, tag_names: page.tags.join(",") }, created.tags) : created;
      this.pages.set(copy.id, copy);
      this.snapshot();
      this.changed();
      return copy;
    }
    const copy = await this.api.duplicatePage(id);
    this.pages.set(copy.id, copy);
    this.snapshot();
    this.changed();
    return copy;
  }

  // Today's daily note: the one already on this device, else the server's.
  // It is made here, under the same folder and from the same template the
  // server would use, when the server cannot read titles (encrypted pages)
  // or cannot be reached.
  // `generation`: the workspace the caller started in; after a switch
  // nothing is found or made and Superseded is thrown.
  async dailyPage(generation = this._generation) {
    const date = this.today?.date;
    if (date && (await this.encryptsPages())) {
      // Today's note may be among the notes still loading.
      await this.allNotes();
      this.current(generation);
      if (!keysFor(this).holds(CORE, "pages")) throw new ApiError(403, "Notes are end-to-end encrypted and this device has no key for them.");
      await this.titlesOpen(date, generation);
      const known = this.pageByTitle(date);
      return known && !known.template ? known : this.makeDailyPage(date);
    }
    this.current(generation);
    const known = date ? this.pageByTitle(date) : null;
    if (known && !known.template) return known;
    try {
      const page = await this.api.dailyPage();
      this.current(generation);
      this.pages.set(page.id, page);
      this.snapshot();
      this.changed();
      return page;
    } catch (e) {
      // With notes still unloaded, a note made here could be a second one.
      if (!(e instanceof ApiError && e.unreachable && date) || this._notesMissing) throw e;
      this.current(generation);
      this.fail(e);
      return this.makeDailyPage(date);
    }
  }

  private current(generation: number) {
    if (this.stale(generation)) throw new Superseded();
  }

  // Encrypted notes: titles are only known once the notes are open here.
  // Notes restored sealed are opened, and notes whose title is still
  // unread loaded again. While one stays unopened it may be the note for
  // `date`, so a daily note is neither found nor made.
  private async titlesOpen(date: string, generation: number) {
    await this.openSaved();
    this.current(generation);
    await this._encryptedLoad;
    this.current(generation);
    const unopened = () => [...this.pages.values()].filter((p) => isNote(p) && (p.locked || p.title == null || this._unopened.has(p)));
    if (unopened().some((p) => !p.locked)) await this.loadEncryptedBodies(generation).catch(() => {});
    this.current(generation);
    if (this.dailyNoteOf(date)) return;
    const left = unopened();
    if (left.some((p) => p.locked)) throw new Error("Unlock your notes to try again.");
    if (left.length) throw new Error(`The note for ${date} isn't on this device yet.`);
  }

  // The daily note for any date. The server only finds today's, so another
  // day's is made here when there is none on this device. With `sure` it is
  // made only when this device has every note, with a title it can read, as
  // a message kept from an earlier day must not make a second note.
  // An archived one is not used.
  async dailyPageFor(date: string, { sure = false, generation = this._generation } = {}): Promise<Page> {
    if (date === this.today?.date) return this.dailyPage(generation);
    await this.allNotes();
    this.current(generation);
    if (await this.encryptsPages()) {
      this.current(generation);
      if (!keysFor(this).holds(CORE, "pages")) throw new ApiError(403, "Notes are end-to-end encrypted and this device has no key for them.");
      await this.titlesOpen(date, generation);
    }
    this.current(generation);
    const known = this.dailyNoteOf(date);
    if (known === "archived") throw new Error(`The note for ${date} is archived.`);
    if (known) return known;
    // A locked note's title can't be read, so it may be this one.
    if (sure && [...this.pages.values()].some((p) => p.locked)) throw new Error("Unlock your notes to try again.");
    if (sure && !this.syncedAt) throw new Error(`The note for ${date} isn't on this device yet.`);
    return this.makeDailyPage(date);
  }

  // The note titled `date` on this device, or "archived" when the only ones
  // with that title are archived.
  dailyNoteOf(date: string): Page | "archived" | null {
    const wanted = date.toLowerCase();
    const named = [...this.pages.values()].filter((p) => isNote(p) && !p.template && p.title?.toLowerCase() === wanted);
    return named.find((p) => !p.archived_at) ?? (named.length ? "archived" : null);
  }

  // The weekly note of the week starting `start`, titled as `weekTitle`
  // gives, made in "Weekly notes" from the "Weekly note" template when this
  // device has none. As `dailyPageFor`, an encrypted workspace makes one
  // only once every note's title is readable here.
  async weeklyPageFor(start: string, generation = this._generation): Promise<Page> {
    const title = weekTitle(start);
    if (await this.encryptsPages()) {
      this.current(generation);
      if (!keysFor(this).holds(CORE, "pages")) throw new ApiError(403, "Notes are end-to-end encrypted and this device has no key for them.");
      await this.titlesOpen(title, generation);
    }
    this.current(generation);
    const known = this.dailyNoteOf(title);
    if (known === "archived") throw new Error(`The note for ${title} is archived.`);
    if (known) return known;
    // Offline, a template whose body never reached this device starts the note blank.
    const template = this.pageList.find((p) => p.template && p.title === WEEKLY_TEMPLATE);
    if (template && template.body == null && !template.locked) await this.loadPage(template.id).catch(() => {});
    this.current(generation);
    const again = this.dailyNoteOf(title);
    if (again && again !== "archived") return again;
    const folder = this.topFolder(WEEKLY_FOLDER) || this.createPage(WEEKLY_FOLDER, "", null, "folder");
    return this.createPage(title, this.templateBody(WEEKLY_TEMPLATE, title, start), folder.id);
  }

  // A template whose body was never fetched to this device starts the note blank.
  private makeDailyPage(date: string) {
    const folder = this.topFolder(DAILY_FOLDER) || this.createPage(DAILY_FOLDER, "", null, "folder");
    return this.createPage(date, this.templateBody(DAILY_TEMPLATE, date, date), folder.id);
  }

  private topFolder(title: string) {
    return [...this.pages.values()].find((p) => !p.archived_at && !p.parent_id && !p.template && p.kind === "folder" && p.title === title);
  }

  // The "System" folder; with `create`, made when missing.
  systemFolder(create: true): Page;
  systemFolder(create?: false): Page | undefined;
  systemFolder(create = false) {
    return this.topFolder(SYSTEM_FOLDER) || (create ? this.createPage(SYSTEM_FOLDER, "", null, "folder") : undefined);
  }

  // The "System" folder as the server has it, made there first when
  // missing, so a sealed note sent into it finds it.
  private async sentSystemFolder() {
    let folder = this.systemFolder();
    if (folder && this.unsent(folder.id)) throw new ApiError(0, UNSENT_NOTE);
    if (!folder) {
      folder = await this.api.createPage(SYSTEM_FOLDER, "", null, "folder");
      this.pages.set(folder.id, folder);
      this.changed();
    }
    return folder;
  }

  // The memory note, made in the "System" folder when missing. One still at the
  // top level, from before the folder, moves into it; one the person put in
  // another folder stays there.
  async memoryNote() {
    const page = this.pageByTitle(MEMORY_TITLE);
    if (!page) return this.createPage(MEMORY_TITLE, "", this.systemFolder(true).id);
    // Not moved is still the memory note, so a failed move only waits for the next open.
    if (!page.parent_id && !page.locked) await this.updatePage(page.id, { parent_id: this.systemFolder(true).id }).catch(() => {});
    return page;
  }

  private templateBody(name: string, title: string, date: string) {
    const template = this.pageList.find((p) => p.template && p.title === name);
    return template?.body ? renderTemplate(template.body, title, date) : "";
  }

  // An agent's write in SEALED_NOTE_WRITES in a workspace whose notes are
  // end-to-end encrypted, built and encrypted here to send with the accept;
  // null for any other change. An append, section edit or update is made to
  // the note as the server has it, once this device's own waiting edits of
  // it were sent. A note
  // with an edit that could not be sent, or with unsaved text in an open
  // editor, is refused as unreachable, so the append never replaces text
  // typed here. `waiting`: nobody asked for the change just now, so an open
  // editor's draft is left on its timer and the change waits for it.
  // A by-id append to a note the server no longer has is refused with
  // `final`. A day's note that is gone is made again.
  async sealedNote(action: AiAction, waiting = false): Promise<SealedNote | null> {
    if (!(await this.sealsNoteOf(action))) return null;
    const generation = this._generation;
    // The note a title or a day names may be among the notes still loading.
    await this.allNotes();
    this.current(generation);
    const sealing = this.api.sealing!;
    const arg = (key: string) => { const value = action.arguments[key]; return typeof value === "string" ? value : ""; };
    if (action.tool === "notes_create") {
      // Only a workflow's change has a workflow_name, and every workflow
      // run is unattended. The server cannot read these titles to refuse it.
      const title = arg("title").trim();
      if (action.workflow_name && title) {
        await this._encryptedLoad;
        if (this.pageList.some((p) => p.body == null && !p.locked)) await this.loadEncryptedBodies(generation);
        this.current(generation);
        if (this.pageByTitle(title)) throw new ApiError(422, `A note called "${title}" already exists. Add to it instead.`, { final: true });
      }
      const tags = action.arguments.tags;
      const names = Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string") : [];
      const note: SealedNote = { ...(await sealing.note(crypto.randomUUID(), arg("title"), arg("body"), names)), created: true };
      // A workflow's new note with no folder named goes in "System", which the server can't find by title.
      const kind = arg("kind");
      if (action.workflow_name && !arg("parent_id") && kind !== "folder" && kind !== "section") note.parent_id = (await this.sentSystemFolder()).id;
      return note;
    }
    if (!waiting) this.dispatchEvent(new Event("save-drafts"));
    // An open editor queues its draft after this same check, so waiting for
    // it here puts the draft in the outbox before the flush.
    await this.writeBlocked("pages");
    await this.flush();
    this.current(generation);
    const byId = arg("id");
    let id = byId;
    let date = "";
    if (!id) {
      date = this.dailyDate(action);
      // Titles are only known once the encrypted pages are open here. A
      // note still unopened could be the day's note, so the load is tried
      // again and its failure leaves the change waiting.
      await this._encryptedLoad;
      if (this.pageList.some((p) => p.body == null && !p.locked)) await this.loadEncryptedBodies(generation);
      const known = this.pageByTitle(date);
      if (!known || known.template) return this.sealedDailyNote(date, action);
      id = known.id;
    }
    id = this.serverId(id);
    if (this.unsent(id)) throw new ApiError(0, UNSENT_NOTE);
    this.refuseWhileEditing(id);
    const page = await this.api.page(id).catch((e) => {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    });
    // This device still lists a day's note that the server deleted or
    // moved to the trash.
    if (!byId && (!page || page.archived_at)) return this.sealedDailyNote(date, action);
    if (!page) throw new ApiError(404, "Not added: this note was deleted.", { final: true });
    if (page.locked || page.body == null) throw new ApiError(403, NO_PAGE_KEY, { locked: true });
    // A device run's change was made from the note as the device sent it.
    if (byId && action.read_updated_at && !sameInstant(action.read_updated_at, page.updated_at)) throw new ApiError(409, NOTE_READ_STALE, { read_stale: true });
    let title = page.title;
    let body: string;
    let tags = page.tags ?? [];
    if (action.tool === "notes_update") {
      if (typeof action.arguments.title === "string") title = action.arguments.title;
      body = typeof action.arguments.body === "string" ? action.arguments.body : page.body;
      if (Array.isArray(action.arguments.tags)) tags = action.arguments.tags.filter((t): t is string => typeof t === "string");
    } else if (action.tool === "notes_replace_section") {
      const edited = withSection(page.body, arg("heading"), arg("text"));
      if (edited == null) throw new ApiError(422, "Not changed: the note no longer has that heading.", { final: true });
      body = edited;
    } else {
      body = await this.added(action, page.body, title);
    }
    return { ...(await sealing.note(id, title, body, tags)), ...(page.updated_at !== undefined && { base_updated_at: page.updated_at }) };
  }

  // How note_write::log reads the note titled `title`: dates without a year
  // belong to the year around `at`, in the member's time zone.
  logContext(title: string, at = new Date()): LogContext {
    return { today: dayOf(at, this.pref("timezone") || undefined), order: dateOrder(this.pref("date_format")), title };
  }

  // What a notes_append or notes_upsert leaves `body`, the text of the note
  // titled `title`, as: the server's note_write::log built as WebAssembly.
  // Dates without a year are read from the day the change was proposed.
  private async added(action: AiAction, body: string, title: string) {
    const cx = this.logContext(title, new Date(action.created_at));
    const arg = (key: string) => (typeof action.arguments[key] === "string" ? (action.arguments[key] as string) : "");
    if (action.tool === "notes_upsert") {
      const entries = Array.isArray(action.arguments.entries) ? action.arguments.entries.filter((e): e is string => typeof e === "string") : [];
      return (await noteUpsert(body, arg("section"), entries, cx)).body;
    }
    return (await noteAppend(body, arg("text"), cx)).body;
  }

  // Whether accepting the change sends a note this device encrypts. Only a
  // workflow run on a device proposes the section edits and updates.
  async sealsNoteOf(action: AiAction) {
    return !action.remote && SEALED_NOTE_WRITES.has(action.tool) && (await this.encryptsPages());
  }

  private unsent(id: string) {
    return isLocal(id) || this.outbox.some((e) => "id" in e && e.id === id);
  }

  // Refuses a change to a note as unreachable while an open editor holds
  // text of it that is not saved yet. Editors answer the "editing-note"
  // event by setting `editing`.
  refuseWhileEditing(id: string) {
    const probe = Object.assign(new Event("editing-note"), { id, editing: false });
    this.dispatchEvent(probe);
    if (probe.editing) throw new ApiError(0, UNSENT_NOTE);
  }

  // The day a notes_append names with `date`. "today" is the day the
  // change was proposed, not the day a device applies it.
  private dailyDate(action: AiAction) {
    const date = String(action.arguments.date ?? "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
    if (date.toLowerCase() !== "today") throw new ApiError(422, "This change names no note.");
    return dayOf(new Date(action.created_at), this.pref("timezone") || undefined);
  }

  // A day's daily note that does not exist yet, whole: the template, then
  // what `action` adds. The server makes it with the accept, so the folder
  // it goes in must be on the server first.
  private async sealedDailyNote(date: string, action: AiAction): Promise<SealedNote> {
    let folder = this.topFolder(DAILY_FOLDER);
    if (folder && this.unsent(folder.id)) throw new ApiError(0, UNSENT_NOTE);
    if (!folder) {
      folder = await this.api.createPage(DAILY_FOLDER, "", null, "folder");
      this.pages.set(folder.id, folder);
      this.changed();
    }
    const body = await this.added(action, this.templateBody(DAILY_TEMPLATE, date, date), date);
    const note = await this.api.sealing!.note(crypto.randomUUID(), date, body, []);
    return { ...note, created: true, parent_id: folder.id };
  }

  // An Obsidian vault: a zip or .md files. Folders become folders, and a note
  // whose title is already in the same folder is updated. Encrypted notes
  // are imported here, as the server cannot write pages it cannot read.
  // The vault's other files go up first, so the notes can point at the
  // names a clash gave them.
  private async importAttachments(files: File[]) {
    const found = await (await import("./vault_import")).readAttachments(files);
    if (!found.length) return { placed: new Map() as Placed, renamed: false, counts: {} };
    await this.attachments.load();
    const { placed, added, failed } = await this.attachments.importFiles(found);
    const renamed = [...placed].some(([path, name]) => path.split("/").pop() !== name.toLowerCase());
    return { placed, renamed, counts: { files: added, ...(failed.length ? { failed_files: failed.length } : {}) } };
  }

  async importNotes(files: File[]): Promise<ImportResult> {
    if (!(await this.encryptsPages())) {
      const { placed, renamed, counts } = await this.importAttachments(files);
      const sent = renamed ? await (await import("./vault_import")).rewriteNotes(files, (body, path) => renameLinks(body, path, placed)) : files;
      const result = await this.api.importNotes(sent);
      if (result.created || result.updated) await this.refresh();
      return { ...result, ...counts };
    }
    // Sends what the outbox holds, so no parent is a page the server lacks,
    // and reads the pages again: a batch whose answer was lost may have been
    // written, and matching against it keeps a retry from making it twice.
    const generation = this._generation;
    await this.refresh();
    const { notes, skipped } = await this.readImport(files, true);
    const { placed, renamed, counts } = await this.importAttachments(files);
    if (renamed) for (const note of notes) note.body = renameLinks(note.body, note.path, placed);
    const { folders, existing, key } = this.importIndex();
    const api = this.api;
    const sealing = api.sealing!;
    // Sealed here, parents before what they hold, and written in batches
    // the server takes whole. `counts`: what the write adds to the result.
    const writes: { item: Record<string, unknown>; counts?: "created" | undefined }[] = [];
    const make = async (title: string, body: string, parent: string | null, kind: PageKind) => {
      const page: Page = { id: crypto.randomUUID(), kind, title, body, parent_id: parent, tags: [], links: [], updated_at: "" };
      const attrs = { title, body, kind, ...(parent ? { parent_id: parent } : {}) };
      writes.push({ item: { ...(await sealing.page(page.id, attrs)), id: page.id }, counts: kind === "folder" ? undefined : "created" });
      return page;
    };
    for (const note of notes) {
      let parent: string | null = null;
      for (const name of note.folders) {
        const k = key(parent, name);
        let folder = folders.get(k);
        if (!folder) folders.set(k, (folder = await make(name, "", parent, "folder")));
        parent = folder.id;
      }
      const match = await this.importMatch(existing, key, parent, note.title, note.body);
      if (!match.page) {
        const k = key(parent, match.title);
        const created = await make(match.title, note.body, parent, "page");
        existing.set(k, created);
        if (!folders.has(k)) folders.set(k, created);
      }
    }
    const result: ImportResult = { created: 0, updated: 0, skipped, ...counts };
    const total = writes.filter((w) => w.counts).length;
    // Sealed with the keys of the workspace the import started in, so a
    // switch stops it, with no Retry: that would import into the new one.
    const switched = () => new ApiError(409, `${result.created + result.updated} of ${total} notes imported. The workspace changed during the import.`);
    const { batches, ImportStopped } = await import("./vault_import");
    try {
      for (const run of batches(writes)) {
        if (this.stale(generation)) throw switched();
        const pages = await api.writeSealedPages(run.map((w) => w.item));
        for (const w of run) if (w.counts) result[w.counts]++;
        if (this.stale(generation)) throw switched();
        for (const page of pages) if (!this.outbox.some((e) => "id" in e && e.id === page.id)) this.pages.set(page.id, page);
      }
    } catch (e) {
      if ((!result.created && !result.updated) || this.stale(generation)) throw e;
      throw new ImportStopped(result, total, e as Error);
    } finally {
      this.snapshot();
      this.changed();
    }
    return result;
  }

  // What importNotes(files) would do with each file, by path, without
  // writing anything.
  async previewImport(files: File[]): Promise<ImportPlanItem[]> {
    const { notes, rejected } = await this.readImport(files, await this.encryptsPages());
    const { folders, existing, key } = this.importIndex();
    const items: ImportPlanItem[] = rejected.map(({ path, reason }) => ({ path, outcome: reason }));
    // The folders and notes the import would make are added as it goes, as
    // the import does, so a later file matches them.
    const planned = (k: string, title: string, kind: PageKind, body: string) =>
      ({ id: `planned\n${k}`, kind, title, body, parent_id: null, tags: [], links: [], updated_at: "" }) as Page;
    for (const note of notes) {
      let parent: string | null = null;
      for (const name of note.folders) {
        const k = key(parent, name);
        let folder = folders.get(k);
        if (!folder) folders.set(k, (folder = planned(k, name, "folder", "")));
        parent = folder.id;
      }
      const match = await this.importMatch(existing, key, parent, note.title, note.body);
      if (!match.page) {
        const k = key(parent, match.title);
        const page = planned(k, match.title, "page", note.body);
        existing.set(k, page);
        if (!folders.has(k)) folders.set(k, page);
      }
      items.push({ path: note.path, outcome: match.page ? "unchanged" : match.copy ? "copy" : "create" });
    }
    return items.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  // Where an imported note goes, as the server's import decides: the note of
  // that title when it has the same text, else the first free or identical
  // "Title (imported)", "Title (imported 2)"... An existing note is never
  // changed. `page`: the note it matches; null when one titled `title` is made.
  private async importMatch(existing: Map<string, Page>, key: (parent: string | null, title: string) => string, parent: string | null, title: string, body: string) {
    let name = title;
    let base: string | null = null;
    for (let n = 1; ; n++) {
      const page = existing.get(key(parent, name));
      if (!page) return { page: null, title: name, copy: base !== null };
      // A body the bulk load did not bring is read.
      const text = page.body ?? (await this.loadPage(page.id).catch(() => undefined))?.body;
      if (text === body) return { page, title: name, copy: base !== null };
      base ??= page.title;
      name = (await import("./vault_import")).copyTitle(base, n);
    }
  }

  private async readImport(files: File[], encrypted: boolean) {
    const { readVault } = await import("./vault_import");
    if (!encrypted) return readVault(files);
    if (!keysFor(this).holds(CORE, "pages")) throw new ApiError(403, "Notes are end-to-end encrypted and this device has no key for them.");
    const read = await readVault(files);
    // Titles and bodies are only known once the encrypted pages are open here.
    await this._encryptedLoad;
    return read;
  }

  // Active folders and notes by parent and lowercased title, as an import
  // matches them.
  private importIndex() {
    const key = (parent: string | null, title: string) => `${parent ?? ""}\n${title.toLowerCase()}`;
    const folders = new Map<string, Page>();
    const existing = new Map<string, Page>();
    for (const p of this.pages.values()) {
      if (p.archived_at) continue;
      if (p.kind === "folder" || isNote(p)) { const k = key(p.parent_id ?? null, p.title.trim()); if (!folders.has(k)) folders.set(k, p); }
      if (isNote(p)) { const k = key(p.parent_id ?? null, p.title); if (!existing.has(k)) existing.set(k, p); }
    }
    return { folders, existing, key };
  }

  private patchPage(id: string, attrs: Partial<Page>): Page {
    const known = this.pages.get(id);
    const page = { ...(known || { id, title: "", tags: [], links: [] }), ...attrs, id, updated_at: new Date().toISOString() } as Page;
    if (known) this.pages.set(id, page);
    return page;
  }

  async createProject(attrs: Partial<Project>) {
    const project: Project = { color: "gray", keyword: null, archived_at: null, position: this.projects.size, ...attrs, id: localId(), updated_at: new Date().toISOString() } as Project;
    this.projects.set(project.id, project);
    this.enqueue({ kind: "project.create", id: project.id, uid: crypto.randomUUID(), attrs });
    return project;
  }

  async updateProject(id: string, attrs: Partial<Project>) {
    const project = this.patchProject(id, attrs);
    this.enqueue({ kind: "project.update", id, attrs });
    return project;
  }

  async archiveProject(id: string) {
    const project = this.patchProject(id, { archived_at: new Date().toISOString() });
    this.enqueue({ kind: "project.archive", id });
    return project;
  }

  async restoreProject(id: string) {
    const project = this.patchProject(id, { archived_at: null });
    this.enqueue({ kind: "project.restore", id });
    return project;
  }

  // Tasks keep existing without the project; the server clears their project_id.
  async deleteProject(id: string) {
    this.projects.delete(id);
    for (const task of this.tasks.values()) if (task.project_id === id) this.tasks.set(task.id, { ...task, project_id: null });
    this.enqueueDelete({ kind: "project.delete", id });
  }

  // Puts the active projects in the order of `ids`.
  async reorderProjects(ids: string[]) {
    ids.forEach((id, index) => { this.patchProject(id, { position: index }); });
    this.enqueue({ kind: "project.reorder", ids });
  }

  private patchProject(id: string, attrs: Partial<Project>): Project {
    const known = this.projects.get(id);
    const project = { ...(known || { id, name: "" }), ...attrs, id, updated_at: new Date().toISOString() } as Project;
    if (known) this.projects.set(id, project);
    return project;
  }

  async createRoutine(attrs: RoutineAttrs) {
    const routine: Routine = {
      color: "blue", days: [], archived_at: null, position: this.routines.size,
      ...localRoutine(attrs, []), id: localId(), updated_at: new Date().toISOString()
    } as Routine;
    this.routines.set(routine.id, routine);
    this.enqueue({ kind: "routine.create", id: routine.id, uid: crypto.randomUUID(), attrs });
    return routine;
  }

  async updateRoutine(id: string, attrs: RoutineAttrs) {
    const routine = this.patchRoutine(id, localRoutine(attrs, this.routines.get(id)?.steps || []));
    this.enqueue({ kind: "routine.update", id, attrs });
    return routine;
  }

  async archiveRoutine(id: string) {
    const routine = this.patchRoutine(id, { archived_at: new Date().toISOString() });
    this.enqueue({ kind: "routine.archive", id });
    return routine;
  }

  async restoreRoutine(id: string) {
    const routine = this.patchRoutine(id, { archived_at: null });
    this.enqueue({ kind: "routine.restore", id });
    return routine;
  }

  // Its runs go with it.
  async deleteRoutine(id: string) {
    this.routines.delete(id);
    this.enqueueDelete({ kind: "routine.delete", id });
  }

  // Fetches a routine the first sync has not brought yet. Null when the
  // server no longer has it.
  async loadRoutine(id: string): Promise<Routine | null> {
    const known = this.routines.get(id);
    if (known) return known;
    try {
      const { running_run_id: _, ...routine } = await this.api.routine(id);
      // The sync may have brought it meanwhile, with newer local edits.
      if (!this.routines.has(id)) {
        this.routines.set(id, routine);
        this.changed();
      }
      return this.routines.get(id)!;
    } catch (e) {
      if (e instanceof ApiError && (e.status === 404 || e.status === 410)) return null;
      throw e;
    }
  }

  private patchRoutine(id: string, attrs: Partial<Routine>): Routine {
    const known = this.routines.get(id);
    const routine = { ...(known || { id, name: "" }), ...attrs, id, updated_at: new Date().toISOString() } as Routine;
    if (known) this.routines.set(id, routine);
    return routine;
  }

  async updatePreferences(prefs: Record<string, unknown>) {
    if (this.me) this.me = { ...this.me, account: { ...this.me.account, preferences: { ...this.me.account.preferences, ...prefs } } };
    // Preferences are independent of the other writes, so a burst (a colour
    // picker drag, a pane resize) folds into the queued entry that has not
    // been sent yet instead of sending one request each.
    const waiting = this.outbox.find((e): e is Extract<Entry, { kind: "prefs" }> => e.kind === "prefs" && e !== this._sending);
    const quiet = Object.keys(prefs).every((k) => QUIET_PREFS.has(k));
    if (waiting) {
      Object.assign(waiting.prefs, prefs);
      this.snapshot();
      if (quiet) this.changedQuietly();
      else this.changed();
      return;
    }
    this.enqueue({ kind: "prefs", prefs: { ...prefs } });
  }

  // Sets or, with null, removes one extension's synced approval. Only that
  // id goes to the server, so another device's change to a different
  // extension is not overwritten.
  setExtensionApproval(id: string, approval: object | null) {
    const change = { [id]: approval };
    if (this.me) {
      const preferences = this.me.account.preferences;
      this.me = { ...this.me, account: { ...this.me.account, preferences: { ...preferences, extensions: withApprovals(preferences?.extensions, change) } } };
    }
    const waiting = this.outbox.find((e): e is Extract<Entry, { kind: "ext_approvals" }> => e.kind === "ext_approvals" && e !== this._sending);
    if (waiting) {
      Object.assign(waiting.approvals, change);
      this.snapshot();
      this.changed();
      return;
    }
    this.enqueue({ kind: "ext_approvals", approvals: change });
  }

  // Onboarding writes go straight to the server: each step is validated
  // there, and finishing adds projects and starter content the client then
  // fetches with a refresh.
  onboarding() { return this.api.onboarding(); }

  async onboardingStep(step: OnboardingStep | null, body: OnboardingUpdate) {
    const state = await this.api.updateOnboarding(step, body);
    if (this.me) {
      const setup_pending = !!this.me.account.setup_pending && !state.member?.done;
      this.me = { ...this.me, account: { ...this.me.account, onboarded: state.done, setup_pending, preferences: { ...this.me.account.preferences, ...state.preferences } } };
    }
    this.changed();
    if (state.done) await this.refresh();
    return state;
  }

  // Focus sessions run on this device's clock and queue like other writes,
  // with their own times, so a session finished offline is kept as it ran.
  // One runs at a time: starting while one runs answers the running one.

  async startFocus(taskId: string | null = null, plannedMinutes?: number) {
    const running = this.runningFocus;
    if (running) return running;
    const task = taskId ? this.tasks.get(this.serverId(taskId)) : null;
    const now = Date.now();
    // From any entry point, focus on a task runs to the end of its span in
    // Today's Now row; outside it, to the end of its calendar block.
    const day = this.today?.date;
    const dayEnd = day ? instant(addDays(day, 1), 0, 0, this.pref("timezone") || undefined).getTime() : undefined;
    const block = task && taskBlock(task);
    const left = (task && focusMinutes(task, now, dayEnd, Number(this.pref("default_task_minutes")) || 30))
      || (block && block.start <= now && block.end > now ? Math.ceil((block.end - now) / 60000) : 0);
    const minutes = Math.min(240, Math.max(1, plannedMinutes || left || task?.duration_minutes || this.focusMinutes));
    const session: FocusSession = {
      id: localId(), task_id: task?.id || null, task_title: task?.title || null, task_scheduled_at: task?.scheduled_at || null,
      started_at: new Date(now).toISOString(), ended_at: null, planned_minutes: minutes, outcome: null, auto_extend: false
    };
    this.focusSessions.set(session.id, session);
    if (task?.paused_at) this.tasks.set(task.id, { ...task, paused_at: null });
    this.enqueue({ kind: "focus.start", id: session.id, task_id: session.task_id, planned_minutes: minutes, started_at: session.started_at });
    return session;
  }

  // The task's calendar block moves with the session once the block has
  // started, here and on the server.
  // `once`: an auto-extend, which another open device may send for the same
  // end, so the server applies only the first.
  async stretchFocus(id: string, deltaMinutes: number, once = false) {
    const before = this.focusSessions.get(id)?.planned_minutes ?? 0;
    const session = this.patchFocus(id, (s) => ({ planned_minutes: Math.min(240, Math.max(1, s.planned_minutes + deltaMinutes)) }));
    const applied = session.planned_minutes - before;
    const task = this.startedBlockTask(session);
    if (task && applied) this.tasks.set(task.id, { ...task, duration_minutes: Math.min(1440, Math.max(1, blockMinutes(task) + applied)) });
    this.enqueue({ kind: "focus.stretch", id, delta: deltaMinutes, ...(once ? { if_planned: before } : {}) });
    return session;
  }

  async autoExtendFocus(id: string, on: boolean) {
    const session = this.patchFocus(id, () => ({ auto_extend: on }));
    this.enqueue({ kind: "focus.auto_extend", id, on });
    return session;
  }

  // Finishing with `then` also completes or pauses the task; "done_now"
  // also ends its calendar block now. The server does the same when the
  // write reaches it.
  async finishFocus(id: string, outcome: "finished" | "stopped", then?: FocusThen) {
    const endedAt = new Date().toISOString();
    const session = this.patchFocus(id, (s) => (s.ended_at ? {} : { ended_at: endedAt, outcome }));
    if (then && session.task_id) {
      const task = this.tasks.get(session.task_id);
      const block = then === "done_now" ? this.startedBlockTask(session) : null;
      if (block && Date.parse(endedAt) > Date.parse(block.scheduled_at!)) {
        this.tasks.set(block.id, { ...block, duration_minutes: Math.min(1440, Math.max(1, Math.ceil((Date.parse(endedAt) - Date.parse(block.scheduled_at!)) / 60000))) });
      }
      const latest = task && this.tasks.get(task.id)!;
      if (latest) this.tasks.set(latest.id, then === "pause" ? { ...latest, paused_at: endedAt } : { ...latest, status: "done", completed_at: endedAt });
    }
    this.enqueue({ kind: "focus.finish", id, outcome, then, ended_at: endedAt });
    return session;
  }

  // The session's task when its block has started and had not ended when
  // the session began.
  private startedBlockTask(session: FocusSession) {
    const task = session.task_id ? this.tasks.get(session.task_id) : null;
    const block = task && task.status !== "done" ? taskBlock(task) : null;
    if (!block || block.start > Date.now() || block.end < Date.parse(session.started_at)) return null;
    return task;
  }

  private patchFocus(id: string, patch: (s: FocusSession) => Partial<FocusSession>): FocusSession {
    const known = this.focusSessions.get(id);
    if (!known) throw new Error("That focus session is not on this device");
    const session = { ...known, ...patch(known) };
    this.focusSessions.set(id, session);
    return session;
  }

  // A session older than the recent list the refresh fetched.
  async loadFocusSession(id: string) {
    const session = await this.api.focusSession(id);
    this.focusSessions.set(session.id, session);
    this.snapshot();
    this.changed();
    return session;
  }

  // The crash report question, asked on this device as one notification
  // until it is answered here, on another device or in Settings. It is kept
  // out of onboarding and a joining member's steps, which ask it themselves.
  private crashNotice(): Notification | null {
    const user = this._me?.user?.id;
    if (!user || !this.signedIn || !this.hasWorkspace || this.diagnosticsConsent != null) return null;
    if (this.needsOnboarding || this.needsMemberSetup || this.workspacePending) return null;
    const key = `${CRASH_NOTICE_KEY}.${user}`;
    let seen: { at: string; read: boolean } | null = null;
    try { seen = JSON.parse(localStorage.getItem(key) || "null"); } catch { /* starts over */ }
    if (!seen?.at) {
      seen = { at: new Date().toISOString(), read: false };
      try { localStorage.setItem(key, JSON.stringify(seen)); } catch { /* storage unavailable */ }
    }
    const actions: NoticeAction[] = [{ label: "Turn on", run: () => this.setDiagnosticsConsent("granted") }, { label: "Settings", go: "settings/about/diagnostics" }];
    return { id: CRASH_NOTICE_ID, kind: "crash_reports_off", title: "Crash reports are off", body: CRASH_SCOPE, path: null, read_at: seen.read ? seen.at : null, created_at: seen.at, actions };
  }

  // Adds an unread notification of this device's own; one with the same id
  // replaces it.
  notice(id: string, title: string, actions: NoticeAction[]) {
    this.notices.set(id, { id, kind: "device_notice", title, body: null, path: null, read_at: null, created_at: new Date().toISOString(), actions });
    this.changed();
  }

  // The notification answered by one of its `run` actions leaves the list.
  dismissNotice(id: string) {
    if (this.notices.delete(id)) this.changed();
  }

  private readCrashNotice() {
    const notice = this.crashNotice();
    if (!notice || notice.read_at) return;
    try { localStorage.setItem(`${CRASH_NOTICE_KEY}.${this._me!.user.id}`, JSON.stringify({ at: notice.created_at, read: true })); } catch { /* storage unavailable */ }
    this.changed();
  }

  async markNotification(id: string, read = true) {
    if (id === CRASH_NOTICE_ID) return void this.readCrashNotice();
    const own = this.notices.get(id);
    if (own) {
      this.notices.set(id, { ...own, read_at: read ? own.read_at || new Date().toISOString() : null });
      return void this.changed();
    }
    const known = this.notifications.get(id);
    if (!known) return null;
    const notification = { ...known, read_at: read ? known.read_at || new Date().toISOString() : null };
    this.notifications.set(id, notification);
    this.enqueue({ kind: "notification.read", id, read });
    return notification;
  }

  async readAllNotifications() {
    const now = new Date().toISOString();
    for (const n of this.notifications.values()) if (!n.read_at) this.notifications.set(n.id, { ...n, read_at: now });
    for (const n of this.notices.values()) if (!n.read_at) this.notices.set(n.id, { ...n, read_at: now });
    this.readCrashNotice();
    this.enqueue({ kind: "notification.read_all" });
  }

  // Why a write to `collection` would be refused on this device for want of
  // its key, or null.
  // A check that outlives a workspace switch refuses, so the write is not
  // queued into the workspace opened since.
  async writeBlocked(collection: "pages" | "calendar_events") {
    try {
      return (await this.api.sealing?.blocked(collection)) ?? null;
    } catch (e) {
      if (e instanceof Superseded) return SWITCHED;
      throw e;
    }
  }

  writeBlockedNow(collection: "pages" | "calendar_events") {
    try {
      return this.api.sealing?.blockedNow(collection) ?? null;
    } catch (e) {
      if (e instanceof Superseded) return SWITCHED;
      throw e;
    }
  }

  private async encryptsPages() {
    return (await this.api.sealing?.encrypts("pages")) === true;
  }

  // Asks the AI. Where notes are end-to-end encrypted the server can't read
  // the note titled "memory", so its text goes with the request; the server
  // reads it only in a one-member workspace and keeps it until the run ends.
  async aiRun(prompt: string, context: AiContext, conversationId?: string) {
    const memory = await this.sealedMemory().catch(() => undefined);
    return this.api.aiRun(prompt, memory ? { ...context, memory } : context, conversationId);
  }

  // The open workspace's members, kept in the next snapshot so a start with
  // no network still knows whether the workspace is shared. Empty until
  // loaded, which reads as a workspace of one, so a workspace of one is
  // never redrawn for them.
  members: Member[] = [];
  get shared() { return this.members.length > 1; }
  // Whether a task is for the signed-in member: theirs, or nobody's. Without
  // a member list the workspace counts as one member's, so every task is.
  mine(task: Pick<Task, "assignee_id">) { return !this.shared || !task.assignee_id || task.assignee_id === this.me?.user.id; }
  memberName(userId: string | null | undefined) { return this.members.find((m) => m.user_id === userId)?.name ?? null; }
  private loadMembers(generation: number) {
    void this.api.members().then((list) => {
      if (this.stale(generation)) return;
      const was = this.shared;
      const same = JSON.stringify(list.members) === JSON.stringify(this.members);
      this.members = list.members;
      if (!same && (was || this.shared)) this.changed();
    }, () => {});
  }

  // Whether the open workspace has one member, asked once per workspace. Not
  // knowing counts as shared, so decrypted text is never sent to be dropped.
  private aloneIn: { account: string | null; alone: Promise<boolean> } | null = null;
  alone() {
    if (this.aloneIn?.account !== this.accountId) {
      this.aloneIn = { account: this.accountId, alone: this.api.members().then((m) => m.members.length === 1, () => false) };
    }
    return this.aloneIn.alone;
  }

  // The memory note's text, only where the server can't read it itself.
  async sealedMemory() {
    if (!(await this.encryptsPages()) || !(await this.alone())) return undefined;
    // A sealed page not opened yet has no title.
    let page = this.pageList.find((p) => (p.title || "").trim().toLowerCase() === "memory");
    if (page && page.body == null && !page.locked) page = await this.loadPage(page.id);
    const body = page?.locked ? null : page?.body;
    if (!body?.trim()) return undefined;
    return [...body].slice(0, MEMORY_LIMIT).join("");
  }

  // The server's search, with the encrypted bodies it cannot read searched
  // here. The server still matches their titles.
  async search(typed: string, chosen: SearchFilters = {}): Promise<SearchResults> {
    const { query, filters } = typedFilters(typed, chosen);
    const answer = await this.api.search(query, filters);
    // A server from before events and records were searched leaves them out.
    const results = { ...answer, events: answer.events || [], records: answer.records || [] };
    // The server cannot read a sealed event, so this device's copy is searched.
    const shown = new Set(results.events.map((e) => e.id));
    const sealed = this.localSearch(query, filters).events.filter((e) => this._sealedEvents.has(e.id) && !shown.has(e.id));
    if (sealed.length) results.events = [...results.events, ...sealed].sort(byMatch(query.trim().toLowerCase()));
    if (!(await this.encryptsPages())) return results;
    const found = new Set(results.pages.map((p) => p.id));
    const pages = [...results.pages, ...this.localSearch(query, filters).pages.filter((p) => !found.has(p.id))];
    return { ...results, pages: pages.sort(byMatch(query.trim().toLowerCase(), this.dailyNotesOn(query, pages))) };
  }

  // The ids of the `pages` that are daily notes on the date `query` names,
  // as views.rs `daily_notes_on` finds them. Only a date format the user
  // chose says how they write 3/4; the default does not.
  private dailyNotesOn(query: string, pages: Page[]): Set<string> {
    const order = dateOrder(this.me?.account?.preferences?.date_format as string | undefined);
    return new Set(dailyNotesOn(query.trim(), pages.map((p) => p.title || ""), order).map((i) => pages[i].id));
  }

  // Every encrypted page body, decrypted onto this device so search and the
  // workspace folder have them. The page list leaves bodies out.
  private async loadEncryptedBodies(generation: number) {
    const keys = keysFor(this);
    if (!(await this.encryptsPages()) || !keys.holds(CORE, "pages")) return;
    const rows = await keys.openAll(await keys.readAll(this.api, CORE, "pages"));
    if (this.stale(generation)) return;
    for (const row of rows) {
      const page = this.pages.get(row.id);
      if (!page || this.outbox.some((e) => "id" in e && e.id === row.id)) continue;
      // An edit saved while the bodies were loading is newer than this row.
      if (page.updated_at && row.updated_at && Date.parse(page.updated_at) > Date.parse(row.updated_at)) continue;
      const title = typeof row.data?.title === "string" ? { title: row.data.title } : {};
      this.pages.set(row.id, { ...page, ...title, body: typeof row.data?.body === "string" ? row.data.body : "", locked: false });
    }
    this.snapshot();
    this.changed();
  }

  // What the server's search answers, in its order, from the records on
  // this device: events of the days it last fetched, and no extension records.
  localSearch(typed: string, chosen: SearchFilters = {}): SearchResults {
    const { query, filters } = typedFilters(typed, chosen);
    const q = query.trim().toLowerCase();
    const open = q === "" && anyFilter(filters);
    const hit = (...fields: (string | null | undefined)[]) => open || (q !== "" && fields.some((f) => f?.toLowerCase().includes(q)));
    const notes = [...this.pageList, ...this.archivedPages.filter(isNote)].filter((p) => passes(filters, "pages", p));
    const days = this.dailyNotesOn(q, notes);
    return {
      query: query.trim(),
      pages: notes.filter((p) => hit(p.title, p.body) || days.has(p.id)).sort(byMatch(q, days)),
      tasks: [...this.tasks.values()].filter((t) => hit(t.title, t.notes) && passes(filters, "tasks", t)).sort(byMatch(q)),
      projects: [...this.projectList, ...this.archivedProjects].filter((p) => hit(p.name) && passes(filters, "projects", p)),
      routines: [...this.routineList, ...this.archivedRoutines].filter((r) => hit(r.name) && passes(filters, "routines", r)),
      events: this.cachedEvents().filter((e) => !e.locked && hit(e.title, e.location) && passes(filters, "events", e)).sort(byMatch(q)),
      records: []
    };
  }

  // Views ------------------------------------------------------------------

  get inbox() { return [...this.tasks.values()].filter((t) => t.status === "inbox").sort(byPosition); }
  get openTasks() { return [...this.tasks.values()].filter((t) => t.status !== "done").sort(byPosition); }
  get routineList() { return [...this.routines.values()].filter((r) => !r.archived_at).sort(byPosition); }
  get archivedRoutines() { return [...this.routines.values()].filter((r) => r.archived_at).sort(byPosition); }
  // The open task whose calendar block is under way.
  get currentBlockTask() {
    const now = Date.now();
    return [...this.tasks.values()].find((t) => {
      const block = t.status !== "done" && !t.parent_id ? taskBlock(t) : null;
      return block && block.start <= now && block.end > now;
    }) || null;
  }
  get runningFocus() { return [...this.focusSessions.values()].find((s) => s.ended_at == null) || null; }
  get focusHistory() { return [...this.focusSessions.values()].filter((s) => s.ended_at != null).sort((a, b) => b.started_at.localeCompare(a.started_at)); }
  // Unread first, newest first within each.
  get notificationList() {
    const notice = this.crashNotice();
    return [...this.notifications.values(), ...this.notices.values(), ...(notice ? [notice] : [])].sort((a, b) => Number(a.read_at != null) - Number(b.read_at != null) || b.created_at.localeCompare(a.created_at));
  }
  get unreadCount() { return this.notificationList.filter((n) => n.read_at == null).length; }
  // The bell's count: unread notifications that are not routine.
  get attentionCount() { return this.notificationList.filter((n) => n.read_at == null && !isRoutineNotification(n)).length; }
  // Notes only; folders and sections are in `pageTree`.
  get pageList() { return [...this.pages.values()].filter((p) => !p.archived_at && isNote(p)).sort(byRecent); }
  // pageList with canvases, for lists that only open what they show.
  get openableList() { return [...this.pages.values()].filter((p) => !p.archived_at && isNoteOrCanvas(p)).sort(byRecent); }
  // Active pages, folders and sections by parent id ("" for the top level),
  // sections first, then folders, then notes, each by position and title.
  // A page whose parent is gone sits at the top level.
  get pageTree() {
    const active = [...this.pages.values()].filter((p) => !p.archived_at);
    const ids = new Set(active.map((p) => p.id));
    const tree = new Map<string, Page[]>();
    for (const p of active) {
      const key = p.parent_id && ids.has(p.parent_id) ? p.parent_id : "";
      const list = tree.get(key);
      if (list) list.push(p);
      else tree.set(key, [p]);
    }
    for (const list of tree.values()) list.sort(byTreeOrder);
    return tree;
  }
  // Notes marked as templates, by title.
  get templates() { return this.pageList.filter((p) => p.template).sort((a, b) => (a.title || "").localeCompare(b.title || "")); }
  get archivedPages() { return [...this.pages.values()].filter((p) => p.archived_at).sort(byRecent); }
  project(id: string | null | undefined) { return id == null ? null : this.projects.get(id) || null; }
  get projectList() { return [...this.projects.values()].filter((p) => !p.archived_at).sort(byPosition); }
  get archivedProjects() { return [...this.projects.values()].filter((p) => p.archived_at).sort(byPosition); }
  pageByTitle(title: string) {
    const wanted = title.trim().toLowerCase();
    return this.pageList.find((p) => p.title.toLowerCase() === wanted) || null;
  }

  // Resolves once every note of the workspace is here. Making a note when
  // none has a title, or rewriting the links to a note, waits for it, so a
  // note that is still loading is not taken for missing.
  allNotes(): Promise<void> { return this._notesIn; }
  get notesMissing() { return this._notesMissing; }

  private missNotes() {
    if (this._notesMissing) return;
    this._notesMissing = true;
    this._notesIn = new Promise((resolve) => { this._notesArrived = resolve; });
  }

  private notesIn() {
    this._notesMissing = false;
    this._notesArrived?.();
    this._notesArrived = null;
  }

  // Bodies come from the page endpoint; the list leaves them out, and gives
  // an encrypted title as null until loadEncryptedBodies opens it. A body
  // kept from before the page changed elsewhere is stale.
  private takePages(pages: Page[]) {
    this.replaceRecords(this.pages, pages.map((p) => {
      const known = this.knownPage(p.id);
      const body = known?.updated_at === p.updated_at ? {} : { body: undefined };
      const page = { ...known, ...p, ...body, ...(p.title == null ? { title: known?.title ?? "" } : {}) };
      // The server leaves edited_by out once no member is behind the last edit.
      if (!p.edited_by) delete page.edited_by;
      return page;
    }));
  }

  // The note a [[link]] goes to: a title before an alias, and a note in the
  // trash only when no other has the name. A canvas of the name comes after
  // every note, and a name ending ".canvas" goes only to a canvas.
  // Encrypted notes are resolved here; the server cannot read their titles.
  linkTarget(name: string): Page | null {
    return this.linkResolver()(name);
  }

  // The titles of the folders the note a link to `title` goes to is in,
  // root first, as the workspace folder lays them out (vault.ts pagePath).
  noteFolders(title: string): string[] {
    const out: string[] = [];
    const note = this.linkTarget(title);
    for (let p = note?.parent_id ? this.pages.get(note.parent_id) : undefined; p && out.length < 50; p = p.parent_id ? this.pages.get(p.parent_id) : undefined) {
      if (p.kind !== "section") out.unshift(p.title);
    }
    return out;
  }

  // linkTarget for many names at once, such as every link in a body.
  linkResolver(): (name: string) => Page | null {
    const resolve = this.linkCache().resolve;
    return (name) => { const id = resolve(name.trim().toLowerCase()); return (id && this.pages.get(id)) || null; };
  }

  // The lowercased names `page` links to.
  linksOf(page: Page) { return [...namesOf(page).links]; }

  // Each note outside the trash with its lowercased aliases.
  noteNames(): { page: Page; aliases: string[] }[] {
    return [...this.pages.values()].filter((p) => isNote(p) && !p.archived_at && p.title?.trim()).map((page) => ({ page, aliases: namesOf(page).aliases }));
  }

  // Pages with a link that goes to `page`.
  backlinksOf(page: Page): Page[] {
    return [...(this.linkGraph().get(page.id)?.in ?? [])]
      .map((id) => this.pages.get(id)!)
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  // Which notes each page links to and which pages link to it, by id. Links
  // to oneself are left out. Rebuilt when any page record is replaced.
  linkGraph(): Map<string, LinkEdges> {
    return this.linkCache().graph;
  }

  // The "<extension>/<record id>" refs in `page`'s body on this device.
  refsOf(page: Page) { return namesOf(page).refs; }

  // Ids of the pages on this device whose body links `ref`.
  localReferrers(ref: string): string[] {
    return [...(this.linkCache().referrers.get(ref) ?? [])];
  }

  // The copies kept of `page` when another device's body would have been
  // overwritten, newest first. A copy is titled with the note's title when
  // it was made, so one made before a rename is not found.
  conflictCopiesOf(page: Page): Page[] {
    const wanted = `${page.title}${CONFLICT_COPY}`;
    return this.pageList.filter((p) => p.title === wanted);
  }

  // `pages` is written from outside the store and even replaced whole, so
  // the cache checks every record against the last build instead of
  // relying on each writer to invalidate it. Page objects are replaced,
  // never changed, so comparing them by identity is enough.
  private linkCache() {
    const cache = this._linkCache;
    if (cache && cache.pages.length === this.pages.size) {
      let i = 0, same = true;
      for (const p of this.pages.values()) if (p !== cache.pages[i++]) { same = false; break; }
      if (same) return cache;
    }
    const pages = [...this.pages.values()];
    // Names to pages, by title and alias, then by file name: a Markdown link
    // names a page by its file (note_links.ts), which drops characters such
    // as ":" and may end in " (2)". Pages outside the trash come first.
    const named = (kind: (p: Page) => boolean) => {
      const of = pages.filter(kind);
      const groups = [of.filter((p) => !p.archived_at), of.filter((p) => p.archived_at)];
      const names = new Map<string, string>();
      const files = new Map<string, string>();
      const add = (map: Map<string, string>, name: string, id: string) => { if (name && !map.has(name)) map.set(name, id); };
      for (const group of groups) {
        for (const p of group) add(names, p.title.trim().toLowerCase(), p.id);
        for (const p of group) for (const a of namesOf(p).aliases) add(names, a, p.id);
      }
      for (const group of groups) for (const p of group) add(files, fileName(p.title).toLowerCase(), p.id);
      return (name: string) => {
        const found = names.get(name) ?? files.get(name);
        if (found) return found;
        const plain = withoutCopyNumber(name);
        return plain == null ? undefined : names.get(plain) ?? files.get(plain);
      };
    };
    const note = named(isNote);
    const canvas = named((p) => p.kind === "canvas");
    // A name ending ".canvas" goes only to a canvas; any other goes to a note
    // before a canvas of that name, as Obsidian and the server resolve it.
    const resolve = (name: string) => {
      const title = canvasLinkTitle(name);
      return title != null ? canvas(title) : note(name) ?? canvas(name);
    };
    const graph = new Map<string, LinkEdges>();
    const edges = (id: string) => { let e = graph.get(id); if (!e) graph.set(id, (e = { out: new Set(), in: new Set() })); return e; };
    const referrers = new Map<string, Set<string>>();
    for (const p of pages) {
      const { links, refs, ids } = namesOf(p);
      // A canvas's note cards name their notes by id.
      const byId = (ids ?? []).filter((id) => this.pages.has(id));
      for (const target of [...links].map(resolve).concat(byId)) {
        if (!target || target === p.id) continue;
        edges(p.id).out.add(target);
        edges(target).in.add(p.id);
      }
      for (const ref of refs) {
        const set = referrers.get(ref);
        if (set) set.add(p.id); else referrers.set(ref, new Set([p.id]));
      }
    }
    return (this._linkCache = { pages, resolve, graph, referrers });
  }

  // Persistence ------------------------------------------------------------

  // Writes the workspace's records and outbox to storage. Page and event
  // text is sealed with the workspace's key while it encrypts them, which
  // makes the write asynchronous; the promise settles once it is stored.
  // Text this device has no key for yet stays as it was restored. An
  // unchanged snapshot is not written again.
  snapshot(): Promise<void> {
    const seq = ++this._saveSeq;
    const generation = this._generation;
    // Only the events kept here, or still to send, are restored with their mark.
    const kept = new Set([...this.cachedEvents().map((e) => e.id), ...this.outbox.flatMap((e) => ("id" in e ? [e.id] : []))]);
    const data = {
      me: this.me,
      members: this.members,
      today: this.today,
      ...this.withHeld(),
      pages: [...this.pages.values()],
      focusSessions: [...this.focusSessions.values()],
      notifications: [...this.notifications.values()],
      calendars: [...this.calendars],
      adopted: [...this.adopted],
      sealedEvents: [...this._sealedEvents].filter((id) => kept.has(id))
    };
    const outbox = [...this.outbox];
    // Where to keep it, fixed now: a switch or sign-out may come before a
    // sealed save ends, and the save still has to land here.
    const key = this._outboxKey;
    const account = this.accountId;
    // The open workspace's keys, which still seal this save after a switch.
    // Until they load, the collections this device pinned as encrypted for
    // this workspace say what has to be sealed.
    const keys = keysFor(this);
    let sealer = keys.loaded && account ? keys.sealer() : null;
    const encrypts = (s: Sealer | null) => ({ pages: (s ?? keys).encrypted(CORE, "pages"), calendar_events: (s ?? keys).encrypted(CORE, "calendar_events") });
    // The feed's place is kept with the records it brought, never ahead of
    // them; a copy that could not be saved makes the next start refresh.
    const cursor = this._cursor;
    const store = (text: string) => {
      if (!account) return;
      if (text === this._snapshot || this.saveCopy(account, text)) this.writeCopy("cursor", cursor, account);
      else this.writeCopy("refreshed_at", null, account);
    };
    // Which text to seal is not known: a workspace this device has never
    // seen online. The last snapshot stays as it was, and queued writes that
    // carry note or event text are held in memory (see keepOutbox), never
    // kept plain.
    const unknown = () => !!account && keys.stateUnknown;
    // Until the workspace's keys load it is not known which text to seal;
    // a workspace with sealed text here, one pinned encrypted, or an
    // unknown one, waits for them.
    const waiting = !sealer && (this.sealedHere || unknown() || encrypts(null).pages || encrypts(null).calendar_events);
    if (!waiting && !encrypts(sealer).pages && !encrypts(sealer).calendar_events) {
      this.keepOutbox(key, outbox, new Map());
      // The records copy costs the most and is only a cache: the outbox
      // just kept holds the change. It is written once for a run of
      // changes, after the last, or at once by writeRecords (saveNow,
      // leaving the workspace, stop).
      this._recordsDue = () => store(this.savedText(data, new Map()));
      this.recordsLater();
      this._savedSeq = seq;
      return this._outboxWrites;
    }
    // This save writes newer records; a plain one still waiting is older.
    this._recordsDue = null;
    this._saving = this._saving.then(async () => {
      if (waiting) {
        await keysFor(this).ready().catch(() => {});
        const loaded = loadedKeys(this);
        if (!this.stale(generation) && loaded?.loaded) sealer = loaded.sealer();
      }
      if ((!this.stale(generation) && seq !== this._saveSeq) || seq < this._leftAt) return;
      if (!sealer && !this.stale(generation) && unknown()) {
        return this.keepOutbox(key, outbox, new Map(outbox.flatMap((e) => (!e.sealed && splitEntry(e) ? [[e, WITHHELD] as const] : []))));
      }
      // Keys that never loaded: text the snapshot held sealed is not written plain.
      const sealing = sealer ? encrypts(sealer) : { pages: true, calendar_events: true };
      // After a switch or sign-out only the outbox is still kept.
      const records = this.stale(generation) ? { pages: [], today: null, calendars: [] } : data;
      const swaps = await this.sealedRecords({ ...records, outbox }, sealing, sealer, account);
      if (this.stale(generation)) return this.keepOutbox(key, outbox, swaps);
      if (seq !== this._saveSeq) return;
      store(this.savedText(data, swaps));
      this.keepOutbox(key, outbox, swaps);
    }).catch(() => {
      // Nothing is written; the snapshot before stays until the next save.
    }).then(() => {
      if (seq === this._saveSeq) this._savedSeq = seq;
    });
    return this._saving.then(() => this._outboxWrites);
  }

  // Keeps `account`'s snapshot. A storage too full for it loses the copies
  // of the other workspaces but the one refreshed last, and is tried once
  // more; a failure leaves the copy before, and never stops a write.
  private saveCopy(account: string, text: string) {
    if (!this.sessionCurrent) return false;
    const key = this.copyKey("snapshot", account);
    try {
      this.write(key, text);
    } catch {
      const refreshed = (a: string) => Number(this.read(this.copyKey("refreshed_at", a)) || 0);
      const others = this.copies().filter((a) => a !== account).sort((a, b) => refreshed(b) - refreshed(a));
      for (const other of others.slice(1)) this.forgetCopy(other);
      try {
        this.write(key, text);
      } catch (e) {
        console.warn("The offline copy could not be saved", e);
        return false;
      }
    }
    if (account === this.accountId) this._snapshot = text;
    return true;
  }

  // This workspace's text is sealed or locked on this device.
  private get sealedHere() {
    return this._unopened.size > 0 || this.outbox.some((e) => e.sealed) || [...this.pages.values()].some((p) => p.locked) || this.cachedEvents().some((e) => e.locked);
  }

  // Writes the outbox where it is kept, apart from the snapshot. A failed
  // write is reported once, as the changes not yet sent would not survive
  // a restart.
  // A write that had to be sealed and could not be stays in memory with
  // every write after it, so the kept ones still go in order.
  private keepOutbox(key: string | null, outbox: Entry[], swaps: Map<object, unknown>) {
    const cut = outbox.findIndex((e) => swaps.get(e) === WITHHELD);
    // Nowhere to keep the outbox yet: the writes stay in memory, and only
    // the ones that could not be sealed need saying.
    if (key == null) {
      if (cut >= 0) this.atRisk();
      return;
    }
    if ([...this._forgotten].some((prefix) => key.startsWith(prefix))) return;
    if (cut >= 0) {
      this._unkept.set(key, outbox.slice(cut));
      outbox = outbox.slice(0, cut);
      this.atRisk();
    } else if (this._unkept.delete(key)) {
      if (this._unkept.size === 0 && !this._outboxUnread) this.outboxAtRisk = false;
      this.changed();
    }
    const value = outbox.length ? this.savedText({ outbox }, swaps) : null;
    const current = key === this._outboxKey;
    if (current && value === this._outboxText) return;
    if (current) this._outboxText = value;
    const db = this._outboxDb;
    this._outboxWrites = this._outboxWrites
      .then(() => db.write(key, value))
      // A save that lands after the session ended changes what it left.
      .then(() => (this.held?.key === baseOf(key) ? this.holdWrites(baseOf(key)) : undefined))
      .then(() => {
        // Kept writes that could not be read stay at risk all session, and
        // writes that could not be sealed until they are sent.
        if (!this.outboxAtRisk || this._outboxUnread || this._unkept.size > 0) return;
        this.outboxAtRisk = false;
        this.changed();
      }, (e) => {
        console.warn("The unsent changes could not be saved", e);
        // Written again by the next save.
        if (this._outboxKey === key) this._outboxText = undefined;
        this.atRisk();
      });
  }

  // Says once that unsent changes exist only in memory.
  private atRisk() {
    if (this.outboxAtRisk) return;
    this.outboxAtRisk = true;
    this.dispatchEvent(new Event("outbox-at-risk"));
    this.changed();
  }

  // Reads the outbox kept for this workspace and person into memory, in
  // front of any writes queued since the store started. Nothing is sent or
  // kept before it has been read.
  // While the keychain is locked the person is the one the snapshot names.
  loadOutbox(knownUser?: string): Promise<void> {
    if (this._outboxKey != null || !this.signedIn || !this.hasWorkspace) return Promise.resolve();
    if (this._outboxLoad) return this._outboxLoad;
    const generation = this._generation;
    const load: Promise<void> = (async () => {
      // Unreachable, the read waits for the next sync.
      const user = knownUser ?? this.me?.user?.id ?? (this.keychainLocked ? null : (await this.api.me().catch(() => null))?.user?.id);
      if (this.stale(generation) || !user) return;
      // A duplicated tab takes its own id here, before its key is fixed.
      await this.holdTab();
      if (this.stale(generation)) return;
      const base = `${this.server}|${this.accountId}|${user}`;
      const key = `${base}|tab-${this._tab}`;
      // A save started before a switch away and back may still be writing
      // it. One that hangs (keys that never load) is not waited for.
      await within(this.savesDone(), HOLD_WAIT);
      if (this.stale(generation)) return;
      let text: string | null;
      try {
        text = (await this.readOutbox(key)).text;
      } catch (e) {
        // What IndexedDB holds stays there for a later session; this one
        // keeps its writes in localStorage, which that session reads too.
        console.warn("The unsent changes could not be read", e);
        this._outboxUnread = true;
        this._outboxDb = storageOutbox(this.storage);
        text = await this._outboxDb.read(key).catch(() => null);
        this.atRisk();
      }
      if (this.stale(generation)) return;
      // Writes kept before the person was known that are not this person's
      // are no one's once this person is on record: dropped, or the next
      // load would take them and send them as this person.
      const unknown = `${this.server}|${this.accountId}|${UNKNOWN_PERSON}`;
      let cleared = true;
      if (!this.unknownIsMine(base)) {
        // IndexedDB unread: what it holds stays there.
        if (this._outboxUnread) cleared = false;
        try {
          for (const k of await this._outboxDb.keys()) if (k.startsWith(`${unknown}|`)) await this._outboxDb.write(k, null);
          if (this.held?.key === unknown) this.write("held_writes", null);
        } catch (e) {
          cleared = false;
          console.warn("Unsent changes kept before the person was known could not be cleared", e);
        }
        if (this.stale(generation)) return;
      }
      this._outboxKey = key;
      this._outboxText = text;
      // Set once the earlier person's writes kept before they were known
      // were left to them, for the next start that does not know who it is.
      // Not while some are still kept: they would become this person's.
      if (cleared) this.write(lastPerson(this.server!, this.accountId!), user);
      this._forgotten.delete(`${this.server}|${this.accountId}|`);
      if (this.held?.key === base) this.write("held_writes", null);
      let kept: Entry[] = [];
      try {
        kept = JSON.parse(text || "null")?.outbox ?? [];
      } catch {
        // Unreadable: the next save replaces it.
      }
      // Writes an earlier session here could not keep sealed come after them,
      // also those it left under a key of their own (runLeave).
      const left = `${this.server}|${this.accountId}|${UNKNOWN_PERSON}|tab-${this._tab}-`;
      const unkept = [...this._unkept].flatMap(([k, list]) => (k === key || k.startsWith(`${key}-`) || k.startsWith(left) ? (this._unkept.delete(k), list) : []));
      if (kept.length || unkept.length) {
        this.outbox = [...kept, ...unkept, ...this.outbox];
        this.replayKept([...kept, ...unkept]);
        this.changed();
      }
      const dropped = await this.dropUnqueued(base).catch((e) => {
        console.warn("The unsent changes of other tabs could not be read", e);
        return false;
      });
      if (this.stale(generation)) return;
      if (this.outbox.length || dropped) void this.snapshot();
    })().finally(() => { if (this._outboxLoad === load) this._outboxLoad = null; });
    this._outboxLoad = load;
    return load;
  }

  // Drops the records made on this device whose create no outbox for
  // `base` holds: the app ended after the offline copy was saved but before
  // the outbox was. Never kept, the write is gone; if it reached the server
  // anyway, the change feed brings the server's record.
  private async dropUnqueued(base: string): Promise<boolean> {
    if (this._outboxUnread) return false;
    const queued = new Set<string>();
    const note = (text: string | null) => { for (const [id] of (text ?? "").matchAll(LOCAL_IDS)) queued.add(id); };
    for (const key of await this._outboxDb.keys()) if (key === base || key.startsWith(`${base}|`)) note(await this._outboxDb.read(key));
    // After the reads, so a record made meanwhile counts as queued.
    note(JSON.stringify(this.outbox));
    for (const list of this._unkept.values()) note(JSON.stringify(list));
    let dropped = false;
    for (const map of [this.tasks, this.pages, this.projects, this.routines] as Map<string, unknown>[]) {
      for (const id of map.keys()) if (isLocal(id) && !queued.has(id)) dropped = map.delete(id) || dropped;
    }
    for (const [parent, list] of this.subtasks) {
      const left = list.filter((t) => !isLocal(t.id) || queued.has(t.id));
      if (left.length === list.length) continue;
      dropped = true;
      if (left.length) this.subtasks.set(parent, left);
      else this.subtasks.delete(parent);
    }
    if (dropped) this.changed();
    return dropped;
  }

  // Writes held only in memory, as this device could not seal them for
  // keeping: they are lost if the app closes before they are sent.
  get withheld() { return this._unkept.size > 0; }

  // A sealed save is still running, so closing now would lose the latest
  // changes. An outbox write already started finishes after the page goes.
  // Writes queued with nowhere yet to keep them count too, as do writes
  // that could not be sealed for keeping, and capture messages held only in
  // memory (CaptureChat.unkept).
  get unsaved() { return this._savedSeq !== this._saveSeq || (this._outboxKey == null && this.outbox.length > 0) || this._unkept.size > 0 || this.captureChat.unkept; }

  // Every save started so far has written. A save that a newer one replaces
  // while it seals writes nothing, so the newer one is waited for too, up to
  // SAVE_PASSES times: saves that keep starting would otherwise never let
  // this return.
  private async savesDone() {
    this.writeRecords();
    for (let pass = 0; pass < SAVE_PASSES; pass++) {
      const saving = this._saving;
      const writes = this._outboxWrites;
      await saving;
      await writes;
      if (saving === this._saving && writes === this._outboxWrites) return;
    }
  }

  // Asks open editors for drafts still waiting on their timers ("save-drafts"
  // event), then resolves once the newest state is in storage.
  // `closing`: the page or window is going, so the Undo window ends and
  // held deletes are queued or sent. A hidden page may come back to Undo.
  saveNow(closing = false): Promise<void> {
    this.writeRecords();
    this.dispatchEvent(new Event("save-drafts"));
    if (closing) this.commitHolds(true);
    // A capture message being written queues its note write first. A load
    // of the kept outbox in progress saves it with the queued writes.
    return (this.captureChat.keepsPending ? within(this.captureChat.settled, HOLD_WAIT) : Promise.resolve())
      .then(() => this._outboxLoad)
      .then(() => this.savesDone())
      .then(() => (this.captureChat.keepsPending ? within(this.captureChat.keeping, HOLD_WAIT) : undefined));
  }

  // Waits RECORDS_DELAY from this change, then for an idle moment, to write
  // the records copy; a newer change starts the wait again. A crash before
  // then loses nothing: the kept outbox is replayed at start.
  private recordsLater() {
    this._recordsWait?.();
    let idle: number | null = null;
    const timer = setTimeout(() => {
      if (typeof requestIdleCallback === "function") idle = requestIdleCallback(() => this.writeRecords(), { timeout: RECORDS_IDLE_WAIT });
      else nextTask(() => this.writeRecords());
    }, RECORDS_DELAY);
    this._recordsWait = () => {
      clearTimeout(timer);
      if (idle != null) cancelIdleCallback(idle);
    };
  }

  // Writes the records copy a plain save left waiting, if any.
  private writeRecords() {
    this._recordsWait?.();
    this._recordsWait = null;
    const due = this._recordsDue;
    this._recordsDue = null;
    due?.();
  }

  // The snapshot's JSON with each record in `swaps` written as its sealed
  // form, and each record still unopened as the form it was restored from.
  private savedText(data: object, swaps: Map<object, unknown>) {
    if (!swaps.size && !this._unopened.size) return JSON.stringify(data);
    return JSON.stringify(data, (_key, value) => {
      if (value && typeof value === "object") {
        const swap = swaps.get(value);
        if (swap) return swap;
        const unopened = this._unopened.get(value);
        if (unopened) return { ...value, sealed: unopened };
      }
      return value;
    });
  }

  // The sealed form of every page, event and queued write whose text the
  // workspace encrypts.
  private async sealedRecords(data: { pages: Page[]; today: Today | null; calendars: [string, Calendar][]; outbox: Entry[] }, sealing: Record<Sealable, boolean>, sealer: Sealer | null, account: string | null) {
    const swaps = new Map<object, unknown>();
    const work: Promise<void>[] = [];
    // `unsealed`: what to save when sealing fails. `account`: for a queued
    // write, the workspace it is kept sealed to the device key for then.
    const add = (record: object, collection: Sealable, id: string | null, text: Record<string, unknown>, saved: (form: SavedSeal) => unknown, unsealed: unknown, account?: string) => {
      if (!sealing[collection] || this._unopened.has(record) || swaps.has(record)) return;
      swaps.set(record, null);
      work.push(this.sealText(record, collection, id, text, sealer)
        .catch((e) => (account ? this.sealHeld(record, account, collection, text) : Promise.reject(e)))
        .then(
          (form) => { swaps.set(record, saved(form)); },
          () => { swaps.set(record, unsealed); }
        ));
    };
    // A page or event whose text fails to seal is saved without it, marked
    // to be left out on restore; the server still has it.
    // A note with a write held for this device's key keeps its text sealed
    // to the device key, so it shows that text again after a restart.
    const held = new Set(data.outbox.flatMap((e) => (e.refused === KEY_WAIT && "id" in e ? [e.id] : [])));
    for (const page of data.pages) {
      if (page.locked) continue;
      const loaded = page.body != null;
      add(page, "pages", page.id, { title: page.title, body: page.body ?? "" }, (form) => ({ ...withoutText(page, PAGE_FIELDS), sealed: { ...form, loaded } }), { ...withoutText(page, PAGE_FIELDS), text_dropped: true }, held.has(page.id) ? account ?? undefined : undefined);
    }
    const days = [...(data.today ? [{ events: data.today.events }] : []), ...data.calendars.flatMap(([, c]) => c.days)];
    for (const event of days.flatMap((d) => d.events)) {
      if (event.locked || this.plainEvent(event)) continue;
      add(event, "calendar_events", event.id, pick(event, EVENT_FIELDS), (form) => ({ ...withoutText(event, EVENT_FIELDS), sealed: form }), { ...withoutText(event, EVENT_FIELDS), text_dropped: true });
    }
    // A queued write that fails to seal with the collection key is kept
    // sealed to the device key, or else not kept at all (see keepOutbox).
    for (const entry of data.outbox) {
      if (entry.sealed) continue;
      const split = splitEntry(entry);
      if (split) add(entry, split.collection, null, split.text, (form) => ({ ...split.rest, sealed: form }), WITHHELD, account ?? undefined);
    }
    await Promise.all(work);
    return swaps;
  }

  // Seals `text` for `record`, under `id` or, for a queued write, an id of
  // its own. The last form is reused while the text and key are unchanged.
  private async sealText(record: object, collection: Sealable, id: string | null, text: Record<string, unknown>, sealer: Sealer | null): Promise<SavedSeal> {
    if (!sealer) throw new Error("Couldn't encrypt this. Reload the app, then try again.");
    const plain = JSON.stringify([collection, id, sealer.version(CORE, collection), text]);
    const cached = this._sealCache.get(record);
    if (cached?.plain === plain) return cached.form;
    const sealed = await sealer.seal(CORE, collection, id ?? `outbox-${crypto.randomUUID()}`, text);
    const form = { id: sealed.id, ciphertext: sealed.ciphertext, key_version: sealed.key_version };
    this._sealCache.set(record, { plain, form });
    return form;
  }

  // Seals a queued write's text to this device's key, bound to `account`
  // and an id of its own. The last form is reused while the text is unchanged.
  private async sealHeld(record: object, account: string, collection: Sealable, text: Record<string, unknown>): Promise<SavedSeal> {
    const plain = JSON.stringify(["held", account, collection, text]);
    const cached = this._sealCache.get(record);
    if (cached?.plain === plain) return cached.form;
    const id = `held-${crypto.randomUUID()}`;
    const held = await keysFor(this).sealHeld(account, collection, id, JSON.stringify(text));
    const form = { id, ciphertext: held.ciphertext, key_version: 0, device: held.device, ephemeral_public_key: held.ephemeral_public_key };
    this._sealCache.set(record, { plain, form });
    return form;
  }

  // Versions before kept one copy, of the workspace last opened in any tab,
  // and a link index, which is built again. The old copy goes once the new
  // one is written; one that does not fit stays where it is and is read
  // from there.
  private adoptOldCopy() {
    const account = this.read("account");
    if (!this.sessionCurrent) return;
    if (this.read("snapshot") != null && account && this.server && this.read(this.copyKey("snapshot", account)) == null) {
      try {
        for (const part of ["snapshot", "cursor", "refreshed_at"] as const) this.write(this.copyKey(part, account), this.read(part));
      } catch (e) {
        console.warn("The offline copy could not be moved", e);
        return;
      }
    }
    for (const part of COPY) this.storage.removeItem(part);
  }

  restore() {
    this.adoptOldCopy();
    const old = this.read("account") === this.accountId && this.read(this.copyKey("snapshot")) == null;
    const part = (name: CopyPart) => this.read(old ? name : this.copyKey(name));
    const raw = this.accountId ? part("snapshot") : null;
    this._snapshot = old ? null : raw;
    this._cursor = raw ? Number(part("cursor") || 0) : 0;
    this.members = [];
    if (!raw) return;
    try {
      const data = JSON.parse(raw);
      this.me = data.me;
      this.members = Array.isArray(data.members) ? data.members : [];
      this._sealedEvents = new Set(Array.isArray(data.sealedEvents) ? data.sealedEvents : []);
      // Saved without its text; the next sync fetches everything again.
      const kept = (r: object) => {
        const dropped = "text_dropped" in r;
        if (dropped) this.writeCopy("refreshed_at", null);
        return !dropped;
      };
      const events = (list: CalendarEvent[]) => list.filter(kept).map((e) => {
        if ("sealed" in e) this._sealedEvents.add(e.id);
        return this.unopened(e, EVENT_FIELDS);
      });
      const days = (list: CalendarDay[]) => list.map((d) => ({ ...d, events: events(d.events) }));
      this.today = data.today && { ...data.today, events: events(data.today.events || []) };
      this.replaceRecords(this.tasks, data.tasks || []);
      this.subtasks = new Map(Array.isArray(data.subtasks) ? data.subtasks : []);
      this.replaceRecords(this.projects, data.projects || []);
      this.replaceRecords(this.pages, (data.pages || []).filter(kept).map((p: Page) => this.unopened(p, PAGE_FIELDS)));
      this.replaceRecords(this.routines, data.routines || []);
      this.replaceRecords(this.focusSessions, data.focusSessions || []);
      this.replaceRecords(this.notifications, data.notifications || []);
      this.calendars = new Map(Array.isArray(data.calendars) ? data.calendars.map(([k, c]: [string, Calendar]) => [k, { ...c, days: days(c.days) }]) : []);
      this.adopted = new Map(Array.isArray(data.adopted) ? data.adopted : []);
      this.accounts = this.me?.accounts || [];
    } catch {
      this.writeCopy("snapshot", null);
    }
  }

  // The records copy is written a moment after a change (see snapshot), so
  // one kept from before a crash can lack writes the kept outbox holds. They
  // are made again, in order, so what is shown is what will be sent: an edit
  // on top of an older body would otherwise replace the lost one.
  private replayKept(entries: Entry[]) {
    for (const e of entries) {
      if (e.sealed) continue;
      if (e.kind === "page.create" && !this.pages.has(e.id)) {
        this.pages.set(e.id, { id: e.id, kind: e.page_kind ?? "page", title: e.title, body: e.body, parent_id: e.parent_id ?? null, tags: [], links: [], updated_at: new Date(e.at ?? Date.now()).toISOString() });
      } else if (e.kind === "page.update" && this.pages.has(e.id)) {
        this.pages.set(e.id, { ...this.pages.get(e.id)!, ...e.attrs });
      } else if (e.kind === "task.create" && e.attrs.parent_id == null && !this.tasks.has(e.id)) {
        this.tasks.set(e.id, { status: "inbox", position: 1e9, tags: [], ...e.attrs, id: e.id } as Task);
      } else if (e.kind === "task.update" && this.tasks.has(e.id)) {
        this.tasks.set(e.id, { ...this.tasks.get(e.id)!, ...e.attrs });
      }
    }
  }

  // A record restored with its text sealed: locked, with blank text, until
  // openSaved opens it.
  private unopened<T extends object>(record: T, fields: readonly string[]): T {
    const { sealed, ...rest } = record as T & { sealed?: SavedSeal };
    if (!sealed) return record;
    const blank = Object.fromEntries(fields.map((f) => [f, f === "title" ? "" : f === "record_refs" ? [] : undefined]));
    const placeholder = { ...rest, ...blank, locked: true } as unknown as T;
    this._unopened.set(placeholder, sealed);
    return placeholder;
  }

  // Opens the text the snapshot kept sealed, once this device has the
  // workspace's keys, and saves again: sealed, if the snapshot was plain.
  openSaved(): Promise<void> {
    this._opening ??= this.runOpenSaved().finally(() => { this._opening = null; });
    return this._opening;
  }

  private async runOpenSaved() {
    const generation = this._generation;
    const keys = keysFor(this);
    const account = this.accountId;
    // Writes kept sealed to the device key open without the workspace's keys.
    const ready = await keys.ready().then(() => true, () => false);
    if (this.stale(generation) || !account) return;
    const days = () => [...(this.today ? [{ events: this.today.events }] : []), ...[...this.calendars.values()].flatMap((c) => c.days)];
    const pages = [...this.pages.values()].filter((p) => this._unopened.has(p) && (ready || this._unopened.get(p)!.device));
    const events = ready ? [...new Set(days().flatMap((d) => d.events).filter((e) => this._unopened.has(e)))] : [];
    const entries = this.outbox.filter((e) => e.sealed && (ready || e.sealed.device));
    if (!ready && !entries.length) return;
    const sealed: [object, Sealable, SavedSeal][] = [
      ...pages.map((p): [object, Sealable, SavedSeal] => [p, "pages", this._unopened.get(p)!]),
      ...events.map((e): [object, Sealable, SavedSeal] => [e, "calendar_events", this._unopened.get(e)!]),
      ...entries.map((e): [object, Sealable, SavedSeal] => [e, e.kind.startsWith("page.") ? "pages" : "calendar_events", e.sealed!])
    ];
    const opened = await Promise.all(sealed.map(([, collection, form]) => (form.device && form.ephemeral_public_key
      ? keys.openHeld(account, collection, form.id, { device: form.device, ephemeral_public_key: form.ephemeral_public_key, ciphertext: form.ciphertext })
        .then((json) => JSON.parse(json) as Record<string, unknown>)
      : keys.open({ id: form.id, extension_id: CORE, collection, created_at: "", updated_at: "", ciphertext: form.ciphertext, key_version: form.key_version })
        .then((row) => row.data ?? null)
    ).catch(() => null)));
    if (this.stale(generation)) return;
    const openedEvents = new Map<object, CalendarEvent>();
    sealed.forEach(([record, , form], i) => {
      const text = opened[i];
      if (!text) return;
      this._unopened.delete(record);
      if (pages.includes(record as Page)) {
        const page = record as Page;
        if (this.pages.get(page.id) !== page) return;
        const { locked: _locked, body: _body, ...rest } = page;
        this.pages.set(page.id, { ...rest, title: String(text.title ?? ""), ...(form.loaded && { body: String(text.body ?? "") }) });
      } else if (entries.includes(record as Entry)) {
        joinEntry(record as Entry, text);
      } else {
        const { locked: _locked, ...rest } = record as CalendarEvent;
        openedEvents.set(record, { ...rest, ...text } as CalendarEvent);
      }
    });
    if (openedEvents.size) {
      const swap = (list: CalendarEvent[]) => list.map((e) => openedEvents.get(e) ?? e);
      if (this.today) this.today = { ...this.today, events: swap(this.today.events) };
      for (const calendar of this.calendars.values()) for (const day of calendar.days) day.events = swap(day.events);
    }
    this.changed();
    await this.snapshot();
  }

  // Empties the records. The workspace's copy on this device and its kept
  // outbox stay where they are.
  clearRecords() {
    this.attachments.clear();
    this.ai.clear();
    this.captureChat.clear();
    this.heldTags.clear();
    this.today = null;
    this.outbox = [];
    this._outboxKey = null;
    this._outboxText = null;
    this._outboxLoad = null;
    this.adopted.clear();
    this.subtasks.clear();
    this.calendars.clear();
    this._unopened = new Map();
    this._sealedEvents.clear();
    this._savedSeq = ++this._saveSeq;
    for (const map of [this.tasks, this.projects, this.pages, this.routines, this.focusSessions, this.notifications, this.notices] as Map<string, unknown>[]) map.clear();
    this._snapshot = null;
  }

  // Replaces a map with the server's list, keeping records that are still
  // waiting to be sent.
  private replaceRecords<T extends { id: string }>(map: Map<string, T>, records: T[]) {
    const waiting = new Map([...map].filter(([id]) => this.outbox.some((e) => (isCreate(e) ? madeIds(e).includes(id) : "id" in e && e.id === id))));
    map.clear();
    for (const record of records) if (!this.heldBack(record.id)) map.set(record.id, record);
    for (const [id, record] of waiting) map.set(id, record);
  }
}

// Resolves when `promise` settles or after `ms`, whichever comes first.
function within(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); });
  return Promise.race([promise.then(() => {}, () => {}), timeout]).finally(() => clearTimeout(timer));
}

// Whether a saved snapshot holds notes or events sealed, locked, or saved
// without text that failed to seal. Nothing else in it counts.
function copyKind(text: string): "sealed" | "plain" | null {
  try {
    const data = JSON.parse(text);
    const days = [...(data.today ? [data.today] : []), ...(data.calendars ?? []).flatMap(([, c]: [string, Calendar]) => c.days ?? [])];
    const records = [...(data.pages ?? []), ...days.flatMap((d: { events?: unknown[] }) => d.events ?? [])] as Record<string, unknown>[];
    return records.some((r) => r.sealed || r.locked || r.text_dropped) ? "sealed" : "plain";
  } catch {
    return null;
  }
}

// Adds an event to each day it overlaps, in start order; a repeating one
// once for each of its occurrences in the days.
function placeEvent(days: { date: string; events: CalendarEvent[] }[], event: CalendarEvent) {
  if (!days.length) return;
  const dates = days.map((d) => d.date).sort();
  for (const one of occurrencesIn(event, dates[0], dates[dates.length - 1])) {
    const start = new Date(one.starts_at).getTime();
    const end = new Date(one.ends_at).getTime();
    for (const day of days) {
      const [y, m, d] = day.date.split("-").map(Number);
      const dayStart = new Date(y, m - 1, d).getTime();
      const dayEnd = new Date(y, m - 1, d + 1).getTime();
      if (start < dayEnd && (end > dayStart || start >= dayStart)) {
        day.events = [...day.events, one].sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime());
      }
    }
  }
}

// A command of the desktop app's Rust side (src-tauri/src/session_token.rs,
// lib.rs).
async function keychain<T = void>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

function pick(record: object, fields: readonly string[]) {
  return Object.fromEntries(fields.filter((f) => f in record).map((f) => [f, (record as Record<string, unknown>)[f]]));
}

function withoutText<T extends object>(record: T, fields: readonly string[]) {
  const rest = { ...record } as Record<string, unknown>;
  for (const f of fields) delete rest[f];
  delete rest.locked;
  return rest;
}

// The text a queued write carries, which is kept sealed at rest while its
// collection is encrypted, and the entry without it. Null for a write
// with no text, or with text that is never encrypted.
function splitEntry(entry: Entry): { collection: Sealable; text: Record<string, unknown>; rest: object } | null {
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
function joinEntry(entry: Entry, text: Record<string, unknown>) {
  if (entry.kind === "page.create") Object.assign(entry, text);
  else if ("attrs" in entry) {
    entry.attrs = { ...entry.attrs, ...(text.attrs as object) };
    if (entry.kind === "page.update" && typeof text.base_body === "string") entry.base_body = text.base_body;
  }
  delete entry.sealed;
}

function byPosition(a: { position?: number; created_at?: string }, b: { position?: number; created_at?: string }) {
  const p = (a.position || 0) - (b.position || 0);
  return p !== 0 ? p : (a.created_at || "").localeCompare(b.created_at || "");
}

function byRecent(a: { updated_at?: string }, b: { updated_at?: string }) {
  return (b.updated_at || "").localeCompare(a.updated_at || "");
}

// Search's order, as views.rs `title_rank`: the title is the query, then
// starts with it, then holds it, then only the body matched.
function titleRank(title: string | null | undefined, q: string) {
  const t = (title || "").toLowerCase();
  if (t === q) return 0;
  if (t.startsWith(q)) return 1;
  if (t.includes(q)) return 2;
  return 3;
}

// Best match first, then open tasks before done ones, then newest first. A
// daily note in `days` (ids), on the date the query names, ranks as a title
// that starts with the query, as views.rs `page_rank`.
function byMatch(q: string, days: Set<string> = new Set()) {
  const rank = (x: { id?: string; title?: string }) => Math.min(titleRank(x.title, q), x.id && days.has(x.id) ? 1 : 3);
  return (a: { id?: string; title?: string; status?: string; updated_at?: string }, b: typeof a) =>
    rank(a) - rank(b) || Number(a.status === "done") - Number(b.status === "done") || byRecent(a, b);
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
function namesOf(page: Page) {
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

function byTreeOrder(a: Page, b: Page) {
  return KIND_ORDER[a.kind || "page"] - KIND_ORDER[b.kind || "page"]
    || (a.position ?? 0) - (b.position ?? 0)
    || a.title.localeCompare(b.title);
}

// The routine fields as the local record shows them until the server
// answers: `steps_attributes` becomes the steps list, keeping each known
// step's learned prediction.
function localRoutine(attrs: RoutineAttrs, known: RoutineStep[]): Partial<Routine> {
  const { steps_attributes: sent, ...rest } = attrs;
  if (!sent) return rest;
  const steps: RoutineStep[] = sent.filter((s) => !s._destroy).map((s, position) => {
    const was = known.find((k) => k.id != null && k.id === s.id);
    const estimated = s.estimated_seconds ?? was?.estimated_seconds ?? 300;
    const predicted = was && was.estimated_seconds === estimated ? was.predicted_seconds : estimated;
    return {
      ...(s.id !== undefined && { id: s.id }), name: s.name ?? was?.name ?? "", icon: s.icon ?? was?.icon ?? null, estimated_seconds: estimated, optional: s.optional ?? was?.optional ?? false,
      position, ...(predicted !== undefined && { predicted_seconds: predicted })
    };
  });
  return { ...rest, steps, predicted_seconds: steps.reduce((sum, s) => sum + (s.predicted_seconds || 0), 0) };
}
