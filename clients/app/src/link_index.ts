// What this device's encrypted events and records link, so that finding
// links reads only the rows changed since the last look. In memory only: it
// holds their titles. The server cannot read these links; it lists each
// encrypted row's id and updated_at, and this device opens only the rows
// that are new or changed.
import { kept } from "./kept";
import type { Api } from "./api";
import type { Store } from "./store";
import type { CollectionKeys, StoredRecord } from "./collection_keys";

// One indexed row: the refs it links, and what a "Linked from" list shows.
export interface IndexEntry { at: string; refs: string[]; target: string; label: string }

// How to read one collection's encrypted rows and what each one links.
export interface IndexSource {
  key: string;
  api: Api;
  path: string;
  extensionId: string;
  collection: string;
  keys: CollectionKeys;
  entry(id: string, data: Record<string, unknown>): Omit<IndexEntry, "at"> | null;
}

const BATCH = 100;
const links = (e: IndexEntry, ref: string) => e.refs.some((r) => kept(r) === kept(ref));

type Sources = Record<string, Record<string, IndexEntry>>;

const INDEXES = new WeakMap<Store, LinkIndex>();

export function linkIndexFor(store: Store) {
  let index = INDEXES.get(store);
  if (!index) INDEXES.set(store, (index = new LinkIndex(store)));
  return index;
}

export function forgetLinkIndex(store: Store) {
  INDEXES.delete(store);
}

class LinkIndex {
  private store: Store;
  // By workspace, for a switch and back.
  private indexes = new Map<string | null, Sources>();
  private account: string | null = null;
  private looks = new Map<string, Promise<void>>();

  constructor(store: Store) {
    this.store = store;
  }

  private current(): Sources {
    const account = this.store.accountId;
    if (account !== this.account) this.looks.clear();
    this.account = account;
    let sources = this.indexes.get(account);
    if (!sources) this.indexes.set(account, (sources = {}));
    return sources;
  }

  // The rows of `source` that link `ref`, once the index has caught up.
  async linking(source: IndexSource, ref: string): Promise<IndexEntry[]> {
    await this.update(source);
    return Object.values(this.current()[source.key] || {}).filter((e) => links(e, ref));
  }

  // The rows of every source that linked `ref` when the index last caught
  // up, read without asking the server or opening any row.
  known(ref: string): IndexEntry[] {
    return Object.values(this.current()).flatMap((rows) => Object.values(rows).filter((e) => links(e, ref)));
  }

  // Looks at the same source share one request while it runs.
  private update(source: IndexSource) {
    const sources = this.current();
    const running = this.looks.get(source.key);
    if (running) return running;
    const done = this.catchUp(source, sources).finally(() => this.looks.delete(source.key));
    this.looks.set(source.key, done);
    return done;
  }

  // Lands in the index of the workspace it started in, even after a switch,
  // but not after a sign-out or into another person's session.
  private async catchUp(source: IndexSource, sources: Sources) {
    const token = this.store.token;
    const stamps = await source.api.get<{ id: string; updated_at: string }[]>(source.path, { stamps: "1" });
    const old = sources[source.key] || {};
    const next: Record<string, IndexEntry> = {};
    const stale: { id: string; updated_at: string }[] = [];
    for (const s of stamps) {
      if (old[s.id]?.at === s.updated_at) next[s.id] = old[s.id];
      else stale.push(s);
    }
    const at = new Map(stale.map((s) => [s.id, s.updated_at]));
    for (let i = 0; i < stale.length; i += BATCH) {
      const ids = stale.slice(i, i + BATCH).map((s) => s.id);
      const rows = (await source.api.get<StoredRecord[]>(source.path, { ids: ids.join(",") }))
        .map((r) => ({ ...r, extension_id: source.extensionId, collection: source.collection }));
      for (const row of await openEach(source.keys, rows)) {
        const entry = row.data && at.has(row.id) ? source.entry(row.id, row.data) : null;
        // A row this device cannot open yet is left out and tried next time.
        if (entry) next[row.id] = { ...entry, at: at.get(row.id)! };
      }
    }
    if (this.store.token !== token) return;
    sources[source.key] = next;
  }
}

// All rows opened together, or one by one when a key is missing for some.
async function openEach(keys: CollectionKeys, rows: StoredRecord[]): Promise<StoredRecord[]> {
  try { return await keys.openAll(rows); } catch {
    return (await Promise.all(rows.map((r) => keys.open(r).catch(() => null)))).filter((r): r is StoredRecord => !!r);
  }
}

// Every "<extension>/<id>" string in `value`, at most three levels down.
export function refsIn(value: unknown, depth = 0): string[] {
  if (typeof value === "string") return /^[a-z0-9][a-z0-9-]{1,63}\/[\w-]{1,64}$/.test(value) ? [value] : [];
  if (depth >= 3 || !value || typeof value !== "object") return [];
  return Object.values(value).flatMap((v) => refsIn(v, depth + 1));
}
