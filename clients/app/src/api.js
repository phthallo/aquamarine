export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }

  get unauthenticated() {
    return this.status === 401;
  }
}

// JSON client for /api/v1. Device tokens come from the sign-in flow; the
// workspace goes in a header so one token serves every workspace.
export class Api {
  constructor({ server, token = null, account = null, fetch: fetchFn = globalThis.fetch.bind(globalThis), onUnauthenticated = null }) {
    this.server = server;
    this.token = token;
    this.account = account;
    this.fetch = fetchFn;
    this.onUnauthenticated = onUnauthenticated;
  }

  async send(method, path, { query, body } = {}) {
    const url = new URL(`${this.server}/api/v1${path}`);
    for (const [key, value] of Object.entries(query || {})) url.searchParams.set(key, value);
    const headers = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    if (this.account) headers["X-Aquamarine-Account"] = this.account;

    let response;
    try {
      response = await this.fetch(url.toString(), {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20000)
      });
    } catch {
      throw new ApiError(0, `Could not reach ${this.server}`);
    }
    if (response.status === 204) return null;
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // A proxy or error page answered instead of the API.
      throw new ApiError(response.status, `Unexpected reply from ${this.server} (${response.status})`);
    }
    if (response.status >= 400) {
      const message = data && typeof data.error === "string" ? data.error : `Request failed (${response.status})`;
      const error = new ApiError(response.status, message);
      if (error.unauthenticated) this.onUnauthenticated?.(error);
      throw error;
    }
    return data;
  }

  get(path, query) { return this.send("GET", path, { query }); }
  post(path, body = {}) { return this.send("POST", path, { body }); }
  patch(path, body) { return this.send("PATCH", path, { body }); }
  delete(path) { return this.send("DELETE", path); }

  // Sign-in
  serverInfo() { return this.get("/server"); }
  requestCode(email) { return this.post("/session/code", { email_address: email }); }
  redeemCode(code, deviceName) { return this.post("/session", { code, device_name: deviceName }); }
  githubDeviceCode() { return this.post("/session/github/device"); }
  // `{status: pending | slow_down}` until approved, then the session.
  async githubToken(deviceCode, deviceName) {
    return (await this.post("/session/github/token", { device_code: deviceCode, device_name: deviceName })) || { status: "pending" };
  }
  signOut() { return this.delete("/session"); }
  createProfile(name, timezone) { return this.post("/profile", { name, timezone }); }
  createWorkspace(name) { return this.post("/accounts", { name }); }

  // Workspace
  me() { return this.get("/me"); }
  updatePreferences(preferences) { return this.patch("/me", { preferences }); }
  today(date) { return this.get("/today", date ? { date } : undefined); }
  changes(since) { return this.get("/changes", { since: String(since) }); }

  // Records
  tasks() { return this.get("/tasks"); }
  projects() { return this.get("/projects"); }
  pages() { return this.get("/pages"); }
  page(id) { return this.get(`/pages/${id}`); }
  createPage(title, body) { return this.post("/pages", { title, body }); }
  updatePage(id, attrs) { return this.patch(`/pages/${id}`, attrs); }
  routines() { return this.get("/routines"); }
  // The routine with `running_run_id` when a run is in progress.
  routine(id) { return this.get(`/routines/${id}`); }
  run(routineId, runId) { return this.get(`/routines/${routineId}/runs/${runId}`); }

  capture(text) { return this.post("/captures", { text, source: "api" }); }
  // Reads dates, times, repeats, places, durations, priorities, tags and
  // project keywords out of one line with the server's capture rules.
  parse(text) { return this.post("/parse", { text }); }
  // The task with its subtasks.
  task(id) { return this.get(`/tasks/${id}`); }
  createTask(attrs) { return this.post("/tasks", attrs); }
  completeTask(id) { return this.post(`/tasks/${id}/complete`); }
  reopenTask(id) { return this.post(`/tasks/${id}/reopen`); }
  updateTask(id, attrs) { return this.patch(`/tasks/${id}`, attrs); }
  deleteTask(id) { return this.delete(`/tasks/${id}`); }

  startRun(routineId, finishBy) { return this.post(`/routines/${routineId}/runs`, finishBy ? { finish_by: finishBy } : {}); }
  advanceRun(routineId, runId, outcome) { return this.post(`/routines/${routineId}/runs/${runId}/advance`, { outcome }); }
  deferRun(routineId, runId) { return this.post(`/routines/${routineId}/runs/${runId}/defer`); }
  abandonRun(routineId, runId) { return this.post(`/routines/${routineId}/runs/${runId}/abandon`); }
}
