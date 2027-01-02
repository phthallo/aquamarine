// `workflow_blocks` of GET /ai/settings, as routes/workflow_starts.rs and
// routes/workflow_conditions.rs answer it.
const WORKFLOW_RECORDS = [["Task", "task"], ["CalendarEvent", "calendar event"], ["Page", "note"]];
const CONDITION_KINDS = /** @type {const} */ ([
  ["time_between", "clock", []], ["day_in", "clock", []], ["made_by", "maker", ["Task", "CalendarEvent", "Page"]], ["tag", "record", ["Task", "CalendarEvent", "Page"]],
  ...["task_project", "task_assignee", "task_priority", "task_completed", "task_has_due", "task_due_within", "task_title_contains"].map((k) => [k, "record", ["Task"]]),
  ...["event_starts_within", "event_all_day", "event_source", "event_title_contains"].map((k) => [k, "record", ["CalendarEvent"]]),
  ...["note_folder", "note_daily", "note_favorite", "note_category", "note_title_contains"].map((k) => [k, "record", ["Page"]]),
  ["record_field", "record", ["ExtensionRecord"]]
]);
export const WORKFLOW_BLOCKS = {
  records: WORKFLOW_RECORDS.map(([record, label]) => ({ record, label, actions: ["created", "updated", "deleted", ...(record === "Task" ? ["completed"] : [])], tagged: true, sealed: false })),
  conditions: CONDITION_KINDS.map(([kind, group, records]) => ({ kind, group, records, reads_text: kind.endsWith("_title_contains"), fields: [] }))
};

// The server's `Array#to_sentence` of several refusals (params.rs).
const sentence = (/** @type {string[]} */ m) => (m.length < 3 ? m.join(" and ") : `${m.slice(0, -1).join(", ")}, and ${m.at(-1)}`);

// The `starts` and `conditions` a workflow write sends, checked and filled
// in as the server stores them, or the 422 message. The fields of a
// workflow before it had starts are refused, even when null.
// `known`: the workspace's tags, the record kinds whose titles are sealed,
// the installed extensions' collections (`workflow_blocks.records` entries),
// and the starts and conditions stored before, which are not checked again
// unchanged.
function workflowBlocks(/** @type {any} */ body, /** @type {{ tags: string[]; sealed: string[]; projects?: string[]; folders?: string[]; collections?: any[]; before?: any; starts?: any[] }} */ known = { tags: [], sealed: [] }) {
  const collections = known.collections ?? [];
  const collectionOf = (/** @type {any} */ s) => collections.find((r) => r.extension_id === s.extension_id && r.collection === s.collection);
  if (["trigger", "days", "run_at", "every_hours", "on_record", "on_action"].some((key) => key in body)) return "Send starts in place of trigger, days, run_at, every_hours, on_record and on_action";
  /** @type {any} */
  const out = {};
  /** @type {string[]} */
  const errors = [];
  const add = (/** @type {string} */ m) => { if (!errors.includes(m)) errors.push(m); };
  if ("starts" in body) {
    const sent = body.starts ?? [];
    if (!Array.isArray(sent)) return "Starts must be a list";
    if (sent.length > 5) add("A workflow can have at most 5 starts");
    // A start on a collection no longer installed is refused only when the
    // starts or conditions change.
    const KEYS = ["kind", "days", "run_at", "every_hours", "on_record", "on_action", "extension_id", "collection", "anchor", "offset_minutes"];
    const unchanged = !!known.starts && JSON.stringify(body.conditions ?? null) === JSON.stringify(known.before ?? null) && sent.length === known.starts.length && sent.every((/** @type {any} */ s, /** @type {number} */ i) => KEYS.every((k) => (s?.[k] ?? null) === (known.starts?.[i]?.[k] ?? null)));
    /** @type {any[]} */
    const starts = [];
    for (const s of sent) {
      if (!["schedule", "interval", "change", "call", "relative"].includes(s?.kind)) { add("Start kind must be schedule, interval, change, call or relative"); continue; }
      const start = { id: `ws${++startIds}`, kind: s.kind, days: null, run_at: null, every_hours: null, on_record: null, on_action: null, extension_id: null, collection: null };
      if (s.kind === "relative") {
        if (!["event_start", "event_end", "task_due", "task_overdue"].includes(s.anchor)) add("Anchor must be event_start, event_end, task_due or task_overdue");
        if (!(Number.isInteger(s.offset_minutes) && Math.abs(s.offset_minutes) <= 10080)) add("Offset minutes must be a whole number from -10080 to 10080");
        Object.assign(start, { anchor: s.anchor, offset_minutes: s.offset_minutes });
      }
      if (s.kind === "schedule") {
        if (/^(daily|weekdays|(MO|TU|WE|TH|FR|SA|SU)(,(MO|TU|WE|TH|FR|SA|SU))*)$/.test(s.days ?? "")) start.days = s.days;
        else add("Days must be daily, weekdays or day codes such as MO,WE");
        if (/^([01]\d|2[0-3]):[0-5]\d$/.test(s.run_at ?? "")) start.run_at = s.run_at;
        else add("Run at must be a time such as 07:00");
      } else if (s.kind === "interval") {
        if (Number.isInteger(s.every_hours) && s.every_hours >= 1 && s.every_hours <= 168) start.every_hours = s.every_hours;
        else add("Every hours must be a whole number from 1 to 168");
      } else if (s.kind === "change") {
        if (!WORKFLOW_RECORDS.some(([r]) => r === s.on_record) && s.on_record !== "ExtensionRecord") add("On record must be Task, CalendarEvent, Page, Project or ExtensionRecord");
        else if (!["created", "updated", "deleted", ...(s.on_record === "Task" ? ["completed"] : [])].includes(s.on_action) && !/^tagged:./.test(s.on_action ?? "")) add("On action must be created, updated, deleted or tagged:<tag>, or completed for a task");
        else if (s.on_record === "ExtensionRecord" && !collectionOf(s) && !unchanged) add("A start on ExtensionRecord needs the extension_id and collection of an installed extension");
        Object.assign(start, { on_record: s.on_record, on_action: s.on_action });
        if (s.on_record === "ExtensionRecord") Object.assign(start, { extension_id: s.extension_id ?? null, collection: s.collection ?? null });
      }
      Object.assign(start, { missing: s.on_record === "ExtensionRecord" && !collectionOf(s) });
      const same = (/** @type {any} */ a) => KEYS.every((k) => a[k] === start[/** @type {keyof typeof start} */ (k)]);
      if (starts.some(same)) add("The same start can't be added twice");
      starts.push(start);
    }
    out.starts = starts;
  }
  if ("conditions" in body) {
    const c = body.conditions;
    const items = c?.items ?? [];
    const conditions = items.flatMap((/** @type {any} */ i) => (i && !("kind" in i) && i.items ? i.items : [i]));
    if (conditions.length > 8 || items.filter((/** @type {any} */ i) => !("kind" in i)).length > 4) add("A workflow can have at most 8 conditions in at most 4 groups");
    if ([...(c?.clock ?? []), ...conditions].some((/** @type {any} */ x) => !CONDITION_KINDS.some(([kind]) => kind === x?.kind))) add(`Condition kind must be one of ${CONDITION_KINDS.map(([kind]) => kind).join(", ")}`);
    const clock = c?.clock ?? [];
    if (clock.some((/** @type {any} */ x, /** @type {number} */ i) => clock.findIndex((/** @type {any} */ y) => y.kind === x.kind) !== i)) add("Clock can have one time_between and one day_in");
    if (clock.some((/** @type {any} */ x) => x.kind === "time_between" && x.from === x.to)) add("time_between needs two different times");
    // Checked again when the conditions or the starts change (`reconditioned`).
    const KEYS = ["kind", "days", "run_at", "every_hours", "on_record", "on_action", "extension_id", "collection", "anchor", "offset_minutes"];
    const restarted = "starts" in body && !(known.starts && body.starts?.length === known.starts.length
      && body.starts.every((/** @type {any} */ s, /** @type {number} */ i) => KEYS.every((k) => (s?.[k] ?? null) === (known.starts?.[i]?.[k] ?? null))));
    if (restarted || JSON.stringify(c ?? null) !== JSON.stringify(known.before ?? null)) {
      for (const x of conditions) {
        if (x.kind === "tag" && !known.tags.includes(x.tag)) add(`There is no tag named ${x.tag} in this workspace`);
        if (x.kind === "task_project" && known.projects && !known.projects.includes(x.project_id)) add("A condition names a project that no longer exists. Remove it.");
        if (x.kind === "note_folder" && known.folders && !known.folders.includes(x.page_id)) add("A condition names a folder that no longer exists. Remove it.");
        const record = x.kind === "event_title_contains" ? "CalendarEvent" : x.kind === "note_title_contains" ? "Page" : null;
        if (record && known.sealed.includes(record)) add(`Title contains can't be used for a ${record === "Page" ? "note" : "calendar event"}: they are end-to-end encrypted in this workspace, so the server can't read their titles`);
        if (x.kind === "record_field") {
          const op = x.op;
          const v = x.value;
          const valid = op === "is" ? v != null : op === "contains" ? typeof v === "string" : op === "lt" || op === "gt" ? typeof v === "number" : Number.isInteger(v) && v >= 0 && v <= 365;
          if (!valid) { add("record_field value must be text for contains, a number for lt and gt, and a whole number from 0 to 365 for within_days"); continue; }
          const watched = (out.starts ?? known.starts ?? []).map(collectionOf).filter(Boolean);
          const sealedOne = watched.find((/** @type {any} */ r) => r.sealed);
          const types = watched.flatMap((/** @type {any} */ r) => r.fields ?? []).filter((/** @type {any} */ f) => f.field === x.field).map((/** @type {any} */ f) => f.type);
          // The type the test fits, as `FieldTest::fits` reads it.
          const fits = op === "is" ? (typeof v === "string" ? "text" : typeof v === "boolean" ? "bool" : "number") : op === "contains" ? "text" : op === "within_days" ? "date" : "number";
          if (!watched.length) add("record_field needs a start on an extension collection");
          else if (sealedOne) add(`record_field can't be used for ${sealedOne.collection}: it is end-to-end encrypted in this workspace, so the server can't read its fields. Use tag instead`);
          else if (!types.length) add(`record_field names ${x.field}, which no collection this workflow starts on declares`);
          else if (!types.includes(fits)) add(`record_field can't test ${x.field} with ${op}`);
        }
      }
    }
    out.conditions = !c || (!c.clock?.length && !items.length) ? null : { clock: c.clock ?? [], match: c.match === "any" ? "any" : "all", items };
  }
  return errors.length ? sentence(errors) : out;
}
let startIds = 0;

// The code every emailed sign-in code is in the fake server.
export const SIGN_IN_CODE = "AB12CD34";
// The 429s of POST /session/code (sessions.rs `CODE_TOO_SOON`, `CODE_TOO_MANY`).
export const CODE_REFUSALS = {
  soon: "A code was sent to this address less than a minute ago. Wait a minute, then request another.",
  many: "Too many codes were sent to this address in the last hour. Use the last one sent, or try again later."
};

// `member` of GET /onboarding before the member answered anything.
const EMPTY_MEMBER = { at: 0, answers: { working_on: null, days: null, dropping: null, people: null }, follow_ups: {}, facts: [], done: false };

// On the device's day, as the server uses the workspace's: a UTC prefix puts
// a morning event east of UTC on the day before.
function onDay(/** @type {string | null | undefined} */ time, /** @type {Date} */ day) {
  if (!time) return false;
  const at = new Date(time.length > 10 ? time : `${time}T00:00:00`);
  return at.getFullYear() === day.getFullYear() && at.getMonth() === day.getMonth() && at.getDate() === day.getDate();
}

// A fetch stand-in that answers the API routes the store uses, with
// records kept in memory.
export function fakeServer(options = {}) {
  // The server's today; the calendar opens on it once it has loaded.
  const today = options.today || "2026-11-03";
  const state = {
    /** @type {Record<string, any>} */
    keepers: {},
    // Answers to questions about the member, by question, as routes/ai/member_questions.rs keeps them.
    memberAnswers: /** @type {Record<string, string>} */ ({}),
    memoryFull: options.memoryFull === true,
    // GET /pages/:id/captures.
    captures: /** @type {{ anchor: string, ai_read: boolean, tasks: number }[]} */ ([]),
    signIn: { github: true, email: true, ...(options.signIn || {}) },
    // GET /settings/sign_in_methods.
    signInMethods: options.signInMethods || null,
    githubPolls: 0,
    githubReady: options.githubReady ?? 1,
    githubSlowDown: options.githubSlowDown ?? false,
    // Emailed sign-in codes, each with the pending token its request was
    // answered and the proof its email link carries. Every code is SIGN_IN_CODE.
    codes: /** @type {{ email: string, pending: string, proof: string, wrong: number, used: boolean }[]} */ ([]),
    // While set, POST /session/code is refused with that limit's 429.
    codeRefusal: /** @type {"soon" | "many" | null} */ (null),
    cursor: 3,
    changes: [],
    tasks: options.tasks || [{ id: "t1", title: "Buy milk", status: "inbox", position: 1, tags: [] }],
    pages: options.pages || [{ id: "p1", title: "Home", icon: null, updated_at: "2026-11-01T10:00:00Z" }],
    pageVersions: /** @type {Record<string, any[]>} */ (options.pageVersions || {}),
    // How many earlier versions the workspace's files have.
    fileVersions: 0,
    routines: options.routines || [],
    projects: options.projects || [],
    focusSessions: options.focusSessions || [],
    stretches: new Set(),
    // GET /reports/time answers timeReport({ from, to }) and keeps each asked range.
    timeReport: /** @type {((range: { from: string | null, to: string | null }) => any) | null} */ (null),
    timeReportAsks: /** @type {{ from: string | null, to: string | null }[]} */ ([]),
    notifications: options.notifications || [],
    activity: options.activity || [],
    // What a deleted record comes back without.
    leftOut: /** @type {string[] | null} */ (null),
    // GET /presence/away: what waited while the member was away.
    away: options.away || { away_since: null, held: [], waiting_for_device: 0 },
    needs: options.needs || [],
    // The cards put off, by key, with the day each is back.
    snoozed: /** @type {Record<string, string>} */ (options.snoozed || {}),
    today,
    leftOff: options.leftOff,
    // GET /records/:kind/:id/marks, by "<kind>/<id>", and each path asked.
    marks: /** @type {Record<string, any[]>} */ (options.marks || {}),
    marksAsked: /** @type {string[]} */ ([]),
    agents: options.agents || [],
    // Other members' agents, which GET /agents counts in workspace_count only.
    othersAgents: options.othersAgents || 0,
    // GET /web/watches, the signed-in member's.
    webWatches: /** @type {any[]} */ (options.webWatches || []),
    // GET /related: the notes answered for each `task:<id>` or `event:<id>`.
    related: /** @type {Record<string, any[]>} */ (options.related || {}),
    // GET /stuck_tasks, and the task ids sent to keep and split.
    stuck: /** @type {any[]} */ (options.stuck || []),
    stuckKept: /** @type {string[]} */ ([]),
    stuckSplit: /** @type {string[]} */ ([]),
    // GET /follow_ups, and the ids marked sent.
    followUps: /** @type {any[]} */ (options.followUps || []),
    followUpsSent: /** @type {string[]} */ ([]),
    watchIds: 0,
    // What POST /agent_questions/discard was sent.
    discardedQuestions: /** @type {{ page_id: string, hash: string }[]} */ ([]),
    // GET /working's rows, newest first.
    working: options.working || [],
    // Workflows as GET /workflows answers them, and each one's runs by its
    // id, newest first.
    workflows: options.workflows || [],
    workflowRuns: /** @type {Record<string, any[]>} */ (options.workflowRuns || {}),
    workflowTries: /** @type {Record<string, any>} */ ({}),
    // By workflow id, the scopes an extension's workflow was given for its member.
    workflowScopes: /** @type {Record<string, string[]>} */ ({}),
    // By record kind, the MCP clients GET /workflows/writers names, or
    // "fails" for a 500.
    workflowWriters: /** @type {Record<string, string[] | "fails">} */ (options.workflowWriters || {}),
    // The tools GET /workflows/tools offers a workflow to run by itself.
    workflowTools: /** @type {any[]} */ (options.workflowTools || []),
    events: options.events || [],
    // Tokens answered 401, as the server does once it signs them out.
    signedOut: /** @type {(string | null)[]} */ ([]),
    /** @type {{ note: string | null; approved: string | null }} */
    agentInstructions: { note: null, approved: null },
    devices: options.devices || [{ id: "d1", kind: "device", name: "This desktop", user_agent: null, ip_address: null, last_used_at: null, created_at: "2026-11-01T10:00:00Z", current: true }],
    /** @type {any[]} */
    runners: options.runners || [],
    webhooks: options.webhooks || [],
    connections: options.connections || [],
    // What the Google account answers; `error` makes it a 502.
    /** @type {{ calendars?: any[], sign_in_again?: boolean, error?: string }} */
    googleCalendars: options.googleCalendars || {},
    earlierEvents: options.earlierEvents || { ready: 0, repeating: 0, encrypted: 0 },
    members: options.members || [{ id: "m1", role: "owner", user_id: "u1", name: "Ada", email_address: "ada@example.com", you: true, created_at: "2026-11-01T10:00:00Z" }],
    invitations: options.invitations || [],
    agents: /** @type {any[]} */ (options.agents || []),
    // The bytes the workspace's files take and its limit, as the member routes answer them.
    storage: { used: 0, limit: 5 * 1024 ** 3 },
    passkeys: options.passkeys || [],
    decisions: /** @type {any[]} */ ([]),
    // Registered extension declarations by id, and their records.
    extensions: /** @type {Record<string, any>} */ ({}),
    records: /** @type {{ id: string, extension_id: string, collection: string, data?: any, tags?: string[], ciphertext?: string, key_version?: number }[]} */ (options.records || []),
    encrypted: /** @type {Record<string, Record<string, number>>} */ ({}),
    files: /** @type {{ id: string, extension_id: string, ciphertext: string }[]} */ ([]),
    attachments: /** @type {any[]} */ ([]),
    // The reason every upload is refused with (413), while set.
    refuseUploads: /** @type {string | null} */ (null),
    // Uploads fail as fetch does with no network, while set.
    uploadsUnreachable: false,
    // What POST /settings/import was sent: the zip's notes by path, or the files.
    imported: /** @type {Record<string, string> | null} */ (null),
    grants: /** @type {any[]} */ ([]),
    devicePublicKey: /** @type {string | null} */ (null),
    collectionsToRekey: /** @type {{ extension_id: string, collection: string }[]} */ ([]),
    // GET /identity_key; null until a test plays a desktop that set one up.
    identity: /** @type {any} */ (null),
    requests: /** @type {{ method: string, path: string, query: string, body: any, headers: any }[]} */ ([]),
    unauthorized: false,
    // DELETE /profile went through: the person's tokens are gone.
    accountDeleted: false,
    down: false,
    // Every request waits until this settles.
    hold: /** @type {Promise<void> | null} */ (null),
    // true refuses every write with 422; a number refuses with that status.
    refuse: /** @type {boolean | number} */ (false),
    // How many of the next note or tag writes meet a concurrent change twice,
    // and are answered 409 with nothing written.
    deadlocks: 0,
    // The encrypted collections whose key the person leaving gave other
    // members whose devices haven't opened it (`members::unopened_keys`).
    unopenedKeys: options.unopenedKeys || 0,
    onboardingStep: /** @type {string | null} */ (null),
    onboardingAnswers: /** @type {{ uses: string[], hours: string | null }} */ ({ uses: [], hours: null }),
    member: /** @type {any} */ (EMPTY_MEMBER),
    comments: /** @type {any[]} */ ([]),
    // Groups of handwriting, as /ink keeps them.
    ink: /** @type {any[]} */ ([])
  };
  const me = {
    // Answered unless a test passes `diagnosticsConsent: null`, so the
    // notification that asks stays out of other tests' lists.
    user: /** @type {{ id: string; name: string; ai_enabled: boolean; diagnostics_consent?: string | null }} */ ({ id: "u1", name: "Ada", ai_enabled: !!options.aiEnabled, diagnostics_consent: "diagnosticsConsent" in options ? options.diagnosticsConsent : "declined" }),
    account: { id: options.accountId || "a1", name: "Personal", onboarded: options.onboarded ?? true, role: options.role || "owner", setup_pending: !!options.setupPending, preferences: { theme: "system", time_format: "24h", ...(options.preferences || {}) } },
    accounts: /** @type {{ id: string, name: string, onboarded?: boolean }[]} */ ([{ id: "a1", name: "Personal", onboarded: options.onboarded ?? true }]),
    tag_colors: options.tagColors || {},
    cursor: state.cursor
  };

  // A renamed tag's id, by its name now; every other tag's id is its name.
  const tagIds = new Map();
  const json = (body, status = 200) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  // Like the server's create routes: a client id already taken answers that
  // record with 200 and makes nothing.
  const repeat = (list, body) => (body.id ? list.find((r) => r.id === body.id) : null);
  const captures = new Map();
  // Every task made by a create, as the server refuses a deleted one's id.
  const madeTasks = new Set();

  // `redeem_magic_link`: the unused code of `email` that `pending` (the
  // token POST /session/code answered, or its email link's proof) names,
  // or why there is none.
  function redeemCode(email, pending) {
    const found = pending ? state.codes.find((c) => !c.used && c.email === String(email || "").trim().toLowerCase() && (c.pending === pending || c.proof === pending)) : null;
    if (!found) return "That code has expired. Request a new one.";
    if (found.wrong >= 10) return "Too many wrong codes. Request a new code.";
    return found;
  }

  // A distinct updated_at per write, as the server's would be.
  let clock = 0;
  const stamp = () => new Date(Date.UTC(2026, 10, 1) + ++clock).toISOString();

  // /attachments as the server answers it: a plain name already taken gets
  // the next number, and the bytes are kept as sent.
  async function attachments(u, path, method, init) {
    state.requests.push({ method, path, query: u.search, body: {}, headers: init.headers });
    if (path === "/attachments" && method === "GET") return json({ attachments: state.attachments.map(({ bytes: _b, ...row }) => row) });
    if (path === "/attachments" && method === "POST") {
      if (state.uploadsUnreachable) throw new TypeError("Failed to fetch");
      if (state.refuseUploads) return json({ error: state.refuseUploads }, 413);
      const bytes = new Uint8Array(await new Response(init.body).arrayBuffer());
      const q = u.searchParams;
      const sealed = q.has("ciphertext");
      let name = q.get("name");
      for (let n = 1; name && state.attachments.some((a) => a.name?.toLowerCase() === name.toLowerCase()); n++) name = q.get("name").replace(/(\.\w+)?$/, ` ${n}$1`);
      const sha256 = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
      const row = {
        id: q.get("id"), name: sealed ? null : name, content_type: sealed ? "application/octet-stream" : init.headers["Content-Type"], size: bytes.length, sha256, sealed,
        ...(sealed ? { ciphertext: q.get("ciphertext"), key_version: Number(q.get("key_version")) } : {}), created_at: stamp(), bytes
      };
      state.attachments.push(row);
      const { bytes: _b, ...shown } = row;
      return json(shown, 201);
    }
    const found = state.attachments.find((a) => a.id === path.split("/").pop());
    return found ? new Response(found.bytes) : json({ error: "Not found" }, 404);
  }

  async function fetch(url, init = {}) {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/api\/v1/, "");
    const method = init.method || "GET";
    if (path.startsWith("/attachments")) return attachments(u, path, method, init);
    const body = init.body instanceof FormData ? init.body : init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : init.body ? JSON.parse(init.body) : {};
    state.requests.push({ method, path, query: u.search, body, headers: init.headers });
    if (state.hold) await state.hold;
    if (state.down) throw new TypeError("fetch failed");
    if (state.refuse && method !== "GET") return json({ error: "Title is too long" }, state.refuse === true ? 422 : state.refuse);
    if (state.unauthorized || (state.accountDeleted && path !== "/server")) return json({ error: "Sign in again" }, 401);
    if (state.signedOut.includes(init.headers?.Authorization?.replace(/^Bearer /, ""))) return json({ error: "unauthenticated" }, 401);
    // The extension whose own token, minted at /settings/devices, made the request.
    const bearer = init.headers?.Authorization?.replace(/^Bearer /, "");
    const tokenExtension = state.devices.find((d) => d.kind === "extension" && `tok-${d.id}` === bearer)?.extension_id ?? null;

    if (path === "/server") return json({ name: "Aquamarine", sign_in: state.signIn, sign_up: options.signUp ?? "open" });
    if (path === "/access_requests" && method === "POST") return new Response(null, { status: 202 });
    if (path === "/session/code" && method === "POST") {
      if (state.codeRefusal) return json({ error: CODE_REFUSALS[state.codeRefusal] }, 429);
      const sent = { email: String(body.email_address || "").trim().toLowerCase(), pending: `pending-${state.codes.length + 1}`, proof: `proof-${state.codes.length + 1}`, wrong: 0, used: false };
      state.codes.push(sent);
      return json({ pending: sent.pending }, 202);
    }
    if (path === "/session" && method === "POST") {
      const found = redeemCode(body.email_address, body.pending);
      if (typeof found === "string") return json({ error: found }, 401);
      if (String(body.code || "").trim().toUpperCase() !== SIGN_IN_CODE) {
        found.wrong++;
        return json({ error: "That code is not right. Check it and try again." }, 401);
      }
      found.used = true;
      return json({ token: "tok", user: me.user, accounts: me.accounts }, 201);
    }
    if (path === "/session" && method === "DELETE") return json(null, 204);
    if (path === "/session/capabilities" && method === "PUT") return json(null, 204);
    if (path === "/session/github/device") return json({ device_code: "dev", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", interval: 1 });
    if (path === "/session/github/token") {
      state.githubPolls += 1;
      if (state.githubSlowDown && state.githubPolls === 1) return json({ status: "slow_down" }, 202);
      if (state.githubPolls <= state.githubReady) return json({ status: "pending" }, 202);
      return json({ token: "tok", user: options.newUser ? null : me.user, accounts: options.newUser ? [] : me.accounts }, 201);
    }
    const webStart = path.match(/^\/session\/(github|google)\/web$/);
    if (webStart) return json({ code: "web-code", url: `https://s/session/${webStart[1]}/start?code=web-code` }, 201);
    if (/^\/session\/(github|google)\/web\/token$/.test(path)) {
      state.githubPolls += 1;
      if (body.code !== "web-code") return json({ error: "That sign-in has expired. Try again." }, 401);
      if (state.githubPolls <= state.githubReady) return json({ status: "pending" }, 202);
      return json({ token: "tok", user: options.newUser ? null : me.user, accounts: options.newUser ? [] : me.accounts }, 201);
    }
    const onboarding = () => ({ done: me.account.onboarded !== false, step: state.onboardingStep || "workday", preferences: me.account.preferences, projects: state.projects.map((p) => p.name), answers: state.onboardingAnswers, member: state.member });
    if (path === "/onboarding" && method === "GET") return json(onboarding());
    if (path === "/onboarding" && method === "PATCH") {
      Object.assign(me.account.preferences, body.preferences || {});
      if (body.at) state.onboardingStep = body.at;
      if (body.answers) state.onboardingAnswers = { ...state.onboardingAnswers, ...body.answers };
      // Like the server: a question left out keeps its value, `facts` replaces the list.
      if (body.member) {
        const m = body.member;
        state.member = {
          ...state.member,
          ...(m.at != null ? { at: m.at } : {}),
          answers: { ...state.member.answers, ...m.answers },
          follow_ups: Object.fromEntries(Object.entries({ ...state.member.follow_ups, ...m.follow_ups }).filter(([, f]) => f)),
          ...(m.facts ? { facts: m.facts } : {}),
          ...(m.drafts ? { drafts: m.drafts } : {}),
          ...(m.added ? { added: m.added } : {}),
          ...(m.projects ? { projects: m.projects } : {})
        };
      }
      if (body.step === "questions") {
        state.member = { ...EMPTY_MEMBER, done: true };
        delete me.account.questions_pending;
      }
      if (body.step === "first") {
        state.member = { ...EMPTY_MEMBER, done: true };
        me.account.setup_pending = false;
        // Like the server: a finished workspace makes nothing more.
        if (body.skip || me.account.onboarded !== false) { me.account.onboarded = true; return json(onboarding()); }
        for (const name of body.projects || []) state.projects.push({ id: `pr${state.projects.length + 1}`, name, color: "gray", keyword: null, archived_at: null, position: state.projects.length });
        if (body.starter) state.pages.push({ id: "seed", title: "Start here", icon: null, updated_at: "2026-11-01T10:00:00Z" });
        me.account.onboarded = true;
      }
      return json(onboarding());
    }
    if (path === "/profile" && method === "POST") {
      // Like the server, the first workspace takes the given name or one made from the person's.
      const own = me.accounts.find((a) => a.id === "a1") ?? me.accounts[0];
      me.account.name = own.name = String(body.workspace || "").trim() || `${body.name}'s workspace`;
      return json({ user: { id: "u1", name: body.name }, accounts: me.accounts }, 201);
    }
    if (path.startsWith("/accounts/") && method === "PATCH") {
      const account = me.accounts.find((a) => a.id === path.slice("/accounts/".length));
      if (!account) return json({ error: "not found" }, 404);
      account.name = String(body.name).trim();
      if (me.account.id === account.id) me.account.name = account.name;
      return json({ id: account.id, name: account.name, onboarded: true });
    }
    if (path === "/accounts") {
      const account = { id: `a${me.accounts.length + 1}`, name: body.name };
      me.accounts.push(account);
      return json(account, 201);
    }
    if (path === "/me" && method === "GET") return json({ ...me, cursor: state.cursor });
    if (path === "/me" && method === "PATCH") {
      const { extensions: _whole, ...prefs } = body.preferences || {};
      // `managedPrefs`: workspace keys a plain member may not change. The
      // server refuses the whole write when it holds one.
      if (Object.keys(prefs).some((k) => options.managedPrefs?.includes(k))) return json({ error: "Only workspace admins can do that." }, 403);
      Object.assign(me.account.preferences, prefs);
      if (body.extension_approvals) {
        const hash = { ...(me.account.preferences.extensions || {}) };
        for (const [id, approval] of Object.entries(body.extension_approvals)) {
          if (approval) hash[id] = approval;
          else delete hash[id];
        }
        me.account.preferences.extensions = hash;
      }
      if (body.diagnostics_consent) me.user.diagnostics_consent = body.diagnostics_consent;
      return json({ ...me, cursor: state.cursor });
    }
    if (path === "/settings/import" && method === "POST") {
      const vault = body.get?.("vault");
      if (vault) {
        const { unzipSync, strFromU8 } = await import("fflate");
        state.imported = Object.fromEntries(Object.entries(unzipSync(new Uint8Array(await vault.arrayBuffer()))).map(([p, b]) => [p, strFromU8(b)]));
      }
      return json({ created: 0, updated: 0, skipped: 0 });
    }
    if (path === "/settings/export" && method === "GET") {
      const { zipSync, strToU8 } = await import("fflate");
      return new Response(zipSync({ "Home.md": strToU8("# Home\n") }), { headers: { "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="ws-notes.zip"' } });
    }
    if (path === "/settings/connections" && method === "GET") return json(state.connections);
    if (path === "/ai/services" && method === "GET") return json(options.services || []);
    if (path === "/calendar_feeds" && method === "GET") return json([]);
    if (path === "/settings/connections" && method === "POST") return json({ url: `https://${body.provider}.test/oauth` });
    if (path === "/settings/tags" && method === "GET") {
      const uses = new Map();
      for (const t of [...state.pages, ...state.tasks, ...state.records].flatMap((r) => r.tags || [])) uses.set(t, (uses.get(t) || 0) + 1);
      return json([...uses].map(([name, n]) => ({ id: tagIds.get(name) ?? name, name, color: options.tagColors?.[name] || "gray", uses: n })));
    }
    const connectionSync = path.match(/^\/settings\/connections\/([^/]+)\/sync$/);
    if (connectionSync && method === "POST") return json({ ok: true }, 202);
    if (path === "/settings/connections/google_calendar/calendars") {
      const { error, ...found } = state.googleCalendars;
      return error ? json({ error }, 502) : json({ sign_in_again: false, calendars: [], ...found });
    }
    if (path === "/settings/connections/google_calendar/events") {
      const counts = { ...state.earlierEvents };
      if (method === "GET") return json(counts);
      if (!state.connections.find((c) => c.provider === "google_calendar").connection.settings.push_events) return json({ error: "Turn on sending calendar events to Google first." }, 422);
      state.earlierEvents.ready = 0;
      return json(counts, 202);
    }
    const connectionMatch = path.match(/^\/settings\/connections\/([^/]+)$/);
    if (connectionMatch && method === "PATCH") {
      const found = state.connections.find((c) => c.provider === connectionMatch[1]);
      found.connection = { ...found.connection, settings: { ...found.connection.settings, ...body.settings } };
      return json(found);
    }
    if (path.startsWith("/settings/agent_instructions")) {
      const kept = state.agentInstructions;
      if (method === "PUT") Object.assign(kept, { note: body.note, approved: null });
      const page = state.pages.find((p) => p.id === kept.note);
      const text = page && !page.archived_at && page.body ? `<block>\n${page.body.slice(0, 4000)}\n</block>` : null;
      const digest = text && `digest of ${text}`;
      const refused = method === "POST" && (!digest || body.digest !== digest);
      if (method === "POST" && !refused) kept.approved = digest;
      const stated = !page ? "none" : page.archived_at ? "archived" : !text ? "empty" : kept.approved === digest ? "approved" : kept.approved !== null ? "changed" : "not_approved";
      const panel = { note: page?.id ?? null, title: page?.title ?? null, state: stated, text, digest, cut: !!text && page.body.length > 4000 };
      return refused ? json({ ...panel, error: "The text changed. Check it again." }, 409) : json(panel);
    }
    if (path === "/settings/devices" && method === "GET") return json(state.devices);
    if (path === "/settings/devices" && method === "POST") {
      const access = body.access ?? (body.kind === "extension" || body.key_token ? undefined : { level: "full", areas: {} });
      const device = { ...(access && { access, ...(access.level !== "full" && { idle_days: 90 }) }), id: `d${state.devices.length + 1}`, kind: body.kind || "device", name: body.name || "Device", scopes: body.scopes || null, extension_id: body.extension_id || null, user_agent: null, ip_address: null, last_used_at: null, created_at: new Date().toISOString(), current: false };
      state.devices.push(device);
      return json({ ...device, token: `tok-${device.id}` }, 201);
    }
    // Runners. Adding one needs a desktop that holds the whole key, played
    // by `options.wholeKey`.
    if (path === "/settings/runners" && method === "GET") return json(state.runners);
    if (path === "/settings/runners" && method === "POST") {
      if (!options.wholeKey) return json({ error: "only a desktop device that holds the whole account key can add a runner" }, 403);
      const runner = { id: `r${state.runners.length + 1}`, name: body.name, registered: false, approved: false, created_at: new Date().toISOString(), last_used_at: null, runs_workflows: false };
      state.runners.push(runner);
      return json({ runner, token: `runner-token-${runner.id}` }, 201);
    }
    const runner = path.match(/^\/settings\/runners\/([^/]+)$/);
    if (runner && method === "DELETE") {
      const found = state.runners.find((r) => r.id === runner[1]);
      if (!found) return json({ error: "Not found" }, 404);
      if (found.approved) return json({ error: "This runner holds your account key. Remove it by replacing the account key, which also moves your encrypted data to new keys." }, 409);
      state.runners = state.runners.filter((r) => r.id !== runner[1]);
      return json(null, 204);
    }
    const device = path.match(/^\/settings\/devices\/([^/]+)$/);
    if (device && method === "DELETE") {
      if (state.devices.find((d) => d.id === device[1])?.current) return json({ error: "This device is the one you are using. Sign out instead." }, 422);
      state.devices = state.devices.filter((d) => d.id !== device[1]);
      return json(null, 204);
    }
    if (device && method === "PATCH" && "idle_days" in body) {
      Object.assign(state.devices.find((d) => d.id === device[1]), body);
      return json(null, 204);
    }
    if (device && method === "PATCH" && body.access) {
      const found = state.devices.find((d) => d.id === device[1]);
      if (!found?.access) return json({ error: "Not found" }, 404);
      const { level = found.access.level, areas } = body.access;
      const merged = level === "full" ? {} : Object.fromEntries(Object.entries({ ...found.access.areas, ...areas }).filter(([, l]) => l !== null));
      return json(Object.assign(found, { access: { level, areas: merged }, idle_days: level === "full" ? undefined : found.idle_days ?? 90 }));
    }
    if (path === "/settings/webhooks" && method === "GET") return json(state.webhooks);
    if (path === "/settings/webhooks" && method === "POST") {
      const webhook = { id: `w${state.webhooks.length + 1}`, url: body.url, events: body.events, enabled: true, last_delivered_at: null, last_status: null, created_at: new Date().toISOString() };
      state.webhooks.push(webhook);
      return json({ ...webhook, secret: `secret-${webhook.id}` }, 201);
    }
    const webhook = path.match(/^\/settings\/webhooks\/([^/]+)$/);
    if (webhook) {
      const record = state.webhooks.find((w) => w.id === webhook[1]);
      if (!record) return json({ error: "not found" }, 404);
      if (method === "PATCH") return json(Object.assign(record, body));
      if (method === "DELETE") {
        state.webhooks = state.webhooks.filter((w) => w.id !== record.id);
        return json(null, 204);
      }
    }
    const membersPayload = () => ({ members: state.members, agents: state.agents, invitations: state.invitations, files: state.storage });
    if (path === "/settings/members") return json(membersPayload());
    // `members::create_agent` and the routes after it, as the owner u1.
    if (path === "/settings/agents" && method === "POST") {
      if (!String(body.name || "").trim()) return json({ error: "Name can't be blank" }, 422);
      const first = (/** @type {string} */ name) => name.trim().split(" ")[0].toLowerCase();
      const taken = [...state.members, ...state.agents].some((/** @type {any} */ who) => first(who.name) === first(body.name));
      if (taken && !body.free_name) return json({ error: "Someone in this workspace already goes by that name or its first word" }, 422);
      if (taken) body.name = `Ada's ${body.name[0].toLowerCase()}${body.name.slice(1)}`;
      const id = `agent-${state.agents.length + 1}`;
      // Both shapes: /settings/members' agent and /agents' row.
      state.agents.push({ user_id: id, id, name: body.name.trim(), owner_id: "u1", owner_name: "Ada", yours: true, memory_page_id: null, created_at: "2026-12-18T10:00:00Z", provider_id: body.provider_id ?? null, instructions: body.instructions ?? null,
        slug: body.slug ?? null, model: null, runs_on: [], workflows: [], week: { done: 0, undone: 0, waiting: 0, dismissed: 0, kept: null, counted_tokens: 0, output_tokens: 0 } });
      return json(membersPayload(), 201);
    }
    const agent = path.match(/^\/settings\/agents\/([^/]+)$/);
    if (agent) {
      const record = state.agents.find((a) => a.user_id === agent[1]);
      if (!record) return json({ error: "not found" }, 404);
      if (method === "PATCH") return (Object.assign(record, body), json(membersPayload()));
      if (method === "DELETE") return (state.agents = state.agents.filter((a) => a !== record), json(null, 204));
    }
    const you = () => state.members.find((m) => m.you);
    // `members::unopened_keys`: keys the leaver gave that other members' devices haven't opened.
    const stranded = () => state.unopenedKeys > 0 && !body?.confirm_unopened_keys
      && json({ error: `${state.unopenedKeys} encrypted collection${state.unopenedKeys === 1 ? " has" : "s have"} a key the other members' devices haven't opened yet. They open it the next time they use the app.`, code: "unopened_keys", count: state.unopenedKeys }, 409);
    if (path === "/settings/membership" && method === "DELETE") {
      if (you()?.role === "owner") return json({ error: "The owner cannot leave the workspace. Delete it instead, once it has no other members." }, 422);
      const refused = stranded();
      if (refused) return refused;
      state.members = state.members.filter((m) => !m.you);
      me.accounts = me.accounts.filter((a) => a.id !== me.account.id);
      return json(null, 204);
    }
    // As `destroy_profile`: the code first, which a refusal after it leaves unused.
    if (path === "/profile" && method === "DELETE") {
      const found = redeemCode(you()?.email_address, body.pending);
      if (typeof found === "string") return json({ error: found }, 422);
      if (String(body.code || "").trim().toUpperCase() !== SIGN_IN_CODE) {
        found.wrong++;
        return json({ error: "That code is not right. Check it and try again." }, 422);
      }
      if (you()?.role === "owner" && state.members.length > 1) return json({ error: `You own ${me.account.name}, which has other members. Remove them or delete that workspace first.` }, 422);
      const refused = stranded();
      if (refused) return refused;
      const live = state.pages.filter((p) => p.publication?.live);
      if (live.length && !body.confirm_takedown) {
        return json({ error: `This takes ${live.length === 1 ? "a published page" : `${live.length} published pages`} offline.`, publications: live.map((p) => ({ title: p.title, path: p.publication.path, url: `https://s${p.publication.path}` })), linked_from: [] }, 409);
      }
      found.used = true;
      state.accountDeleted = true;
      return json(null, 204);
    }
    const membership = path.match(/^\/settings\/members\/([^/]+)$/);
    if (membership && method === "DELETE") {
      if (!state.members.some((m) => m.id === membership[1])) return json({ error: "not found" }, 404);
      const refused = stranded();
      if (refused) return refused;
      state.members = state.members.filter((m) => m.id !== membership[1]);
      return json(null, 204);
    }
    if (membership && method === "PATCH") {
      const record = state.members.find((m) => m.id === membership[1]);
      if (!record) return json({ error: "not found" }, 404);
      record.role = body.role;
      return json(membersPayload());
    }
    if (path === "/settings/invitations" && method === "POST") {
      state.invitations.push({ id: `i${state.invitations.length + 1}`, email_address: body.email_address, created_at: new Date().toISOString() });
      return json(membersPayload(), 201);
    }
    if (path === "/settings/passkeys/options" && method === "POST") {
      return json({ challenge: "AQID", challenge_token: "signed", rp: { name: "Aquamarine", id: "s" }, user: { id: "ab12", name: "ada@example.com", displayName: "Ada" }, pubKeyCredParams: [{ type: "public-key", alg: -7 }], excludeCredentials: [{ type: "public-key", id: "BAUG" }] });
    }
    if (path === "/settings/passkeys" && method === "POST") {
      if (body.challenge_token !== "signed") return json({ error: "The registration request expired. Start again." }, 422);
      const passkey = { id: `pk${state.passkeys.length + 1}`, name: body.name || "Passkey", created_at: new Date().toISOString(), credential: body.credential };
      state.passkeys.push(passkey);
      return json(passkey, 201);
    }
    if (path === "/settings/passkeys") return json(state.passkeys);
    if (path === "/settings/sign_in_methods") return json(state.signInMethods);
    const unlink = method === "DELETE" && path.match(/^\/session\/(github|google)$/);
    if (unlink && state.signInMethods) {
      state.signInMethods[unlink[1]] = { ...state.signInMethods[unlink[1]], linked: false, account: null, can_disconnect: false };
      return new Response(null, { status: 303, headers: { location: "/a1/app/settings/sign-in-and-devices" } });
    }
    if (path === "/report" && options.report) return json(options.report);
    if (path === "/today") return json({ date: state.today, scheduled: [], due: [], overdue: [], events: state.events.filter((e) => onDay(e.starts_at, new Date(`${state.today}T00:00:00`))), routines: options.dueRoutines || [], inbox_count: state.tasks.filter((t) => t.status === "inbox").length, next_task: null });
    if (path === "/calendar") {
      const from = u.searchParams.get("from");
      const to = u.searchParams.get("to");
      const days = [];
      for (let d = new Date(`${from}T00:00:00`); d <= new Date(`${to}T00:00:00`); d.setDate(d.getDate() + 1)) {
        const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        days.push({ date, events: state.events.filter((e) => onDay(e.starts_at, d)), scheduled: state.tasks.filter((t) => onDay(t.scheduled_at, d)), due: state.tasks.filter((t) => t.due_on === date && !t.scheduled_at) });
      }
      return json({ from, to, today: state.today, hours: [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18], days });
    }
    if (path === "/calendar_events" && method === "GET" && u.searchParams.get("extension_id")) {
      const record = u.searchParams.get("record_id");
      const only = u.searchParams.get("id");
      const found = state.events.filter((e) => e.extension_id === u.searchParams.get("extension_id") && (!record || e.record_id === record) && (!only || e.id === only));
      // The server answers the newest 200 by start.
      return json([...found].sort((a, b) => String(b.starts_at).localeCompare(String(a.starts_at))).slice(0, 200));
    }
    if (path === "/calendar_events" && method === "GET" && u.searchParams.get("series_id")) {
      return json(state.events.filter((e) => e.series_id === u.searchParams.get("series_id")));
    }
    // As the app asks it (`linking=1`): only what links `ref`, 200 of each kind, never a sealed row.
    if (path === "/about" && method === "GET") {
      const ref = u.searchParams.get("ref") || "";
      const note = ref.startsWith("aquamarine/note-") ? ref.slice("aquamarine/note-".length) : null;
      const title = note && state.pages.find((p) => p.id === note)?.title;
      const clear = (/** @type {any[]} */ rows) => rows.filter((r) => !r.ciphertext);
      const linked = (/** @type {any} */ r) => (r.record_refs || []).includes(ref);
      /** @type {Record<string, { id: string, title: string, of?: string }[]>} */
      const found = {
        note: clear(state.pages).filter((p) => p.id !== note && !p.archived_at && ((p.body || "").includes(`](aquamarine:${ref})`) || (title && (p.links || []).includes(title)))),
        task: clear(state.tasks).filter(linked),
        event: clear(state.events).filter((e) => e.title && linked(e)),
        project: state.projects.filter((p) => note && p.page_id === note).map((p) => ({ id: p.id, title: p.name })),
        routine: state.routines.filter((r) => note && (r.steps || []).some((/** @type {any} */ s) => s.page_id === note)).map((r) => ({ id: r.id, title: r.name }))
      };
      for (const r of clear(state.records)) {
        if (`${r.extension_id}/${r.id}` === ref || !JSON.stringify(r.data ?? {}).includes(JSON.stringify(ref))) continue;
        const person = r.data.person_ids?.[0];
        (found[`${r.extension_id}/${r.collection}`] ??= []).push({ id: r.id, title: r.data.title ?? r.data.name ?? r.data.summary ?? r.collection, ...(person && { of: `${r.extension_id}/${person}` }) });
      }
      const long = Object.entries(found).filter(([, rows]) => rows.length > 200);
      return json({
        connections: Object.entries(found).flatMap(([kind, rows]) => rows.slice(0, 200).map((r) => ({ kind, id: r.id, title: r.title, ...(r.of && { of: r.of }) }))),
        ...(long.length && { more: Object.fromEntries(long.map(([kind, rows]) => [kind, rows.length - 200])) })
      });
    }
    if (path === "/extensions/aquamarine/encryption/calendar_events/records" && method === "GET") {
      const sealed = state.events.filter((e) => e.ciphertext);
      if (u.searchParams.get("stamps")) return json(sealed.map((e) => ({ id: e.id, updated_at: e.updated_at })));
      const ids = (u.searchParams.get("ids") || "").split(",");
      return json(sealed.filter((e) => ids.includes(e.id)).map((e) => ({ id: e.id, updated_at: e.updated_at, ciphertext: e.ciphertext, key_version: e.key_version })));
    }
    if (path === "/calendar_events" && method === "POST") {
      const known = repeat(state.events, body);
      if (known) return json(known);
      const event = { ...body, id: body.id || `e${state.events.length + 1}`, source: "aquamarine", updated_at: stamp() };
      state.events.push(event);
      return json(event, 201);
    }
    const eventMatch = path.match(/^\/calendar_events\/([^/]+)$/);
    if (eventMatch) {
      const event = state.events.find((e) => e.id === eventMatch[1]);
      if (!event) return json({ error: "Not found" }, 404);
      if (method === "GET") return json(event);
      if (method === "DELETE") {
        // With a repeating event go the events that replace its occurrences.
        state.events = state.events.filter((e) => e !== event && e.series_id !== event.id);
        return json(null, 204);
      }
      const { base_updated_at: base, ...fields } = body;
      if (base && base !== event.updated_at) return json({ error: "This event changed since base_updated_at.", event }, 409);
      Object.assign(event, fields, { updated_at: stamp() });
      return json(event);
    }
    if (path === "/tasks" && method === "GET") {
      const ref = u.searchParams.get("reference");
      return json(ref ? state.tasks.filter((t) => (t.record_refs || []).includes(ref)) : state.tasks);
    }
    if (path === "/projects" && method === "GET") return json(u.searchParams.get("archived") ? state.projects : state.projects.filter((p) => !p.archived_at));
    if (path === "/projects" && method === "POST") {
      const known = repeat(state.projects, body);
      if (known) return json(known);
      const project = { id: `pr${state.projects.length + 1}`, color: "gray", keyword: null, archived_at: null, position: state.projects.length, ...body };
      state.projects.push(project);
      return json(project, 201);
    }
    if (path === "/projects/reorder") {
      for (const p of state.projects) p.position = body.ids.indexOf(p.id);
      return json(null, 204);
    }
    const projectMatch = path.match(/^\/projects\/([^/]+)(?:\/(archive|restore))?$/);
    if (projectMatch) {
      const project = state.projects.find((p) => p.id === projectMatch[1]);
      if (!project) return json({ error: "not found" }, 404);
      if (projectMatch[2] === "archive") project.archived_at = "2026-11-03T12:00:00Z";
      if (projectMatch[2] === "restore") project.archived_at = null;
      if (method === "PATCH") Object.assign(project, body);
      if (method === "DELETE") {
        state.projects = state.projects.filter((p) => p !== project);
        return json(null, 204);
      }
      return json(project);
    }
    if (path === "/search") {
      const q = (u.searchParams.get("q") || "").toLowerCase();
      const hit = (text) => (text || "").toLowerCase().includes(q);
      // As views.rs: a tag filter leaves out the families without tags.
      const tag = u.searchParams.get("tag")?.toLowerCase();
      const tagged = (r) => !tag || (r.tags || []).some((t) => t.toLowerCase() === tag);
      return json({
        query: q,
        pages: state.pages.filter((p) => (hit(p.title) || hit(p.body)) && tagged(p)).map(({ body: _b, ...p }) => p),
        tasks: state.tasks.filter((t) => hit(t.title) && tagged(t)),
        projects: tag ? [] : state.projects.filter((p) => hit(p.name)),
        routines: tag ? [] : state.routines.filter((r) => hit(r.name)),
        events: [],
        records: []
      });
    }
    if (path === "/pages/daily") {
      const title = "2026-11-03";
      let page = state.pages.find((p) => p.title === title);
      const created = !page;
      if (created) state.pages.push(page = { id: `p${state.pages.length + 1}`, title, body: "", updated_at: "2026-11-03T10:00:00Z" });
      return json({ ...page, created }, created ? 201 : 200);
    }
    // Versions by page id, newest first, each with its title and body, or
    // the page's ciphertext, and a sealed name as `sealed_name`.
    const versions = path.match(/^\/pages\/([^/]+)\/versions(?:\/([^/]+))?$/);
    const listed = ({ id, saved_at, name = null, sealed_name }) => ({ id, saved_at, name, ...sealed_name });
    const naming = () => (body.ciphertext ? { name: null, sealed_name: { ciphertext: body.ciphertext, key_version: body.key_version } } : { name: body.name.trim() || null, sealed_name: undefined });
    if (versions && method === "GET") {
      const list = state.pageVersions[versions[1]] || [];
      if (!versions[2]) return json(list.map(listed));
      const version = list.find((v) => v.id === versions[2]);
      return version ? json({ ...version, page_id: versions[1] }) : json({ error: "Not found" }, 404);
    }
    if (versions && method === "POST") {
      const page = state.pages.find((p) => p.id === versions[1]);
      if (body.base_updated_at && body.base_updated_at !== page.updated_at) return json({ error: "This page changed since base_updated_at.", page }, 409);
      const version = { id: body.id, ...naming(), title: page.title, body: page.body, ciphertext: page.ciphertext, key_version: page.key_version, saved_at: stamp() };
      state.pageVersions[page.id] = [version, ...(state.pageVersions[page.id] || [])];
      return json(listed(version), 201);
    }
    if (versions && method === "PATCH") {
      const version = (state.pageVersions[versions[1]] || []).find((v) => v.id === versions[2]);
      if (!version) return json({ error: "Not found" }, 404);
      Object.assign(version, naming());
      return json(listed(version));
    }
    const pageAction = path.match(/^\/pages\/([^/]+)\/(archive|restore|favorite|duplicate)$/);
    if (pageAction) {
      const page = state.pages.find((p) => p.id === pageAction[1]);
      if (!page) return json({ error: "not found" }, 404);
      if (pageAction[2] === "archive" && page.publication?.live) {
        if (!body?.confirm_takedown) return json({ error: "This takes a published page offline.", publications: [{ path: page.publication.path }], linked_from: [] }, 409);
        page.publication = { ...page.publication, live: false, archived: true };
      }
      if (pageAction[2] === "archive") {
        // Like the server: a folder's or section's pages move up a level.
        if (page.kind === "folder" || page.kind === "section") {
          for (const child of state.pages) if (child.parent_id === page.id && !child.archived_at) child.parent_id = page.parent_id ?? null;
        }
        page.archived_at = "2026-11-03T12:00:00Z";
      }
      if (pageAction[2] === "restore") {
        page.archived_at = null;
        // The publication the archive took down comes back, unless a restore
        // with `publish: false` left it offline.
        const { archived } = page.publication ?? {};
        if (archived && body?.publish === false) page.publication.archived = "kept_offline";
        else if (archived === true || (archived && body?.publish)) page.publication = { ...page.publication, live: true, archived: false };
      }
      if (pageAction[2] === "favorite") page.favorite = !page.favorite;
      if (pageAction[2] === "duplicate") {
        const copy = { ...page, id: `p${state.pages.length + 1}`, template: false };
        state.pages.push(copy);
        return json(copy, 201);
      }
      return json(page);
    }
    const decisions = path.match(/^\/pages\/([^/]+)\/suggestion_decisions$/);
    if (decisions && method === "GET") return json(state.decisions.filter((d) => d.page_id === decisions[1]).reverse());
    if (decisions && method === "POST") {
      const row = { ...body, page_id: decisions[1], created_at: new Date().toISOString() };
      state.decisions.push(row);
      return json(row, 201);
    }
    if (/^\/pages\/[^/]+\/captures$/.test(path)) return json(state.captures);
    const decision = path.match(/^\/pages\/([^/]+)\/suggestion_decisions\/([^/]+)$/);
    if (decision && method === "DELETE") {
      state.decisions = state.decisions.filter((d) => d.id !== decision[2]);
      return json(null, 204);
    }
    if (decision && method === "PATCH") {
      const row = state.decisions.find((d) => d.id === decision[2]);
      if (!row) return json({ error: "not found" }, 404);
      Object.assign(row, body);
      return json(row);
    }
    if (path === "/suggestion_decisions/counts") return json({});
    if (path === "/corrections") return json(state.corrections ?? []);
    if (path === "/suggestion_decisions/people") return json(state.decisions.filter((d) => d.kind === "person" && d.decision === "dismissed").reverse());
    // /ink: groups of handwriting, listed in id order.
    if (path === "/ink" && method === "GET") {
      const q = u.searchParams;
      const rows = state.ink.filter((g) => g.target_kind === q.get("target_kind") && (!q.get("target_id") || g.target_id === q.get("target_id")) && (!q.get("extension_id") || g.extension_id === q.get("extension_id")) && (!q.get("after") || g.id > q.get("after")));
      return json(rows.sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, Number(q.get("limit") || 50)));
    }
    if (path === "/ink" && method === "POST") {
      const fields = { page: "body", task: "notes", event: "block", record: "record" };
      const record = body.target_kind === "record" ? state.records.find((r) => r.id === body.target_id) : null;
      const row = { id: body.id, user_id: "u1", target_kind: body.target_kind, target_id: body.target_id, field: body.field || fields[body.target_kind] || "", data: body.data ?? null, ciphertext: body.ciphertext ?? null, key_version: body.key_version ?? null, ...(record && { extension_id: record.extension_id, collection: record.collection }) };
      state.ink.push(row);
      return json(row, 201);
    }
    if (path.match(/^\/extensions\/[^/]+\/encryption\/[^/]+\/attached$/) && method === "GET") return json([]);
    if (path === "/extensions/aquamarine/encryption/pages/named_versions" && method === "GET") {
      const all = Object.entries(state.pageVersions).flatMap(([page_id, list]) => list.map((v) => ({ ...v, page_id })));
      const named = all.filter((v) => v.name);
      return json(u.searchParams.has("counts")
        ? { named: named.length, unnamed: all.length - named.length, files: state.fileVersions }
        : named.map(({ id, page_id, name, title, body, saved_at }) => ({ id, page_id, updated_at: saved_at, name, data: { title, body } })));
    }
    const ink = path.match(/^\/ink\/([^/]+)$/);
    if (ink && method === "DELETE") {
      if (!state.ink.some((g) => g.id === ink[1])) return json({ error: "not found" }, 404);
      state.ink = state.ink.filter((g) => g.id !== ink[1]);
      return json(null, 204);
    }
    const comments = path.match(/^\/pages\/([^/]+)\/ai_comments$/);
    if (comments && method === "GET") return json((state.comments ?? []).filter((c) => c.page_id === comments[1]));
    if (comments && method === "POST") {
      const row = { ...body, page_id: comments[1], created_at: new Date().toISOString() };
      (state.comments ??= []).push(row);
      return json(row, 201);
    }
    const comment = path.match(/^\/pages\/([^/]+)\/ai_comments\/([^/]+)$/);
    if (comment && method === "PATCH") {
      const row = (state.comments ?? []).find((c) => c.id === comment[2]);
      if (!row) return json({ error: "not found" }, 404);
      Object.assign(row, body.ciphertext ? { data: null, ciphertext: body.ciphertext, key_version: body.key_version } : { data: body.data });
      return json(row);
    }
    if (comment && method === "DELETE") {
      state.comments = (state.comments ?? []).filter((c) => c.id !== comment[2]);
      return json(null, 204);
    }
    if (path === "/publishing_domains" && method === "GET") return json([]);
    if (/^\/pages\/[^/]+\/publication\/check$/.test(path) && method === "GET") return json({ items: [] });
    // Publishing snapshots the body the server holds at that moment.
    const publication = path.match(/^\/pages\/([^/]+)\/publication$/);
    if (publication && method === "PUT") {
      const page = state.pages.find((p) => p.id === publication[1]);
      page.publication = { path: "/p/home-abc123", live: true, stale: false, published_at: "2026-11-03T12:00:00Z" };
      page.published_body = page.body;
      return json({ id: "pub1", ...page.publication });
    }
    if (publication && method === "DELETE") {
      const page = state.pages.find((p) => p.id === publication[1]);
      page.publication = { ...page.publication, live: false };
      return json({ id: "pub1", ...page.publication });
    }
    if (path === "/pages" && method === "GET") {
      const ref = u.searchParams.get("reference");
      let pages = ref ? state.pages.filter((p) => (p.body || "").includes(`](aquamarine:${ref})`)) : state.pages;
      // Like the server: folders and sections on the first page, notes 200 at a time from `offset`.
      if (!ref) {
        const offset = Number(u.searchParams.get("offset") || 0);
        const notes = pages.filter((p) => p.kind !== "folder" && p.kind !== "section");
        pages = [...(offset ? [] : pages.filter((p) => !notes.includes(p))), ...notes.slice(offset, offset + 200)];
      }
      return json(pages.map(({ body: _b, ...p }) => p));
    }
    const deadlocked = (/** @type {string} */ text) => state.deadlocks > 0 && (state.deadlocks--, json({ error: `${text} changed meanwhile. Try again.` }, 409));
    if (/^\/pages(\/[^/]+)?$/.test(path) && ["POST", "PATCH"].includes(method)) {
      const refused = deadlocked("The note or one of its tags");
      if (refused) return refused;
    }
    if (/^\/settings\/tags\/[^/]+$/.test(path) && ["PATCH", "DELETE"].includes(method)) {
      const refused = deadlocked("The tag or a record that uses it");
      if (refused) return refused;
      const id = decodeURIComponent(path.split("/").pop() || "");
      const name = [...tagIds].find(([, kept]) => kept === id)?.[0] ?? id;
      const holders = [...state.pages, ...state.tasks, ...state.records].filter((r) => r.tags?.includes(name));
      if (method === "DELETE") {
        for (const r of holders) r.tags = r.tags.filter((/** @type {string} */ t) => t !== name);
        return json(null, 204);
      }
      const next = body.name ?? name;
      for (const r of holders) r.tags = r.tags.map((/** @type {string} */ t) => (t === name ? next : t));
      tagIds.delete(name);
      tagIds.set(next, id);
      return json({ id, name: next, color: body.color ?? options.tagColors?.[name] ?? "gray", uses: holders.length });
    }
    if (path === "/pages" && method === "POST") {
      // A sealed page keeps the id its ciphertext was bound to, and answers its text null.
      const known = repeat(state.pages, body);
      if (known) return json(known.ciphertext ? { ...known, body: null } : known);
      const sealed = body.ciphertext ? { ciphertext: body.ciphertext, key_version: body.key_version, title: null, body: null } : {};
      const tags = typeof body.tag_names === "string" ? { tags: body.tag_names.split(",").filter(Boolean) } : {};
      const page = { id: body.id || `p${state.pages.length + 1}`, kind: body.kind || "page", title: body.title, body: body.body || "", parent_id: body.parent_id || null, updated_at: "2026-11-03T10:00:00Z", ...sealed, ...tags, ...(body.draft === true && { draft: true }) };
      state.pages.push(page);
      return json(page, 201);
    }
    if (path === "/pages/batch" && method === "POST") {
      // Sealed pages where notes are sealed, plain ones elsewhere; an id this
      // workspace has replaces that page. Any refusal writes none of the batch.
      const sealing = state.encrypted.aquamarine?.pages != null;
      if (!body.pages.every((p) => p.id && (p.ciphertext || !sealing))) return json({ error: "Bad Request" }, 400);
      const made = [];
      for (const item of body.pages) {
        const known = state.pages.find((p) => p.id === item.id) || made.find((p) => p.id === item.id);
        if (item.parent_id && !state.pages.concat(made).some((p) => p.id === item.parent_id)) return json({ error: "not found" }, 404);
        const text = item.ciphertext ? { ciphertext: item.ciphertext, key_version: item.key_version, title: null, body: null } : { title: item.title ?? "", body: item.body ?? "" };
        const extra = { ...(item.template && { template: true }), ...(item.icon && { icon: item.icon }) };
        if (!known) made.push({ id: item.id, kind: item.kind || "page", parent_id: item.parent_id || null, tags: [], links: [], ...text, ...extra, updated_at: stamp() });
      }
      const out = body.pages.map((item) => {
        const known = state.pages.find((p) => p.id === item.id);
        if (known) {
          if (item.ciphertext) {
            delete known.body;
            Object.assign(known, { ciphertext: item.ciphertext, key_version: item.key_version, updated_at: stamp() });
          } else Object.assign(known, { title: item.title ?? known.title, body: item.body ?? known.body, updated_at: stamp() });
          return known;
        }
        const page = made.find((p) => p.id === item.id);
        state.pages.push(page);
        return page;
      });
      return json({ pages: out.map((p) => (p.ciphertext ? { ...p, body: null } : p)) });
    }
    const pageMatch = path.match(/^\/pages\/([^/]+)$/);
    if (pageMatch && method === "GET") {
      const page = state.pages.find((p) => p.id === pageMatch[1]);
      if (!page) return json({ error: "not found" }, 404);
      return json(page.ciphertext ? { ...page, body: null } : { ...page, body: page.body ?? "# Hello\n\nSee [[Other]]" });
    }
    if (pageMatch && method === "PATCH") {
      const page = state.pages.find((p) => p.id === pageMatch[1]);
      if (!page) return json({ error: "not found" }, 404);
      const { base_updated_at: base, ...attrs } = body;
      if (base && base !== page.updated_at) return json({ error: "This page changed since base_updated_at.", page: page.ciphertext ? { ...page, body: null } : page }, 409);
      // An encrypted body replaces the plain one, as Sealed does.
      if (attrs.ciphertext) delete page.body;
      Object.assign(page, attrs, { updated_at: stamp() });
      return json(page.ciphertext ? { ...page, body: null } : page);
    }
    if (pageMatch && method === "DELETE") {
      state.pages = state.pages.filter((p) => p.id !== pageMatch[1]);
      return json(null, 204);
    }
    if (path === "/routines" && method === "GET") return json(state.routines);
    if (path === "/routines" && method === "POST") {
      const known = repeat(state.routines, body);
      if (known) return json(known);
      const routine = routineRecord(body.id || `r${state.routines.length + 1}`, { color: "blue", days: [], archived_at: null, position: state.routines.length }, body);
      state.routines.push(routine);
      return json(routine, 201);
    }
    const routineWrite = path.match(/^\/routines\/([^/]+)(?:\/(archive|restore))?$/);
    if (routineWrite && method !== "GET") {
      const index = state.routines.findIndex((r) => r.id === routineWrite[1]);
      if (index < 0) return json({ error: "not found" }, 404);
      const routine = state.routines[index];
      if (routineWrite[2] === "archive") routine.archived_at = "2026-11-03T12:00:00Z";
      if (routineWrite[2] === "restore") routine.archived_at = null;
      if (method === "PATCH") state.routines[index] = routineRecord(routine.id, routine, body);
      if (method === "DELETE") {
        state.routines.splice(index, 1);
        return json(null, 204);
      }
      return json(state.routines[index]);
    }
    const routineMatch = path.match(/^\/routines\/([^/]+)(?:\/runs(?:\/([^/]+)(?:\/(advance|defer|abandon))?)?)?$/);
    if (routineMatch) {
      const routine = state.routines.find((r) => r.id === routineMatch[1]);
      if (!routine) return json({ error: "not found" }, 404);
      const [, , runId, action] = routineMatch;
      if (!runId && !path.endsWith("/runs")) return json({ ...routine, running_run_id: state.run?.status === "running" ? state.run.id : null });
      if (!runId) {
        state.run = {
          id: "run1", status: "running", target_finish_at: body.finish_by || null,
          steps: (routine.steps || []).map((s, i) => ({ id: `s${i + 1}`, name: s.name, optional: !!s.optional, predicted_seconds: s.predicted_seconds || 60, outcome: null, started_at: i === 0 ? new Date().toISOString() : null })),
          current_step_run_id: "s1"
        };
        return json(state.run, 201);
      }
      const run = state.run;
      if (action === "advance") {
        const step = run.steps.find((s) => s.id === run.current_step_run_id);
        step.outcome = body.outcome;
        step.elapsed_seconds = 5;
        const next = run.steps.find((s) => !s.outcome);
        run.current_step_run_id = next?.id || null;
        if (!next) run.status = "finished";
      } else if (action === "defer") {
        const step = run.steps.find((s) => s.id === run.current_step_run_id);
        run.steps = [...run.steps.filter((s) => s !== step), step];
        run.current_step_run_id = run.steps.find((s) => !s.outcome).id;
      } else if (action === "abandon") {
        run.status = "abandoned";
      }
      return json(run);
    }
    // The tallying is the server's, tested there.
    if (path === "/reports/time" && method === "GET") {
      const range = { from: u.searchParams.get("from"), to: u.searchParams.get("to") };
      state.timeReportAsks.push(range);
      return json(state.timeReport ? state.timeReport(range) : { from: range.from, to: range.to, minutes: 0, by_day: [], by_project: [], by_tag: [] });
    }
    if (path === "/focus_sessions" && method === "GET") return json(state.focusSessions);
    if (path === "/focus_sessions" && method === "POST") {
      const running = state.focusSessions.find((s) => !s.ended_at);
      if (running) return json(running);
      const task = state.tasks.find((t) => t.id === body.task_id);
      const session = {
        id: `f${state.focusSessions.length + 1}`, task_id: task?.id || null, task_title: task?.title || null,
        started_at: body.started_at || new Date().toISOString(), ended_at: null, planned_minutes: body.planned_minutes || task?.duration_minutes || 25, outcome: null
      };
      state.focusSessions.push(session);
      return json(session, 201);
    }
    const focusMatch = path.match(/^\/focus_sessions\/([^/]+)(?:\/(finish))?$/);
    if (focusMatch) {
      const session = state.focusSessions.find((s) => s.id === focusMatch[1]);
      if (!session) return json({ error: "Not found" }, 404);
      if (focusMatch[2] === "finish") {
        if (!session.ended_at) Object.assign(session, { ended_at: body.ended_at || new Date().toISOString(), outcome: body.outcome });
        const task = state.tasks.find((t) => t.id === session.task_id);
        if (task && body.then === "done") task.status = "done";
      } else if (method === "PATCH") {
        if (body.auto_extend !== undefined) session.auto_extend = !!body.auto_extend;
        const again = body.stretch_id && state.stretches.has(body.stretch_id);
        if (body.stretch_id) state.stretches.add(body.stretch_id);
        if (body.delta !== undefined && !again) session.planned_minutes = Math.min(240, Math.max(1, session.planned_minutes + body.delta));
      }
      return json(session);
    }
    if (path === "/notifications" && method === "GET") return json(state.notifications);
    // Receipts as the server would build them, newest first; `after` is a
    // receipt id, and `writer` keeps one kind.
    if (path === "/activity" && method === "GET") {
      const q = u.searchParams;
      const kinds = { you: ["you"], ai: ["ai"], workflows: ["workflow"], agents: ["agent"], clients: ["mcp", "client"], extensions: ["extension"] };
      const writer = q.get("writer");
      const record = q.get("record_id");
      let list = state.activity.filter((/** @type {any} */ r) =>
        (!writer || kinds[/** @type {keyof typeof kinds} */ (writer)]?.includes(r.writer.kind)) &&
        (q.get("others") !== "1" || r.writer.kind !== "you") &&
        (!record || r.items.some((/** @type {any} */ i) => i.record_id === record)) &&
        (!q.get("q") || JSON.stringify(r).toLowerCase().includes(String(q.get("q")).toLowerCase())));
      const after = q.get("after");
      if (after) list = list.slice(list.findIndex((/** @type {any} */ r) => r.id === after) + 1);
      const limit = Number(q.get("limit") || 50);
      return json({ receipts: list.slice(0, limit), next: list.length > limit ? list[limit - 1].id : null });
    }
    // routes/presence.rs: what waited while the member was away.
    if (path === "/presence/away" && method === "GET") return json(state.away);
    // Without the cards put off, as routes/needs.rs answers it.
    const putOff = (/** @type {string} */ key) => (state.snoozed[key] ?? "") > state.today;
    const needKind = { question: "question", to_start: "start", browser: "browser" };
    if (path === "/needs" && method === "GET") {
      const items = state.needs.filter((n) => !putOff(`${needKind[/** @type {keyof typeof needKind} */ (n.kind)]}:${n.id}`));
      return json({ count: items.length, items, next: null, snoozed: Object.entries(state.snoozed).map(([key, back_on]) => ({ key, back_on })), ...(state.leftOff && { left_off: state.leftOff }) });
    }
    const aboutOf = path.match(/^\/member_questions\/([^/]+)\/answer$/);
    if (aboutOf) {
      const [, id] = aboutOf;
      if (state.memoryFull) return json({ error: "Your Memory note is full.", code: "no_room", page: "m1" }, 409);
      state.memberAnswers[id] = body.text;
      state.needs = state.needs.filter((/** @type {any} */ n) => n.id !== id);
      return json({ saved_to: "Memory" });
    }
    const snoozeOf = path.match(/^\/needs\/snoozes\/(.+)$/);
    if (snoozeOf) {
      const key = decodeURIComponent(snoozeOf[1]);
      if (method === "PUT") state.snoozed[key] = body.back_on;
      else delete state.snoozed[key];
      return json(null, 204);
    }
    const marksOf = /^\/records\/(page|task|event)\/([\w-]+)\/marks$/.exec(path);
    if (marksOf && method === "GET") {
      state.marksAsked.push(path);
      const marks = state.marks[`${marksOf[1]}/${marksOf[2]}`] || [];
      return json({ seen_at: null, unseen: marks.length, marks });
    }
    const levelOf = (/** @type {any} */ w) => (w.enabled === false ? "off" : w.level ?? "ask");
    if (path === "/agents" && method === "GET") {
      const agents = state.agents.map((/** @type {any} */ a) => ({ ...a, workflows: state.workflows.filter((w) => w.agent_id === a.id).map((w) => ({ id: w.id, name: w.name, level: levelOf(w) })) }));
      return json({ agents, next: null, workspace_count: agents.length + state.othersAgents });
    }
    if (path === "/related" && method === "GET") {
      const notes = state.related[u.searchParams.get("ref") || ""];
      return json({ on: !!notes, notes: notes || [] });
    }
    // A goal's keeper, as routes/goal_keeper.rs answers it.
    const keeper = path.match(/^\/goals\/([^/]+)\/keeper(\/answers)?$/);
    if (keeper) {
      const agent = state.agents.find((/** @type {any} */ a) => a.slug === "goal-keeper");
      const workflow = state.workflows.find((/** @type {any} */ w) => agent && w.agent_id === agent.id);
      const kept = (state.keepers[keeper[1]] ??= { on: false, checked_at: null, failed: false, earlier: [] });
      if (keeper[2]) return (kept.earlier.unshift({ text: body.text, due_on: null, outcome: "answered" }), json(null, 204));
      if (method === "PUT") kept.on = body.on;
      return json({ state: !workflow ? "removed" : workflow.enabled ? "ready" : "paused", agent_id: agent?.id ?? null, workflow_id: workflow?.id ?? null, ...kept });
    }
    if (path === "/stuck_tasks" && method === "GET") return json({ stuck: state.stuck.filter((/** @type {any} */ s) => !putOff(`stuck:${s.task_id}`)) });
    const stuckAction = path.match(/^\/stuck_tasks\/([^/]+)\/(keep|split)$/);
    if (stuckAction && method === "POST") {
      const [, id, action] = stuckAction;
      if (!state.stuck.some((/** @type {any} */ s) => s.task_id === id)) return json({ error: "not found" }, 404);
      state.stuck = state.stuck.filter((/** @type {any} */ s) => s.task_id !== id);
      if (action === "keep") { state.stuckKept.push(id); return json(null, 204); }
      state.stuckSplit.push(id);
      return json({ run_id: "split1", count: 2 });
    }
    if (path === "/follow_ups" && method === "GET") return json({ follow_ups: state.followUps.filter((/** @type {any} */ f) => !putOff(`follow_up:${f.id}`)) });
    const sent = path.match(/^\/follow_ups\/([^/]+)\/sent$/);
    if (sent && method === "POST") {
      if (!state.followUps.some((/** @type {any} */ f) => f.id === sent[1])) return json({ error: "not found" }, 404);
      state.followUps = state.followUps.filter((/** @type {any} */ f) => f.id !== sent[1]);
      state.followUpsSent.push(sent[1]);
      return json(null, 204);
    }
    if (path === "/web/watches" && method === "GET") return json(state.webWatches);
    if (path === "/web/watches" && method === "POST") {
      const url = String(body.url || "");
      if (!url.startsWith("https://")) return json({ error: "Only https pages can be watched" }, 422);
      const known = state.webWatches.find((/** @type {any} */ w) => w.url === url);
      if (known) return json(known);
      if (state.webWatches.length >= 50) return json({ error: "You can watch at most 50 pages" }, 422);
      const watch = { id: `w${++state.watchIds}`, url, site: new URL(url).host.replace(/^www\./, ""), page_id: null, every_hours: 24, checked_at: null, changed_at: null, failures: 0, failing: false };
      state.webWatches.push(watch);
      return json(watch, 201);
    }
    const webWatch = path.match(/^\/web\/watches\/([^/]+)$/);
    if (webWatch && method === "DELETE") {
      state.webWatches = state.webWatches.filter((/** @type {any} */ w) => w.id !== webWatch[1]);
      return json(null, 204);
    }
    if (path === "/agent_questions/discard" && method === "POST") {
      state.discardedQuestions.push({ page_id: body.page_id, hash: body.hash });
      return json(null, 204);
    }
    if (path === "/working" && method === "GET") return json({ count: state.working.length, items: state.working.slice(0, Number(u.searchParams.get("limit") || 50)), next: null });
    const stopping = path.match(/^\/working\/([^/]+)\/stop$/);
    if (stopping && method === "POST") {
      const at = state.working.findIndex((/** @type {any} */ w) => w.id === stopping[1]);
      if (at < 0) return json({ error: "Not found" }, 404);
      state.working.splice(at, 1);
      return json({ stopped: true });
    }
    if (path === "/notifications/read_all") {
      const now = new Date().toISOString();
      for (const n of state.notifications) n.read_at ||= now;
      return json(state.notifications);
    }
    const notificationMatch = path.match(/^\/notifications\/([^/]+)$/);
    if (notificationMatch) {
      const notification = state.notifications.find((n) => n.id === notificationMatch[1]);
      notification.read_at = body.read === false ? null : notification.read_at || new Date().toISOString();
      return json(notification);
    }
    // `options.webPages`: each page address's JSON-LD items, as the server
    // reads them. `options.savedPages`: what each address answers for "save",
    // or the reason that it can't be read.
    if (path === "/web/read" && method === "POST") {
      if (body.as === "save") {
        const read = options.savedPages?.[body.url] ?? "This page could not be read.";
        if (typeof read === "string") return json({ error: read }, read.startsWith("Too many") ? 429 : 422);
        return json({
          as: "save", url: body.url, untrusted: true, title: null, description: null, site_name: null, image: null, type: null, author: null,
          published: null, canonical: null, doi: null, schema_type: null, schema: null, markdown: "", ...read
        });
      }
      const items = options.webPages?.[body.url];
      if (!items) return json({ error: "This page could not be read." }, 422);
      return json({ as: body.as, url: body.url, untrusted: true, items });
    }
    // `options.ai`: the member's AI settings; without it the route is missing.
    if (path === "/ai/settings" && method === "GET" && options.ai) {
      return json({ ai_enabled: true, ready: true, providers: [], servers: [], web_search: null, ai_instructions: "", decision_format: "system_one", decision_base_url: null, decision_model: null, decision_key_set: false, workflow_triggers: ["manual", "schedule", "interval", "change", "call"], workflow_blocks: WORKFLOW_BLOCKS, ...options.ai });
    }
    // Stops a workflow's running run; one that has ended is answered as it is.
    const cancelled = method === "POST" && path.match(/^\/ai\/runs\/([^/]+)\/cancel$/);
    if (cancelled) {
      const workflow = state.workflows.find((w) => w.last_run?.id === cancelled[1]);
      if (!workflow) return json({ error: "Not found" }, 404);
      const run = (state.workflowRuns[workflow.id] || []).find((r) => r.id === cancelled[1]);
      if (workflow.last_run.status === "running") workflow.last_run.status = "cancelled";
      if (run?.status === "running") run.status = "cancelled";
      return json(run || { id: cancelled[1], status: workflow.last_run.status, actions: [] });
    }
    // Undoes a workflow run's applied change, which moves a workflow on Auto
    // to Ask. An action's `undo_refused` is the server's 409, such as for a
    // note edited since.
    const undone = method === "POST" && path.match(/^\/ai\/actions\/([^/]+)\/undo$/);
    if (undone) {
      const action = Object.values(state.workflowRuns).flat().flatMap((r) => r.actions || []).find((a) => a.id === undone[1]);
      if (!action) return json({ error: "Not found" }, 404);
      if (action.status !== "applied" || !action.undoable) return json({ error: "This change cannot be undone.", action }, 409);
      if (action.undo_refused) return json({ error: action.undo_refused, action }, 409);
      Object.assign(action, { status: "undone", undoable: false });
      const owner = state.workflows.find((w) => (state.workflowRuns[w.id] || []).some((r) => r.actions?.includes(action)));
      if (owner?.level === "auto") owner.level = "ask";
      return json(action);
    }
    // Workflows. A run ends at once, and no next start is worked out.
    // Across a workflow's runs, `waiting_for_device` counts the changes a device applies by itself and `waiting` the others.
    const proposedBy = (/** @type {any} */ w) => (state.workflowRuns[w.id] || []).flatMap((r) => r.actions || []).filter((a) => a.status === "proposed");
    const waitingForDevice = (/** @type {any} */ w) => proposedBy(w).filter((a) => a.auto_apply).length;
    const tagNames = () => [...state.pages, ...state.tasks, ...state.records].flatMap((r) => r.tags || []);
    // The places of the conditions whose tag, project or folder is gone (`workflow_conditions::gone`).
    const conditionsGone = (/** @type {any} */ w) => {
      const gone = (/** @type {any} */ c) => (c.kind === "tag" && !tagNames().includes(c.tag))
        || (c.kind === "task_project" && !state.projects.some((p) => p.id === c.project_id))
        || (c.kind === "note_folder" && !state.pages.some((p) => p.id === c.page_id));
      return (w.conditions?.items ?? []).flatMap((/** @type {any} */ item, /** @type {number} */ i) => ("kind" in item ? (gone(item) ? [[i]] : [])
        : item.items.flatMap((/** @type {any} */ c, /** @type {number} */ j) => (gone(c) ? [[i, j]] : []))));
    };
    // The last run's `changed` and `undoable`, from its applied changes (`run_changes`).
    const lastRun = (/** @type {any} */ w) => {
      const run = (state.workflowRuns[w.id] || []).find((r) => r.id === w.last_run?.id);
      if (!run) return w.last_run;
      const applied = (run.actions || []).filter((/** @type {any} */ a) => a.status === "applied");
      const notes = new Map();
      for (const a of applied) {
        const id = a.arguments?.id ?? a.result?.id;
        if (id && a.tool.startsWith("notes_")) notes.set(id, notes.get(id) || a.tool === "notes_create");
      }
      return { ...w.last_run, changed: [...notes].map(([note_id, created]) => ({ note_id, created })), undoable: applied.some((/** @type {any} */ a) => a.undoable) };
    };
    const answer = (/** @type {any} */ w) => ({ waiting: proposedBy(w).filter((a) => !a.auto_apply).length, ...w, level: levelOf(w), last_run: lastRun(w), conditions_gone: conditionsGone(w) });
    // As the server stores it: Off pauses, and keeps the level to resume at.
    const leveled = (/** @type {any} */ { level, ...attrs }) => (level === undefined ? attrs : level === "off" ? { ...attrs, enabled: false } : { enabled: true, ...attrs, level });
    // Sets a workflow's `full_access_clients` and its writers' `full_access`.
    const trust = (/** @type {any} */ w, /** @type {string[]} */ ids) => {
      w.full_access_clients = [...new Set(ids)];
      for (const writer of w.writers || []) writer.full_access = ids.includes(writer.id);
    };
    // A member's own workflows, not an extension's; waiting proposals don't count.
    const tooMany = () => state.workflows.filter((w) => !w.proposed_by && !w.extension).length >= 40 && json({ error: "You can have at most 40 workflows. Delete one first." }, 422);
    if (path === "/workflows" && method === "GET") return json(state.workflows.map((w) => ({ waiting_for_device: waitingForDevice(w), ...answer(w) })));
    if (path === "/workflows/tools" && method === "GET") return json(state.workflowTools);
    // A workflow has instructions or one tool to run, never both. The tool
    // must be offered, with its required arguments, and a remote one's
    // server must be among the workflow's servers.
    // `options.stepRefusal`: what a save of several steps is refused with.
    const stepRefusal = (/** @type {any} */ w) => {
      if (w.steps?.length > 1) return w.instructions?.trim() || w.tool ? "Send steps, or instructions or a tool, not both" : w.steps.length > 8 ? "A workflow can have at most 8 steps" : options.stepRefusal ?? null;
      if (w.instructions != null && w.tool != null) return "Instructions and a tool can't both be set";
      if (w.tool == null) return w.instructions?.trim() ? null : "Instructions can't be blank";
      const tool = state.workflowTools.find((t) => t.name === w.tool);
      if (!tool) return `The tool ${w.tool} ${w.tool.includes("__") ? "is no longer available" : "can't be run here"}`;
      if (tool.server_id && !(w.remote_server_ids || []).includes(tool.server_id)) return `Remote servers must include ${tool.server} to run its tool`;
      // Named as the form labels them, as the server does.
      const missing = (tool.input_schema.required || []).filter((key) => w.tool_arguments?.[key] === undefined)
        .map((key) => tool.input_schema.properties?.[key]?.title || (key.charAt(0).toUpperCase() + key.slice(1)).replace(/[_-]+/g, " "));
      if (!missing.length) return null;
      return missing.length === 1 ? `${missing[0]} is required` : `${missing.slice(0, -1).join(", ")} and ${missing.at(-1)} are required`;
    };
    const stepSent = (/** @type {any} */ b) => ["instructions", "tool", "tool_arguments"].some((key) => key in b);
    const known =(/** @type {any} */ before, /** @type {any[] | undefined} */ starts = undefined) => ({
      tags: tagNames(),
      projects: state.projects.map((p) => p.id),
      folders: state.pages.map((p) => p.id),
      sealed: (options.ai?.workflow_blocks ?? WORKFLOW_BLOCKS).records?.filter((/** @type {any} */ r) => r.sealed && r.record !== "ExtensionRecord").map((/** @type {any} */ r) => r.record) ?? [],
      collections: (options.ai?.workflow_blocks ?? WORKFLOW_BLOCKS).records?.filter((/** @type {any} */ r) => r.record === "ExtensionRecord") ?? [],
      before,
      starts
    });
    // Proposals, from an outside client with propose:workflows: a body with
    // `proposed_by` stands for one here.
    const REVIEW_EVERY_SETTING = "A proposed workflow is turned on only by a save that sends every setting: name, starts, conditions, level, fetches, remote_server_ids, and instructions or tool with tool_arguments.";
    const reviewed = (/** @type {any} */ b) => ["name", "starts", "conditions", "level", "fetches", "remote_server_ids"].every((k) => k in b) && (b.tool != null ? "tool_arguments" in b : "instructions" in b);
    if (path === "/workflows" && method === "POST" && body?.proposed_by) {
      if (state.workflows.filter((w) => w.proposed_by).length >= 10) return json({ error: "10 proposed workflows already wait for review. Withdraw one first." }, 422);
      const workflow = { id: `w${state.workflows.length + 1}`, failures: 0, last_run: null, next_run_at: null, starts: [], conditions: null, ...body, enabled: false, level: "ask", fetches: false, proposed_saves: body.level === "auto", proposed_fetches: !!body.fetches };
      // Stored as sent: nothing it names is looked up until the review save.
      state.workflows.push(workflow);
      return json({ ...workflow, level: "off", conditions_gone: [] }, 201);
    }
    if (path === "/workflows" && method === "POST") {
      const full = tooMany();
      if (full) return full;
      const blocks = workflowBlocks(body, known(null));
      if (typeof blocks === "string") return json({ error: blocks }, 422);
      const refusal = stepRefusal(body);
      if (refusal) return json({ error: refusal }, 422);
      const keeps = state.agents.some((/** @type {any} */ a) => a.id === body.agent_id && a.slug === "goal-keeper");
      if (keeps && state.workflows.some((/** @type {any} */ w) => w.agent_id === body.agent_id)) return json({ error: "This agent has its workflow already.", code: "has_workflow" }, 409);
      const workflow = { id: `w${state.workflows.length + 1}`, enabled: true, failures: 0, last_run: null, next_run_at: null, level: "ask", ...leveled(body), starts: [], conditions: null, ...blocks };
      state.workflows.push(workflow);
      return json(answer(workflow), 201);
    }
    if (path === "/workflows/writers" && method === "GET") {
      const writers = state.workflowWriters[u.searchParams.get("record")] ?? [];
      return writers === "fails" ? json({ error: "Server error" }, 500) : json({ mcp_writers: writers });
    }
    // Workflow key copies, with the server's refusals (routes/workflow_keys.rs).
    // `options.keyHolder` false answers as a server with no key of its own.
    if (path === "/workflows/key_holder" && method === "GET") {
      if (options.keyHolder === false) return json({ error: "This server has no encryption key of its own (AQUAMARINE_ENCRYPTION_PRIMARY_KEY), so it can't hold a key for a workflow." }, 422);
      return json({ public_key: "holder-public-key", provider_host: "api.anthropic.com", search_host: options.ai?.web_search ? "api.search.brave.com" : null, ...options.keyHolder });
    }
    if (path === "/workflows/keys" && method === "GET") {
      const own = state.workflows.filter((w) => w.key).map((w) => ({ workflow_id: w.id, workflow_name: w.name, owner_name: me.user.name, ...w.key, removable: true }));
      return json([...own, ...(options.otherWorkflowKeys || [])]);
    }
    const keyLabel = (/** @type {string} */ e, /** @type {string} */ c) => (e === "aquamarine" ? (c === "pages" ? "Notes" : "Calendar") : `${e} ${c.replace(/_/g, " ")}`);
    // [status, message] when the grant is refused, else the key's JSON.
    const grantFor = (/** @type {any} */ w, /** @type {any} */ g) => {
      if (state.members.length > 1 && !["owner", "admin"].includes(me.account.role)) return [403, "Ask an owner or admin: this gives the server a key to everyone's notes."];
      if (w.tool != null) return [422, "A workflow that runs one tool can't read encrypted data."];
      if (w.fetches || w.remote_server_ids?.length) return [422, "A workflow that reads encrypted data can't fetch web pages or use remote servers."];
      if (g.saves !== (w.level === "auto")) return [409, "This workflow's Changes setting changed since you confirmed. Confirm again."];
      const at = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(g.expires_at ?? "") ? Date.parse(g.expires_at) : NaN;
      // The server allows 90 days and an hour (MAX_AHEAD).
      if (!(at > Date.now() && at <= Date.now() + (90 * 24 + 1) * 3_600_000)) return [422, "Expires at must be a time in UTC such as 2027-01-06T00:00:00Z, within the next 90 days"];
      if (g.provider_host !== "api.anthropic.com") return [422, "Provider host must be api.anthropic.com, the host of your AI model"];
      if (g.web_search && g.search_host !== "api.search.brave.com") return [422, "Search host must be api.search.brave.com, the host of your web search"];
      if (g.search_after_read && !g.web_search) return [422, "Search after read needs web search"];
      if (g.save_after_read && w.level !== "auto") return [422, "Save after read needs a workflow that saves at once"];
      if (!g.collections?.length) return [422, "Collections must list at least one collection"];
      return {
        collections: g.collections.map((/** @type {any} */ c) => ({ extension_id: c.extension_id, collection: c.collection, key_version: c.key_version, label: keyLabel(c.extension_id, c.collection) })),
        expires_at: g.expires_at, expired: false, web_search: !!g.web_search, search_after_read: !!g.search_after_read, save_after_read: !!g.save_after_read,
        provider_host: g.provider_host, search_host: g.web_search ? g.search_host : null
      };
    };
    // Device workflows: those due and not claimed, and one claim per workflow.
    if (path === "/workflows/due" && method === "GET") {
      return json(state.workflows.filter((w) => w.enabled && w.due && !w.claimed).map((w) => ({ id: w.id, name: w.name, since: w.since ?? null })));
    }
    const claimMatch = path.match(/^\/workflows\/([^/]+)\/claim$/);
    if (claimMatch && method === "POST") {
      const workflow = state.workflows.find((w) => w.id === claimMatch[1]);
      if (!workflow?.due || workflow.claimed) return json({ error: "Another device is running this workflow." }, 409);
      workflow.claimed = true;
      return json({ id: workflow.id, since: workflow.since ?? null, device_context: workflow.device_context ?? null });
    }
    // A run a device drives: its tool calls, each answered with the tool's
    // name or with `refusedCalls[name]` as an error, and its end. 409 once
    // it has ended.
    const driven = path.match(/^\/ai\/runs\/([^/]+)\/(tool_calls|finish)$/);
    if (driven && method === "POST") {
      const run = Object.values(state.workflowRuns).flat().find((r) => r.id === driven[1]);
      if (!run) return json({ error: "Not found" }, 404);
      if (run.status !== "running") return json({ error: "This run has ended." }, 409);
      if (driven[2] === "tool_calls") {
        // A tool step the server's check refuses, by its index.
        const step = body.calls.find((/** @type {any} */ c) => options.refusedSteps?.[c.step]);
        if (step) return json({ error: options.refusedSteps[step.step] }, 422);
        return json({ results: body.calls.map((/** @type {any} */ c) => {
          const refused = options.refusedCalls?.[c.name];
          return refused ? { id: c.id, content: refused, is_error: true } : { id: c.id, content: `${c.name} done`, is_error: false };
        }) });
      }
      Object.assign(run, { status: body.failed ? "failed" : "done", reply: body.reply, error: body.failed ? body.error : null });
      const workflow = state.workflows.find((w) => w.last_run?.id === run.id);
      if (workflow) workflow.last_run = { ...workflow.last_run, status: run.status, error: run.error };
      return json(run);
    }
    // The member's own provider with its key.
    if (/^\/ai\/providers\/[^/]+\/key$/.test(path) && method === "GET") {
      return json(options.providerKey ?? { kind: "anthropic", base_url: "https://api.anthropic.com", model: "claude-test", api_key: "sk-test-secret" });
    }
    // An extension's workflows, from the manifest it registered.
    const extensionWorkflow = path.match(/^\/workflows\/extensions\/([^/]+)(?:\/([^/]+))?$/);
    if (extensionWorkflow && method === "PATCH") {
      for (const w of state.workflows) {
        if (w.extension?.id !== extensionWorkflow[1]) continue;
        if (body?.scopes) state.workflowScopes[w.id] = body.scopes;
        if (body?.enabled === false) Object.assign(w, { enabled: false, next_run_at: null });
      }
      return json(null, 204);
    }
    if (extensionWorkflow?.[2] && method === "PUT") {
      const [, extensionId, key] = extensionWorkflow;
      const declared = state.extensions[extensionId]?.workflows?.find((/** @type {any} */ w) => w.id === key);
      if (!declared) return json({ error: "Not found" }, 404);
      const found = state.workflows.find((w) => w.extension?.id === extensionId && w.extension.key === key);
      if (found) {
        if (body?.scopes) state.workflowScopes[found.id] = body.scopes;
        return json(Object.assign(found, { enabled: true, failures: 0 }));
      }
      // A manifest names its one start with `trigger` and that kind's fields.
      const { id: _id, purpose, saves, trigger, days, run_at, every_hours, on_record, on_action, ...fields } = declared;
      const declaredStarts = !trigger || trigger === "manual" ? [] : [{ kind: trigger, days, run_at, every_hours, on_record, on_action }];
      const workflow = {
        id: `w${state.workflows.length + 1}`, enabled: true, failures: 0, last_run: null, next_run_at: null, level: saves ? "auto" : "ask", runs_on: "server", ...fields,
        starts: /** @type {any} */ (workflowBlocks({ starts: declaredStarts })).starts, conditions: null,
        extension: { id: extensionId, key, name: extensionId, purpose }
      };
      state.workflows.push(workflow);
      if (body?.scopes) state.workflowScopes[workflow.id] = body.scopes;
      return json(workflow, 201);
    }
    const keyMatch = path.match(/^\/workflows\/([^/]+)\/key$/);
    if (keyMatch) {
      const workflow = state.workflows.find((w) => w.id === keyMatch[1]);
      if (!workflow) return json({ error: "Not found" }, 404);
      if (method === "DELETE") {
        workflow.key = null;
        return json(null, 204);
      }
      if (workflow.proposed_by) return json({ error: "A proposed workflow can't hold a key copy. Review and save it first." }, 422);
      const key = grantFor(workflow, body);
      if (Array.isArray(key)) return json({ error: key[1] }, key[0]);
      workflow.key = key;
      return json(workflow);
    }
    const clientMatch = path.match(/^\/workflows\/([^/]+)\/clients\/([^/]+)$/);
    if (clientMatch && method === "PUT") {
      const workflow = state.workflows.find((w) => w.id === clientMatch[1]);
      if (!workflow) return json({ error: "Not found" }, 404);
      if (!["full", "limited"].includes(body?.access)) return json({ error: "Access must be full or limited" }, 422);
      const others = (workflow.full_access_clients || []).filter((/** @type {string} */ id) => id !== clientMatch[2]);
      trust(workflow, body.access === "full" ? [...others, clientMatch[2]] : others);
      for (const n of state.notifications) if (n.data?.workflow_id === workflow.id && n.data.client?.id === clientMatch[2]) n.waits = false;
      return json(answer(workflow));
    }
    // As `integration_access`: only the three syncs that start limited runs.
    const integrationMatch = path.match(/^\/workflows\/([^/]+)\/integrations\/([^/]+)$/);
    if (integrationMatch && method === "PUT") {
      const workflow = state.workflows.find((w) => w.id === integrationMatch[1]);
      if (!workflow || !["todoist", "slack", "google_calendar"].includes(integrationMatch[2])) return json({ error: "Not found" }, 404);
      if (!["full", "limited"].includes(body?.access)) return json({ error: "Access must be full or limited" }, 422);
      const others = (workflow.full_access_integrations || []).filter((/** @type {string} */ p) => p !== integrationMatch[2]);
      workflow.full_access_integrations = body.access === "full" ? [...others, integrationMatch[2]] : others;
      for (const n of state.notifications) if (n.data?.workflow_id === workflow.id && n.data.integration?.provider === integrationMatch[2]) n.waits = false;
      return json(answer(workflow));
    }
    // A try ends at once with one change, kept as `tried`.
    const tryMatch = path.match(/^\/workflows\/([^/]+)\/try$/);
    if (tryMatch) {
      if (!state.workflows.some((w) => w.id === tryMatch[1])) return json({ error: "not found" }, 404);
      if (method === "POST") {
        const action = { id: "x-try", tool: "tasks_create", summary: "Add task “Order compost”", arguments: { title: "Order compost" }, status: "tried", error: null, remote: false, server: null, undoable: false, client: null };
        state.workflowTries[tryMatch[1]] = { id: "r-try", conversation_id: "r-try", prompt: "", reply: "One task to add.", status: "done", error: null, question: null, actions: [action], created_at: new Date().toISOString() };
        return json({ run_id: "r-try" }, 201);
      }
      return json(state.workflowTries[tryMatch[1]] ?? null);
    }
    // Every workflow's runs, newest first, each naming its workflow.
    if (path === "/workflows/runs" && method === "GET") {
      const [q, id] = ["q", "workflow"].map((name) => u.searchParams.get(name) || "");
      return json(state.workflows.filter((w) => (!id || w.id === id) && w.name.toLowerCase().includes(q.toLowerCase()))
        .flatMap((w) => (state.workflowRuns[w.id] || []).map((/** @type {any} */ r) => ({ ...r, workflow: { id: w.id, name: w.name } })))
        .sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 30));
    }
    const workflowMatch = path.match(/^\/workflows\/([^/]+)(?:\/(run|runs))?$/);
    if (workflowMatch) {
      const workflow = state.workflows.find((w) => w.id === workflowMatch[1]);
      if (!workflow) return json({ error: "not found" }, 404);
      const runs = (state.workflowRuns[workflow.id] ||= []);
      if (workflowMatch[2] === "runs") {
        const before = u.searchParams.get("before");
        const from = before ? runs.findIndex((r) => r.id === before) + 1 : 0;
        return json(before && from === 0 ? [] : runs.slice(from, from + 10));
      }
      if (workflowMatch[2] === "run") {
        if (workflow.proposed_by) return json({ error: "This workflow was proposed by an outside client. It runs only after you review and save it." }, 409);
        if (workflow.last_run?.status === "running") return json({ error: "This workflow is already running." }, 422);
        // `workflow_conditions::UNREADABLE`, which its `warning` carries too.
        if (workflow.unreadable) return json({ error: "This workflow's conditions could not be read, so it does not start. Set its conditions again." }, 409);
        // A claimed workflow's run is its due start.
        if (workflow.claimed) Object.assign(workflow, { claimed: false, due: false });
        const created_at = new Date().toISOString();
        // A device drives the run: it is offered the tools and runs on until it finishes.
        if (body?.loop === "device") {
          const run = { id: `wr${runs.length + 1}`, conversation_id: `wr${runs.length + 1}`, prompt: workflow.instructions, reply: null, status: "running", error: null, question: null, actions: [], created_at };
          runs.unshift(run);
          workflow.last_run = { id: run.id, status: run.status, at: run.created_at, error: null, waiting: 0 };
          // Steps, which the device walks: tool steps alone reach no model.
          const steps = workflow.steps ? { steps: workflow.steps, preamble: "" } : {};
          const modelFree = workflow.steps && !workflow.steps.some((/** @type {any} */ s) => s.kind === "ai");
          return json({
            run_id: run.id, conversation_id: run.conversation_id, instructions: workflow.steps ? "" : workflow.instructions, system_prompt: "You run the member's workflows.", provider_id: modelFree ? null : "p1",
            tools: [{ name: "tasks_create", description: "Create a task", input_schema: { type: "object", properties: { title: { type: "string" } } } }],
            ...steps
          }, 201);
        }
        // A workflow with a tool runs it once with no model. The reply
        // says whether the change was made or waits.
        const tool = state.workflowTools.find((t) => t.name === workflow.tool);
        const step = tool
          ? { prompt: tool.label, reply: `${workflow.level === "auto" ? "Done" : "Waiting for you"}: ${tool.label}.`, actions: [{ id: `wa${runs.length + 1}`, tool: tool.name, summary: tool.label, arguments: workflow.tool_arguments, status: workflow.level === "auto" ? "applied" : "proposed", error: null, remote: !!tool.server, server: tool.server, undoable: false, client: null, created_at }] }
          : { prompt: workflow.instructions, reply: "Done.", actions: [] };
        const run = { id: `wr${runs.length + 1}`, conversation_id: `wr${runs.length + 1}`, ...step, status: "done", error: null, question: null, created_at };
        runs.unshift(run);
        workflow.last_run = { id: run.id, status: run.status, at: run.created_at, error: null, waiting: 0 };
        return json({ run_id: run.id }, 201);
      }
      // Pausing clears the next start; resuming clears a possible loop.
      if (method === "PATCH") {
        const { key: grant, full_access_clients: full, ...rest } = body;
        const every = reviewed(rest);
        const sent = leveled(rest);
        // As `clients`: the whole list, each id one of the member's own writers.
        if (full) {
          if (full.some((/** @type {string} */ id) => !workflow.writers?.some((/** @type {any} */ x) => x.id === id))) return json({ error: "Not found" }, 404);
          trust(workflow, full);
        }
        if (workflow.proposed_by && grant) return json({ error: "A proposed workflow can't hold a key copy. Review and save it first." }, 422);
        if (workflow.proposed_by && !every && sent.enabled) return json({ error: REVIEW_EVERY_SETTING }, 422);
        // The review save looks up all the proposal names, and counts toward 40.
        const review = workflow.proposed_by && every;
        if (review) {
          const full = tooMany();
          if (full) return full;
        }
        const blocks = workflowBlocks(sent, review ? known(null) : known(workflow.conditions, workflow.starts));
        if (typeof blocks === "string") return json({ error: blocks }, 422);
        const attrs = { ...sent, ...blocks };
        // Exactly one of instructions, tool and steps, as the server keeps them.
        if (sent.steps?.length > 1 && !sent.instructions && !sent.tool) Object.assign(attrs, { instructions: null, tool: null, tool_arguments: null });
        else if (stepSent(sent)) attrs.steps = null;
        const next = { ...workflow, ...attrs };
        const refusal = (stepSent(attrs) || review) && stepRefusal(next);
        if (refusal) return json({ error: refusal }, 422);
        // Without a grant, a change to what the copies were given for deletes them.
        let key = workflow.key ?? null;
        if (grant) {
          key = grantFor(next, grant);
          if (Array.isArray(key)) return json({ error: key[1] }, key[0]);
        } else if (key && (next.instructions !== workflow.instructions || (next.level === "auto") !== (workflow.level === "auto") || next.tool != null)) {
          key = null;
        } else if (key && (next.fetches || next.remote_server_ids?.length)) {
          return json({ error: "A workflow that reads encrypted data can't fetch web pages or use remote servers." }, 422);
        }
        // A save with every setting is the review: it clears the mark.
        const cleared = review ? { proposed_by: null, proposed_saves: false, proposed_fetches: false } : {};
        return json(answer(Object.assign(workflow, attrs, { key }, cleared, attrs.enabled === false ? { next_run_at: null } : {}, attrs.enabled === true ? { may_loop: null } : {})));
      }
      if (method === "DELETE") {
        if (workflow.extension) return json({ error: "A workflow an extension set up goes when the extension is uninstalled" }, 422);
        state.workflows = state.workflows.filter((w) => w !== workflow);
        delete state.workflowRuns[workflow.id];
        return json(null, 204);
      }
    }
    if (path === "/changes") {
      const since = Number(u.searchParams.get("since"));
      // Like the server once it has pruned the rows after `since`.
      if (state.prunedBelow != null && since < state.prunedBelow) return json({ reset: true, cursor: state.cursor, more: false, changes: [] });
      return json({ cursor: state.cursor, changes: state.changes.filter((c) => c.id > since), more: false });
    }
    if (path === "/captures") {
      if (body.page_id && !state.pages.some((p) => p.id === body.page_id)) return json({ error: "not found" }, 404);
      // A repeat answers with the capture's tasks that still exist.
      if (body.id && captures.has(body.id)) return json({ tasks: captures.get(body.id).filter((t) => state.tasks.some((s) => s.id === t.id)) });
      // One task per line, or per bulleted line when there are any, as the server splits it.
      const bullet = /^\s*(?:[-*•]|\d+[.)]|\[ \]|\[x\])\s+/i;
      const lines = body.text.split("\n").map((l) => l.trim()).filter(Boolean);
      const picked = lines.some((l) => bullet.test(l)) ? lines.filter((l) => bullet.test(l)) : lines;
      const made = picked.map((line) => {
        const task = { id: nextTaskId(), title: line.replace(bullet, ""), status: "inbox", position: 99, tags: [], page_id: body.page_id ?? null, source_anchor: body.source_anchor ?? null };
        state.tasks.push(task);
        return task;
      });
      if (body.id) captures.set(body.id, made);
      return json({ tasks: made }, 201);
    }
    if (path === "/tasks/reorder") {
      for (const t of state.tasks) if (body.ids.includes(t.id)) t.position = body.ids.indexOf(t.id);
      return json(null, 204);
    }
    // A stand-in planner: open inbox tasks by priority, one after another
    // from 09:00 on `from` with a 5 minute gap, up to 17:00. Only `task_ids`
    // when given; with `replan` those with a time are planned again too.
    // Weekends are days off: a range of only those plans nothing, or with
    // `next_work_day` moves to the next weekday.
    if (path === "/tasks/autoplan") {
      const shift = (ymd, n) => { const t = new Date(`${ymd}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
      const weekend = (ymd) => [0, 6].includes(new Date(`${ymd}T12:00:00Z`).getUTCDay());
      let from = body.from || "2026-11-03";
      let to = body.to || from;
      let off = true;
      for (let day = from; day <= to; day = shift(day, 1)) if (!weekend(day)) off = false;
      if (off && body.next_work_day) {
        while (weekend(to = shift(to, 1)));
        from = to;
        off = false;
      }
      const [y, m, d] = from.split("-").map(Number);
      let cursor = new Date(y, m - 1, d, 9).getTime();
      const end = new Date(y, m - 1, d, 17).getTime();
      const placements = [];
      const unplaced = [];
      const past = to < "2026-11-03";
      const candidates = past ? [] : state.tasks
        .filter((t) => !t.parent_id && ((t.status === "inbox" && !t.scheduled_at) || (body.replan && body.task_ids && t.status !== "done")))
        .filter((t) => !body.task_ids || body.task_ids.includes(t.id))
        .sort((a, b) => (b.priority || 0) - (a.priority || 0) || (a.position || 0) - (b.position || 0));
      // A stand-in for `realistic`: every length the person set takes twice as long.
      let realistic = 0;
      for (const t of candidates) {
        if (t.duration_minutes) realistic++;
        const minutes = t.duration_minutes ? t.duration_minutes * (body.realistic ? 2 : 1) : 30;
        const given = body.realistic && t.duration_minutes ? { given_minutes: minutes, given_from: { kind: "all", count: 10 } } : {};
        const row = { id: t.id, title: t.title, duration_minutes: minutes, ...given };
        if (off) unplaced.push({ ...row, reason: "no_work_days" });
        else if (minutes > 480) unplaced.push({ ...row, reason: "too_long" });
        else if (cursor + minutes * 60000 > end) unplaced.push({ ...row, reason: "no_room" });
        else {
          placements.push({ ...row, scheduled_at: new Date(cursor).toISOString() });
          cursor += (minutes + 5) * 60000;
        }
      }
      const sent = body.placements && new Map(body.placements.map((p) => [p.id, p.scheduled_at]));
      const kept = sent ? placements.filter((p) => sent.has(p.id)).map((p) => ({ ...p, scheduled_at: sent.get(p.id) })) : placements;
      if (!body.preview) {
        for (const p of kept) Object.assign(state.tasks.find((t) => t.id === p.id), { status: "planned", scheduled_at: p.scheduled_at, duration_minutes: p.duration_minutes });
      }
      return json({ date: from, from, to, preview: !!body.preview, past, planned: kept.length, moved: 0, placements: kept, unplaced, realistic });
    }
    if (/^\/(tasks|calendar_events|collections)\/[^/]+\/restore$/.test(path)) return state.leftOut ? json({ left_out: state.leftOut }) : new Response(null, { status: 204 });
    const taskAction = path.match(/^\/tasks\/([^/]+)\/(complete|wont_do|reopen|pause|resume|unschedule)$/);
    if (taskAction) {
      const task = state.tasks.find((t) => t.id === taskAction[1]);
      if (!task) return json({ error: "not found" }, 404);
      const action = taskAction[2];
      // Closing moves a task to the Done column, and reopening to the one before it.
      if (action === "complete") Object.assign(task, { status: "done", completed_at: new Date().toISOString(), board_column: 3 });
      if (action === "wont_do") Object.assign(task, { status: "wont_do", completed_at: null, paused_at: null, board_column: 3 });
      if (action === "reopen") Object.assign(task, { status: task.scheduled_at ? "planned" : "inbox", completed_at: null, ...(task.board_column === 3 && { board_column: 2 }) });
      if (action === "pause") task.paused_at = "2026-11-03T12:00:00Z";
      if (action === "resume") task.paused_at = null;
      if (action === "unschedule") Object.assign(task, { scheduled_at: null, status: "inbox" });
      return json(task);
    }
    // A stand-in for the server's parser: "!high", "#tag", "@ place",
    // "tomorrow", "saturday", "next week" and a clock time like "3pm", read
    // in the workspace's timezone preference, or the device's zone without
    // one, as the client falls back to it.
    if (path === "/parse") {
      let title = body.text;
      const out = { due_on: null, scheduled_at: null, duration_minutes: null, priority: 0, tags: [], project_id: null, recurrence: null, location: null };
      let hour = null;
      title = title.replace(/\s!high\b/, () => { out.priority = 3; return ""; });
      title = title.replace(/\s#(\w+)/g, (_, t) => { out.tags.push(t); return ""; });
      title = title.replace(/\b(tomorrow|tmrw)\b/i, () => { out.due_on = "2026-11-04"; return ""; });
      title = title.replace(/\b(on )?(saturday|sat)\b/i, () => { out.due_on = "2026-11-07"; return ""; });
      title = title.replace(/\bnext week\b/i, () => { out.due_on = "2026-11-10"; return ""; });
      title = title.replace(/\b(\d{1,2})(am|pm)\b/, (_, h, half) => { hour = (Number(h) % 12) + (half === "pm" ? 12 : 0); return ""; });
      if (hour != null) {
        const [y, m, d] = (out.due_on || "2026-11-03").split("-").map(Number);
        const zone = me.account.preferences.timezone;
        let at = new Date(y, m - 1, d, hour).getTime();
        if (zone) {
          const wall = Date.UTC(y, m - 1, d, hour);
          const shown = new Date(wall).toLocaleString("sv", { timeZone: zone }).replace(" ", "T") + "Z";
          at = wall - (Date.parse(shown) - wall);
        }
        out.scheduled_at = new Date(at).toISOString().replace(".000Z", "Z");
      }
      title = title.replace(/\s@\s?([^,]+)/, (_, p) => { out.location = p.trim(); return ""; });
      return json({ ...out, title: title.replace(/\s+/g, " ").trim() });
    }
    if (path === "/tasks" && method === "POST") {
      const known = repeat(state.tasks, body);
      if (known) return json(known);
      if (madeTasks.has(body.id)) return json({ error: "the record with that id was deleted" }, 410);
      if (body.parent_id && !state.tasks.some((t) => t.id === body.parent_id)) return json({ error: "Not found" }, 404);
      // A task made with the person's own token names no maker.
      // An extension's task gets a UUID, as the host refuses any other id.
      const { subtasks: sent, ...attrs } = body;
      const row = (fields) => ({ id: tokenExtension ? crypto.randomUUID() : nextTaskId(), status: "inbox", position: 99, tags: [], priority: 0, created_by: null, created_by_kind: null, ...fields, ...(tokenExtension ? { extension_id: tokenExtension } : {}) });
      const task = row({ ...attrs, ...(sent && { subtasks_done: 0, subtasks_total: sent.length }) });
      const subtasks = sent?.map((sub) => row({ ...sub, parent_id: task.id }));
      for (const made of [task, ...(subtasks ?? [])]) { state.tasks.push(made); madeTasks.add(made.id); }
      return json(subtasks ? { ...task, subtasks } : task, 201);
    }
    const one = path.match(/^\/tasks\/([^/]+)$/);
    if (one) {
      const task = state.tasks.find((t) => t.id === one[1]);
      if (!task) return json({ error: "Not found" }, 404);
      if (method === "GET") return json({ ...task, subtasks: state.tasks.filter((t) => t.parent_id === task.id) });
      if (method === "PATCH") {
        const { base_updated_at: base, ...attrs } = body;
        if ("notes" in attrs && base && base !== task.updated_at) return json({ error: "This task changed since base_updated_at.", task }, 409);
        return json(Object.assign(task, attrs, task.updated_at && { updated_at: stamp() }));
      }
      if (method === "DELETE") {
        if (tokenExtension && task.extension_id !== tokenExtension) return json({ error: "not found" }, 404);
        if (body.only_subtasks && (body.only_subtasks.includes(task.parent_id) || state.tasks.some((t) => t.parent_id === task.id && !body.only_subtasks.includes(t.id)))) return json({ error: "This was edited after the change, so undo would lose that edit." }, 409);
        state.tasks = state.tasks.filter((t) => t.id !== task.id && t.parent_id !== task.id);
        return json(null, 204);
      }
    }
    // End-to-end encrypted collections, played as the server does: it only
    // stores what devices send and hands out wrapped keys.
    if (path === "/extensions" && method === "GET") {
      const ids = [...new Set([...Object.keys(state.extensions), ...Object.keys(state.encrypted)])];
      return json(ids.map((id) => ({ extension_id: id, encrypted_collections: state.encrypted[id] || {} })));
    }
    if (path === "/collection_keys" && method === "GET") {
      return json({ public_key: state.devicePublicKey, keys: state.grants.filter((g) => g.session_id === "d1" || g.identity_key_id), holders: [{ ...state.devices[0], public_key: state.devicePublicKey }], people: [], collections_to_rekey: state.collectionsToRekey });
    }
    if (path === "/identity_key" && method === "GET") {
      return json(state.identity ?? { identity_id: "me", keys: [], grant: null, recovery_grant: null, devices: [], members: [], collection_keys: [] });
    }
    if (path === "/collection_keys/device" && method === "PUT") {
      if (state.devicePublicKey && state.devicePublicKey !== body.public_key) return json({ error: "this session already has a public key" }, 409);
      state.devicePublicKey = body.public_key;
      return json({ id: "d1", public_key: body.public_key });
    }
    const encryption = path.match(/^\/extensions\/([^/]+)\/encryption\/([^/]+)$/);
    if (encryption && method === "PUT") {
      const [, extensionId, collection] = encryption;
      for (const sent of body.records) {
        const record = (collection === "pages" ? state.pages : state.records).find((r) => r.id === sent.id);
        delete record.data;
        Object.assign(record, { ciphertext: sent.ciphertext, key_version: body.key_version, updated_at: stamp() });
      }
      state.encrypted[extensionId] = { ...state.encrypted[extensionId], [collection]: body.key_version };
      state.grants.push(...body.grants);
      state.collectionsToRekey = state.collectionsToRekey.filter((c) => c.extension_id !== extensionId || c.collection !== collection);
      return json({ extension_id: extensionId, encrypted_collections: state.encrypted[extensionId] });
    }
    const extension = path.match(/^\/extensions\/([^/]+)$/);
    if (extension && method === "PUT") {
      // The server's limits (routes/extensions.rs MAX_COLLECTIONS, MAX_TOOLS).
      const problems = [
        ...(Object.keys(body?.collections ?? {}).length > 8 ? ["Declaration declares more than 8 collections"] : []),
        ...((body?.tools ?? []).length > 20 ? ["Declaration declares more than 20 tools"] : [])
      ];
      if (problems.length) return json({ error: problems.join(" and ") }, 422);
      state.extensions[extension[1]] = body;
      return json({ extension_id: extension[1], ...body });
    }
    if (extension && method === "DELETE") {
      delete state.extensions[extension[1]];
      state.workflows = state.workflows.filter((w) => w.extension?.id !== extension[1]);
      return json(null, 204);
    }
    const records = path.match(/^\/extensions\/([^/]+)\/records\/([^/]+)(?:\/([^/]+))?$/);
    if (records) {
      const [, extensionId, collection, recordId] = records;
      if (!state.extensions[extensionId]?.collections?.[collection]) return json({ error: "Not found" }, 404);
      const mine = state.records.filter((r) => r.extension_id === extensionId && r.collection === collection);
      const tagged = (record) => {
        if (Array.isArray(body.tags)) record.tags = [...new Set(body.tags.map((t) => String(t).trim().toLowerCase().replace(/ /g, "-")).filter(Boolean))];
        else record.tags ||= [];
        return record;
      };
      if (state.encrypted[extensionId]?.[collection]) {
        if (method === "GET" && (u.searchParams.get("query") || u.searchParams.get("filter"))) return json({ error: "an end-to-end encrypted collection is searched on the device" }, 422);
        if ((method === "POST" || method === "PATCH") && !("ciphertext" in body)) return json({ error: "end-to-end encrypted" }, 403);
        if (method === "POST") {
          const at = stamp();
          const record = tagged({ id: body.id, extension_id: extensionId, collection, ciphertext: body.ciphertext, key_version: body.key_version, created_at: at, updated_at: at });
          state.records.push(record);
          return json(record, 201);
        }
        if (method === "PATCH") {
          const record = mine.find((r) => r.id === recordId);
          if (!record) return json({ error: "Not found" }, 404);
          if (body.base_updated_at && record.updated_at && body.base_updated_at !== record.updated_at) return json({ error: "This record changed since your device read it. Read it again and retry." }, 409);
          Object.assign(tagged(record), { ciphertext: body.ciphertext, key_version: body.key_version, updated_at: stamp() });
          return json(record);
        }
      }
      if (!recordId && method === "GET" && u.searchParams.get("stamps")) {
        return json(mine.filter((r) => r.ciphertext).map((r) => ({ id: r.id, updated_at: r.updated_at || "" })));
      }
      if (!recordId && method === "GET" && u.searchParams.has("ids")) {
        const ids = (u.searchParams.get("ids") || "").split(",");
        return json(mine.filter((r) => ids.includes(r.id)));
      }
      if (!recordId && method === "GET") {
        const filter = u.searchParams.get("filter");
        const query = (u.searchParams.get("query") || "").toLowerCase();
        const tag = u.searchParams.get("tag");
        const offset = Number(u.searchParams.get("offset") || 0);
        const limit = Math.min(Number(u.searchParams.get("limit") || 500), 500);
        return json(mine
          .filter((r) => !tag || (r.tags || []).includes(tag))
          .filter((r) => !filter || contains(r.data, JSON.parse(filter)))
          .filter((r) => !query || JSON.stringify([...Object.values(r.data), ...(r.tags || [])]).toLowerCase().includes(query))
          .slice(offset, offset + limit));
      }
      if (!recordId && method === "POST") {
        if (body.id && state.records.some((r) => r.id === body.id)) return json({ error: "a record with that id already exists" }, 409);
        const record = tagged({ id: body.id || crypto.randomUUID(), extension_id: extensionId, collection, data: body.data, created_at: stamp() });
        state.records.push(record);
        return json(record, 201);
      }
      const record = mine.find((r) => r.id === recordId);
      if (!record) return json({ error: "Not found" }, 404);
      if (method === "GET") return json(record);
      if (method === "PATCH") {
        if (body.data) record.data = Object.fromEntries(Object.entries({ ...record.data, ...body.data }).filter(([, v]) => v !== null));
        return json(tagged(record));
      }
      if (method === "DELETE") {
        state.records = state.records.filter((r) => r !== record);
        return json(null, 204);
      }
    }
    const files = path.match(/^\/extensions\/([^/]+)\/files(?:\/([^/]+))?$/);
    if (files) {
      const [, extensionId, fileId] = files;
      if (!fileId && method === "POST") {
        state.files.push({ id: body.id, extension_id: extensionId, ciphertext: body.ciphertext });
        return json({ id: body.id }, 201);
      }
      const file = state.files.find((f) => f.id === fileId && f.extension_id === extensionId);
      if (!file) return json({ error: "Not found" }, 404);
      if (method === "GET") return json(file);
      if (method === "DELETE") {
        state.files = state.files.filter((f) => f !== file);
        return json(null, 204);
      }
    }
    return json({ error: `No route ${method} ${path}` }, 404);
  }

  // The server's record filter: a list matches when it holds every item.
  function contains(value, wanted) {
    if (Array.isArray(wanted)) return Array.isArray(value) && wanted.every((w) => value.some((v) => contains(v, w)));
    if (wanted && typeof wanted === "object") return !!value && typeof value === "object" && Object.entries(wanted).every(([k, w]) => k in value && contains(value[k], w));
    return value === wanted;
  }

  // A routine as the server answers it: `steps_attributes` applied to the
  // steps, with ids for new ones.
  function routineRecord(id, current, attrs) {
    const { steps_attributes: sent, ...rest } = attrs;
    let steps = current.steps || [];
    if (sent) {
      steps = sent.filter((s) => !s._destroy).map((s, i) => {
        const was = steps.find((k) => k.id === s.id) || {};
        return { ...was, ...s, id: s.id || `${id}s${i + 1}`, position: i, predicted_seconds: s.estimated_seconds ?? was.estimated_seconds };
      });
    }
    return { ...current, ...rest, id, steps, predicted_seconds: steps.reduce((sum, s) => sum + (s.predicted_seconds || 0), 0), updated_at: "2026-11-03T12:00:00Z" };
  }

  // Never the id of a task deleted since.
  let taskSeq = 0;
  function nextTaskId() {
    const numbered = state.tasks.map((t) => Number(String(t.id).match(/^t(\d+)$/)?.[1] ?? 0));
    taskSeq = Math.max(taskSeq, state.tasks.length, ...numbered) + 1;
    return `t${taskSeq}`;
  }

  // Appends a change-feed entry, with the action names the server uses.
  function change(type, record, action = "updated") {
    state.cursor += 1;
    state.changes.push({ id: state.cursor, type, record_id: record.id, record: action === "deleted" || type === "Account" ? null : record, action });
  }

  return { fetch, state, change, me, stamp };
}

// The /ai routes over a fake server: one run that proposes `actions`, and
// apply, reject and undo that change the server's records the way the
// tools do. Actions whose id is in `fail` are refused on apply.
// `saved`: the proposals were made before the app started.
// `beforeApply`: runs when an apply arrives, before it is decided, so a test
// can play another device that got there first.
// `aiProviders`: what GET /ai/settings lists.
export function fakeAi(server, actions, { reply = "", fail = {}, saved = false, blocks = /** @type {unknown[] | undefined} */ (undefined), beforeApply = /** @type {((action: any, stored: Map<string, any>) => void) | undefined} */ (undefined), aiProviders = /** @type {unknown[]} */ ([]) } = {}) {
  const { state, change } = server;
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const stored = new Map();
  // An action an agent run left waiting.
  const propose = (a) => stored.set(a.id, { error: null, remote: false, server: null, undoable: true, result: null, ...a, status: "proposed" });
  actions.forEach(propose);
  const undo = new Map();
  // The left-off item each change was made from.
  const leftOff = new Map();
  const requests = [];
  let prompt = "";
  let runs = 0;
  // Each run's conversation: the one it continued, or its own.
  const conversations = new Map();
  // The id each reply was sent with (`sent_id`).
  const sent = new Map();
  function apply(a) {
    const args = a.arguments;
    if (a.tool === "tasks_create") {
      const task = { id: `t-${a.id}`, status: args.scheduled_at ? "planned" : "inbox", position: state.tasks.length + 1, tags: [], ...args };
      state.tasks.push(task);
      change("Task", task, "created");
      undo.set(a.id, () => { state.tasks = state.tasks.filter((t) => t !== task); change("Task", task, "deleted"); });
      return task;
    }
    if (a.tool === "tasks_update" || a.tool === "notes_update") {
      const [list, type] = a.tool === "tasks_update" ? [state.tasks, "Task"] : [state.pages, "Page"];
      const record = list.find((r) => r.id === args.id);
      const before = { ...record };
      Object.assign(record, args);
      change(type, record);
      undo.set(a.id, () => { Object.assign(record, before); change(type, record); });
      return record;
    }
    if (a.tool === "events_create") {
      const event = { id: `e-${a.id}`, tags: [], all_day: false, ...args };
      state.events.push(event);
      change("CalendarEvent", event, "created");
      undo.set(a.id, () => { state.events = state.events.filter((e) => e !== event); change("CalendarEvent", event, "deleted"); });
      return event;
    }
    const logged = a.tool.match(/^people_(log|update|delete)_interaction$/)?.[1];
    if (logged) {
      const { id, ...data } = args;
      const before = state.records;
      const old = before.find((r) => r.id === id);
      const record = { id: id || `x-${a.id}`, extension_id: "people", collection: "interactions", tags: [], data: { ...old?.data, ...data } };
      state.records = [...before.filter((r) => r !== old), ...(logged === "delete" ? [] : [record])];
      change("ExtensionRecord", record, { log: "created", update: "updated", delete: "deleted" }[logged]);
      undo.set(a.id, () => {
        state.records = [...state.records.filter((r) => r.id !== record.id), ...(old ? [old] : [])];
        change("ExtensionRecord", old ?? record, { log: "deleted", update: "updated", delete: "created" }[logged]);
      });
      return record;
    }
    return { id: a.id };
  }
  // In a workspace whose pages are end-to-end encrypted the server cannot
  // apply these; a device sends the note's ciphertext with the accept.
  const sealsNote = (a) => ["notes_create", "notes_append", "notes_upsert"].includes(a.tool) && !!state.encrypted.aquamarine?.pages;
  // Saves the note a device sealed. Answers why not, when the accept is
  // refused and the action keeps waiting.
  function saveSealedNote(a, sealed) {
    if (!sealed?.ciphertext) return "Your notes are end-to-end encrypted. Accept this change in the Aquamarine app, which encrypts it.";
    const saved = { ciphertext: sealed.ciphertext, key_version: sealed.key_version, category: sealed.category, note_date: sealed.date, tags: sealed.tag_names };
    if (sealed.created) {
      const page = { id: sealed.id, kind: a.arguments.kind || "page", title: null, parent_id: sealed.parent_id || a.arguments.parent_id || null, links: [], ...saved, updated_at: server.stamp() };
      state.pages.push(page);
      change("Page", page, "created");
      undo.set(a.id, () => { state.pages.splice(state.pages.indexOf(page), 1); change("Page", page, "deleted"); });
      return null;
    }
    const page = state.pages.find((p) => p.id === sealed.id);
    if (!page) return "That day's note no longer exists. Read the day's note again.";
    if (sealed.base_updated_at !== page.updated_at) return "This page changed since base_updated_at.";
    const before = { ciphertext: page.ciphertext, key_version: page.key_version };
    Object.assign(page, saved, { updated_at: server.stamp() });
    change("Page", page);
    undo.set(a.id, () => { Object.assign(page, before, { updated_at: server.stamp() }); change("Page", page); });
    return null;
  }
  const fetch = async (input, init = {}) => {
    const url = String(input);
    const path = new URL(url).pathname.replace(/^\/api\/v1/, "");
    // A run a device drives, the provider key it fetches and the services are the server's.
    if (!path.startsWith("/ai/") || /^\/ai\/(services|runs\/[^/]+\/(tool_calls|finish)|providers\/[^/]+\/key)$/.test(path)) return server.fetch(url, init);
    const method = init.method || "GET";
    requests.push({ method, path, query: new URL(url).search, body: init.body ? JSON.parse(init.body) : null });
    if (path === "/ai/settings") return json({ ai_enabled: true, ready: true, providers: aiProviders, servers: [], ai_instructions: "" });
    const run = (status, id = `r${runs}`) => ({ id, conversation_id: conversations.get(id) || id, ...(sent.has(id) && { sent_id: sent.get(id) }), prompt, reply, status, error: null, question: null, created_at: "2026-11-01T00:00:00Z", ...(blocks && status === "done" ? { blocks } : {}), actions: status === "done" ? [...stored.values()] : [] });
    if (path === "/ai/runs" && method === "POST") {
      const body = JSON.parse(init.body);
      const id = body.context?.sent_id;
      // As `already_sent` in routes/ai/runs.rs.
      const twin = id && [...sent].find(([r, s]) => s === id && conversations.get(r) === body.conversation_id)?.[0];
      if (twin) return json(run("done", twin));
      prompt = body.prompt;
      runs++;
      if (id) sent.set(`r${runs}`, id);
      conversations.set(`r${runs}`, body.conversation_id || `r${runs}`);
    }
    if (path === "/ai/runs" && method === "POST") return json(run("running"), 202);
    const polled = path.match(/^\/ai\/runs\/(r\d+)$/);
    if (polled) { listed = true; return json(run("done", polled[1])); }
    if (/^\/ai\/runs\/r\d+\/forget_reply$/.test(path) && method === "POST") return new Response(null, { status: 204 });
    if (path === "/ai/actions" && new URL(url).searchParams.get("status") === "proposed") {
      return json([...stored.values()].filter((a) => a.status === "proposed" && listed).reverse());
    }
    // Oldest first.
    if (path === "/ai/actions" && new URL(url).searchParams.get("auto_apply") === "1") {
      return json([...stored.values()].filter((a) => a.status === "proposed" && a.auto_apply));
    }
    if (path === "/ai/actions/batch") {
      const { ids, decision } = JSON.parse(init.body);
      const verb = { accept: "apply", skip: "reject", undo: "undo", reopen: "reopen" }[decision];
      return json({ results: ids.map((id) => {
        const [status, body] = decide(id, verb);
        return status === 200 ? { id, status, action: body } : { id, status, error: body.error };
      }) });
    }
    // An item added twice answers the same change.
    const left = path.match(/^\/ai\/left_off\/([^/]+)\/add$/);
    if (left && method === "POST") {
      const id = `left-${left[1]}`;
      const item = state.leftOff?.find((/** @type {any} */ i) => i.id === left[1]);
      if (!item && stored.get(id)?.status !== "applied") return json({ error: "Not found" }, 404);
      if (item) {
        const title = item.data?.title ?? JSON.parse(init.body).title;
        const twin = state.tasks.find((/** @type {any} */ t) => t.status !== "done" && t.title.toLowerCase() === title.toLowerCase());
        if (twin) return json({ error: "You already have an open task with this title.", code: "title_open" }, 409);
        propose({ id, run_id: item.run_id, tool: "tasks_create", summary: `Add task “${title}”`, arguments: { title } });
        decide(id, "apply");
        state.leftOff = state.leftOff.filter((/** @type {any} */ i) => i !== item);
        leftOff.set(id, item);
      }
      return json({ action: stored.get(id) });
    }
    const edit = path.match(/^\/ai\/actions\/([^/]+)$/);
    if (edit && method === "PATCH") {
      const a = stored.get(edit[1]);
      if (!a) return json({ error: "not found" }, 404);
      if (a.status !== "proposed") return json({ error: `This change was already ${a.status}.`, action: a }, 409);
      stored.set(a.id, { ...a, arguments: JSON.parse(init.body).arguments });
      return json(stored.get(a.id));
    }
    const m = path.match(/^\/ai\/actions\/([^/]+)\/(apply|reject|undo|reopen)$/);
    const [status, body] = m ? decide(m[1], m[2], init.body ? JSON.parse(init.body).sealed : undefined) : [404, { error: "not found" }];
    return json(body, status);
  };
  function decide(id, verb, sealed) {
    if (verb === "apply" && stored.has(id)) beforeApply?.(stored.get(id), stored);
    const a = stored.get(id);
    if (!a) return [404, { error: "not found" }];
    if (verb === "apply") {
      if (a.status !== "proposed") return [409, { error: `This change was already ${a.status}.`, action: a }];
      if (fail[a.id]) return [422, { error: fail[a.id] }];
      if (sealsNote(a)) {
        // An append to a note named by id that is gone fails for good. One
        // named by day is refused, and the device finds the day's note again.
        if (sealed?.ciphertext && !sealed.created && a.arguments.id && !state.pages.some((p) => p.id === sealed.id)) {
          stored.set(a.id, { ...a, status: "failed", error: "not found", arguments: { id: a.arguments.id }, result: null });
          return [200, stored.get(a.id)];
        }
        const refusal = saveSealedNote(a, sealed);
        if (refusal) return [409, { error: refusal, action: a }];
        // The written text is not kept once the note is saved.
        stored.set(a.id, { ...a, status: "applied", arguments: { id: sealed.id }, result: null });
      } else {
        stored.set(a.id, { ...a, status: "applied", applied_at: server.stamp(), result: apply(a) });
      }
    } else if (verb === "reject") {
      stored.set(a.id, { ...a, status: "rejected" });
    } else if (verb === "reopen") {
      if (a.status !== "rejected") return [409, { error: `This change was already ${a.status}.`, action: a }];
      stored.set(a.id, { ...a, status: "proposed" });
    } else {
      if (a.status !== "applied") return [409, { error: "This change cannot be undone.", action: a }];
      undo.get(a.id)();
      stored.set(a.id, { ...a, status: "undone" });
      if (leftOff.has(a.id)) state.leftOff = [...state.leftOff, leftOff.get(a.id)];
    }
    // Receipts are built from the stored changes at each read.
    for (const r of server.state.activity) r.actions = r.actions.map((/** @type {any} */ x) => stored.get(x.id) ?? x);
    return [200, stored.get(a.id)];
  }
  // Proposals list once a run made them, as the server lists them after a reload.
  let listed = saved;
  return { fetch, requests, propose };
}

export function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    key: (i) => [...map.keys()][i] ?? null,
    get length() { return map.size; },
    get size() { return map.size; }
  };
}
