// Model answers kept on the device by paragraph hash, so a note opened
// again shows what was found without asking the model again. Never used for
// an encrypted workspace: the answers quote the note's text.
import type { AiCheck, AiSuggestion } from "./types";
import { request } from "./idb";

// A paragraph's answer; `checks` is absent until it was checked for mistakes.
export interface Kept { items: AiSuggestion[]; checks?: AiCheck[] }

export interface AnswerStore {
  get(hashes: string[]): Promise<Map<string, Kept>>;
  put(answers: [string, Kept][]): void;
}

const DB = "aquamarine-ai-answers";
const STORE = "answers";
const MAX_AGE_MS = 30 * 86400000;
// The server's rules for whom to propose as a new person. Rules 1 proposed
// public figures too, and their answers have no number in the key.
export const PERSON_RULES = 2;

interface Row extends Kept { at: number }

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
  const key = (hash: string) => `${scope}|${PERSON_RULES}|${hash}`;
  const fresh = (row: Row | undefined): Kept | undefined => (row && Date.now() - row.at < MAX_AGE_MS ? { items: row.items, ...(row.checks ? { checks: row.checks } : {}) } : undefined);
  // The row kept under rules 1 stands in, without its new people.
  const pick = (row: Row | undefined, old: Row | undefined): Kept | undefined => {
    const before = row ? undefined : fresh(old);
    return before ? { ...before, items: before.items.filter((s) => s.kind !== "person" || !!s.same_as) } : fresh(row);
  };
  const oldKey = (hash: string) => `${scope}|${hash}`;
  if (typeof indexedDB === "undefined") {
    return {
      async get(hashes) {
        const out = new Map<string, Kept>();
        for (const h of hashes) { const kept = pick(memory.get(key(h)), memory.get(oldKey(h))); if (kept) out.set(h, kept); }
        return out;
      },
      put(answers) { for (const [h, kept] of answers) memory.set(key(h), { ...kept, at: Date.now() }); }
    };
  }
  return {
    async get(hashes) {
      const out = new Map<string, Kept>();
      try {
        const store = (await database()).transaction(STORE).objectStore(STORE);
        const read = (k: string) => request(store.get(k) as IDBRequest<Row | undefined>);
        const rows = await Promise.all(hashes.map((h) => Promise.all([read(key(h)), read(oldKey(h))])));
        rows.forEach(([row, old], i) => { const kept = pick(row, old); if (kept) out.set(hashes[i], kept); });
      } catch { /* asked of the model instead */ }
      return out;
    },
    put(answers) {
      void database().then((db) => {
        const store = db.transaction(STORE, "readwrite").objectStore(STORE);
        for (const [h, kept] of answers) store.put({ ...kept, at: Date.now() } satisfies Row, key(h));
      }).catch(() => { /* kept for this session only */ });
    }
  };
}
