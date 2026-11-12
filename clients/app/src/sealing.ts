// End-to-end encrypted page bodies and calendar event text (see Sealed on
// the server). Pages and events arrive with `ciphertext` and `key_version`
// in place of their text; the Api opens them before anyone else sees them,
// and seals the text it sends while the workspace encrypts it.
import { ApiError } from "./api";
import { CORE, keysFor, type KeyOwner, type StoredRecord } from "./collection_keys";
import { derivedFields } from "./markdown";

export const PAGE_FIELDS = ["body"] as const;
// record_refs is a list in the API and joined with commas when sealed.
export const EVENT_FIELDS = ["title", "location", "meeting_url", "record_refs"] as const;

type Row = Record<string, any>;

// Which collection a sealed object from the API belongs to. Extension
// records carry `collection` and are opened by the extension host; calendar
// events carry `extension_id` too, so that cannot tell them apart.
function collectionOf(row: Row): "pages" | "calendar_events" | null {
  if (typeof row.ciphertext !== "string" || typeof row.key_version !== "number" || "collection" in row) return null;
  if ("starts_at" in row) return "calendar_events";
  if ("links" in row || "kind" in row) return "pages";
  return null;
}

function collect(value: unknown, out: Row[]) {
  if (Array.isArray(value)) for (const v of value) collect(v, out);
  else if (value && typeof value === "object") {
    const row = value as Row;
    if (collectionOf(row)) out.push(row);
    else for (const v of Object.values(row)) collect(v, out);
  }
}

export class Sealing {
  private owner: KeyOwner;

  constructor(owner: KeyOwner) { this.owner = owner; }

  private get keys() { return keysFor(this.owner); }

  // Waits for the workspace's encryption state on first use, so a write
  // made right after start-up is not sent as plain text.
  async encrypts(collection: "pages" | "calendar_events") {
    await this.keys.ready();
    return this.keys.encrypted(CORE, collection);
  }

  // After the server refused plain text: another device turned encryption on.
  reload() { return this.keys.ready(true); }

  // A write this device cannot seal is refused like one the server refused,
  // so the outbox moves past it instead of retrying it forever.
  private async seal(collection: "pages" | "calendar_events", id: string, data: Record<string, string>) {
    try {
      return await this.keys.seal(CORE, collection, id, data);
    } catch (e) {
      throw new ApiError(403, e instanceof Error ? e.message : String(e), { locked: true });
    }
  }

  // Opens every sealed page and event in a response, in place. One this
  // device has no key for keeps its text null and gets `locked: true`.
  async open<T>(json: T): Promise<T> {
    const rows: Row[] = [];
    collect(json, rows);
    if (!rows.length) return json;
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
      if (data) for (const f of fields) row[f] = typeof data[f] === "string" ? data[f] : "";
      else row.locked = true;
      if (records[i].collection === "calendar_events") row.record_refs = data && row.record_refs ? row.record_refs.split(",") : [];
    });
    return json;
  }

  // The body of a page write: `body` sealed, with what the server would
  // have parsed from it. `tags` are the page's tags before the write, which
  // the server keeps, as it does with tags parsed from a plain body.
  async page(id: string, attrs: Row, tags: string[] = []) {
    if (typeof attrs.body !== "string" || !(await this.encrypts("pages"))) return attrs;
    const { body, ...rest } = attrs;
    const sealed = await this.seal("pages", id, { body });
    const parsed = derivedFields(body);
    const listed = typeof rest.tag_names === "string" ? rest.tag_names.split(",").map((t: string) => t.trim()).filter(Boolean) : tags;
    return {
      ...rest, ...sealed, links: parsed.links, aliases: parsed.aliases, category: parsed.category, date: parsed.date,
      tag_names: [...new Set([...listed, ...parsed.tags])].join(",")
    };
  }

  // The body of an event write. A sealed event's text is replaced as a
  // whole, so `attrs` must carry all of it when it carries any.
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
