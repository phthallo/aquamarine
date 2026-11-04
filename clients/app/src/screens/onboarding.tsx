import { createSignal, For, Show, Switch, Match } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { OnboardingStep } from "../types";
import { Button } from "~/ui/button";
import { attempt } from "../notify";
import { PREFERENCE_GROUPS } from "../preference_fields.js";
import { PreferenceControl, fieldsFor, type PreferenceField } from "./preference_control";

// First run of a new workspace, the same three steps as the web: workday,
// look, first projects. Look changes save as they are made so the theme
// shows at once; the workday saves on Next; finishing marks the workspace
// onboarded and refreshes it.

const STEPS: OnboardingStep[] = ["workday", "look", "first"];
const WORKDAY_FIELDS = fieldsFor(PREFERENCE_GROUPS as { fields: PreferenceField[] }[], ["work_start", "work_end", "work_days", "timezone", "time_format", "week_start"]);
const LOOK_FIELDS = fieldsFor(PREFERENCE_GROUPS as { fields: PreferenceField[] }[], ["theme", "accent", "font"]);
const PLACEHOLDERS = ["Work", "Home", "Side project"];

export function Onboarding(props: { store: Store }) {
  const store = useStore(props.store);
  const [step, setStep] = createSignal<OnboardingStep>("workday");
  const [workday, setWorkday] = createSignal<Record<string, unknown> | null>(null);
  const [projects, setProjects] = createSignal(PLACEHOLDERS.map(() => ""));
  const [starter, setStarter] = createSignal(true);
  const [busy, setBusy] = createSignal(false);

  attempt(async () => {
    const state = await props.store.onboarding();
    setWorkday(Object.fromEntries(WORKDAY_FIELDS.map((f) => [f.key, state.preferences[f.key]])));
  });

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
    if (await run(() => props.store.onboardingStep("workday", { preferences: prefs }))) setStep("look");
  }

  function saveLook(key: string, value: unknown) {
    attempt(() => props.store.onboardingStep("look", { preferences: { [key]: value } }));
  }

  function finish(names: string[], withStarter: boolean) {
    return run(() => props.store.onboardingStep("first", { projects: names, starter: withStarter }));
  }

  const field = (f: PreferenceField, value: unknown, onChange: (value: unknown) => void) => (
    <div class="field">
      <span class="label">{f.label}</span>
      <PreferenceControl field={f} value={value} onChange={onChange} />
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
            <Show when={workday()} fallback={<div class="muted"><span class="spinner" />Loading</div>}>
              {(prefs) => (
                <div class="stack">
                  <For each={WORKDAY_FIELDS}>{(f) => field(f, prefs()[f.key], (value) => setWorkday({ ...prefs(), [f.key]: value }))}</For>
                  <div class="row">
                    <Button onClick={saveWorkday} disabled={busy()}>Next</Button>
                    <Button variant="ghost" size="sm" onClick={() => finish([], false)} disabled={busy()}>Skip for now</Button>
                  </div>
                </div>
              )}
            </Show>
          </Match>
          <Match when={step() === "look"}>
            <h1>Look</h1>
            <div class="brand">Changes apply as you pick them</div>
            <div class="stack">
              <For each={LOOK_FIELDS}>{(f) => field(f, store().preferences[f.key], (value) => saveLook(f.key, value))}</For>
              <div class="row">
                <Button onClick={() => setStep("first")}>Next</Button>
                <Button variant="ghost" size="sm" onClick={() => setStep("workday")}>Back</Button>
                <Button variant="ghost" size="sm" onClick={() => finish([], false)} disabled={busy()}>Skip for now</Button>
              </div>
            </div>
          </Match>
          <Match when={step() === "first"}>
            <h1>First projects</h1>
            <div class="brand">Leave these empty to add projects later</div>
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
                <Button variant="ghost" size="sm" onClick={() => setStep("look")} disabled={busy()}>Back</Button>
              </div>
            </div>
          </Match>
        </Switch>
      </div>
    </div>
  );
}
