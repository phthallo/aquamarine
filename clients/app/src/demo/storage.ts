// The demo shares its origin with the real web app, so it keeps nothing in
// localStorage: the real app's record cache can fill the origin's few
// megabytes, and its boot script clears localStorage when its token
// changes. The demo's workspace and the app's copy of it live in memory,
// kept in an IndexedDB database of the demo's own. Without IndexedDB, or
// when it cannot be opened, they last for the tab.
import { request } from "../idb";

// Where keys from before the demo kept its own database start.
export const DEMO_PREFIX = "aquamarine_demo:";
const DB = "aquamarine_demo";
const STORE = "kept";

// What the kept storage is read from and written to.
export interface Backing {
  load(): Promise<[string, string][]>;
  // `null` deletes the key.
  write(changes: [string, string | null][]): Promise<void>;
}

export interface DemoStorage extends Storage {
  // Resolves once every change made so far is written.
  written(): Promise<void>;
}

function indexedDbBacking(): Backing | null {
  if (typeof indexedDB === "undefined") return null;
  let opened: Promise<IDBDatabase> | null = null;
  const database = () => {
    if (!opened) {
      const open = indexedDB.open(DB, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      opened = request(open);
      opened.catch(() => { opened = null; });
    }
    return opened;
  };
  return {
    async load() {
      const store = (await database()).transaction(STORE, "readonly").objectStore(STORE);
      const [keys, values] = await Promise.all([request(store.getAllKeys()), request(store.getAll())]);
      return keys.map((k, i): [string, string] => [String(k), String(values[i])]);
    },
    async write(changes) {
      const tx = (await database()).transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      for (const [key, value] of changes) {
        if (value == null) store.delete(key);
        else store.put(value, key);
      }
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("demo storage write failed"));
      });
    }
  };
}

// The demo's storage, read in full before the app starts. Keys an earlier
// demo left in localStorage are deleted, not read: that workspace is gone.
export async function openDemoStorage(backing: Backing | null = indexedDbBacking(), legacy: Storage | null = typeof localStorage === "undefined" ? null : localStorage): Promise<DemoStorage> {
  if (legacy) {
    const old: string[] = [];
    for (let i = 0; i < legacy.length; i++) {
      const key = legacy.key(i);
      if (key?.startsWith(DEMO_PREFIX)) old.push(key);
    }
    for (const key of old) legacy.removeItem(key);
  }
  const map = new Map<string, string>();
  let kept = backing;
  if (kept) {
    try { for (const [k, v] of await kept.load()) map.set(k, v); } catch { kept = null; }
  }
  const pending = new Map<string, string | null>();
  let chain = Promise.resolve();
  let scheduled = false;
  const change = (key: string, value: string | null) => {
    if (!kept) return;
    pending.set(key, value);
    if (scheduled) return;
    scheduled = true;
    const to = kept;
    chain = chain.then(async () => {
      scheduled = false;
      const changes = [...pending];
      pending.clear();
      await to.write(changes).catch(() => { /* this tab keeps its copy */ });
    });
  };
  return {
    get length() { return map.size; },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, String(value)); change(key, String(value)); },
    removeItem: (key: string) => { if (map.delete(key)) change(key, null); },
    clear: () => { for (const key of [...map.keys()]) { map.delete(key); change(key, null); } },
    written: () => chain
  };
}

// This tab's own storage, under the demo's prefix in sessionStorage, which
// the real app never reads or clears; in memory once sessionStorage
// refuses a write.
export function prefixedStorage(base: Storage, prefix = DEMO_PREFIX): Storage {
  const fallback = new Map<string, string>();
  const own = () => {
    const keys = new Set(fallback.keys());
    for (let i = 0; i < base.length; i++) {
      const key = base.key(i);
      if (key?.startsWith(prefix)) keys.add(key.slice(prefix.length));
    }
    return [...keys];
  };
  return {
    get length() { return own().length; },
    key: (index: number) => own()[index] ?? null,
    getItem: (key: string) => fallback.get(key) ?? base.getItem(prefix + key),
    setItem: (key: string, value: string) => {
      try { base.setItem(prefix + key, value); fallback.delete(key); } catch { fallback.set(key, value); }
    },
    removeItem: (key: string) => { fallback.delete(key); base.removeItem(prefix + key); },
    clear: () => { for (const key of own()) { fallback.delete(key); base.removeItem(prefix + key); } }
  };
}
