// Model answers kept on the device by paragraph hash, so a note opened
// again shows what was found without asking the model again. Never used for
// an encrypted workspace: the answers quote the note's text.
import type { AiCheck, AiSuggestion } from "./types";
import { database, request } from "./idb";

// A paragraph's answer; `checks` is absent until it was checked for mistakes.
export interface Kept { items: AiSuggestion[]; checks?: AiCheck[] }

export interface AnswerStore {
  // `since` (in ms) leaves out answers kept before it.
  get(hashes: string[], since?: number): Promise<Map<string, Kept>>;
  put(answers: [string, Kept][]): void;
}

const db = database("aquamarine-ai-answers", "answers");
const MAX_AGE_MS = 30 * 86400000;
// The server's rules for whom to propose as a new person. Rules 1 proposed
// public figures too, and their answers have no number in the key.
export const PERSON_RULES = 2;

interface Row extends Kept { at: number }

// Drops answers older than MAX_AGE_MS, once per session.
let pruned = false;
function prune() {
  if (pruned) return;
  pruned = true;
  void db.transaction("readwrite", async (store) => {
    const cursor = store.openCursor();
    const cutoff = Date.now() - MAX_AGE_MS;
    cursor.onsuccess = () => {
      const c = cursor.result;
      if (!c) return;
      if ((c.value as Row).at < cutoff) c.delete();
      c.continue();
    };
  }).catch(() => { pruned = false; });
}

// Without IndexedDB (tests, some webviews) the answers last for the session.
const memory = new Map<string, Row>();

// Deletes the scope's answers, as when its workspace becomes encrypted.
export function forgetAnswers(scope: string) {
  const prefix = `${scope}|`;
  for (const k of memory.keys()) if (k.startsWith(prefix)) memory.delete(k);
  if (typeof indexedDB === "undefined") return;
  void db.transaction("readwrite", (store) => request(store.delete(IDBKeyRange.bound(prefix, `${prefix}￿`)))).catch(() => { /* nothing kept to delete */ });
}

// `note`: a note without a date, whose answers are its own, since the same
// words in another one may mean another day.
export function answerStore(scope: string, note: string | null = null): AnswerStore {
  const sharedKey = (hash: string) => `${scope}|${PERSON_RULES}|${hash}`;
  const key = (hash: string) => (note ? `${sharedKey(hash)}|${note}` : sharedKey(hash));
  const fresh = (row: Row | undefined, since: number): Kept | undefined => (row && row.at >= since && Date.now() - row.at < MAX_AGE_MS ? { items: row.items, ...(row.checks ? { checks: row.checks } : {}) } : undefined);
  // The row kept under rules 1 stands in, without its new people.
  const pick = (row: Row | undefined, old: Row | undefined, since = 0): Kept | undefined => {
    const before = row ? undefined : fresh(old, since);
    return before ? { ...before, items: before.items.filter((s) => s.kind !== "person" || !!s.same_as) } : fresh(row, since);
  };
  const oldKey = (hash: string) => `${scope}|${hash}`;
  if (typeof indexedDB === "undefined") {
    return {
      async get(hashes, since) {
        const out = new Map<string, Kept>();
        for (const h of hashes) { const kept = pick(memory.get(key(h)) ?? memory.get(sharedKey(h)), memory.get(oldKey(h)), since); if (kept) out.set(h, kept); }
        return out;
      },
      put(answers) { for (const [h, kept] of answers) memory.set(key(h), { ...kept, at: Date.now() }); }
    };
  }
  return {
    async get(hashes, since) {
      const out = new Map<string, Kept>();
      prune();
      try {
        const rows = await db.transaction("readonly", (store) => {
          const read = (k: string) => request(store.get(k) as IDBRequest<Row | undefined>);
          return Promise.all(hashes.map((h) => Promise.all([read(key(h)), read(sharedKey(h)), read(oldKey(h))])));
        });
        rows.forEach(([own, shared, old], i) => { const kept = pick(own ?? shared, old, since); if (kept) out.set(hashes[i], kept); });
      } catch { /* asked of the model instead */ }
      return out;
    },
    put(answers) {
      void db.transaction("readwrite", async (store) => {
        for (const [h, kept] of answers) store.put({ ...kept, at: Date.now() } satisfies Row, key(h));
      }).catch(() => { /* kept for this session only */ });
    }
  };
}
