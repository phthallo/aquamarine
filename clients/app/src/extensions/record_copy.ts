// This device's copy of the extension records it has read, per server and
// workspace, as the server sent them: sealed rows stay sealed. Writes still
// queued are applied to it at once, so a view shows them, and shows the
// records while the server cannot be reached. Kept in IndexedDB, apart from
// the snapshot's storage, which it would crowd; in the given storage where
// there is no IndexedDB (tests, webviews without it).

import type { StoredRecord } from "../collection_keys";
import { database, request } from "../idb";
import { mergedPairs } from "../kept";
import { COPY_FORGOTTEN, type CopyForgotten, type Store } from "../store";

interface Collection {
  // The copy holds the whole collection: a full list was read into it.
  full: boolean;
  rows: Record<string, StoredRecord>;
}
type Copy = Record<string, Collection>;

const PREFIX = "ext_records:";

interface Kept {
  read(key: string): Promise<string | null>;
  write(key: string, text: string): Promise<void>;
  // Deletes `key`, or every key when null.
  remove(key: string | null): Promise<void>;
}

function indexedDbKept(): Kept {
  const db = database("aquamarine_ext_records", "copies");
  return {
    async read(key) {
      return (await db.transaction("readonly", (store) => request(store.get(key) as IDBRequest<string | undefined>))) ?? null;
    },
    async write(key, text) {
      await db.transaction("readwrite", (store) => request(store.put(text, key)));
    },
    async remove(key) {
      await db.transaction("readwrite", (store) => request(key == null ? store.clear() : store.delete(key)));
    }
  };
}

function storageKept(store: Store): Kept {
  return {
    async read(key) { return store.read(`${PREFIX}${key}`); },
    async write(key, text) { store.write(`${PREFIX}${key}`, text); },
    async remove(key) {
      const storage = store.storage;
      const keys = Array.from({ length: storage.length ?? 0 }, (_, i) => storage.key?.(i)).filter((k): k is string => !!k?.startsWith(PREFIX));
      for (const k of keys) if (key == null || k === `${PREFIX}${key}`) storage.removeItem(k);
    }
  };
}

// Stores whose copy stays in their own storage, such as the demo's, which
// shares its origin, and so this database, with the real app.
const IN_STORAGE = new WeakSet<Store>();
export const keepCopyInStorage = (store: Store) => { IN_STORAGE.add(store); };

const byRecent = (a: StoredRecord, b: StoredRecord) => (b.updated_at || "").localeCompare(a.updated_at || "") || (b.id < a.id ? -1 : b.id > a.id ? 1 : 0);

export class RecordCopy {
  private key: string | null = null;
  private loading: Promise<Copy> | null = null;
  private saving: Promise<void> = Promise.resolve();
  private kept: Kept;
  // When each row was last taken, put or removed here, per collection, so a
  // list sent before that does not undo it.
  private touched = new Map<string, Map<string, number>>();
  private touches = 0;

  // The merges as each collection was last taken under. The server gives its
  // links by them, and that moves no record's `updated_at`.
  private merges = new Map<string, unknown>();
  private atStart = mergedPairs();

  constructor(private store: Store) {
    this.kept = typeof indexedDB === "undefined" || IN_STORAGE.has(store) ? storageKept(store) : indexedDbKept();
    // Leaving a workspace or signing out takes this copy with the snapshot.
    store.addEventListener(COPY_FORGOTTEN, (e) => {
      const gone = (e as CustomEvent<CopyForgotten>).detail;
      const key = gone ? `${gone.server}|${gone.account}` : null;
      if (key == null || key === this.key) this.loading = null;
      this.saving = this.saving.then(() => this.kept.remove(key)).catch((err) => console.warn("The offline copy of extension records could not be removed", err));
      store.textsKept = new Map();
      void import("../saved_offline").then((m) => m.forgetTexts(gone)).catch((err) => console.warn("The offline copy of saved pages could not be removed", err));
    });
  }

  // The open workspace's copy, read once per workspace.
  private collections(): Promise<Copy> {
    const key = this.store.server && this.store.accountId ? `${this.store.server}|${this.store.accountId}` : null;
    if (key !== this.key || !this.loading) {
      this.key = key;
      this.loading = (key ? this.kept.read(key) : Promise.resolve(null)).then((text) => {
        const copy = JSON.parse(text ?? "{}");
        return copy && typeof copy === "object" && !Array.isArray(copy) ? copy as Copy : {};
      }).catch(() => ({}));
    }
    return this.loading;
  }

  // Writes in the order they were made; a failed one leaves the copy in
  // memory for this session.
  private save(copy: Copy) {
    const key = this.key;
    if (!key) return;
    const text = JSON.stringify(copy);
    this.saving = this.saving.then(() => this.kept.write(key, text)).catch((e) => console.warn("The offline copy of extension records could not be saved", e));
  }

  private async collection(ext: string, name: string) {
    const copy = await this.collections();
    return { copy, c: (copy[`${ext}/${name}`] ??= { full: false, rows: {} }) };
  }

  // Whether a list of the collection was read into the copy.
  async knows(ext: string, name: string) { return !!(await this.collections())[`${ext}/${name}`]; }
  // Whether the copy holds every record of the collection.
  async whole(ext: string, name: string) { return !!(await this.collections())[`${ext}/${name}`]?.full; }

  // A mark to pass to `touchedSince`.
  now() { return this.touches; }
  touchedSince(ext: string, name: string, mark: number) {
    return new Set([...this.touched.get(`${ext}/${name}`) ?? []].filter(([, at]) => at > mark).map(([id]) => id));
  }
  private touch(ext: string, name: string, id: string) {
    const key = `${ext}/${name}`;
    if (!this.touched.has(key)) this.touched.set(key, new Map());
    this.touched.get(key)!.set(id, ++this.touches);
  }

  // Rows the server sent. `full`: every record of the collection, so any
  // other is gone. Rows in `waiting` keep the local version: a write to
  // them is still queued. True when the copy changed.
  async took(ext: string, name: string, rows: StoredRecord[], full: boolean, waiting: Set<string>) {
    const { copy, c } = await this.collection(ext, name);
    const next: Record<string, StoredRecord> = full ? Object.fromEntries(Object.entries(c.rows).filter(([id]) => waiting.has(id))) : { ...c.rows };
    // Most lists bring nothing new, and the copy is written whole.
    const key = `${this.key}|${ext}/${name}`;
    let changed = full !== c.full || (this.merges.get(key) ?? this.atStart) !== mergedPairs();
    this.merges.set(key, mergedPairs());
    for (const row of rows) {
      if (waiting.has(row.id)) continue;
      const old = c.rows[row.id];
      if (!old || !row.updated_at || old.updated_at !== row.updated_at || String(old.tags) !== String(row.tags)) changed = true;
      next[row.id] = row;
      this.touch(ext, name, row.id);
    }
    if (Object.keys(next).length !== Object.keys(c.rows).length) changed = true;
    c.rows = next;
    c.full ||= full;
    if (changed) this.save(copy);
    return changed;
  }

  async rows(ext: string, name: string) { return Object.values((await this.collection(ext, name)).c.rows).sort(byRecent); }
  async row(ext: string, name: string, id: string): Promise<StoredRecord | null> { return (await this.collections())[`${ext}/${name}`]?.rows[id] ?? null; }

  async put(ext: string, name: string, row: StoredRecord) {
    this.touch(ext, name, row.id);
    const { copy, c } = await this.collection(ext, name);
    c.rows[row.id] = row;
    this.save(copy);
  }

  async remove(ext: string, name: string, id: string) {
    this.touch(ext, name, id);
    const copy = await this.collections();
    const c = copy[`${ext}/${name}`];
    if (!c || !(id in c.rows)) return;
    delete c.rows[id];
    this.save(copy);
  }

  // The fields of a collection changed, but no record's time: its rows go,
  // but for those in `waiting`, whose write is still queued.
  async outdated(ext: string, name: string, waiting: Set<string>) {
    const copy = await this.collections();
    const c = copy[`${ext}/${name}`];
    if (!c) return;
    const kept = Object.entries(c.rows).filter(([id]) => waiting.has(id));
    if (kept.length) copy[`${ext}/${name}`] = { full: false, rows: Object.fromEntries(kept) };
    else delete copy[`${ext}/${name}`];
    this.save(copy);
  }

  // A refused write: the server's version is read again next time.
  async forget(ext: string, name: string, id: string) {
    const copy = await this.collections();
    const c = copy[`${ext}/${name}`];
    if (!c) return;
    delete c.rows[id];
    c.full = false;
    this.save(copy);
  }
}
