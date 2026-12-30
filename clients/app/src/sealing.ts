// End-to-end encrypted page bodies and calendar event text (see Sealed on
// the server). Pages and events arrive with `ciphertext` and `key_version`
// in place of their text; the Api opens them before anyone else sees them,
// and seals the text it sends while the workspace encrypts it.
import { ApiError, Superseded } from "./api";
import { CORE, keysFor, type KeyOwner, type StoredRecord } from "./collection_keys";
import { derivedFields } from "./markdown";
import { recordError } from "./diagnostics";

export const PAGE_FIELDS = ["title", "body"] as const;
// record_refs is a list in the API and joined with commas when sealed.
export const EVENT_FIELDS = ["title", "location", "meeting_url", "description", "record_refs"] as const;

type Row = Record<string, any>;

const COLLECTION_NAMES = { pages: "notes", calendar_events: "calendar events" } as const;

// The reason a write cannot be sealed, in words for the person rather than
// the key store's.
export function keyProblem(collection: "pages" | "calendar_events", e: unknown): string {
  const detail = e instanceof Error ? e.message : String(e);
  const what = COLLECTION_NAMES[collection];
  if (/before account keys/.test(detail)) {
    return `This workspace's ${what} still use an old encryption key, so this device can't save them. Move them to a new key in the desktop app (Settings > Encryption).`;
  }
  if (/no key/.test(detail)) {
    return `This device doesn't have the key for this workspace's encrypted ${what}, so it can't save them. Approve it from the desktop app in Settings > Encryption.`;
  }
  // The key store's own sentences (keychain locked, key lost) say what to do.
  if (/^[A-Z].*\.$/s.test(detail)) return detail;
  recordError(e);
  return "Couldn't encrypt this. Reload the app, then try again.";
}

// Why a write is refused while the keys cannot load for want of the server.
export const OFFLINE = {
  pages: "Go online to unlock your notes.",
  calendar_events: "Go online to unlock your calendar events."
} as const;
// A workspace this device has never seen online: which text it encrypts is not known.
export const NOT_SET_UP = "Go online once to finish setting up this workspace.";
export const SERVER_ERROR = "The server didn't answer, so this device can't check this workspace's encryption. Try again in a moment.";

// A refusal that ends once the keys load, with nothing to change in Settings.
export function waitingForKeys(problem: string | null | undefined) {
  return problem === NOT_SET_UP || problem === SERVER_ERROR || problem === OFFLINE.pages || problem === OFFLINE.calendar_events;
}

const UNREAD_PAGE = "Not saved: this note's current version could not be opened on this device.";
export const NO_PAGE_KEY ="This note is end-to-end encrypted and this device has no key for it. Approve this device in Settings > Encryption.";

// Which collection a sealed object from the API belongs to. Extension
// records carry `collection` and are opened by the extension host; calendar
// events carry `extension_id` too, so that cannot tell them apart.
// Suggestion decisions and note answers are sealed under the pages key as
// `{data}`.
// Rows sealed as `{data}` under the pages key: suggestion decisions, note
// answers, ink (target_kind) and what AI runs left off (reason).
function wrapsData(row: Row) { return "decision" in row || ("data" in row && ("target_kind" in row || "reason" in row || ("page_id" in row && !("kind" in row)))); }

function collectionOf(row: Row): "pages" | "calendar_events" | null {
  if (typeof row.ciphertext !== "string" || typeof row.key_version !== "number" || "collection" in row) return null;
  if ("starts_at" in row) return "calendar_events";
  // Ink on an event or a day is sealed with the calendar; ink on a record
  // carries its collection, and is opened by the ink cache.
  if ("target_kind" in row && (row.target_kind === "event" || row.target_kind === "day")) return "calendar_events";
  if (wrapsData(row)) return "pages";
  if ("links" in row || "kind" in row) return "pages";
  return null;
}

// A page that arrived with its title or body in plain text. Lists leave out
// the ciphertext, and give a sealed page's title as null.
function plainPage(row: Row) {
  const text = (v: unknown) => typeof v === "string" && v !== "";
  return "links" in row && "aliases" in row && !("ciphertext" in row) && !("collection" in row) && (text(row.title) || text(row.body));
}

// A change the app proposed, and a browser task it runs, whose text the
// server has only as `sealed: { id, ciphertext, key_version }`, a `{data}`
// under the pages key that holds the fields it stands for.
const nested = (row: Row): row is Row & { sealed: Row } => typeof row.sealed?.id === "string" && typeof row.sealed.ciphertext === "string" && typeof row.sealed.key_version === "number";
// What a change, a task and a task's summary may say there.
const SAID = ["arguments", "summary", "state", "sites", "steps", "waiting", "paused_by", "reply"];

// The fields go in place. What the server says stays: the note that an
// accepted change made, and that a task has ended.
function unfold(row: Row, data: Row | null) {
  if (!data) { row.locked = true; return; }
  delete row.sealed;
  if (data.arguments) data.arguments = { ...data.arguments, ...row.arguments };
  if (row.state === "ended") { delete data.state; delete data.waiting; }
  for (const field of SAID) if (field in data) row[field] = data[field];
}

// `within` is null inside what an extension or a model wrote, where a field
// that looks sealed is only data: opened, it would tell them what it says.
function collect(value: unknown, out: Row[], plain: Row[], within: (Row & { sealed: Row })[] | null) {
  if (Array.isArray(value)) for (const v of value) collect(v, out, plain, within);
  else if (value && typeof value === "object") {
    const row = value as Row;
    if (collectionOf(row)) out.push(row);
    else if (plainPage(row)) plain.push(row);
    else {
      const task = row.runs_in_app === true;
      if (within && (task || typeof row.tool === "string") && nested(row)) within.push(row);
      if (within && task && row.reply && nested(row.reply)) within.push(row.reply);
      const written = "collection" in row;
      for (const key of Object.keys(row)) collect(row[key], out, plain, written || key === "arguments" || key === "data" ? null : within);
    }
  }
}

export class Sealing {
  private owner: KeyOwner;
  // Told the id of each calendar event that arrives with its text sealed.
  private sealedEvent: (id: string) => void;
  // The workspace whose requests this seals and opens: its Api's.
  private account: string | null;

  constructor(owner: KeyOwner, sealedEvent: (id: string) => void = () => {}, account = owner.accountId) {
    this.owner = owner;
    this.sealedEvent = sealedEvent;
    this.account = account;
  }

  // The keys follow the open workspace; once another one opens, they are
  // not this workspace's, and a write still on its way is stopped before it
  // is sealed or sent, plain or sealed. It stays in its own workspace's
  // outbox. Read again after every wait.
  private get keys() {
    if (this.owner.accountId !== this.account) throw new Superseded();
    return keysFor(this.owner);
  }

  // Waits for the workspace's encryption state on first use, so a write
  // made right after start-up is not sent as plain text. With no network, a
  // collection this device last saw unencrypted answers false: such a
  // workspace keeps no key answers to load offline.
  async encrypts(collection: "pages" | "calendar_events") {
    try {
      await this.keys.ready();
    } catch (e) {
      const unreachable = e instanceof ApiError && e.unreachable && e.status === 0;
      if (unreachable && !this.keys.stateUnknown && !this.keys.encrypted(CORE, collection)) return false;
      throw e;
    }
    return this.keys.encrypted(CORE, collection);
  }

  // After the server refused plain text: another device turned encryption on.
  reload() { return this.keys.ready(true); }

  // A write this device cannot seal is refused like one the server refused,
  // so the outbox moves past it instead of retrying it forever.
  private async seal(collection: "pages" | "calendar_events", id: string, data: Record<string, unknown>) {
    try {
      return await this.keys.seal(CORE, collection, id, data);
    } catch (e) {
      if (e instanceof Superseded) throw e;
      throw new ApiError(403, `Not saved. ${keyProblem(collection, e)}`, { locked: true });
    }
  }

  // Why this device cannot save `collection` right now, or null when it can
  // (or the collection is not encrypted). Checked before a form closes, so
  // the person keeps what they typed instead of the write being refused
  // after the fact.
  async blocked(collection: "pages" | "calendar_events"): Promise<string | null> {
    let problem: string | null = null;
    try {
      if (await this.encrypts(collection)) {
        try {
          await this.keys.seal(CORE, collection, crypto.randomUUID(), {});
        } catch (e) {
          if (e instanceof Superseded) throw e;
          problem = keyProblem(collection, e);
        }
      }
    } catch (e) {
      if (e instanceof Superseded) throw e;
      problem = this.unloaded(collection, e);
    }
    this.lastBlocked.set(collection, problem);
    return problem;
  }

  // The keys could not load, as on a start with no network. A collection
  // this device saw encrypted, or a workspace whose encryption it has never
  // seen, is refused: a write queued now could be kept only in memory.
  private unloaded(collection: "pages" | "calendar_events", e: unknown): string | null {
    const keys = this.keys;
    const unknown = keys.stateUnknown;
    if (!unknown && !keys.encrypted(CORE, collection)) return null;
    if (!(e instanceof ApiError) || !e.unreachable) return keyProblem(collection, e);
    if (e.status !== 0) return SERVER_ERROR;
    return unknown ? NOT_SET_UP : OFFLINE[collection];
  }

  private lastBlocked = new Map<string, string | null>();

  // `blocked` without waiting, for a save that has to queue at once (a note
  // saved as the window closes): the keys already loaded, then the last
  // full check, which also catches an old key that only fails when used.
  blockedNow(collection: "pages" | "calendar_events"): string | null {
    const keys = this.keys;
    // Keys still loading: the write queues, and the snapshot holds it until they load.
    if (!keys.loaded) return this.lastBlocked.get(collection) ?? null;
    if (keys.encrypted(CORE, collection) && !keys.holds(CORE, collection)) return keyProblem(collection, new Error("no key"));
    return this.lastBlocked.get(collection) ?? null;
  }

  // Opens every sealed page and event in a response, in place. One this
  // device has no key for keeps its text null and gets `locked: true`.
  async open<T>(json: T): Promise<T> {
    const rows: Row[] = [];
    const plain: Row[] = [];
    const within: (Row & { sealed: Row })[] = [];
    collect(json, rows, plain, within);
    // In an encrypted workspace a plain page can only come from the server
    // itself, so its text is not shown as if a member wrote it.
    if (plain.length && (await this.encrypts("pages"))) {
      for (const row of plain) Object.assign(row, { title: "", body: null, locked: true });
    }
    if (within.length) {
      const opened = await Promise.all(within.map((row) => this.keys.ready()
        .then(() => this.keys.open({ id: row.sealed.id, extension_id: CORE, collection: "pages", created_at: "", updated_at: "", ciphertext: row.sealed.ciphertext, key_version: row.sealed.key_version }))
        .then((o) => o.data?.data ?? null, () => null)));
      within.forEach((row, i) => unfold(row, opened[i] as Row | null));
    }
    if (!rows.length) return json;
    for (const row of rows) if (collectionOf(row) === "calendar_events" && typeof row.id === "string") this.sealedEvent(row.id);
    await this.keys.ready();
    const records: StoredRecord[] = rows.map((r) => ({
      id: r.id, extension_id: CORE, collection: collectionOf(r)!, created_at: "", updated_at: "", ciphertext: r.ciphertext, key_version: r.key_version
    }));
    // One call for the lot; only when a key is missing, row by row.
    const opened = await this.keys.openAll(records).then((all) => all.map((o) => o.data ?? null),
      () => Promise.all(records.map((r) => this.keys.open(r).then((o) => o.data ?? null, () => null))));
    rows.forEach((row, i) => {
      const fields = records[i].collection === "pages" ? PAGE_FIELDS : EVENT_FIELDS;
      const data = opened[i];
      delete row.ciphertext;
      delete row.key_version;
      if (wrapsData(row)) {
        row.data = data?.data ?? null;
        if (!data) row.locked = true;
        return;
      }
      // A page sealed before titles were keeps its plain title until the
      // pages move to a new key.
      if (data) for (const f of fields) { if (typeof data[f] === "string") row[f] = data[f]; else row[f] ??= ""; }
      else {
        row.locked = true;
        // The rest of the app reads a page title as text; a locked one shows as untitled.
        if (records[i].collection === "pages") row.title ??= "";
      }
      if (records[i].collection === "calendar_events") row.record_refs = data && row.record_refs ? row.record_refs.split(",") : [];
    });
    return json;
  }

  // The body of a page write: title and body sealed together, with what the
  // server would have parsed from the body. The text is replaced as a
  // whole, so `current` gives whichever of the two `attrs` leaves out.
  // `tags` are the page's tags before the write, which the server keeps, as
  // it does with tags parsed from a plain body.
  async page(id: string, attrs: Row, current: { title?: string | null; body?: string | null } = {}, tags: string[] = []) {
    if (!PAGE_FIELDS.some((f) => f in attrs) || !(await this.encrypts("pages"))) return attrs;
    const { title: newTitle, body: newBody, ...rest } = attrs;
    const title = "title" in attrs ? newTitle : current.title;
    const body = "body" in attrs ? newBody : current.body;
    if (typeof body !== "string") throw new ApiError(403, NO_PAGE_KEY, { locked: true });
    // The half this write leaves out could not be opened, and would be
    // sealed blank. Not marked locked, so a typed body is kept as a
    // conflict copy.
    if ((current as Row).locked && !("title" in attrs && "body" in attrs)) throw new ApiError(403, UNREAD_PAGE);
    const sealed = await this.seal("pages", id, { title: typeof title === "string" ? title : "", body });
    const parsed = derivedFields(body);
    const listed = typeof rest.tag_names === "string" ? rest.tag_names.split(",").map((t: string) => t.trim()).filter(Boolean) : tags;
    return { ...rest, ...sealed, category: parsed.category, date: parsed.date, tag_names: [...new Set([...listed, ...parsed.tags])].join(",") };
  }

  // A whole note sealed for the accept of an agent's note write, with what
  // the server would have parsed from the body. Unlike `page`, it never
  // answers plain text: a device that cannot seal is refused.
  async note(id: string, title: string, body: string, tags: string[]) {
    const { ciphertext, key_version } = await this.seal("pages", id, { title, body });
    const parsed = derivedFields(body);
    return { id, ciphertext, key_version, category: parsed.category, date: parsed.date, tag_names: [...new Set([...tags, ...parsed.tags])] };
  }

  // The body of a suggestion decision's, note answer's or ink group's write.
  async wrapped(id: string, data: unknown, collection: "pages" | "calendar_events" = "pages") {
    return this.seal(collection, id, { data });
  }

  // The name of a note's version.
  async named(id: string, name: string) {
    return this.seal("pages", id, { name });
  }

  // The body of an event write. A sealed event's text is replaced as a
  // whole, so `attrs` must carry all of it when it carries any. `external`:
  // the event's text arrived plain from a connected calendar (see
  // Store.plainEvent), and stays plain.
  async event(id: string, attrs: Row, external = false) {
    if (external || !EVENT_FIELDS.some((f) => f in attrs) || !(await this.encrypts("calendar_events"))) return attrs;
    const rest = { ...attrs };
    const data: Record<string, string> = {};
    for (const f of EVENT_FIELDS) {
      const value = rest[f];
      data[f] = typeof value === "string" ? value : Array.isArray(value) ? value.join(",") : "";
      delete rest[f];
    }
    return { ...rest, ...(await this.seal("calendar_events", id, data)) };
  }
}
