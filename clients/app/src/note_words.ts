import { createSignal, untrack } from "solid-js";

// Words from notes that this device keeps by workspace, in local storage
// under `<name>.<workspace>`. Once the workspace's notes are encrypted they
// are in memory only, so they last until the window closes. The names are
// listed here because this file loads on start, signed out too, and the
// code that uses them may load later.
const NAMES = ["aquamarine.ask-later", "aquamarine.suggest-accepted", "people-proposals"] as const;
// The last searches and the questions Ask could not answer (searches.ts),
// newest first, under `<start><server>|<workspace>`.
const TYPED = ["aquamarine.searches:", "aquamarine.unanswered:"] as const;
const isTyped = (key: string) => TYPED.some((start) => key.startsWith(start));
type Name = (typeof NAMES)[number] | `${(typeof TYPED)[number]}${string}|`;
const keyOf = (name: Name, account: string) => (isTyped(name) ? `${name}${account}` : `${name}.${account}`);

// The values remembered for lines (line_values/ai_values.ts), of every
// workspace in one object. Its keys are JSON: [workspace, preset, prompt,
// the line's words]. An encrypted workspace has none, in memory either.
const REMEMBERED = "aquamarine.remembered-line-values";
// An earlier build's, with no workspace in its keys.
const OLD_REMEMBERED = "aquamarine.remembered-values";
const [remembered, setRemembered] = createSignal<Record<string, unknown>>({});
export { remembered };

// Each workspace's encrypted collections, with their newest key version.
export const PINNED = "encrypted_collections";
export const PAGES = "aquamarine|pages";

const held = new Map<string, object>();
const [returned, setReturned] = createSignal(0);

function parsed(text: string | null): object | null {
  try {
    const value = JSON.parse(text ?? "null");
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function storedKeys(): string[] {
  try {
    return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? "");
  } catch {
    return [];
  }
}

function recordedSealed(): string[] {
  try {
    return Object.entries(parsed(localStorage.getItem(PINNED)) ?? {}).flatMap(([account, pins]) => (PAGES in Object(pins) ? [account] : []));
  } catch {
    return [];
  }
}

// Adds what storage held to what memory has. Two windows can both take the
// same rows out.
function hold(key: string, taken: object | null) {
  if (taken) held.set(key, withHeld(key, taken));
}
function withHeld(key: string, taken: object | null) {
  const now = held.get(key);
  if (Array.isArray(taken) && Array.isArray(now)) {
    const known = new Set(now.map((v) => JSON.stringify(v)));
    const older = taken.filter((v) => !known.has(JSON.stringify(v)));
    return isTyped(key) ? [...now, ...older] : [...older, ...now];
  }
  return taken && now ? { ...taken, ...now } : taken ?? now!;
}

function withoutSealed(values: object, sealed: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([key]) => {
    try {
      const at = JSON.parse(key);
      return Array.isArray(at) && typeof at[0] === "string" && !sealed.includes(at[0]);
    } catch {
      return false;
    }
  }));
}

export function storeRemembered(values: object) {
  const kept = withoutSealed(values, recordedSealed());
  setRemembered(kept);
  try { localStorage.setItem(REMEMBERED, JSON.stringify(kept)); } catch { /* storage unavailable */ }
}

// Takes what storage has, without the values of encrypted workspaces.
export function forgetRemembered(...sealed: string[]) {
  sealed.push(...recordedSealed());
  let kept = withoutSealed(untrack(remembered), sealed);
  try {
    const text = localStorage.getItem(REMEMBERED);
    const values = parsed(text);
    kept = withoutSealed(Array.isArray(values) ? {} : values ?? {}, sealed);
    const next = JSON.stringify(kept);
    if (text != null && text !== next) localStorage.setItem(REMEMBERED, next);
  } catch { /* storage unavailable */ }
  if (JSON.stringify(kept) !== JSON.stringify(untrack(remembered))) setRemembered(kept);
}

// Run when the device key may be readable again, or the notes of a workspace
// are known to be plain: what stored_text.ts could not store or open yet.
export const retries = new Set<() => void>();
export const retryStored = () => retries.forEach((retry) => retry());

// Stores a workspace's searches, questions and answers about people that waited in
// memory: its notes are plain. Suggestions held for a note stay there.
export function storeHeld(account: string) {
  for (const key of held.keys()) {
    if (key !== keyOf("people-proposals", account) && !key.endsWith(`|${account}`)) continue;
    try {
      localStorage.setItem(key, JSON.stringify(withHeld(key, parsed(localStorage.getItem(key)))));
      held.delete(key);
      setReturned((n) => n + 1);
    } catch { /* storage unavailable */ }
  }
}

// Moves a workspace's words from storage to memory: its notes are encrypted.
export function unstoreWords(account: string) {
  unstoreNames(account);
  forgetRemembered(account);
  sealStored(account);
}

function unstore(key: string) {
  try {
    hold(key, parsed(localStorage.getItem(key)));
    localStorage.removeItem(key);
  } catch { /* storage unavailable */ }
}
function unstoreNames(account: string) {
  for (const name of NAMES) unstore(keyOf(name, account));
  for (const key of storedKeys()) if (isTyped(key) && key.endsWith(`|${account}`)) unstore(key);
}
function unstoreRecorded() {
  recordedSealed().forEach(unstoreNames);
  forgetRemembered();
  sealStored();
}
// What memory alone can't keep. Not loaded with the first screen.
function sealStored(...sealed: string[]) {
  sealed.push(...recordedSealed());
  if (sealed.length) void import("./stored_text").then((m) => m.sealStored(storedKeys(), sealed)).catch(() => {});
}
try {
  localStorage.removeItem(OLD_REMEMBERED);
  // An earlier build's index of what encrypted events and records link, with their titles.
  for (const key of storedKeys()) if (key.startsWith("link_index:")) localStorage.removeItem(key);
} catch { /* storage unavailable */ }
unstoreRecorded();

// Another window recorded the encryption, took the words out of storage, or
// wrote them back before it knew.
globalThis.window?.addEventListener("storage", ({ key, oldValue, newValue }) => {
  if (key === PINNED) return unstoreRecorded();
  if (key === REMEMBERED) return forgetRemembered();
  if (!key || ![...TYPED, ...NAMES.map((name) => `${name}.`)].some((start) => key.startsWith(start))) return;
  if (newValue == null) hold(key, parsed(oldValue));
  else unstoreRecorded();
  setReturned((n) => n + 1);
});

// The two parts never repeat each other, except that a page's accepted
// suggestions in memory replace the stored ones.
export function noteWords(name: Name, account: string): { stored: object | null; memory: object | null } {
  returned();
  const key = keyOf(name, account);
  // Its storage event may not have arrived yet.
  if (recordedSealed().includes(account)) unstore(key);
  let stored: object | null = null;
  try { stored = parsed(localStorage.getItem(key)); } catch { /* storage unavailable */ }
  return { stored, memory: held.get(key) ?? null };
}

export function storeWords(name: Name, account: string, value: object) {
  try { localStorage.setItem(keyOf(name, account), JSON.stringify(value)); } catch { /* storage unavailable */ }
}

export function holdWords(name: Name, account: string, value: object | null) {
  if (value) held.set(keyOf(name, account), value);
  else held.delete(keyOf(name, account));
}

// Takes rows off a list and adds `added`. Off the list is off storage at
// once, also before it is known whether the notes are encrypted; rows are
// added to storage only when `plain`. False when nothing changed.
export function changeRows<T>(name: Name, account: string, { stored, memory }: { stored: T[]; memory: T[] }, out: (row: T) => boolean, added: T[], plain: boolean, limit: number) {
  if (!added.length && ![...stored, ...memory].some(out)) return false;
  const left = stored.filter((row) => !out(row));
  const rest = [...memory.filter((row) => !out(row)), ...added].slice(-limit);
  if (plain) storeWords(name, account, [...left, ...rest].slice(-limit));
  else if (left.length < stored.length) storeWords(name, account, left);
  holdWords(name, account, plain ? null : rest);
  return true;
}
