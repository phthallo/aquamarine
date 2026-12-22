import { isLocal, type Store } from "./store";
import { ApiError, Superseded } from "./api";
import { isoDate } from "./format";
import { TASK_LINE } from "./quick_parse";
import type { AiBlock, AiRun, JournalSource } from "./types";
import { aiNote, entryAnchor, journalAuthor, journalEntries, journalEntry, withEntryReplaced, withJournalEntry, withoutJournalEntry } from "./journal";
import { entryLinks, linkEntry } from "./journal_links";
import { errorText, notice } from "./notify";
import { parseCoreRef } from "./references";
import type { Upload } from "./attachments";
import { CORE, keysFor } from "./collection_keys";
import { RUN_POLL_MS } from "./ai_session";
import type { SweepItem } from "./sweep";
import { openTwin } from "./task_twin";
import { recordDecision } from "./suggest_decisions";
import { captureAiAgreed, countSuggestion, dropAutonomy, notesSealed, providerEndpoint, saveCaptureAiHost, savedAutonomy, type AiEndpoint } from "./suggest_setting";
import { destinations, fileAsNote, fileEntry, unfile, type Filed, type FiledEntry, type FilingBlock } from "./filing";

// Loaded when the chat opens: it reaches the note editor's suggestion code,
// which the store's other users don't need.
const sweeper = () => import("./sweep");

// A task the sweep found; `added` is the task made from it, until undone.
export interface SweepFound extends SweepItem { added: string | null }

// An entry the AI would file, held while filing is set to Suggest; `filed`
// once filed from the sweep, until undone.
export interface FileFound { key: string; block: FilingBlock; entry: FiledEntry; filed: Filed | null; day: string | null }

type JournalBlock = Extract<AiBlock, { type: "journal" }>;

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
  sent: Date;
  run: AiRun | null;
  // Handled without the AI: it was off, offline, or not allowed to read
  // an encrypted workspace's journal.
  plain: boolean;
  // Tasks added without the AI.
  tasks: number;
  // The server ids of the tasks made from checkbox lines before the AI run.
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
  // Try again is writing it to the note.
  retrying?: boolean;
  // Where the AI filed the entry besides the daily note, until undone.
  filed?: Filed | null;
  // The links the AI put on the entry's words, until undone: the names of
  // their records, and the entry before and after.
  linked?: { names: string[]; typed: string; entry: string } | null;
  // What the AI reads in place of `text`, which holds file links; with no
  // caption the AI doesn't run.
  prompt?: string;
  // Failed and left off the kept list, which holds the newest KEPT_MAX: it
  // is lost when this tab closes.
  unkept?: boolean | undefined;
}

// Where the messages not written to the daily note are kept (Store.keptKey),
// and the id they are sealed under while notes are encrypted.
const KEPT = "capture_unwritten";
const KEPT_ID = "capture-unwritten";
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
interface Kept { id: string; text: string; sent: string; day: string | null; failed: string }
interface KeptList { captures: Kept[]; removed: string[]; plain: boolean }
// Where the entries held while filing is set to Suggest are kept, sealed
// under this id while notes are encrypted. Only today's are kept.
const TO_FILE = "capture_to_file";
const TO_FILE_ID = "capture-to-file";
const TO_FILE_MAX = 100;
type ToFileList = { items: FileFound[]; removed: string[] };

// Runs `work` while no other tab of this browser writes `key`.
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

function underLock<T>(key: string, work: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
  return locks ? locks.request(`aquamarine:${key}`, work) : work();
}

// A conversation holds at most this many messages before the next starts a
// new one; the server refuses the 31st.
const RUNS_PER_CONVERSATION = 25;

// The capture chat: the user writes about their day. Each message goes into
// today's daily note word for word, on this device, so it works with
// encrypted notes and offline. With the AI on, it then reads the message
// and saves events, tasks and people as it goes, each with Undo.
export class CaptureChat {
  // Copies for showing; `live` holds the ones the work changes.
  messages: CaptureMessage[] = [];
  private live = new Map<string, CaptureMessage>();
  // Replies the person opened (true) or closed (false) under their
  // entries, by message id, for this session.
  readonly folds = new Map<string, boolean>();
  private conversation: string | undefined;
  // The day the conversation started and the messages sent in it.
  private conversationDay: string | null = null;
  private conversationRuns = 0;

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
  consent: AiEndpoint | null = null;
  private declined = false;

  constructor(private store: Store) {}

  allowAi() {
    if (this.consent) saveCaptureAiHost(this.store, this.consent);
    this.consent = null;
    this.store.changed();
  }

  // Asked from elsewhere, such as an AI card about an encrypted record,
  // even after "Not now".
  askAi(endpoint: AiEndpoint) {
    this.consent = endpoint;
    this.store.changed();
  }

  // Asked again in the next session.
  declineAi() {
    this.consent = null;
    this.declined = true;
    this.store.changed();
  }

  private async mayRun() {
    if (!(await notesSealed(this.store))) return true;
    let endpoint: AiEndpoint | null;
    try { endpoint = providerEndpoint(await this.store.api.aiSettings()); } catch { return false; }
    if (!endpoint) return false;
    if (captureAiAgreed(this.store, endpoint)) return true;
    if (!this.declined) {
      this.consent = endpoint;
      this.store.changed();
    }
    return false;
  }

  get busy() { return this.messages.some((m) => m.run?.status === "running"); }

  clear() {
    this.messages = [];
    this.live.clear();
    this.conversation = undefined;
    this.conversationDay = null;
    this.found = [];
    this.foundDay = null;
    this.toFile = [];
    this.toFileGone.clear();
    this.filingCounted.clear();
    this.sweeping = null;
    this.sweptTo = null;
    this.consent = null;
    this.declined = false;
    this.restoring = null;
    this.notKept = false;
    this.keepIds.clear();
    this.removed.clear();
    this.writing.clear();
    this.writes.clear();
    this.abandoned.clear();
    this.onDisk.clear();
    this.channel?.close();
    this.channel = null;
    this.channelKey = null;
  }

  // True while a message not written to the note is not yet kept on this
  // device, or could not be (notes encrypted and no key here), so closing warns.
  get unkept() { return this.notKept || this.keepsRunning > 0 || this.writing.size > 0; }
  get keepsPending() { return this.keepsRunning > 0 || this.writing.size > 0; }
  // Settles once the note writes under way have finished and the kept list
  // has every change made so far.
  get settled(): Promise<unknown> { return Promise.all(this.writes.values()).then(() => this.keeping); }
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
  // Writes given up before a switch or sign-out: they write nothing.
  private abandoned = new Set<string>();
  // Uploads sent before today's note existed, by message: the journal write
  // gives them that note, so a later rename or discard edits their link.
  private held = new Map<string, Upload[]>();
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
        plain: false, tasks: 0, quick: [], error: null, day: k.day, failed: k.failed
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
  private keepToFile() {
    const store = this.store;
    const generation = store.generation;
    const key = store.keptKey(TO_FILE);
    if (key == null) return;
    this.toFileSaving = this.toFileSaving.then(() => underLock(key, async () => {
      const stored = await this.readToFile(key);
      const sealed = await notesSealed(store).catch(() => true);
      if (store.stale(generation)) return;
      const removed = new Set([...stored.removed, ...this.toFileGone]);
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
          .map((m) => ({ id: this.keepId(m), text: m.text, sent: m.sent.toISOString(), day: m.day, failed: m.failed! }));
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
  // whichever screen is open.
  async retryWaiting() {
    await this.restore();
    for (const m of [...this.live.values()]) if (waitsForServer(m) && !m.retrying) void this.retry(m.id);
    await this.queue;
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
    const generation = this.store.generation;
    this.live.delete(id);
    this.unkeep(message);
    this.messages = this.messages.filter((m) => m.id !== id);
    this.store.changed();
    void this.persist();
    notice({ text: "Entry discarded", undo: { run: () => {
      if (this.store.stale(generation) || this.live.has(id)) return;
      this.live.set(id, message);
      this.messages = [...this.messages, { ...message }].sort((a, b) => a.sent.getTime() - b.sent.getTime());
      this.store.changed();
      return this.persist();
    } } });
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

  private async settleFound() {
    if (!this.sweptTo || this.found.some((f) => !f.added)) return;
    const swept = this.sweptTo;
    this.sweptTo = null;
    await this.store.updatePreferences({ journal_swept_on: swept });
  }
  private sweptTo: string | null = null;

  // Undo deletes the task; either way the suggestion is dismissed, so the
  // sweep and the note's own suggestions stop offering it.
  async dismissFound(key: string) {
    const item = this.found.find((f) => f.key === key);
    if (!item) return;
    if (item.added) {
      // A create still being sent would otherwise be dropped from the queue
      // here and saved on the server anyway.
      if (isLocal(this.store.serverId(item.added))) await this.store.flush();
      await this.store.deleteTask(this.store.serverId(item.added));
    }
    recordDecision(this.store, item.pageId, "task", "dismissed", { key: item.key, text: item.quote.slice(0, 500) });
    this.found = this.found.filter((f) => f.key !== key);
    this.store.changed();
    await this.settleFound();
  }

  // Files an entry held while filing is set to Suggest.
  async addFiling(key: string) {
    const item = this.toFile.find((f) => f.key === key);
    if (!item || item.filed || this.adding.has(key)) return;
    this.adding.add(key);
    try {
      const filed = await fileEntry(this.store, item.block, item.entry);
      if (!filed) {
        notice({ kind: "failed", text: "Couldn't file it: that place is gone." });
        return;
      }
      this.toFile = this.toFile.map((f) => (f.key === key ? { ...f, filed: { ...filed, guess: false } } : f));
      countSuggestion(this.store, "file", true);
      recordDecision(this.store, item.entry.dailyId, "file", "accepted", { key, text: item.entry.text.slice(0, 500) });
      this.store.changed();
      this.keepToFile();
    } finally {
      this.adding.delete(key);
    }
  }

  // Undo takes the filing back; either way the entry leaves the list.
  async dismissFiling(key: string, openNote?: (pageId: string) => void) {
    const item = this.toFile.find((f) => f.key === key);
    if (!item) return;
    if (item.filed && !(await unfile(this.store, item.filed))) {
      notUnfiled(this.store, item.filed, "remove", openNote);
      return;
    }
    countSuggestion(this.store, "file", false);
    recordDecision(this.store, item.entry.dailyId, "file", item.filed ? "undone" : "dismissed", { key, text: item.entry.text.slice(0, 500) });
    this.toFile = this.toFile.filter((f) => f.key !== key);
    this.toFileGone.add(key);
    this.store.changed();
    this.keepToFile();
  }

  private putFound(key: string, patch: Partial<SweepFound>) {
    this.found = this.found.map((f) => (f.key === key ? { ...f, ...patch } : f));
    this.store.changed();
  }

  // Messages are handled one at a time, in order: each run continues the
  // conversation the one before started, and each journal write reads the
  // note the one before wrote. `chip`: an answer picked from the AI's
  // buttons, which are its words, so it stays out of the journal.
  send(text: string, { chip = false, prompt }: { chip?: boolean; prompt?: string } = {}) {
    text = text.trim();
    if (!text) return this.queue;
    const generation = this.store.generation;
    this.countKeptFilings();
    // Kept messages come back after a reload, so ids must not repeat across sessions.
    const message: CaptureMessage = {
      id: `c-${crypto.randomUUID()}`, text, chip, pageId: null, written: null, leftOut: false, sent: new Date(), run: null,
      plain: false, tasks: 0, quick: [], error: null, day: this.store.today?.date ?? null, failed: null, meeting: meetingNote(this.store, new Date()),
      ...(prompt != null && { prompt })
    };
    this.live.set(message.id, message);
    this.messages = [...this.messages, { ...message }];
    this.store.changed();
    // Counted as being written from now, so a leave before its turn keeps it.
    if (!chip) this.writing.add(message.id);
    const next = () => this.handle(message, generation);
    this.queue = this.queue.then(next, next);
    return this.queue;
  }
  private queue: Promise<void> = Promise.resolve();

  // Photos and files: each goes up through the attachment store, sealed
  // where notes are, and the entry is their links followed by `text`.
  sendFiles(files: File[], text = "") {
    const store = this.store;
    const today = store.today?.date;
    const daily = today ? store.dailyNoteOf(today) : null;
    const page = meetingNote(store, new Date()) ?? (daily && daily !== "archived" ? daily.id : null);
    const links: string[] = [];
    const held: Upload[] = [];
    let messageId: string | null = null;
    for (const file of files) {
      let link = "";
      // A rename after upload, or a discard, rewrites the link in the note;
      // before the entry is in a note, in the entry itself.
      const edit = {
        insert: (markdown: string) => { link = markdown; },
        replace: (markdown: string, next: string) => {
          const message = messageId ? this.live.get(messageId) : null;
          if (!message || message.pageId) return;
          message.text = message.text.replace(markdown, next);
          this.update(message);
        }
      };
      const upload = store.attachments.add(file, edit, page);
      if (!page) held.push(upload);
      if (link) links.push(link);
    }
    // The AI reads the caption only: a sealed file's name stays on the device.
    const sent = this.send([...links, text.trim()].filter(Boolean).join("\n"), { prompt: text.trim() });
    messageId = this.messages.at(-1)?.id ?? null;
    if (messageId && held.length) this.held.set(messageId, held);
    return sent;
  }

  // Without the AI: the message as a task in place of the journal entry.
  async toTask(id: string) {
    const message = this.live.get(id);
    if (!message || message.tasks) return;
    await this.store.capture(message.text);
    message.tasks = 1;
    await this.unjournal(id);
    this.update(message);
  }

  private async handle(message: CaptureMessage, generation: number) {
    const store = this.store;
    if (store.stale(generation)) {
      this.writing.delete(message.id);
      return;
    }
    if (!message.chip) await this.journal(message, generation);
    if (store.stale(generation) || this.abandoned.has(message.id)) return;
    if (message.prompt === "") return this.update(message);
    const from = message.pageId && message.written ? { pageId: message.pageId, anchor: entryAnchor(message.written) } : undefined;
    if (!store.aiEnabled || store.offline || !(await this.mayRun())) {
      if (store.stale(generation)) return;
      message.plain = true;
      for (const line of message.text.split("\n")) {
        const task = line.match(TASK_LINE)?.[1];
        if (task) { await store.capture(task.trim(), from); message.tasks++; }
      }
      return this.update(message);
    }
    const text = message.prompt ?? message.text;
    const quick = await this.quickTasks(message, from);
    // The run links tasks by the note's server id, which a note made on
    // this device has once its create is sent, and updates the checkbox
    // lines' tasks by theirs.
    if ((from && isLocal(store.serverId(from.pageId))) || quick.length) await store.flush();
    if (store.stale(generation)) return;
    const quickIds = quick.map((id) => store.serverId(id));
    // A task still unsent would arrive beside the one the AI makes.
    if (quickIds.some(isLocal)) {
      message.plain = true;
      return this.update(message);
    }
    message.quick = quickIds;
    const page = from && store.serverId(from.pageId);
    const journal = {
      ...(page && !isLocal(page) ? { journal_page_id: page, ...(from.anchor && { journal_anchor: from.anchor }) } : {}),
      ...(quickIds.length ? { quick_task_ids: quickIds } : {})
    };
    const fileAutonomy = savedAutonomy(store).file;
    // The server can't read an encrypted workspace's titles; they go only
    // after the consent mayRun asked for, which names them.
    const places = fileAutonomy !== "off" && (await notesSealed(store)) ? (await store.allNotes(), { destinations: destinations(store) }) : {};
    if (store.stale(generation)) return;
    const day = isoDate(message.sent);
    if (day !== this.conversationDay || this.conversationRuns >= RUNS_PER_CONVERSATION) {
      this.conversation = undefined;
      this.conversationDay = day;
      this.conversationRuns = 0;
    }
    try {
      let run = await store.aiRun(text, { capture: true, screen: "capture", timezone: store.pref("timezone") || Intl.DateTimeFormat().resolvedOptions().timeZone, file_autonomy: fileAutonomy, ...places, ...journal }, this.conversation);
      this.conversation = run.conversation_id;
      this.conversationRuns++;
      for (;;) {
        if (store.stale(generation)) return;
        this.put(message, run);
        if (run.status !== "running") break;
        await new Promise((r) => setTimeout(r, RUN_POLL_MS));
        run = await store.api.aiRunStatus(run.id);
      }
    } catch (e) {
      if (store.stale(generation)) return;
      message.error = errorText(e);
      return this.update(message);
    }
    await this.settle(message, generation);
  }

  // With the AI on, checkbox lines become tasks before the AI reads the
  // message, as the server's rule-based parser reads them; the run then
  // updates those tasks rather than making them again. Not while notes are
  // encrypted, where the AI alone makes them, as a draft's preview does.
  private async quickTasks(message: CaptureMessage, from?: JournalSource) {
    const lines = message.text.split("\n").flatMap((line) => line.match(TASK_LINE)?.[1].trim() || []);
    if (!lines.length || await notesSealed(this.store)) return [];
    const ids: string[] = [];
    for (const line of lines) ids.push((await this.store.capture(line, from))[0].id);
    message.tasks += ids.length;
    this.update(message);
    notice({ text: ids.length === 1 ? "Added 1 task" : `Added ${ids.length} tasks`, undo: { run: () => this.removeQuick(message, ids) } });
    return ids;
  }

  private async removeQuick(message: CaptureMessage, ids: string[]) {
    // A create still being sent would otherwise be dropped from the queue
    // here and saved on the server anyway.
    if (ids.some((id) => isLocal(this.store.serverId(id)))) await this.store.flush();
    for (const id of ids) await this.store.deleteTask(this.store.serverId(id));
    message.tasks = Math.max(0, message.tasks - ids.length);
    this.update(message);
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
    // Tasks made from the entry would otherwise link to one that is gone.
    const anchor = entryAnchor(message.written);
    for (const task of [...this.store.tasks.values()]) {
      if (anchor && task.source_anchor === anchor && task.page_id && this.store.serverId(task.page_id) === pageId) {
        await this.store.updateTask(task.id, { page_id: null, source_anchor: null });
      }
    }
    message.written = null;
    message.linked = null;
    this.update(message);
  }

  // Takes the AI's links back off the entry's words. What the AI added
  // under the entry stays.
  async unlink(id: string, openNote?: (pageId: string) => void) {
    const message = this.live.get(id);
    const linked = message?.linked;
    if (!message?.pageId || !message.written || !linked) return;
    const pageId = this.store.serverId(message.pageId);
    const body = await this.body(pageId);
    const typed = linked.typed + message.written.slice(linked.entry.length);
    const next = body == null ? null : withEntryReplaced(body, message.written, typed);
    if (next == null) {
      notice({ kind: "failed", text: "Couldn't remove the links because the entry was edited.", action: openNote && { label: "Open note", run: () => openNote(pageId) } });
      return;
    }
    message.written = typed;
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
  }

  // Before a switch or sign-out, once the wait for `settled` is over: a
  // write still under way writes nothing, and its message is kept on this
  // device for this workspace, to try again there.
  abandonWrites() {
    const left = [...this.writing].map((id) => this.live.get(id)).filter((m): m is CaptureMessage => !!m && !m.written);
    if (!left.length) return;
    for (const m of left) {
      this.abandoned.add(m.id);
      this.writing.delete(m.id);
      m.failed ??= "Not written: you left this workspace before it was saved.";
      this.update(m);
    }
    void this.persist();
  }

  // A message kept from an earlier day goes to that day's note. Nothing is
  // written after a switch, or once the write was abandoned.
  private journal(message: CaptureMessage, generation: number) {
    this.writing.add(message.id);
    const run = this.write(message, generation).finally(() => {
      this.writing.delete(message.id);
      this.writes.delete(message.id);
    });
    this.writes.set(message.id, run);
    return run;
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
      if (body == null) throw new Error("The daily note couldn't be opened.");
      const entry = journalEntry(message.sent, message.text, body, this.store.timezone, journalAuthor(this.store.me));
      // The write is queued before updatePage first waits; marked written
      // at once, so abandonWrites never keeps a message already in the note.
      const queued = store.updatePage(page.id, { body: withJournalEntry(body, entry) });
      message.pageId = page.id;
      message.written = entry;
      message.failed = null;
      for (const upload of this.held.get(message.id) ?? []) store.attachments.place(upload, page.id);
      this.held.delete(message.id);
      await queued;
    } catch (e) {
      // This tab left the workspace or gave the write up, and kept the
      // message itself. Any other refusal fails it, so it is kept here.
      if (e instanceof Superseded && (store.stale(generation) || this.abandoned.has(message.id))) return;
      // Only a message not in the note is written here.
      message.pageId = null;
      message.written = null;
      message.failed = e instanceof ApiError && e.unreachable ? WAITING : errorText(e);
    }
    this.update(message);
    // Not awaited: loading the keys to seal it may wait on the network, and
    // later messages must not wait behind that.
    if (kept || message.failed) void this.persist();
  }

  // After the run, done or failed: saves the events the server left to
  // this device (an encrypted calendar) and fetches what the run changed.
  // A finished run then links the entry's words and adds its note under it.
  // A message that made a task keeps its words in the journal; a request, or
  // a lone checkbox line, leaves it unless the AI added a note.
  private async settle(message: CaptureMessage, generation: number) {
    const store = this.store;
    const run = message.run;
    if (!run || run.status === "running") return;
    const waiting = run.actions.filter((a) => a.tool === "events_create" && store.ai.latest(a).status === "proposed");
    for (const action of waiting) {
      await store.ai.decide(store.ai.latest(action), "apply");
      if (store.stale(generation)) return;
    }
    const saved = run.actions.filter((a) => a.status === "applied" && !waiting.includes(a));
    if (saved.length) await store.ai.reload(saved);
    if (store.stale(generation) || run.status !== "done") return this.update(message);

    // Read before the entry may leave the note, which unlinks its tasks.
    const filings = await this.filings(message, run);
    if (store.stale(generation)) return;
    const journal = run.blocks?.find((b): b is JournalBlock => b.type === "journal");
    const addition = journal?.text;
    const request = !!run.blocks?.some((b) => b.type === "not_journal");
    const oneCheckbox = message.quick.length === 1 && !message.text.trim().includes("\n");
    if ((oneCheckbox || request) && !addition) {
      const held = !!message.written;
      await this.unjournal(message.id);
      // An entry edited in the note stays there, so there's nothing to keep.
      if (request && held && !message.written) message.leftOut = true;
    } else if (journal && message.pageId && message.written) {
      const pageId = store.serverId(message.pageId);
      const links = savedAutonomy(store).link === "off" ? [] : await entryLinks(store, journal.links ?? [], pageId);
      const body = await this.body(pageId);
      if (store.stale(generation)) return;
      // Undo may have taken the entry out meanwhile.
      const typed = message.written ?? "";
      const { entry, names } = linkEntry(typed, links);
      const written = addition ? `${entry}\n\n${aiNote(addition)}` : entry;
      const next = body == null || !typed || written === typed ? null : withEntryReplaced(body, typed, written);
      if (next != null) {
        message.written = written;
        if (names.length) message.linked = { names, typed, entry };
        await store.updatePage(pageId, { body: next });
      }
    }
    this.update(message);
    if (!store.stale(generation)) await this.file(filings);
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
      const text = entries.find((e) => e.anchor === anchor)?.text ?? (anchor === own ? message.text : null);
      if (!text) continue;
      const target = anchor === own ? message
        : [...this.live.values()].find((m) => m.written && m.pageId && store.serverId(m.pageId) === dailyId && entryAnchor(m.written) === anchor) ?? null;
      const tasks = [...store.tasks.values()].filter((t) => t.source_anchor === anchor && t.page_id && store.serverId(t.page_id) === dailyId).map((t) => t.id);
      out.push({ block, target, entry: { dailyId, dailyTitle, anchor, text, tasks } });
    }
    return out;
  }

  // Files each entry on this device, or with filing set to Suggest, holds
  // it for the sweep. A note copy or append needs the entry still in the
  // daily note, for its link back.
  private async file(filings: Awaited<ReturnType<CaptureChat["filings"]>>) {
    const store = this.store;
    const tier = savedAutonomy(store).file;
    const suggest = tier === "suggest" || tier === "ask";
    for (const { block, target, entry } of filings) {
      const key = `file|${entry.dailyId}|${entry.anchor}`;
      if (suggest) {
        if (!this.toFile.some((f) => f.key === key && f.entry.dailyId === entry.dailyId)) this.toFile = [...this.toFile, { key, block, entry, filed: null, day: target?.day ?? store.today?.date ?? null }];
        store.changed();
        this.keepToFile();
        continue;
      }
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

  // Takes the message's filing back. A new note is archived, with Undo; a
  // block added to a note and edited since stays, and `openNote` adds an
  // Open note button.
  async unfileMessage(id: string, openNote?: (pageId: string) => void) {
    const message = this.live.get(id);
    const filed = message?.filed;
    if (!message || !filed) return;
    if (!(await unfile(this.store, filed))) {
      notUnfiled(this.store, filed, "remove", openNote);
      return;
    }
    message.filed = null;
    this.update(message);
    this.countUndone(message, filed);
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
      if (!(await unfile(store, filed))) {
        notUnfiled(store, filed, "move", openNote);
        return;
      }
      message.filed = fileAsNote(store, filed.entry, filed.title, parentId);
    }
    this.countUndone(message, filed);
    this.update(message);
  }

  // Undone or moved after it was counted as kept, it counts as skipped instead.
  private countUndone(message: CaptureMessage, filed: Filed) {
    const counted = this.filingCounted.get(message.id);
    if (counted === "undone") return;
    this.filingCounted.set(message.id, "undone");
    countSuggestion(this.store, "file", false, { instead: counted === "kept" });
    recordDecision(this.store, filed.entry.dailyId, "file", "undone", { key: `file|${filed.entry.anchor}`, text: filed.entry.text.slice(0, 500) });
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
