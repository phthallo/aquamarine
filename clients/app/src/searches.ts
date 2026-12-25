import { createSignal, untrack } from "solid-js";
import type { Store } from "./store";
import { keysFor } from "./collection_keys";
import { holdWords, noteWords, storeWords } from "./note_words";

// The searches made on this device, newest first, which Search offers before
// anything is typed. Kept per server and workspace, and never sent. Where
// notes are encrypted they are in memory only: they may be words of a note.

const SEARCHES = 5;
const [version, setVersion] = createSignal(0);
const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

export function noteSearched(store: Store, query: string) {
  const q = query.trim();
  if (!store.accountId || !q) return;
  const name = searchesOf(store);
  const { stored, memory } = untrack(() => noteWords(name, store.accountId!));
  if (keysFor(store).notesPlainIn(store.accountId)) {
    storeWords(name, store.accountId, latest([q], memory, stored));
    holdWords(name, store.accountId, null);
  } else holdWords(name, store.accountId, latest([q], memory));
  setVersion((v) => v + 1);
}

const searchesOf = (store: Store) => `aquamarine.searches:${store.server}|` as const;
const latest = (...lists: (object | null)[]) => lists.flatMap((list) => (Array.isArray(list) ? list.filter(isText) : []))
  .filter((s, i, all) => all.findIndex((other) => other.toLowerCase() === s.toLowerCase()) === i).slice(0, SEARCHES);

export function searchedRecently(store: Store): string[] {
  version();
  const { stored, memory } = noteWords(searchesOf(store), store.accountId ?? "");
  return latest(memory, stored);
}
