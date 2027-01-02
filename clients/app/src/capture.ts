import { isLocal, type Store } from "./store";
import { ApiError, staysQueued, Superseded, type TakenEntry } from "./api";
import { dayOf } from "./zone";
import { taskLinesOf, trimEntry } from "./quick_parse";
import type { ReplyDraft } from "./unsent_replies";
import type { AiBlock, AiRun, JournalSource, SuggestionDecision, Task } from "./types";
import { entryAnchor, entryAt, entryText, journalAuthor, journalEntries, journalEntry, stampLength, stampShared, withEntryReplaced, withJournalEntry, withoutJournalEntry } from "./journal";
import { entryLinks, LINK_LINE, linkEntry } from "./journal_links";
import { addedTasks, errorText, notice, NOTHING, Partly, taskEditedSince } from "./notify";
import { localId } from "./store/shared";
import { parseCoreRef } from "./references";
import { embedMarkdown, replaceLink, withFileBack, withFileLine, type Upload } from "./attachments";
import { CORE, keysFor } from "./collection_keys";
import { NO_PAGE_KEY } from "./sealing";
import { RUN_POLL_MS } from "./ai_session";
import type { SweepItem } from "./sweep";
import { openTwin } from "./task_twin";
import { recordDecision, removeDecisions } from "./suggest_decisions";
import { agreedSave, captureAiAgreed, countDismissal, countSuggestion, dropAutonomy, notesSealed, providerEndpoint, saveCaptureAiHost, savedAutonomy, uncountSkip, type AiEndpoint } from "./suggest_setting";
import { fileAsNote, fileEntry, unfile, type Filed, type FiledEntry, type FilingBlock } from "./filing";
import type { Filing } from "./saved";

// Loaded when the chat opens: it reaches the note editor's suggestion code,
// which the store's other users don't need.
const sweeper = () => import("./sweep");
const habits = () => import("./folder_habits");

// A task the sweep found; `added` is the task made from it, until undone.
export interface SweepFound extends SweepItem { added: string | null }

// An entry the AI would file, held while filing is set to Suggest; `filed`
// once filed from the sweep, until undone.
export interface FileFound { key: string; block: FilingBlock; entry: FiledEntry; filed: Filed | null; day: string | null }

// The server counts them too (agent.rs checkbox_lines), tested against checkbox_lines.json.
export const taskLines = (text: string) => taskLinesOf(text).map((line) => line.text);

// The tasks made from a message's checkbox lines, one for each of `lines`.
interface QuickAdded { message: CaptureMessage; ids: string[]; lines: string[] }

type JournalBlock = Extract<AiBlock, { type: "journal" }>;
type WorkflowBlock = Extract<AiBlock, { type: "workflow" }>;

// The note an entry sent at `at` goes to in place of the daily note: the
// one note linked from the one timed event of today on at that moment,
// not a task's block. None linked, two meetings at once, or a note this
// device doesn't have leave the daily note.
export function meetingNote(store: Store, at: Date): string | null {
  const now = at.getTime();
  const on = (store.today?.events ?? []).filter((e) => !e.all_day && !e.task_id && !e.locked && Date.parse(e.starts_at) <= now && now < Date.parse(e.ends_at));
  if (on.length !== 1) return null;
  const notes = (on[0].record_refs ?? []).flatMap((ref) => {
    const core = parseCoreRef(ref);
    const page = core?.kind === "note" ? store.pages.get(core.id) : undefined;
    return page && !page.archived_at && !page.locked ? [page.id] : [];
  });
  return notes.length === 1 ? notes[0] : null;
}

export interface CaptureMessage {
  id: string;
  text: string;
  chip: boolean;
  // The daily note and the text written into it for this message, until
  // undone. Null when the note could not be written.
  pageId: string | null;
  written: string | null;
  // Taken out of the note because the AI read it as a request, not an
  // entry, until the user keeps it.
  leftOut: boolean;
  // When it was written. Before now for one from the phone's capture box.
  sent: Date;
  // Written in the phone's capture box while the app was closed (takeIn).
  phone?: true;
  run: AiRun | null;
  // Handled without the AI: it was off, offline, or not allowed to read
  // an encrypted workspace's journal.
  plain: boolean;
  // Tasks added without the AI.
  tasks: number;
  // The tasks made from checkbox lines before the AI run, one for each line,
  // deleted ones too.
  quick: string[];
  error: string | null;
  // The date of the daily note it goes to, from when it was sent.
  day: string | null;
  // The note of the meeting it was sent during, which it goes to in place
  // of the daily note (meetingNote).
  meeting?: string | null;
  // Why it could not be written to the daily note. It is then kept on this
  // device until Try again writes it or it is discarded.
  failed: string | null;
  // It failed for a reason that trying again later doesn't change.
  refused?: boolean;
  // Try again is writing it to the note.
  retrying?: boolean;
  // It was given up before its checkbox lines were made tasks, so Try again
  // makes them.
  unmade?: true | undefined;
  // Where the AI filed the entry besides the daily note, until undone.
  filed?: Filed | null;
  // The links the AI put on the entry's words, until undone: the names of
  // their records, and the entry before.
  linked?: { names: string[]; typed: string } | null;
  // Where its web addresses were filed, until undone.
  saved?: { names: string[] } | null;
  // What the AI reads in place of `text`, which holds links; with no caption
  // the AI doesn't run.
  prompt?: string;
  // How many links to files and web pages the text starts with, one to a line.
  links?: number;
  // Some of its text came from another app, so the person starts a workflow
  // that it asks for.
  shared?: true;
  // The task "Make it a task" made, whose notes link the files too.
  madeTasks?: string[];
  // Failed and left off the kept list, which holds the newest KEPT_MAX: it
  // is lost when this tab closes.
  unkept?: boolean | undefined;
  // The workflow it asked to run.
  workflow?: AskedWorkflow;
  // The run in which the server read it, when this app writes it.
  readBy?: string;
  // The run it replies to, whose conversation it goes on with.
  to?: Pick<AiRun, "id" | "conversation_id">;
  // The id that this reply is sent with (AiContext.sent_id).
  sentId?: string | undefined;
}

export const UNREAD = "The AI couldn't read your answer. Try again.";

// Whether a message of `all` answers the question that the run of `m` asked: a
// reply to it, or the next entry in its conversation.
export const isAnswered = (all: CaptureMessage[], m: CaptureMessage) => all.some((o, i) => {
  if (o.run ? o.run.status === "failed" : o.failed || o.plain || o.error || o.workflow) return false;
  if (o.to) return o.to.id === m.run!.id;
  return i > all.indexOf(m) && (!o.run || o.run.conversation_id === m.run!.conversation_id);
});

// Text from the phone's capture box (android_capture.ts). `again`: the page
// got it before and may have written it, but never said so. `sent`: the phone
// may have sent it to the server, which then wrote it. `links` and
// `shared`: as in CaptureMessage.
export interface PhoneEntry { id: string; written_at: number; text: string; again: boolean; sent?: true; links?: number; shared?: true }

// A web address sent as a link, and its line in the entry (saved_address.ts).
export interface SentAddress { url: string; line: string }

const FILE_LINK = /^\s*!?\[\[[^\]]+\]\]\s*$/;
const isLinkLine = (line = "") => FILE_LINK.test(line) || LINK_LINE.test(line);
// `text` in two: its first `links` lines, as far as they still are links, and
// the words after them.
function splitLinks(text: string, links = 0) {
  const lines = text.split("\n");
  let from = 0;
  while (from < links && isLinkLine(lines[from])) from++;
  return { files: lines.slice(0, from), words: lines.slice(from).join("\n").trim() };
}

export function changeTaskNotes(store: Store, ids: readonly string[], change: (notes: string) => string) {
  for (const id of ids) {
    const task = store.tasks.get(store.serverId(id));
    const notes = task?.notes ?? "";
    const next = change(notes);
    if (task && next !== notes) void store.updateTask(task.id, { notes: next });
  }
}

// `id` and `name` are the workflow's; `runId` names its run, so a start sent
// twice makes one run. "ask" waits for the person to press Run, with `error`
// when a start was refused; "queued" starts by itself, on the server or on a
// device of the person's; "stopped" was queued. `run`: the started run as last
// read (asked_run.ts).
export interface AskedWorkflow { id: string; name: string; runId: string; state: "ask" | "queued" | "starting" | "started" | "stopped"; error?: string; run?: AiRun }
const askedIn = (run: AiRun) => run.blocks?.find((b): b is WorkflowBlock => b.type === "workflow");

// Where the messages not written to the daily note are kept (Store.keptKey),
// and the id they are sealed under while notes are encrypted.
export const KEPT = "capture_unwritten";
export const KEPT_ID = "capture-unwritten";
// The kept list holds at most this many messages, the oldest dropped
// first, and remembers this many ids written or discarded since, so a tab
// that still holds one does not keep it again.
const KEPT_MAX = 200;
const REMOVED_MAX = 500;
// The `failed` text of a message that could not be written for want of the
// server; the tray shows it after "Not in today's note: ".
const WAITING = "it goes in once the server can be reached.";

// Kept only until the server can be reached: pending, not failed.
export function waitsForServer(message: CaptureMessage) {
  return message.failed === WAITING;
}
interface Kept { id: string; text: string; sent: string; day: string | null; failed: string; unmade?: true | undefined }
interface KeptList { captures: Kept[]; removed: string[]; plain: boolean }
// Where the entries held while filing is set to Suggest are kept, sealed
// under this id while notes are encrypted. Only today's are kept.
const TO_FILE = "capture_to_file";
const TO_FILE_ID = "capture-to-file";
const TO_FILE_MAX = 100;
type ToFileList = { items: FileFound[]; removed: string[] };
// Where the entries from the phone that the AI still has to read are kept: by
// their place in the notes and not their words, so in plain text. `running`
// holds those it is reading, until what it found is saved. `asked` holds the
// message ids it was asked about, so none is asked about twice.
export const TO_RUN = "capture_to_run";
// Where the saved pages that this device still has to read are kept (saved.ts).
export const TO_READ = "saved_to_read";
const ASKED_MAX = 500;
// The server refuses a longer prompt (runs.rs PROMPT_LIMIT).
const PROMPT_MAX = 8000;
interface EntryPlace { pageId: string; anchor: string }
interface FromPhone { links?: number | undefined; shared?: true | undefined }
// `quick`: the tasks made from its checkbox lines, as in CaptureMessage.
interface ToRun extends EntryPlace, FromPhone { id: string; sent: string; length: number; quick?: string[] }
// `run` is the AI run's id. `filed`: its links are saved and its filing began.
// `server`: the server started the run, so it also decides whether a request
// stays in the note, and starts the workflow asked for. A request that the app
// never wrote has no `pageId` and `anchor`.
interface Running extends ToRun { run: string; quick: string[]; filed?: true; server?: true }
// What an earlier `settle` of the same run, or the server, did.
interface SettledBefore { noted?: boolean; filed?: boolean; server?: boolean }
interface ToRunList { waiting: ToRun[]; running: Running[]; asked: string[] }
// The AI runs of messages that may ask for a workflow, kept until the run has
// ended without one or the workflow has ended, so a restart loses no
// request. Ids only, so in plain text. Offered again on `day` only. `leftOut`:
// the server took the entry, written at `sent`, out of its note, so it stays
// listed until the person puts it back. `started`: the workflow that runs as
// `runId`, whose line comes back while it does.
const TO_START = "capture_to_start";
interface ToStart { id: string; run: string; runId: string; day: string; leftOut?: { sent: string; meeting: string | null }; started?: string }

const idsOn = (list: ToRunList) => new Set([...list.asked, ...[...list.waiting, ...list.running].map((w) => w.id)]);

// The part of a message's id that the server knows it by.
export const uuidOf = (message: Pick<CaptureMessage, "id">) => message.id.replace(/^c-/, "");

// Starts the workflow `id` as the run `runId`, once however often it is sent,
// and answers that run and the workflow it is of. The run is a newer entry's when
// that took this one's place. Null when the workspace changed.
export async function startAsked(store: Store, id: string, runId: string) {
  const generation = store.generation;
  const { startRunOnce } = await import("./device_workflows");
  const workflows = await store.api.workflows();
  if (store.stale(generation)) return null;
  const workflow = workflows.find((w) => w.id === id);
  if (!workflow) throw new Error("That workflow was deleted.");
  const { run_id, workflow_id } = await startRunOnce(store, workflow, runId);
  if (store.stale(generation)) return null;
  // A window that read the message first may have started another one.
  const started = workflows.find((w) => w.id === workflow_id) ?? workflow;
  void import("./needs").then((m) => m.dropToStart(run_id));
  void import("./background_notices").then((m) => m.noticeWhenDone(store, started, run_id));
  return { id: started.id, name: started.name, runId: run_id };
}

function toRunItem({ id, sent, text, links, shared, quick }: CaptureMessage, { pageId, anchor }: EntryPlace): ToRun {
  return { id, sent: sent.toISOString(), pageId, anchor, length: entryText(text).length, links, shared, quick };
}

// Says why `unfile` took nothing back: Recipes isn't running, or the block
// added to a note was edited since.
function notUnfiled(store: Store, filed: Filed, verb: "remove" | "move", openNote?: (pageId: string) => void) {
  if (filed.recipe) {
    notice({ kind: "failed", text: `Couldn't ${verb} the recipe while Recipes is off.` });
    return;
  }
  const pageId = store.serverId(filed.pageId!);
  notice({ kind: "failed", text: `Couldn't ${verb} it because it was edited.`, action: openNote && { label: "Open note", run: () => openNote(pageId) } });
}

// Runs `work` while no other tab of this browser writes `key`.
export function underLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  return locks ? locks.request(`aquamarine:${key}`, work) : work();
}

// Undoes every filing that can be undone, and then throws the first reason one
// couldn't.
export async function undoAll(filings: (Filing | null)[]) {
  const reasons: unknown[] = [];
  for (const filing of filings) await filing?.undo().catch((e: unknown) => { reasons.push(e); });
  if (reasons.length) throw reasons[0];
}

const failed = (e: unknown) => { if (!(e instanceof Superseded)) notice({ kind: "failed", text: errorText(e) }); };

// The runs that read today's entries, so that each entry goes on with its
// conversation after a reload. Ids only, as the entries can be encrypted.
interface EntryRun { page: string; anchor: string; run: string; conversation: string; day: string }
const ENTRY_RUNS = "capture_entry_runs";

// The capture chat: the user writes about their day. Each message goes into
// today's daily note word for word, on this device, so it works with
// encrypted notes and offline. With the AI on, it then reads the message
// and saves events, tasks and people as it goes, each with Undo.
export class CaptureChat {
  // Copies for showing; `live` holds the ones the work changes.
  messages: CaptureMessage[] = [];
  private live = new Map<string, CaptureMessage>();
  // Today's entries that were read before this page loaded, each with the
  // replies after it. An entry has its note and stamp and no words.
  restored: (CaptureMessage & { anchor?: string })[] = [];
  // Replies the person opened (true) or closed (false) under their
  // entries, by message id, for this session.
  readonly folds = new Map<string, boolean>();
  // The replies typed in Today's box, and the run whose reply it is turned to
  // (unsent_replies.ts).
  replies: ReplyDraft[] = [];
  replyOpen: string | null = null;
  restoringReplies: Promise<void> | null = null;
  keepingReplies = false;
  private conversation: string | undefined;
  // The day the conversation started.
  private conversationDay: string | null = null;

  // The tasks the end-of-day sweep found and the day it looked through.
  found: SweepFound[] = [];
  foundDay: string | null = null;
  // Entries held unfiled while filing is set to Suggest, for the sweep.
  toFile: FileFound[] = [];
  // Messages whose filing was counted as kept, undone or moved.
  private filingCounted = new Map<string, "kept" | "undone">();
  private sweeping: string | null = null;

  // The AI host to ask about, in a workspace whose notes are encrypted,
  // before it reads what is written here. Null when there is nothing to ask.
  // The question and a "Not now" last until the agreed hosts change, in this
  // tab or another.
  get consent(): AiEndpoint | null {
    const save = agreedSave("entries");
    return this.question?.save === save ? this.question.endpoint : null;
  }
  private question: { endpoint: AiEndpoint; save: number } | null = null;
  private declinedAt: number | null = null;

  constructor(private store: Store) {}

  allowAi() {
    if (this.consent) saveCaptureAiHost(this.store, this.consent);
    this.question = null;
    this.store.changed();
  }

  // Asked from elsewhere, such as an AI card about an encrypted record,
  // even after "Not now".
  askAi(endpoint: AiEndpoint) {
    this.question = { endpoint, save: agreedSave("entries") };
    this.store.changed();
  }

  // Asked again in the next session.
  declineAi() {
    this.question = null;
    this.declinedAt = agreedSave("entries");
    this.store.changed();
  }

  // What a run's context names as agreed to; null when the AI may not read the
  // message. `ask` false: without the person's answer it says no and doesn't
  // ask, and it throws when the server can't tell.
  async mayRun(ask: boolean): Promise<{ agreed_host?: string } | null> {
    if (!(await notesSealed(this.store))) return {};
    let endpoint: AiEndpoint | null;
    try {
      endpoint = providerEndpoint(await this.store.api.aiSettings());
    } catch (e) {
      if (!ask) throw e;
      return null;
    }
    if (!endpoint) return null;
    if (captureAiAgreed(this.store, endpoint)) return { agreed_host: endpoint.host };
    if (ask && this.declinedAt !== agreedSave("entries")) this.askAi(endpoint);
    return null;
  }

  get busy() { return this.messages.some((m) => m.run?.status === "running"); }

  clear() {
    this.messages = [];
    this.live.clear();
    this.restored = [];
    this.restoredEntries = null;
    this.entriesWait = false;
    this.replies = [];
    this.replyOpen = null;
    this.restoringReplies = null;
    this.keepingReplies = false;
    this.starts.clear();
    this.unread.clear();
    this.checked.clear();
    this.conversation = undefined;
    this.conversationDay = null;
    this.found = [];
    this.foundDay = null;
    this.toFile = [];
    this.toFileGone.clear();
    this.filingCounted.clear();
    this.sweeping = null;
    this.sweptTo = null;
    this.question = null;
    this.declinedAt = null;
    this.restoring = null;
    this.restoredToStart = null;
    this.notKept = false;
    this.keepIds.clear();
    this.removed.clear();
    this.writing.clear();
    this.writes.clear();
    this.unhandled.clear();
    this.making.clear();
    this.lastWrite = Promise.resolve();
    this.abandoned.clear();
    this.files.clear();
    this.addresses.clear();
    this.savings.clear();
    this.onDisk.clear();
    this.runningWaiting = false;
    this.phoneTasks = [];
    this.quickEdited.clear();
    this.tookLine.clear();
    this.channel?.close();
    this.channel = null;
    this.channelKey = null;
  }

  // True while a message not written to the note is not yet kept on this
  // device, or could not be (notes encrypted and no key here), so closing warns.
  get unkept() { return this.notKept || this.keepsPending; }
  get keepsPending() { return this.keepsRunning > 0 || this.writing.size > 0 || this.making.size > 0; }
  // Settles once the note writes under way have finished, the checkbox lines
  // being read are tasks and the kept list has every change made so far.
  get settled(): Promise<unknown> { return Promise.all([...this.writes.values(), ...[...this.making.values()].map((m) => m.done)]).then(() => this.keeping); }
  // This window's messages that are neither in a note nor on the kept list.
  get onlyHere() { return [...this.live.values()].filter((m) => m.failed && !this.onDisk.has(this.keepId(m))).map((m) => m.id); }
  private notKept = false;
  private keepsRunning = 0;
  private restoring: { generation: number; done: Promise<void> } | null = null;
  // Settles once the kept list has every change made so far (Store waits
  // for it before a switch, sign-out or close).
  keeping: Promise<unknown> = Promise.resolve();
  // The id a message is kept under. A message written or discarded is
  // recorded as removed under it; kept again (Undo, or a failed Try again),
  // it gets a new one.
  private keepIds = new Map<string, string>();
  // Ids this session removed from the kept list.
  private removed = new Set<string>();
  // Messages being written to the note. One Try again is writing is off
  // the kept list meanwhile.
  private writing = new Set<string>();
  private writes = new Map<string, Promise<void>>();
  // Messages sent whose checkbox lines are not read yet, by id.
  private unhandled = new Set<string>();
  private lastWrite: Promise<unknown> = Promise.resolve();
  // Messages whose checkbox lines are not tasks yet, and their entries. Not
  // the phone's, which stay listed until they are.
  private making = new Map<CaptureMessage, { from?: JournalSource | undefined; done: Promise<void> }>();
  // Writes given up before a switch or sign-out: they write nothing.
  private abandoned = new Set<string>();
  // The uploads sent with each message, also once they have ended.
  private files = new Map<string, readonly Upload[]>();
  // Ids on the kept list as last read or written.
  private onDisk = new Set<string>();
  // Held entries this session dismissed, or filed and then undid.
  private toFileGone = new Set<string>();
  private toFileSaving: Promise<unknown> = Promise.resolve();
  private keepId(message: CaptureMessage) { return this.keepIds.get(message.id) ?? message.id; }
  private unkeep(message: CaptureMessage) {
    this.removed.add(this.keepId(message));
    this.keepIds.set(message.id, `k-${crypto.randomUUID()}`);
  }

  // Reads back, once per workspace, the messages that were not written to
  // the daily note before the app last closed. A list kept in plain text
  // before notes were encrypted is kept again, sealed.
  restore(): Promise<void> {
    const store = this.store;
    const key = store.keptKey(KEPT);
    if (key == null) return Promise.resolve();
    if (this.restoring?.generation === store.generation) return this.restoring.done;
    const generation = store.generation;
    this.listen(key);
    const done = (async () => {
      let kept: KeptList;
      try {
        kept = await this.readKept(key);
      } catch {
        // persist reads the list again and keeps nothing while it can't.
        return;
      }
      if (store.stale(generation) || !kept.captures.length) return;
      for (const k of kept.captures) this.onDisk.add(k.id);
      const known = new Set(this.live.keys());
      const back = kept.captures.filter((k) => !known.has(k.id)).map((k): CaptureMessage => ({
        id: k.id, text: k.text, chip: false, pageId: null, written: null, leftOut: false, sent: new Date(k.sent), run: null,
        plain: false, tasks: 0, quick: [], error: null, day: k.day, failed: k.failed, unmade: k.unmade
      }));
      for (const m of back) this.live.set(m.id, m);
      this.messages = [...back.map((m) => ({ ...m })), ...this.messages];
      store.changed();
      if (kept.plain && (await notesSealed(store).catch(() => true)) && !store.stale(generation)) void this.persist();
    })();
    this.restoring = { generation, done };
    return done;
  }

  // Messages written or discarded in another tab leave this one.
  private dropRemoved(removed: Set<string>) {
    const gone = [...this.live.values()].filter((m) => m.failed && !this.writing.has(m.id) && removed.has(this.keepId(m)));
    for (const m of gone) this.live.delete(m.id);
    if (!gone.length) return;
    this.messages = this.messages.filter((m) => this.live.has(m.id) || !m.failed);
    this.store.changed();
  }

  // Another tab changed the kept list: what it wrote or discarded leaves
  // this tab too. Only read here, so the tabs don't answer each other.
  private listen(key: string) {
    if (this.channelKey === key || typeof BroadcastChannel === "undefined") return;
    this.channel?.close();
    this.channelKey = key;
    this.channel = new BroadcastChannel(`aquamarine:${key}`);
    const generation = this.store.generation;
    this.channel.onmessage = () => {
      void underLock(key, () => this.readKept(key)).then((stored) => {
        if (this.store.stale(generation)) return;
        const removed = new Set(stored.removed);
        this.dropRemoved(removed);
        // The other tab's list may have left one of this tab's out at the cap.
        const before = this.onDisk;
        this.onDisk = new Set(stored.captures.map((k) => k.id));
        const cut = [...this.live.values()].filter((m) => before.has(this.keepId(m)) && !this.onDisk.has(this.keepId(m)) && !removed.has(this.keepId(m)));
        if (this.markUnkept(cut, true)) this.notKept = true;
      }, () => {});
    };
  }

  // Marks the messages past the kept list's cap, or clears the mark. Answers
  // whether any is marked.
  private markUnkept(messages: CaptureMessage[], unkept: boolean) {
    for (const m of messages) {
      if (!!m.unkept === unkept) continue;
      m.unkept = unkept || undefined;
      this.update(m);
    }
    return unkept && messages.length > 0;
  }
  private channel: BroadcastChannel | null = null;
  private channelKey: string | null = null;

  private async readToFile(key: string): Promise<ToFileList> {
    const text = await this.store.readKept(key);
    type Saved = Partial<ToFileList> & { sealed?: { ciphertext: string; key_version: number } };
    const saved = text ? JSON.parse(text) as Saved : null;
    if (!saved?.sealed) return { items: saved?.items ?? [], removed: saved?.removed ?? [] };
    const keys = keysFor(this.store);
    await keys.ready();
    const at = new Date().toISOString();
    const [row] = await keys.openAll([{ id: TO_FILE_ID, extension_id: CORE, collection: "pages", created_at: at, updated_at: at, ...saved.sealed }]);
    if (!row.data) throw new Error("The entries to file couldn't be opened.");
    return { items: (row.data.items as FileFound[] | undefined) ?? [], removed: (row.data.removed as string[] | undefined) ?? [] };
  }

  // Held entries from today's journal; with the day not known yet, all of them.
  private ofToday(items: FileFound[]) {
    const today = this.store.today?.date;
    return today ? items.filter((f) => f.day === today) : items;
  }

  // Reads back the entries held for filing before the app last closed.
  async restoreToFile() {
    const generation = this.store.generation;
    const key = this.store.keptKey(TO_FILE);
    if (key == null) return;
    let list: ToFileList;
    try {
      list = await this.readToFile(key);
    } catch {
      return;
    }
    if (this.store.stale(generation)) return;
    const skip = new Set([...list.removed, ...this.toFileGone, ...this.toFile.map((f) => f.key)]);
    const back = this.ofToday(list.items).filter((f) => !skip.has(f.key));
    if (!back.length) return;
    this.toFile = [...back, ...this.toFile];
    this.store.changed();
  }

  // Keeps the held entries on this device, sealed while notes are encrypted,
  // merged under a lock with another tab's. A list that can't be read is
  // left as it is.
  // `back`: the key of one dismissed before that is held again.
  private keepToFile(back?: string) {
    const store = this.store;
    const generation = store.generation;
    const key = store.keptKey(TO_FILE);
    if (key == null) return;
    this.toFileSaving = this.toFileSaving.then(() => underLock(key, async () => {
      const stored = await this.readToFile(key);
      const sealed = await notesSealed(store).catch(() => true);
      if (store.stale(generation)) return;
      const removed = new Set([...stored.removed.filter((k) => k !== back), ...this.toFileGone]);
      const mine = new Set(this.toFile.map((f) => f.key));
      const items = this.ofToday([...stored.items.filter((f) => !removed.has(f.key) && !mine.has(f.key)), ...this.toFile]).slice(-TO_FILE_MAX);
      const list: ToFileList = { items, removed: [...removed].slice(-REMOVED_MAX) };
      let text: string | null = null;
      if (items.length || list.removed.length) {
        text = sealed ? JSON.stringify({ sealed: await keysFor(store).seal(CORE, "pages", TO_FILE_ID, list) }) : JSON.stringify(list);
      }
      if (store.stale(generation)) return;
      await store.writeKept(key, text);
    })).catch(() => {});
  }

  private async readKept(key: string): Promise<KeptList> {
    const text = await this.store.readKept(key);
    type Saved = { captures?: Kept[]; removed?: string[]; sealed?: { ciphertext: string; key_version: number } };
    const saved = text ? JSON.parse(text) as Saved : null;
    if (!saved?.sealed) return { captures: saved?.captures ?? [], removed: saved?.removed ?? [], plain: !!saved?.captures?.length };
    const keys = keysFor(this.store);
    await keys.ready();
    const at = new Date().toISOString();
    const [row] = await keys.openAll([{ id: KEPT_ID, extension_id: CORE, collection: "pages", created_at: at, updated_at: at, ...saved.sealed }]);
    if (!row.data) throw new Error("The kept messages couldn't be opened.");
    return { captures: (row.data.captures as Kept[] | undefined) ?? [], removed: (row.data.removed as string[] | undefined) ?? [], plain: false };
  }

  // Keeps the messages not in the daily note on this device, sealed while
  // notes are encrypted. With no key to seal them they stay in memory only.
  // The list is read and merged under a lock, so another tab's messages
  // stay and one it wrote or discarded is not kept again. The key and the
  // workspace are fixed here: after a switch nothing is written.
  // Answers whether the list was written. `claim`: the message Try again
  // takes off the list, under the lock; when another tab already wrote or
  // discarded it, `taken` runs and nothing is written.
  private persist(claim?: { message: CaptureMessage; taken: () => void }): Promise<boolean> {
    const store = this.store;
    const generation = store.generation;
    const key = store.keptKey(KEPT);
    // Some of this tab's messages are past the cap.
    let full = false;
    this.keepsRunning++;
    const run = this.keeping.then(async () => {
      if (key == null) throw new Error("Couldn't keep this on the device.");
      await this.restore();
      if (store.stale(generation)) return false;
      // Plain only when the keys say this workspace's notes are not encrypted.
      const sealed = await notesSealed(store).catch(() => true);
      if (store.stale(generation)) return false;
      return underLock(key, async () => {
        const stored = await this.readKept(key);
        if (store.stale(generation)) return false;
        if (claim) {
          if (stored.removed.includes(this.keepId(claim.message))) {
            claim.taken();
            return false;
          }
          this.unkeep(claim.message);
        }
        const removed = new Set([...stored.removed, ...this.removed]);
        this.dropRemoved(removed);
        const ours: Kept[] = [...this.live.values()].filter((m) => m.failed && !this.writing.has(m.id))
          .map((m) => ({ id: this.keepId(m), text: m.text, sent: m.sent.toISOString(), day: m.day, failed: m.failed!, unmade: m.unmade }));
        const mine = new Set(ours.map((k) => k.id));
        const captures = [...stored.captures.filter((k) => !removed.has(k.id) && !mine.has(k.id)), ...ours]
          .sort((a, b) => a.sent.localeCompare(b.sent)).slice(-KEPT_MAX);
        const list = { captures, removed: [...removed].slice(-REMOVED_MAX) };
        let text: string | null = null;
        if (captures.length || list.removed.length) {
          const saved_at = Date.now();
          if (sealed) {
            const { ciphertext, key_version } = await keysFor(store).seal(CORE, "pages", KEPT_ID, list);
            // The count is plain so a drop after losing access can say how
            // many went without the key.
            text = JSON.stringify({ saved_at, count: captures.length, sealed: { ciphertext, key_version } });
          } else {
            text = JSON.stringify({ saved_at, ...list });
          }
        }
        if (store.stale(generation)) return false;
        await store.writeKept(key, text);
        this.onDisk = new Set(captures.map((k) => k.id));
        this.channel?.postMessage("changed");
        const ourMessages = [...this.live.values()].filter((m) => mine.has(this.keepId(m)));
        this.markUnkept(ourMessages.filter((m) => this.onDisk.has(this.keepId(m))), false);
        full = this.markUnkept(ourMessages.filter((m) => !this.onDisk.has(this.keepId(m))), true);
        return true;
      });
    }).then((written) => {
      if (written && !store.stale(generation)) this.notKept = full;
      return written;
    }, () => {
      if (!store.stale(generation)) this.notKept = true;
      return false;
    }).finally(() => {
      this.keepsRunning--;
      store.changed();
    });
    this.keeping = run;
    return run;
  }

  // After a sync that reached the server: the messages kept for want of it,
  // this tab's and those read back from the kept list, are written now,
  // whichever screen is open. The phone's entries the AI has not read go on.
  async retryWaiting() {
    const generation = this.store.generation;
    await this.restore();
    if (this.store.stale(generation)) return;
    for (const m of [...this.live.values()]) if (waitsForServer(m) && !m.retrying) void this.retry(m.id);
    this.runWaiting();
    void this.restoreToStart();
    void this.refreshAsked();
    if (this.entriesWait) void this.restoreEntries();
    if (this.replies.some((d) => d.back.some((b) => !b.asked))) void import("./unsent_replies").then((m) => m.askAgain(this.store)).catch(() => {});
    void this.readSaved().catch(() => {});
    await this.queue;
  }

  private async readSaved() {
    const { store } = this;
    const key = store.keptKey(TO_READ);
    if (key != null && await store.readKept(key)) await (await import("./saved")).readWaiting(store);
  }

  // Writes a message that could not be written to the daily note again. One
  // on the kept list leaves it first, so a keep that fails after the note is
  // written can't bring it back after a reload; failing again, it is kept
  // again.
  retry(id: string) {
    const message = this.live.get(id);
    if (!message?.failed || message.retrying) return this.queue;
    const generation = this.store.generation;
    message.retrying = true;
    this.update(message);
    const next = async () => {
      try {
        // Discarded while it waited.
        if (this.store.stale(generation) || this.live.get(id) !== message || !message.failed) return;
        this.writing.add(id);
        let taken = false;
        if (!this.onDisk.has(this.keepId(message))) this.unkeep(message);
        else if (!(await this.persist({ message, taken: () => { taken = true; } }))) {
          if (this.store.stale(generation)) return;
          // Another tab wrote or discarded it: it leaves this tab too.
          if (taken) {
            this.live.delete(id);
            this.messages = this.messages.filter((m) => m.id !== id);
            return;
          }
          message.failed = "The copy kept on this device couldn't be updated.";
          return;
        }
        if (!this.store.stale(generation)) await this.journal(message, generation);
        if (message.unmade && message.written) await this.makeLeft(message, generation).catch(failed);
      } finally {
        this.writing.delete(id);
        message.retrying = false;
        if (!this.store.stale(generation)) this.update(message);
      }
    };
    this.queue = this.queue.then(next, next);
    return this.queue;
  }

  // Drops a message that could not be written to the daily note, with Undo.
  // A queued Try again then writes nothing; one already writing goes on.
  discard(id: string) {
    const message = this.live.get(id);
    if (!message?.failed || this.writing.has(id)) return;
    const { attachments, generation } = this.store;
    this.drop(message);
    this.unkeep(message);
    void this.persist();
    const stopped = attachments.stop(this.filesOf(message));
    const unsaved = this.unsave(id).catch(failed);
    notice({ text: "Entry discarded", undo: { run: async () => {
      await unsaved;
      if (this.store.stale(generation) || this.live.has(id)) return;
      for (const upload of stopped) {
        const link = embedMarkdown(upload.name);
        message.text = replaceLink(message.text, link, attachments.restart(upload));
      }
      this.show(message);
      this.saveLinks(message);
      return this.persist();
    } } });
  }

  private drop(message: CaptureMessage) {
    this.live.delete(message.id);
    this.messages = this.messages.filter((m) => m.id !== message.id);
    this.store.changed();
  }

  // Run when the chat opens, from the hour the workspace chose, or the next
  // morning for the day before: looks through the entries after the last
  // one swept. That entry is saved for every device once nothing found is
  // left to add or dismiss, so a reload before then finds the same tasks.
  async sweep() {
    const store = this.store;
    const today = store.today?.date;
    if (!today || !store.aiEnabled || store.offline) return;
    const { journalSweep, sweepDay } = await sweeper();
    const from = sweepDay(new Date(), today, store.pref("journal_sweep"), store.pref("journal_swept_on"), store.pref("timezone") || undefined);
    if (!from || (this.foundDay === from.day && this.found.some((f) => !f.added))) return;
    const attempt = `${from.day} ${from.after}`;
    if (this.sweeping === attempt) return;
    this.sweeping = attempt;
    const generation = store.generation;
    let swept: Awaited<ReturnType<typeof journalSweep>>;
    try {
      swept = await journalSweep(store, from.day, from.after);
    } catch {
      // Tried again the next time the chat opens in a new session.
      return;
    }
    if (!swept || store.stale(generation)) return;
    this.sweeping = null;
    this.found = swept.items.map((item) => ({ ...item, added: null }));
    this.foundDay = from.day;
    this.sweptTo = swept.through && `${from.day} ${swept.through}`;
    store.changed();
    await this.settleFound();
  }

  async addFound(key: string) {
    const item = this.found.find((f) => f.key === key);
    if (!item || item.added || this.adding.has(key)) return;
    // Made since the sweep, by hand or by another suggestion.
    if (openTwin(this.store, item.title)) {
      this.found = this.found.filter((f) => f.key !== key);
      this.store.changed();
      await this.settleFound();
      return;
    }
    this.adding.add(key);
    try {
      const task = await this.store.createTask((await sweeper()).sweepTask(item));
      this.putFound(key, { added: task.id });
    } finally {
      this.adding.delete(key);
    }
    await this.settleFound();
  }
  private adding = new Set<string>();

  // The person made a task of an entry, so what the sweep found in it goes.
  lineTaken(pageId: string, anchor: string) {
    this.found = this.found.filter((f) => f.added || f.anchor !== anchor || f.pageId !== this.store.serverId(pageId));
    this.store.changed();
    void this.settleFound().catch(() => {});
  }

  private async settleFound() {
    if (!this.sweptTo || this.found.some((f) => !f.added)) return;
    const swept = this.sweptTo;
    this.sweptTo = null;
    await this.store.updatePreferences({ journal_swept_on: swept });
  }
  private sweptTo: string | null = null;

  // Undo deletes the task; either way the suggestion is dismissed, so the
  // sweep and the note's own suggestions stop offering it. Answers false when
  // the undo is refused.
  async dismissFound(key: string): Promise<boolean> {
    const item = this.found.find((f) => f.key === key);
    if (!item) return true;
    let decided: SuggestionDecision;
    if (item.added) {
      if (this.takingBack.has(item)) return false;
      this.takingBack.add(item);
      try {
        if (!(await this.store.deleteTaskAlone(item.added, () => {
          removeDecisions(this.store, item.pageId, [decided]);
          this.found = [...this.found, item];
          this.store.changed();
        }))) return false;
      } finally {
        this.takingBack.delete(item);
      }
    }
    decided = recordDecision(this.store, item.pageId, "task", "dismissed", { key: item.key, text: item.quote.slice(0, 500) });
    if (!item.added) countDismissal(this.store, "task");
    this.found = this.found.filter((f) => f.key !== key);
    this.store.changed();
    await this.settleFound();
    return true;
  }

  // Files an entry held while filing is set to Suggest.
  async addFiling(key: string) {
    const item = this.toFile.find((f) => f.key === key);
    if (!item || item.filed || this.adding.has(key)) return;
    this.adding.add(key);
    try {
      const filed = await fileEntry(this.store, item.block, item.entry, true);
      if (!filed) {
        notice({ kind: "failed", text: "Couldn't file it: that place is gone." });
        return;
      }
      this.toFile = this.toFile.map((f) => (f.key === key ? { ...f, filed } : f));
      countSuggestion(this.store, "file", true);
      recordDecision(this.store, item.entry.dailyId, "file", "accepted", { key, text: item.entry.text.slice(0, 500) });
      this.store.changed();
      this.keepToFile();
    } finally {
      this.adding.delete(key);
    }
  }

  // Undo takes the filing back; either way the entry leaves the list. Answers
  // false when the undo is refused.
  async dismissFiling(key: string, openNote?: (pageId: string) => void): Promise<boolean> {
    const item = this.toFile.find((f) => f.key === key);
    if (!item) return true;
    let decided: SuggestionDecision;
    if (item.filed && !(await this.takeBack(item.filed, "remove", openNote, () => {
      this.toFileGone.delete(key);
      this.toFile = [...this.toFile, item];
      uncountSkip(this.store, "file");
      removeDecisions(this.store, item.entry.dailyId, [decided]);
      this.store.changed();
      this.keepToFile(key);
    }))) return false;
    countSuggestion(this.store, "file", false);
    if (!item.filed) countDismissal(this.store, "file");
    decided = recordDecision(this.store, item.entry.dailyId, "file", item.filed ? "undone" : "dismissed", { key, text: item.entry.text.slice(0, 500) });
    this.toFile = this.toFile.filter((f) => f.key !== key);
    this.toFileGone.add(key);
    this.store.changed();
    this.keepToFile();
    return true;
  }

  private putFound(key: string, patch: Partial<SweepFound>) {
    this.found = this.found.map((f) => (f.key === key ? { ...f, ...patch } : f));
    this.store.changed();
  }

  // Messages are handled one at a time, in order: each run continues the
  // conversation the one before started, and each journal write reads the
  // note the one before wrote. `chip`: an answer picked from the AI's
  // buttons, which are its words, or a reply, so it stays out of the journal.
  // `to`: the run it replies to; without one it goes on with the latest.
  send(text: string, { chip = false, prompt, links, to, sentId }: { chip?: boolean; prompt?: string; links?: number; to?: CaptureMessage["to"]; sentId?: string } = {}) {
    text = trimEntry(text);
    if (!text) return this.queue;
    this.countKeptFilings();
    // Kept messages come back after a reload, so ids must not repeat across sessions.
    const message: CaptureMessage = {
      id: `c-${crypto.randomUUID()}`, text, chip, pageId: null, written: null, leftOut: false, sent: new Date(), run: null,
      plain: false, tasks: 0, quick: [], error: null, day: this.store.today?.date ?? null, failed: null, meeting: meetingNote(this.store, new Date()),
      ...(prompt != null && { prompt }), ...(links && { links }), ...(to && { to: { id: to.id, conversation_id: to.conversation_id }, sentId })
    };
    this.live.set(message.id, message);
    // A link typed here is to another message's file (sendFiles sets its own).
    this.files.set(message.id, []);
    this.messages = [...this.messages, { ...message }];
    this.store.changed();
    return this.enqueue(message);
  }

  private enqueue(message: CaptureMessage) {
    const { generation } = this.store;
    // Counted as being written from now, so a leave before its turn keeps it.
    if (!message.chip) this.writing.add(message.id);
    this.unhandled.add(message.id);
    const next = () => this.handle(message, generation);
    this.queue = this.queue.then(next, next);
    return this.queue;
  }
  private queue: Promise<void> = Promise.resolve();

  // Takes in what the phone's capture box holds, oldest first. The caller
  // lets the AI read them (`runWaiting`) once all are in their notes, so none
  // waits for another's run. `stored` hears of each entry that is in its note, once
  // that change is kept on this device. The phone keeps any other entry and
  // gives it again, so none goes on this chat's kept list. `lasting` hears of
  // each entry that trying again won't write. Answers why an entry can't be
  // written, unless it only waits for the server.
  async takeIn(entries: PhoneEntry[], stored: (id: string) => void, lasting: (id: string) => void): Promise<string | null> {
    const store = this.store;
    const generation = store.generation;
    let refused: string | null = null;
    const next = async () => {
      const done: string[] = [];
      const toRun: ToRun[] = [];
      const running: Running[] = [];
      const wait = (message: CaptureMessage, place: EntryPlace) => {
        const item = toRunItem(message, place);
        if (message.readBy) running.push({ ...item, run: message.readBy, quick: [], server: true });
        else toRun.push(item);
      };
      const key = store.keptKey(TO_RUN);
      if (key == null) return;
      const known = idsOn(await this.readToRun(key));
      for (const { id, text, written_at, again, sent: maybeSent, links, shared } of entries) {
        if (store.stale(generation)) return;
        let message = this.live.get(`c-${id}`);
        // Its note may have been edited since, so it isn't looked up there.
        if (!message && known.has(`c-${id}`)) {
          done.push(id);
          continue;
        }
        if (!message) {
          const sent = new Date(written_at);
          message = this.fromPhone(`c-${id}`, text, sent, { links, shared });
          if (maybeSent) {
            const written = await this.fromServer(message).catch(() => undefined);
            if (store.stale(generation)) return;
            // The server may have it, so it stays on the phone until it answers.
            if (written === undefined) continue;
            if (written) {
              done.push(id);
              if (written.item && written.run) running.push({ ...written.item, run: written.run, quick: [], server: true });
              else if (written.item) toRun.push(written.item);
              continue;
            }
            // It may be only a request, which is never written.
            if (message.run?.status === "running") {
              this.phoneReading = true;
              continue;
            }
          }
          if (message.day === store.today?.date) message.meeting = meetingNote(store, sent);
          if (!message.leftOut) {
            if (again) {
              const place = await this.inNote(message).catch(() => undefined);
              if (place) {
                done.push(id);
                wait(message, place);
              }
              if (place !== null) continue;
            }
            await this.journal(message, generation);
            if (store.stale(generation)) return;
            if (!message.written) {
              if (message.failed && !waitsForServer(message)) refused ??= message.failed;
              if (message.refused) lasting(id);
              continue;
            }
          }
          this.show(message);
        }
        done.push(id);
        const anchor = message.written && entryAnchor(message.written);
        if (anchor && message.pageId && !message.run && !message.plain && !message.error) wait(message, { pageId: message.pageId, anchor });
        else if (message.readBy && message.leftOut && !message.run) wait(message, { pageId: "", anchor: "" });
      }
      if (!done.length || !(await store.writesKept()) || store.stale(generation)) return;
      const listed = await this.changeToRun((list) => {
        const ids = idsOn(list);
        list.waiting.push(...toRun.filter((w) => !ids.has(w.id)));
        const read = running.filter((r) => !ids.has(r.id));
        list.running.push(...read);
        list.asked.push(...read.map((r) => r.id));
      });
      if (!listed || store.stale(generation)) return;
      done.forEach(stored);
    };
    this.queue = this.queue.then(next, next);
    await this.queue;
    return refused;
  }

  // Set when an entry stays on the phone because the server's AI is reading it.
  phoneReading = false;

  // Asks which side writes an entry the phone may have sent. Null when it is
  // this app, and `message` then has what the server's AI made of it; else the
  // entry's place, unless its note is gone, and the run that reads it. Throws
  // when the server can't tell.
  private async fromServer(message: CaptureMessage): Promise<{ item: ToRun | null; run: string | null } | null> {
    const store = this.store;
    const { written, page_id, anchor, ai_run_id, left_note } = await store.api.takeJournalEntry(uuidOf(message));
    if (!written) {
      if (!ai_run_id) return null;
      message.readBy = ai_run_id;
      message.leftOut = left_note;
      if (left_note) return null;
      try {
        const run = await store.api.aiRunStatus(ai_run_id);
        if (run.status === "running") message.run = run;
        // It may have ended since the first answer.
        else message.leftOut = (await store.api.takeJournalEntry(uuidOf(message))).left_note;
      } catch (e) {
        // 403: AI was turned off, and no run is shown until it is on again.
        if (!(e instanceof ApiError && (e.status === 404 || e.status === 403))) throw e;
      }
      return null;
    }
    if (!page_id || !anchor) return { item: null, run: null };
    try {
      // The copy on this device can be from before the entry.
      await store.loadPage(page_id);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e;
      return { item: null, run: null };
    }
    return { item: toRunItem(message, { pageId: page_id, anchor }), run: ai_run_id };
  }

  private fromPhone(id: string, text: string, sent: Date, { links, shared }: FromPhone = {}): CaptureMessage {
    return {
      id, text, chip: false, pageId: null, written: null, leftOut: false, sent, phone: true, run: null,
      plain: false, tasks: 0, quick: [], error: null, day: dayOf(sent, this.store.timezone), failed: null,
      ...(shared && { shared }), ...(links && { links, prompt: splitLinks(text, links).words })
    };
  }

  private show(message: CaptureMessage) {
    this.live.set(message.id, message);
    this.messages = [...this.messages, { ...message }].sort((a, b) => a.sent.getTime() - b.sent.getTime());
    this.store.changed();
  }

  // Changes the kept list of entries the AI still has to read. False when the
  // change isn't kept.
  private async changeToRun(change: (list: ToRunList) => void): Promise<boolean> {
    const store = this.store;
    const generation = store.generation;
    const key = store.keptKey(TO_RUN);
    if (key == null) return false;
    try {
      return await underLock(key, async () => {
        const list = await this.readToRun(key);
        if (store.stale(generation)) return false;
        change(list);
        list.asked = list.asked.slice(-ASKED_MAX);
        await store.writeKept(key, JSON.stringify(list));
        return true;
      });
    } catch (e) {
      console.warn("The list of entries the AI still has to read could not be kept", e);
      return false;
    }
  }

  private async readToRun(key: string): Promise<ToRunList> {
    const text = await this.store.readKept(key);
    return text ? JSON.parse(text) as ToRunList : { waiting: [], running: [], asked: [] };
  }

  // Handles the listed entries one at a time, each queued only when the one
  // before is done, so text typed meanwhile goes first. One that can't be
  // handled now stays listed for the next sync, and after a failed request
  // the others wait for it too.
  runWaiting() {
    if (this.runningWaiting || !this.store.phone || this.store.phone.taking) return;
    this.runningWaiting = true;
    const generation = this.store.generation;
    const tried = new Set<string>();
    const next = async () => {
      if (this.store.stale(generation)) return;
      const more = await this.runNext(tried, generation).catch(() => false);
      if (this.store.stale(generation)) return;
      if (more) {
        this.queue = this.queue.then(next, next);
        return;
      }
      this.runningWaiting = false;
      const added = this.phoneTasks;
      this.phoneTasks = [];
      if (added.length) this.saidTasks(added);
    };
    this.queue = this.queue.then(next, next);
  }
  private runningWaiting = false;
  // The tasks made from the checkbox lines of the phone's entries, said in one notice.
  private phoneTasks: QuickAdded[] = [];

  // Handles the first listed entry not in `tried`, one being read before one
  // that waits. False when there is none; throws when a request failed.
  private async runNext(tried: Set<string>, generation: number): Promise<boolean> {
    const key = this.store.keptKey(TO_RUN);
    if (key == null) return false;
    const list = await this.readToRun(key);
    const running = list.running.find((r) => !tried.has(r.id));
    if (running) {
      tried.add(running.id);
      try {
        await this.resume(running, generation);
      } catch (e) {
        // With AI off its run can't be read, but the entries after it can be handled.
        if (!(e instanceof ApiError && e.status === 403)) throw e;
      }
      return true;
    }
    const item = list.waiting.find((w) => !tried.has(w.id));
    if (!item) return false;
    tried.add(item.id);
    const message = this.live.get(item.id) ?? await this.fromNote(item);
    if (this.store.stale(generation)) return false;
    if (message?.written) await this.handle(message, generation);
    // Taken out of its note before its turn.
    else if (message !== undefined) await this.changeToRun((list) => { list.waiting = list.waiting.filter((w) => w.id !== item.id); });
    return true;
  }

  // Goes on with a run whose end this device didn't see, or whose results it
  // may not have saved in full.
  private async resume(item: Running, generation: number) {
    // Once the server took the line out, another entry can have its time.
    const left = item.server && (await this.store.api.takeJournalEntry(item.id.replace(/^c-/, ""))).left_note;
    const found = this.live.get(item.id) ?? (left ? null : await this.fromNote(item));
    if (found === undefined || this.store.stale(generation)) return;
    // No longer in its note: what else the run found is still saved.
    const message = found ?? this.fromPhone(item.id, "", new Date(item.sent));
    if (!found && item.pageId) {
      const daily = this.store.dailyNoteOf(message.day!);
      const page = this.store.serverId(item.pageId);
      if (daily !== "archived" && page !== daily?.id) message.meeting = page;
    }
    message.quick = item.quick;
    // The AI's links, or an edit, changed the entry's length.
    const changed = !!message.written && message.written.length - stampLength(message.written) !== item.length;
    await this.follow(message, item.run, generation, { noted: !!item.filed || changed, filed: !!item.filed, server: !!item.server });
  }

  // A listed entry after a restart, read back from its note. Null when it is no
  // longer there, undefined when the note can't be read now.
  private async fromNote({ id, sent, pageId, anchor, length, links, shared, quick = [] }: ToRun): Promise<CaptureMessage | null | undefined> {
    const store = this.store;
    const message = this.fromPhone(id, "", new Date(sent), { shared });
    const daily = store.dailyNoteOf(message.day!);
    const dailyId = daily && daily !== "archived" ? daily.id : null;
    let page = store.serverId(pageId);
    // Made on this device, and given its server id before the restart.
    if (isLocal(page) && !store.pages.has(page)) {
      if (!dailyId) return null;
      page = dailyId;
    }
    let body: string | null | undefined;
    try {
      body = store.pages.get(page)?.body ?? (await store.loadPage(page)).body;
    } catch (e) {
      return e instanceof ApiError && e.status === 404 ? null : undefined;
    }
    if (body == null) return undefined;
    const written = entryAt(body, anchor, length);
    if (!written) return store.outbox.some((e) => "id" in e && e.id === page) ? undefined : null;
    message.text = written.slice(stampLength(written));
    if (links) Object.assign(message, { links, prompt: splitLinks(message.text, links).words });
    message.quick = quick;
    message.written = written;
    message.pageId = page;
    if (page !== dailyId) message.meeting = page;
    this.show(message);
    return message;
  }

  // Lists the message as one the AI was asked about. False when it was
  // already, or when that can't be kept.
  private async startRun(message: CaptureMessage): Promise<boolean> {
    if (!message.phone) return true;
    let first = false;
    const kept = await this.changeToRun((list) => {
      first = !list.asked.includes(message.id);
      if (first) list.asked.push(message.id);
      list.waiting = list.waiting.filter((w) => w.id !== message.id);
    });
    return kept && first;
  }

  // The note the message is in already, with the words and the minute it would
  // be written with now, or null. Throws when the server is needed to tell.
  private async inNote(message: CaptureMessage): Promise<EntryPlace | null> {
    const store = this.store;
    const [mine] = journalEntries(withJournalEntry("", journalEntry(message.sent, message.text, "", store.timezone)));
    const find = (pageId: string, body: string | null | undefined): EntryPlace | null => {
      const entry = journalEntries(body ?? "").find((e) => e.text === mine.text && e.anchor.slice(0, 5) === mine.anchor);
      return entry ? { pageId, anchor: entry.anchor } : null;
    };
    const daily = store.dailyNoteOf(message.day!);
    for (const id of [daily && daily !== "archived" ? daily.id : null, message.meeting]) {
      const place = id ? find(id, await this.body(id, true)) : null;
      if (place) return place;
    }
    // The meeting it was written into may have moved since. Another day's note
    // can hold the same words at the same minute.
    for (const page of store.pages.values()) {
      const place = /^\d{4}-\d{2}-\d{2}$/.test(page.title ?? "") ? null : find(page.id, page.body);
      if (place) return place;
    }
    return null;
  }

  // Photos and files: each goes up through the attachment store, sealed
  // where notes are. The entry is their links, those of the web pages in
  // `addresses`, which are filed in Saved, and `text`.
  sendFiles(files: File[], text = "", addresses: SentAddress[] = []) {
    const links: string[] = [];
    let message: CaptureMessage | undefined;
    const relinked = (markdown: string, next: string) => { if (message) this.relinked(message, markdown, next); };
    const edit = { insert: (markdown: string) => { links.push(markdown); }, replace: relinked, relinked };
    // In no note until `write` puts the entry in one.
    const uploads = files.map((file) => this.store.attachments.add(file, edit, "", { inTurn: true }));
    const lines = [...links, ...addresses.map((a) => a.line)];
    // The AI reads the caption only: a sealed file's name stays on the device,
    // and a page's title is not the person's words.
    const words = trimEntry(text);
    const sent = this.send([...lines, words].filter(Boolean).join("\n"), { prompt: words, links: lines.length });
    message = this.live.get(this.messages.at(-1)!.id);
    if (message) {
      this.files.set(message.id, uploads);
      this.addresses.set(message.id, addresses);
      this.saveLinks(message);
    }
    return sent;
  }

  // The web addresses of each message sent in this session, and their filing.
  private addresses = new Map<string, SentAddress[]>();
  private savings = new Map<string, Promise<Filing | null>[]>();

  // Files the message's web addresses in Saved. One that can't be filed stays
  // a link in the entry.
  private saveLinks(message: CaptureMessage) {
    const { store } = this;
    const { generation } = store;
    const places: (string | null)[] = [];
    this.savings.set(message.id, (this.addresses.get(message.id) ?? []).map(async ({ url }, i) => {
      try {
        const { saveLink } = await import("./saved");
        return await saveLink(store, url, {
          page: () => message.pageId,
          day: message.day,
          repoint: (line, next) => this.repoint(message, null, line, next),
          changed: (place) => {
            places[i] = place;
            const names = [...new Set(places.filter((name) => name != null))];
            message.saved = names.length ? { names } : null;
            this.update(message);
          }
        });
      } catch (e) {
        if (!store.stale(generation)) notice({ kind: "failed", text: `Couldn't save the link: ${errorText(e)}` });
        return null;
      }
    }));
  }

  // Takes the message's web addresses back out of where they were filed.
  async unsave(id: string) {
    await undoAll(await Promise.all(this.savings.get(id) ?? []));
  }

  // Puts `next` in place of a link's line `line`, in the entry and in the note
  // it was written to. False when that line was edited or removed. Without a
  // message, one sent before the app last closed, the line is looked for in
  // note `pageId`.
  repoint(message: CaptureMessage | null, pageId: string | null, line: string, next: string): Promise<boolean> {
    const { store } = this;
    const { generation } = store;
    return this.inTurn(async () => {
      const written = message?.written ? message.pageId : message ? null : pageId;
      if (written) await this.body(store.serverId(written));
      if (store.stale(generation)) return false;
      const page = written ? store.serverId(written) : null;
      const sent = message ?? [...this.live.values()].find((m) => m.written?.includes(line) && m.pageId && store.serverId(m.pageId) === page);
      if (sent && !sent.written) {
        if (!sent.text.includes(line)) return false;
        this.relinked(sent, line, next);
        return true;
      }
      const body = page && store.pages.get(page)?.body;
      if (!body) return false;
      const replaced = (sent?.written ? withEntryReplaced(body, sent.written, replaceLink(sent.written, line, next)) : null)
        // The entry was edited, but this line of it wasn't.
        ?? (body.split(line).length === 2 ? replaceLink(body, line, next) : null);
      if (replaced == null) return false;
      if (sent) this.relinked(sent, line, next);
      await store.updatePage(page, { body: replaced });
      return true;
    });
  }

  // Changes the entry stamped `anchor` in note `page`, and what the Undo of its
  // links puts back. Of several entries with the stamp, the only one that
  // `change` alters, and none when it alters more.
  reword(page: string, anchor: string, change: (entry: string) => string) {
    return this.inTurn(async () => {
      const body = await this.body(page, true) ?? "";
      const altered = journalEntries(body).filter((e) => e.anchor === anchor).flatMap((e) => {
        const entry = entryAt(body, anchor, e.text.length, [e.text]);
        const next = entry && change(entry);
        return entry && next && next !== entry ? [{ entry, next }] : [];
      });
      if (altered.length !== 1) return;
      const { entry, next } = altered[0]!;
      const changed = withEntryReplaced(body, entry, next);
      if (!changed) return;
      for (const m of this.live.values()) {
        if (m.written !== entry || this.store.serverId(m.pageId!) !== page) continue;
        m.written = next;
        if (m.linked) m.linked = { ...m.linked, typed: change(m.linked.typed) };
        this.update(m);
      }
      await this.store.updatePage(page, { body: changed });
    });
  }

  // The uploads sent with a message. After a restart they are the ones in no
  // note yet that its text links.
  private filesOf(message: CaptureMessage): readonly Upload[] {
    const known = this.files.get(message.id);
    if (known) return known;
    const found = this.store.attachments.uploads.filter((u) => u.page === "" && message.text.includes(`[[${u.name}]]`));
    if (found.length) this.files.set(message.id, found);
    return found;
  }

  // A file added before the app last closed was renamed or given up on.
  // Its message is the one it is known to belong to, else the first with its
  // link that isn't in a note.
  relinkFile(upload: Upload, markdown: string, next: string) {
    const linking = [...this.live.values()].filter((m) => m.text.includes(markdown));
    const message = linking.find((m) => this.files.get(m.id)?.includes(upload)) ?? linking.find((m) => !m.written);
    if (!message) return;
    const { pageId } = message;
    this.relinked(message, markdown, next);
    if (pageId) this.store.attachments.relinkNote(pageId, markdown, next);
  }

  // A link was renamed, or taken out when `next` is "".
  private relinked(message: CaptureMessage, markdown: string, next: string) {
    message.text = replaceLink(message.text, markdown, next);
    if (!next && message.links) message.links--;
    if (message.written) message.written = replaceLink(message.written, markdown, next) || null;
    if (message.linked) message.linked = { ...message.linked, typed: replaceLink(message.linked.typed, markdown, next) };
    changeTaskNotes(this.store, message.madeTasks ?? [], (notes) => replaceLink(notes, markdown, next));
    if (message.failed) {
      if (!message.text) this.unkeep(message);
      void this.persist();
    }
    if (message.text) this.update(message);
    else this.drop(message);
  }

  // Takes a file still going up out of its entry, with Undo: the box may have
  // held the only copy. The note itself is read again at Undo, as either may
  // have changed since.
  removeFile(upload: Upload) {
    const { store } = this;
    const { attachments, generation } = store;
    if (!attachments.uploads.includes(upload)) return;
    const message = [...this.live.values()].find((m) => this.filesOf(m).includes(upload));
    const link = embedMarkdown(upload.name);
    const entry = message ? message.written : this.entryWith(link, upload.page);
    const pageId = message ? message.pageId : upload.page;
    const lines = (message?.text ?? entry?.slice(stampLength(entry)) ?? "").split("\n");
    const at = Math.max(0, lines.indexOf(link));
    const alone = lines.length === 1;
    attachments.discard(upload.id);
    notice({ text: `Removed ${upload.name}`, undo: { run: async () => {
      if (store.stale(generation)) return;
      // An entry that held only the file left the note with it. A message can
      // have been written since, without the file.
      const was = message?.written ?? (alone || !message ? entry : null);
      const page = was && store.serverId(message?.pageId ?? pageId!);
      const body = page && await this.body(page);
      if (store.stale(generation)) return;
      if (page && body == null) throw new Error("The note couldn't be opened.");
      const back = attachments.restart(upload);
      const put = was && page && body != null ? withFileBack(body, was, back, at, alone && !message?.written, store.pages.get(page)?.title ?? "") : null;
      if (message) {
        message.text = withFileLine(message.text, back, at);
        message.links = (message.links ?? 0) + 1;
        if (message.linked) message.linked = { ...message.linked, typed: withFileLine(message.linked.typed, back, at) };
        if (put) message.written = put.entry;
        if (this.live.has(message.id)) this.update(message);
        else this.show(message);
      }
      if (message?.madeTasks) changeTaskNotes(store, message.madeTasks, (notes) => [notes, back].filter(Boolean).join("\n"));
      if (page && put) {
        attachments.place(upload, page);
        await store.updatePage(page, { body: put.body });
      } else if (message?.failed) await this.persist();
      // With `entry`, it was written and taken out of the note since.
      else if (message && !entry && !this.writing.has(message.id)) void this.enqueue(message);
    } } });
  }

  // The entry in note `pageId` with a file's link, with its stamp.
  private entryWith(link: string, pageId: string | null) {
    const body = pageId ? this.store.pages.get(this.store.serverId(pageId))?.body ?? "" : "";
    const found = journalEntries(body).find((e) => e.text.split("\n").includes(link));
    return found ? entryAt(body, found.anchor, found.text.length, [found.text]) : null;
  }

  // The entry's Undo: takes it out of the note and gives up on its files that
  // are still going up. With any, a notice offers the entry back, as the box
  // may have held the only copy.
  async undo(id: string, openNote?: (pageId: string) => void) {
    const message = this.live.get(id);
    await this.unjournal(id, openNote);
    if (!message || message.written) return;
    await this.unsave(id).catch(failed);
    const { attachments, generation } = this.store;
    const stopped = attachments.stop(this.filesOf(message));
    if (!stopped.length) return;
    let { text } = message;
    const { links } = message;
    for (const upload of stopped) this.relinked(message, embedMarkdown(upload.name), "");
    notice({ text: "Entry removed", undo: { run: async () => {
      if (this.store.stale(generation) || message.written || this.writing.has(id)) return;
      for (const upload of stopped) text = replaceLink(text, embedMarkdown(upload.name), attachments.restart(upload));
      Object.assign(message, { text, links });
      if (this.live.has(id)) this.update(message);
      else this.show(message);
      this.saveLinks(message);
      await this.journal(message, generation);
    } } });
  }

  private async handle(message: CaptureMessage, generation: number) {
    const store = this.store;
    const left = () => store.stale(generation) || this.abandoned.has(message.id);
    if (store.stale(generation)) {
      this.writing.delete(message.id);
      return;
    }
    // Its only file was removed before its turn.
    if (!message.text) {
      this.writing.delete(message.id);
      return store.changed();
    }
    if (!message.chip && !message.written) await this.journal(message, generation);
    if (left()) return;
    this.unhandled.delete(message.id);
    if (message.prompt === "") {
      // Nothing for the AI to read: one from the phone comes off its list.
      await this.startRun(message);
      return this.update(message);
    }
    const from = message.pageId && message.written ? { pageId: message.pageId, anchor: entryAnchor(message.written) } : undefined;
    // One from the phone stays listed until the server can be reached.
    if (message.phone && store.aiEnabled && store.offline) return;
    // One wait up to the run: a leave between two would find nothing to wait for.
    const ready = await this.whileMaking(message, from, async () => {
      const agreed = store.aiEnabled && !store.offline ? await this.mayRun(!message.phone) : null;
      if (left()) return;
      // A reply is no entry, so nothing of it is done without the AI.
      if (!agreed && message.to) {
        message.error = !store.aiEnabled ? "Use AI is off. Turn it on in Settings, Behaviour." : store.offline ? "You're offline."
          : this.consent ? "This is encrypted, so the AI didn't read your answer. Choose Allow in Today, then answer again." : UNREAD;
        return;
      }
      if (!agreed) {
        // Made already when an earlier request was refused.
        const made = await this.quickMadeFor(message, from);
        const add = made.length ? null : await this.readLines(message, from && { ...from, entry_read: false });
        if (left() || !(await this.startRun(message)) || left()) return;
        message.plain = true;
        this.takeBackUndone(message);
        const added = await add?.();
        message.tasks += added?.ids.length ?? 0;
        this.update(message);
        if (added?.failed) throw added.failed.reason;
        return;
      }
      this.takeBackUndone(message);
      const quick = message.to ? [] : await this.quickTasks(message, from, left);
      if (left()) return;
      // The run links tasks by the note's server id, which a note made on
      // this device has once its create is sent, and updates the checkbox
      // lines' tasks by theirs.
      if ((from && isLocal(store.serverId(from.pageId))) || quick.length) await store.flush();
      const fileAutonomy = savedAutonomy(store).file;
      // The server can't read an encrypted workspace's titles; they go only
      // after the consent mayRun asked for, which names them.
      const places = !left() && fileAutonomy !== "off" && (await notesSealed(store)) ? { destinations: await habits().then((m) => m.placesFor(store, message.text, dayOf(message.sent, store.timezone), message.pageId)).catch(() => []) } : {};
      return { agreed, quick, fileAutonomy, places };
    });
    if (!ready || left()) return;
    const { agreed, quick, fileAutonomy, places } = ready;
    const text = message.prompt ?? message.text;
    const quickIds = quick.map((id) => store.serverId(id));
    // A task still unsent would arrive beside the one the AI makes.
    if (quickIds.some((id) => isLocal(id) && store.knownTask(id))) {
      if (message.phone && store.offline) return;
      if (!(await this.startRun(message)) || store.stale(generation)) return;
      message.plain = true;
      return this.update(message);
    }
    message.quick = quickIds;
    this.quickMade(message);
    const page = from && store.serverId(from.pageId);
    const journal = {
      ...(page && !isLocal(page) ? { journal_page_id: page, ...(from.anchor && { journal_anchor: from.anchor }) } : {}),
      ...(quickIds.length ? { quick_task_ids: quickIds.map((id) => (isLocal(id) ? null : id)) } : {})
    };
    if (!(await this.startRun(message)) || store.stale(generation)) return;
    const day = dayOf(message.sent, store.timezone);
    if (!message.to && day !== this.conversationDay) {
      const kept = await this.keptConversation(day);
      if (left()) return;
      this.conversation = kept;
      this.conversationDay = day;
    }
    // Where the phone's entry is listed as being.
    const place = message.phone && page && from?.anchor ? { pageId: page, anchor: from.anchor } : null;
    let run: AiRun;
    try {
      const files = splitLinks(message.text, message.links).files;
      const pictures = files.length && (await (await import("./pictures")).pictureIds(store, files.join("\n")));
      const context = { capture: true, ...(pictures && { pictures }), screen: "capture", written_at: message.sent.toISOString(), timezone: store.pref("timezone") || Intl.DateTimeFormat().resolvedOptions().timeZone, file_autonomy: fileAutonomy, ...agreed, ...places, ...journal, ...(message.to && { answers: message.to.id, sent_id: message.sentId! }) };
      run = message.to ? await this.sendOnce(() => store.aiRun(text, context, message.to!.conversation_id), message.to, message.sentId!)
        : await this.goOn((conversation) => store.aiRun(text, context, conversation), generation);
      if (!message.to) this.conversation = run.conversation_id;
      this.starts.get(message.id)?.(run);
    } catch (e) {
      if (store.stale(generation)) return;
      const refused = e instanceof ApiError && e.status >= 400 && e.status < 500;
      const tooLong = refused && e.status === 422 && [...text].length > PROMPT_MAX;
      // No run was made, so the phone's entry goes back to those that wait.
      if (place && refused && !tooLong) {
        const item = toRunItem(message, place);
        // The refusal can be about the conversation, which would then refuse every entry.
        this.conversation = undefined;
        await this.changeToRun((list) => {
          list.asked = list.asked.filter((id) => id !== item.id);
          // A 422 is about this entry, so the next sync starts with another.
          if (e.status === 422) list.waiting.push(item);
          else list.waiting.unshift(item);
        });
        throw e;
      }
      message.error = errorText(e);
      this.update(message);
      if (message.phone && !tooLong) throw e;
      return;
    }
    if (place && !store.stale(generation)) {
      const item: Running = { ...toRunItem(message, place), run: run.id, quick: quickIds };
      await this.changeToRun((list) => { list.running.push(item); });
    }
    if (!store.stale(generation)) await this.changeToStart(message.id, () => ({ id: message.id, run: run.id, runId: uuidOf(message), day: this.today }));
    if (page && !isLocal(page) && from?.anchor) await this.keepEntryRun({ page, anchor: from.anchor, run: run.id, conversation: run.conversation_id, day });
    await this.follow(message, run, generation);
  }

  // Sends a reply whose answer may not come although the server took it: the
  // conversation then has its run.
  private async sendOnce(start: () => Promise<AiRun>, to: NonNullable<CaptureMessage["to"]>, sentId: string): Promise<AiRun> {
    try {
      return await start();
    } catch (e) {
      if (!(e instanceof ApiError) || !e.unreachable) throw e;
      const run = await this.sentRun(to, sentId).catch(() => null);
      if (!run) throw e;
      return run;
    }
  }

  // The run that read the reply sent to `to` with the id `sentId`, or null when
  // the server has none.
  async sentRun(to: NonNullable<CaptureMessage["to"]>, sentId: string): Promise<AiRun | null> {
    return (await this.runsFrom(to.conversation_id, [to.id])).find((r) => r.sent_id === sentId) ?? null;
  }

  // Shows a reply that was found on the server under its entry.
  showReply(run: AiRun) {
    this.takeRuns([run], [], this.store.generation);
    this.store.changed();
  }

  // Sends an entry in the day's conversation. That goes on after a reload and
  // in every tab, so an answer in it can still be being written, for which the
  // entry waits. It can also be deleted, or full on a server that limits it, and
  // the entry then starts another.
  private async goOn(start: (conversation: string | undefined) => Promise<AiRun>, generation: number): Promise<AiRun> {
    const { conversation } = this;
    for (let refused = false; ;) {
      try {
        return await start(conversation);
      } catch (e) {
        if (!conversation || !(e instanceof ApiError) || this.store.stale(generation)) throw e;
        if (e.status === 404) return start(undefined);
        if (e.status !== 409) throw e;
        const running = (await this.store.api.aiConversation(conversation)).find((r) => r.status === "running");
        if (this.store.stale(generation)) throw e;
        // The answer can have ended since the refusal, so it is tried once more.
        if (!running && refused) return start(undefined);
        refused = !running;
        if (running) await this.endedRun(running.id, generation);
        if (this.store.stale(generation)) throw e;
      }
    }
  }

  // The conversation of the day's entries before this page loaded.
  private async keptConversation(day: string): Promise<string | undefined> {
    const key = this.store.keptKey(ENTRY_RUNS);
    const list = key == null ? [] : await this.readEntryRuns(key).catch(() => []);
    return list.filter((k) => k.day === day).at(-1)?.conversation;
  }

  private async readEntryRuns(key: string): Promise<EntryRun[]> {
    const text = await this.store.readKept(key);
    return text ? JSON.parse(text) as EntryRun[] : [];
  }

  private async keepEntryRun(item: EntryRun) {
    const key = this.store.keptKey(ENTRY_RUNS);
    // One the phone kept from an earlier day must not take today's off the list.
    if (key == null || item.day !== this.today) return;
    try {
      await underLock(key, async () => {
        const list = (await this.readEntryRuns(key)).filter((k) => k.day === item.day && k.run !== item.run);
        await this.store.writeKept(key, JSON.stringify([...list, item]));
      });
    } catch (e) {
      console.warn("The conversation of an entry could not be kept", e);
    }
  }

  // Once after the app opens: today's entries take up their conversations.
  // After a failed request the next sync tries again.
  async restoreEntries() {
    const store = this.store;
    const generation = store.generation;
    const key = store.keptKey(ENTRY_RUNS);
    if (key == null || !store.aiEnabled || this.restoredEntries === generation) return;
    this.restoredEntries = generation;
    this.entriesWait = false;
    try {
      const day = this.today;
      const list = (await this.readEntryRuns(key)).filter((k) => k.day === day);
      for (const conversation of new Set(list.map((k) => k.conversation))) {
        const runs = await this.runsFrom(conversation, list.filter((k) => k.conversation === conversation).map((k) => k.run));
        if (store.stale(generation)) return;
        this.takeRuns(runs, list, generation);
      }
      store.changed();
    } catch {
      if (store.stale(generation)) return;
      this.restoredEntries = null;
      this.entriesWait = true;
    }
  }
  private restoredEntries: number | null = null;
  private entriesWait = false;

  // The runs of a conversation, oldest first, back to the oldest of `ids`.
  private async runsFrom(conversation: string, ids: string[]): Promise<AiRun[]> {
    try {
      let runs = await this.store.api.aiConversation(conversation);
      while (runs[0]?.earlier && ids.some((id) => !runs.some((r) => r.id === id))) {
        runs = [...await this.store.api.aiConversation(conversation, runs[0].id), ...runs];
      }
      return runs;
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return [];
      throw e;
    }
  }

  // Shows the runs that no message has: those of the entries in `list`, and
  // the replies. A reply that no run read is left out, as its question waits
  // again and its words are with it (unsent_replies.ts).
  private takeRuns(runs: AiRun[], list: EntryRun[], generation: number) {
    const { store } = this;
    for (const run of runs) {
      // It shows under the thing of its sheet.
      if (run.thing) continue;
      const held = [...this.live.values(), ...this.restored].find((m) => m.run?.id === run.id)?.run;
      if (held?.question && run.question?.dismissed) held.question.dismissed = true;
      const item = list.find((k) => k.run === run.id);
      if (held || (!item && (!run.answers || run.status === "failed"))) continue;
      const { phone: _, ...message } = this.fromPhone(`r-${run.id}`, item ? "" : run.prompt, new Date(run.created_at));
      store.ai.track(run);
      this.restored = [...this.restored, { ...message, run, ...(item ? { pageId: item.page, anchor: item.anchor } : { chip: true, to: { id: run.answers!, conversation_id: run.conversation_id } }) }];
      if (run.status === "running") void this.followRestored(run, generation);
    }
  }

  // A question shown at an entry that Needs you, which lists those in
  // `waiting`, no longer has: another device may have answered or dismissed
  // it. Asked for once, as a card put off isn't listed either.
  async takeAnswers(waiting: ReadonlySet<string>) {
    if (!this.store.aiEnabled) return;
    const generation = this.store.generation;
    for (const id of waiting) this.checked.delete(id);
    const all = [...this.restored, ...this.messages];
    for (const m of all) {
      const { run } = m;
      if (!run?.question || run.question.dismissed || run.status !== "done" || waiting.has(run.id) || this.checked.has(run.id) || isAnswered(all, m)) continue;
      this.checked.add(run.id);
      try {
        const runs = await this.runsFrom(run.conversation_id, [run.id]);
        if (this.store.stale(generation)) return;
        this.takeRuns(runs, [], generation);
        this.store.changed();
      } catch {
        this.checked.delete(run.id);
      }
    }
  }
  private checked = new Set<string>();

  private async followRestored(run: AiRun, generation: number) {
    const ended = await this.endedRun(run.id, generation).catch(() => null);
    if (!ended || this.store.stale(generation)) return;
    this.restored = this.restored.map((m) => (m.run?.id === ended.id ? { ...m, run: ended } : m));
    this.store.ai.track(ended);
    this.store.changed();
  }

  private get today() { return dayOf(new Date(), this.store.timezone); }

  // Changes what is listed for a message; nothing answered takes it off.
  private async changeToStart(id: string, change: (item?: ToStart) => ToStart | undefined) {
    const key = this.store.keptKey(TO_START);
    if (key == null) return;
    try {
      await underLock(key, async () => {
        const kept = await this.readToStart(key);
        const item = change(kept.find((k) => k.id === id));
        const list = kept.filter((k) => k.id !== id);
        if (!item && list.length === kept.length) return;
        if (item) list.push(item);
        await this.store.writeKept(key, list.length ? JSON.stringify(list) : null);
      });
    } catch (e) {
      console.warn("The list of workflows asked for could not be kept", e);
    }
  }

  private nothingToStart(id: string) {
    return this.changeToStart(id, (item) => item?.leftOut && item);
  }

  private async readToStart(key: string): Promise<ToStart[]> {
    const text = await this.store.readKept(key);
    return text ? JSON.parse(text) as ToStart[] : [];
  }

  // Once after the app opens: offers Run for each workflow asked for that has
  // not started, shows those that still run, and shows the entries that the
  // server took out of their note. After a failed request the next sync tries again.
  private async restoreToStart() {
    const store = this.store;
    const generation = store.generation;
    const key = store.keptKey(TO_START);
    if (key == null || this.restoredToStart === generation) return;
    this.restoredToStart = generation;
    try {
      for (const { id, run: runId, day, started, runId: workflowRun } of await this.readToStart(key)) {
        if (this.live.has(id)) continue;
        if (started) {
          const now = day === this.today && (await store.api.allWorkflowRuns({ workflow: started })).find((r) => r.id === workflowRun);
          if (store.stale(generation)) return;
          if (!now || now.status !== "running") await this.changeToStart(id, () => undefined);
          else if (now.workflow && !this.live.has(id)) this.offer(this.fromPhone(id, "", new Date()), now.workflow, workflowRun, "started");
          continue;
        }
        const run = day === this.today ? await this.endedRun(runId, generation) : null;
        const asked = run?.status === "done" && askedIn(run);
        const listed = store.keptKey(TO_RUN);
        // One from the phone is followed by `resume`.
        const resumes = listed != null && (await this.readToRun(listed)).running.some((r) => r.id === id);
        // Another window may have started it meanwhile.
        const item = (await this.readToStart(key)).find((k) => k.id === id);
        if (store.stale(generation)) return;
        if (!item || resumes || this.live.has(id)) continue;
        if (item.leftOut && run?.status === "done") {
          const message = this.fromPhone(id, "", new Date(item.leftOut.sent));
          message.meeting = item.leftOut.meeting;
          const kept = asked ? await store.api.takeJournalEntry(uuidOf(message)) : null;
          if (store.stale(generation)) return;
          // Where notes are encrypted the run doesn't keep the words.
          if (run.prompt) this.showLeftOut(message, run.prompt);
          const waits = kept?.workflow !== "started" && kept?.workflow !== "answered";
          if (asked && kept && (run.prompt || waits)) this.showAsked(message, asked, kept);
        } else if (asked) this.offer(this.fromPhone(id, "", new Date()), asked, item.runId);
        else await this.changeToStart(id, () => undefined);
      }
    } catch {
      if (!store.stale(generation)) this.restoredToStart = null;
    }
  }
  private restoredToStart: number | null = null;

  // The run once it has ended, or null when it is gone.
  async endedRun(id: string, generation: number): Promise<AiRun | null> {
    for (;;) {
      let run: AiRun;
      try {
        run = await this.store.aiRunStatus(id);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
      if (run.status !== "running" || this.store.stale(generation)) return run;
      await new Promise((r) => setTimeout(r, RUN_POLL_MS));
    }
  }

  // Shows an entry that the server took out of its note. Only its run has the
  // words: the note can have another entry at that time by now.
  private showLeftOut(message: CaptureMessage, text: string) {
    message.text = text;
    message.written = null;
    message.leftOut = true;
    if (this.live.has(message.id)) this.update(message);
    else this.show(message);
  }

  // Shows what the server says became of the workflow an entry asked for.
  private showAsked(message: CaptureMessage, asked: Pick<WorkflowBlock, "id" | "name">, { workflow, workflow_run_id }: TakenEntry) {
    if (workflow === "asks") this.waitsThere.set(message.id, workflow_run_id);
    if (workflow !== "answered") return this.offer(message, asked, workflow_run_id, workflow === "started" || workflow === "queued" ? workflow : "ask");
    delete message.workflow;
    this.update(message);
  }

  // The server or another device starts what "Waiting to start" stands for, or
  // it runs out of time and waits for Run. Of the entries that wait for Run the
  // server keeps the newest, and another device can answer it.
  private async refreshAsked() {
    const generation = this.store.generation;
    for (const message of [...this.live.values()]) {
      const asked = message.workflow;
      const waits = asked?.state === "ask" && this.waitsThere.get(message.id) === asked.runId;
      if (!asked || !(waits || asked.state === "queued")) continue;
      const kept = await this.store.api.takeJournalEntry(uuidOf(message)).catch(() => null);
      if (!kept || this.store.stale(generation)) return;
      if (message.workflow === asked && kept.workflow !== (waits ? "asks" : "queued")) this.showAsked(message, asked, kept);
    }
  }
  // The run that Run starts for each message whose workflow waits at the server.
  private waitsThere = new Map<string, string>();

  // Shows the workflow a message asked for, by itself when the message has no
  // entry to show it at.
  private offer(message: CaptureMessage, asked: Pick<WorkflowBlock, "id" | "name">, runId: string, state: AskedWorkflow["state"] = "ask") {
    message.workflow = { id: asked.id, name: asked.name, runId, state };
    if (this.live.has(message.id)) return this.update(message);
    message.chip = true;
    this.show(message);
  }

  // Starts a workflow picked in the write box. Nothing goes to the note and
  // no model reads the line. Today's tray shows how the start went; `notify`
  // says it in a notice, for a box on another day.
  async startWorkflow({ id, name }: { id: string; name: string }, notify: boolean) {
    const runId = crypto.randomUUID();
    const message: CaptureMessage = { ...this.fromPhone(`w-${runId}`, "", new Date()), chip: true, workflow: { id, name, runId, state: "ask" } };
    delete message.phone;
    this.show(message);
    await this.runWorkflow(message.id);
    if (!notify) return;
    if (message.workflow?.state === "started") notice({ text: `Started: ${message.workflow.name}` });
    else this.offerRun(message);
  }

  // Waits for the end of a run, or the run with this id, and saves what it
  // found. Throws for an entry from the phone whose run can't be asked about
  // now: it stays listed.
  private async follow(message: CaptureMessage, started: AiRun | string, generation: number, before?: SettledBefore) {
    const store = this.store;
    try {
      let run = typeof started === "string" ? await store.aiRunStatus(started) : started;
      for (;;) {
        if (store.stale(generation)) return;
        this.put(message, run);
        if (run.status !== "running") break;
        await new Promise((r) => setTimeout(r, RUN_POLL_MS));
        run = await store.aiRunStatus(run.id);
      }
    } catch (e) {
      if (store.stale(generation)) return;
      const gone = e instanceof ApiError && e.status === 404;
      if (message.phone && !gone) throw e;
      // After a restart nothing of a run that is gone was shown.
      if (message.run || !gone) message.error = errorText(e);
      this.update(message);
      if (gone) await this.endRun(message);
      return;
    }
    await import("./quick_tasks").then((m) => m.loadNested(store, message)).catch(() => {});
    if (store.stale(generation)) return;
    await this.settle(message, generation, before);
    if (store.stale(generation)) return;
    this.quickRead(message);
    if (!message.workflow) await this.nothingToStart(message.id);
    await this.endRun(message);
  }

  // Takes the phone's entry off the list once what its run changed is kept.
  private async endRun(message: CaptureMessage) {
    if (!message.phone) return;
    await this.toFileSaving;
    if (!(await this.store.writesKept())) return;
    await this.changeToRun((list) => { list.running = list.running.filter((r) => r.id !== message.id); });
  }

  // Lists that the phone's entry has its links and that its filing starts,
  // which nothing may do twice. Throws when that can't be kept.
  private async startFiling(message: CaptureMessage) {
    if (!message.phone) return;
    const kept = await this.store.writesKept() && await this.changeToRun((list) => {
      const item = list.running.find((r) => r.id === message.id);
      if (item) item.filed = true;
    });
    if (!kept) throw new Error("The AI's links could not be kept on this device.");
  }

  // With the AI on, checkbox lines become tasks before the AI reads the
  // message, as the server's rule-based parser reads them; the run then
  // updates those tasks rather than making them again. Not while notes are
  // encrypted, where the AI alone makes them, as a draft's preview does.
  private async quickTasks(message: CaptureMessage, from: JournalSource | undefined, left: () => boolean) {
    if (!taskLines(message.text).length || await notesSealed(this.store)) return [];
    const made = await this.quickMadeFor(message, from);
    if (made.length) return made;
    const add = await this.readLines(message, from);
    if (left()) return [];
    const { ids, lines, failed } = await add();
    message.tasks += ids.length;
    message.quick = ids;
    this.update(message);
    // Undo leaves nothing else that says the lines were tasks.
    if (message.phone) await this.changeToRun((list) => {
      const item = list.waiting.find((w) => w.id === message.id);
      if (item) item.quick = ids;
    });
    if (message.phone) this.phoneTasks.push({ message, ids, lines });
    else if (ids.length) this.saidTasks([{ message, ids, lines }]);
    if (failed) {
      // No run follows, after which Undo would know what counts as an edit.
      await this.store.flush();
      message.quick = ids.map((id) => this.store.serverId(id));
      if (!left()) this.quickMade(message);
      throw failed.reason;
    }
    return ids;
  }

  // Reads the message's checkbox lines and answers what makes their tasks, an
  // indented one a subtask. That makes them all before it first waits, so a
  // leave finds all of them or none. Without the chunk, which only indented
  // lines need, each is a top-level task. `from.entry_read`: false when no AI
  // run follows that reads the entry.
  private async readLines(message: CaptureMessage, from?: JournalSource) {
    const { store } = this;
    const lines = taskLinesOf(message.text);
    const chunk = lines.some((l) => l.under != null) ? await import("./quick_tasks").catch(() => null) : null;
    const read = chunk ? await chunk.readUnder(store, lines) : [];
    return async () => {
      this.making.delete(message);
      const ids = lines.map(() => localId());
      const tried = await Promise.allSettled(lines.map(({ text, under }, i) => {
        const attrs = read[i];
        return attrs ? store.createTask({ ...attrs, id: ids[i], parent_id: ids[under!], ...(from && { page_id: from.pageId, source_anchor: from.anchor, entry_read: from.entry_read }) }) : store.capture(text, from, ids[i]);
      }));
      const made = (_: unknown, i: number) => tried[i].status === "fulfilled";
      return { ids: ids.filter(made), lines: lines.map((l) => l.text).filter(made), failed: tried.find((t) => t.status === "rejected") };
    };
  }

  // Makes the tasks of a message that was given up before, now that it is in
  // its note. As then, without the AI.
  private async makeLeft(message: CaptureMessage, generation: number) {
    message.unmade = undefined;
    if (!taskLines(message.text).length) return;
    const from = { pageId: message.pageId!, anchor: entryAnchor(message.written!) };
    await this.whileMaking(message, from, async () => {
      const add = await this.readLines(message, { ...from, entry_read: false });
      if (this.store.stale(generation) || this.abandoned.has(message.id)) return;
      const { ids, failed } = await add();
      message.plain = true;
      message.tasks += ids.length;
      if (failed) throw failed.reason;
    });
  }

  // Runs `work`, which makes the tasks of the message's checkbox lines. A
  // leave waits for it, and then makes them itself (abandonWrites).
  private async whileMaking<T>(message: CaptureMessage, from: JournalSource | undefined, work: () => Promise<T>) {
    if (message.phone || message.to || !taskLines(message.text).length) return work();
    let done!: () => void;
    this.making.set(message, { from, done: new Promise((resolve) => { done = resolve; }) });
    try {
      return await work();
    } finally {
      this.making.delete(message);
      done();
    }
  }

  // The tasks made from its checkbox lines before the server was lost or the app closed.
  private async quickMadeFor({ quick, phone, text }: CaptureMessage, from?: JournalSource) {
    if (!phone || !from) return quick;
    const shared = stampShared(this.store.pages.get(this.store.serverId(from.pageId))?.body ?? "", from.anchor);
    const said = text.toLowerCase();
    // Another entry of that stamp can have made some of them.
    const made = this.withSubtasks(from).filter((t) => !shared || t.title.toLowerCase().split(/\s+/).every((w) => said.includes(w)));
    if (!quick.length) return made.map((t) => t.id);
    return (await import("./quick_tasks")).foundAgain(this.store, quick, text, made);
  }

  // Links the tasks of a run that read an entry before it was in a note.
  private async linkTasks(message: CaptureMessage, run: AiRun) {
    const store = this.store;
    if (!message.pageId || !message.written) return;
    if (isLocal(store.serverId(message.pageId))) await store.flush();
    const page_id = store.serverId(message.pageId);
    if (isLocal(page_id)) return;
    const source_anchor = entryAnchor(message.written);
    for (const { tool, status, created_id } of run.actions) {
      const task = tool === "tasks_create" && status === "applied" && created_id ? store.tasks.get(created_id) : undefined;
      if (task && !task.page_id) await store.updateTask(task.id, { page_id, source_anchor });
    }
  }

  // The tasks made from an entry.
  tasksOf({ pageId, anchor }: JournalSource) {
    const page = this.store.serverId(pageId);
    return [...this.store.tasks.values()].filter((t) => anchor && t.source_anchor === anchor && t.page_id && this.store.serverId(t.page_id) === page);
  }

  // Each with its subtasks from the entry after it, so in the order of the entry's lines.
  private withSubtasks(from: JournalSource) {
    return this.tasksOf(from).flatMap((t) => [t, ...(this.store.subtasks.get(t.id) ?? []).filter((s) => s.source_anchor === from.anchor)]);
  }

  private saidTasks(added: QuickAdded[]) {
    const { store } = this;
    const said = (n: number) => (n === 1 ? "Added 1 task" : `Added ${n} tasks`);
    const lines = added.flatMap(({ message, ids, lines }) => ids.map((id, i) => ({ id, message, line: lines[i] })));
    const step = addedTasks(store, lines.map((l) => l.id));
    for (const m of step.made) m.edited = () => this.quickEdited.get(store.serverId(m.id))?.() ?? false;
    const count = (messages: CaptureMessage[], by: number) => {
      for (const message of messages) message.tasks = Math.max(0, message.tasks + by);
      for (const message of new Set(messages)) this.update(message);
    };
    let undone: { id: string; message: CaptureMessage; task?: Task | undefined; pageId: string | null; rows: SuggestionDecision[] }[] = [];
    notice({ text: said(lines.length), undo: { run: async () => {
      // A create still being sent would otherwise be dropped from the queue
      // here and saved on the server anyway.
      if (lines.some(({ id }) => isLocal(store.serverId(id)))) await store.flush();
      const { dismissLine } = await import("./quick_tasks");
      const before = lines.map((l) => ({ ...l, task: store.knownTask(store.serverId(l.id)) }));
      const { kept } = await step.undo((ids) => {
        const back = undone.filter((u) => ids.includes(u.id));
        undone = undone.filter((u) => !back.includes(u));
        for (const { pageId, rows } of back) if (pageId) removeDecisions(store, pageId, rows);
        for (const { message } of back) void this.takeLineAgain(message).catch(failed);
        count(back.map((u) => u.message), 1);
      });
      const gone = before.filter(({ id }) => !store.knownTask(store.serverId(id)));
      for (const { message } of gone) await this.putLineBack(message);
      undone = gone.map(({ id, message, line, task }) => ({ id, message, task, ...dismissLine(store, message, line, task) }));
      count(undone.map((u) => u.message), -1);
      return new Partly(kept, said(undone.length));
    }, redo: async () => {
      await step.redo();
      // Redo makes only a task that this device knew.
      const redone = undone.filter((u) => u.task);
      for (const { pageId, rows } of redone) if (pageId) removeDecisions(store, pageId, rows);
      for (const { message } of redone) await this.takeLineAgain(message);
      count(redone.map((u) => u.message), 1);
      return redone.length ? new Partly(0, said(redone.length)) : NOTHING;
    } } });
  }

  // Lone checkbox lines that left the note once their task was made, by message
  // id, and whether Undo of the task has put the line back.
  private tookLine = new Map<string, "out" | "back">();
  private async putLineBack(message: CaptureMessage) {
    if (this.tookLine.get(message.id) !== "out") return;
    this.tookLine.set(message.id, "back");
    message.leftOut = true;
    await this.keep(message.id);
  }
  private async takeLineAgain(message: CaptureMessage) {
    if (this.tookLine.get(message.id) !== "back" || !message.written) return;
    await this.unjournal(message.id);
    if (!message.written) this.tookLine.set(message.id, "out");
  }

  // Not awaited: the read can wait on the network, and the message's tasks must not.
  private takeBackUndone(message: CaptureMessage) {
    void import("./quick_tasks").then((m) => m.takeBackUndone(this.store, message)).catch(() => {});
  }

  // By the id of a checkbox line's task: whether it was edited since the
  // server, and then the AI, filled it in.
  private quickEdited = new Map<string, (but?: Set<string>) => boolean>();
  private quickMade(message: CaptureMessage) {
    for (const id of message.quick) this.quickEdited.set(id, taskEditedSince(this.store, id));
  }
  // What the run and its filing changed in them, and the entry leaving its
  // note, is no edit, but what the person changed meanwhile is.
  private quickRead(message: CaptureMessage) {
    const run = message.run?.actions.filter((a) => a.status === "applied") ?? [];
    for (const id of message.quick) {
      const before = this.quickEdited.get(id);
      const but = new Set(["page_id", "source_anchor", ...(message.filed?.task ? ["project_id"] : []), ...run.flatMap((a) => (a.arguments.id === id ? a.tool === "tasks_complete" ? ["status"] : Object.keys(a.arguments) : []))]);
      const since = taskEditedSince(this.store, id);
      this.quickEdited.set(id, () => since() || !!before?.(but));
    }
  }

  // Takes the message's text back out of the daily note. `openNote` adds an
  // Open note button when an edited entry has to stay.
  async unjournal(id: string, openNote?: (pageId: string) => void) {
    const message = this.live.get(id);
    if (!message?.pageId || !message.written) return;
    // A note made on this device has its server id once its create is sent.
    const pageId = this.store.serverId(message.pageId);
    const body = await this.body(pageId);
    const next = body == null ? null : withoutJournalEntry(body, message.written);
    if (next == null) {
      notice({ kind: "failed", text: "Couldn't remove it because it was edited in today's note.", action: openNote && { label: "Open note", run: () => openNote(pageId) } });
      return;
    }
    await this.store.updatePage(pageId, { body: next });
    // Tasks made from the entry would otherwise link to one that is gone. With
    // another entry of that stamp, nothing says whose they are.
    if (!stampShared(body!, entryAnchor(message.written))) for (const task of this.withSubtasks({ pageId, anchor: entryAnchor(message.written) })) {
      await this.store.updateTask(task.id, { page_id: null, source_anchor: null });
    }
    message.written = null;
    message.linked = null;
    this.update(message);
  }

  // Takes the AI's links back off the entry's words.
  async unlink(id: string, openNote?: (pageId: string) => void) {
    const message = this.live.get(id);
    const linked = message?.linked;
    if (!message?.pageId || !message.written || !linked) return;
    const pageId = this.store.serverId(message.pageId);
    const body = await this.body(pageId);
    const next = body == null ? null : withEntryReplaced(body, message.written, linked.typed);
    if (next == null) {
      notice({ kind: "failed", text: "Couldn't remove the links because the entry was edited.", action: openNote && { label: "Open note", run: () => openNote(pageId) } });
      return;
    }
    message.written = linked.typed;
    message.linked = null;
    await this.store.updatePage(pageId, { body: next });
    this.update(message);
  }

  // Puts back a message the AI left out of the note.
  async keep(id: string) {
    const message = this.live.get(id);
    if (!message?.leftOut) return;
    message.leftOut = false;
    await this.journal(message, this.store.generation);
    await this.changeToStart(id, (item) => (item?.leftOut ? undefined : item));
  }

  // Before a switch or sign-out, once the wait for `settled` is over: a
  // write still under way writes nothing, and its message is kept on this
  // device for this workspace, to try again there. Checkbox lines still being
  // read are kept as captures.
  abandonWrites() {
    for (const [message, { from }] of this.making) {
      this.abandoned.add(message.id);
      for (const line of taskLines(message.text)) void this.store.capture(line, from && { ...from, entry_read: false });
    }
    this.making.clear();
    const left = [...this.writing].map((id) => this.live.get(id)).filter((m): m is CaptureMessage => !!m && !m.written);
    if (!left.length) return;
    for (const m of left) {
      this.abandoned.add(m.id);
      this.writing.delete(m.id);
      if (this.unhandled.has(m.id)) m.unmade = true;
      m.failed ??= "Not written: you left this workspace before it was saved.";
      this.update(m);
    }
    void this.persist();
  }

  // A message kept from an earlier day goes to that day's note. Nothing is
  // written after a switch, or once the write was abandoned. One entry at a
  // time: two written while the note loads would both start from its old text,
  // and the second would remove the first.
  private journal(message: CaptureMessage, generation: number) {
    this.writing.add(message.id);
    const run = this.inTurn(() => this.write(message, generation).finally(() => {
      this.writing.delete(message.id);
      this.writes.delete(message.id);
    }));
    this.writes.set(message.id, run);
    return run;
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.lastWrite.then(work, work);
    this.lastWrite = run;
    return run;
  }

  // The message's entry is now in note `page`, or in none ("").
  private placeFiles(message: CaptureMessage, page: string) {
    for (const upload of this.filesOf(message)) this.store.attachments.place(upload, page);
  }

  private async write(message: CaptureMessage, generation: number) {
    const store = this.store;
    const kept = !!message.failed;
    const current = () => { if (store.stale(generation) || this.abandoned.has(message.id)) throw new Superseded(); };
    try {
      current();
      const meeting = message.meeting ? store.pages.get(message.meeting) : undefined;
      const page = meeting && !meeting.archived_at ? meeting
        : message.day ? await store.dailyPageFor(message.day, { sure: true, generation }) : await store.dailyPage(generation);
      current();
      // Lists leave bodies out. A note whose body this device never loaded
      // can't be written offline without guessing the rest of it, so the
      // message waits (retryWaiting) and is written once the body loads.
      const body = await this.body(page.id, true);
      current();
      // Its only file was removed meanwhile.
      if (!message.text) return;
      if (body == null) throw store.pages.get(page.id)?.locked ? new ApiError(403, NO_PAGE_KEY, { locked: true }) : new Error("The daily note couldn't be opened.");
      // A repeating meeting has one note, so its entries have no date and are
      // only ever appended. A daily note's go in by their time, since one can
      // be written late.
      const day = page === meeting ? undefined : page.title;
      const entry = journalEntry(message.sent, message.text, body, this.store.timezone, journalAuthor(this.store.me), day);
      // The write is queued before updatePage first waits; marked written
      // at once, so abandonWrites never keeps a message already in the note.
      const queued = store.updatePage(page.id, { body: withJournalEntry(body, entry, day) });
      message.pageId = page.id;
      message.written = entry;
      message.failed = null;
      this.placeFiles(message, page.id);
      await queued;
    } catch (e) {
      // This tab left the workspace or gave the write up, and kept the
      // message itself. Any other refusal fails it, so it is kept here.
      if (e instanceof Superseded && (store.stale(generation) || this.abandoned.has(message.id))) return;
      // Only a message not in the note is written here.
      message.pageId = null;
      message.written = null;
      if (!message.text) return;
      this.placeFiles(message, "");
      message.failed = e instanceof ApiError && e.unreachable ? WAITING : errorText(e);
      message.refused = e instanceof ApiError && !staysQueued(e);
    }
    this.update(message);
    // Not awaited: loading the keys to seal it may wait on the network, and
    // later messages must not wait behind that.
    if (kept || (message.failed && this.live.has(message.id))) void this.persist();
  }

  // After the run, done or failed: saves the events the server left to
  // this device (an encrypted calendar), but none that waits for the person
  // (`wait_reason`), and fetches what the run changed.
  // A finished run then links the entry's words. A message that made a task
  // keeps its words in the journal; a request, or a lone checkbox line,
  // leaves it.
  private async settle(message: CaptureMessage, generation: number, before?: SettledBefore) {
    const { noted, filed, server } = before ?? {};
    const store = this.store;
    const run = message.run;
    if (!run || run.status === "running") return;
    const waiting = run.actions.filter((a) => a.tool === "events_create" && !a.wait_reason && store.ai.latest(a).status === "proposed");
    for (const action of waiting) {
      await store.ai.decide(store.ai.latest(action), "apply");
      if (store.stale(generation)) return;
    }
    const saved = run.actions.filter((a) => a.status === "applied" && !waiting.includes(a));
    if (saved.length) await store.ai.reload(saved);
    if (store.stale(generation) || run.status !== "done") return this.update(message);

    const kept = server ? await store.api.takeJournalEntry(uuidOf(message)) : null;
    if (store.stale(generation)) return;
    // Put back already, before this.
    const back = !!message.readBy && !!message.written;
    if (kept?.left_note && !back) {
      // The copy on this device can still have the line.
      if (message.pageId) await store.loadPage(store.serverId(message.pageId)).catch(() => {});
      if (store.stale(generation)) return;
      // Where notes are encrypted the run doesn't keep the words.
      const words = run.prompt || message.text;
      if (words) this.showLeftOut(message, words);
      const leftOut = { sent: message.sent.toISOString(), meeting: message.meeting ?? null };
      await this.changeToStart(message.id, () => ({ id: message.id, run: run.id, runId: kept.workflow_run_id, day: this.today, leftOut }));
      if (store.stale(generation)) return;
    }
    if (kept && !kept.written) await this.linkTasks(message, run);
    if (store.stale(generation)) return;
    // Read before the entry may leave the note, which unlinks its tasks.
    const filings = await this.filings(message, run);
    if (store.stale(generation)) return;
    const journal = run.blocks?.find((b): b is JournalBlock => b.type === "journal");
    const request = !!run.blocks?.some((b) => b.type === "not_journal");
    const oneCheckbox = message.quick.length === 1 && !message.text.trim().includes("\n");
    // Undo of the task leaves its line in the note.
    const undone = oneCheckbox && !store.knownTask(store.serverId(message.quick[0]));
    if (noted || (server && request)) {
      // The entry has this run's links, was edited since, or is a request that
      // the server decided about.
    } else if (!undone && (oneCheckbox || request)) {
      const held = !!message.written;
      await this.unjournal(message.id);
      // An entry edited in the note stays there, so there's nothing to keep.
      if (held && !message.written) {
        if (oneCheckbox) this.tookLine.set(message.id, "out");
        if (request) message.leftOut = true;
      }
    } else if (journal && message.pageId && message.written) {
      const pageId = store.serverId(message.pageId);
      const links = savedAutonomy(store).link === "off" ? [] : await entryLinks(store, journal.links ?? [], pageId);
      const body = await this.body(pageId);
      if (store.stale(generation)) return;
      // Undo may have taken the entry out meanwhile.
      const typed = message.written ?? "";
      const { entry, names } = linkEntry(typed, links);
      const next = body == null || !typed || entry === typed ? null : withEntryReplaced(body, typed, entry);
      if (next != null) {
        message.written = entry;
        message.linked = { names, typed };
        await store.updatePage(pageId, { body: next });
      }
    }
    this.update(message);
    if (store.stale(generation)) return;
    if (!filed) await this.startFiling(message);
    if (!store.stale(generation)) await this.file(filings, filed);
    const asked = askedIn(run);
    if (!asked || store.stale(generation)) return;
    if (kept) return this.showAsked(message, asked, kept);
    if (before) {
      // No longer listed: it started before the app closed.
      const key = store.keptKey(TO_START);
      const item = key == null ? undefined : (await this.readToStart(key)).find((k) => k.id === message.id);
      if (!item || store.stale(generation)) return;
      return this.offer(message, asked, item.runId, item.started ? "started" : undefined);
    }
    // The uuid in the message's id: another window, or a second try after
    // the server's answer was lost, then starts nothing more.
    message.workflow = { id: asked.id, name: asked.name, runId: uuidOf(message), state: "ask" };
    // The person starts it when text from outside may have asked for it, or
    // when the message is from an earlier day.
    if (asked.confirm || message.shared || dayOf(message.sent, store.timezone) !== this.today) return this.update(message);
    await this.runWorkflow(message.id);
  }

  // Starts the workflow a message asked for, as "Run now" does.
  async runWorkflow(id: string) {
    const store = this.store;
    const message = this.live.get(id);
    const asked = message?.workflow;
    if (!message || !asked || asked.state !== "ask") return;
    const generation = store.generation;
    const put = (patch: Partial<AskedWorkflow>) => {
      message.workflow = { id: asked.id, name: asked.name, runId: asked.runId, state: "ask", ...patch };
      this.update(message);
    };
    put({ state: "starting" });
    try {
      const started = await startAsked(store, asked.id, asked.runId);
      if (!started) return;
      const { runId } = started;
      if (runId !== asked.runId) this.workflowAnswered(runId, true);
      put({ ...started, state: "started" });
      void this.changeToStart(message.id, (item) => (item?.leftOut ? item : { id: message.id, run: runId, runId, day: this.today, started: started.id }));
    } catch (e) {
      if (store.stale(generation)) return;
      // A start that failed used up the run id, and its answer names the run.
      // After any other error the workflow may be running under that id.
      const runId = e instanceof ApiError && e.data?.run_id ? crypto.randomUUID() : asked.runId;
      put({ error: errorText(e), runId });
      if (runId !== asked.runId) await this.changeToStart(message.id, (item) => item && { ...item, runId });
    }
  }

  // The workflow asked for as `runId` was started, or dismissed in Needs you.
  // Several messages can have asked for the same run.
  workflowAnswered(runId: string, started: boolean) {
    for (const message of this.live.values()) {
      const asked = message.workflow;
      if (asked?.runId !== runId || !(asked.state === "ask" || asked.state === "queued")) continue;
      if (started) message.workflow = { id: asked.id, name: asked.name, runId, state: "started" };
      else delete message.workflow;
      this.update(message);
    }
  }

  // How the run `runId` of the workflow that messages asked for stands now.
  workflowNow(runId: string, now: Partial<Pick<AskedWorkflow, "state" | "run">>) {
    for (const message of this.live.values()) {
      if (message.workflow?.runId !== runId) continue;
      message.workflow = { ...message.workflow, ...now };
      this.update(message);
    }
  }

  // Sends a reply to run `to` and waits for the end of the run that reads it.
  // `started` hears of that run. When there is none, nothing of the reply
  // stays here and this throws why. Without `sentId`, the same answer picked
  // again goes with the same id.
  async reply(text: string, to: NonNullable<CaptureMessage["to"]>, started?: (run: AiRun) => void, sentId?: string): Promise<CaptureMessage> {
    const { generation } = this.store;
    // Today asks for permission again, also after "Not now".
    this.declinedAt = null;
    // This one stands for one that failed.
    for (const m of [...this.live.values()]) if (m.to?.id === to.id && m.run?.status === "failed") this.drop(m);
    const picked = `${to.id} ${text}`;
    sentId ??= this.unread.get(picked) ?? crypto.randomUUID();
    const sent = this.send(text, { chip: true, to, sentId });
    const { id } = this.messages.at(-1)!;
    if (started) this.starts.set(id, started);
    const broke = await sent.then(() => null, errorText);
    this.starts.delete(id);
    if (this.store.stale(generation)) throw new Superseded();
    const message = this.live.get(id)!;
    this.unread.delete(picked);
    if (message.run) return message;
    this.unread.set(picked, sentId);
    this.drop(message);
    throw new Error(message.error ?? broke ?? UNREAD);
  }
  private starts = new Map<string, (run: AiRun) => void>();
  // The ids of the answers that no run is known to have read.
  private unread = new Map<string, string>();

  // An answer picked outside the chat to a question it asked earlier.
  async answer(text: string, to: NonNullable<CaptureMessage["to"]>, started?: () => void) {
    const message = await this.reply(text, to, started);
    if (message.run!.status === "failed") throw new Error(message.run!.error ?? UNREAD);
    this.offerRun(message);
  }

  // Says outside Today that a workflow waits for Run, and why.
  private offerRun(message: CaptureMessage) {
    const asked = message.workflow;
    if (asked?.state !== "ask") return;
    notice({
      kind: asked.error ? "failed" : "warning",
      text: `Not started: ${asked.name}.${asked.error ? ` ${asked.error}` : ""}`,
      action: { label: "Run", run: () => void this.runWorkflow(message.id).then(() => this.offerRun(message)) }
    });
  }

  // The run's filing blocks with the entries they are about: this message's
  // own, or one sent earlier in this session to the same note.
  private async filings(message: CaptureMessage, run: AiRun) {
    const store = this.store;
    const blocks = (run.blocks ?? []).filter((b): b is FilingBlock => b.type === "filing");
    if (!blocks.length || savedAutonomy(store).file === "off" || !message.pageId || !message.written) return [];
    const dailyId = store.serverId(message.pageId);
    const dailyTitle = (store.pages.get(message.pageId) ?? store.pages.get(dailyId))?.title || message.day || "";
    const entries = journalEntries((await this.body(dailyId)) ?? "");
    const own = entryAnchor(message.written);
    const seen = new Set<string>();
    const out: { block: FilingBlock; target: CaptureMessage | null; entry: FiledEntry }[] = [];
    for (const block of blocks) {
      const anchor = block.anchor ?? own;
      if (!anchor || seen.has(anchor)) continue;
      seen.add(anchor);
      const at = entries.filter((e) => e.anchor === anchor);
      const text = at.length === 1 ? at[0].text : anchor === own ? message.text : null;
      if (!text) continue;
      const target = anchor === own ? message
        : [...this.live.values()].find((m) => m.written && m.pageId && store.serverId(m.pageId) === dailyId && entryAnchor(m.written) === anchor) ?? null;
      const tasks = this.tasksOf({ pageId: dailyId, anchor }).map((t) => t.id);
      // Filing it to a project would make the task that Undo deleted again.
      if (block.kind === "project" && anchor === own && !tasks.length && message.quick.some((id) => !store.tasks.has(store.serverId(id)))) continue;
      out.push({ block, target, entry: { dailyId, dailyTitle, anchor, text, tasks } });
    }
    return out;
  }

  // Files each entry on this device, or with filing set to Suggest, holds
  // it for the sweep. A note copy or append needs the entry still in the
  // daily note, for its link back. `again`: they may have been filed before
  // the app closed, so they are only held.
  private async file(filings: Awaited<ReturnType<CaptureChat["filings"]>>, again = false) {
    const store = this.store;
    const tier = savedAutonomy(store).file;
    const suggest = tier === "suggest" || tier === "ask";
    const generation = store.generation;
    for (const { block: found, target, entry } of filings) {
      const key = `file|${entry.dailyId}|${entry.anchor}`;
      if (suggest ? again && this.toFileGone.has(key) : again || !target || target.filed || (found.kind !== "project" && !target.written)) continue;
      const block = await this.withHabits(found, entry);
      if (store.stale(generation)) return;
      if (suggest) {
        if (!this.toFile.some((f) => f.key === key && f.entry.dailyId === entry.dailyId)) this.toFile = [...this.toFile, { key, block, entry, filed: null, day: target?.day ?? store.today?.date ?? null }];
        store.changed();
        this.keepToFile();
        continue;
      }
      // Undone or filed while its folder was worked out.
      if (!target || target.filed || (block.kind !== "project" && !target.written)) continue;
      let filed: Filed | null;
      try {
        filed = await fileEntry(store, block, entry);
      } catch {
        // The entry is in the daily note either way.
        continue;
      }
      if (!filed) continue;
      target.filed = filed;
      this.update(target);
      recordDecision(store, entry.dailyId, "file", "auto", { key, text: entry.text.slice(0, 500) });
    }
  }

  // The server adds them itself to the notes that it can read.
  private async withHabits(block: FilingBlock, entry: FiledEntry): Promise<FilingBlock> {
    if (block.kind !== "note" || block.habits || !(await notesSealed(this.store))) return block;
    return habits().then((m) => m.settled(this.store, block, entry)).catch(() => block);
  }

  // `unfile`, which says why when it takes nothing back; for a task the store
  // says it. A second press while the first waits for the server does nothing.
  private async takeBack(filed: Filed, verb: "remove" | "move", openNote?: (pageId: string) => void, whenRefused?: () => void) {
    if (this.takingBack.has(filed)) return false;
    this.takingBack.add(filed);
    try {
      const done = await unfile(this.store, filed, whenRefused);
      if (!done && !filed.task) notUnfiled(this.store, filed, verb, openNote);
      return done;
    } finally {
      this.takingBack.delete(filed);
    }
  }
  private takingBack = new Set<Filed | SweepFound>();

  // Takes the message's filing back. A new note is archived, with Undo; a
  // block added to a note and edited since stays, and `openNote` adds an
  // Open note button.
  async unfileMessage(id: string, openNote?: (pageId: string) => void) {
    const message = this.live.get(id);
    const filed = message?.filed;
    if (!message || !filed) return;
    let uncount = () => {};
    if (!(await this.takeBack(filed, "remove", openNote, () => {
      uncount();
      message.filed = filed;
      this.update(message);
    }))) return;
    message.filed = null;
    this.update(message);
    uncount = this.countUndone(message, filed);
    // Filed without asking and taken back: filing asks from now on.
    dropAutonomy(this.store, "file");
    if (filed.pageId && filed.appended == null) {
      const pageId = this.store.serverId(filed.pageId);
      notice({ text: `Archived ${filed.title}`, undo: { run: async () => {
        await this.store.restorePage(pageId);
        message.filed = filed;
        this.update(message);
      }, redo: () => this.store.archivePage(pageId) } });
    }
  }

  // Files the message's entry as a note in folder `parentId` instead: the
  // filed note moves there with `move`, the Notes tree's move with Undo;
  // anything else is taken back first.
  async moveFiled(id: string, parentId: string | null, move: (pageId: string, parentId: string | null) => void, openNote?: (pageId: string) => void) {
    const message = this.live.get(id);
    const filed = message?.filed;
    if (!message || !filed) return;
    const store = this.store;
    if (filed.pageId && filed.appended == null) {
      move(store.serverId(filed.pageId), parentId);
      message.filed = { ...filed, guess: false };
    } else {
      if (!(await this.takeBack(filed, "move", openNote))) return;
      message.filed = fileAsNote(store, filed.entry, filed.title, parentId);
    }
    this.countUndone(message, filed);
    this.update(message);
  }

  // Undone or moved after it was counted as kept, it counts as skipped instead.
  // Answers what takes the count back.
  private countUndone(message: CaptureMessage, filed: Filed) {
    const counted = this.filingCounted.get(message.id);
    if (counted === "undone") return () => {};
    this.filingCounted.set(message.id, "undone");
    const instead = counted === "kept";
    countSuggestion(this.store, "file", false, { instead });
    const decided = recordDecision(this.store, filed.entry.dailyId, "file", "undone", { key: `file|${filed.entry.anchor}`, text: filed.entry.text.slice(0, 500) });
    return () => {
      if (counted) this.filingCounted.set(message.id, counted);
      else this.filingCounted.delete(message.id);
      uncountSkip(this.store, "file", { instead });
      removeDecisions(this.store, filed.entry.dailyId, [decided]);
    };
  }

  // A filing not undone by the time the next message is sent counts as kept.
  private countKeptFilings() {
    for (const m of this.live.values()) {
      if (!m.filed || this.filingCounted.has(m.id)) continue;
      this.filingCounted.set(m.id, "kept");
      countSuggestion(this.store, "file", true);
      recordDecision(this.store, m.filed.entry.dailyId, "file", "kept", { key: `file|${m.filed.entry.anchor}`, text: m.filed.entry.text.slice(0, 500) });
    }
  }

  private put(message: CaptureMessage, run: AiRun) {
    message.run = run;
    // Another device's notice can have brought it first.
    this.restored = this.restored.filter((m) => m.run?.id !== run.id);
    this.store.ai.track(run);
    this.update(message);
  }

  // Null when the body can't be had; `orUnreachable` throws instead when the
  // server can't be reached.
  private async body(id: string, orUnreachable = false): Promise<string | null> {
    const known = this.store.pages.get(id);
    if (known?.body != null) return known.body;
    try {
      return (await this.store.loadPage(id)).body ?? null;
    } catch (e) {
      if (orUnreachable && e instanceof ApiError && e.unreachable) throw e;
      return null;
    }
  }

  private update(message: CaptureMessage) {
    this.messages = this.messages.map((m) => (m.id === message.id ? { ...message } : m));
    this.store.changed();
  }
}
