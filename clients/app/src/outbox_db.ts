// Writes not yet sent, per server, workspace and person, kept apart from
// the record cache: a full localStorage, or the web page clearing it for a
// new token, must not take them. IndexedDB where there is one; the given
// storage elsewhere (tests, webviews without it).

interface Storage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface OutboxDb {
  read(key: string): Promise<string | null>;
  // `text` null deletes.
  write(key: string, text: string | null): Promise<void>;
}

const DB = "aquamarine_outbox";
const STORE = "outboxes";

function request<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let opened: Promise<IDBDatabase> | null = null;
function database() {
  if (!opened) {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    opened = request(open);
    opened.catch(() => { opened = null; });
  }
  return opened;
}

function indexedDbOutbox(): OutboxDb {
  return {
    async read(key) {
      const db = await database();
      return (await request(db.transaction(STORE, "readonly").objectStore(STORE).get(key) as IDBRequest<string | undefined>)) ?? null;
    },
    async write(key, text) {
      const db = await database();
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      if (text == null) store.delete(key);
      else store.put(text, key);
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(tx.error);
      });
    }
  };
}

function storageOutbox(storage: Storage): OutboxDb {
  const name = (key: string) => `outbox:${key}`;
  return {
    async read(key) { return storage.getItem(name(key)); },
    async write(key, text) {
      if (text == null) storage.removeItem(name(key));
      else storage.setItem(name(key), text);
    }
  };
}

export function outboxDb(storage: Storage): OutboxDb {
  return typeof indexedDB === "undefined" ? storageOutbox(storage) : indexedDbOutbox();
}
