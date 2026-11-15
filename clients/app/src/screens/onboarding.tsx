import { createSignal, For, Show, Switch, Match } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { OnboardingStep } from "../types";
import { Button } from "~/ui/button";
import { attempt } from "../notify";
import { confirmLeave } from "./confirm";
import { PREFERENCE_GROUPS } from "../preference_fields.js";
import { PreferenceControl, fieldsFor, type PreferenceField } from "./preference_control";
import { fileName } from "../vault";
import { PRESETS, activeScheme, isStyle, matchingPreset, presetPrefs, schemePreset, type Scheme } from "../theme";
import { PresetButton } from "./settings/theme";

// First run of a new workspace, the same three steps as the web: workday,
// look, first projects. Look changes save as they are made so the theme
// shows at once; the workday saves on Next; finishing marks the workspace
// onboarded and refreshes it.

const STEPS: OnboardingStep[] = ["workday", "look", "first"];

// On desktop every workspace has its own folder of Markdown files, chosen
// before anything else. A new folder is named after the workspace; an
// existing one keeps its notes, which become pages.
export function WorkspaceFolder(props: { store: Store }) {
  const store = useStore(props.store);
  const [busy, setBusy] = createSignal(false);
  const name = () => store().workspaceName || store().accounts.find((a) => a.id === store().accountId)?.name || "";

  async function choose(create: boolean) {
    const vault = props.store.vault;
    const picked = await vault.fs.pickFolder(create ? "Choose where to make the workspace folder" : "Choose the workspace folder");
    if (!picked) return;
    setBusy(true);
    await attempt(() => vault.open(create ? `${picked.replace(/\/+$/, "")}/${fileName(name())}` : picked));
    setBusy(false);
  }

  return (
    <div class="gate">
      <div class="card">
        <h1>Workspace folder</h1>
        <div class="brand">{name()}</div>
        <div class="stack">
          <span class="muted">Notes already in a folder are kept.</span>
          <div class="row">
            <Button onClick={() => choose(true)} disabled={busy() || !name()}>New folder</Button>
            <Button variant="outline" onClick={() => choose(false)} disabled={busy()}>Use existing folder</Button>
          </div>
          <div class="row"><Button variant="ghost" size="sm" onClick={async () => { if (await confirmLeave(props.store, "Sign out")) props.store.signOut(); }}>Sign out</Button></div>
        </div>
      </div>
    </div>
  );
}
const WORKDAY_FIELDS = fieldsFor(PREFERENCE_GROUPS as { fields: PreferenceField[] }[], ["work_start", "work_end", "work_days", "timezone", "time_format", "week_start"]);
const LOOK_FIELDS = fieldsFor(PREFERENCE_GROUPS as { fields: PreferenceField[] }[], ["font"]);
const MODE: PreferenceField = { key: "theme", label: "Mode", type: "segment", options: [["light", "Light"], ["dark", "Dark"]] };
const PLACEHOLDERS = ["Work", "Home", "Side project"];

export function Onboarding(props: { store: Store }) {
  const store = useStore(props.store);
  const [step, setStep] = createSignal<OnboardingStep>("workday");
  const [workday, setWorkday] = createSignal<Record<string, unknown> | null>(null);
  const [projects, setProjects] = createSignal(PLACEHOLDERS.map(() => ""));
  const [starter, setStarter] = createSignal(true);
  const [busy, setBusy] = createSignal(false);
  const [loadError, setLoadError] = createSignal("");

  async function load() {
    setLoadError("");
    try {
      const state = await props.store.onboarding();
      setWorkday(Object.fromEntries(WORKDAY_FIELDS.map((f) => [f.key, state.preferences[f.key]])));
      if (STEPS.includes(state.step)) setStep(state.step);
    } catch (e) {
      setLoadError((e as Error)?.message || "Couldn't load your workday settings.");
    }
  }
  load();

  async function signOut() {
    if (await confirmLeave(props.store, "Sign out")) props.store.signOut();
  }
  const signOutButton = () => <Button variant="ghost" size="sm" onClick={signOut}>Sign out</Button>;

  // The step is recorded so another device opens onboarding where this one
  // is; failing to record it only loses that, so it fails quietly.
  function go(next: OnboardingStep) {
    setStep(next);
    props.store.onboardingStep(null, { at: next }).catch(() => {});
  }

  const index = () => STEPS.indexOf(step());

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    const ok = await attempt(action);
    setBusy(false);
    return ok;
  }

  async function saveWorkday() {
    const prefs = workday();
    if (!prefs) return;
    if (await run(() => props.store.onboardingStep("workday", { preferences: prefs, at: "look" }))) setStep("look");
  }

  function saveLook(preferences: Record<string, unknown>) {
    attempt(() => props.store.onboardingStep("look", { preferences }));
  }

  // Light and dark each switch to a preset of that scheme, keeping the
  // family already picked when it has one.
  const preset = () => matchingPreset(store().preferences);
  const scheme = () => activeScheme(String(store().preferences.theme || "system"));
  const schemePresets = () => PRESETS.filter((p) => p.base === scheme());
  const pickScheme = (value: unknown) => saveLook(presetPrefs(schemePreset(preset(), value as Scheme)));

  function finish(names: string[], withStarter: boolean) {
    return run(() => props.store.onboardingStep("first", { projects: names, starter: withStarter }));
  }

  const field = (f: PreferenceField, value: () => unknown, onChange: (value: unknown) => void) => (
    <div class="field">
      <span class="label">{f.label}</span>
      <PreferenceControl field={f} value={value()} onChange={onChange} />
    </div>
  );

  return (
    <div class="gate">
      <div class="card wide onboarding">
        <div class="progress" aria-hidden="true">
          <For each={STEPS}>{(s, i) => <i classList={{ on: i() <= index() }} />}</For>
        </div>
        <Switch>
          <Match when={step() === "workday"}>
            <h1>Your workday</h1>
            <div class="brand">{store().workspaceName}</div>
            <Show when={workday()} fallback={
              <div class="stack">
                <Show when={loadError()} fallback={<div class="muted"><span class="spinner" />Loading</div>}>
                  <div class="error">{loadError()}</div>
                  <div class="row">
                    <Button onClick={load}>Try again</Button>
                    {signOutButton()}
                  </div>
                </Show>
              </div>
            }>
              {(prefs) => (
                <div class="stack">
                  <For each={WORKDAY_FIELDS}>{(f) => field(f, () => prefs()[f.key], (value) => setWorkday({ ...prefs(), [f.key]: value }))}</For>
                  <div class="row">
                    <Button onClick={saveWorkday} disabled={busy()}>Next</Button>
                    <Button variant="ghost" size="sm" onClick={() => finish([], false)} disabled={busy()}>Skip for now</Button>
                    {signOutButton()}
                  </div>
                </div>
              )}
            </Show>
          </Match>
          <Match when={step() === "look"}>
            <h1>Look</h1>
            <div class="brand">{store().workspaceName}</div>
            <div class="stack">
              {field(MODE, () => store().preferences.theme, pickScheme)}
              <For each={[{ label: "Colours", style: false }, { label: "Styles", style: true }]}>{(g) => (
                <div class="field">
                  <span class="label">{g.label}</span>
                  <div class="preset-grid" role="group" aria-label={g.label}>
                    <For each={schemePresets().filter((p) => isStyle(p) === g.style)}>{(p) => (
                      <PresetButton preset={p} label={p.name} pressed={preset()?.id === p.id} onClick={() => saveLook(presetPrefs(p))} />
                    )}</For>
                  </div>
                </div>
              )}</For>
              <For each={LOOK_FIELDS}>{(f) => field(f, () => store().preferences[f.key], (value) => saveLook({ [f.key]: value }))}</For>
              <div class="row">
                <Button onClick={() => go("first")}>Next</Button>
                <Button variant="ghost" size="sm" onClick={() => go("workday")}>Back</Button>
                <Button variant="ghost" size="sm" onClick={() => finish([], false)} disabled={busy()}>Skip for now</Button>
                {signOutButton()}
              </div>
            </div>
          </Match>
          <Match when={step() === "first"}>
            <h1>First projects</h1>
            <div class="brand">{store().workspaceName}</div>
            <div class="stack">
              <div class="stack tight">
                <For each={PLACEHOLDERS}>{(placeholder, i) => (
                  <input
                    type="text"
                    maxlength={80}
                    placeholder={placeholder}
                    aria-label={`Project ${i() + 1}`}
                    value={projects()[i()]}
                    onInput={(e) => setProjects(projects().map((p, j) => (j === i() ? e.currentTarget.value : p)))}
                  />
                )}</For>
              </div>
              <label class="check">
                <input type="checkbox" checked={starter()} onChange={(e) => setStarter(e.currentTarget.checked)} />
                Add a sample page, routine and two tasks
              </label>
              <div class="row">
                <Button onClick={() => finish(projects().map((p) => p.trim()).filter(Boolean), starter())} disabled={busy()}>Open workspace</Button>
                <Button variant="ghost" size="sm" onClick={() => go("look")} disabled={busy()}>Back</Button>
                {signOutButton()}
              </div>
            </div>
          </Match>
        </Switch>
      </div>
    </div>
  );
}
