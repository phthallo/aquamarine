import { createSignal } from "solid-js";
import { CORE, keysFor } from "./collection_keys";
import type { Store } from "./store";
import { POLICY_KINDS, type Autonomy, type Counts, type PolicyKind } from "./suggest_policy";

// Bumped on each save, so open editors pick up a change made in Settings.
const [saves, setSaves] = createSignal(0);
export const suggestionSaves = saves;

// "Suggestions while writing", kept on this device per workspace. Unset, it
// is on unless the workspace's notes are end-to-end encrypted.

const KEY = "aquamarine.note-suggestions";

function key(store: Store) { return `${KEY}.${store.accountId ?? ""}`; }

// "on", "off", or null when the person has not chosen.
export function savedSuggestions(store: Store): "on" | "off" | null {
  try {
    const value = localStorage.getItem(key(store));
    return value === "on" || value === "off" ? value : null;
  } catch {
    return null;
  }
}

export function saveSuggestions(store: Store, on: boolean) {
  try { localStorage.setItem(key(store), on ? "on" : "off"); } catch { /* storage unavailable */ }
  setSaves((n) => n + 1);
}

// Whether the notes are sealed. Until the keys answer this counts as sealed,
// so nothing is underlined before it is known.
export async function notesSealed(store: Store) {
  const keys = keysFor(store);
  try { await keys.ready(); } catch { return true; }
  return keys.encrypted(CORE, "pages");
}

export async function suggestionsOn(store: Store) {
  const saved = savedSuggestions(store);
  return saved ? saved === "on" : !(await notesSealed(store));
}

function readJson<T>(name: string, store: Store, fallback: T): T {
  try {
    const value = JSON.parse(localStorage.getItem(`${name}.${store.accountId ?? ""}`) ?? "null");
    return value && typeof value === "object" ? value as T : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(name: string, store: Store, value: unknown) {
  try { localStorage.setItem(`${name}.${store.accountId ?? ""}`, JSON.stringify(value)); } catch { /* storage unavailable */ }
}

// "Check with AI": changed paragraphs are sent to the person's model. Unset,
// it is on unless the notes are encrypted; there it needs its own opt-in,
// apart from the suggestions made on the device.
const AI_KEY = "aquamarine.ai-note-suggestions";

export function savedAiSuggestions(store: Store): "on" | "off" | null {
  const value = readJson<{ value?: string }>(AI_KEY, store, {}).value;
  return value === "on" || value === "off" ? value : null;
}

export function saveAiSuggestions(store: Store, on: boolean) {
  writeJson(AI_KEY, store, { value: on ? "on" : "off" });
  setSaves((n) => n + 1);
}

// Whether paragraphs may go to the model, and whether that needs the
// encrypted-workspace opt-in sent along.
export async function aiSuggestionsOn(store: Store): Promise<{ on: boolean; sealed: boolean }> {
  if (!store.aiEnabled) return { on: false, sealed: false };
  const sealed = await notesSealed(store);
  const saved = savedAiSuggestions(store);
  return { on: saved ? saved === "on" : !sealed, sealed };
}

const AUTONOMY_KEY = "aquamarine.suggest-autonomy";

export function savedAutonomy(store: Store): Record<PolicyKind, Autonomy> {
  const saved = readJson<Record<string, string>>(AUTONOMY_KEY, store, {});
  return Object.fromEntries(POLICY_KINDS.map((k) => [k, saved[k] === "off" || saved[k] === "auto" ? saved[k] : "suggest"])) as Record<PolicyKind, Autonomy>;
}

export function saveAutonomy(store: Store, kind: PolicyKind, value: Autonomy) {
  writeJson(AUTONOMY_KEY, store, { ...savedAutonomy(store), [kind]: value });
  setSaves((n) => n + 1);
}

// One note's override from its menu: "suggest" never applies anything
// without asking, "off" shows nothing in it.
export type NoteOverride = "suggest" | "off";
const NOTES_KEY = "aquamarine.suggest-notes";

export function noteOverride(store: Store, pageId: string | null): NoteOverride | null {
  if (!pageId) return null;
  const value = readJson<Record<string, string>>(NOTES_KEY, store, {})[pageId];
  return value === "suggest" || value === "off" ? value : null;
}

export function saveNoteOverride(store: Store, pageId: string, value: NoteOverride | null) {
  const all = readJson<Record<string, string>>(NOTES_KEY, store, {});
  if (value) all[pageId] = value;
  else delete all[pageId];
  writeJson(NOTES_KEY, store, all);
  setSaves((n) => n + 1);
}

// The person's choice for `kind` in one note.
export function autonomyIn(store: Store, pageId: string | null): Record<PolicyKind, Autonomy> {
  const all = savedAutonomy(store);
  const override = noteOverride(store, pageId);
  if (!override) return all;
  return Object.fromEntries(POLICY_KINDS.map((k) => [k, override === "off" ? "off" : all[k] === "off" ? "off" : "suggest"])) as Record<PolicyKind, Autonomy>;
}

const COUNTS_KEY = "aquamarine.suggest-counts";

export function suggestionCounts(store: Store): Partial<Record<PolicyKind, Counts>> {
  return readJson(COUNTS_KEY, store, {});
}

export function countSuggestion(store: Store, kind: PolicyKind, accepted: boolean) {
  const all = suggestionCounts(store);
  const c = all[kind] ?? { accepted: 0, skipped: 0 };
  all[kind] = accepted ? { ...c, accepted: c.accepted + 1 } : { ...c, skipped: c.skipped + 1 };
  writeJson(COUNTS_KEY, store, all);
}
