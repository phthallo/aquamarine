// Shared by the popup, the options page and the background worker.
// Settings live in extension storage: server, token, account, and `scoped`
// for a token from GitHub sign-in, which has only SCOPES in one workspace.
// `signedOut` marks a token the server rejected and the extension cleared.
const ext = globalThis.browser ?? globalThis.chrome;

// Today, tasks, captures (which write:tasks covers), reading preferences,
// clipped pages (write:notes) and the Task tab.
const SCOPES = [ "read:workspace", "read:tasks", "write:tasks", "read:calendar", "read:routines", "write:notes", "browser:tasks" ];
// The server that refused browser:tasks, being older than browser tasks.
let olderServer = "";

const AquamarineApi = {
  async settings() {
    const { server = "", token = "", account = "", scoped = false, signedOut = false } = await ext.storage.local.get([ "server", "token", "account", "scoped", "signedOut" ]);
    return { server: server.replace(/\/+$/, ""), token, account, scoped, signedOut };
  },

  async save(values) {
    await ext.storage.local.set(values.token ? { ...values, signedOut: false } : values);
  },

  async request(method, path, body, extra) {
    const response = await this.fetch(method, path, { body, headers: extra });
    if (response.status === 204) return null;
    return response.json().catch(() => ({}));
  },

  // The answer itself, for one that is read as it arrives.
  async fetch(method, path, { body, headers: extra, signal } = {}) {
    const { server, token, account, signedOut } = await this.settings();
    if (!server || !token) throw new Error(server && signedOut ? "unauthorized" : "not_connected");
    const headers = { Accept: "application/json", Authorization: `Bearer ${token}`, ...extra };
    if (account) headers["X-Aquamarine-Account"] = account;
    if (body) headers["Content-Type"] = "application/json";
    let response;
    try {
      response = await fetch(`${server}/api/v1${path}`, { method, headers, signal, body: body ? JSON.stringify(body) : undefined });
    } catch {
      throw new Error("unreachable");
    }
    if (response.status === 401) {
      // A late answer to a request sent before a new sign-in leaves the new token.
      if ((await this.settings()).token === token) await ext.storage.local.set({ token: "", signedOut: true });
      throw new Error("unauthorized");
    }
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw Object.assign(new Error(data.error || `http_${response.status}`), { status: response.status, code: data.code });
    }
    return response;
  },

  // Before sign-in: which methods the server offers, and GitHub's device flow.
  async unauthenticated(server, method, path, body) {
    let response;
    try {
      response = await fetch(`${server}/api/v1${path}`, {
        method,
        headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined
      });
    } catch {
      throw new Error("unreachable");
    }
    const data = await response.json().catch(() => ({}));
    if (response.status === 202) return { status: data.status || "pending" };
    if (!response.ok) throw new Error(data.error || `http_${response.status}`);
    return data;
  },
  async server(server) {
    const info = await this.unauthenticated(server, "GET", "/server");
    if (info?.name !== "Aquamarine") throw new Error("That address is not an Aquamarine server.");
    return info;
  },
  githubDevice(server) { return this.unauthenticated(server, "POST", "/session/github/device", { device_name: "Browser extension" }); },
  async githubToken(server, deviceCode, account) {
    const ask = (scopes) => this.unauthenticated(server, "POST", "/session/github/token", { device_code: deviceCode, device_name: "Browser extension", scopes, account_id: account || undefined });
    const older = SCOPES.filter((scope) => scope !== "browser:tasks");
    if (olderServer === server) return ask(older);
    try {
      return await ask(SCOPES);
    } catch (e) {
      // A server checks the scopes before it uses up the device code.
      if (!e.message.startsWith("Scopes must be from")) throw e;
      olderServer = server;
      return ask(older);
    }
  },

  // For a token without a scope that it now needs. The workspace is kept, so
  // the new sign-in is for the same one. A token that the member pasted may be
  // in use elsewhere, so only one from GitHub sign-in is ended.
  async signInAgain() {
    if ((await this.settings()).scoped) await this.request("DELETE", "/session").catch(() => {});
    await this.save({ token: "", signedOut: true });
    ext.runtime.openOptionsPage();
  },

  me() { return this.request("GET", "/me"); },
  today() { return this.request("GET", "/today"); },
  capture(text, source = "extension") { return this.send("/captures", { text, source }); },
  createTask(attrs) { return this.send("/tasks", attrs); },
  // The server reads the page (POST /web/clip) and saves its article as a
  // note in the "Saved" folder, marked untrusted, with the address it came from.
  clip(url) { return this.send("/web/clip", { url }); },

  // A capture made while the server is unreachable or failing, or while
  // signed out after a rejected token, waits in `outbox` and answers null. `flush` sends the waiting ones, oldest first.
  // Only the background worker flushes, so one entry is never sent twice at
  // once. The client id makes a resend of a capture the server already took
  // answer the first one instead of making it again.
  async send(path, attrs) {
    const body = { ...attrs, id: crypto.randomUUID() };
    try {
      return await this.request("POST", path, body);
    } catch (e) {
      if (!this.later(e)) throw e;
      const { server, account } = await this.settings();
      const { outbox = [] } = await ext.storage.local.get([ "outbox" ]);
      await ext.storage.local.set({ outbox: [ ...outbox, { server, account, path, body } ] });
      return null;
    }
  },
  later(e) { return e.message === "unreachable" || e.message === "unauthorized" || e.status >= 500 || e.status === 429; },
  async waiting() {
    const { outbox = [] } = await ext.storage.local.get([ "outbox" ]);
    return outbox.length;
  },
  // Sends only the entries made for the server and workspace now chosen, so
  // they never go to another one; the rest wait until it is chosen again.
  // Stops at the first entry that cannot be sent yet. An entry the server
  // refuses is dropped, as sending it again would fail the same way.
  async flush() {
    const { server, account } = await this.settings();
    for (;;) {
      const { outbox = [] } = await ext.storage.local.get([ "outbox" ]);
      const entry = outbox.find((e) => e.server === server && e.account === account);
      if (!entry) return;
      try {
        await this.request("POST", entry.path, entry.body);
      } catch (e) {
        if (this.later(e) || e.message === "not_connected") throw e;
      }
      const { outbox: now = [] } = await ext.storage.local.get([ "outbox" ]);
      await ext.storage.local.set({ outbox: now.filter((e) => e.body.id !== entry.body.id) });
    }
  },
  complete(id) { return this.request("POST", `/tasks/${id}/complete`); },
  reopen(id) { return this.request("POST", `/tasks/${id}/reopen`); },

  // Applies the workspace's theme and accent so the popup matches the web app.
  applyPreferences(root, preferences) {
    if (!preferences) return;
    root.dataset.theme = preferences.theme || "system";
    root.dataset.accent = preferences.accent || "orange";
    root.dataset.font = preferences.font || "sans";
    root.dataset.density = preferences.density || "comfortable";
  },

  describe(error) {
    switch (error.message) {
      case "unreachable": return "Can't reach the server";
      case "unauthorized": return "Signed out";
      case "not_connected": return "Not connected";
      default: return error.message;
    }
  },

  // The toolbar button: a dot on the icon while unscheduled items wait, with
  // the count in the tooltip, or a red "!" badge whose reason shows on hover.
  async showCount(today) {
    const count = today.inbox_count ?? 0;
    await this.icon(count > 0 ? "icon-dot" : "icon");
    await this.badge("", "#b4232c", count > 0 ? `Aquamarine: ${count} waiting` : "Aquamarine");
  },
  async showFailure(error) {
    await this.icon("icon");
    await this.badge("!", "#b4232c", `Aquamarine: ${this.describe(error)}`);
  },
  async icon(name) {
    await ext.action.setIcon({ path: Object.fromEntries([ 16, 32, 48 ].map((size) => [ size, `icons/${name}-${size}.png` ])) });
  },
  async badge(text, color, title) {
    await ext.action.setBadgeBackgroundColor({ color });
    await ext.action.setBadgeText({ text });
    await ext.action.setTitle({ title });
  }
};

globalThis.AquamarineApi = AquamarineApi;
globalThis.ext = ext;
