import { createEffect, createSignal, For, Index, Show, Switch, Match, on, type JSX } from "solid-js";
import { Check, X } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { OnboardingStep } from "../types";
import { Button } from "~/ui/button";
import { DuskField } from "~/ui/dusk_field";
import { attempt } from "../notify";
import { confirmLeave } from "./confirm";
import { PREFERENCE_GROUPS } from "../preference_fields.js";
import { PreferenceControl, fieldsFor, type PreferenceField } from "./preference_control";
import { fileName } from "../vault";
import { PRESETS, activeScheme, isStyle, matchingPreset, presetPrefs, schemePreset, type Scheme } from "../theme";
import { PresetButton } from "./settings/theme";
import { CARD_CHOICES, HOURS, USES, clock, daysText, dashboardFor, hoursPreset, starterContent, suggestedCards, suggestedProjects, type Hours, type Use } from "../onboarding_plan";

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// First run of a new workspace: what it is for, workday, look, projects and
// Today cards, then a summary. The first answers pre-fill the later steps and
// are saved, so a resumed onboarding suggests the same. The workday saves in
// the background on Next, look changes as they are made, and finishing
// creates the projects and marks the workspace onboarded.

type Step = "about" | OnboardingStep | "summary";
const STEPS: Step[] = ["about", "workday", "look", "first", "summary"];
const SERVER_STEPS: OnboardingStep[] = ["workday", "look", "first"];
const MAX_PROJECTS = 5;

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
      <DuskField class="gate-art" />
      <div class="gate-main"><div class="card">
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
      </div></div>
    </div>
  );
}
const WORKDAY_FIELDS = fieldsFor(PREFERENCE_GROUPS as { fields: PreferenceField[] }[], ["work_start", "work_end", "work_days", "timezone", "time_format", "week_start"]);
const LOOK_FIELDS = fieldsFor(PREFERENCE_GROUPS as { fields: PreferenceField[] }[], ["font"]);
const MODE: PreferenceField = { key: "theme", label: "Mode", type: "segment", options: [["light", "Light"], ["dark", "Dark"]] };
const SINGLE_CONTROLS = new Set(["time", "select", "timezone", "number", "text"]);

export function Onboarding(props: { store: Store }) {
  const store = useStore(props.store);
  const [step, setStep] = createSignal<Step>("about");
  const [uses, setUses] = createSignal<Use[]>([]);
  const [hours, setHours] = createSignal<Hours | null>(null);
  const [workday, setWorkday] = createSignal<Record<string, unknown>>(
    Object.fromEntries(WORKDAY_FIELDS.map((f) => [f.key, props.store.preferences[f.key]]))
  );
  const [projects, setProjects] = createSignal<string[]>([]);
  const [cards, setCards] = createSignal<string[]>(suggestedCards([]));
  // Suggestions follow the first answers until the step they fill is edited.
  let projectsEdited = false;
  let cardsEdited = false;
  const [starter, setStarter] = createSignal(true);
  const [saveError, setSaveError] = createSignal("");
  const [finishing, setFinishing] = createSignal(false);
  const [loadError, setLoadError] = createSignal("");
  let answered = false;
  let workdaySave: Promise<boolean> | null = null;

  const firstName = () => (store().me?.user.name || "").trim().split(/\s+/)[0];

  // The page opens on the first step at once; the server says whether
  // another device got further and what was answered there.
  async function load() {
    setLoadError("");
    try {
      const state = await props.store.onboarding();
      if (answered) return;
      if (state.answers) {
        setHours(hoursPreset(state.answers.hours as Hours)?.id ?? null);
        applyUses(state.answers.uses as Use[]);
      }
      if (state.step === "look" || state.step === "first") setStep(state.step);
    } catch (e) {
      setLoadError((e as Error)?.message || "Couldn't load where you left off.");
    }
  }
  load();

  async function signOut() {
    if (await confirmLeave(props.store, "Sign out")) props.store.signOut();
  }

  // The step, and on leaving the first step its answers, are recorded so
  // another device opens onboarding where this one is; failing to record
  // them only loses that, so it fails quietly.
  function go(next: Step) {
    answered = true;
    const leaving = step();
    setStep(next);
    if (!(SERVER_STEPS as Step[]).includes(next)) return;
    const saved = leaving === "about" ? { answers: answers() } : {};
    props.store.onboardingStep(null, { at: next as OnboardingStep, ...saved }).catch(() => {});
  }

  const answers = () => ({ uses: uses(), hours: hours() });

  function applyUses(next: Use[]) {
    setUses(USES.map((u) => u.id).filter((u) => next.includes(u)));
    if (!projectsEdited) setProjects(suggestedProjects(uses()));
    suggestCards();
  }

  function suggestCards() {
    if (!cardsEdited) setCards(suggestedCards(uses(), projectNames().length > 0));
  }

  function toggleUse(id: Use, on: boolean) {
    answered = true;
    applyUses(on ? [...uses(), id] : uses().filter((u) => u !== id));
  }

  function pickHours(id: Hours) {
    answered = true;
    setHours(id);
    const preset = hoursPreset(id)!;
    setWorkday({ ...workday(), work_start: preset.work_start, work_end: preset.work_end, work_days: [...preset.work_days] });
  }

  function saveWorkday() {
    setSaveError("");
    answered = true;
    setStep("look");
    workdaySave = props.store.onboardingStep("workday", { preferences: workday(), at: "look" }).then(
      () => true,
      (e) => {
        setSaveError((e as Error)?.message || "Couldn't save the workday. Try again.");
        setStep("workday");
        return false;
      }
    );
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

  const projectNames = () => [...new Set(projects().map((p) => p.trim()).filter(Boolean))];

  function editProjects(next: string[]) {
    projectsEdited = true;
    setProjects(next);
    suggestCards();
  }

  let projectList: HTMLDivElement | undefined;
  function addProject() {
    editProjects([...projects(), ""]);
    queueMicrotask(() => [...(projectList?.querySelectorAll<HTMLInputElement>(".onb-project input") || [])].at(-1)?.focus());
  }

  function toggleCard(kind: string, on: boolean) {
    cardsEdited = true;
    setCards(on ? [...cards(), kind] : cards().filter((k) => k !== kind));
  }

  // Lands on Today. A failed finish leaves the person on the summary. The
  // answers go again in case their background save failed, since the server
  // picks the sample content from them.
  async function finish(names: string[], withStarter: boolean, dashboard: ReturnType<typeof dashboardFor>) {
    setFinishing(true);
    if (workdaySave && !(await workdaySave)) {
      setFinishing(false);
      return;
    }
    if (dashboard) void props.store.updatePreferences({ today_dashboard: dashboard });
    location.hash = "#/today";
    if (!(await attempt(() => props.store.onboardingStep("first", { projects: names, starter: withStarter, answers: answers() })))) setFinishing(false);
  }

  const openToday = () => finish(projectNames(), starter(), dashboardFor(cards()));
  const skip = () => finish([], false, null);

  let heading: HTMLHeadingElement | undefined;
  createEffect(on(step, () => queueMicrotask(() => heading?.focus()), { defer: true }));

  const title = () => ({
    about: firstName() ? `Welcome, ${firstName()}` : "Welcome",
    workday: "Your workday",
    look: "Look",
    first: "Projects and Today",
    summary: "Check your setup"
  })[step()];

  const field = (f: PreferenceField, value: () => unknown, onChange: (value: unknown) => void) => {
    const control = <PreferenceControl field={f} value={value()} onChange={onChange} />;
    if (SINGLE_CONTROLS.has(f.type)) return <label class="field"><span class="label">{f.label}</span>{control}</label>;
    const id = `onb-${f.key}`;
    return <div class="field" role="group" aria-labelledby={id}><span class="label" id={id}>{f.label}</span>{control}</div>;
  };

  const actions = (primary: JSX.Element, back?: Step, canSkip = true) => (
    <>
      <div class="row onb-actions">
        {primary}
        <Show when={back}><Button variant="ghost" size="sm" onClick={() => go(back!)} disabled={finishing()}>Back</Button></Show>
        <Button variant="ghost" size="sm" onClick={signOut}>Sign out</Button>
      </div>
      <Show when={canSkip}>
        <Button variant="link" size="sm" class="onb-skip" onClick={skip} disabled={finishing()}>Skip setup and go to Today</Button>
      </Show>
    </>
  );

  const index = () => STEPS.indexOf(step());
  const lookName = () => preset()?.name || "Custom";
  const cardNames = () => CARD_CHOICES.filter((c) => cards().includes(c.kind)).map((c) => c.name);
  const timeFormat = () => workday().time_format;

  const summary = () => [
    { label: "Workday", value: `${daysText(workday().work_days)}, ${clock(workday().work_start, timeFormat())}–${clock(workday().work_end, timeFormat())}`, step: "workday" as Step },
    { label: "Look", value: lookName(), step: "look" as Step },
    { label: "Projects", value: projectNames().join(", ") || "None", step: "first" as Step },
    { label: "Today", value: cardNames().join(", ") || "No cards", step: "first" as Step },
    { label: "Sample content", value: starter() ? capitalize(starterContent(uses())) : "None", step: "first" as Step }
  ];

  return (
    <div class="gate onb-gate">
      <DuskField class="gate-art" />
      <div class="gate-main"><div class="card wide onboarding">
        <div class="progress" aria-hidden="true">
          <For each={STEPS}>{(_, i) => <i classList={{ on: i() <= index() }} />}</For>
        </div>
        <p class="sr-only">Step {index() + 1} of {STEPS.length}</p>
        <h1 ref={heading} tabindex="-1">{title()}</h1>
        <div class="brand">{store().workspaceName}</div>
        <Show when={loadError()}>
          <div class="row onb-load-error" role="alert">
            <span class="error">{loadError()}</span>
            <Button variant="outline" size="sm" onClick={load}>Try again</Button>
          </div>
        </Show>
        <Switch>
          <Match when={step() === "about"}>
            <div class="stack">
              <fieldset class="onb-question">
                <legend class="label">What will you use Aquamarine for?</legend>
                <div class="choices">
                  <For each={USES}>{(u) => (
                    <label>
                      <input type="checkbox" checked={uses().includes(u.id)} onChange={(e) => toggleUse(u.id, e.currentTarget.checked)} />
                      <Show when={uses().includes(u.id)}><Check size={14} aria-hidden="true" /></Show>
                      {u.label}
                    </label>
                  )}</For>
                </div>
              </fieldset>
              <fieldset class="onb-question">
                <legend class="label">Usual hours</legend>
                <div class="choices">
                  <For each={HOURS}>{(h) => (
                    <label>
                      <input type="radio" name="onb-hours" checked={hours() === h.id} onChange={() => pickHours(h.id)} />
                      <Show when={hours() === h.id}><Check size={14} aria-hidden="true" /></Show>
                      {h.label}
                      <span class="onb-time">{clock(h.work_start, timeFormat())}–{clock(h.work_end, timeFormat())}</span>
                    </label>
                  )}</For>
                </div>
              </fieldset>
              {actions(<Button onClick={() => go("workday")}>Next</Button>)}
            </div>
          </Match>
          <Match when={step() === "workday"}>
            <div class="stack">
              <Show when={saveError()}><div class="error" role="alert">{saveError()}</div></Show>
              <For each={WORKDAY_FIELDS}>{(f) => field(f, () => workday()[f.key], (value) => setWorkday({ ...workday(), [f.key]: value }))}</For>
              {actions(<Button onClick={saveWorkday}>Next</Button>, "about")}
            </div>
          </Match>
          <Match when={step() === "look"}>
            <div class="stack">
              {field(MODE, scheme, pickScheme)}
              <For each={[{ label: "Colours", style: false }, { label: "Styles", style: true }]}>{(g) => (
                <div class="field">
                  <span class="label">{g.label}</span>
                  <div class="preset-grid" role="group" aria-label={g.label}>
                    <For each={schemePresets().filter((p) => isStyle(p) === g.style)}>{(p) => (
                      <PresetButton preset={p} label={p.name} pressed={preset()?.id === p.id || (preset()?.base === "system" && preset()?.family === p.family)} onClick={() => saveLook(presetPrefs(p))} />
                    )}</For>
                  </div>
                </div>
              )}</For>
              <For each={LOOK_FIELDS}>{(f) => field(f, () => store().preferences[f.key], (value) => saveLook({ [f.key]: value }))}</For>
              {actions(<Button onClick={() => go("first")}>Next</Button>, "workday")}
            </div>
          </Match>
          <Match when={step() === "first"}>
            <div class="stack">
              <fieldset class="onb-question">
                <legend class="label">Projects</legend>
                <div class="stack tight" ref={projectList}>
                  <Index each={projects()}>{(name, i) => (
                    <div class="onb-project">
                      <input
                        type="text"
                        maxlength={80}
                        aria-label={`Project ${i + 1}`}
                        value={name()}
                        onInput={(e) => editProjects(projects().map((p, j) => (j === i ? e.currentTarget.value : p)))}
                      />
                      <button type="button" class="icon-btn" aria-label={`Remove ${name().trim() || `project ${i + 1}`}`} onClick={() => editProjects(projects().filter((_, j) => j !== i))}>
                        <X size={16} aria-hidden="true" />
                      </button>
                    </div>
                  )}</Index>
                  <Show when={projects().length < MAX_PROJECTS}>
                    <div><Button variant="outline" size="sm" onClick={addProject}>Add project</Button></div>
                  </Show>
                </div>
              </fieldset>
              <fieldset class="onb-question">
                <legend class="label">On Today</legend>
                <div class="onb-cards">
                  <For each={CARD_CHOICES}>{(c) => (
                    <label class="check">
                      <input type="checkbox" checked={cards().includes(c.kind)} onChange={(e) => toggleCard(c.kind, e.currentTarget.checked)} />
                      {c.name}
                    </label>
                  )}</For>
                </div>
              </fieldset>
              <label class="check">
                <input type="checkbox" checked={starter()} onChange={(e) => setStarter(e.currentTarget.checked)} />
                Add {starterContent(uses())}
              </label>
              {actions(<Button onClick={() => go("summary")}>Next</Button>, "look")}
            </div>
          </Match>
          <Match when={step() === "summary"}>
            <div class="stack">
              <dl class="onb-summary">
                <For each={summary()}>{(row) => (
                  <div>
                    <dt>{row.label}</dt>
                    <dd>{row.value}</dd>
                    <dd><Button variant="link" size="sm" class="onb-change" onClick={() => go(row.step)} disabled={finishing()} aria-label={`Change ${row.label.toLowerCase()}`}>Change</Button></dd>
                  </div>
                )}</For>
              </dl>
              {actions(
                <Button onClick={openToday} disabled={finishing()}>
                  <Show when={finishing()}><span class="spinner" aria-hidden="true" /></Show>
                  Open Today
                </Button>,
                "first",
                false
              )}
            </div>
          </Match>
        </Switch>
      </div></div>
    </div>
  );
}
