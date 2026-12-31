import { createSignal } from "solid-js";
import { CORE, keysFor } from "./collection_keys";
import type { Store } from "./store";
import type { AiSettings } from "./types";
import { AUTONOMIES, POLICY_KINDS, RECENT, type Autonomy, type Counts, type PolicyKind } from "./suggest_policy";

// Bumped on each save, so open editors pick up a change made in Settings,
// in this tab or another.
const [saves, setSaves] = createSignal(0);
export const suggestionSaves = saves;
globalThis.window?.addEventListener("storage", ({ key }) => {
  // A null key: the storage was cleared.
  if (!key || [KEY, CHECKS_KEY, AI_KEY, NOTES_KEY].some((name) => key.startsWith(`${name}.`))) setSaves((n) => n + 1);
});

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

// "Point out mistakes", kept on this device for each person and workspace; on
// unless turned off. It only applies while "Check with AI" is on.
const CHECKS_KEY = "aquamarine.mistake-checks";

export function mistakeChecksOn(store: Store) {
  const person = personKey(store);
  try {
    const own = person && localStorage.getItem(`${CHECKS_KEY}.${person}`);
    // Builds before this kept one value for the workspace.
    return (own || localStorage.getItem(`${CHECKS_KEY}.${store.accountId ?? ""}`)) !== "off";
  } catch {
    return true;
  }
}

export function saveMistakeChecks(store: Store, on: boolean) {
  const person = personKey(store);
  if (!person) return;
  try { localStorage.setItem(`${CHECKS_KEY}.${person}`, on ? "on" : "off"); } catch { /* storage unavailable */ }
  setSaves((n) => n + 1);
}

// Whether the notes are sealed. Until the keys answer this counts as sealed,
// so nothing is underlined before it is known. Offline, Sealing.encrypts
// answers from what this device recorded.
export async function notesSealed(store: Store) {
  const sealing = store.api.sealing;
  if (sealing) return sealing.encrypts("pages").catch(() => true);
  const keys = keysFor(store);
  try { await keys.ready(); } catch { return true; }
  return keys.encrypted(CORE, "pages");
}

export async function suggestionsOn(store: Store) {
  const saved = savedSuggestions(store);
  return saved ? saved === "on" : !(await notesSealed(store));
}

function readKey<T>(key: string, fallback: T): T {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    return value && typeof value === "object" ? value as T : fallback;
  } catch {
    return fallback;
  }
}

function writeKey(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
}

const readJson = <T,>(name: string, store: Store, fallback: T) => readKey(`${name}.${store.accountId ?? ""}`, fallback);
const writeJson = (name: string, store: Store, value: unknown) => writeKey(`${name}.${store.accountId ?? ""}`, value);

// Whose agreement to sending text or audio counts: this person's, in this
// workspace. Another member who signs in on this device is asked too. Null
// until it is known who is signed in.
export function personKey(store: Store) {
  const user = store.personId();
  return user && store.accountId ? `${user}.${store.accountId}` : null;
}

type Consent = { value?: unknown; hosts?: unknown; terms?: unknown };

function readConsent(name: string, store: Store): Consent {
  const person = personKey(store);
  return person ? readKey<Consent>(`${name}.${person}`, {}) : {};
}

function writeConsent(name: string, store: Store, consent: Consent) {
  const person = personKey(store);
  if (person) writeKey(`${name}.${person}`, consent);
}

const hostList = ({ hosts }: Consent) => (Array.isArray(hosts) ? hosts.filter((h): h is string => typeof h === "string") : []);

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
  const { value } = readConsent(AI_KEY, store);
  if (value === "on" || value === "off") return value;
  // Builds before this kept one value for the workspace. Only its "off"
  // still counts.
  return readJson<Consent>(AI_KEY, store, {}).value === "off" ? "off" : null;
}

// The hosts named when the encrypted-workspace opt-in was given.
export function savedAiHosts(store: Store): string[] {
  return hostList(readConsent(AI_KEY, store));
}

export function saveAiSuggestions(store: Store, on: boolean, hosts: string[] = []) {
  writeConsent(AI_KEY, store, { value: on ? "on" : "off", hosts });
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
// titles, version 3 workflow names, version 4 pictures; a host agreed under an older one is
// asked again. The server accepts only the current one (runs.rs `ENTRY_TERMS`).
export const CAPTURE_TERMS = 4;

// The opt-in for the question about the people in an answer, apart from
// capture's, which covers more.
const PEOPLE_KEY = "aquamarine.people-ai";

export type AgreedUse = "entries" | "people";

// Bumped when a use's hosts change, in this tab or another.
const agreedSaves = { entries: createSignal(0), people: createSignal(0) };
export const agreedSave = (use: AgreedUse) => agreedSaves[use][0]();
const bumpAgreed = (use: AgreedUse) => agreedSaves[use][1]((n) => n + 1);
globalThis.window?.addEventListener("storage", ({ key }) => {
  if (!key || key.startsWith(`${CAPTURE_KEY}.`)) bumpAgreed("entries");
  if (!key || key.startsWith(`${PEOPLE_KEY}.`)) bumpAgreed("people");
});

export function agreedHosts(store: Store, use: AgreedUse): string[] {
  agreedSave(use);
  if (use === "people") return hostList(readConsent(PEOPLE_KEY, store));
  const saved = readConsent(CAPTURE_KEY, store);
  return saved.terms === CAPTURE_TERMS ? hostList(saved) : [];
}

// `agreed` false takes the host out, so that the next use asks again.
export function saveAgreedHost(store: Store, use: AgreedUse, host: string, agreed: boolean) {
  const others = agreedHosts(store, use).filter((h) => h !== host);
  const hosts = agreed ? [...others, host] : others;
  if (use === "people") writeConsent(PEOPLE_KEY, store, { hosts });
  else writeConsent(CAPTURE_KEY, store, { terms: CAPTURE_TERMS, hosts });
  bumpAgreed(use);
}

// What allowing entries sends, as the end of a sentence.
export function entriesSent(name: string, host: string) {
  const to = name === host ? host : `${name} (${host})`;
  return `what you write, the pictures you ask about, your folder and note titles, the names of your workflows, and the names of records you ask about are sent without encryption to the server and to ${to}. The server opens links you write, and the page text goes to ${name} too.`;
}

export function captureAiAgreed(store: Store, endpoint: AiEndpoint) {
  return agreedHosts(store, "entries").includes(endpoint.host);
}

export function saveCaptureAiHost(store: Store, endpoint: AiEndpoint) {
  saveAgreedHost(store, "entries", endpoint.host, true);
}

export function peopleAiAgreed(store: Store, endpoint: AiEndpoint) {
  return agreedHosts(store, "people").includes(endpoint.host);
}

export function savePeopleAiHost(store: Store, endpoint: AiEndpoint) {
  saveAgreedHost(store, "people", endpoint.host, true);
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

// The tiers per kind are the member's `suggest_tiers` preference. Builds
// before it kept them on the device under this key, which is moved into
// the preference once and removed.
const AUTONOMY_KEY = "aquamarine.suggest-autonomy";
const isTier = (value: unknown): value is Autonomy => AUTONOMIES.includes(value as Autonomy);

export function savedAutonomy(store: Store): Record<PolicyKind, Autonomy> {
  const old = store.me ? moveDeviceAutonomy(store) : readJson<Record<string, unknown>>(AUTONOMY_KEY, store, {});
  const saved = { ...((store.preferences.suggest_tiers ?? {}) as Record<string, unknown>), ...old };
  return Object.fromEntries(POLICY_KINDS.map((k) => [k, isTier(saved[k]) ? saved[k] : AUTONOMY_DEFAULT[k]])) as Record<PolicyKind, Autonomy>;
}

const AUTONOMY_DEFAULT: Record<PolicyKind, Autonomy> = { link: "suggest", task: "auto", event: "suggest", note: "suggest", person: "suggest", file: "auto" };

export function saveAutonomy(store: Store, kind: PolicyKind, value: Autonomy) {
  void store.updatePreferences({ suggest_tiers: { ...savedAutonomy(store), [kind]: value } });
  setSaves((n) => n + 1);
}

const moved = new Set<string>();
function moveDeviceAutonomy(store: Store): Record<string, unknown> {
  const account = store.accountId ?? "";
  if (moved.has(account)) return {};
  moved.add(account);
  const old = readJson<Record<string, unknown>>(AUTONOMY_KEY, store, {});
  try { localStorage.removeItem(`${AUTONOMY_KEY}.${account}`); } catch { /* storage unavailable */ }
  const kept = Object.fromEntries(Object.entries(old).filter(([k, v]) => (POLICY_KINDS as string[]).includes(k) && isTier(v)));
  if (Object.keys(kept).length) void store.updatePreferences({ suggest_tiers: { ...((store.preferences.suggest_tiers ?? {}) as object), ...kept } });
  return kept;
}

// The kind's tier one step down from Auto, after an Undo of something
// applied without asking. Any other tier stays.
export function dropAutonomy(store: Store, kind: PolicyKind) {
  if (savedAutonomy(store)[kind] === "auto") saveAutonomy(store, kind, "ask");
}

// "Do this without asking" is offered once per run of accepts: from the
// member's `trust_after`th accept in a row (0 never), while the kind is set
// to Suggest or Ask. The system never raises a tier itself.
const OFFERED_KEY = "aquamarine.trust-offered";

export function trustOffer(store: Store, kind: PolicyKind): boolean {
  const after = Number(store.preferences.trust_after ?? 10);
  const tier = savedAutonomy(store)[kind];
  if (!(after > 0) || (tier !== "suggest" && tier !== "ask")) return false;
  // A skip on another device ends the run there too.
  if ((suggestionCounts(store)[kind]?.streak ?? 0) < after) {
    markTrustOffered(store, kind, false);
    return false;
  }
  return !readJson<Record<string, boolean>>(OFFERED_KEY, store, {})[kind];
}

export function markTrustOffered(store: Store, kind: PolicyKind, offered = true) {
  const all = readJson<Record<string, boolean>>(OFFERED_KEY, store, {});
  if (!!all[kind] === offered) return;
  if (offered) all[kind] = true;
  else delete all[kind];
  writeJson(OFFERED_KEY, store, all);
}

// One note's suggestions, from its menu. "auto" follows Settings and keeps
// tasks and events quiet in a note that reads as study notes, a template or
// the like; "always" suggests them there too, never applied without asking.
export type NoteSuggestMode = "auto" | "always" | "off";
const NOTES_KEY = "aquamarine.suggest-notes";
// Older builds kept "Suggest anyway" here, apart from NOTES_KEY.
const ANYWAY_KEY = "aquamarine.suggest-anyway";

export function noteSuggestMode(store: Store, pageId: string | null): NoteSuggestMode {
  if (!pageId) return "auto";
  const value = readJson<Record<string, string>>(NOTES_KEY, store, {})[pageId];
  if (value === "off" || value === "always") return value;
  return readJson<Record<string, boolean>>(ANYWAY_KEY, store, {})[pageId] === true ? "always" : "auto";
}

export function saveNoteSuggestMode(store: Store, pageId: string, mode: NoteSuggestMode) {
  const all = readJson<Record<string, string>>(NOTES_KEY, store, {});
  if (mode === "auto") delete all[pageId];
  else all[pageId] = mode;
  writeJson(NOTES_KEY, store, all);
  const anyway = readJson<Record<string, boolean>>(ANYWAY_KEY, store, {});
  if (pageId in anyway) {
    delete anyway[pageId];
    writeJson(ANYWAY_KEY, store, anyway);
  }
  setSaves((n) => n + 1);
}

// The person's choice for `kind` in one note.
export function autonomyIn(store: Store, pageId: string | null): Record<PolicyKind, Autonomy> {
  const all = savedAutonomy(store);
  if (noteSuggestMode(store, pageId) !== "off") return all;
  return Object.fromEntries(POLICY_KINDS.map((k) => [k, "off"])) as Record<PolicyKind, Autonomy>;
}

const COUNTS_KEY = "aquamarine.suggest-counts";

export function suggestionCounts(store: Store): Partial<Record<PolicyKind | "check", Counts>> {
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
  const before = all[kind];
  const last = [...before?.last ?? []];
  const replaced = instead ? last.lastIndexOf(true) : -1;
  if (replaced >= 0) last.splice(replaced, 1);
  last.push(accepted);
  last.splice(0, last.length - RECENT);
  const taken = last.filter(Boolean).length;
  all[kind] = { ...before, accepted: taken, skipped: last.length - taken, streak: accepted ? (before?.streak ?? 0) + 1 : 0, last, ...(accepted && { accepted_at: new Date().toISOString() }) };
  writeJson(COUNTS_KEY, store, all);
  // A new run of accepts may be offered again.
  if (!accepted) markTrustOffered(store, kind, false);
}

// Counts a dismissal for the offer to turn its kind off (suggest_off.ts), or
// with `back` takes the last one back.
export function countDismissal(store: Store, kind: PolicyKind | "check", back = false) {
  const all = suggestionCounts(store);
  const was = all[kind]?.dismissed_at ?? [];
  all[kind] = { accepted: 0, skipped: 0, ...all[kind], dismissed_at: back ? was.slice(1) : [new Date().toISOString(), ...was].slice(0, 5) };
  writeJson(COUNTS_KEY, store, all);
}

// Takes back the last skip counted. `instead`: as it was counted with.
export function uncountSkip(store: Store, kind: PolicyKind, { instead = false } = {}) {
  const all = suggestionCounts(store);
  const last = [...all[kind]?.last ?? []];
  const at = last.lastIndexOf(false);
  if (at < 0) return;
  last.splice(at, 1, ...(instead ? [true] : []));
  const taken = last.filter(Boolean).length;
  all[kind] = { ...all[kind], accepted: taken, skipped: last.length - taken, streak: last.length - 1 - last.lastIndexOf(false), last };
  writeJson(COUNTS_KEY, store, all);
}
