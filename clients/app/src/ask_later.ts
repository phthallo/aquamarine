import { createSignal } from "solid-js";
import type { Store } from "./store";
import { POLICY_KINDS, type PolicyKind } from "./suggest_policy";
import type { SuggestionSubject } from "./types";
import { countSuggestion } from "./suggest_setting";
import { recordDecision } from "./suggest_decisions";
import { PERSON_RULES } from "./ai_answers";
import { addsWords, onlyDays } from "./suggest_subject";
import { cutLabel } from "./link_graph_layout";

// Suggestions of a kind set to Ask that were still unanswered when their
// note closed. Needs you lists them on this device until they are opened,
// answered in the note or dismissed. Where notes are encrypted they are
// kept in memory only, as their words are the note's. A person carries the
// rules they were proposed under. `as` is what the note's button does when
// that is not the suggestion's own kind: a person already in People is linked.
export interface AskLater { key: string; pageId: string; kind: PolicyKind; as?: PolicyKind; label: string; text: string; about?: SuggestionSubject; rules?: number }
export type AskItem = Omit<AskLater, "pageId" | "label" | "rules">;

const KEY = "aquamarine.ask-later";
const LIMIT = 50;
const inMemory = new Map<string, AskLater[]>();
const [version, setVersion] = createSignal(0);

const storageKey = (store: Store) => `${KEY}.${store.accountId ?? ""}`;

const WORDS_MAX = 80;
const unblanked = (text: string) => text.replace(/_{3,}/g, " ").replace(/\s+/g, " ").trim();

// What the item is called, or none when its words are only a day or a blank.
function wordsOf(a: AskItem) {
  // "April" may be a person, and "1984" a note. "17" is a task's date.
  const named = a.kind === "person" || a.about?.record?.includes("/");
  const numbered = a.kind !== "task" && a.kind !== "event";
  return [a.about?.title, a.about?.names?.[0], a.text].map((w) => unblanked(w ?? "")).find((w) => /[\p{L}\p{N}]/u.test(w) && (named || (numbered && /^\d+$/.test(w)) || !onlyDays(w)));
}

// The item with its label, "Add task “Call the landlord”". Made again for
// each stored item: an earlier build kept labels such as "task · due ___".
function labelled<T extends AskItem>(a: T): (T & { label: string })[] {
  const words = wordsOf(a);
  if (!words) return [];
  const record = a.about?.record;
  const as = a.as ?? (record?.startsWith("#") ? "tag" : record ? "link" : a.kind);
  return [{ ...a, label: `${as === "link" ? "Link" : as === "tag" ? "Tag" : `Add ${as}`} “${cutLabel(words, WORDS_MAX)}”` }];
}

function stored(a: AskLater): AskLater[] {
  try {
    const whole = [a.key, a.pageId, a.text].every((v) => typeof v === "string") && POLICY_KINDS.includes(a.kind);
    return whole && (a.kind !== "person" || a.rules === PERSON_RULES) ? labelled(a) : [];
  } catch {
    return [];
  }
}

// Tells rows apart. `key` can't: it is the key of the dismissal kept on the
// server, and two tasks "on friday" share it.
export const askKey = (a: Pick<AskLater, "pageId" | "key" | "about">) => `${a.pageId}:${a.key}:${a.about?.title ?? ""}`;

export const askTitle = (a: AskLater, note: string) => `${a.label} ${a.label.startsWith("Add ") ? "from" : "in"} ${note}`;

// The words as written, when they say more than the label did before its cut.
export const askDetail = (a: AskLater) => (addsWords(a.text, `${a.label} ${wordsOf(a)}`) ? unblanked(a.text) : "");

// Without the people proposed under earlier rules. One already in People
// comes back from the note's kept answers when the note is opened.
export function askLater(store: Store): AskLater[] {
  version();
  const held = inMemory.get(store.accountId ?? "");
  if (held) return held;
  try {
    const list = JSON.parse(localStorage.getItem(storageKey(store)) ?? "[]");
    return Array.isArray(list) ? list.flatMap(stored) : [];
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
export function keepAskLater(store: Store, pageId: string, items: AskItem[], sealed: boolean) {
  // The AI and the device can propose one thing over the same words.
  const kept = items.flatMap(labelled).filter((a, i, all) => all.findIndex((b) => b.label === a.label && b.text === a.text && wordsOf(b) === wordsOf(a)) === i);
  const list = askLater(store);
  const others = list.filter((a) => a.pageId !== pageId);
  if (!kept.length && others.length === list.length) return;
  save(store, [...others, ...kept.map((i) => ({ ...i, pageId, ...(i.kind === "person" ? { rules: PERSON_RULES } : {}) }))], sealed);
}

// Gone from the list once the note is open again: it shows there.
export function openAskLater(store: Store, pageId: string) {
  const list = askLater(store);
  if (!list.some((a) => a.pageId === pageId)) return;
  save(store, list.filter((a) => a.pageId !== pageId), inMemory.has(store.accountId ?? ""));
}

// Dismissed here stays dismissed in the note, on every device.
export function dismissAskLater(store: Store, item: AskLater) {
  save(store, askLater(store).filter((a) => askKey(a) !== askKey(item)), inMemory.has(store.accountId ?? ""));
  countSuggestion(store, item.kind, false);
  recordDecision(store, item.pageId, item.kind, "dismissed", { key: item.key, text: item.text.slice(0, 500), ...(item.about ? { about: item.about } : {}) });
}
