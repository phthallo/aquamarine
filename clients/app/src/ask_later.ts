import { createSignal } from "solid-js";
import type { Store } from "./store";
import { POLICY_KINDS, type PolicyKind } from "./suggest_policy";
import type { SuggestionSubject } from "./types";
import { countDismissal, countSuggestion } from "./suggest_setting";
import { keysFor } from "./collection_keys";
import { changeRows, noteWords } from "./note_words";
import { recordDecision } from "./suggest_decisions";
import { PERSON_RULES } from "./ai_answers";
import { addsWords, onlyDays } from "./subject_words";
import { cutLabel, quoteTitle } from "./format";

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
const [version, setVersion] = createSignal(0);

const WORDS_MAX = 80;
const unblanked = (text: string) => text.replace(/_{3,}/g, " ").replace(/\s+/g, " ").trim();

// What the item is called, or none when its words are only a day or a blank.
function wordsOf(a: AskItem) {
  // "April" may be a person, and "1984" or "Weekend" a note, but not "17
  // January". "17" is a task's date.
  const dated = (w: string) => /\D/.test(w) && /\d/.test(w) && onlyDays(w);
  const named = a.kind === "person" || a.about?.record?.includes("/") || (a.kind !== "task" && a.kind !== "event" && ![a.text, ...(a.about?.names ?? [])].some(dated));
  return [a.about?.title, a.about?.names?.[0], a.text].map((w) => unblanked(w ?? "")).find((w) => /[\p{L}\p{N}]/u.test(w) && (named || !onlyDays(w)));
}

// The item with its label, "Add task “Call the landlord”". Made again for
// each stored item: an earlier build kept labels such as "task · due ___".
function labelled<T extends AskItem>(a: T): (T & { label: string })[] {
  const words = wordsOf(a);
  if (!words) return [];
  const record = a.about?.record;
  const as = a.as ?? (record?.startsWith("#") ? "tag" : record ? "link" : a.kind);
  return [{ ...a, label: `${as === "link" ? "Link" : as === "tag" ? "Tag" : `Add ${as}`} ${quoteTitle(cutLabel(words, WORDS_MAX))}` }];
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
// server, and two tasks "on friday" share it, or a task and an event. A record
// goes by its id, as its name can change.
export function askKey({ pageId, key, kind, as, about }: Pick<AskLater, "pageId" | "key" | "kind" | "as" | "about">) {
  const what = about?.record ?? (about?.title ?? about?.names?.[0] ?? "").toLowerCase();
  return [pageId, key, kind, as ?? "", what, about?.day ?? "", about?.time ?? ""].join(":");
}

export const askTitle = (a: AskLater, note: string) => `${a.label} ${a.label.startsWith("Add ") ? "from" : "in"} ${note}`;

// The words as written, when they say more than the label did before its cut.
export const askDetail = (a: AskLater) => (addsWords(a.text, `${a.label} ${wordsOf(a)}`) ? unblanked(a.text) : "");

const listed = (list: object | null): AskLater[] => (Array.isArray(list) ? list.flatMap(stored) : []);

function parts(account: string) {
  version();
  const words = noteWords(KEY, account);
  return { stored: listed(words.stored), memory: listed(words.memory) };
}

// Without the people proposed under earlier rules. One already in People
// comes back from the note's kept answers when the note is opened.
export function askLater(store: Store): AskLater[] {
  const { stored, memory } = parts(store.accountId ?? "");
  return [...stored, ...memory].filter((a, i, all) => all.findIndex((b) => askKey(b) === askKey(a)) === i);
}

// Whether some of the list is in memory only, as where notes are encrypted.
export const onlyHere = (store: Store) => parts(store.accountId ?? "").memory.length > 0;

function change(store: Store, account: string, out: (a: AskLater) => boolean, added: AskLater[] = [], plain = false) {
  if (!changeRows(KEY, account, parts(account), out, added, plain, LIMIT)) return;
  setVersion((n) => n + 1);
  store.changed();
}

// The note's entries become `items`, what is unanswered as it closes.
// `account`: the note's workspace, which may no longer be the open one.
export function keepAskLater(store: Store, pageId: string, items: AskItem[], sealed: boolean, account = store.accountId ?? "") {
  // The AI and the device can propose one thing over the same words, and one
  // of them may lack the record, the day or the time. The one with more stays.
  const fields = ["record", "day", "time"] as const;
  const differ = (a: AskItem, b: AskItem) => fields.some((f) => a.about?.[f] && b.about?.[f] && a.about[f] !== b.about[f]);
  const known = (a: AskItem) => fields.filter((f) => a.about?.[f]).length;
  const all = items.flatMap(labelled);
  const words = (a: AskItem & { label: string }) => [a.label, a.text, wordsOf(a)].join("\n").toLowerCase();
  const kept: typeof all = [];
  for (const a of [...all].sort((x, y) => known(y) - known(x))) {
    if (!kept.some((b) => words(b) === words(a) && !differ(a, b))) kept.push(a);
  }
  const added = all.filter((a) => kept.includes(a)).map((i) => ({ ...i, pageId, ...(i.kind === "person" ? { rules: PERSON_RULES } : {}) }));
  // The caller's `sealed` may be from before the encryption.
  change(store, account, (a) => a.pageId === pageId, added, !sealed && keysFor(store).notesPlainIn(account));
}

// Gone from the list once the note is open again: it shows there.
export function openAskLater(store: Store, pageId: string, account = store.accountId ?? "") {
  change(store, account, (a) => a.pageId === pageId);
}

// Dismissed here stays dismissed in the note, on every device.
export function dismissAskLater(store: Store, item: AskLater) {
  change(store, store.accountId ?? "", (a) => askKey(a) === askKey(item));
  countSuggestion(store, item.kind, false);
  countDismissal(store, item.kind);
  recordDecision(store, item.pageId, item.kind, "dismissed", { key: item.key, text: item.text.slice(0, 500), ...(item.about ? { about: item.about } : {}) });
}
