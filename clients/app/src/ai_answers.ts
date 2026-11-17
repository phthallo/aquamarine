// Model answers kept on the device by paragraph hash, so a note opened
// again shows what was found without asking the model again. Never used for
// an encrypted workspace: the answers quote the note's text.
import type { AiSuggestion } from "./types";

export interface AnswerStore {
  get(hashes: string[]): Promise<Map<string, AiSuggestion[]>>;
  put(answers: [string, AiSuggestion[]][]): void;
}

const DB = "aquamarine-ai-answers";
const STORE = "answers";
const MAX_AGE_MS = 30 * 86400000;

interface Row { items: AiSuggestion[]; at: number }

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
    opened = request(open).then((db) => {
      void prune(db);
      return db;
    });
    opened.catch(() => { opened = null; });
  }
  return opened;
}

// Drops answers older than MAX_AGE_MS, once per session.
function prune(db: IDBDatabase) {
  const cursor = db.transaction(STORE, "readwrite").objectStore(STORE).openCursor();
  const cutoff = Date.now() - MAX_AGE_MS;
  cursor.onsuccess = () => {
    const c = cursor.result;
    if (!c) return;
    if ((c.value as Row).at < cutoff) c.delete();
    c.continue();
  };
}

// Without IndexedDB (tests, some webviews) the answers last for the session.
const memory = new Map<string, Row>();

// Deletes the scope's answers, as when its workspace becomes encrypted.
export function forgetAnswers(scope: string) {
  const prefix = `${scope}|`;
  for (const k of memory.keys()) if (k.startsWith(prefix)) memory.delete(k);
  if (typeof indexedDB === "undefined") return;
  void database().then((db) => {
    db.transaction(STORE, "readwrite").objectStore(STORE).delete(IDBKeyRange.bound(prefix, `${prefix}￿`));
  }).catch(() => { /* nothing kept to delete */ });
}

export function answerStore(scope: string): AnswerStore {
  const key = (hash: string) => `${scope}|${hash}`;
  const fresh = (row: Row | undefined) => (row && Date.now() - row.at < MAX_AGE_MS ? row.items : undefined);
  if (typeof indexedDB === "undefined") {
    return {
      async get(hashes) {
        const out = new Map<string, AiSuggestion[]>();
        for (const h of hashes) { const items = fresh(memory.get(key(h))); if (items) out.set(h, items); }
        return out;
      },
      put(answers) { for (const [h, items] of answers) memory.set(key(h), { items, at: Date.now() }); }
    };
  }
  return {
    async get(hashes) {
      const out = new Map<string, AiSuggestion[]>();
      try {
        const store = (await database()).transaction(STORE).objectStore(STORE);
        const rows = await Promise.all(hashes.map((h) => request(store.get(key(h)) as IDBRequest<Row | undefined>)));
        rows.forEach((row, i) => { const items = fresh(row); if (items) out.set(hashes[i], items); });
      } catch { /* asked of the model instead */ }
      return out;
    },
    put(answers) {
      void database().then((db) => {
        const store = db.transaction(STORE, "readwrite").objectStore(STORE);
        for (const [h, items] of answers) store.put({ items, at: Date.now() } satisfies Row, key(h));
      }).catch(() => { /* kept for this session only */ });
    }
  };
}
