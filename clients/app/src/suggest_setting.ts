import { createSignal } from "solid-js";
import { CORE, keysFor } from "./collection_keys";
import type { Store } from "./store";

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
