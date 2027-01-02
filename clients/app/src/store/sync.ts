import { Api, ApiError } from "../api";
import type { Change, Me, Page, Task } from "../types";
import { dayOf } from "../zone";
import { CORE, keysFor, loadedKeys } from "../collection_keys";
import { retryStored } from "../note_words";
import { takeBootMe } from "../boot_me";
import { editingText, withApprovals, withViews } from "./shared";
import { StoreSession } from "./session";
import { Live } from "../live";
import { desktopKeys } from "../platform";
import { INK_TYPES, inkChanged } from "../ink/feed";
import { nextTask } from "../next_task";
import { isHidden } from "../kept";
import { reportedRoute, screenReport, type ScreenReport } from "../screen_report";
import type { Store } from "../store";

// Presence: the first sync after a key or pointer press tells the server the
// member used this device, at most once a minute. No timer of its own. The
// listeners go on at the first sync: a module side effect would stop the
// bundler merging this chunk.
const REPORT_EVERY = 60_000;
const TODAY_EVERY = 5 * 60_000;
let usedAt = 0;
let reportedAt = -1;
function usedSinceReport() {
  if (reportedAt < 0) {
    reportedAt = 0;
    for (const type of ["pointerdown", "keydown"]) globalThis.addEventListener?.(type, () => { usedAt = Date.now(); }, { capture: true, passive: true });
  }
  if (usedAt <= reportedAt || Date.now() - reportedAt < REPORT_EVERY) return false;
  reportedAt = Date.now();
  return true;
}

export abstract class StoreSync extends StoreSession {
  // The server's live stream. A change notice syncs at once, so the 5 s
  // sync while the window has focus is left out while it is open; the 30 s
  // one stays, for what comes without a notice.
  readonly live = new Live(() => this.liveTarget(), {
    up: () => {
      this.syncSoon();
      this.ai.heard();
      this.workWatch?.changed();
      this.tellRuns(null);
      this.tellChannels(null);
      this.tellSheets();
    },
    down: () => {
      this.ai.heard();
      this.workWatch?.down();
    },
    working: () => this.workWatch?.changed(),
    needs: () => this.needsChanged(),
    channel: (id) => {
      this.tellChannels(id);
      // A first message or a first project channel has Channels shown.
      if (this.me?.account.channels === false) {
        this.meBehind = true;
        this.syncSoon();
      }
    },
    changes: (cursor) => {
      if (cursor > this.cursor) this.syncSoon();
    },
    // A workflow run or a booking request ended with no thread here that
    // follows it: what Needs you counts may have changed.
    run: (piece) => {
      if (!this.ai.piece(piece) && piece.status !== "running") this.needsChanged();
      this.tellRuns(piece.id);
    },
    missed: () => {
      this.syncSoon();
      this.ai.heard();
      this.ai.refreshQuestions();
      this.needsChanged();
      this.workWatch?.changed();
      this.tellRuns(null);
      this.tellChannels(null);
    }
    // Reminders come over the stream, so the desktop app keeps it while its
    // window is hidden. The launcher window and a second running copy don't:
    // the first copy's main window shows the reminders.
  }, () => desktopKeys() && !this._secondCopy);
  // Set by working.ts, which loads later, while something shows its rows.
  workWatch: { changed(): void; down(): void } | null = null;
  // Told the id of each run the stream names, or null when any of them may
  // have changed.
  readonly runWatch = new Set<(id: string | null) => void>();
  private tellRuns(id: string | null) {
    for (const tell of [...this.runWatch]) tell(id);
  }
  // Told the id of a channel that has something new, or null when any of them may.
  readonly channelWatch = new Set<(id: string | null) => void>();
  private tellChannels(id: string | null) {
    for (const tell of [...this.channelWatch]) tell(id);
  }
  // Told when a note was changed somewhere other than on this device.
  readonly noteWatch = new Set<() => void>();
  private tellNotes() {
    for (const tell of [...this.noteWatch]) tell();
  }
  // The sheets on screen, asked for again where another device may have pressed.
  readonly sheetWatch = new Set<() => void>();
  private tellSheets() {
    for (const tell of this.sheetWatch) tell();
  }
  private needsAsked = false;

  // Proposals and `GET /needs` asked again, once for a burst of run ends.
  // With AI off too: workflow tool steps and task agents need no model.
  protected needsChanged() {
    if (this.needsAsked) return;
    this.needsAsked = true;
    nextTask(() => {
      this.needsAsked = false;
      this.tellSheets();
      void this.ai.loadProposals(true);
      void import("../needs").then((m) => m.refreshWaiting(this as unknown as Store));
    });
  }
  // Needs you asked for again where a change after `cursor`, which a refresh
  // passed over, may be about it. Not after every refresh: one follows each
  // accepted AI change, and the answers redraw the row that has the focus.
  private async needsSince(cursor: number, generation: number) {
    const feed = await this.api.changes(cursor, false).catch(() => null);
    if (this.stale(generation)) return;
    if (!feed || feed.reset || feed.more || feed.changes.some((change) => change.type === "LeftOffItem")) this.needsChanged();
  }
  // `/me` changed without a change in the feed.
  private meBehind = false;
  // A notice came during a sync, which may have read the feed before it.
  private _syncAgain = false;
  private todayAt = 0;

  // Preference writes the server has answered. A /me asked for before one of
  // them answered can carry the value that write replaced, and taking it
  // would put an old layout back (the tab strip a screen behind), so its
  // preferences are left as they are. A count, not the server's times: the
  // answers come over separate requests, and only their order here matters.
  protected prefsAnswered = 0;
  private meAsked = new WeakMap<Me, number>();
  protected async askMe(api: Api): Promise<Me> {
    const asked = this.prefsAnswered;
    const me = await api.me();
    this.meAsked.set(me, asked);
    return me;
  }

  protected override get liveUp() { return this.live.up; }

  private liveTarget() {
    const { server, token, accountId: account } = this;
    if (!server || !token || !account || this.keychainLocked) return null;
    return { server, token, account, fetch: this.fetchFn ?? globalThis.fetch.bind(globalThis) };
  }

  override start() {
    super.start();
    this.live.open();
  }

  override stop() {
    this.live.close();
    this.ai.stop();
    super.stop();
  }

  protected override nextGeneration() {
    super.nextGeneration();
    this.live.restart();
  }

  protected syncSoon() {
    if (this.syncing) this._syncAgain = true;
    else void this.sync();
  }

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
    // The lists below don't say that a task was deleted.
    this.parentThere.clear();
    this.unanswered.clear();
    this.error = null;
    let cursorRead!: () => void;
    this.cursorRead = new Promise((resolve) => { cursorRead = resolve; });
    this.changed();
    try {
      const api = this.api;
      // Before the first sign-in sync, /me names the person whose kept
      // writes to read. Its cursor serves below unless writes go out first.
      // The first refresh of a web page starts from the /me the page carries.
      const booted = this.me || this._outboxKey != null ? null : takeBootMe(this.accountId);
      let me: Me | null = booted ?? (this.me || this._outboxKey != null ? null : await this.askMe(api));
      if (this.stale(generation)) return;
      await this.loadOutbox(me?.user?.id);
      if (this.outbox.length) {
        await this.flush();
        me = null;
      }
      if (this.stale(generation)) return;
      // The cursor is read before the lists, so a change committed while
      // they load comes again from the feed and is not skipped.
      me ??= await this.askMe(api);
      if (this.stale(generation)) return;
      this.cursorsRead++;
      cursorRead();
      this.answered = new Set();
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
      if (this.capturing) await this.capturing;
      if (this.stale(generation)) return;
      this.takeMe(me);
      this.today = today;
      this.todayAt = Date.now();
      this.calendarVersion++;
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
      this.tellNotes();
      this.notesIn();
      // The lists above hold no extension records, ink or Needs you, and the
      // feed won't bring the ones before the new cursor.
      // A renamed or deleted tag names no extension record that carries it.
      if (me.cursor > this._cursor || this.tagsBehind) this.recordsChanged();
      if (me.cursor > this._cursor) {
        inkChanged(null);
        this.collectionsVersion++;
        // On a first fetch the screens ask for Needs you themselves.
        if (this._cursor) void this.needsSince(this._cursor, generation);
      }
      this._cursor = me.cursor;
      this._tagCursor = null;
      this.mergesMoved();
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
        void this.askMe(api).then((fresh) => {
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
      this.attachments.retryUnsent();
    } catch (e) {
      await this.failSync(e, generation);
    } finally {
      cursorRead();
      if (!this.stale(generation)) {
        this.answered = null;
        this.cursorRead = null;
        this.endSync();
      }
    }
  }

  protected async failSync(e: unknown, generation: number) {
    if (!this.stale(generation) && !(await this.leaveIfGone(e)) && !this.stale(generation)) this.fail(e);
    // A 401 signs out before the sync ends.
    await this._leaving;
  }

  // Resolves once no sync or refresh is running, including one that a
  // finished sync starts at once.
  async idle(): Promise<void> {
    while (this.syncing) await new Promise<void>((resolve) => this._idleWaiters.push(resolve));
  }

  protected stopSyncing() {
    this.syncing = false;
    for (const resolve of this._idleWaiters.splice(0)) resolve();
  }

  protected endSync(quiet = false) {
    this.stopSyncing();
    retryStored();
    if (quiet) this.changedQuietly();
    else this.changed();
    const again = this._refreshAgain;
    const notice = this._syncAgain;
    this._syncAgain = false;
    if (again) {
      this._refreshAgain = null;
      this.refresh().finally(again.done);
    } else if (notice) void this.sync();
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

  protected refreshLater(): Promise<void> {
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
  protected async leaveIfGone(e: unknown): Promise<boolean> {
    const account = this.accountId;
    const mine = await this.goneFrom(e);
    if (!mine || !account) return false;
    const known = this.accounts.find((a) => a.id === account)?.name ?? "";
    // Asked before leaveWorkspace has the phone forget the workspace.
    const phone = this.phone?.drop(this.server!, mine.user.id, mine.accounts.map((a) => a.id));
    const unsent = await this.leaveWorkspace(account, mine.accounts, mine.user.id) + ((await phone)?.[account] ?? 0);
    if (unsent) this.saidDropped(unsent, known);
    else this.dispatchEvent(new CustomEvent("refused", { detail: `${known || "This workspace"} was deleted, or you no longer have access to it.` }));
    return true;
  }

  // The person's /me when `e` came from the open workspace being gone from
  // their list, else null.
  protected async goneFrom(e: unknown) {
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
    this.unanswered.clear();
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
      let meChanged = this.meBehind;
      this.meBehind = false;
      let more = true;
      let active: ScreenReport | false = usedSinceReport() && screenReport(reportedRoute(), (id) => this.serverId(id));
      while (more) {
        const feed = await this.api.changes(this.cursor, active);
        active = false;
        if (this.capturing) await this.capturing;
        if (this.stale(generation)) return;
        // The server pruned the changes after this cursor, deletions among
        // them: only a full refresh brings this device back in step.
        if (feed.reset) {
          // The refresh doesn't read Needs you, which a change passed over
          // may be about.
          this.needsChanged();
          void this.refreshLater();
          return;
        }
        if (feed.changes.some((change) => change.type === "Tag" && change.action !== "created")) this._tagCursor ??= this._cursor;
        if (feed.changes.length) received = true;
        for (const change of feed.changes) {
          if (change.type === "Account" || change.type === "Tag") meChanged = true;
          else touched = this.apply(change) || touched;
        }
        this._cursor = feed.cursor;
        more = feed.more === true;
      }
      // A tag's change doesn't bring what carries the tag, only a refresh does.
      // Asked for at each sync until one works; the feed goes on meanwhile.
      if (this.tagsBehind) void this.refreshLater();
      if (this.strays().length) await this.flush();
      if (this.stale(generation)) return;
      // The list is not kept between runs, and a restart resumes from the
      // feed, which no longer holds the files added before.
      if (resume || !this.attachments.loaded) void this.attachments.load().catch(() => {});
      const day = dayOf(new Date(), this.pref("timezone") || undefined);
      const newDay = this._syncedDay != null && this._syncedDay !== day;
      const [me, today] = await Promise.all([
        meChanged || resume ? this.askMe(this.api) : null,
        touched || resume || newDay || this.today == null ? this.api.today() : null
      ]);
      if (this.stale(generation)) return;
      if (me) {
        this.dropLeftWorkspaces(me, this.accounts);
        this.takeMe(me);
        this.accounts = me.accounts;
        this.loadMembers(generation);
      }
      if (today) {
        this.today = today;
        this.todayAt = Date.now();
      }
      this._syncedDay = day;
      // What was put off until today waits again.
      if (newDay) this.needsChanged();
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
      this.attachments.retryUnsent();
    } catch (e) {
      await this.failSync(e, generation);
    } finally {
      if (!this.stale(generation)) this.endSync(quiet);
    }
  }
  get meFromServer() { return this.serverMeFor != null && this.serverMeFor === this.accountId; }

  // The server's `me` with the preference writes still queued laid over
  // it, so a change not yet sent does not flicker back to the old value.
  protected takeMe(me: Me) {
    this.serverMeFor = me.account.id;
    // A session from before the id was kept at sign-in has none.
    if (me.user?.id && this.sessionCurrent && this.read("signed_in_user") !== me.user.id) {
      try {
        this.signedInAs(me.user.id);
      } catch (e) {
        // A full storage: the next answer tries again.
        console.warn("The signed-in person could not be saved", e);
      }
    }
    const asked = this.meAsked.get(me);
    const older = asked !== undefined && asked < this.prefsAnswered && this.me?.account.id === me.account.id;
    let preferences = older ? this.me!.account.preferences : me.account.preferences;
    for (const entry of this.outbox) {
      if (entry.kind === "prefs") preferences = { ...preferences, ...entry.prefs };
      if (entry.kind === "views") preferences = { ...preferences, saved_views: withViews(preferences?.saved_views, entry.changes) };
      if (entry.kind === "ext_approvals") preferences = { ...preferences, extensions: withApprovals(preferences?.extensions, entry.approvals) };
    }
    this.me = !preferences || preferences === me.account.preferences ? me : { ...me, account: { ...me.account, preferences } };
    if (me.account.onboarded && !me.account.setup_pending && !this.setUpBefore) this.write("set_up", "true");
    void this.ai.loadProposals();
  }

  private recordsChanged() {
    if (this.recordsHeld) this.recordsWaiting = true;
    else this.moveRecords();
  }

  // Covers the writes a timer still waits for, so they don't render twice.
  protected moveRecords() {
    clearTimeout(this.recordsTimer ?? undefined);
    this.recordsTimer = null;
    this.extensionRecordsVersion++;
  }

  // Two records were merged or separated, here or elsewhere.
  protected mergesMoved() {
    void import("../merges").then((m) => m.loadMerges(this as unknown as Store)).catch(() => {});
  }

  apply(change: Change): boolean {
    const { type, record_id: id, record } = change;
    if (change.merged_into || isHidden(id)) this.mergesMoved();
    if (type === "Task" || type === "CalendarEvent") this.calendarVersion++;
    if (type === "ExtensionRecord") {
      this.recordsChanged();
      return false;
    }
    if (type === "Collection") {
      this.collectionsVersion++;
      return false;
    }
    if (type === "LeftOffItem") {
      this.needsChanged();
      return false;
    }
    if (type === "Attachment") {
      void this.attachments.apply(change).catch(() => {});
      return false;
    }
    if (INK_TYPES.has(type)) {
      inkChanged(change);
      return false;
    }
    const map = ({
      Task: this.tasks, Project: this.projects, Page: this.pages, Routine: this.routines, FocusSession: this.focusSessions, Notification: this.notifications
    } as Record<string, Map<string, any>>)[type];
    if (!map) return type === "CalendarEvent" || type === "RoutineRun";
    // This device's own save comes back with the time it already has.
    if (type === "Page" && record && record.updated_at !== this.pages.get(id)?.updated_at) this.tellNotes();
    // Today holds nothing of a note, but a deleted one leaves its tasks. An
    // edit still asks every few minutes, for what the feed doesn't bring.
    const touchesToday = type !== "FocusSession" && type !== "Notification"
      && (type !== "Page" || change.action === "deleted" || Date.now() - this.todayAt >= TODAY_EVERY);
    if (type === "Task") {
      if (record == null || change.action === "deleted") this.parentThere.set(id, false);
      // Undo of a merge brings a deleted task back under its id.
      else this.parentThere.delete(id);
    }
    // A record with a write still waiting keeps the local version; the
    // flush brings the server's answer.
    if (this.heldBack(id) || this.unansweredId(id) || this.outbox.some((e) => "id" in e && e.id === id)) return false;
    if (record == null || change.action === "deleted") {
      map.delete(id);
      if (type === "Task") this.dropGoneTask(id);
      else if (type === "Notification") this.deletedNotifications.add(id);
    } else if (type === "Task" && record.parent_id != null) {
      // Subtasks are not listed on their own; Today is refetched instead.
      map.delete(id);
      this.keepSubtask(record as unknown as Task);
      return true;
    } else {
      map.set(id, type === "Page" ? { ...this.knownPage(id), ...record } : record);
      if (type === "Task") this.keepSubtask(record as unknown as Task);
    }
    return touchesToday;
  }

  // The page on this device to lay the server's fields over. One restored
  // sealed is locked only until it opens, so the server's answer decides.
  protected knownPage(id: string): Partial<Page> | undefined {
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
}
