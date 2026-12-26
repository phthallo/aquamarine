import { createSignal, untrack } from "solid-js";
import type { Store } from "./store";
import { keysFor } from "./collection_keys";
import { holdWords, noteWords, storeWords } from "./note_words";

// The searches made on this device and the questions Ask could not answer,
// newest first, which Search offers before anything is typed. Kept per server
// and workspace, and never sent. Where notes are encrypted they are in memory
// only: they may be words of a note.

const LIMITS = { searches: 5, unanswered: 20 };
type List = keyof typeof LIMITS;
const [version, setVersion] = createSignal(0);
const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const same = (a: string) => (b: string) => a.toLowerCase() === b.toLowerCase();

const nameOf = (store: Store, list: List) => `aquamarine.${list}:${store.server}|` as const;
const texts = (list: object | null) => (Array.isArray(list) ? list.filter(isText) : []);
const latest = (list: List, rows: string[]) => rows.filter((s, i) => rows.findIndex(same(s)) === i).slice(0, LIMITS[list]);

function kept(store: Store, list: List): string[] {
  version();
  const { stored, memory } = noteWords(nameOf(store, list), store.accountId ?? "");
  return latest(list, [...texts(memory), ...texts(stored)]);
}

// Off the list is off storage at once, also before it is known whether the
// notes are encrypted; rows are added to storage only when they are not.
function keep(store: Store, list: List, change: (rows: string[]) => string[]) {
  const account = store.accountId;
  if (!account) return;
  const name = nameOf(store, list);
  const next = latest(list, change(untrack(() => kept(store, list))));
  if (keysFor(store).notesPlainIn(account)) {
    storeWords(name, account, next);
    holdWords(name, account, null);
  } else {
    const stored = texts(untrack(() => noteWords(name, account)).stored);
    const left = stored.filter((s) => next.some(same(s)));
    if (left.length < stored.length) storeWords(name, account, left);
    holdWords(name, account, next);
  }
  setVersion((v) => v + 1);
}

export function noteSearched(store: Store, query: string) {
  const q = query.trim();
  if (q) keep(store, "searches", (rows) => [q, ...rows]);
}

export const searchedRecently = (store: Store) => kept(store, "searches");

export const noteUnanswered = (store: Store, question: string) => keep(store, "unanswered", (rows) => [question, ...rows]);

export const unansweredQuestions = (store: Store) => kept(store, "unanswered");

// Answers what puts the question back where it was.
export function dropUnanswered(store: Store, question: string): () => void {
  const at = untrack(() => kept(store, "unanswered")).findIndex(same(question));
  if (at < 0) return () => {};
  keep(store, "unanswered", (rows) => rows.filter((q) => !same(question)(q)));
  return () => keep(store, "unanswered", (rows) => (rows.some(same(question)) ? rows : [...rows.slice(0, at), question, ...rows.slice(at)]));
}
