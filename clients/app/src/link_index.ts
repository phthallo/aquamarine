// What this device's encrypted events and records link, kept in storage so
// that finding links reads only the rows changed since the last look. The
// server cannot read these links; it lists each encrypted row's id and
// updated_at, and this device opens only the rows that are new or changed.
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

// `account`: the workspace it is kept for, in memory only.
interface Saved { account: string | null; sources: Record<string, Record<string, IndexEntry>> }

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
  private saved: Saved;
  private looks = new Map<string, Promise<void>>();

  constructor(store: Store) {
    this.store = store;
    this.saved = this.read();
  }

  // The index kept for the open workspace.
  private read(): Saved {
    const account = this.store.accountId;
    try {
      const raw = JSON.parse((account && this.store.read(this.store.copyKey("link_index"))) || "null") as Saved | null;
      if (raw?.sources && typeof raw.sources === "object") return { account, sources: raw.sources };
    } catch { /* an unreadable index is rebuilt */ }
    return { account, sources: {} };
  }

  private current() {
    if (this.saved.account === this.store.accountId) return this.saved;
    this.looks.clear();
    return (this.saved = this.read());
  }

  // The rows of `source` that link `ref`, once the index has caught up.
  async linking(source: IndexSource, ref: string): Promise<IndexEntry[]> {
    this.current();
    await this.update(source);
    return Object.values(this.current().sources[source.key] || {}).filter((e) => e.refs.includes(ref));
  }

  // The rows of every source that linked `ref` when the index last caught
  // up, read without asking the server or opening any row.
  known(ref: string): IndexEntry[] {
    return Object.values(this.current().sources).flatMap((rows) => Object.values(rows).filter((e) => e.refs.includes(ref)));
  }

  // Looks at the same source share one request while it runs.
  private update(source: IndexSource) {
    const running = this.looks.get(source.key);
    if (running) return running;
    const done = this.catchUp(source).finally(() => this.looks.delete(source.key));
    this.looks.set(source.key, done);
    return done;
  }

  // Lands in the index of the workspace it started in, even after a switch,
  // but not after a sign-out or into another person's session.
  private async catchUp(source: IndexSource) {
    const saved = this.saved;
    const token = this.store.token;
    const stamps = await source.api.get<{ id: string; updated_at: string }[]>(source.path, { stamps: "1" });
    const old = saved.sources[source.key] || {};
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
    saved.sources[source.key] = next;
    this.store.writeCopy("link_index", JSON.stringify({ sources: saved.sources }), saved.account);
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
