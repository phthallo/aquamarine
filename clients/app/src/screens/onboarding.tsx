import { createEffect, createSignal, For, Index, Show, Switch, Match, on, onCleanup, type JSX } from "solid-js";
import { Check, X } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { AiProvider, OnboardingStep, OnboardingUpdate } from "../types";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { TextField, TextFieldInput, TextFieldLabel } from "~/ui/text-field";
import { Switch as Toggle, SwitchControl, SwitchDescription, SwitchLabel, SwitchThumb } from "~/ui/switch";
import { PersonPicture, type PictureProject } from "~/ui/person_picture";
import { fmtTimeOfDay } from "../format";
import { attempt, errorText } from "../notify";
import { confirmLeave } from "./confirm";
import { Gate, GateFoot, SetupSteps } from "./gate";
import { PREFERENCE_GROUPS } from "../preference_fields.js";
import { PreferenceControl, fieldsFor, type PreferenceField } from "./preference_control";
import { fileName } from "../vault";
import { PRESETS, activeScheme, isStyle, matchingPreset, presetPrefs, schemePreset, type Scheme } from "../theme";
import { PresetButton } from "./settings/theme";
import { CalendarFeeds } from "./settings/calendar_feeds";
import { ProviderConnect } from "./settings/connections";
import { Import } from "./settings/import";
import {
  ANSWER_MAX, HOURS, QUESTIONS, USES, answerNames, answerProjects, hoursPreset, mergeFacts, normalise, suggestedProjects, uniqueFacts,
  type DraftTask, type Fact, type FollowUp, type Hours, type MemberAnswers, type Question, type SetupStep, type SetupUpdate, type Use
} from "../onboarding_plan";
import { CRASH_HINT, CRASH_QUESTION } from "../crash_queue";
import { hostFor } from "../extensions/hosts";
import "../styles/onboarding.css";

// First run of a new workspace: what it is for and the usual hours, the
// person's own model if they connect one, four questions about them, the
// look, then projects and sample content. Beside each step a picture of the
// person builds from the answers. The answers are saved as they are given,
// so another device resumes where this one stopped, and finishing creates
// the projects and marks the workspace onboarded.
// A workspace switched to from another in this session gets the same steps,
// with the hours from that workspace and a way back to it.

type Step = "welcome" | "model" | "about" | "look" | "first";
const STEPS: Step[] = ["welcome", "model", "about", "look", "first"];
// The server's name for each step; the first one saves the workday.
const SERVER_STEP: Record<Step, SetupStep> = { welcome: "workday", model: "model", about: "about", look: "look", first: "first" };
const MAX_PROJECTS = 5;
const PERSONAL = "personal";
const MODEL_PLACEHOLDER = "claude-sonnet-5-5";
const NO_ANSWERS: MemberAnswers = { working_on: null, days: null, dropping: null, people: null };

// On desktop every workspace has its own folder of Markdown files, chosen
// before anything else. A new folder is named after the workspace; an
// existing one keeps its notes, which become pages.
export function WorkspaceFolder(props: { store: Store }) {
  const store = useStore(props.store);
  const [busy, setBusy] = createSignal(false);
  const name = () => store().workspaceName || store().accounts.find((a) => a.id === store().accountId)?.name || "";
  const previous = () => cameFrom(store());

  async function choose(create: boolean) {
    const vault = props.store.vault;
    const picked = await vault.fs.pickFolder(create ? "Choose where to make the workspace folder" : "Choose the workspace folder", !create);
    if (!picked) return;
    setBusy(true);
    await attempt(async () => vault.open(create ? await vault.fs.createFolder(picked, fileName(name())) : picked));
    setBusy(false);
  }

  return (
    <Gate picture={<PersonPicture name={store().me?.user.name || ""} workspace={name()} />} foot={() => (
      <Show when={previous()} fallback={<GateFoot store={props.store} />}>{(from) => (
        <div class="gate-foot">
          <Button variant="ghost" size="sm" onClick={() => attempt(() => props.store.switchWorkspace(from().id))}>Back to {from().name}</Button>
        </div>
      )}</Show>
    )}>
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
    </Gate>
  );
}

// The workspace this one was switched to from, while the person still has it.
function cameFrom(store: Store) {
  const from = store.switchedFrom;
  return from && from.id !== store.accountId && store.accounts.some((a) => a.id === from.id) ? from : null;
}

const WORKDAY_FIELDS = fieldsFor(PREFERENCE_GROUPS as { fields: PreferenceField[] }[], ["work_start", "work_end", "work_days", "timezone", "time_format", "week_start"]);
const LOOK_FIELDS = fieldsFor(PREFERENCE_GROUPS as { fields: PreferenceField[] }[], ["font"]);
const MODE: PreferenceField = { key: "theme", label: "Mode", type: "segment", options: [["light", "Light"], ["dark", "Dark"]] };
const SINGLE_CONTROLS = new Set(["time", "select", "timezone", "number", "text"]);
// Without a model these answers are split as written (answerProjects, answerNames).
const SPLIT_HINT: Partial<Record<string, string>> = { working_on: "One per line, or separated by commas", people: "Names, separated by commas" };

function matchingHours(workday: Record<string, unknown>): Hours | null {
  const days = Array.isArray(workday.work_days) ? workday.work_days.join() : "";
  return HOURS.find((h) => h.work_start === workday.work_start && h.work_end === workday.work_end && h.work_days.join() === days)?.id ?? null;
}

// Where a provider's requests go, for the line that says so.
function providerHost(p: AiProvider) {
  try {
    return new URL(p.base_url || p.endpoint).host;
  } catch {
    return p.kind === "anthropic" ? "api.anthropic.com" : "";
  }
}

export function Onboarding(props: { store: Store }) {
  const store = useStore(props.store);
  const api = () => props.store.api;
  // Fixed when the step opens: a switch made later starts a new onboarding.
  const from = cameFrom(props.store);
  const previous = () => cameFrom(store());
  // Joined a workspace someone else set up: only their own steps, and
  // nothing written to the workspace's onboarding.
  const joining = props.store.needsMemberSetup;
  // A joining member's "first" step holds only the model's drafted tasks.
  const steps: Step[] = joining ? ["model", "about", "first"] : STEPS;
  const [step, setStep] = createSignal<Step>(steps[0]);
  const [uses, setUses] = createSignal<Use[]>([]);
  const workdayFrom = (prefs: Record<string, unknown>) => Object.fromEntries(WORKDAY_FIELDS.map((f) => [f.key, prefs[f.key]]));
  // A new workspace starts in this device's time zone, even when its hours
  // come from the last workspace: that zone may have been set elsewhere.
  const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [workday, setWorkday] = createSignal<Record<string, unknown>>({
    ...workdayFrom(from ? from.preferences : props.store.preferences),
    ...(deviceZone ? { timezone: deviceZone } : {})
  });
  // The hours brought from the last workspace, or a new workspace's default
  // weekday hours, show as their choice when one matches.
  const [hours, setHours] = createSignal<Hours | null>(matchingHours(workday()));
  const [moreHours, setMoreHours] = createSignal(false);
  const [bringing, setBringing] = createSignal(false);
  // Under the last question, the ways in this person can use: calendar feeds
  // and Todoist for a manager, Todoist only when this server can connect it.
  const [todoist, setTodoist] = createSignal(false);
  let askedConnections = false;
  createEffect(() => {
    if (askedConnections || !props.store.manager || qAt() !== QUESTIONS.length - 1) return;
    askedConnections = true;
    api().connections()
      .then((list) => setTodoist(list.some((p) => p.provider === "todoist" && (p.configured || !!p.connection))))
      .catch(() => {});
  });
  const bringLabel = () => {
    const ways = [...(props.store.manager ? ["a calendar"] : []), ...(todoist() ? ["Todoist"] : []), "notes"];
    return `Bring ${ways.length > 1 ? `${ways.slice(0, -1).join(", ")} or ${ways.at(-1)}` : ways[0]}`;
  };
  const [projects, setProjects] = createSignal<string[]>([]);
  // Suggestions follow the answers until the step they fill is edited.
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

  // "AI model (optional)". `existing` is the model the person had in use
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

  // The four questions. `asking` is the model's follow-up to the question
  // at `qAt`, shown in its place. `modelDown` is set once a model request
  // fails; the rest of setup goes on without the model.
  const [qAt, setQAt] = createSignal(0);
  const [asking, setAsking] = createSignal<string | null>(null);
  const [answers, setAnswers] = createSignal<MemberAnswers>(NO_ANSWERS);
  const [followUps, setFollowUps] = createSignal<Partial<Record<Question, FollowUp>>>({});
  const [facts, setFacts] = createSignal<Fact[]>([]);
  const [draft, setDraft] = createSignal("");
  const [thinking, setThinking] = createSignal(false);
  const [modelDown, setModelDown] = createSignal("");
  const [drafts, setDrafts] = createSignal<DraftTask[]>([]);
  const [added, setAdded] = createSignal<number[]>([]);
  // Each draft's project as an index into projects(), so renaming a project
  // keeps its drafts on it.
  const [draftLinks, setDraftLinks] = createSignal<(number | null)[]>([]);
  const [drafting, setDrafting] = createSignal(false);
  let drafted = false;
  // What the picture has drawn, so going back does not draw it again.
  const seen = new Set<string>();
  let restoring = false;

  const model = () => connected() ?? existing();
  const withModel = () => props.store.aiEnabled && !!model() && !modelDown();
  const question = () => QUESTIONS[qAt()];

  const firstName = () => (store().me?.user.name || "").trim().split(/\s+/)[0];

  // The page opens on the first step at once; the server says whether
  // another device got further and what was answered there.
  async function load() {
    setLoadError("");
    try {
      const [state, ai] = await Promise.all([props.store.onboarding(), api().aiSettings().catch(() => null)]);
      if (answered) return;
      restoring = true;
      const inUse = ai?.ai_enabled ? ai.providers.find((p) => p.selected) ?? ai.providers[0] : undefined;
      if (inUse) {
        setExisting(inUse);
        setModelChoice("connect");
      }
      if (state.answers && !joining) {
        // An extra workspace keeps the hours brought from the last one
        // until this one has its own.
        if (state.answers.hours) setHours(hoursPreset(state.answers.hours as Hours)?.id ?? null);
        applyUses(state.answers.uses as Use[]);
      }
      // The step saved is the workspace's, not a joining member's.
      const resumed = !joining && state.step !== "workday" && (STEPS as string[]).includes(state.step);
      if (resumed || (!joining && state.answers?.hours)) setWorkday(workdayFrom(props.store.preferences));
      if (state.member && !state.member.done) {
        setAnswers({ ...NO_ANSWERS, ...state.member.answers });
        setFollowUps(state.member.follow_ups);
        setFacts(uniqueFacts(state.member.facts));
        setDrafts(state.member.drafts ?? []);
        if (state.member.projects && !joining) {
          projectsEdited = true;
          setProjects(state.member.projects);
        }
        setAdded(state.member.added ?? []);
        setQAt(Math.min(Math.max(state.member.at, 0), QUESTIONS.length - 1));
      }
      if (resumed) {
        setStep(state.step as Step);
        if (state.step === "about") showQuestion(qAt(), false);
      }
      if (resumed && state.step === "first") openProjects();
      else if (!projectsEdited) setProjects(suggested());
    } catch (e) {
      setLoadError(errorText(e));
    } finally {
      restoring = false;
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
      setModelDown("");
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
    if (to === "about") showQuestion(qAt(), step() === "look" && !!followUps()[question().id]);
    if (to === "first") openProjects();
    setStep(to);
    if (to !== "welcome" && !joining) api().updateOnboarding(null, { at: SERVER_STEP[to] }).catch(() => {});
  }
  const next = (at: Step) => steps[steps.indexOf(at) + 1];
  // Store.onboardingStep's types in store.ts and types.ts predate the model
  // and question steps.
  const saveStep = (at: SetupStep, body: SetupUpdate) => props.store.onboardingStep(at as OnboardingStep, body as OnboardingUpdate);

  const workspaceAnswers = () => ({ uses: uses(), hours: hours() });
  // A follow-up left out keeps the server's saved one, so a dropped one goes as null.
  const member = () => ({
    at: qAt(),
    answers: answers(),
    follow_ups: Object.fromEntries(QUESTIONS.map((q) => [q.id, followUps()[q.id] ?? null])),
    facts: facts(),
    ...(drafts().length && { drafts: draftsNow(), added: added() })
  });
  // In the background, like the step reached; the finish sends them again.
  // Edited project names too, which the finish sends as `projects` instead.
  const saveMember = () => api().updateOnboarding(null, {
    member: { ...member(), ...(projectsEdited && !joining && { projects: projectNames() }) }
  }).catch(() => {});

  function applyUses(next: Use[]) {
    setUses(USES.map((u) => u.id).filter((u) => next.includes(u)));
    if (!projectsEdited) setProjects(suggested());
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
  // the next step opens at once, and a failed save brings the person back.
  function saveWelcome() {
    setSaveError("");
    answered = true;
    const to = next("welcome");
    if (to === "first") openProjects();
    setStep(to);
    workdaySave = saveStep("workday", { preferences: workday(), answers: workspaceAnswers(), at: SERVER_STEP[to] }).then(
      () => true,
      (e) => {
        setSaveError(errorText(e));
        setStep("welcome");
        return false;
      }
    );
  }

  // Questions ----------------------------------------------------------

  function showQuestion(i: number, followUp: boolean) {
    const id = QUESTIONS[i].id;
    const asked = followUp ? followUps()[id] : undefined;
    setQAt(i);
    setAsking(asked?.question ?? null);
    setDraft((asked ? asked.answer : answers()[id]) ?? "");
  }

  // Keeps the answer (none when skipped). With a model, an answer to a
  // question gets one follow-up in its place, and each answer replaces
  // the facts known for that question.
  async function answer(skipped: boolean) {
    if (thinking()) return;
    answered = true;
    const id = question().id;
    const text = skipped ? null : draft().trim().slice(0, ANSWER_MAX) || null;
    const followUp = asking();
    const changed = !followUp && text !== answers()[id];
    if (followUp) setFollowUps({ ...followUps(), [id]: { question: followUp, answer: text } });
    else setAnswers({ ...answers(), [id]: text });
    // A changed answer gets a new follow-up; the old one may ask about
    // something no longer said. No answer keeps nothing the model made of
    // an earlier one.
    if (changed || (!followUp && !text)) {
      const { [id]: _dropped, ...rest } = followUps();
      setFollowUps(rest);
    }
    if (!followUp && !text) setFacts(facts().filter((f) => f.question !== id));
    let ask: string | null = null;
    if (text && withModel()) {
      setThinking(true);
      try {
        // Only other questions' facts: this answer's own are made again.
        const known = facts().filter((f) => f.question !== id);
        const reply = await api().onboardingFollowUp({ question: id, answers: answers(), follow_ups: followUps(), facts: known });
        setFacts(mergeFacts(facts(), id, reply.facts));
        if (!followUp) ask = reply.follow_up;
      } catch {
        setModelDown(`${model()!.name} could not be reached. Setup continues with your answers.`);
      } finally {
        setThinking(false);
      }
    }
    if (ask) {
      setAsking(ask);
      setDraft("");
    } else if (qAt() < QUESTIONS.length - 1) {
      showQuestion(qAt() + 1, false);
    } else {
      void saveMember();
      return joining && !withModel() ? finish({ member: member() }, false) : go(next("about"));
    }
    void saveMember();
  }

  function backFromQuestion() {
    if (asking()) return showQuestion(qAt(), false);
    if (qAt() > 0) return showQuestion(qAt() - 1, !!followUps()[QUESTIONS[qAt() - 1].id]);
    go("model");
  }

  function removeFact(fact: Fact) {
    setFacts(facts().filter((f) => f !== fact));
    void saveMember();
  }

  // A project or person, under every question that named it.
  function removeFacts(kind: "project" | "person", name: string) {
    setFacts(facts().filter((f) => !(f.kind === kind && normalise(f.value?.name || "") === normalise(name))));
    void saveMember();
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

  // Projects -----------------------------------------------------------

  // What the model made of the answers, where it answered; otherwise the
  // fixed rules of answerProjects for the first answer, and each
  // comma-separated name in the last a person. With a model, removing the
  // last project leaves none rather than the raw answer's lines.
  const factsOf = (kind: Fact["kind"]) => facts().filter((f) => f.kind === kind);
  const answeredProjects = (): PictureProject[] => {
    const named = factsOf("project").flatMap((f) => {
      const name = f.value?.name;
      return name ? [{ name, ends: f.value?.ends ?? null, remove: () => removeFacts("project", name) }] : [];
    });
    return named.length || withModel() ? named : answerProjects(answers().working_on).map((name) => ({ name }));
  };
  const answeredPeople = () => {
    const named = factsOf("person").flatMap((f) => {
      const name = f.value?.name;
      return name ? [{ name, role: f.value?.role, remove: () => removeFacts("person", name) }] : [];
    });
    return named.length || withModel() ? named : answerNames(answers().people).map((name) => ({ name }));
  };
  const suggested = () => {
    const named = answeredProjects().map((p) => p.name);
    return (named.length ? [...new Set(named)] : suggestedProjects(uses())).slice(0, MAX_PROJECTS);
  };

  const projectNames = () => [...new Set(projects().map((p) => p.trim()).filter(Boolean))];

  // Saved once typing pauses, so a reload keeps the names.
  let projectsSave: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(projectsSave));
  function editProjects(next: string[]) {
    projectsEdited = true;
    setProjects(next);
    clearTimeout(projectsSave);
    projectsSave = setTimeout(() => void saveMember(), 500);
  }

  function removeProjectAt(i: number) {
    editProjects(projects().filter((_, j) => j !== i));
    setDraftLinks(draftLinks().map((l) => (l === i ? null : l != null && l > i ? l - 1 : l)));
  }

  const linkDrafts = (tasks: DraftTask[]) => tasks.map((t) => {
    const i = projects().findIndex((p) => p.trim() === t.project);
    return i < 0 ? null : i;
  });
  // Restored drafts keep their saved names until linked.
  const draftProject = (i: number) => {
    if (draftLinks().length !== drafts().length) return drafts()[i]?.project ?? null;
    const link = draftLinks()[i];
    return link == null ? null : projects()[link]?.trim() || null;
  };
  const draftsNow = () => drafts().map((t, i) => ({ ...t, project: draftProject(i) }));

  // The projects follow the answers until edited. With a model, it drafts
  // first tasks once, from the answers and these projects.
  // A joining member makes no projects in a workspace someone else set up.
  function openProjects() {
    if (!projectsEdited && !joining) setProjects(suggested());
    // Drafts saved before a reload are linked to these projects by name.
    if (drafts().length) {
      drafted = true;
      if (draftLinks().length !== drafts().length) setDraftLinks(linkDrafts(drafts()));
    }
    if (drafted || !withModel()) return;
    drafted = true;
    setDrafting(true);
    api().onboardingDraftTasks({ answers: answers(), follow_ups: followUps(), facts: facts(), projects: joining ? [] : projectNames() })
      .then((reply) => {
        setDrafts(reply.tasks);
        setDraftLinks(linkDrafts(reply.tasks));
        void saveMember();
      })
      .catch(() => setModelDown(`${model()!.name} could not be reached. Setup continues with your answers.`))
      .finally(() => setDrafting(false));
  }

  function toggleDraft(i: number) {
    setAdded(added().includes(i) ? added().filter((j) => j !== i) : [...added(), i]);
    void saveMember();
  }

  let projectList: HTMLDivElement | undefined;
  function addProject() {
    editProjects([...projects(), ""]);
    queueMicrotask(() => [...(projectList?.querySelectorAll<HTMLInputElement>(".onb-project input") || [])].at(-1)?.focus());
  }

  // Lands on Today. A failed finish leaves the person on the last step. The
  // answers go again in case their background save failed, since the server
  // picks the sample content from them and writes the member's answers
  // where the assistant reads them.
  // `asked`: the person saw the crash report switch. Skipping leaves the
  // question unanswered, so it is asked later in a notice.
  // Skipping (`skip: true`) creates nothing and keeps none of the answers.
  async function finish(body: SetupUpdate, asked: boolean) {
    setFinishing(true);
    if (workdaySave && !(await workdaySave)) {
      setFinishing(false);
      return;
    }
    // Skipped before the hours were saved: the time zone still follows this device.
    if (!from && !joining && !workdaySave && workday().timezone !== props.store.pref("timezone")) {
      void attempt(() => props.store.updatePreferences({ timezone: workday().timezone }));
    }
    if (asked && askCrashReports) void attempt(() => props.store.setDiagnosticsConsent(crashReports() ? "granted" : "declined"));
    location.hash = "#/today";
    if (!(await attempt(() => saveStep("first", joining ? body : { ...body, answers: workspaceAnswers() })))) setFinishing(false);
  }

  function openToday() {
    const names = joining ? [] : projectNames();
    const tasks = [...added()].sort((a, b) => a - b).map((i) => draftsNow()[i])
      .map((t) => ({ ...t, project: t.project && names.includes(t.project) ? t.project : null }));
    if (joining) return void finish({ ...(tasks.length ? { tasks } : {}), member: member() }, false);
    finish({ projects: names, starter: starter(), ...(tasks.length ? { tasks } : {}), member: member() }, true);
  }
  function skip() {
    void undoModel();
    finish({ skip: true }, false);
  }

  // The Personal tab reads the answers, so it is offered to a manager who
  // gave one. Turning it on installs it if needed and asks as Settings does.
  const personal = () => (store(), hostFor(props.store)?.states().find((s) => s.id === PERSONAL));
  const offerPersonal = () => (store(), !!hostFor(props.store)) && store().manager && Object.values(answers()).some(Boolean);
  async function togglePersonal(on: boolean) {
    const host = hostFor(props.store);
    if (!host) return;
    if (!on) return void attempt(() => host.disable(PERSONAL));
    await attempt(async () => {
      let manifest = host.installed.get(PERSONAL)?.manifest;
      if (!manifest) {
        const entry = (await host.index()).find((e) => e.id === PERSONAL);
        if (!entry) throw new Error("The Personal extension is not in the extension index.");
        manifest = await host.install(entry);
      }
      const { confirmEnable } = await import("./settings/extensions");
      await confirmEnable(host, manifest);
    });
  }

  let heading: HTMLHeadingElement | undefined;
  let answerBox: HTMLTextAreaElement | undefined;
  // Each step, the first one included, opens at the top and starts at its
  // heading, which a screen reader then reads. A question starts in its
  // answer box, which the heading labels.
  createEffect(on([step, qAt, asking], () => queueMicrotask(() => {
    for (const el of [heading?.closest(".gate-main"), heading?.closest(".gate")]) if (el) el.scrollTop = 0;
    (step() === "about" ? answerBox : heading)?.focus();
  })));
  // A link that opens more fields goes away; focus moves into what it opened.
  let opened = false;
  const open = (set: (on: boolean) => void) => () => { opened = true; set(true); };
  const focusInto = (el: HTMLElement) => {
    if (!opened) return;
    opened = false;
    queueMicrotask(() => el.querySelector<HTMLElement>("input, select, textarea, button")?.focus());
  };

  const title = () => ({
    welcome: firstName() ? `Welcome, ${firstName()}` : "Welcome",
    model: "AI model (optional)",
    about: asking() ?? question().text,
    look: "Appearance",
    first: joining ? "First tasks" : "Projects"
  })[step()];

  const timeFormat = () => workday().time_format;

  const field = (f: PreferenceField, value: () => unknown, onChange: (value: unknown) => void) => {
    const control = <PreferenceControl field={f} value={value()} onChange={onChange} />;
    if (SINGLE_CONTROLS.has(f.type)) return <label class="field"><span class="label">{f.label}</span>{control}</label>;
    const id = `onb-${f.key}`;
    return <div class="field" role="group" aria-labelledby={id}><span class="label" id={id}>{f.label}</span>{control}</div>;
  };

  const back = () => steps[steps.indexOf(step()) - 1];
  const goBack = () => (step() === "about" ? backFromQuestion() : go(back()!));
  const actions = (primary: JSX.Element) => (
    <div class="row gate-actions">
      <Show when={step() === "about" || back()}><Button size="lg" variant="ghost" class="onb-back" onClick={goBack} disabled={finishing() || connecting() || thinking()}>Back</Button></Show>
      {primary}
    </div>
  );

  // The person as the answers so far describe them.
  const picture = (
    <PersonPicture
      name={store().me?.user.name || ""}
      workspace={store().workspaceName}
      hours={hours() || from || step() !== "welcome" ? { start: String(workday().work_start || "09:00"), end: String(workday().work_end || "17:00"), days: (workday().work_days as string[]) || [] } : null}
      projects={step() === "first" ? projectNames().map((name) => ({ name, ends: answeredProjects().find((p) => p.name === name)?.ends ?? null })) : answeredProjects()}
      weekly={factsOf("weekly").flatMap((f) => (f.value?.days?.length ? [{ label: f.value.label || f.text, days: f.value.days, start: f.value.start, end: f.value.end }] : []))}
      people={answeredPeople()}
      lines={factsOf("note").map((f) => ({ text: f.text, remove: () => removeFact(f) }))}
      seen={seen}
      quiet={() => restoring}
    />
  );

  const foot = () => (
    <div class="gate-foot">
      <div class="row">
        <Show when={step() !== "first"}>
          <Button variant="link" size="sm" class="h-auto p-0" onClick={skip} disabled={finishing() || connecting()}>Skip setup and go to Today</Button>
        </Show>
        <Show when={previous()} fallback={<Button variant="ghost" size="sm" onClick={signOut}>Sign out</Button>}>{(from) => (
          <Button variant="ghost" size="sm" onClick={() => attempt(() => props.store.switchWorkspace(from().id))}>Back to {from().name}</Button>
        )}</Show>
      </div>
    </div>
  );

  return (
    <Gate wide picture={picture} foot={foot}>
      <div class="onboarding">
        <SetupSteps at={2} part={{ step: steps.indexOf(step()) + 1, of: steps.length }} />
        <div class="onb-above">
          <Show when={step() === "about"}>
            <ol class="onb-dots" aria-label="Questions">
              <For each={QUESTIONS}>{(q, i) => <li classList={{ on: i() <= qAt() }} aria-current={i() === qAt() ? "step" : undefined}><span class="sr-only">{q.text}</span></li>}</For>
            </ol>
            <Show when={asking() && answers()[question().id]}><p class="onb-said" id="onb-said">{answers()[question().id]}</p></Show>
          </Show>
        </div>
        <h1 ref={heading} tabindex="-1" id="onb-title">{title()}</h1>
        <Show when={step() !== "about"}><div class="brand">{store().workspaceName}</div></Show>
        <Show when={loadError()}>
          <div class="row onb-load-error" role="alert">
            <span class="error">{loadError()}</span>
            <Button variant="outline" size="sm" onClick={load}>Try again</Button>
          </div>
        </Show>
        <Show when={modelDown() && (step() === "about" || step() === "first")}><p class="muted" role="status">{modelDown()}</p></Show>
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
                      <span class="onb-time">{fmtTimeOfDay(h.work_start, timeFormat())}–{fmtTimeOfDay(h.work_end, timeFormat())}</span>
                    </label>
                  )}</For>
                </div>
                <Show when={moreHours()} fallback={
                  <div><Button variant="link" size="sm" class="h-auto p-0" aria-expanded="false" onClick={open(setMoreHours)}>Change days, time zone or week start</Button></div>
                }>
                  <div class="stack onb-workday" ref={focusInto}>
                    <For each={WORKDAY_FIELDS}>{(f) => field(f, () => workday()[f.key], (value) => {
                      answered = true;
                      const next = { ...workday(), [f.key]: value };
                      setWorkday(next);
                      setHours(matchingHours(next));
                    })}</For>
                  </div>
                </Show>
              </fieldset>
              {actions(<Button size="lg" onClick={saveWelcome}>Next</Button>)}
            </div>
          </Match>
          <Match when={step() === "model"}>
            <div class="stack">
              <p class="muted">Needed for the AI bar, note suggestions and workflows. You can add one later in Settings, AI.</p>
              <label class="onb-card" classList={{ on: modelChoice() === "skip" }}>
                <input type="radio" name="onb-model" aria-labelledby="onb-skip" aria-describedby="onb-skip-text" checked={modelChoice() === "skip"} onChange={() => setModelChoice("skip")} />
                <span class="onb-card-title" id="onb-skip">Skip for now</span>
                <span class="onb-card-text" id="onb-skip-text">Four short questions. Answers stay as typed.</span>
              </label>
              <div class="onb-card" classList={{ on: modelChoice() === "connect" }}>
                <label class="onb-card-pick">
                  <input type="radio" name="onb-model" aria-labelledby="onb-connect" aria-describedby="onb-connect-text" checked={modelChoice() === "connect"} onChange={() => setModelChoice("connect")} />
                  <span class="onb-card-title" id="onb-connect">Connect a model</span>
                  <span class="onb-card-text" id="onb-connect-text">Asks a follow-up per answer and notes facts you can remove.</span>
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
          <Match when={step() === "about"}>
            <div class="stack">
              <textarea
                ref={answerBox}
                class="onb-answer"
                aria-labelledby="onb-title"
                aria-describedby={asking() && answers()[question().id] ? "onb-said" : undefined}
                aria-keyshortcuts="Control+Enter"
                maxlength={ANSWER_MAX}
                rows={asking() ? 2 : 4}
                placeholder={withModel() || asking() ? undefined : SPLIT_HINT[question().id]}
                value={draft()}
                onInput={(e) => setDraft(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
                  e.preventDefault();
                  void answer(false);
                }}
              />
              <Show when={joining && qAt() === 0 && !asking()}>
                <p class="muted">Saved to About me in Settings. Only you see it.</p>
              </Show>
              <Show when={withModel() && qAt() === 0 && !asking() && providerHost(model()!)}>
                <p class="muted">Answers are sent to {providerHost(model()!)} to write follow-ups.</p>
              </Show>
              <Show when={joining && withModel() && qAt() === QUESTIONS.length - 1 && !asking() && providerHost(model()!)}>
                <p class="muted">Next sends your answers to {providerHost(model()!)} to draft first tasks.</p>
              </Show>
              <Show when={qAt() === QUESTIONS.length - 1 && !asking()}>
                <div><Button variant="link" size="sm" class="h-auto p-0" aria-haspopup="dialog" onClick={() => setBringing(true)}>{bringLabel()}</Button></div>
                <Dialog open={bringing()} onOpenChange={setBringing}>
                  <DialogContent class="onb-bring" sheet={false}>
                    <DialogTitle>{bringLabel()}</DialogTitle>
                    <div class="stack">
                      <Show when={props.store.manager}>
                        <CalendarFeeds store={props.store} setup />
                        <ProviderConnect store={props.store} provider="todoist" />
                      </Show>
                      <Import store={props.store} />
                    </div>
                  </DialogContent>
                </Dialog>
              </Show>
              {actions(
                <>
                  <Button size="lg" onClick={() => answer(false)} disabled={thinking()}>
                    <Show when={thinking()}><span class="spinner" aria-hidden="true" /></Show>
                    Next
                  </Button>
                  <Button size="lg" variant="ghost" onClick={() => answer(true)} disabled={thinking()}>Skip</Button>
                </>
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
              <Show when={!joining}>
                <fieldset class="onb-question">
                  <legend class="sr-only">Projects</legend>
                  <div class="stack tight" ref={projectList}>
                    <Index each={projects()}>{(name, i) => (
                      <div class="onb-project">
                        <TextField class="field" value={name()} onChange={(value) => editProjects(projects().map((p, j) => (j === i ? value : p)))}>
                          <TextFieldInput type="text" maxlength={80} aria-label={`Project ${i + 1}`} />
                        </TextField>
                        <IconButton label={`Remove ${name().trim() || `project ${i + 1}`}`} onClick={() => removeProjectAt(i)}>
                          <X size={16} aria-hidden="true" />
                        </IconButton>
                      </div>
                    )}</Index>
                    <Show when={projects().length < MAX_PROJECTS}>
                      <div><Button variant="outline" size="sm" onClick={addProject}>Add project</Button></div>
                    </Show>
                  </div>
                </fieldset>
              </Show>
              <Show when={joining && drafting()}><p class="muted" role="status">Drafting tasks from your answers…</p></Show>
              <Show when={joining && !drafting() && !drafts().length && !modelDown()}><p class="muted">No tasks were drafted from your answers.</p></Show>
              <Show when={drafts().length}>
                <div class="stack tight">
                  <h2 class="label">Drafted first tasks</h2>
                  <Show when={joining}><p class="muted">Tasks you add go in the workspace's task list, where its other members see them too.</p></Show>
                  <For each={drafts()}>{(t, i) => (
                    <div class="onb-draft" classList={{ added: added().includes(i()) }}>
                      <span>{t.title}<small>{[draftProject(i()), `${t.minutes} min`].filter(Boolean).join(", ")}</small></span>
                      <Button variant="outline" size="sm" aria-pressed={added().includes(i())} onClick={() => toggleDraft(i())}>{added().includes(i()) ? "Added" : "Add"}</Button>
                    </div>
                  )}</For>
                </div>
              </Show>
              <Show when={!joining}>
                <Toggle class="onb-starter" checked={starter()} onChange={setStarter}>
                  <SwitchControl><SwitchThumb /></SwitchControl>
                  <SwitchLabel>Add sample tasks and notes</SwitchLabel>
                </Toggle>
              </Show>
              <Show when={offerPersonal()}>
                <Toggle class="onb-starter" checked={!!personal()?.enabled} onChange={(on) => void togglePersonal(on)}>
                  <SwitchControl><SwitchThumb /></SwitchControl>
                  <SwitchLabel>Personal tab</SwitchLabel>
                </Toggle>
              </Show>
              <Show when={askCrashReports && !joining}>
                <Toggle class="onb-starter" checked={crashReports()} onChange={setCrashReports}>
                  <SwitchControl><SwitchThumb /></SwitchControl>
                  <SwitchLabel>{CRASH_QUESTION}</SwitchLabel>
                  <SwitchDescription class="muted onb-hint">{CRASH_HINT}</SwitchDescription>
                </Toggle>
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
      </div>
    </Gate>
  );
}
