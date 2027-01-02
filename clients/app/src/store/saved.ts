import type { Calendar, CalendarDay, CalendarEvent, Page, Task, Today } from "../types";
import { CORE, keysFor, loadedKeys, type Sealer } from "../collection_keys";
import { EVENT_FIELDS, PAGE_FIELDS } from "../sealing";
import type { BoxEntry } from "../box_entries";
import type { TrayDraft } from "../tray_draft";
import { sameWindow, type SilentWindow } from "../silent_windows";
import { KEPT, KEPT_ID, TO_RUN } from "../capture";
import { inTauri } from "../platform";
import { type OutboxDb, storageOutbox } from "../outbox_db";
import { nextTask } from "../next_task";
import { keptDrafts, keptWhere, uploadLock } from "../upload_queue";
import { takeMerges } from "../kept";
import { COPY, type CopyPart, TAB_LOCK, baseOf, UNKNOWN_PERSON, lastPerson, webLocks, byAge, relink, keptEntries, type SavedSeal, type Sealable, HOLD_WAIT, RECORDS_DELAY, RECORDS_IDLE_WAIT, SAVE_PASSES, WINDOWS, WINDOW_LOCK, type HeldAnswer, type HeldAsk, type Unkept, WITHHELD, KEY_WAIT, type Entry, isLocal, isCreate, LOCAL_IDS, madeIds, within, pick, withoutText, splitEntry, joinEntry } from "./shared";
import { StoreViews } from "./views";

const UNCHECKED = "This device couldn't check for files that haven't uploaded yet. Restart Aquamarine, then try again.";
const CHANGES_UNCHECKED = "This device couldn't check for changes that haven't synced yet. Restart Aquamarine, then try again.";

// What leaving deletes because it can't be sent: the ids of damaged files,
// entries in the phone's box that can't be added to the notes, and the keys of
// lists of changes that this device can't open. The person has no other way to
// delete them. `unchecked`: what this device can't read, so there may be some.
// `windows`: the open windows that didn't answer, which may have some too.
// `drafts`: what waits in write boxes, as StoreSaved.draftsKept gives it.
export interface Unsendable { drafts: string[]; files: string[]; entries: BoxEntry[]; changes: string[]; unchecked: ("files" | "changes")[]; windows: SilentWindow[] }

// How many changes that haven't synced a kept list holds: an outbox, or the
// captures that aren't in a note. 0 for any other list, null for a damaged one.
export function unsentIn(text: string | null): number | null {
  if (!text) return 0;
  try {
    const { outbox, captures, count } = JSON.parse(text);
    const list = outbox ?? captures;
    return Array.isArray(list) ? list.length : Number(count) || 0;
  } catch {
    return null;
  }
}

// The files that only a write box has, and the sounds being recorded for it.
const waitingIn = ({ pieces, recordings, kept }: TrayDraft) => [...pieces[0]().map((piece) => piece.id).filter((id) => !kept.files.has(id)), ...recordings];

export abstract class StoreSaved extends StoreViews {
  // Holds this tab's lock for as long as the page lives. A duplicated tab
  // starts with this one's session storage, id included, and takes another.
  protected holdTab(): Promise<void> {
    this._tabHeld ??= (async () => {
      const locks = webLocks();
      if (!locks) return;
      for (;;) {
        const got = await new Promise<boolean>((resolve) => {
          locks.request(TAB_LOCK + this._tab, { ifAvailable: true }, (lock) => {
            if (lock) this.answerWindows();
            resolve(lock != null);
            return lock == null ? Promise.resolve() : new Promise(() => {});
          }).catch(() => resolve(true));
        });
        if (got) return this.labelWindow();
        this._tabKept = false;
        this._tab = this.newTab();
      }
    })();
    return this._tabHeld;
  }

  // For kept_drafts.ts: this tab's id in the keys of what it keeps, and those
  // of `tabs` whose records it may take, its own and closed ones'.
  get tab() { return this._tab; }
  async freeTabs(tabs: string[]) {
    await this.holdTab();
    const open = webLocks() && !this._secondCopy && (await this.heldLocks()).map(({ name }) => name);
    return tabs.filter((tab) => tab === this._tab || (open && !open.includes(TAB_LOCK + tab)));
  }
  get keepsDrafts() { return !!this._outboxDb.indexed; }
  // The ids of this person's files in write boxes, and the keys of the drafts
  // with words, in the open workspace or in `all`.
  protected async draftsKept(all: boolean) {
    const { server, person, accountId } = this;
    const read = this.keepDrafts().then(() => keptDrafts((s, account, user) => s === server && user === person && (all || account === accountId)));
    return Promise.race([read, new Promise<never>((_, reject) => setTimeout(reject, HOLD_WAIT, new Error(UNCHECKED)))]);
  }

  private _unlabel?: () => void;
  // After every change of the open workspace, also to none.
  protected relabelWindow() { void this._tabHeld?.then(() => this.labelWindow()); }
  private labelWindow() {
    this._unlabel?.();
    const open = new Promise<void>((resolve) => { this._unlabel = resolve; });
    const drafts = [...this.trayDrafts].filter(([, draft]) => waitingIn(draft).length).map(([key]) => key);
    const holds = [...this._unkept.keys(), ...drafts].map((key) => key.split("|")).filter(([server]) => server === this.server).map(([, account]) => account);
    const workspaces = new Set([this.accountId ?? "", ...holds]);
    webLocks()?.request(`${WINDOW_LOCK}${this._tab}|${[...workspaces].join("|")}`, {}, () => open).catch(() => {});
  }

  // Never closed: the others expect an answer for as long as the lock is held.
  private answerWindows() {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(WINDOWS);
    channel.onmessage = ({ data }: MessageEvent<HeldAsk | HeldAnswer>) => {
      if (!("ask" in data)) return;
      const { ask, server, person } = data;
      this.unkeptHere(server, person)
        .then((unsent) => channel.postMessage({ answer: ask, tab: this._tab, held: [...this.heldHere(server, person)], unsent } satisfies HeldAnswer))
        .catch((e) => console.warn("Another window's question could not be answered", e));
    };
  }

  private async heldLocks() { return ((await webLocks()?.query())?.held ?? []).map(({ name = "", clientId }) => ({ name, clientId })); }

  // The windows that didn't answer when last asked.
  private _silent: SilentWindow[] = [];

  // The ids of the files only the other windows hold, for the open workspace or
  // for `all`, and the changes only they have for any. `silent`: the windows
  // that didn't answer, so there may be more. The ones in `known` aren't waited for.
  protected async heldElsewhere(all: boolean, known: SilentWindow[] = []): Promise<{ files: string[]; unsent: Unkept; silent: SilentWindow[] }> {
    const { server, person, accountId } = this;
    const locks = webLocks();
    if (!server || !person || !locks || typeof BroadcastChannel === "undefined") return { files: [], unsent: [], silent: [] };
    await this.holdTab();
    const silent = new Map((await this.otherWindows(all)).map((w) => [w.tab, w]));
    this._silent = [];
    if (!silent.size) return { files: [], unsent: [], silent: [] };
    const waited = () => [...silent.values()].some((w) => !known.some(sameWindow(w)));
    const channel = new BroadcastChannel(WINDOWS);
    const ask = crypto.randomUUID();
    const files: string[] = [];
    const unsent: Unkept = [];
    const answered = new Promise<void>((resolve) => {
      channel.onmessage = ({ data }: MessageEvent<HeldAsk | HeldAnswer>) => {
        if (!("answer" in data) || data.answer !== ask || !silent.has(data.tab)) return;
        for (const [account, ids] of data.held) if (all || account === accountId) files.push(...ids);
        // It didn't say whether it has changes, so it stays among the silent ones.
        if (!data.unsent) return;
        unsent.push(...data.unsent);
        silent.delete(data.tab);
        if (!waited()) resolve();
      };
    });
    channel.postMessage({ ask, server, person } satisfies HeldAsk);
    if (waited()) await within(answered, HOLD_WAIT);
    channel.close();
    // One that closed meanwhile has nothing in memory any more.
    if (silent.size) {
      const open = new Set((await this.heldLocks()).map(({ name }) => name));
      for (const tab of silent.keys()) if (!open.has(TAB_LOCK + tab)) silent.delete(tab);
    }
    this._silent = [...silent.values()];
    return { files, unsent, silent: this._silent };
  }

  // The other windows that may have something unsent of the open workspace, or
  // of any for `all`.
  private async otherWindows(all: boolean): Promise<SilentWindow[]> {
    const { server, accountId } = this;
    const held = await this.heldLocks();
    const nameOf = (id: string | null | undefined) => this.accounts.find((a) => a.id === id)?.name ?? "";
    const windows = held.filter(({ name }) => name.startsWith(TAB_LOCK) && name !== TAB_LOCK + this._tab).map((lock) => {
      const tab = lock.name.slice(TAB_LOCK.length);
      const label = `${WINDOW_LOCK}${tab}|`;
      const locks = held.filter(({ name, clientId }) => name.startsWith(label) || (lock.clientId != null && clientId === lock.clientId)).map(({ name }) => name);
      const workspaces = locks.find((name) => name.startsWith(label))?.slice(label.length).split("|");
      const workspace = workspaces?.[0];
      const window = { tab, workspace, name: nameOf(workspace), left: all || workspace === accountId ? "" : nameOf(accountId), locks };
      return { window, may: all || !workspaces || workspaces.includes(accountId ?? "") };
    });
    if (windows.every(({ may }) => may)) return windows.map(({ window }) => window);
    // What a window kept for a workspace before it opened another one. Where
    // the keys can't be read, changesWaiting says so.
    const keys = await Promise.race([this._outboxDb.keys().catch(() => []), new Promise<string[]>((resolve) => setTimeout(resolve, HOLD_WAIT, []))]);
    return windows.filter(({ window: { tab }, may }) => may || keys.some((key) => key.startsWith(`${server}|${accountId}|`) && key.endsWith(`|tab-${tab}`))).map(({ window }) => window);
  }

  // What this window has for `person` in memory only, in any workspace, once
  // the saves under way are done.
  private async unkeptHere(server: string, person: string): Promise<Unkept> {
    await this.saveNow();
    const item = (e: Entry) => [e.kind, "id" in e ? e.id : "", e.at].join("|");
    const lists = new Map([...this._unkept].map(([key, list]) => [key, list.map(item)]));
    const { accountId, outbox } = this;
    if (accountId && this.server === server && (this.person ?? person) === person) {
      const base = `${server}|${accountId}|${person}`;
      const kept = this._outboxKey != null && this._outboxText !== undefined && this._savedSeq === this._saveSeq;
      if (outbox.length && !kept) lists.set(this._outboxKey ?? `${base}|tab-${this._tab}`, outbox.map(item));
      const captures = this.captureChat.onlyHere;
      if (captures.length) lists.set(`${base}|${KEPT}|${this._tab}`, captures);
    }
    return [...lists].filter(([key]) => {
      const [s, account, user] = key.split("|");
      return s === server && this.keptFor(server, account, user, person);
    });
  }

  // Reads this tab's kept outbox, after taking over those of closed tabs
  // for the same workspace and person, merged in the order the writes were
  // made. Without the Web Locks API no tab can tell another is closed, so
  // only an earlier version's outbox and those this tab left are taken.
  // `taken` is the writes taken over, in the order they were made.
  // `takeOnly`: this tab's own is read only when there is something to take.
  protected async readOutbox(key: string, takeOnly = false): Promise<{ text: string | null; taken: unknown[] }> {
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
  protected async takeClosedTabs() {
    const key = this._outboxKey;
    if (key == null || !webLocks() || inTauri() || this._secondCopy || this._outboxUnread) return;
    const generation = this._generation;
    // A save in flight would write this tab's outbox back without the
    // writes taken over, after their tab's copy is gone.
    await within(this.savesDone(), HOLD_WAIT);
    if (this.stale(generation) || key !== this._outboxKey) return;
    this._outboxTaking = true;
    const { text, taken } = await this.readOutbox(key, true).finally(() => { this._outboxTaking = false; });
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
  protected unknownIsMine(base: string) {
    const [server, account, user] = base.split("|");
    const last = this.read(lastPerson(server, account));
    return last === user || last === `${UNKNOWN_PERSON}:${this.read("session_mark")}`;
  }

  // Changes with every sign-in: writes kept in a session whose person was
  // never known are that session's.
  protected sessionMark() {
    let mark = this.read("session_mark");
    if (!mark) this.write("session_mark", (mark = crypto.randomUUID()));
    return mark;
  }

  // Who makes a write now, kept with one that waits outside the outbox: the
  // person, or their session until the app knows who they are.
  get writer() {
    return this.personId() ?? `${UNKNOWN_PERSON}:${this.sessionCurrent ? this.sessionMark() : ""}`;
  }
  // The `writer` of this session's writes from before the app knew the person.
  get sessionWriter() {
    return this.sessionCurrent ? `${UNKNOWN_PERSON}:${this.read("session_mark")}` : null;
  }
  // Whether the person signed in now made a write kept with `writer`. Null
  // when no one can be found to have made it: its session ended before the
  // app knew the person.
  wrote(writer: string): boolean | null {
    if (!writer.startsWith(`${UNKNOWN_PERSON}:`)) return writer === this.personId();
    const session = this.sessionWriter;
    return session === null ? false : writer === session || null;
  }

  // Persistence ------------------------------------------------------------

  // One object per page while it is unchanged, so its sealed form is reused.
  private withoutBody = new WeakMap<Page, Page>();
  private pagesToKeep(): Page[] {
    const pages = [...this.pages.values()];
    if (!this.textsKept.size && this._textRoom === Infinity) return pages;
    const waiting = new Set(this.outbox.flatMap((e) => ("id" in e ? [e.id] : [])));
    const mayDrop = (page: Page) => page.body != null && !page.locked && !waiting.has(page.id);
    const drop = new Set(pages.filter((page) => mayDrop(page) && this.textsKept.get(page.id) === page.updated_at));
    if (this._textRoom < Infinity) {
      const loaded = new Map([...this._loaded].map((id, i) => [id, i + 1]));
      const at = (page: Page) => loaded.get(page.id) ?? 0;
      let room = this._textRoom;
      for (const page of pages.filter((p) => mayDrop(p) && !drop.has(p))
        .sort((a, b) => at(b) - at(a) || (b.updated_at ?? "").localeCompare(a.updated_at ?? ""))) {
        if ((room -= page.body!.length) < 0) drop.add(page);
      }
    }
    return pages.map((page) => {
      if (!drop.has(page)) return page;
      let short = this.withoutBody.get(page);
      if (!short) {
        const { body: _, ...rest } = page;
        this.withoutBody.set(page, (short = rest as Page));
      }
      return short;
    });
  }

  // The notes whose text the server gave since the workspace opened, the last
  // one at the end.
  private _loaded = new Set<string>();
  // How much note text the copy may hold, once a whole one didn't fit.
  private _textRoom = Infinity;

  // Keeps the text just loaded for a note in the copy on this device, written
  // once for a run of notes.
  protected keepLoaded(id: string) {
    this._loaded.delete(id);
    this._loaded.add(id);
    const generation = this._generation;
    this._recordsDue = () => {
      if (this.stale(generation)) return;
      void this.snapshot();
      this.writeRecords();
    };
    this.recordsLater();
  }

  // Halves the note text in the next copy. False when it holds none already.
  private lessText(account: string) {
    if (account !== this.accountId || !this.sessionCurrent || !this._textRoom) return false;
    const kept = Math.min(this._textRoom, this.pagesToKeep().reduce((sum, page) => sum + (page.body?.length ?? 0), 0));
    this._textRoom = kept < 100_000 ? 0 : Math.floor(kept / 2);
    return true;
  }

  // `pages` with the text that another tab wrote to the copy since this one
  // did, for the notes this tab has not loaded. It has them loaded from then
  // on, so that its later saves keep the text too.
  private withOthersText(account: string | null, pages: Page[]): Page[] {
    const copy = account && this._textRoom === Infinity ? this.read(this.copyKey("snapshot", account)) : null;
    if (!copy || copy === this._snapshot) return pages;
    try {
      const theirs = new Map((JSON.parse(copy).pages as Page[]).map((page) => [page.id, page]));
      return pages.map((page) => {
        const { body, updated_at } = (page.body == null && !page.locked && theirs.get(page.id)) || {};
        if (body == null || updated_at !== page.updated_at) return page;
        const known = this.pages.get(page.id);
        if (account === this.accountId && known && known.body == null && known.updated_at === updated_at) this.pages.set(page.id, { ...known, body });
        return { ...page, body };
      });
    } catch {
      return pages;
    }
  }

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
      pages: this.pagesToKeep(),
      focusSessions: [...this.focusSessions.values()],
      notifications: [...this.notifications.values()],
      calendars: [...this.calendars],
      adopted: [...this.adopted],
      partLists: [...this.partLists],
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
    const found = keys.takeRecorded();
    let sealer = keys.loaded && account && !found ? keys.sealer() : null;
    const encrypts = (s: Sealer | null) => ({ pages: (s ?? keys).encrypted(CORE, "pages"), calendar_events: (s ?? keys).encrypted(CORE, "calendar_events") });
    // The feed's place is kept with the records it brought, never ahead of
    // them; a copy that could not be saved makes the next start refresh.
    const cursor = this._tagCursor ?? this._cursor;
    const store = (text: string | null) => {
      if (!account) return;
      if (text != null && (text === this._snapshot || this.saveCopy(account, text))) this.writeCopy("cursor", cursor, account);
      // Too large: made again with the text of fewer notes.
      else if (text != null && this.lessText(account)) void this.snapshot();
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
      // Not over the copy before once another window recorded the encryption.
      this._recordsDue = () => store(keys.recordedSealed(account) ? null : this.savedText({ ...data, pages: this.withOthersText(account, data.pages) }, new Map()));
      this.recordsLater();
      this._savedSeq = seq;
      return this._outboxWrites;
    }
    // This save writes newer records; a plain one still waiting is older.
    this._recordsDue = null;
    this._saving = this._saving.then(async () => {
      if (waiting) {
        await keysFor(this).ready(found).catch(() => {});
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
  protected saveCopy(account: string, text: string) {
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
  protected get sealedHere() {
    return this._unopened.size > 0 || this.outbox.some((e) => e.sealed) || [...this.pages.values()].some((p) => p.locked) || this.cachedEvents().some((e) => e.locked);
  }

  // Writes the outbox where it is kept, apart from the snapshot. A failed
  // write is reported once, as the changes not yet sent would not survive
  // a restart.
  // A write that had to be sealed and could not be stays in memory with
  // every write after it, so the kept ones still go in order.
  protected keepOutbox(key: string | null, outbox: Entry[], swaps: Map<object, unknown>) {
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
      // Of a workspace that this window has left: a sealed save can end late.
      if (key !== this._outboxKey) this.relabelWindow();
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
    this._outboxWaiting++;
    this._outboxWrites = this._outboxWrites
      // Writes the newest text, not the one from when this was queued, because
      // the write removes the copy that leaveOutbox made of the newest.
      .then(() => db.write(key, key === this._outboxKey && this._outboxText !== undefined ? this._outboxText : value))
      .finally(() => { this._outboxWaiting--; })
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

  // Keeps the outbox at once when the page may end before its last write is
  // on the disk. Answers false when it doesn't hold every change.
  protected leaveOutbox(): boolean {
    const key = this._outboxKey;
    const db = this._outboxDb;
    if (key == null || !db.leave) return true;
    if (this._unkept.has(key)) return false;
    // A save that is still sealing text would finish too late. Without text to
    // seal, the outbox can be kept as it is.
    if (this._savedSeq !== this._saveSeq || this._outboxText === undefined) {
      if (this.outbox.some((e) => !e.sealed && splitEntry(e))) return false;
      this.keepOutbox(key, [...this.outbox], new Map());
    }
    if (!this._outboxWaiting) return true;
    // `_outboxText` lacks the writes being taken over.
    if (this._outboxTaking || this._outboxText === undefined) return false;
    return db.leave(key, this._outboxText);
  }

  // Says once that unsent changes exist only in memory.
  protected atRisk() {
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
      void this.attachments.resume();
    })().finally(() => { if (this._outboxLoad === load) this._outboxLoad = null; });
    this._outboxLoad = load;
    return load;
  }

  // Drops the records made on this device whose create no outbox for
  // `base` holds: the app ended after the offline copy was saved but before
  // the outbox was. Never kept, the write is gone; if it reached the server
  // anyway, the change feed brings the server's record.
  protected async dropUnqueued(base: string): Promise<boolean> {
    if (this._outboxUnread) return false;
    const queued = new Set<string>();
    const note = (text: string | null) => { for (const [id] of (text ?? "").matchAll(LOCAL_IDS)) queued.add(id); };
    for (const key of await this._outboxDb.keys()) {
      // The capture chat's list names notes but holds no write.
      if (key === `${base}|${TO_RUN}`) continue;
      if (key === base || key.startsWith(`${base}|`)) note(await this._outboxDb.read(key));
    }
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
  get unsaved() { return this.writesUnsaved || this.captureChat.unkept; }
  // The files held only in memory that leaving this workspace loses: those not
  // uploaded yet that this device doesn't keep. The ones waiting in write
  // boxes last until sign-out.
  heldFiles(signOut: boolean) { return this.heldIds(signOut).length; }
  private heldIds(signOut: boolean) {
    const waiting = signOut ? [...this.trayDrafts.values()].flatMap(waitingIn) : [];
    return [...this.attachments.uploads.filter((u) => !u.kept && u.file).map(({ id }) => id), ...waiting];
  }
  // The person whose files this device keeps, or null while that isn't known.
  // With no workspace open only `signed_in_user` names them.
  protected get person() {
    return this.me?.user?.id ?? this._outboxKey?.split("|")[2] ?? (this.sessionCurrent ? this.read("signed_in_user") : null);
  }
  // This person's files, kept by any window, without the ones sent or
  // discarded whose copy couldn't be deleted. "unread" when this device can't
  // read them, null when it doesn't answer or the person isn't known.
  private async keptFiles() {
    const { server, person } = this;
    if (!person) return null;
    const dropped = this.attachments.dropped();
    const read = keptWhere((s, account, user, id) => s === server && user === person && !dropped.has([s, account, user, id].join("|"))).catch(() => "unread" as const);
    return Promise.race([read, new Promise<null>((resolve) => setTimeout(resolve, HOLD_WAIT, null))]);
  }
  protected notesOf(account: string) {
    return account === this.accountId ? "your notes" : `the notes of ${this.accounts.find((a) => a.id === account)?.name || "another workspace"}`;
  }
  protected boxEntries(entries: [string, string[]][]): BoxEntry[] {
    return entries.flatMap(([account, ids]) => ids.map((id) => ({ id, notes: this.notesOf(account) })));
  }
  // What leaving the open workspace, or `all` of them, deletes unsent.
  async unsendable(all: boolean): Promise<Unsendable> {
    const { attachments, accountId, phone } = this;
    const kept = await this.keptFiles();
    const files = (Array.isArray(kept) ? kept : []).filter((f) => (all || f.account === accountId) && attachments.unreadable.has(f.id)).map((f) => f.id);
    const box = phone?.refused.size ? await this.boxWaiting(all).catch(() => null) : null;
    const entries = this.boxEntries(box?.entries ?? []).filter(({ id }) => phone!.refused.has(id));
    // As they are now: one may have closed or opened another workspace since.
    const windows = this._silent.length ? (await this.otherWindows(all)).filter(({ tab }) => this._silent.some((w) => w.tab === tab)) : [];
    const { damaged, unread } = await this.changesWaiting(all, windows).catch(() => ({ damaged: [], unread: false }));
    const drafts = await this.draftsKept(all).catch(() => ({ files: [], words: [] }));
    return { drafts: [...drafts.files, ...drafts.words], files, entries, changes: damaged, windows, unchecked: [...(kept === "unread" ? ["files" as const] : []), ...(unread ? ["changes" as const] : [])] };
  }
  // The person's changes that wait on this device for the open workspace, or
  // for `all` they are in, but not those `pending` counts: another window's,
  // and captures that aren't in a note (the open workspace's are `entries`).
  // Nor those of the windows in `except`. `unsent`: what the others have in
  // memory only, which may also be in part on the device.
  // `damaged`: the keys of the lists that this device can't open. `unread`:
  // IndexedDB can't be read, so only the lists in localStorage count. readOutbox
  // takes a closed tab's changes over only with Web Locks. Of the browsers with
  // the crypto.randomUUID that the app needs, only Firefox 95 doesn't have them.
  protected async changesWaiting(all: boolean, except: SilentWindow[] = [], unsent: Unkept = []) {
    const { server, person, accountId } = this;
    if (!server || !person || !accountId) throw new Error(CHANGES_UNCHECKED);
    // Another window may have joined or left one since this one asked.
    const mine = new Set([accountId, ...(all ? (await this.api.me()).accounts.map((a) => a.id) : [])]);
    let unread = this._outboxUnread;
    const count = async (db: OutboxDb) => {
      await this.savesDone();
      await this.captureChat.settled;
      const waiting = new Map<string, number>();
      const damaged: string[] = [];
      const entries = new Map<string, { n: number; text: string | null }>();
      const add = (account: string, n: number) => { if (n) waiting.set(account, (waiting.get(account) ?? 0) + n); };
      const lists = new Map<string, number | null>();
      const texts = new Map<string, string | null>();
      for (const key of await db.keys()) {
        const text = await db.read(key);
        texts.set(key, text);
        lists.set(key, unsentIn(text));
      }
      for (const [key, entries] of this._unkept) lists.set(key, (lists.get(key) ?? 0) + entries.length);
      for (const [key, items] of unsent) lists.set(key, Math.max(lists.get(key) ?? 0, items.length));
      for (const [key, n] of lists) {
        const [s, account, user, name] = key.split("|");
        if (s !== server || !mine.has(account) || !this.keptFor(server, account, user, person)) continue;
        // Not the other lists kept for the person (keptKey).
        if (name != null && name !== KEPT && !name.startsWith("tab-")) continue;
        if (except.some(({ tab }) => name === `tab-${tab}`)) continue;
        if (n == null) damaged.push(key);
        else if (name === KEPT && account === accountId) { if (n) entries.set(key, { n, text: texts.get(key) ?? null }); }
        else if (key !== this._outboxKey) add(account, n);
      }
      return { waiting, damaged, entries };
    };
    const read = count(this._outboxDb).catch(() => { unread = true; return count(storageOutbox(this.storage)); });
    const counted = await Promise.race([read.catch(() => null), new Promise<null>((resolve) => setTimeout(resolve, HOLD_WAIT, null))]);
    if (!counted) throw new Error(CHANGES_UNCHECKED);
    const { waiting, damaged } = counted;
    let entries = this.captureChat.onlyHere.length;
    for (const [key, { n, text }] of counted.entries) {
      const sealed = text && JSON.parse(text).sealed;
      if (sealed && (await this.cantOpenEntries(sealed))) damaged.push(key);
      else entries += n;
    }
    return { waiting, damaged, entries, unread };
  }
  // Whether this device can't open the open workspace's sealed list of captures
  // that aren't in a note. False until the server says which keys it has.
  private cantOpenEntries(sealed: { ciphertext: string; key_version: number }) {
    const cant = keysFor(this).cantOpenKept({ id: KEPT_ID, extension_id: CORE, collection: "pages", ...sealed }).catch(() => false);
    return Promise.race([cant, new Promise<false>((resolve) => setTimeout(resolve, HOLD_WAIT, false))]);
  }
  // Whether what is kept for `user`, who may be unknown, is `person`'s.
  protected keptFor(server: string, account: string, user: string, person: string) {
    return user === person || (user === UNKNOWN_PERSON && this.unknownIsMine(`${server}|${account}|${person}`));
  }
  // What waits in the phone's capture box, for the open workspace or for `all`.
  protected async boxWaiting(all: boolean) {
    const { server, person, accountId, phone } = this;
    if (!phone) return { entries: [], drafts: [] };
    const { entries, drafts } = server && person && (all || accountId) ? await phone.waiting(server, person, all ? undefined : accountId!) : {};
    if (!entries || !drafts) throw new Error(UNCHECKED);
    return { entries: Object.entries(entries), drafts };
  }
  // The files not uploaded yet, in the open workspace or in `all`: how many
  // wait in each workspace, how many of the open one's `locked` this device
  // has no key for or, `unconfirmed`, couldn't ask about yet, and how many
  // damaged ones the person wasn't told of. `fault`: the server's error, where
  // that is why it couldn't ask. `unread`: the kept ones couldn't be
  // read, so only those this window knows count.
  // Not the files that a window in `except` is uploading.
  protected async filesWaiting(all: boolean, told: string[], except: SilentWindow[]) {
    const { server, person, accountId, attachments } = this;
    const kept = await this.keptFiles();
    if (!kept || !server || !person) throw new Error(UNCHECKED);
    const unread = kept === "unread";
    const waiting = new Map<string, number>();
    const add = (account: string, n: number) => { if (n && (all || account === accountId)) waiting.set(account, (waiting.get(account) ?? 0) + n); };
    let locked = 0;
    let unconfirmed = 0;
    let fault = "";
    let untold = 0;
    for (const { account, id } of unread ? this.keptHere : kept) {
      if (except.some(({ locks }) => locks.includes(uploadLock(id)))) continue;
      if (!attachments.unreadable.has(id)) {
        add(account, 1);
        const missing = account === accountId ? attachments.locked.get(id) : undefined;
        if (missing === true) locked++;
        else if (missing != null) {
          unconfirmed++;
          if (missing) fault = missing;
        }
      } else if ((all || account === accountId) && !told.includes(id)) untold++;
    }
    for (const [account, ids] of this.heldHere(server, person)) add(account, ids.length);
    return { waiting, locked, unconfirmed, fault, untold, unread };
  }
  // This window's uploads that this device keeps.
  private get keptHere() {
    const account = this.accountId;
    return account ? this.attachments.uploads.filter((u) => u.kept).map(({ id }) => ({ account, id })) : [];
  }
  // The ids of the files only this window holds for `person`, per workspace.
  // Those added before it knew the person count for whoever asks.
  private heldHere(server: string, person: string) {
    const held = new Map<string, string[]>();
    const add = (account: string, ids: string[]) => { if (ids.length) held.set(account, [...(held.get(account) ?? []), ...ids]); };
    if (this.accountId && this.server === server && (this.person ?? person) === person) add(this.accountId, this.heldIds(false));
    for (const [key, draft] of this.trayDrafts) {
      const [s, account, user] = key.split("|");
      if (s === server && user === person) add(account, waitingIn(draft));
    }
    return held;
  }
  // The ids of the files that sign-out loses: also those kept for this person's
  // other workspaces, and those only another window holds, as it is signed out too.
  // Until the person is known, sign-out deletes none of the kept ones.
  // `changes`: those that a window couldn't keep on this device. `later`: how
  // many of this window's sync at the next sign-in instead.
  // Null when this device can't list the kept files or a window doesn't answer.
  async lostBySignOut() {
    // In this order: a file or change is no longer held once it is kept.
    const theirs = await this.heldElsewhere(true).catch(() => null);
    const { server, person } = this;
    const timeout = new Promise<null>((resolve) => setTimeout(resolve, HOLD_WAIT, null));
    const [kept, unkept, drafts] = await Promise.all([
      person ? this.keptFiles() : [],
      server && person ? Promise.race([this.unkeptHere(server, person).catch(() => null), timeout]) : [],
      this.draftsKept(true).catch(() => null)
    ]);
    if (!Array.isArray(kept) || !unkept || !drafts || !theirs || theirs.silent.length) return null;
    // Not the open workspace's while they have no key: leaving gives them one (runLeave).
    const open = this._outboxKey ?? `${server}|${this.accountId}|${person}|tab-${this._tab}`;
    const mine = this._outboxKey == null ? unkept.filter(([key]) => key !== open) : unkept;
    const own = mine.find(([key]) => key === open)?.[1].length ?? 0;
    return {
      files: [...new Set([...kept.map(({ id }) => id), ...this.heldIds(true), ...theirs.files, ...drafts.files])],
      changes: [...[...mine, ...theirs.unsent].flatMap(([key, items]) => items.map((item) => `${key}|${item}`)), ...drafts.words],
      later: Math.max(0, this.outbox.length - own)
    };
  }
  // Closing now would lose something.
  get losesOnClose() { return this.unsaved || this.heldFiles(true) > 0; }
  // A write box has words or links in memory only, or a file is held.
  get holdsDraft() {
    return this.heldFiles(true) > 0 || [...this.trayDrafts.values()].some((draft) => !draft.kept.words && !!(draft.text[0]().trim() || draft.links[0]().length || [...draft.answers.values()].some(({ words }) => words[0]().trim())));
  }
  private get writesUnsaved() { return this._savedSeq !== this._saveSeq || (this._outboxKey == null && this.outbox.length > 0) || this._unkept.size > 0; }

  // Whether every change made so far is kept on this device or sent, once
  // the saves under way are done.
  async writesKept() {
    await this._outboxLoad;
    await this.savesDone();
    return !this.writesUnsaved && !this.outboxAtRisk;
  }

  // Every save started so far has written. A save that a newer one replaces
  // while it seals writes nothing, so the newer one is waited for too, up to
  // SAVE_PASSES times: saves that keep starting would otherwise never let
  // this return.
  protected async savesDone() {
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
    const drafts = this.keepDrafts();
    this.writeRecords();
    this.dispatchEvent(new Event("save-drafts"));
    if (closing) {
      this.commitHolds(true);
      // Records without a deleted one would hide it here for good while the
      // server, never asked, still has it.
      if (!this.leaveOutbox()) this._recordsDue = null;
    }
    // A capture message being written queues its note write first. A load
    // of the kept outbox in progress saves it with the queued writes.
    return (this.captureChat.keepsPending ? within(this.captureChat.settled, HOLD_WAIT) : Promise.resolve())
      .then(() => this._outboxLoad)
      .then(() => this.savesDone())
      .then(() => (this.captureChat.keepsPending ? within(this.captureChat.keeping, HOLD_WAIT) : undefined))
      .then(() => within(drafts, HOLD_WAIT));
  }

  // Waits RECORDS_DELAY from this change, then for an idle moment, to write
  // the records copy; a newer change starts the wait again. A crash before
  // then loses nothing: the kept outbox is replayed at start.
  protected recordsLater() {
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
  protected writeRecords() {
    this._recordsWait?.();
    this._recordsWait = null;
    const due = this._recordsDue;
    this._recordsDue = null;
    due?.();
  }

  // The snapshot's JSON with each record in `swaps` written as its sealed
  // form, and each record still unopened as the form it was restored from.
  protected savedText(data: object, swaps: Map<object, unknown>) {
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
  protected async sealedRecords(data: { pages: Page[]; today: Today | null; calendars: [string, Calendar][]; outbox: Entry[] }, sealing: Record<Sealable, boolean>, sealer: Sealer | null, account: string | null) {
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
  protected async sealText(record: object, collection: Sealable, id: string | null, text: Record<string, unknown>, sealer: Sealer | null): Promise<SavedSeal> {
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
  protected async sealHeld(record: object, account: string, collection: Sealable, text: Record<string, unknown>): Promise<SavedSeal> {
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
  protected adoptOldCopy() {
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
    takeMerges(this.accountId && part("merges"));
    this._snapshot = old ? null : raw;
    this._cursor = raw ? Number(part("cursor") || 0) : 0;
    this.members = [];
    this.sheets.clear();
    this.loadedAgents = null;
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
      this.partLists = new Set(data.partLists);
      this.replaceRecords(this.projects, data.projects || []);
      this.replaceRecords(this.pages, (data.pages || []).filter(kept).map((p: Page) => this.unopened(p, PAGE_FIELDS)));
      this.replaceRecords(this.routines, data.routines || []);
      this.replaceRecords(this.focusSessions, data.focusSessions || []);
      this.replaceRecords(this.notifications, data.notifications || []);
      this.calendars = new Map(Array.isArray(data.calendars) ? data.calendars.map(([k, c]: [string, Calendar]) => [k, { ...c, days: days(c.days) }]) : []);
      // App 0.1.11 and older could save an id that leads to itself (see adopt).
      this.adopted = new Map(Array.isArray(data.adopted) ? data.adopted.filter(([local, id]: [string, string]) => local !== id) : []);
      this.accounts = this.me?.accounts || [];
    } catch {
      this.writeCopy("snapshot", null);
    }
  }

  // The records copy is written a moment after a change (see snapshot), so
  // one kept from before a crash can lack writes the kept outbox holds. They
  // are made again, in order, so what is shown is what will be sent: an edit
  // on top of an older body would otherwise replace the lost one.
  protected replayKept(entries: Entry[]) {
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
  protected unopened<T extends object>(record: T, fields: readonly string[]): T {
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

  protected async runOpenSaved() {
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
    this.partLists.clear();
    this.calendars.clear();
    this.answeredEvents.clear();
    this._unopened = new Map();
    this._sealedEvents.clear();
    this._loaded.clear();
    this._textRoom = Infinity;
    this._savedSeq = ++this._saveSeq;
    for (const map of [this.tasks, this.projects, this.pages, this.routines, this.focusSessions, this.notifications, this.notices] as Map<string, unknown>[]) map.clear();
    this._snapshot = null;
  }

  // Replaces a map with the server's list, keeping records that are still
  // waiting to be sent, or were answered while a refresh asked for the list.
  protected replaceRecords<T extends { id: string }>(map: Map<string, T>, records: T[]) {
    const waiting = new Map([...map].filter(([id]) => this.answered?.has(id) || this.outbox.some((e) => (isCreate(e) ? madeIds(e).includes(id) : "id" in e && e.id === id))));
    map.clear();
    for (const record of records) if (!this.heldBack(record.id) && !this.unansweredId(record.id)) map.set(record.id, record);
    for (const [id, record] of waiting) map.set(id, record);
  }
}
