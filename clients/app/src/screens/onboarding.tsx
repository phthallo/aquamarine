import { createEffect, createSignal, For, Index, Show, Switch, Match, on, type JSX } from "solid-js";
import { Check, X } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { AiProvider, OnboardingStep, OnboardingUpdate } from "../types";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { TextField, TextFieldInput, TextFieldLabel } from "~/ui/text-field";
import { Switch as Toggle, SwitchControl, SwitchLabel, SwitchThumb } from "~/ui/switch";
import { AppPreview, SAMPLE_DAY, type PreviewDay } from "~/ui/app_preview";
import { attempt, errorText } from "../notify";
import { confirmLeave } from "./confirm";
import { Gate, GateFoot, SetupSteps } from "./gate";
import { PREFERENCE_GROUPS } from "../preference_fields.js";
import { PreferenceControl, fieldsFor, type PreferenceField } from "./preference_control";
import { fileName } from "../vault";
import { PRESETS, activeScheme, isStyle, matchingPreset, presetPrefs, schemePreset, type Scheme } from "../theme";
import { PresetButton } from "./settings/theme";
import { HOURS, USES, clock, hoursPreset, starterContent, suggestedProjects, type Hours, type SetupStep, type SetupUpdate, type Use } from "../onboarding_plan";
import { CRASH_HINT, CRASH_QUESTION } from "../crash_queue";
import "../styles/onboarding.css";

// First run of a new workspace: what it is for and the usual hours, the
// person's own model if they connect one, the look, then projects and
// sample content. Beside each step is the app as the answers so far would
// make it. The first answers pre-fill the later steps and are saved, so a
// resumed onboarding suggests the same. The hours save in the background on
// Next, look changes as they are made, and finishing creates the projects
// and marks the workspace onboarded.

type Step = "welcome" | "model" | "look" | "first";
const STEPS: Step[] = ["welcome", "model", "look", "first"];
// The server's name for each step; the first one saves the workday.
const SERVER_STEP: Record<Step, SetupStep> = { welcome: "workday", model: "model", look: "look", first: "first" };
const MAX_PROJECTS = 5;
const MODEL_PLACEHOLDER = "claude-sonnet-5-5";

// On desktop every workspace has its own folder of Markdown files, chosen
// before anything else. A new folder is named after the workspace; an
// existing one keeps its notes, which become pages.
export function WorkspaceFolder(props: { store: Store }) {
  const store = useStore(props.store);
  const [busy, setBusy] = createSignal(false);
  const name = () => store().workspaceName || store().accounts.find((a) => a.id === store().accountId)?.name || "";

  async function choose(create: boolean) {
    const vault = props.store.vault;
    const picked = await vault.fs.pickFolder(create ? "Choose where to make the workspace folder" : "Choose the workspace folder", !create);
    if (!picked) return;
    setBusy(true);
    await attempt(async () => vault.open(create ? await vault.fs.createFolder(picked, fileName(name())) : picked));
    setBusy(false);
  }

  return (
    <Gate preview={<AppPreview day={{ ...SAMPLE_DAY, workspace: name() }} highlight="notes" />}>
      <SetupSteps at={1} />
      <h1>Workspace folder</h1>
      <div class="brand">{name()}</div>
      <div class="stack">
        <span class="muted">Your notes are saved here as Markdown files. Notes already in the folder are kept.</span>
        <div class="row">
          <Button size="lg" onClick={() => choose(true)} disabled={busy() || !name()}>New folder</Button>
          <Button size="lg" variant="outline" onClick={() => choose(false)} disabled={busy()}>Use existing folder</Button>
          <Show when={props.store.vault.fs?.optional}>
            <Button size="lg" variant="ghost" onClick={() => props.store.vault.skip()} disabled={busy()}>Skip</Button>
          </Show>
        </div>
        <Show when={props.store.vault.fs?.optional}>
          <span class="muted">If you skip, your notes are kept only on the Aquamarine server at {store().server}, with no copy as files on this phone. You can choose a folder later in Settings.</span>
        </Show>
      </div>
      <GateFoot store={props.store} />
    </Gate>
  );
}

const WORKDAY_FIELDS = fieldsFor(PREFERENCE_GROUPS as { fields: PreferenceField[] }[], ["work_start", "work_end", "work_days", "timezone", "time_format", "week_start"]);
const LOOK_FIELDS = fieldsFor(PREFERENCE_GROUPS as { fields: PreferenceField[] }[], ["font"]);
const MODE: PreferenceField = { key: "theme", label: "Mode", type: "segment", options: [["light", "Light"], ["dark", "Dark"]] };
const SINGLE_CONTROLS = new Set(["time", "select", "timezone", "number", "text"]);

export function Onboarding(props: { store: Store }) {
  const store = useStore(props.store);
  const api = () => props.store.api;
  const [step, setStep] = createSignal<Step>("welcome");
  const [uses, setUses] = createSignal<Use[]>([]);
  const [hours, setHours] = createSignal<Hours | null>(null);
  const [workday, setWorkday] = createSignal<Record<string, unknown>>(
    Object.fromEntries(WORKDAY_FIELDS.map((f) => [f.key, props.store.preferences[f.key]]))
  );
  const [moreHours, setMoreHours] = createSignal(false);
  const [projects, setProjects] = createSignal<string[]>([]);
  // Suggestions follow the first answers until the step they fill is edited.
  let projectsEdited = false;
  const [starter, setStarter] = createSignal(true);
  // Asked once per person: someone making a second workspace has answered.
  // Off unless they turn it on.
  const askCrashReports = props.store.diagnosticsConsent == null;
  const [crashReports, setCrashReports] = createSignal(false);
  const [saveError, setSaveError] = createSignal("");
  const [finishing, setFinishing] = createSignal(false);
  const [loadError, setLoadError] = createSignal("");
  let answered = false;
  let workdaySave: Promise<boolean> | null = null;

  // "Connect your model". `existing` is the model the person had in use
  // before onboarding, which this step leaves alone; `made` is what this
  // step turned on or added, undone when they skip it after all.
  const [modelChoice, setModelChoice] = createSignal<"skip" | "connect">("skip");
  const [modelName, setModelName] = createSignal("");
  const [modelKey, setModelKey] = createSignal("");
  const [modelError, setModelError] = createSignal("");
  const [connecting, setConnecting] = createSignal(false);
  const [existing, setExisting] = createSignal<AiProvider | null>(null);
  const [connected, setConnected] = createSignal<AiProvider | null>(null);
  let made: { provider?: string; aiOn?: boolean; tested?: string } = {};

  const firstName = () => (store().me?.user.name || "").trim().split(/\s+/)[0];

  // The page opens on the first step at once; the server says whether
  // another device got further and what was answered there.
  async function load() {
    setLoadError("");
    try {
      const [state, ai] = await Promise.all([props.store.onboarding(), api().aiSettings().catch(() => null)]);
      if (answered) return;
      const inUse = ai?.ai_enabled ? ai.providers.find((p) => p.selected) ?? ai.providers[0] : undefined;
      if (inUse) {
        setExisting(inUse);
        setModelChoice("connect");
      }
      if (state.answers) {
        setHours(hoursPreset(state.answers.hours as Hours)?.id ?? null);
        applyUses(state.answers.uses as Use[]);
      }
      if (state.step !== "workday" && (STEPS as string[]).includes(state.step)) setStep(state.step as Step);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }
  load();

  // Turns "Use AI" on, adds the model and tests it, in that order: the test
  // needs "Use AI". A retry after a failed test changes the model it added.
  async function nextFromModel() {
    if (connecting()) return;
    setModelError("");
    if (modelChoice() === "skip") {
      void undoModel();
      return go(next("model"));
    }
    const name = modelName().trim();
    const key = modelKey().trim();
    if (!made.provider && existing()) return go(next("model"));
    if (made.provider && made.tested === name && !key) return go(next("model"));
    if (!name || (!key && !made.provider)) return setModelError("Enter the model and the API key.");
    setConnecting(true);
    try {
      if (!props.store.aiEnabled) {
        await api().updateAiSettings({ ai_enabled: true });
        props.store.setAiEnabled(true);
        made.aiOn = true;
      }
      const attrs = { name, model: name, ...(key ? { api_key: key } : {}) };
      const provider = made.provider
        ? await api().updateAiProvider(made.provider, attrs)
        : await api().createAiProvider({ ...attrs, kind: "anthropic", selected: true });
      made.provider = provider.id;
      setConnected(provider);
      await api().testAiProvider(provider.id);
      made.tested = name;
      setModelKey("");
      go(next("model"));
    } catch (e) {
      setModelError(errorText(e));
    } finally {
      setConnecting(false);
    }
  }

  async function undoModel() {
    const { provider, aiOn } = made;
    made = {};
    setConnected(null);
    if (provider) await attempt(() => api().deleteAiProvider(provider));
    if (aiOn && (await attempt(() => api().updateAiSettings({ ai_enabled: false })))) props.store.setAiEnabled(false);
  }

  async function signOut() {
    if (await confirmLeave(props.store, "Sign out")) props.store.signOut();
  }

  // The step is recorded so another device opens onboarding where this one
  // is; failing to record it only loses that, so it fails quietly.
  function go(to: Step) {
    answered = true;
    setStep(to);
    if (to !== "welcome") api().updateOnboarding(null, { at: SERVER_STEP[to] }).catch(() => {});
  }
  const next = (from: Step) => STEPS[STEPS.indexOf(from) + 1];
  // Store.onboardingStep's types in store.ts and types.ts predate the model
  // and question steps.
  const saveStep = (at: SetupStep, body: SetupUpdate) => props.store.onboardingStep(at as OnboardingStep, body as OnboardingUpdate);

  const answers = () => ({ uses: uses(), hours: hours() });

  function applyUses(next: Use[]) {
    setUses(USES.map((u) => u.id).filter((u) => next.includes(u)));
    if (!projectsEdited) setProjects(suggestedProjects(uses()));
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

  // The first step's answers and hours save together, in the background:
  // the look step opens at once, and a failed save brings the person back.
  function saveWelcome() {
    setSaveError("");
    answered = true;
    setStep("model");
    workdaySave = saveStep("workday", { preferences: workday(), answers: answers(), at: "model" }).then(
      () => true,
      (e) => {
        setSaveError(errorText(e));
        setStep("welcome");
        return false;
      }
    );
  }

  // The look step does not take `accent`, which a preset resets.
  function saveLook({ accent: _accent, ...preferences }: Record<string, unknown>) {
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
  }

  let projectList: HTMLDivElement | undefined;
  function addProject() {
    editProjects([...projects(), ""]);
    queueMicrotask(() => [...(projectList?.querySelectorAll<HTMLInputElement>(".onb-project input") || [])].at(-1)?.focus());
  }

  // Lands on Today. A failed finish leaves the person on the last step. The
  // answers go again in case their background save failed, since the server
  // picks the sample content from them.
  // `asked`: the person saw the crash report switch. Skipping leaves the
  // question unanswered, so it is asked later in a notice.
  // Skipping (`skip: true`) creates nothing and keeps none of the answers.
  async function finish(body: SetupUpdate, asked: boolean) {
    setFinishing(true);
    if (workdaySave && !(await workdaySave)) {
      setFinishing(false);
      return;
    }
    if (asked && askCrashReports) void attempt(() => props.store.setDiagnosticsConsent(crashReports() ? "granted" : "declined"));
    location.hash = "#/today";
    if (!(await attempt(() => saveStep("first", { ...body, answers: answers() })))) setFinishing(false);
  }

  const openToday = () => finish({ projects: projectNames(), starter: starter() }, true);
  function skip() {
    void undoModel();
    finish({ skip: true }, false);
  }

  let heading: HTMLHeadingElement | undefined;
  createEffect(on(step, () => queueMicrotask(() => heading?.focus()), { defer: true }));

  const title = () => ({
    welcome: firstName() ? `Welcome, ${firstName()}` : "Welcome",
    model: "Connect your model",
    look: "Appearance",
    first: "Projects"
  })[step()];

  const timeFormat = () => workday().time_format;

  // The workspace as these answers make it: its hours, and the sample
  // content the server will add, or none.
  const previewDay = (): PreviewDay => {
    const sample = starter() ? starterContent(uses()) : { notes: [], tasks: [], routines: [] };
    return {
      workspace: store().workspaceName,
      notes: sample.notes,
      tasks: sample.tasks,
      routines: sample.routines,
      work_start: String(workday().work_start || "09:00"),
      work_end: String(workday().work_end || "17:00"),
      time_format: String(timeFormat() || "24h")
    };
  };

  const field = (f: PreferenceField, value: () => unknown, onChange: (value: unknown) => void) => {
    const control = <PreferenceControl field={f} value={value()} onChange={onChange} />;
    if (SINGLE_CONTROLS.has(f.type)) return <label class="field"><span class="label">{f.label}</span>{control}</label>;
    const id = `onb-${f.key}`;
    return <div class="field" role="group" aria-labelledby={id}><span class="label" id={id}>{f.label}</span>{control}</div>;
  };

  const actions = (primary: JSX.Element) => <div class="row gate-actions">{primary}</div>;

  const index = () => STEPS.indexOf(step());
  const back = () => STEPS[index() - 1];

  return (
    <Gate wide phone={step() === "first"} preview={<AppPreview day={previewDay()} />}>
      <div class="onboarding">
        <SetupSteps at={2} />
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
          <Match when={step() === "welcome"}>
            <div class="stack">
              <Show when={saveError()}><div class="error" role="alert">{saveError()}</div></Show>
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
                <Show when={moreHours()} fallback={
                  <div><Button variant="link" size="sm" class="h-auto p-0" aria-expanded="false" onClick={() => setMoreHours(true)}>Change days, time zone or week start</Button></div>
                }>
                  <div class="stack onb-workday">
                    <For each={WORKDAY_FIELDS}>{(f) => field(f, () => workday()[f.key], (value) => { answered = true; setWorkday({ ...workday(), [f.key]: value }); })}</For>
                  </div>
                </Show>
              </fieldset>
              {actions(<Button size="lg" onClick={saveWelcome}>Next</Button>)}
            </div>
          </Match>
          <Match when={step() === "model"}>
            <div class="stack">
              <label class="onb-card" classList={{ on: modelChoice() === "skip" }}>
                <input type="radio" name="onb-model" checked={modelChoice() === "skip"} onChange={() => setModelChoice("skip")} />
                <span class="onb-card-title">Skip for now</span>
                <span class="onb-card-text">Four questions, each answer kept as typed.</span>
              </label>
              <div class="onb-card" classList={{ on: modelChoice() === "connect" }}>
                <label class="onb-card-pick">
                  <input type="radio" name="onb-model" checked={modelChoice() === "connect"} onChange={() => setModelChoice("connect")} />
                  <span class="onb-card-title">Connect a model</span>
                  <span class="onb-card-text">Asks one follow-up per answer and adds short facts. Remove any.</span>
                </label>
                <Show when={modelChoice() === "connect"}>
                  <Show when={!existing()} fallback={<span class="onb-card-text onb-card-fields">{existing()!.model}</span>}>
                    <div class="onb-card-fields">
                      <TextField class="field" value={modelName()} onChange={setModelName}>
                        <TextFieldLabel>Model</TextFieldLabel>
                        <TextFieldInput type="text" placeholder={MODEL_PLACEHOLDER} autocomplete="off" />
                      </TextField>
                      <TextField class="field" value={modelKey()} onChange={setModelKey}>
                        <TextFieldLabel>API key</TextFieldLabel>
                        <TextFieldInput type="password" autocomplete="off" />
                      </TextField>
                      <span class="muted">Only you can use this key.</span>
                    </div>
                  </Show>
                </Show>
              </div>
              <Show when={modelError()}><div class="error" role="alert">{modelError()}</div></Show>
              {actions(
                <Button size="lg" onClick={nextFromModel} disabled={connecting()}>
                  <Show when={connecting()}><span class="spinner" aria-hidden="true" /></Show>
                  Next
                </Button>
              )}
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
              {actions(<Button size="lg" onClick={() => go("first")}>Next</Button>)}
            </div>
          </Match>
          <Match when={step() === "first"}>
            <div class="stack">
              <fieldset class="onb-question">
                <legend class="sr-only">Projects</legend>
                <div class="stack tight" ref={projectList}>
                  <Index each={projects()}>{(name, i) => (
                    <div class="onb-project">
                      <TextField class="field" value={name()} onChange={(value) => editProjects(projects().map((p, j) => (j === i ? value : p)))}>
                        <TextFieldInput type="text" maxlength={80} aria-label={`Project ${i + 1}`} />
                      </TextField>
                      <IconButton label={`Remove ${name().trim() || `project ${i + 1}`}`} onClick={() => editProjects(projects().filter((_, j) => j !== i))}>
                        <X size={16} aria-hidden="true" />
                      </IconButton>
                    </div>
                  )}</Index>
                  <Show when={projects().length < MAX_PROJECTS}>
                    <div><Button variant="outline" size="sm" onClick={addProject}>Add project</Button></div>
                  </Show>
                </div>
              </fieldset>
              <Toggle class="onb-starter" checked={starter()} onChange={setStarter}>
                <SwitchControl><SwitchThumb /></SwitchControl>
                <SwitchLabel>Add sample tasks and notes</SwitchLabel>
              </Toggle>
              <Show when={askCrashReports}>
                <div class="stack tight">
                  <Toggle class="onb-starter" checked={crashReports()} onChange={setCrashReports}>
                    <SwitchControl><SwitchThumb /></SwitchControl>
                    <SwitchLabel>{CRASH_QUESTION}</SwitchLabel>
                  </Toggle>
                  <p class="muted">{CRASH_HINT}</p>
                </div>
              </Show>
              {actions(
                <Button size="lg" onClick={openToday} disabled={finishing()}>
                  <Show when={finishing()}><span class="spinner" aria-hidden="true" /></Show>
                  Open Today
                </Button>
              )}
            </div>
          </Match>
        </Switch>
        <div class="gate-foot">
          <Show when={back()}><Button variant="ghost" size="sm" onClick={() => go(back()!)} disabled={finishing() || connecting()}>Back</Button></Show>
          <div class="row">
            <Show when={step() !== "first"}>
              <Button variant="link" size="sm" class="h-auto p-0" onClick={skip} disabled={finishing() || connecting()}>Skip setup and go to Today</Button>
            </Show>
            <Button variant="ghost" size="sm" onClick={signOut}>Sign out</Button>
          </div>
        </div>
      </div>
    </Gate>
  );
}
