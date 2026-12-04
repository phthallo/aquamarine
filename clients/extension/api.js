// Shared by the popup, the options page and the background worker.
// Settings live in extension storage: server, token, account, and `scoped`
// for a token from GitHub sign-in, which has only SCOPES in one workspace.
const ext = globalThis.browser ?? globalThis.chrome;

// Today, tasks, captures (which write:tasks covers) and reading preferences.
const SCOPES = [ "read:workspace", "read:tasks", "write:tasks", "read:calendar", "read:routines" ];

const AquamarineApi = {
  async settings() {
    const { server = "", token = "", account = "", scoped = false } = await ext.storage.local.get([ "server", "token", "account", "scoped" ]);
    return { server: server.replace(/\/+$/, ""), token, account, scoped };
  },

  async save(values) {
    await ext.storage.local.set(values);
  },

  async request(method, path, body) {
    const { server, token, account } = await this.settings();
    if (!server || !token) throw new Error("not_connected");
    const headers = { Accept: "application/json", Authorization: `Bearer ${token}` };
    if (account) headers["X-Aquamarine-Account"] = account;
    if (body) headers["Content-Type"] = "application/json";
    let response;
    try {
      response = await fetch(`${server}/api/v1${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    } catch {
      throw new Error("unreachable");
    }
    if (response.status === 401) throw new Error("unauthorized");
    if (response.status === 204) return null;
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || `http_${response.status}`);
    return data;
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
  githubToken(server, deviceCode, account) {
    return this.unauthenticated(server, "POST", "/session/github/token", { device_code: deviceCode, device_name: "Browser extension", scopes: SCOPES, account_id: account || undefined });
  },

  me() { return this.request("GET", "/me"); },
  updatePreferences(preferences) { return this.request("PATCH", "/me", { preferences }); },
  today() { return this.request("GET", "/today"); },
  capture(text, source = "extension") { return this.request("POST", "/captures", { text, source }); },
  createTask(attrs) { return this.request("POST", "/tasks", attrs); },
  complete(id) { return this.request("POST", `/tasks/${id}/complete`); },
  reopen(id) { return this.request("POST", `/tasks/${id}/reopen`); },

  // Applies the workspace's theme and accent so the popup matches the web app.
  applyPreferences(root, preferences) {
    if (!preferences) return;
    root.dataset.theme = preferences.theme || "system";
    root.dataset.accent = preferences.accent || "orange";
    root.dataset.font = preferences.font || "sans";
    root.dataset.density = preferences.density || "comfortable";
  }
};

globalThis.AquamarineApi = AquamarineApi;
globalThis.ext = ext;
