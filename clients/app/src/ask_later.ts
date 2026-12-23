import { createSignal } from "solid-js";
import type { Store } from "./store";
import type { PolicyKind } from "./suggest_policy";
import type { SuggestionSubject } from "./types";
import { countSuggestion } from "./suggest_setting";
import { recordDecision } from "./suggest_decisions";
import { PERSON_RULES } from "./ai_answers";

// Suggestions of a kind set to Ask that were still unanswered when their
// note closed. Needs you lists them on this device until they are opened,
// answered in the note or dismissed. Where notes are encrypted they are
// kept in memory only, as their words are the note's. A person carries the
// rules they were proposed under.
export interface AskLater { key: string; pageId: string; kind: PolicyKind; label: string; text: string; about?: SuggestionSubject; rules?: number }

const KEY = "aquamarine.ask-later";
const LIMIT = 50;
const inMemory = new Map<string, AskLater[]>();
const [version, setVersion] = createSignal(0);

const storageKey = (store: Store) => `${KEY}.${store.accountId ?? ""}`;

// Without the people proposed under earlier rules. One already in People
// comes back from the note's kept answers when the note is opened.
export function askLater(store: Store): AskLater[] {
  version();
  const held = inMemory.get(store.accountId ?? "");
  if (held) return held;
  try {
    const list = JSON.parse(localStorage.getItem(storageKey(store)) ?? "[]");
    return Array.isArray(list) ? list.filter((a: AskLater) => a.kind !== "person" || a.rules === PERSON_RULES) : [];
  } catch {
    return [];
  }
}

function save(store: Store, list: AskLater[], sealed: boolean) {
  const kept = list.slice(-LIMIT);
  const account = store.accountId ?? "";
  if (sealed) inMemory.set(account, kept);
  else {
    inMemory.delete(account);
    try { localStorage.setItem(storageKey(store), JSON.stringify(kept)); } catch { /* storage unavailable */ }
  }
  setVersion((n) => n + 1);
  store.changed();
}

// The note's entries become `items`, what is unanswered as it closes.
export function keepAskLater(store: Store, pageId: string, items: Omit<AskLater, "pageId">[], sealed: boolean) {
  const list = askLater(store);
  const others = list.filter((a) => a.pageId !== pageId);
  if (!items.length && others.length === list.length) return;
  save(store, [...others, ...items.map((i) => ({ ...i, pageId, ...(i.kind === "person" ? { rules: PERSON_RULES } : {}) }))], sealed);
}

// Gone from the list once the note is open again: it shows there.
export function openAskLater(store: Store, pageId: string) {
  const list = askLater(store);
  if (!list.some((a) => a.pageId === pageId)) return;
  save(store, list.filter((a) => a.pageId !== pageId), inMemory.has(store.accountId ?? ""));
}

// Dismissed here stays dismissed in the note, on every device.
export function dismissAskLater(store: Store, item: AskLater) {
  save(store, askLater(store).filter((a) => !(a.pageId === item.pageId && a.key === item.key)), inMemory.has(store.accountId ?? ""));
  countSuggestion(store, item.kind, false);
  recordDecision(store, item.pageId, item.kind, "dismissed", { key: item.key, text: item.text.slice(0, 500), ...(item.about ? { about: item.about } : {}) });
}
