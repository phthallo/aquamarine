import { createEffect, createResource, createSignal, For, Suspense, on as whenChanged, Show, type JSX } from "solid-js";
import { lazy } from "../../lazy";
import type { Store } from "../../store";
import { useStore } from "../../solid";
import type { AiProvider, AiServer, AiSettings, AiWebSearch } from "../../types";
import { Button } from "~/ui/button";
import { Facts } from "~/ui/facts";
import { Chip } from "~/ui/chip";
import { Switch, SwitchControl, SwitchThumb } from "~/ui/switch";
import { AddRow, derived } from "~/ui/add-row";
import { attempt, errorText, notice } from "../../notify";
import { openExternal } from "../../platform";
import { confirm } from "../confirm";
import { keyLabel, keysOf } from "../../shortcuts";
import { COARSE, useMedia } from "~/ui/responsive";
import { Segmented, type SegmentOption } from "~/ui/segmented";
import { EmptyState } from "~/ui/empty-state";
import { AddForm, Field, FormActions, LoadState, MoreMenu, NEEDS_AI, Row, SwitchRow, undoAdd, useLoad } from "./row";
import { PrefRow, prefField } from "./prefs";
import { ConsentRows } from "./consent_rows";
import { aiEndpoints, aiEndpointsChanged, endpointsSentence, notesSealed, saveAiSuggestions, saveAutonomy, savedAiHosts, savedAiSuggestions, savedAutonomy, savedSuggestions, saveSuggestions, mistakeChecksOn, saveMistakeChecks, suggestionSaves, aiSuggestionsOn } from "../../suggest_setting";
import { POLICY_KINDS, type Autonomy, type PolicyKind } from "../../suggest_policy";
import { CHECKS_LABEL, KIND_LABEL } from "../../suggest_off";
import { saveSums, sumsOn } from "../../line_values/setting";
import { refreshNeeds } from "../../needs";
import { handwritingOn, saveHandwriting } from "../../ink/setting";
import { aboutCost, NOT_ALL_REPORTED } from "../../agents";
import { fitText } from "~/lib/fit_text";
import { longDay } from "../../long_day";
import { checkFields } from "~/ui/check_fields";

const FactsPart = lazy(() => import("../facts_part"));
const Corrections = lazy(() => import("./corrections"));

// The server refuses a longer About me.
const ABOUT_ME_LIMIT = 2000;

const SERVER_STATUS: Record<AiServer["status"], { label: string; tone: string }> = {
  ready: { label: "Ready", tone: "ok" },
  disabled: { label: "Off", tone: "" },
  needs_sign_in: { label: "Needs sign-in", tone: "warn" },
  error: { label: "Error", tone: "danger" }
};

// The user's own AI settings. Only this user sees them; keys and tokens are
// never sent back. Each tab that shows them reads them once.
function useAiSettings(store: Store) {
  return useLoad<AiSettings>(() => store.api.aiSettings());
}

// Open editors check the encrypted-notes opt-in again when a host that
// receives text is added or removed on this tab, and the phone's capture box
// names the provider it now sends to.
function WatchEndpoints(props: { store: Store; settings: AiSettings }) {
  createEffect(() => props.store.phone?.reads(props.settings));
  createEffect(whenChanged(() => aiEndpoints(props.settings).map((e) => e.host).join(" "), aiEndpointsChanged, { defer: true }));
  return null;
}

function Loading(props: { error: string | null; retry: () => void }) {
  return <div class="group"><LoadState error={props.error} retry={props.retry} /></div>;
}

// The AI tab: the switch, how it shows, what it does while writing, and
// past conversations.
export function AiSettingsPanel(props: { store: Store }) {
  const api = () => props.store.api;
  const { value: state, setValue: setState, error, load } = useAiSettings(props.store);

  // The switch moves at once and falls back to the saved value if the save fails.
  const [moving, setMoving] = createSignal<boolean | null>(null);
  async function toggle(on: boolean) {
    setMoving(on);
    if (await attempt(async () => setState(await api().updateAiSettings({ ai_enabled: on })))) {
      props.store.setAiEnabled(on);
      void refreshNeeds(props.store);
    }
    setMoving(null);
  }
  async function saveInstructions(text: string) {
    if (await attempt(async () => setState(await api().updateAiSettings({ ai_instructions: text })))) notice({ text: "Instructions saved" });
  }
  async function saveAboutMe(text: string) {
    if (await attempt(async () => setState(await api().updateAiSettings({ ai_about_me: text })))) notice({ text: "About me saved" });
  }
  const live = useStore(props.store);
  const touch = useMedia(COARSE);
  // Every reader finds the note by this title, in any case: notes made
  // before it was capitalised are titled "memory".
  async function openMemory() {
    await props.store.allNotes();
    const page = await props.store.memoryNote();
    location.hash = `#/page/${page.id}`;
  }

  return (
    <Show when={state()} fallback={<Loading error={error()} retry={load} />}>{(s) => (
      <>
        <div class="group">
          <Row label="Use AI" hint={touch() || !keysOf("ask") ? null : `${keyLabel(keysOf("ask")!)} opens the AI.`}>
            <Switch checked={moving() ?? s().ai_enabled} onChange={toggle}><SwitchControl size="sm" label="Use AI"><SwitchThumb /></SwitchControl></Switch>
          </Row>
          <Row label="Instructions" hint="Sent with every request." block>
            <textarea class="instructions" rows={4} aria-label="Instructions" value={s().ai_instructions} placeholder={s().ai_instructions_default} ref={(el) => queueMicrotask(() => fitText(el))}
              onInput={(e) => fitText(e.currentTarget)} onChange={(e) => saveInstructions(e.currentTarget.value)} />
          </Row>
          <Row label="About me" hint="Sent with every request, with the note “Memory”." block>
            <textarea class="instructions" rows={4} maxLength={ABOUT_ME_LIMIT} aria-label="About me" value={s().ai_about_me ?? ""} ref={(el) => queueMicrotask(() => fitText(el))}
              onInput={(e) => fitText(e.currentTarget)} onChange={(e) => saveAboutMe(e.currentTarget.value)} />
            <Button size="sm" variant="link" class="memory-link" onClick={openMemory}>{live().pageByTitle("Memory") ? "Open the Memory note" : "Make the Memory note"}</Button>
            <Suspense><FactsPart store={props.store} of="me" /></Suspense>
          </Row>
          <Suspense><Corrections store={props.store} /></Suspense>
          <NightlyLook store={props.store} enabled={s().ai_enabled} name="memory_tidy" requests={2} sends="Sends lines of your notes and facts from them to your model. "
            title="Sends lines of your Memory note and of your newer notes, and facts from your notes about you, people and projects, to your model, and suggests what to change." />
          <NightlyLook store={props.store} enabled={s().ai_enabled} name="note_conflicts"
            title="Sends lines of your notes that may contradict each other to your model, and suggests what to change. Also asks about old instructions that a newer note contradicts." />
          <NightlyLook store={props.store} enabled={s().ai_enabled} name="fact_look" estimate />
        </div>
        <AsksAbout store={props.store} enabled={s().ai_enabled} />
        <div class="group">
          <h2>While writing</h2>
          <p class="group-hint">Saved on this device.</p>
          <WritingSuggestions store={props.store} />
          <SwitchRow label="Work out sums" checked={sumsOn()} onChange={saveSums}
            title="Shows the answer after a line like 25*18+120, 5 km in mi or today + 10 days. Works without AI." />
          <SwitchRow label="Handwriting" checked={handwritingOn()} onChange={saveHandwriting}
            title="Write with a pen on notes in read mode and on a task's notes." />
          <AiWritingSuggestions store={props.store} enabled={s().ai_enabled} settings={s()} />
          <ConsentRows store={props.store} settings={s()} />
          <MistakeChecks store={props.store} enabled={s().ai_enabled} />
        </div>
        <SuggestionKinds store={props.store} enabled={s().ai_enabled} />
        <fieldset class="plain" disabled={!s().ai_enabled} title={s().ai_enabled ? undefined : NEEDS_AI}>
          <div class="group">
            <h2>Sending out</h2>
            <PrefRow store={props.store} name="ai_after_outside_send" />
            <PrefRow store={props.store} name="ai_after_sealed_send" />
          </div>
        </fieldset>
      </>
    )}</Show>
  );
}

export type ModelsPart = "models" | "web-search" | "mcp-servers";

// One list of the Models and tools tab: what the AI runs on and what it can
// reach.
export function ModelsPanel(props: { store: Store; part: ModelsPart }) {
  const { value: state, setValue: setState, error, load } = useAiSettings(props.store);
  return (
    <Show when={state()} fallback={<Loading error={error()} retry={load} />}>{(s) => (
      <>
        <WatchEndpoints store={props.store} settings={s()} />
        <Show when={props.part === "models"}>
          <Providers store={props.store} providers={s().providers} enabled={s().ai_enabled} onChange={(providers) => setState({ ...state()!, providers })} reload={load} />
          <div class="group">
            <h2>Workflow usage</h2>
            <PrefRow store={props.store} name="workflow_token_cap" />
            <PrefRow store={props.store} name="workflow_daily_runs"
              hint={`${prefField("workflow_daily_runs").hint} Today: ${usedToday(s().workflow_usage_today)}.`} />
            <PrefRow store={props.store} name="ai_price_input" />
            <PrefRow store={props.store} name="ai_price_output" />
          </div>
        </Show>
        <Show when={props.part === "web-search"}>
          <WebSearch store={props.store} search={s().web_search} enabled={s().ai_enabled} onChange={(web_search) => setState({ ...state()!, web_search })} />
        </Show>
        <Show when={props.part === "mcp-servers"}>
          <Servers store={props.store} servers={s().servers} enabled={s().ai_enabled}
            onChange={(servers) => setState({ ...state()!, servers })}
            replace={(x) => setState({ ...state()!, servers: state()!.servers.map((y) => (y.id === x.id ? x : y)) })}
            reload={load} />
        </Show>
      </>
    )}</Show>
  );
}

// The decision model, a subpage of Models and tools.
export function DecisionModelPanel(props: { store: Store }) {
  const { value: state, setValue: setState, error, load } = useAiSettings(props.store);
  return (
    <Show when={state()} fallback={<Loading error={error()} retry={load} />}>{(s) => (
      <>
        <WatchEndpoints store={props.store} settings={s()} />
        <DecisionModel store={props.store} settings={s()} enabled={s().ai_enabled} onChange={setState} />
      </>
    )}</Show>
  );
}

// Underlines in notes from this device's records; no model is called, so it
// does not follow "Use AI".
function WritingSuggestions(props: { store: Store }) {
  const [sealed, setSealed] = createSignal<boolean | null>(null);
  void notesSealed(props.store).then(setSealed);
  const saved = () => (suggestionSaves(), savedSuggestions(props.store));
  const on = () => (saved() ? saved() === "on" : sealed() === false);
  return (
    <SwitchRow label="Suggest names and dates" checked={on()} onChange={(next) => saveSuggestions(props.store, next)}
      title="Links them, or turns them into events and tasks. Works without AI."
      hint={sealed() ? "Off by default for encrypted notes." : null} />
  );
}

// Changed paragraphs sent to the model for tasks, events, notes, people and
// links. Encrypted notes need this turned on apart from the switch above.
// In an encrypted workspace turning it on names every host that receives
// text, and a host added later turns it off until the person agrees again.
function AiWritingSuggestions(props: { store: Store; enabled: boolean; settings: AiSettings }) {
  // Null until the keys have loaded. The switch shows off until then.
  const [sealed, setSealed] = createSignal<boolean | null>(null);
  const saved = () => (suggestionSaves(), savedAiSuggestions(props.store));
  const agreed = () => (suggestionSaves(), savedAiHosts(props.store));
  const on = () => sealed() != null && (saved() ? saved() === "on" : !sealed());
  const endpoints = () => aiEndpoints(props.settings);
  const changed = () => sealed() && on() && !endpoints().every((e) => agreed().includes(e.host));
  void notesSealed(props.store).then(setSealed);
  async function toggle(turnOn: boolean) {
    // Only hosts named in the question are kept: they count as agreed to once
    // the notes are encrypted.
    let hosts: string[] = [];
    if (turnOn && (await notesSealed(props.store))) {
      const named = endpoints();
      if (!(await confirm("Send encrypted notes to AI?", { body: `${endpointsSentence(named)} Only paragraphs you change are sent, without your other records.`, action: "Turn on" }))) return;
      hosts = named.map((e) => e.host);
      setSealed(true);
    }
    saveAiSuggestions(props.store, turnOn, hosts);
  }
  const hint = () => {
    if (!props.enabled || !sealed()) return null;
    const sent = endpointsSentence(endpoints(), "When on, paragraphs you change are sent to");
    return changed() && agreed().length ? `Off since a new endpoint was added. ${sent}` : sent;
  };
  return (
    <SwitchRow label="Check with AI" disabled={!props.enabled} checked={props.enabled && on() && !changed()} hint={hint()}
      title={props.enabled ? "Sends paragraphs you change to your model to suggest tasks, events, notes, people and links." : NEEDS_AI}
      onChange={toggle} />
  );
}

// What Needs you asks by itself (routes/asks.rs), with a switch for each kind.
// Two dismissals pause a kind. Its switch then shows off, and turning it on ends
// the pause.
function AsksAbout(props: { store: Store; enabled: boolean }) {
  const store = useStore(props.store);
  // The server can't tell what encrypted notes say already, so it asks nothing
  // about the member there.
  const [sealed] = createResource(() => notesSealed(props.store));
  const [paused, { mutate }] = createResource(() => props.store.api.get<{ paused: Record<string, string> }>("/asks").then((a) => a.paused, () => ({} as Record<string, string>)));
  const kind = (name: string, pref: string, hint: string | null, usable = () => true) => {
    const { key, label } = prefField(pref);
    const until = () => (store().preferences[key] !== false && usable() && paused.state === "ready" ? paused()[name] : undefined);
    const toggle = (on: boolean) => attempt(async () => {
      if (on && until()) {
        await props.store.api.delete<null>(`/asks/pauses/${name}`);
        mutate((all) => ({ ...all, [name]: "" }));
      }
      if (on !== (store().preferences[key] !== false)) await props.store.updatePreferences({ [key]: on });
      void refreshNeeds(props.store);
    });
    return (
      <SwitchRow id={`pref-${key}`} label={label} disabled={!usable()} checked={usable() && store().preferences[key] !== false && !until()}
        title={name === "you" && !props.enabled ? NEEDS_AI : undefined} onChange={toggle}
        hint={until() ? `Paused until ${longDay(props.store, until()!)}, after 2 dismissals` : name === "you" && sealed() ? "Off because your notes are encrypted." : hint} />
    );
  };
  return (
    <div class="group">
      <h2>Aquamarine asks about</h2>
      <p class="group-hint">At most two cards a day and six a week in Needs you.</p>
      {kind("dates", "asks_dates", "Terms, exams, birthdays, holidays, trips and renewals")}
      {kind("people", "asks_people", "When you haven’t talked to someone close or worked on a goal for a while")}
      {kind("periods", "asks_periods", null)}
      {kind("you", "questions_about_me", null, () => props.enabled && sealed() === false)}
    </div>
  );
}

// The most that one request of a look uses (SENT_TOKENS and ANSWER_TOKENS in
// routes/ai/line_changes.rs).
const NIGHTLY = { counted: 8000, output: 2000 };

// A look at the member's notes at night, off by default. `title` says what it
// sends. With `estimate` the hint says so, with the requests a month that the
// server counts. `sends`: what goes before the hint's cost, which is for as many
// `requests` a night.
function NightlyLook(props: { store: Store; enabled: boolean; name: string; title?: string; estimate?: boolean; sends?: string; requests?: number }) {
  const store = useStore(props.store);
  const [sealed] = createResource(() => notesSealed(props.store));
  const [alone] = createResource(() => props.store.api.members().then((m) => m.members.length === 1, () => undefined));
  const { key, label } = prefField(props.name);
  const usable = () => props.enabled && sealed() === false && alone() === true;
  const [requests] = createResource(() => props.estimate && usable(), () => props.store.api.get<{ requests: number | null }>("/facts/estimate").then((e) => e.requests, () => null));
  const hint = () => {
    if (sealed()) return "Off because your notes are encrypted.";
    if (alone() === false) return "Off because this workspace has other members.";
    if (props.estimate) {
      // Read while it loads, it would hide the whole tab.
      const count = requests.state === "ready" ? requests() : null;
      return `Sends your notes to your model${count == null ? "" : `, about ${count} ${count === 1 ? "request" : "requests"} a month`}.`;
    }
    const times = props.requests ?? 1;
    const cost = aboutCost(times * NIGHTLY.counted, times * NIGHTLY.output, store().preferences);
    return `${props.sends ?? ""}Once a night at most${cost && `${cost} each time`}.`;
  };
  return (
    <SwitchRow id={`pref-${key}`} label={label} disabled={!usable()} checked={usable() && store().preferences[key] === true}
      title={props.enabled ? props.title : NEEDS_AI} hint={hint()}
      onChange={(on) => attempt(() => props.store.updatePreferences({ [key]: on }))} />
  );
}

function MistakeChecks(props: { store: Store; enabled: boolean }) {
  const on = () => (suggestionSaves(), mistakeChecksOn(props.store));
  // Checks run only while "Check with AI" is on on this device. The source
  // changes on every save so the resource refetches.
  const [checking] = createResource(() => props.enabled && suggestionSaves() + 1, () => aiSuggestionsOn(props.store).then((r) => r.on));
  const usable = () => props.enabled && checking() === true;
  return (
    <SwitchRow label={CHECKS_LABEL} disabled={!usable()} checked={usable() && on()}
      title={!props.enabled ? NEEDS_AI : checking() === false ? "Turn on Check with AI first." : undefined}
      onChange={(next) => saveMistakeChecks(props.store, next)} />
  );
}

// "3 runs, 12,400 tokens", or "none".
function usedToday(used: AiSettings["workflow_usage_today"]) {
  if (!used || (!used.runs && !used.tokens && !used.unreported)) return "none";
  const runs = `${used.runs} ${used.runs === 1 ? "run" : "runs"}`;
  if (used.unreported && !used.tokens) return `${runs}, tokens not reported`;
  return `${runs}, ${used.tokens.toLocaleString("en-US")} tokens${used.unreported ? NOT_ALL_REPORTED : ""}`;
}

const AUTONOMY: SegmentOption<Autonomy>[] = [["off", "Off"], ["suggest", "Suggest"], ["ask", "Ask", undefined, "Keeps unanswered ones in Needs you"], ["auto", "Auto", undefined, "Applies these without asking"]];

function SuggestionKinds(props: { store: Store; enabled: boolean }) {
  const store = useStore(props.store);
  const autonomy = () => (store(), suggestionSaves(), savedAutonomy(props.store));
  return (
    <div class="group">
      <h2>Suggestion kinds</h2>
      <For each={POLICY_KINDS}>{(kind) => (
        <Row label={KIND_LABEL[kind]}>
          <Segmented label={`${KIND_LABEL[kind]} suggestions`} options={AUTONOMY} value={autonomy()[kind]} onChange={(value) => saveAutonomy(props.store, kind, value)} />
        </Row>
      )}</For>
      <fieldset class="plain" disabled={!props.enabled || !store().manager} title={props.enabled ? undefined : NEEDS_AI}>
        <PrefRow store={props.store} name="journal_sweep" hint={store().manager ? undefined : "Only the workspace owner and admins can change this."} />
      </fieldset>
      <PrefRow store={props.store} name="trust_after" />
    </div>
  );
}

type ProviderGuess = { kind: AiProvider["kind"]; name: string; base_url?: string; api_key?: string; model?: string };

// What a pasted API key or server address says about the model: the
// provider from the key's prefix, or an OpenAI-compatible server at the address.
export function guessProvider(text: string): ProviderGuess {
  const t = text.trim();
  if (/^https?:\/\//i.test(t)) {
    let host = "";
    try { host = new URL(t).hostname; } catch { /* named below as a plain server */ }
    if (host.endsWith("anthropic.com")) return { kind: "anthropic", name: "Anthropic", base_url: t, model: "claude-opus-5-5" };
    return { kind: "openai", name: host || "Model server", base_url: t };
  }
  if (t.startsWith("sk-ant-")) return { kind: "anthropic", name: "Anthropic", api_key: t, model: "claude-opus-5-5" };
  if (t.startsWith("sk-or-")) return { kind: "openai", name: "OpenRouter", base_url: "https://openrouter.ai/api/v1", api_key: t };
  if (t.startsWith("gsk_")) return { kind: "openai", name: "Groq", base_url: "https://api.groq.com/openai/v1", api_key: t };
  if (t.startsWith("xai-")) return { kind: "openai", name: "xAI", base_url: "https://api.x.ai/v1", api_key: t };
  if (t.startsWith("sk-")) return { kind: "openai", name: "OpenAI", base_url: "https://api.openai.com/v1", api_key: t };
  return { kind: "openai", name: "Model", api_key: t };
}

// A server address only this device or its network reaches, such as
// Ollama on localhost: the model is added as a local one.
export function reachedLocally(url: string | null | undefined) {
  let host = "";
  try { host = new URL(url ?? "").hostname.replace(/^\[|\]$/g, ""); } catch { return false; }
  return host === "localhost" || host.endsWith(".local") || host === "::1" || /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host);
}

// "Test" in a menu: it calls the model, so it needs "Use AI".
const testAction = (enabled: boolean, run: () => void) => ({ label: "Test", run, disabled: !enabled, title: enabled ? undefined : NEEDS_AI });

function Providers(props: { store: Store; providers: AiProvider[]; enabled: boolean; onChange: (list: AiProvider[]) => void; reload: () => void }) {
  const api = () => props.store.api;
  const [kind, setKind] = createSignal<AiProvider["kind"]>("anthropic");
  const [name, setName] = createSignal("");
  const [baseUrl, setBaseUrl] = createSignal("");
  const [model, setModel] = createSignal("");
  const [key, setKey] = createSignal("");
  const [local, setLocal] = createSignal(false);
  const [editing, setEditing] = createSignal<AiProvider | null>(null);

  function reset() {
    setEditing(null); setKind("anthropic"); setName(""); setBaseUrl(""); setModel(""); setKey(""); setLocal(false);
  }
  function edit(p: AiProvider) {
    setEditing(p); setKind(p.kind); setName(p.name); setBaseUrl(p.base_url ?? ""); setModel(p.model); setKey(""); setLocal(!!p.local);
    requestAnimationFrame(() => document.getElementById("ai-provider-name")?.focus());
  }
  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (!checkFields(e.currentTarget as HTMLFormElement)) return;
    const attrs = { kind: kind(), name: name().trim(), base_url: baseUrl().trim() || null, model: model().trim(), api_key: key().trim() || undefined, local: local() };
    const current = editing();
    if (!current) return;
    const ok = await attempt(async () => {
      await api().updateAiProvider(current.id, attrs);
      props.reload();
    });
    if (ok) reset();
  }
  // From the add row: the pasted key or address, and the fields under it.
  async function add(text: string, form: HTMLFormElement) {
    const guess = guessProvider(text);
    const field = (n: string) => String(new FormData(form).get(n) ?? "").trim();
    const attrs = {
      kind: guess.kind,
      name: field("name") || guess.name,
      base_url: field("base_url") || guess.base_url || null,
      model: field("model") || guess.model || "",
      api_key: guess.api_key ?? (field("api_key") || undefined),
      local: reachedLocally(field("base_url") || guess.base_url)
    };
    if (!attrs.model) return "Enter the model's name.";
    try {
      const made = await api().createAiProvider(attrs);
      props.reload();
      const ask = () => void props.store.askQuestions().catch(() => {});
      ask();
      undoAdd(`Added ${attrs.name}`, async () => { await api().deleteAiProvider(made.id); props.reload(); ask(); },
        { made, keys: ["name", "kind", "base_url", "model", "key_hint", "local"], read: async () => (await api().aiSettings()).providers });
    } catch (e) {
      return errorText(e);
    }
  }
  async function select(p: AiProvider) {
    if (await attempt(() => api().updateAiProvider(p.id, { selected: true }))) props.onChange(props.providers.map((x) => ({ ...x, selected: x.id === p.id })));
  }
  async function test(p: AiProvider) {
    if (await attempt(() => api().testAiProvider(p.id))) notice({ text: `${p.name} answered` });
  }
  async function remove(p: AiProvider) {
    if (!(await confirm(`Remove ${p.name}?`, { action: "Remove", danger: true }))) return;
    if (!(await attempt(() => api().deleteAiProvider(p.id)))) return;
    if (editing()?.id === p.id) reset();
    props.reload();
  }
  const hint = (p: AiProvider) => [p.model, p.key_set || p.local ? p.endpoint : "no key", p.local && "local"];

  return (
    <div class="group">
      <h2>Models</h2>
      <For each={props.providers} fallback={<EmptyState size="line" title="No models added. AI features need one." />}>{(p) => (
        <Row label={p.name} detail={<Facts of={hint(p)} />}>
          <div class="row">
            <Show when={p.selected} fallback={<Button size="sm" variant="outline" onClick={() => select(p)}>Use</Button>}>
              <Chip tone="ok">In use</Chip>
            </Show>
            <MoreMenu label={`${p.name} actions`} actions={[{ label: "Edit", run: () => edit(p) }, ...(p.local ? [] : [testAction(props.enabled, () => test(p))]), { label: "Remove", run: () => remove(p) }]} />
          </div>
        </Row>
      )}</For>
      <AddRow label="Add a model" placeholder="Paste an API key or a server address" type="password" onAdd={add} details={(text) => {
        const guess = () => guessProvider(text());
        return (
          <div class="ai-fields">
            <Field label="Name"><input type="text" name="name" {...derived(() => guess().name)} /></Field>
            <Field label="Model"><input type="text" name="model" {...derived(() => guess().model ?? "")} placeholder={guess().kind === "anthropic" ? "claude-opus-5-5" : "llama3.1"} /></Field>
            <Field label={guess().base_url ? "Server" : "Server, optional"}><input type="url" name="base_url" {...derived(() => guess().base_url ?? "")} placeholder="https://api.openai.com/v1" /></Field>
            <Show when={!guess().api_key}><Field label="API key, optional"><input type="password" name="api_key" autocomplete="off" /></Field></Show>
          </div>
        );
      }} />
      <Show when={editing()}>
        <form class="row block ai-form" onSubmit={save} noValidate>
          <div>
            <div class="form-title">Edit {editing()!.name}</div>
            <div class="hint">Anthropic or any OpenAI-compatible server.</div>
          </div>
          <div class="ai-fields">
            <Field label="API">
              <select value={kind()} onChange={(e) => setKind(e.currentTarget.value as AiProvider["kind"])}>
                <option value="anthropic">Anthropic</option>
                <option value="openai">OpenAI-compatible</option>
              </select>
            </Field>
            <Field label="Name">
              <input type="text" id="ai-provider-name" required value={name()} onInput={(e) => setName(e.currentTarget.value)} />
            </Field>
            <Field label="Model">
              <input type="text" required placeholder={kind() === "anthropic" ? "claude-opus-5-5" : "llama3.1"} aria-label="Model" value={model()} onInput={(e) => setModel(e.currentTarget.value)} />
            </Field>
            <Field label="Base URL, optional">
              <input type="url" placeholder={kind() === "anthropic" ? "https://api.anthropic.com" : "https://api.openai.com/v1"} aria-label="Base URL" value={baseUrl()} onInput={(e) => setBaseUrl(e.currentTarget.value)} />
            </Field>
            <Field label="API key">
              <input type="password" autocomplete="off" placeholder={editing()?.key_set ? `Blank keeps key ending ${editing()!.key_hint?.replace("…", "")}` : ""} aria-label="API key" value={key()} onInput={(e) => setKey(e.currentTarget.value)} />
            </Field>
          </div>
          <div>
            <div class="check-list">
              <label class="check"><input type="checkbox" aria-describedby="ai-provider-local-hint" checked={local()} onChange={(e) => setLocal(e.currentTarget.checked)} />Local model</label>
              <div class="hint sub" id="ai-provider-local-hint">This device calls it, so features the server runs can't use it.</div>
            </div>
          </div>
          <FormActions submit="Save" onCancel={reset} />
        </form>
      </Show>
    </div>
  );
}

const SEARCH_KINDS: Record<AiWebSearch["kind"], { label: string; url: string }> = {
  brave: { label: "Brave Search", url: "https://api.search.brave.com/res/v1" },
  tavily: { label: "Tavily", url: "https://api.tavily.com" },
  exa: { label: "Exa", url: "https://api.exa.ai" },
  serper: { label: "Serper (Google)", url: "https://google.serper.dev" },
  searxng: { label: "SearXNG", url: "http://localhost:8080" }
};

const DECISION_FORMATS: Record<AiSettings["decision_format"], { label: string; url: string; model: string; hint: string }> = {
  system_one: {
    label: "TypeSafe System One",
    url: "https://api.typesafe.ai",
    model: "jev-1.14.0",
    hint: "TypeSafe, or a gateway that serves System One such as OpenRouter, Vercel or Pydantic. The key is optional with your own base URL."
  },
  cloudflare: {
    label: "Cloudflare Clef",
    url: "https://api.cloudflare.com/client/v4/accounts/<account id>",
    model: "clef",
    hint: "Clef on Workers AI. Put your account ID in the base URL. The key is a Cloudflare API token."
  }
};

// Base URLs of gateways that serve System One unchanged.
const SYSTEM_ONE_URLS = [
  "https://api.typesafe.ai",
  "https://openrouter.ai/api",
  "https://ai-gateway.vercel.sh/typesafe",
  "https://gateway-us.pydantic.dev/proxy/typesafe"
];

// The key is write-only: the server only says whether one is saved.
function DecisionModel(props: { store: Store; settings: AiSettings; enabled: boolean; onChange: (s: AiSettings) => void }) {
  const api = () => props.store.api;
  const s = () => props.settings;
  const [editing, setEditing] = createSignal(false);
  const [format, setFormat] = createSignal(s().decision_format);
  const [baseUrl, setBaseUrl] = createSignal(s().decision_base_url ?? "");
  const [model, setModel] = createSignal(s().decision_model ?? "");
  const [key, setKey] = createSignal("");
  const set = () => s().decision_key_set || !!s().decision_base_url;
  const hint = "Optional. Without one, your main model decides.";
  const info = () => DECISION_FORMATS[format()];
  // The default endpoint needs a key; the user's own may not.
  const keyRequired = () => !s().decision_key_set && format() === "system_one" && !baseUrl().trim();

  function edit() {
    setFormat(s().decision_format); setBaseUrl(s().decision_base_url ?? ""); setModel(s().decision_model ?? ""); setKey("");
    setEditing(true);
  }
  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (!checkFields(e.currentTarget as HTMLFormElement)) return;
    const attrs = { decision_format: format(), decision_base_url: baseUrl().trim(), decision_model: model().trim(), decision_api_key: key().trim() || undefined };
    if (await attempt(async () => props.onChange(await api().updateAiSettings(attrs)))) {
      setKey("");
      setEditing(false);
    }
  }
  async function test() {
    if (await attempt(() => api().testAiDecision())) notice({ text: "The decision model answered" });
  }
  async function remove() {
    if (!(await confirm("Remove the decision model?", { body: "Your main model's provider classifies paragraphs instead.", action: "Remove", danger: true }))) return;
    const attrs = { clear_decision_key: true, decision_format: "", decision_base_url: "", decision_model: "" };
    if (await attempt(async () => props.onChange(await api().updateAiSettings(attrs)))) {
      setFormat("system_one"); setBaseUrl(""); setModel("");
    }
  }
  const summary = () => {
    const f = DECISION_FORMATS[s().decision_format];
    return [s().decision_model ?? f.model, s().decision_key_set ? s().decision_base_url ?? f.url : "no key"];
  };

  return (
    <div class="group">
      <h2>Decision model</h2>
      <p class="group-hint">{hint}</p>
      <Show when={set() && !editing()} fallback={
        <Show when={editing()} fallback={
          <Row label="No decision model" hint={null}>
            <Button size="sm" variant="outline" onClick={edit}>Set up decision model</Button>
          </Row>
        }>
          <form class="row block ai-form" onSubmit={save} noValidate>
            <div class="ai-fields">
              <Field label="API format">
                <select aria-label="API format" value={format()} onChange={(e) => setFormat(e.currentTarget.value as AiSettings["decision_format"])}>
                  <option value="system_one">{DECISION_FORMATS.system_one.label}</option>
                  <option value="cloudflare">{DECISION_FORMATS.cloudflare.label}</option>
                </select>
              </Field>
              <Field label={format() === "cloudflare" ? "Base URL" : "Base URL, optional"}>
                <input type="url" list={format() === "system_one" ? "decision-urls" : undefined} required={format() === "cloudflare"} placeholder={info().url} aria-label="Decision base URL" value={baseUrl()} onInput={(e) => setBaseUrl(e.currentTarget.value)} />
                <datalist id="decision-urls"><For each={SYSTEM_ONE_URLS}>{(url) => <option value={url} />}</For></datalist>
              </Field>
              <Field label="Model, optional">
                <input type="text" placeholder={info().model} aria-label="Decision model" value={model()} onInput={(e) => setModel(e.currentTarget.value)} />
              </Field>
              <Field label={keyRequired() ? "API key" : "API key, optional"}>
                <input type="password" autocomplete="off" required={keyRequired()} placeholder={s().decision_key_set ? "Blank keeps the saved key" : ""} aria-label="Decision API key" value={key()} onInput={(e) => setKey(e.currentTarget.value)} />
              </Field>
            </div>
            <div class="hint">{info().hint}</div>
            <FormActions submit="Save" onCancel={() => setEditing(false)} />
          </form>
        </Show>
      }>
        <Row label={DECISION_FORMATS[s().decision_format].label} detail={<Facts of={summary()} />}>
          <div class="row">
            <Chip tone="ok">In use</Chip>
            <MoreMenu label="Decision model actions" actions={[{ label: "Edit", run: edit }, testAction(props.enabled, test), { label: "Remove", run: remove }]} />
          </div>
        </Row>
      </Show>
    </div>
  );
}

function WebSearch(props: { store: Store; search: AiWebSearch | null; enabled: boolean; onChange: (s: AiWebSearch | null) => void }) {
  const api = () => props.store.api;
  const [kind, setKind] = createSignal<AiWebSearch["kind"]>(props.search?.kind ?? "brave");
  const [baseUrl, setBaseUrl] = createSignal(props.search?.base_url ?? "");
  const [key, setKey] = createSignal("");
  const keyHint = () => props.search?.key_hint?.replace("…", "");
  const keepsKey = () => props.search?.key_set && props.search.kind === kind();
  const [editing, setEditing] = createSignal(false);

  function edit() {
    setKind(props.search?.kind ?? "brave"); setBaseUrl(props.search?.base_url ?? ""); setKey("");
    setEditing(true);
  }
  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (!checkFields(e.currentTarget as HTMLFormElement)) return;
    const attrs = { kind: kind(), base_url: baseUrl().trim() || null, api_key: key().trim() || undefined };
    if (await attempt(async () => props.onChange(await api().saveAiWebSearch(attrs)))) {
      setKey("");
      setEditing(false);
    }
  }
  async function test() {
    let count = 0;
    if (await attempt(async () => { count = (await api().testAiWebSearch()).count; })) notice({ text: `Web search answered with ${count} result${count === 1 ? "" : "s"}` });
  }
  async function remove() {
    if (!(await confirm("Remove web search?", { body: "The AI can no longer search the web.", action: "Remove", danger: true }))) return;
    if (await attempt(() => api().deleteAiWebSearch())) {
      props.onChange(null);
      setBaseUrl(""); setKey("");
    }
  }
  const hint = (s: AiWebSearch) => [s.endpoint, s.key_set ? `key ending ${keyHint()}` : "no key"];

  return (
    <div class="group">
      <h2>Web search</h2>
      <p class="group-hint">For models without built-in search.</p>
      <Show when={props.search && !editing() ? props.search : null} fallback={
        <AddForm label="Add web search" open={editing()} onOpen={edit}>
          <form class="row block ai-form" onSubmit={save} noValidate>
            <div class="ai-fields">
              <Field label="Service">
                <select id="ai-search-kind" value={kind()} onChange={(e) => setKind(e.currentTarget.value as AiWebSearch["kind"])}>
                  <For each={Object.entries(SEARCH_KINDS)}>{([value, k]) => <option value={value}>{k.label}</option>}</For>
                </select>
              </Field>
              <Field label={kind() === "searxng" ? "Base URL" : "Base URL, optional"}>
                <input type="url" required={kind() === "searxng"} placeholder={SEARCH_KINDS[kind()].url} aria-label="Base URL" value={baseUrl()} onInput={(e) => setBaseUrl(e.currentTarget.value)} />
              </Field>
              <Field label={kind() === "searxng" ? "API key, optional" : "API key"}>
                <input type="password" autocomplete="off" required={kind() !== "searxng" && !keepsKey()} value={key()} onInput={(e) => setKey(e.currentTarget.value)}
                  placeholder={keepsKey() ? `Blank keeps key ending ${keyHint()}` : ""} />
              </Field>
            </div>
            <FormActions submit={props.search ? "Save" : "Add web search"} onCancel={() => setEditing(false)} />
          </form>
        </AddForm>
      }>{(s) => (
        <Row label={SEARCH_KINDS[s().kind].label} detail={<Facts of={hint(s())} />}>
          <div class="row">
            <Chip tone="ok">In use</Chip>
            <MoreMenu label="Web search actions" actions={[{ label: "Edit", run: edit }, testAction(props.enabled, test), { label: "Remove", run: remove }]} />
          </div>
        </Row>
      )}</Show>
    </div>
  );
}

function Servers(props: { store: Store; servers: AiServer[]; enabled: boolean; onChange: (list: AiServer[]) => void; replace: (s: AiServer) => void; reload: () => void }) {
  const api = () => props.store.api;
  const [name, setName] = createSignal("");
  const [url, setUrl] = createSignal("");
  const [auth, setAuth] = createSignal<AiServer["auth_kind"]>("oauth");
  const [headerName, setHeaderName] = createSignal("Authorization");
  const [headerValue, setHeaderValue] = createSignal("");
  const [open, setOpen] = createSignal<string | null>(null);
  const [editing, setEditing] = createSignal<AiServer | null>(null);
  // A saved header value stays when the field is left blank.
  const keepsHeader = () => editing()?.auth_kind === "header" && editing()!.header_set;

  function reset() {
    setEditing(null); setName(""); setUrl(""); setAuth("oauth"); setHeaderName("Authorization"); setHeaderValue("");
  }
  function edit(s: AiServer) {
    setEditing(s); setName(s.name); setUrl(s.url); setAuth(s.auth_kind); setHeaderName(s.header_name ?? "Authorization"); setHeaderValue("");
  }
  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (!checkFields(e.currentTarget as HTMLFormElement)) return;
    const current = editing();
    const ok = await attempt(async () => {
      const header = auth() === "header" ? { header_name: headerName().trim(), header_value: headerValue() || undefined } : {};
      const attrs = { name: name().trim(), url: url().trim(), auth_kind: auth(), ...header };
      if (current) {
        props.replace(await api().updateAiServer(current.id, attrs));
        return;
      }
    });
    if (ok) reset();
  }
  // From the add row: the address, named after its host unless renamed.
  async function add(address: string, form: HTMLFormElement) {
    const data = new FormData(form);
    const field = (n: string) => String(data.get(n) ?? "").trim();
    const kind = (field("auth_kind") || "oauth") as AiServer["auth_kind"];
    const value = String(data.get("header_value") ?? "");
    if (kind === "header" && !value) return "Enter the header value.";
    const header = kind === "header" ? { header_name: field("header_name") || "Authorization", header_value: value } : {};
    let server: AiServer;
    try {
      server = await api().createAiServer({ name: field("name") || serverName(address), url: address, auth_kind: kind, ...header });
    } catch (e) {
      return errorText(e);
    }
    props.onChange([...props.servers, server]);
    undoAdd(`Added ${server.name}`, async () => {
      await api().deleteAiServer(server.id);
      props.onChange(props.servers.filter((s) => s.id !== server.id));
    }, { made: server, keys: ["name", "url", "enabled", "auth_kind", "header_name"], read: async () => (await api().aiSettings()).servers });
    if (!props.enabled) return;
    if (server.auth_kind === "oauth") await signIn(server);
    else await refresh(server);
  }
  async function refresh(s: AiServer, announce = false) {
    try {
      const server = await api().refreshAiServer(s.id);
      props.replace(server);
      if (announce) notice({ text: `${server.name} answered with ${server.tools.length} tool${server.tools.length === 1 ? "" : "s"}` });
    } catch (e) {
      notice({ kind: "failed", text: (e as Error).message });
      props.reload();
    }
  }
  // OAuth runs in the system browser; the list is read again when the
  // window gets focus back.
  async function signIn(s: AiServer) {
    await attempt(async () => {
      const { url } = await api().aiServerSignIn(s.id);
      await openExternal(url);
      window.addEventListener("focus", props.reload, { once: true });
    });
  }
  async function allow(s: AiServer, tool: string, on: boolean) {
    const allowed = s.tools.filter((t) => (t.name === tool ? on : t.allowed)).map((t) => t.name);
    if (!(await attempt(async () => props.replace(await api().updateAiServer(s.id, { allowed_tools: allowed }))))) props.reload();
  }
  async function remove(s: AiServer) {
    if (!(await confirm(`Remove ${s.name}?`, { body: "Its saved sign-in is deleted.", action: "Remove", danger: true }))) return;
    if (!(await attempt(() => api().deleteAiServer(s.id)))) return;
    props.onChange(props.servers.filter((x) => x.id !== s.id));
    if (editing()?.id === s.id) reset();
  }
  const hint = (s: AiServer) => [s.url, s.last_error || (s.tools.length ? `${s.tools.length} ${s.tools.length === 1 ? "tool" : "tools"}` : null)];
  const status = (s: AiServer) => (s.enabled ? SERVER_STATUS[s.status] : SERVER_STATUS.disabled);

  return (
    <div class="group">
      <h2>MCP servers</h2>
      <p class="group-hint">Apps reaching this workspace are under <a href="#/settings/sign-in-and-devices/mcp-clients">MCP clients</a>.</p>
      {/* A listed service is connected under Integrations. */}
      <For each={props.servers.filter((s) => !s.preset)} fallback={<EmptyState size="line" title="No MCP servers" />}>{(s) => (
        <>
          <Row label={s.name} detail={<Facts of={hint(s)} />}>
            <div class="row">
              <span class={`chip ${status(s).tone}`}>{status(s).label}</span>
              <Show when={s.tools.length}>
                <Button size="sm" variant="outline" aria-expanded={open() === s.id} onClick={() => setOpen(open() === s.id ? null : s.id)}>Tools</Button>
              </Show>
              <MoreMenu label={`${s.name} actions`} actions={[
                s.auth_kind === "oauth" && { label: s.status === "needs_sign_in" ? "Sign in" : "Sign in again", run: () => signIn(s), disabled: !props.enabled, title: props.enabled ? undefined : NEEDS_AI },
                { label: s.enabled ? "Turn off" : "Turn on", run: () => attempt(async () => props.replace(await api().updateAiServer(s.id, { enabled: !s.enabled }))) },
                { label: "Edit", run: () => edit(s) },
                testAction(props.enabled, () => refresh(s, true)),
                { label: "Remove", run: () => remove(s) }
              ]} />
            </div>
          </Row>
          <Show when={open() === s.id}>
            <ul class="ai-tools">
              <For each={s.tools}>{(t) => (
                <li>
                  <label class="row">
                    <input type="checkbox" checked={t.allowed} onChange={(e) => allow(s, t.name, e.currentTarget.checked)} />
                    <code>{t.name}</code>
                    <span class="muted">{t.allowed ? "runs without asking" : "asks first"}{t.read_only ? ", marked read-only by the server" : ""}</span>
                  </label>
                  <Show when={t.description}><div class="hint">{t.description}</div></Show>
                </li>
              )}</For>
            </ul>
          </Show>
        </>
      )}</For>
      <AddRow label="Add an MCP server" placeholder="Connector address, such as https://mcp.notion.com/mcp" type="url" onAdd={add}
        details={(address) => <ServerDetails name={() => serverName(address())} />} />
      <Show when={editing()}>
        <form class="row block ai-form" onSubmit={save} noValidate>
          <div>
            <div class="form-title">Edit {editing()!.name}</div>
          </div>
          <div class="ai-fields">
            <Field label="Name">
              <input type="text" id="ai-server-name" required value={name()} onInput={(e) => setName(e.currentTarget.value)} />
            </Field>
            <Field label="Server URL">
              <input type="url" required placeholder="https://mcp.notion.com/mcp" aria-label="Server URL" value={url()} onInput={(e) => setUrl(e.currentTarget.value)} />
            </Field>
            <Field label="Sign-in">
              <select value={auth()} onChange={(e) => setAuth(e.currentTarget.value as AiServer["auth_kind"])}>
                <option value="oauth">OAuth sign-in</option>
                <option value="header">Header or token</option>
                <option value="none">None</option>
              </select>
            </Field>
            <Show when={auth() === "header"}>
              <Field label="Header name">
                <input type="text" required value={headerName()} onInput={(e) => setHeaderName(e.currentTarget.value)} />
              </Field>
              <Field label="Header value">
                <input type="password" required={!keepsHeader()} autocomplete="off" placeholder={keepsHeader() ? "Blank keeps the saved value" : "Bearer …"} value={headerValue()} onInput={(e) => setHeaderValue(e.currentTarget.value)} />
              </Field>
            </Show>
          </div>
          <FormActions submit="Save" onCancel={reset} />
        </form>
      </Show>
    </div>
  );
}

// "mcp.notion.com" is Notion; an address with no such name keeps its host.
export function serverName(address: string) {
  let host = "";
  try { host = new URL(address).hostname; } catch { return "MCP server"; }
  const parts = host.split(".").filter((p) => !/^(mcp|api|www|app)$/.test(p));
  const word = parts.length > 1 ? parts[parts.length - 2] : parts[0] || host;
  return /^(localhost|\d+)$/.test(word) ? host : word[0].toUpperCase() + word.slice(1);
}

// The add row's fields under the address: its name and how it signs in.
function ServerDetails(props: { name: () => string }) {
  const [auth, setAuth] = createSignal<AiServer["auth_kind"]>("oauth");
  return (
    <div class="ai-fields">
      <Field label="Name"><input type="text" name="name" {...derived(props.name)} /></Field>
      <Field label="Sign-in">
        <select name="auth_kind" value={auth()} onChange={(e) => setAuth(e.currentTarget.value as AiServer["auth_kind"])}>
          <option value="oauth">OAuth sign-in</option>
          <option value="header">Header or token</option>
          <option value="none">None</option>
        </select>
      </Field>
      <Show when={auth() === "header"}>
        <Field label="Header name"><input type="text" name="header_name" value="Authorization" /></Field>
        <Field label="Header value"><input type="password" name="header_value" autocomplete="off" placeholder="Bearer …" /></Field>
      </Show>
    </div>
  );
}
