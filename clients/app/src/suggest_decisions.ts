// What the person did with each suggestion on a note, kept on the server so
// a dismissed one stays dismissed on every device. One list per note, read
// once per session and added to as decisions are made.
import { createSignal, type Accessor, type Setter } from "solid-js";
import { isLocal, type Store } from "./store";
import type { PolicyKind } from "./suggest_policy";
import type { SuggestionDecision, SuggestionVerdict } from "./types";

// The server keeps this many per person and note.
const LIMIT = 200;

interface Entry { list: Accessor<SuggestionDecision[]>; set: Setter<SuggestionDecision[]> }
const notes = new Map<string, Entry>();

function entry(store: Store, pageId: string): Entry {
  const key = `${store.accountId ?? ""}/${pageId}`;
  let e = notes.get(key);
  if (e) return e;
  const [list, set] = createSignal<SuggestionDecision[]>([]);
  e = { list, set };
  notes.set(key, e);
  if (!isLocal(pageId)) {
    void store.api.suggestionDecisions(pageId).then((rows) => {
      // Ones made while the list was on its way are kept.
      const known = new Set(rows.map((r) => r.id));
      set((now) => [...now.filter((d) => !known.has(d.id)), ...rows].slice(0, LIMIT));
    }, () => { /* offline: this session's decisions only */ });
  }
  return e;
}

// The note's decisions, newest first.
export function noteDecisions(store: Store, pageId: string): Accessor<SuggestionDecision[]> {
  return entry(store, pageId).list;
}

export function recordDecision(store: Store, pageId: string, kind: PolicyKind | "check", decision: SuggestionVerdict, data: { key: string; text: string }) {
  const row: SuggestionDecision = { id: crypto.randomUUID(), kind, decision, data, created_at: new Date().toISOString() };
  const e = entry(store, pageId);
  e.set((now) => [row, ...now].slice(0, LIMIT));
  // A note not yet saved has no server id to file it under.
  const id = store.serverId(pageId);
  if (isLocal(id)) return;
  void store.api.createSuggestionDecision(id, row).catch(() => { /* kept for this session */ });
}

// Takes a decision back; a dismissed suggestion shows again.
export function forgetDecision(store: Store, pageId: string, id: string) {
  entry(store, pageId).set((now) => now.filter((d) => d.id !== id));
  const page = store.serverId(pageId);
  if (!isLocal(page)) void store.api.deleteSuggestionDecision(page, id).catch(() => { /* gone for this session */ });
}

// The keys of the note's dismissed suggestions.
export function dismissedKeys(list: SuggestionDecision[]): Set<string> {
  return new Set(list.filter((d) => d.decision === "dismissed" && d.data).map((d) => d.data!.key));
}
