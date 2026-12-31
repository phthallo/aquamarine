// Writes not yet sent, per server, workspace and person, kept apart from
// the record cache: a full localStorage, or the web page clearing it for a
// new token, must not take them. IndexedDB where there is one; the given
// storage elsewhere (tests, webviews without it), and for the rest of a
// session in which IndexedDB could not be read.

import { committed, database, request } from "./idb";

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key?(index: number): string | null;
  readonly length?: number;
}

export interface OutboxDb {
  // In IndexedDB, which also has room for files (upload_queue.ts).
  indexed?: boolean;
  read(key: string): Promise<string | null>;
  // `text` null deletes. The keys in `gone` are deleted with the same write,
  // so a crash between the two cannot keep the same writes twice.
  write(key: string, text: string | null, gone?: string[]): Promise<void>;
  // Every key with a kept outbox.
  keys(): Promise<string[]>;
  // Keeps the newest outbox at once, for a page that ends before IndexedDB
  // answers. It replaces the one in IndexedDB until the next write.
  // Answers whether there was room.
  leave?(key: string, text: string | null): boolean;
}

const outboxes = database("aquamarine_outbox", "outboxes");
const PREFIX = "outbox:";

// A text in storage that starts with this holds every unsent write, so the
// text in IndexedDB is out of date and isn't joined with it.
const WHOLE = '{"whole":true,';
const whole = (text: string | null) => !!text?.startsWith(WHOLE);
const asWhole = (text: string | null) => WHOLE + (text ?? '{"outbox":[]}').slice(1);

// Joins an outbox kept in IndexedDB with one a session that could not read
// IndexedDB kept in storage. That session never saw the first, so its
// writes come after them.
function joined(first: string | null, second: string | null) {
  if (whole(second)) return second;
  if (first == null || second == null) return first ?? second;
  const parse = (text: string) => {
    try {
      return JSON.parse(text) as { saved_at?: number; outbox?: unknown[] } | null;
    } catch {
      return null;
    }
  };
  const a = parse(first);
  const b = parse(second);
  if (!a?.outbox) return second;
  if (!b?.outbox) return first;
  return JSON.stringify({ saved_at: Math.max(a.saved_at ?? 0, b.saved_at ?? 0), outbox: [...a.outbox, ...b.outbox] });
}

function indexedDbOutbox(storage: Storage): OutboxDb {
  const fallback = storageOutbox(storage);
  return {
    indexed: true,
    async read(key) {
      const kept = await outboxes.transaction("readonly", (store) => request(store.get(key) as IDBRequest<string | undefined>));
      return joined(kept ?? null, await fallback.read(key));
    },
    leave(key, text) {
      try {
        storage.setItem(PREFIX + key, asWhole(text));
        return true;
      } catch {
        return false;
      }
    },
    async write(key, text, gone = []) {
      const before = await fallback.read(key);
      await outboxes.transaction("readwrite", (store, tx) => {
        if (text == null) store.delete(key);
        else store.put(text, key);
        for (const k of gone) store.delete(k);
        return committed(tx);
      });
      // The text just written includes what storage held before the write, as
      // read() joins the two. If storage changed during the write, leave() put
      // a newer text there, so it stays.
      const now = await fallback.read(key);
      for (const k of now === before ? [key, ...gone] : gone) storage.removeItem(PREFIX + k);
    },
    async keys() {
      const kept = await outboxes.transaction("readonly", (store) => request(store.getAllKeys()));
      return [...new Set([...kept.map(String), ...(await fallback.keys())])];
    }
  };
}

export function storageOutbox(storage: Storage): OutboxDb {
  const name = (key: string) => `${PREFIX}${key}`;
  return {
    async read(key) { return storage.getItem(name(key)); },
    async write(key, text, gone = []) {
      // This text replaces one that held every write, so it holds them too.
      if (whole(storage.getItem(name(key)))) storage.setItem(name(key), asWhole(text));
      else if (text == null) storage.removeItem(name(key));
      else storage.setItem(name(key), text);
      for (const k of gone) storage.removeItem(name(k));
    },
    async keys() {
      const keys: string[] = [];
      for (let i = 0; i < (storage.length ?? 0); i++) {
        const key = storage.key?.(i);
        if (key?.startsWith(PREFIX)) keys.push(key.slice(PREFIX.length));
      }
      return keys;
    }
  };
}

export function outboxDb(storage: Storage): OutboxDb {
  return typeof indexedDB === "undefined" ? storageOutbox(storage) : indexedDbOutbox(storage);
}
