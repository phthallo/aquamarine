// Writes not yet sent, per server, workspace and person, kept apart from
// the record cache: a full localStorage, or the web page clearing it for a
// new token, must not take them. IndexedDB where there is one; the given
// storage elsewhere (tests, webviews without it), and for the rest of a
// session in which IndexedDB could not be read.

import { database, request } from "./idb";

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key?(index: number): string | null;
  readonly length?: number;
}

export interface OutboxDb {
  read(key: string): Promise<string | null>;
  // `text` null deletes. The keys in `gone` are deleted with the same write,
  // so a crash between the two cannot keep the same writes twice.
  write(key: string, text: string | null, gone?: string[]): Promise<void>;
  // Every key with a kept outbox.
  keys(): Promise<string[]>;
}

const outboxes = database("aquamarine_outbox", "outboxes");
const PREFIX = "outbox:";

// Joins an outbox kept in IndexedDB with one a session that could not read
// IndexedDB kept in storage. That session never saw the first, so its
// writes come after them.
function joined(first: string | null, second: string | null) {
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
    async read(key) {
      const kept = await outboxes.transaction("readonly", (store) => request(store.get(key) as IDBRequest<string | undefined>));
      return joined(kept ?? null, await fallback.read(key));
    },
    async write(key, text, gone = []) {
      await outboxes.transaction("readwrite", (store, tx) => {
        if (text == null) store.delete(key);
        else store.put(text, key);
        for (const k of gone) store.delete(k);
        return new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onerror = tx.onabort = () => reject(tx.error);
        });
      });
      // The text written holds what a fallback session kept, as read joined.
      await fallback.write(key, null, gone);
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
      if (text == null) storage.removeItem(name(key));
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
