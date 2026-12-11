// What the person did with each suggestion on a note, kept on the server so
// a dismissed one stays dismissed on every device. One list per note, read
// once per session and added to as decisions are made.
import { createSignal, type Accessor, type Setter } from "solid-js";
import { ApiError } from "./api";
import { isLocal, type Store } from "./store";
import type { PolicyKind } from "./suggest_policy";
import type { SuggestionDecision, SuggestionVerdict } from "./types";

// The server keeps this many per person and note, and line values apart
// from the rest.
const LIMIT = 200;
const VALUE_LIMIT = 2000;

const capped = (list: SuggestionDecision[]) => {
  let values = 0;
  let others = 0;
  return list.filter((d) => (d.kind === "value" ? ++values <= VALUE_LIMIT : ++others <= LIMIT));
};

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
      set((now) => capped([...now.filter((d) => !known.has(d.id)), ...rows]));
    }, () => { /* offline: this session's decisions only */ });
  }
  return e;
}

// The note's decisions, newest first.
export function noteDecisions(store: Store, pageId: string): Accessor<SuggestionDecision[]> {
  return entry(store, pageId).list;
}

type Data = NonNullable<SuggestionDecision["data"]>;

export function recordDecision(store: Store, pageId: string, kind: PolicyKind | "check" | "value", decision: SuggestionVerdict, data: Data) {
  const e = entry(store, pageId);
  // A line keeps one value row, changed in place, so editing a value again
  // and again does not add rows.
  const kept = kind === "value" ? e.list().find((d) => d.kind === "value" && d.data?.key === data.key) : undefined;
  const row: SuggestionDecision = { id: kept?.id ?? crypto.randomUUID(), kind, decision, data, created_at: kept?.created_at ?? new Date().toISOString() };
  e.set((now) => capped([row, ...now.filter((d) => d.id !== row.id)]));
  // A note not yet saved has no server id to file it under.
  const id = store.serverId(pageId);
  if (isLocal(id)) return;
  // A kept row whose first save failed is not on the server yet.
  const saved = kept
    ? store.api.updateSuggestionDecision(id, row).catch((e) => {
      if (e instanceof ApiError && e.status === 404) return store.api.createSuggestionDecision(id, row);
      throw e;
    })
    : store.api.createSuggestionDecision(id, row);
  void saved.catch(() => { /* kept for this session */ });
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

// What was decided for each line's value, by its key: the newest row wins.
export interface DecidedValue { id: string; decision: SuggestionVerdict; number: number | null; unit: string | null; written: boolean }
export function decidedValues(list: SuggestionDecision[]): Map<string, DecidedValue> {
  const out = new Map<string, DecidedValue>();
  for (const d of list) {
    if (d.kind !== "value" || !d.data || out.has(d.data.key)) continue;
    const number = typeof d.data.number === "number" && Number.isFinite(d.data.number) ? d.data.number : null;
    out.set(d.data.key, { id: d.id, decision: d.decision, number, unit: typeof d.data.unit === "string" ? d.data.unit : null, written: d.data.written === true });
  }
  return out;
}
