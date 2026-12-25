import { createSignal, untrack } from "solid-js";

// Words from notes that this device keeps by workspace, in local storage
// under `<name>.<workspace>`. Once the workspace's notes are encrypted they
// are in memory only, so they last until the window closes. The names are
// listed here because this file loads on start, signed out too, and the
// code that uses them may load later.
const NAMES = ["aquamarine.ask-later", "aquamarine.suggest-accepted"] as const;
type Name = (typeof NAMES)[number];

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
  if (!taken) return;
  const now = held.get(key);
  if (Array.isArray(taken) && Array.isArray(now)) {
    const known = new Set(now.map((v) => JSON.stringify(v)));
    held.set(key, [...taken.filter((v) => !known.has(JSON.stringify(v))), ...now]);
  } else held.set(key, now ? { ...taken, ...now } : taken);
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

// Moves a workspace's words from storage to memory: its notes are encrypted.
export function unstoreWords(account: string) {
  unstoreNames(account);
  forgetRemembered(account);
}

function unstoreNames(account: string) {
  for (const name of NAMES) {
    const key = `${name}.${account}`;
    try {
      hold(key, parsed(localStorage.getItem(key)));
      localStorage.removeItem(key);
    } catch { /* storage unavailable */ }
  }
}
function unstoreRecorded() {
  recordedSealed().forEach(unstoreNames);
  forgetRemembered();
}
try { localStorage.removeItem(OLD_REMEMBERED); } catch { /* storage unavailable */ }
unstoreRecorded();

// Another window recorded the encryption, took the words out of storage, or
// wrote them back before it knew.
globalThis.window?.addEventListener("storage", ({ key, oldValue, newValue }) => {
  if (key === PINNED) return unstoreRecorded();
  if (key === REMEMBERED) return forgetRemembered();
  if (!key || !NAMES.some((name) => key.startsWith(`${name}.`))) return;
  if (newValue == null) hold(key, parsed(oldValue));
  else unstoreRecorded();
  setReturned((n) => n + 1);
});

// The two parts never repeat each other, except that a page's accepted
// suggestions in memory replace the stored ones.
export function noteWords(name: Name, account: string): { stored: object | null; memory: object | null } {
  returned();
  const key = `${name}.${account}`;
  // Its storage event may not have arrived yet.
  if (recordedSealed().includes(account)) unstoreNames(account);
  let stored: object | null = null;
  try { stored = parsed(localStorage.getItem(key)); } catch { /* storage unavailable */ }
  return { stored, memory: held.get(key) ?? null };
}

export function storeWords(name: Name, account: string, value: object) {
  try { localStorage.setItem(`${name}.${account}`, JSON.stringify(value)); } catch { /* storage unavailable */ }
}

export function holdWords(name: Name, account: string, value: object | null) {
  if (value) held.set(`${name}.${account}`, value);
  else held.delete(`${name}.${account}`);
}
