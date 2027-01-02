import { Api, type ApiError, Superseded } from "../api";
import type { AnswerSheet, Account, Calendar, CalendarEvent, FocusSession, Me, Member, Notification, Page, PageKind, Project, Routine, Task, Today } from "../types";
import type { Store } from "../store";
import { fmtTime, setDateFormat, setWorkspaceClock } from "../format";
import { setLinkStyle } from "../note_links";
import { setShortcuts } from "../shortcuts";
import { validTimezone } from "../zone";
import { CORE, keysFor } from "../collection_keys";
import { Sealing } from "../sealing";
import { inTauri } from "../platform";
import { AiSession } from "../ai_session";
import { CaptureChat } from "../capture";
import type { PhoneCaptures } from "../android_capture";
import type { TrayDraft } from "../tray_draft";
import { Attachments } from "../attachments";
import { type OutboxDb } from "../outbox_db";
import { prefOf, preferencesOf } from "../preferences";
import { QUIET_PREFS, QUIET_CHANGE, FOCUS_MINUTES, type Storage, COPY, COPY_FORGOTTEN, type CopyForgotten, type CopyPart, type LinkEdges, type PageWrite, type SavedSeal, type Held, type Entry, type ExtensionRecordSender, copyKind, isLocal, baseOf, UNKNOWN_PERSON } from "./shared";

// Every field of Store is declared here, in one class, so the fields are set
// in the order they are written before Store's constructor body runs. Each
// class between this one and Store adds one family of methods.
export abstract class StoreState extends EventTarget {
  storage!: Storage;
  fetchFn: typeof globalThis.fetch | undefined;
  deviceName!: string;
  vault: any = null;

  protected _me: Me | null = null;
  get me() { return this._me; }
  set me(me: Me | null) {
    this._me = me;
    setDateFormat(this.pref("date_format"));
    setWorkspaceClock(this.timezone, this.timeFormat);
    setLinkStyle(this.pref("link_style"), (title) => this.noteFolders(title));
    setShortcuts(this.preferences.shortcuts);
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
  ai = new AiSession(this.store);
  captureChat = new CaptureChat(this.store);
  // What is typed in Today's write box and not sent, by person and workspace.
  trayDrafts = new Map<string, TrayDraft>();
  // Writes them to this device now (kept_drafts.ts).
  keepDrafts: () => Promise<unknown> = async () => {};
  // Set in the Android app, whose capture box keeps text for each workspace.
  phone: PhoneCaptures | null = null;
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
    editMessage: (upload, markdown, next) => this.captureChat.relinkFile(upload, markdown, next),
    findNotes: async (uploads) => {
      const lost = uploads.filter(({ page }) => page == null || (isLocal(page) && !this.pages.has(this.serverId(page))));
      if (!lost.length) return { later: [], gone: [] };
      return import("../lost_files").then((m) => m.findNotes(this.store, lost)).catch(() => ({ later: lost, gone: [] }));
    },
    place: () => {
      if (!this._outboxKey) return undefined;
      const place = baseOf(this._outboxKey);
      if (place.endsWith(`|${UNKNOWN_PERSON}`)) return undefined;
      return this._outboxDb.indexed ? place : null;
    },
    read: (key) => this.read(key),
    write: (key, value) => this.write(key, value),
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
        },
        confirmed: () => keysFor(this).confirmed,
        openKept: async (id, ciphertext, key_version) => {
          current();
          const data = await keysFor(this).openKept({ id, extension_id: CORE, collection: "pages", ciphertext, key_version });
          current();
          return data;
        }
      };
    }
  });
  today: Today | null = null;
  tasks = new Map<string, Task>();
  // Subtasks by parent id, as last loaded or made on this device. They stay
  // out of `tasks`; the parent's editor reads them here while offline.
  subtasks = new Map<string, Task[]>();
  // The tasks whose list above holds only what wasn't saved from this device,
  // as the server's was never loaded here.
  partLists = new Set<string>();
  projects = new Map<string, Project>();
  pages = new Map<string, Page>();
  routines = new Map<string, Routine>();
  // The 50 most recent focus sessions, the running one among them.
  focusSessions = new Map<string, FocusSession>();
  notifications = new Map<string, Notification>();
  // Made on this device since it started, with `actions`; never synced.
  protected notices = new Map<string, Notification>();
  protected _crashNotice: Notification | null = null;
  // The server's last answer per "from:to" range, oldest first.
  calendars = new Map<string, Calendar>();
  // The server's last answer for each event saved from this device, which may
  // be on a day outside `calendars`.
  protected answeredEvents = new Map<string, CalendarEvent>();
  // GET /calendar requests in flight, shared by the views asking for the
  // same range before another write is sent or sync lands.
  protected calendarRequests = new Map<string, Promise<Calendar>>();
  // Requests other than GET started through `fetchFn`.
  protected writesSent = 0;
  accounts: Account[] = [];
  error: string | null = null;
  syncing = false;
  protected _idleWaiters: (() => void)[] = [];
  syncedAt: Date | null = null;
  // Notes deleted on this device since the app started.
  readonly deletedPages = new Set<string>();
  // The notes whose text saved_offline.ts keeps, with the `updated_at` it was
  // kept at. The snapshot leaves that text out.
  textsKept = new Map<string, string>();
  // Notifications that the server deleted since the app started.
  readonly deletedNotifications = new Set<string>();
  // Counts extension record changes from the feed, so an open extension tab
  // knows to render again.
  extensionRecordsVersion = 0;
  // The same for own collections (extensions/own.ts) and their fields.
  collectionsVersion = 0;
  // Counts task and event changes from the feed and every full read, so the
  // Android widgets' days are asked for again only after one.
  calendarVersion = 0;
  // Above zero while an extension command or view action runs: record
  // changes wait for the last one to end, so its writes render once.
  protected recordsHeld = 0;
  protected recordsWaiting = false;
  protected recordsTimer: ReturnType<typeof setTimeout> | null = null;

  extensionSender: ExtensionRecordSender | null = null;
  // The last request failed to reach the server.
  offline = false;
  outbox: Entry[] = [];
  // The AI's sheets by run, as the server last answered a press on each.
  readonly sheets = new Map<string, AnswerSheet>();
  // Local id to the server id it became once its create flushed.
  adopted = new Map<string, string>();
  // The id of a deleted task to that of the task made again from it. Apart
  // from `adopted`, whose ids the waiting writes take over: the delete of the
  // old task may still wait.
  protected remade = new Map<string, string>();

  protected _api: Api | null = null;
  protected _timer: ReturnType<typeof setInterval> | null = null;
  protected _flushing: Promise<void> | null = null;
  // Set by a switch or sign-out: the flush stops after the write being sent.
  protected _flushHalted = false;
  // Why the server refused a dropped create, by local id, until asked.
  protected _refusals = new Map<string, string>();
  // A refresh asked for during a sync, run once it ends; `done` resolves
  // after it.
  protected _refreshAgain: { promise: Promise<void>; done: () => void } | null = null;
  // From a refresh that showed only the first notes request until one that
  // loaded them all.
  protected _notesMissing = false;
  protected _notesIn: Promise<void> = Promise.resolve();
  protected _notesArrived: (() => void) | null = null;
  // Outbox writes already retried after a refusal for want of encryption.
  protected _resealed = new WeakSet<Entry>();
  // The last load of encrypted pages, which gives this device their titles.
  protected _encryptedLoad: Promise<void> | null = null;
  // The date at the last sync; `today` is fetched again once it changes, so
  // an app left open overnight moves to the new day.
  protected _syncedDay: string | null = null;
  // This workspace's snapshot as last read or written.
  protected _snapshot: string | null = null;
  // Counts snapshot() calls; a sealed save writes only if it is the latest.
  protected _saveSeq = 0;
  // The last save started before the workspace was left. One started
  // earlier would keep an outbox older than that save's.
  protected _leftAt = 0;
  // The last _saveSeq whose save has finished, written or not.
  protected _savedSeq = 0;
  protected _saving: Promise<void> = Promise.resolve();
  // A plain save's records copy, waiting for writeRecords (see snapshot).
  protected _recordsDue: (() => void) | null = null;
  protected _recordsWait: (() => void) | null = null;
  // Records restored sealed, standing in for their text until it opens.
  protected _unopened = new Map<object, SavedSeal>();
  protected _opening: Promise<void> | null = null;
  // Ids of calendar events whose text arrived sealed. Their text is always
  // sent and kept sealed, whatever `source` the server gives them later.
  protected _sealedEvents = new Set<string>();
  // The last sealed form of each record's text, reused while it is unchanged.
  protected _sealCache = new WeakMap<object, { plain: string; form: SavedSeal }>();
  protected _linkCache: { pages: Page[]; resolve: (name: string) => string | undefined; graph: Map<string, LinkEdges>; referrers: Map<string, Set<string>> } | null = null;
  // Bumped on workspace switch and sign-out so a fetch started before
  // the change throws its results away instead of writing them into the
  // new workspace.
  protected _generation = 0;
  // The desktop app's session token, held by the system keychain; undefined
  // where localStorage holds it instead.
  protected _keychainToken: string | null | undefined = undefined;
  protected _tokenDropped: Promise<void> = Promise.resolve();
  // A sign-out in progress, which ends the browser session last.
  protected _signingOut: Promise<void> | null = null;
  protected _leaving: Promise<number> | null = null;
  // This tab's own: its workspace and, in the web app, its session token.
  // Storage every tab shares names only the ones to open next time.
  protected _session!: Storage;
  protected _account!: string | null;
  protected _token!: string | null;
  protected _cursor = 0;
  // The cursor before a tag's change while no refresh has brought what carries
  // the tag. The device copy keeps this one, so that a restart meets the change
  // again.
  protected _tagCursor: number | null = null;
  // How many refreshes have read their cursor, and, while one still has to, a
  // promise that resolves once it has or has ended.
  cursorsRead = 0;
  cursorRead: Promise<void> | null = null;
  // This tab's id in outbox keys, and the wait for its lock.
  protected _tab!: string;
  protected _tabHeld: Promise<void> | null = null;
  protected _outboxDb!: OutboxDb;
  // Where the outbox in memory is kept, once what was kept there has been
  // read into it; null before, when writing would replace that.
  protected _outboxKey: string | null = null;
  protected _outboxLoad: Promise<void> | null = null;
  // The outbox as last kept, null for none, undefined when unknown.
  protected _outboxText: string | null | undefined = null;
  protected _outboxWrites: Promise<void> = Promise.resolve();
  // How many of those are not on the disk yet.
  protected _outboxWaiting = 0;
  // This tab is taking over the writes of closed ones.
  protected _outboxTaking = false;
  // `server|workspace|` of workspaces gone from this device this session.
  protected _forgotten = new Set<string>();
  // IndexedDB could not be read, so writes kept there earlier are unread.
  protected _outboxUnread = false;
  // By outbox key: writes left out of it because they could not be sealed,
  // held in memory until a session for that key takes them back.
  protected _unkept = new Map<string, Entry[]>();
  // The last write of the outbox failed, so unsent changes are only in memory.
  outboxAtRisk = false;

  // The desktop app has one window, whose sessionStorage is new on every
  // start, so its tab id is kept across starts and it always reads its own
  // outbox. A second copy of the app running beside it takes an id for this
  // start only.
  protected _tabKept = inTauri();
  // A second copy can't see the first copy's Web Locks, so it takes over no
  // outbox but its own: the first may still hold those writes.
  protected _secondCopy = false;
  protected get tabStorage() { return this._tabKept ? this.storage : this._session; }

  protected newTab() {
    const id = crypto.randomUUID();
    try { this.tabStorage.setItem("tab", id); } catch { /* kept in memory for this page */ }
    return id;
  }

  // Storage ----------------------------------------------------------------

  read(key: string) { return this.storage.getItem(key); }
  write(key: string, value: unknown) {
    value == null ? this.storage.removeItem(key) : this.storage.setItem(key, String(value));
  }

  // This tab is signed in and storage still holds its session: no other tab
  // signed out, or in as someone else, since. Only then does this tab write
  // what tabs share.
  protected get sessionCurrent() {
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
  protected forgetCopy(account: string) {
    for (const part of COPY) this.write(this.copyKey(part, account), null);
    this.dispatchEvent(new CustomEvent<CopyForgotten>(COPY_FORGOTTEN, { detail: { server: this.server, account } }));
  }
  // The workspaces on this server with a snapshot on this device.
  protected copies() {
    const prefix = `snapshot:${this.server}|`;
    return this.storedKeys().filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
  }
  protected storedKeys() {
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
  get tagsBehind() { return this._tagCursor != null; }
  protected remember(key: string, value: string | null) {
    try {
      value == null ? this._session.removeItem(key) : this._session.setItem(key, value);
    } catch { /* kept in memory for this page */ }
  }
  // This tab's open AI cards, as ai_session.ts writes them for a reload.
  get openCards() { return this._session.getItem("ai_cards"); }
  set openCards(text: string | null) { this.remember("ai_cards", text); }
  // The sign-ins started from an answer in this window (sign_in_presses.ts).
  get signInPresses() { return this._session.getItem("sign_in_presses"); }
  set signInPresses(text: string | null) { this.remember("sign_in_presses", text); }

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
  // Joined an onboarded workspace: light or dark is theirs to choose.
  get needsMemberSetup() { return !!this.me?.account?.onboarded && !!this.me.account.setup_pending; }
  // This person connected their first model on this device, and setup left
  // questions for it. Another device they use keeps what it shows.
  get needsQuestions() { return !!this.me?.account.questions_pending && this.read("asking") === this.me.user.id; }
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
  // Writes kept sealed to a device key this device could not open them with.
  protected _unopenable = new WeakSet<Entry>();

  get api(): Api {
    const { token } = this;
    this._api ??= new Api({
      server: this.server!, token, account: this.accountId, fetch: this.fetchFn,
      // A late 401 of an earlier sign-in says nothing about this one.
      onUnauthenticated: (e) => { if (token === this.token) this.fail(e); }
    });
    this._api.sealing ??= new Sealing(this, (id) => this._sealedEvents.add(id), this._api.account);
    return this._api;
  }

  changed() {
    this._changes++;
    this.armAutoExtend();
    this.dispatchEvent(new Event("change"));
  }
  protected _changes = 0;

  // A write only the outbox count and background work need to know of,
  // such as the pane layout saved on every change of route: screens that
  // read the store are not drawn again for it. See QUIET_PREFS.
  protected changedQuietly() {
    this.dispatchEvent(new Event(QUIET_CHANGE));
  }

  // changed() for an outbox entry: quietly for a write of quiet preferences.
  protected changedFor(entry: Entry) {
    if (entry.kind === "prefs" && Object.keys(entry.prefs).every((k) => QUIET_PREFS.has(k))) this.changedQuietly();
    else this.changed();
  }

  // A running session with auto-extend gets 15 more minutes each time its
  // planned time runs out, up to 240, whichever screen is open.
  protected _extendTimer: ReturnType<typeof setTimeout> | null = null;
  protected _extendAt = 0;
  protected armAutoExtend() {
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

  // The desktop keychain refused the token: the device stays signed in, but
  // syncs nothing until the keychain opens.
  keychainLocked = false;

  // The workspace a switch in this session came from, with its preferences,
  // which leaving clears. Setting up the new one offers the way back.
  switchedFrom: { id: string; name: string; preferences: Record<string, unknown> } | null = null;

  // The browser's own view of the network: back online, the outbox flushes
  // at once instead of waiting for the next timer.
  protected _onOnline = () => { this.sync(); };
  protected _onOffline = () => { this.offline = true; this.changed(); };

  // The workspace whose `me` this session has had from the server; until
  // then `me` is the copy kept on this device.
  protected serverMeFor: string | null = null;

  // Deletes held back while Undo is offered: the record is gone here and
  // the server's copy is not shown again, but the delete is only queued
  // once `until` settles, so Undo puts back the same record. The server
  // has no restore for these. Closing the page (saveNow), switching the
  // workspace, signing out and a 401 end the window early and queue them.
  // `closing`: the page is going, so a request sent now must outlive it.
  // `dead`: the session's token no longer works, so nothing is sent.
  // `saved`: the records the delete took out, which the saved copy keeps
  // until the delete is queued, so a crash meanwhile undoes it.
  protected holds = new Map<string, { commit: (closing?: boolean, dead?: boolean) => unknown; handle: { undo: () => void; settled: Promise<void>; end?: () => unknown }; until?: Promise<unknown>; saved?: Held }>();

  // Tags whose delete waits out its Undo window; tag lists leave them out.
  readonly heldTags = new Set<string>();

  // A repeating event is placed by its rule, so until the WebAssembly has
  // loaded Today keeps the version it has. The latest placement of an id
  // wins.
  protected unplaced = new Map<string, CalendarEvent>();

  protected _retryTimer: { id: ReturnType<typeof setTimeout>; at: number } | null = null;

  // The entry `send` is sending. A refused create ahead of it stays in the
  // outbox, so it is not always the first.
  protected _sending: Entry | null = null;
  // The records this device's writes were answered with while a refresh is on:
  // its lists may have been read before.
  protected answered: Set<string> | null = null;

  // Whether the server still has a task that unsent subtasks are under, as
  // it last said. Asked again after a full refresh or a restart.
  protected parentThere = new Map<string, boolean>();
  // The tasks the server gave no answer about since the last sync began, with
  // the error.
  protected unanswered = new Map<string, ApiError>();

  // The open workspace's members, kept in the next snapshot so a start with
  // no network still knows whether the workspace is shared. Empty until
  // loaded, which reads as a workspace of one, so a workspace of one is
  // never redrawn for them.
  members: Member[] = [];
  // The open workspace's agents: from `me` until the member list loads.
  // Never counted in `members`, so they don't make a workspace shared.
  loadedAgents: { user_id: string; name: string }[] | null = null;
  get agents() { return this.loadedAgents ?? this.me?.account.agents ?? []; }

  // Whether the open workspace has one member, asked once per workspace. Not
  // knowing counts as shared, so decrypted text is never sent to be dropped.
  protected aloneIn: { account: string | null; alone: Promise<boolean> } | null = null;

  // This object as the finished Store, for the helpers that take one.
  protected get store(): Store { return this as unknown as Store; }

  // Defined in the files above this one and used below them.
  abstract get runningFocus(): FocusSession | null;
  abstract noteFolders(title: string): string[];
  protected abstract knownPage(id: string): Partial<Page> | undefined;
  protected abstract crashNotice(): Notification | null;
  protected abstract replaceRecords<T extends { id: string }>(map: Map<string, T>, records: T[]): void;
  protected abstract get held(): { count: number; key: string; workspace: string } | null;
  protected abstract holdWrites(base: string, own?: string, unsent?: number): Promise<void>;
  abstract stale(generation: number): boolean;
  abstract sync(options?: { resume?: boolean | undefined }): Promise<void>;
  abstract refresh(): Promise<void>;
  abstract fail(e: unknown): void;
  protected abstract stopSyncing(): void;
  abstract get pending(): number;
  abstract flush(): Promise<void>;
  abstract serverId(id: string): string;
  protected abstract keepSubtask(task: Task): void;
  protected abstract dropSubtask(id: string): void;
  protected abstract dropGoneTask(id: string): void;
  protected abstract strays(): Entry[];
  protected abstract heldBack(id: string): boolean;
  // Until the ids of the tasks of the captures sent are known.
  protected capturing: Promise<void> | null = null;
  protected abstract unansweredId(id: string): string | undefined;
  protected abstract commitHolds(closing?: boolean, dead?: boolean): Promise<unknown[]>;
  protected abstract withHeld(): { tasks: Task[]; subtasks: [string, Task[]][]; projects: Project[]; routines: Routine[] };
  abstract cachedEvents(): CalendarEvent[];
  abstract plainEvent(event: CalendarEvent): boolean;
  protected abstract placeOnToday(id: string, event: CalendarEvent | null): void;
  protected abstract settleEvent(ids: string[], event: CalendarEvent | null): void;
  abstract deleteTask(id: string, only?: string[]): Promise<void>;
  protected abstract patchTask(id: string, attrs: Partial<Task>): Task;
  abstract loadPage(id: string): Promise<Page>;
  abstract createPage(title: string, body: string, parentId?: string | null, kind?: PageKind, id?: string, draft?: boolean, unless?: string[]): Page;
  abstract updatePage(id: string, attrs: Partial<Page>, options?: PageWrite): Promise<Page>;
  abstract deleteProject(id: string, unless?: string[]): Promise<void>;
  abstract deleteRoutine(id: string): Promise<void>;
  protected abstract patchProject(id: string, attrs: Partial<Project>): Project;
  abstract stretchFocus(id: string, deltaMinutes: number, once?: boolean): Promise<FocusSession>;
  protected abstract loadMembers(generation: number): void;
  protected abstract keepLoaded(id: string): void;
  protected abstract loadEncryptedBodies(generation: number): Promise<void>;
}
