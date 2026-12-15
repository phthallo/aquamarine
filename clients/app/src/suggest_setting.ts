import { createSignal } from "solid-js";
import { CORE, keysFor } from "./collection_keys";
import type { Store } from "./store";
import type { AiSettings } from "./types";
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

// "Point out mistakes", kept on this device per workspace; on unless
// turned off. It only applies while "Check with AI" is on.
const CHECKS_KEY = "aquamarine.mistake-checks";

export function mistakeChecksOn(store: Store) {
  try { return localStorage.getItem(`${CHECKS_KEY}.${store.accountId ?? ""}`) !== "off"; } catch { return true; }
}

export function saveMistakeChecks(store: Store, on: boolean) {
  try { localStorage.setItem(`${CHECKS_KEY}.${store.accountId ?? ""}`, on ? "on" : "off"); } catch { /* storage unavailable */ }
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
// apart from the suggestions made on the device, given for the hosts it
// named.
const AI_KEY = "aquamarine.ai-note-suggestions";

export type AiEndpoint = { name: string; host: string };

const DECISION_URL: Record<AiSettings["decision_format"], string | null> = { system_one: "https://api.typesafe.ai", cloudflare: null };

function hostOf(url: string | null | undefined) {
  try { return url ? new URL(url).host : null; } catch { return null; }
}

// The provider the server picks for assistant runs.
export function providerEndpoint(s: AiSettings): AiEndpoint | null {
  const provider = s.providers.find((p) => p.selected) ?? s.providers[0];
  const model = hostOf(provider?.endpoint);
  return provider && model ? { name: provider.name, host: model } : null;
}

// Every endpoint that receives paragraph text: the provider the server
// picks, then the decision model when one is set.
export function aiEndpoints(s: AiSettings): AiEndpoint[] {
  const list: AiEndpoint[] = [];
  const provider = providerEndpoint(s);
  if (provider) list.push(provider);
  if (s.decision_key_set || s.decision_base_url) {
    const decision = hostOf(s.decision_base_url ?? DECISION_URL[s.decision_format]);
    if (decision) list.push({ name: "your decision model", host: decision });
  }
  return list;
}

export function endpointsSentence(list: AiEndpoint[], lead = "Paragraphs are sent to") {
  if (!list.length) return "";
  return `${lead} ${list.map((e, i) => `${i ? "to " : ""}${e.name} (${e.host})`).join(" and ")}.`;
}

export function savedAiSuggestions(store: Store): "on" | "off" | null {
  const value = readJson<{ value?: string }>(AI_KEY, store, {}).value;
  return value === "on" || value === "off" ? value : null;
}

// The hosts named when the encrypted-workspace opt-in was given.
export function savedAiHosts(store: Store): string[] {
  const hosts = readJson<{ hosts?: unknown }>(AI_KEY, store, {}).hosts;
  return Array.isArray(hosts) ? hosts.filter((h): h is string => typeof h === "string") : [];
}

export function saveAiSuggestions(store: Store, on: boolean, hosts: string[] = []) {
  writeJson(AI_KEY, store, { value: on ? "on" : "off", hosts });
  setSaves((n) => n + 1);
}

// Open editors check the opt-in again after an endpoint changes.
export function aiEndpointsChanged() {
  setSaves((n) => n + 1);
}

// Whether the opt-in covers every host that would now receive text.
export function hostsAgreed(store: Store, endpoints: AiEndpoint[]) {
  const agreed = savedAiHosts(store);
  return endpoints.every((e) => agreed.includes(e.host));
}

// The capture chat's own opt-in for an encrypted workspace: the provider
// hosts the person agreed to send journal text to.
const CAPTURE_KEY = "aquamarine.capture-ai";
// The wording the hosts were agreed under. Version 2 added folder and note
// titles; a host agreed under an older one is asked again.
const CAPTURE_TERMS = 2;

function captureHosts(store: Store): string[] {
  const saved = readJson<{ hosts?: unknown; terms?: unknown }>(CAPTURE_KEY, store, {});
  if (saved.terms !== CAPTURE_TERMS || !Array.isArray(saved.hosts)) return [];
  return saved.hosts.filter((h): h is string => typeof h === "string");
}

export function captureAiAgreed(store: Store, endpoint: AiEndpoint) {
  return captureHosts(store).includes(endpoint.host);
}

export function saveCaptureAiHost(store: Store, endpoint: AiEndpoint) {
  writeJson(CAPTURE_KEY, store, { terms: CAPTURE_TERMS, hosts: [...new Set([...captureHosts(store), endpoint.host])] });
}

// Where notes are encrypted, the labels of records asked about go to the
// AI only under the capture chat's opt-in. Null where notes aren't
// encrypted; `endpoint` is null when no AI host is set up.
export async function sealedAiHost(store: Store): Promise<{ endpoint: AiEndpoint | null } | null> {
  if (!(await notesSealed(store))) return null;
  try { return { endpoint: providerEndpoint(await store.api.aiSettings()) }; } catch { return { endpoint: null }; }
}

// The AI host, whether or not notes are encrypted.
export async function aiHost(store: Store): Promise<{ endpoint: AiEndpoint | null }> {
  try { return { endpoint: providerEndpoint(await store.api.aiSettings()) }; } catch { return { endpoint: null }; }
}

// Whether the record `ref` ("<extension>/<collection>/<id>") is in an
// end-to-end encrypted collection.
export function labelSealed(store: Store, ref: string) {
  const [ext, collection] = ref.split("/");
  return keysFor(store).encrypted(ext, collection);
}

// The labels that may go to the model: those of records in encrypted
// collections only under the capture opt-in for the AI host.
export async function allowedLabels(store: Store, labels: Record<string, string>) {
  try { await keysFor(store).ready(); } catch { return undefined; }
  const sealed = Object.keys(labels).filter((ref) => labelSealed(store, ref));
  if (!sealed.length) return labels;
  const { endpoint } = await aiHost(store);
  if (endpoint && captureAiAgreed(store, endpoint)) return labels;
  const kept = Object.entries(labels).filter(([ref]) => !sealed.includes(ref));
  return kept.length ? Object.fromEntries(kept) : undefined;
}

// Whether text read from a note, such as a canvas's cards, may go to the
// model: where notes are encrypted, only under the capture opt-in for the
// AI host.
export async function noteTextAllowed(store: Store) {
  if (!(await notesSealed(store))) return true;
  const { endpoint } = await aiHost(store);
  return !!endpoint && captureAiAgreed(store, endpoint);
}

// Whether paragraphs may go to the model, and whether that needs the
// encrypted-workspace opt-in sent along. An opt-in given before a host was
// added no longer counts, so Settings asks again.
export async function aiSuggestionsOn(store: Store): Promise<{ on: boolean; sealed: boolean }> {
  if (!store.aiEnabled) return { on: false, sealed: false };
  const sealed = await notesSealed(store);
  const saved = savedAiSuggestions(store);
  if (!sealed || saved !== "on") return { on: saved ? saved === "on" : !sealed, sealed };
  try {
    return { on: hostsAgreed(store, aiEndpoints(await store.api.aiSettings())), sealed };
  } catch {
    return { on: false, sealed };
  }
}

const AUTONOMY_KEY = "aquamarine.suggest-autonomy";

export function savedAutonomy(store: Store): Record<PolicyKind, Autonomy> {
  const saved = readJson<Record<string, string>>(AUTONOMY_KEY, store, {});
  return Object.fromEntries(POLICY_KINDS.map((k) => [k, saved[k] === "off" || saved[k] === "auto" || saved[k] === "suggest" ? saved[k] : AUTONOMY_DEFAULT[k]])) as Record<PolicyKind, Autonomy>;
}

const AUTONOMY_DEFAULT: Record<PolicyKind, Autonomy> = { link: "suggest", task: "auto", event: "suggest", note: "suggest", person: "suggest", file: "auto" };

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

// Notes where tasks and events are suggested although the note reads as
// study notes, code or a recipe ("Suggest anyway").
const CONTEXT_KEY = "aquamarine.suggest-anyway";

export function suggestAnyway(store: Store, pageId: string | null): boolean {
  return !!pageId && readJson<Record<string, boolean>>(CONTEXT_KEY, store, {})[pageId] === true;
}

export function saveSuggestAnyway(store: Store, pageId: string, on: boolean) {
  const all = readJson<Record<string, boolean>>(CONTEXT_KEY, store, {});
  if (on) all[pageId] = true;
  else delete all[pageId];
  writeJson(CONTEXT_KEY, store, all);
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

// The server's counts replace this device's once per session, so every
// device learns from what was taken and skipped on the others.
const synced = new Set<string>();
export function syncSuggestionCounts(store: Store) {
  const account = store.accountId ?? "";
  if (synced.has(account)) return;
  synced.add(account);
  void store.api.suggestionDecisionCounts().then((all) => {
    if (all && typeof all === "object" && !Array.isArray(all)) writeJson(COUNTS_KEY, store, all);
  }, () => synced.delete(account));
}

// `instead`: a skip that replaces an accept counted earlier.
export function countSuggestion(store: Store, kind: PolicyKind, accepted: boolean, { instead = false } = {}) {
  const all = suggestionCounts(store);
  const c = all[kind] ?? { accepted: 0, skipped: 0 };
  all[kind] = accepted ? { ...c, accepted: c.accepted + 1 } : { accepted: instead ? Math.max(0, c.accepted - 1) : c.accepted, skipped: c.skipped + 1 };
  writeJson(COUNTS_KEY, store, all);
}
