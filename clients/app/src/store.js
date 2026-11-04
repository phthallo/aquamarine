import { Api, ApiError } from "./api.js";

const PREFS = { theme: "system", accent: "blue", font: "sans", density: "comfortable", time_format: "24h", start_page: "today", task_view: "list", week_start: "monday", timezone: "" };
const SYNC_EVERY = 30000;

// One store for the whole app: connection, the signed-in user, the
// workspace's records, and the change-feed sync that keeps them current.
//
// Records are fetched whole on sign-in and then patched from
// GET /changes?since=cursor. The last snapshot is kept in storage so the app
// opens with data before the first sync, and offline.
export class Store extends EventTarget {
  constructor(storage, { fetch: fetchFn, deviceName = "Desktop app" } = {}) {
    super();
    this.storage = storage;
    this.fetchFn = fetchFn;
    this.deviceName = deviceName;
    this._api = null;
    this._timer = null;
    // Bumped on workspace switch and sign-out so a fetch started before
    // the change throws its results away instead of writing them into the
    // new workspace.
    this._generation = 0;

    this.me = null;
    this.today = null;
    this.tasks = new Map();
    this.projects = new Map();
    this.pages = new Map();
    this.routines = new Map();
    this.accounts = [];
    this.error = null;
    this.syncing = false;
    this.syncedAt = null;
  }

  // Storage ----------------------------------------------------------------

  read(key) { return this.storage.getItem(key); }
  write(key, value) { value == null ? this.storage.removeItem(key) : this.storage.setItem(key, String(value)); }

  get server() { return this.read("server"); }
  get token() { return this.read("token"); }
  get accountId() { return this.read("account"); }
  get cursor() { return Number(this.read("cursor") || 0); }

  get connected() { return this.server != null; }
  get signedIn() { return this.token != null; }
  get hasWorkspace() { return this.accountId != null; }

  // Signed in, but the identity has no name or workspace yet.
  get needsProfile() { return this.read("needs_profile") === "true"; }

  // Sign-in methods the server offers, learned when the server was set.
  get signInKnown() { return this.read("signin_github") != null; }
  get githubSignIn() { return this.read("signin_github") === "true"; }
  get emailSignIn() { return this.read("signin_email") === "true"; }

  get preferences() { return { ...PREFS, ...(this.me?.account?.preferences || {}) }; }
  pref(key) { return String(this.preferences[key] ?? PREFS[key] ?? ""); }
  get timeFormat() { return this.pref("time_format"); }
  get workspaceName() { return this.me?.account?.name || ""; }
  get userName() { return this.me?.user?.name || ""; }

  get api() {
    this._api ??= new Api({
      server: this.server, token: this.token, account: this.accountId, fetch: this.fetchFn,
      onUnauthenticated: (e) => this.fail(e)
    });
    return this._api;
  }

  changed() { this.dispatchEvent(new Event("change")); }
  subscribe(fn) {
    this.addEventListener("change", fn);
    return () => this.removeEventListener("change", fn);
  }

  static load(storage, options) {
    const store = new Store(storage, options);
    store.restore();
    if (store.signedIn && store.hasWorkspace) store.start();
    return store;
  }

  // Connection and sign-in -------------------------------------------------

  // Checks the address is an Aquamarine server and records which sign-in
  // methods it offers. Throws ApiError when it is not reachable.
  async setServer(url) {
    const clean = url.trim().replace(/\/+$/, "");
    const info = await new Api({ server: clean, fetch: this.fetchFn }).serverInfo();
    if (info?.name !== "Aquamarine") throw new ApiError(0, "That address is not an Aquamarine server.");
    const methods = info.sign_in || {};
    this.write("signin_github", methods.github === true);
    this.write("signin_email", methods.email === true);
    this.write("server", clean);
    this._api = null;
    this.changed();
  }

  clearServer() {
    for (const key of ["server", "signin_github", "signin_email"]) this.write(key, null);
    this._api = null;
    this.changed();
  }

  requestCode(email) { return this.api.requestCode(email); }

  async redeemCode(code) {
    await this.finishSignIn(await this.api.redeemCode(code, this.deviceName));
  }

  githubDeviceCode() { return this.api.githubDeviceCode(); }

  // One poll of GitHub's device flow. Signed in when the result is `done`;
  // `slow_down` means wait 5 more seconds before the next poll.
  async githubPoll(deviceCode) {
    const result = await this.api.githubToken(deviceCode, this.deviceName);
    if (!result.token) return result.status || "pending";
    await this.finishSignIn(result);
    return "done";
  }

  async finishSignIn(result) {
    this.write("token", result.token);
    this.write("needs_profile", result.user == null);
    this._api = null;
    this.takeAccounts(result);
  }

  // First sign-in: name and timezone make the user and a personal workspace.
  async createProfile(name) {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const result = await this.api.createProfile(name, timezone);
    this.write("needs_profile", false);
    this.takeAccounts(result);
  }

  async createWorkspace(name) {
    const account = await this.api.createWorkspace(name);
    this.accounts = [...this.accounts, account];
    this.chooseWorkspace(account.id);
  }

  takeAccounts(result) {
    this.accounts = result.accounts || [];
    if (this.accounts.length === 1) this.chooseWorkspace(this.accounts[0].id);
    else this.changed();
  }

  chooseWorkspace(id) {
    this.write("account", id);
    this.write("cursor", 0);
    this._api = null;
    this._generation++;
    this.syncing = false;
    this.clearRecords();
    this.start();
  }

  async signOut() {
    this.stop();
    const api = this.api;
    this.dropSession();
    this.changed();
    try {
      await api.signOut();
    } catch {
      // The token is dropped locally either way.
    }
  }

  // Forgets the token and the workspace data on this device.
  dropSession() {
    for (const key of ["token", "account", "cursor", "needs_profile"]) this.write(key, null);
    this._api = null;
    this._generation++;
    this.syncing = false;
    this.me = null;
    this.accounts = [];
    this.clearRecords();
  }

  switchWorkspace(id) {
    this.stop();
    this.chooseWorkspace(id);
  }

  // Sync -------------------------------------------------------------------

  start() {
    this.refresh();
    this.stop();
    this._timer = setInterval(() => this.sync(), SYNC_EVERY);
  }

  // True when the workspace or session changed since `generation` was read.
  stale(generation) { return generation !== this._generation; }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  // Full fetch. Used on sign-in, workspace switch, and sync now.
  async refresh() {
    if (this.syncing) return;
    const generation = this._generation;
    this.syncing = true;
    this.error = null;
    this.changed();
    try {
      const api = this.api;
      const [me, today, tasks, projects, pages, routines] = await Promise.all([
        api.me(), api.today(), api.tasks(), api.projects(), api.pages(), api.routines()
      ]);
      if (this.stale(generation)) return;
      this.me = me;
      this.today = today;
      replace(this.tasks, tasks);
      replace(this.projects, projects);
      // Bodies come from the page endpoint; the list leaves them out.
      replace(this.pages, pages.map((p) => ({ ...this.pages.get(p.id), ...p })));
      replace(this.routines, routines);
      this.write("cursor", me.cursor);
      this.accounts = me.accounts;
      this.syncedAt = new Date();
      this.snapshot();
    } catch (e) {
      if (!this.stale(generation)) this.fail(e);
    } finally {
      if (!this.stale(generation)) {
        this.syncing = false;
        this.changed();
      }
    }
  }

  // Incremental fetch from the change feed.
  async sync() {
    if (this.syncing || !this.hasWorkspace) return;
    const generation = this._generation;
    this.syncing = true;
    try {
      let touched = false;
      let more = true;
      while (more) {
        const feed = await this.api.changes(this.cursor);
        if (this.stale(generation)) return;
        for (const change of feed.changes) touched = this.apply(change) || touched;
        this.write("cursor", feed.cursor);
        more = feed.more === true;
      }
      if (touched || this.today == null) {
        const today = await this.api.today();
        if (this.stale(generation)) return;
        this.today = today;
      }
      this.error = null;
      this.syncedAt = new Date();
      this.snapshot();
    } catch (e) {
      if (!this.stale(generation)) this.fail(e);
    } finally {
      if (!this.stale(generation)) {
        this.syncing = false;
        this.changed();
      }
    }
  }

  apply(change) {
    const { type, record_id: id, record } = change;
    const map = { Task: this.tasks, Project: this.projects, Page: this.pages, Routine: this.routines }[type];
    if (!map) return type === "CalendarEvent" || type === "RoutineRun";
    if (record == null || change.action === "destroy") {
      map.delete(id);
    } else if (type === "Task" && record.parent_id != null) {
      // Subtasks are not listed on their own; Today is refetched instead.
      map.delete(id);
      return true;
    } else {
      map.set(id, type === "Page" ? { ...this.pages.get(id), ...record } : record);
    }
    return true;
  }

  // Records a failed request. A 401 signs this device out; the Api calls
  // this for every request, so writes do it too.
  fail(e) {
    if (!(e instanceof ApiError)) throw e;
    this.error = e.message;
    if (e.unauthenticated && this.signedIn) {
      this.stop();
      this.dropSession();
      this.changed();
    }
  }

  // Writes -----------------------------------------------------------------

  async capture(text) {
    const result = await this.api.capture(text);
    for (const task of result.tasks) this.tasks.set(task.id, task);
    this.changed();
    this.sync();
    return result.tasks;
  }

  createTask(attrs) { return this.writeTask(() => this.api.createTask(attrs)); }
  completeTask(id) { return this.writeTask(() => this.api.completeTask(id)); }
  reopenTask(id) { return this.writeTask(() => this.api.reopenTask(id)); }
  updateTask(id, attrs) { return this.writeTask(() => this.api.updateTask(id, attrs)); }

  async deleteTask(id) {
    await this.api.deleteTask(id);
    this.tasks.delete(id);
    this.changed();
    this.sync();
  }

  // Subtasks stay out of the map, as in the change feed; their parent's
  // editor loads them from the server.
  async writeTask(call) {
    const task = await call();
    if (task.parent_id == null) this.tasks.set(task.id, task);
    this.changed();
    this.sync();
    return task;
  }

  // Fetches a page with its body; the list endpoint leaves bodies out.
  loadPage(id) { return this.putPage(() => this.api.page(id)); }
  createPage(title, body) { return this.putPage(() => this.api.createPage(title, body)); }
  updatePage(id, attrs) { return this.putPage(() => this.api.updatePage(id, attrs)); }

  async putPage(call) {
    const page = await call();
    this.pages.set(page.id, page);
    this.changed();
    return page;
  }

  async updatePreferences(prefs) {
    this.me = await this.api.updatePreferences(prefs);
    this.snapshot();
    this.changed();
  }

  // Views ------------------------------------------------------------------

  get inbox() { return [...this.tasks.values()].filter((t) => t.status === "inbox").sort(byPosition); }
  get openTasks() { return [...this.tasks.values()].filter((t) => t.status !== "done").sort(byPosition); }
  get routineList() { return [...this.routines.values()].sort((a, b) => a.name.localeCompare(b.name)); }
  get pageList() {
    return [...this.pages.values()].filter((p) => !p.archived_at).sort((a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""));
  }
  project(id) { return id == null ? null : this.projects.get(id) || null; }
  pageByTitle(title) {
    const wanted = title.trim().toLowerCase();
    return this.pageList.find((p) => p.title.toLowerCase() === wanted) || null;
  }

  // Persistence ------------------------------------------------------------

  snapshot() {
    this.write("snapshot", JSON.stringify({
      me: this.me,
      today: this.today,
      tasks: [...this.tasks.values()],
      projects: [...this.projects.values()],
      pages: [...this.pages.values()],
      routines: [...this.routines.values()]
    }));
  }

  restore() {
    const raw = this.read("snapshot");
    if (!raw) return;
    try {
      const data = JSON.parse(raw);
      this.me = data.me;
      this.today = data.today;
      replace(this.tasks, data.tasks || []);
      replace(this.projects, data.projects || []);
      replace(this.pages, data.pages || []);
      replace(this.routines, data.routines || []);
      this.accounts = this.me?.accounts || [];
    } catch {
      this.write("snapshot", null);
    }
  }

  clearRecords() {
    this.today = null;
    for (const map of [this.tasks, this.projects, this.pages, this.routines]) map.clear();
    this.write("snapshot", null);
  }
}

function replace(map, records) {
  map.clear();
  for (const record of records) map.set(record.id, record);
}

function byPosition(a, b) {
  const p = (a.position || 0) - (b.position || 0);
  return p !== 0 ? p : (a.created_at || "").localeCompare(b.created_at || "");
}
