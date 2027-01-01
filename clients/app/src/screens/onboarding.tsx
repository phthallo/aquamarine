import { createEffect, createSignal, For, Show, Switch, Match, on, onCleanup, type JSX } from "solid-js";
import { Check } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { OnboardingStep, OnboardingUpdate } from "../types";
import { Button } from "~/ui/button";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { PersonPicture } from "~/ui/person_picture";
import { fmtTimeOfDay } from "../format";
import { attempt, errorText } from "../notify";
import { askSignOut, SignOutButton } from "./confirm";
import { Gate, GateFoot, SetupSteps } from "./gate";
import { PREFERENCE_GROUPS } from "../preference_fields.js";
import { PreferenceControl, fieldsFor, type PreferenceField } from "./preference_control";
import { fileName } from "../vault";
import type { Preset, Scheme } from "../theme";
import { activeScheme, matchingPreset, presetPrefs, schemePreset, swatchColors } from "../theme_edit";
import { CalendarFeeds } from "./settings/calendar_feeds";
import { ProviderConnect } from "./settings/connections";
import { Import } from "./settings/import";
import {
  ANSWER_MAX, HOURS, PICTURED, PROJECTS_MAX, PROJECT_NAME_MAX, QUESTIONS, USES, answerProjects, hoursPreset, projectLines,
  type DraftTask, type Hours, type MemberSetup, type SetupStep, type SetupUpdate, type Use
} from "../onboarding_plan";
import "../styles/later/gate.css";
import "../styles/onboarding.css";

// First run of a new workspace, in three screens: what it is for and the
// usual hours, what the person is working on, then light or dark. Beside each
// a picture of the person builds from the answers. The answers are saved as
// they are given, so another device resumes where this one stopped, and
// finishing makes the projects and marks the workspace onboarded.
// A workspace switched to from another in this session gets the same screens,
// with the hours from that workspace and a way back to it. What only the AI
// uses is asked once a model is connected (screens/ai_questions.tsx).

type Step = "uses" | "about" | "look";
const STEPS: Step[] = ["uses", "about", "look"];
// The server's name for each screen; the first one saves the workday.
const SERVER_STEP: Record<Step, SetupStep> = { uses: "workday", about: "about", look: "look" };
// Older apps also stop at "model", before the first question, and at "first",
// after the look.
const RESUMED: Record<SetupStep, Step> = { workday: "uses", model: "about", about: "about", look: "look", first: "look" };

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
const SINGLE_CONTROLS = new Set(["time", "select", "timezone", "number", "text"]);
function matchingHours(workday: Record<string, unknown>): Hours | null {
  const days = Array.isArray(workday.work_days) ? workday.work_days.join() : "";
  return HOURS.find((h) => h.work_start === workday.work_start && h.work_end === workday.work_end && h.work_days.join() === days)?.id ?? null;
}

// Today drawn small, in the colours the preset gives.
function LookButton(props: { preset: Preset; label: string; pressed: boolean; onClick: () => void }) {
  const t = () => swatchColors(props.preset);
  return (
    <button
      type="button"
      class="onb-look"
      aria-label={props.label}
      aria-pressed={props.pressed}
      style={{ "--l-case": t().case, "--l-bg": t().bg, "--l-ink": t().ink, "--l-line": t().line, "--l-accent": t().accent }}
      onClick={() => props.onClick()}
    >
      <span class="onb-look-picture" aria-hidden="true"><span><b>Today</b><i /><i /><i /></span></span>
      <span class="onb-look-name">{props.label}<Show when={props.pressed}><Check size={12} aria-hidden="true" /></Show></span>
    </button>
  );
}

export function Onboarding(props: { store: Store }) {
  const store = useStore(props.store);
  const api = () => props.store.api;
  // Fixed when the step opens: a switch made later starts a new onboarding.
  const from = cameFrom(props.store);
  const previous = () => cameFrom(store());
  // Joined a workspace someone else set up: only the look is theirs, and
  // nothing is written to the workspace's onboarding.
  const joining = props.store.needsMemberSetup;
  const steps: Step[] = joining ? ["look"] : STEPS;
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
  // Under the second question, the ways in this person can use: calendar feeds
  // and Todoist for a manager, Todoist only when this server can connect it.
  const [todoist, setTodoist] = createSignal(false);
  let askedConnections = false;
  createEffect(() => {
    if (askedConnections || !props.store.manager || step() !== "about") return;
    askedConnections = true;
    api().connections()
      .then((list) => setTodoist(list.some((p) => p.provider === "todoist" && (p.configured || !!p.connection))))
      .catch(() => {});
  });
  const bringLabel = () => {
    const ways = [...(props.store.manager ? ["a calendar"] : []), ...(todoist() ? ["Todoist"] : []), "notes"];
    return `Bring ${ways.length > 1 ? `${ways.slice(0, -1).join(", ")} or ${ways.at(-1)}` : ways[0]}`;
  };
  // A project on each line, made when setup finishes. `kept` is what the
  // server had saved.
  const [text, setText] = createSignal("");
  const names = () => projectLines(text());
  const problem = () => {
    if (names().length > PROJECTS_MAX) return `Up to ${PROJECTS_MAX} projects can be added here.`;
    return names().some((n) => [...n].length > PROJECT_NAME_MAX) ? `A project name can have up to ${PROJECT_NAME_MAX} characters.` : "";
  };
  let edited = false;
  let kept: MemberSetup | null = null;
  const [saveError, setSaveError] = createSignal("");
  const [finishing, setFinishing] = createSignal(false);
  const [loadError, setLoadError] = createSignal("");
  let answered = false;
  let workdaySave: Promise<boolean> | null = null;

  // What the picture has drawn, so going back does not draw it again.
  const seen = new Set<string>();
  // True while answers come in that should not land one by one: those saved
  // before, and each letter typed.
  let quiet = false;

  // The page opens on the first step at once; the server says whether
  // another device got further and what was answered there.
  async function load() {
    setLoadError("");
    try {
      const state = await props.store.onboarding();
      if (answered) return;
      quiet = true;
      if (state.answers && !joining) {
        // An extra workspace keeps the hours brought from the last one
        // until this one has its own.
        if (state.answers.hours) setHours(hoursPreset(state.answers.hours as Hours)?.id ?? null);
        setUses(USES.map((u) => u.id).filter((u) => state.answers.uses.includes(u)));
      }
      // The step saved is the workspace's, not a joining member's.
      const to = joining ? steps[0] : RESUMED[state.step] ?? steps[0];
      if (to !== "uses" || state.answers?.hours) setWorkday(workdayFrom(props.store.preferences));
      if (state.member && !state.member.done) {
        kept = state.member;
        const { projects, answers, facts } = state.member;
        // What an older app showed as their projects: the names they edited,
        // those a model made of the first answer, or that answer split up.
        const named = facts.flatMap((f) => (f.kind === "project" && f.value?.name) || []);
        setText((projects ?? (named.length ? named : answerProjects(answers.working_on))).join("\n"));
      }
      setStep(to);
    } catch (e) {
      setLoadError(errorText(e));
    } finally {
      quiet = false;
    }
  }
  load();

  // The step is recorded so another device opens onboarding where this one
  // is; failing to record it only loses that, so it fails quietly.
  function go(to: Step) {
    answered = true;
    setStep(to);
    // With what was typed since the last save, so a reload right away keeps it.
    clearTimeout(saving);
    const body = { ...(to !== "uses" && { at: SERVER_STEP[to] }), ...(edited && !problem() && { member: member() }) };
    if (!joining && Object.keys(body).length) api().updateOnboarding(null, body).catch(() => {});
  }
  const next = (at: Step) => steps[steps.indexOf(at) + 1];
  // Store.onboardingStep's types in store.ts and types.ts predate the
  // second step.
  const saveStep = (at: SetupStep, body: SetupUpdate) => props.store.onboardingStep(at as OnboardingStep, body as OnboardingUpdate);

  const workspaceAnswers = () => ({ uses: uses(), hours: hours() });
  // What a model made of an earlier first answer goes once that is edited.
  const member = (): NonNullable<SetupUpdate["member"]> => ({
    answers: { working_on: [...text().trim()].slice(0, ANSWER_MAX).join("") || null },
    follow_ups: { working_on: null },
    projects: names(),
    ...(kept && { facts: kept.facts.filter((f) => f.question !== "working_on") })
  });
  // Saved once typing pauses, so a reload keeps the names; the finish sends
  // them again.
  let saving: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(saving));
  function edit(value: string) {
    answered = edited = true;
    quiet = true;
    setText(value);
    quiet = false;
    clearTimeout(saving);
    saving = setTimeout(() => { if (!problem()) api().updateOnboarding(null, { member: member() }).catch(() => {}); }, 500);
  }

  function toggleUse(id: Use, on: boolean) {
    answered = true;
    setUses(USES.map((u) => u.id).filter((u) => (u === id ? on : uses().includes(u))));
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
    const to = next("uses");
    setStep(to);
    workdaySave = saveStep("workday", { preferences: workday(), answers: workspaceAnswers(), at: SERVER_STEP[to] }).then(
      () => true,
      (e) => {
        setSaveError(errorText(e));
        setStep("uses");
        return false;
      }
    );
  }

  function saveAbout(skipped: boolean) {
    if (skipped && text()) edit("");
    if (!problem()) go(next("about"));
  }

  // The look step does not take `accent`, which a preset resets.
  function saveLook({ accent: _accent, ...preferences }: Record<string, unknown>) {
    attempt(() => props.store.onboardingStep("look", { preferences }));
  }

  // Light and dark each switch to a preset of that scheme, keeping the
  // family already picked when it has one.
  const preset = () => matchingPreset(store().preferences);
  const scheme = () => activeScheme(String(store().preferences.theme || "system"));

  // Lands on Today. A failed finish leaves the person on the last step. The
  // answers go again in case their background save failed, since the server
  // picks the sample content Settings adds from them and writes the member's
  // answers where the assistant reads them.
  // Skipping (`skip: true`) creates nothing and keeps none of the answers.
  // `ask_later`: the questions for the AI come once a model is connected,
  // which an older app's setup may have done.
  async function finish(body: SetupUpdate) {
    setFinishing(true);
    clearTimeout(saving);
    if (workdaySave && !(await workdaySave)) {
      setFinishing(false);
      return;
    }
    // Skipped before the hours were saved: the time zone still follows this device.
    if (!from && !joining && !workdaySave && workday().timezone !== props.store.pref("timezone")) {
      void attempt(() => props.store.updatePreferences({ timezone: workday().timezone }));
    }
    location.hash = "#/today";
    if (!(await attempt(() => saveStep("first", { ...body, ask_later: true, ...(joining ? {} : { answers: workspaceAnswers() }) })))) return setFinishing(false);
    if (!body.skip && props.store.aiEnabled) void props.store.askQuestions().catch(() => {});
  }

  function openToday() {
    // First tasks a model drafted in an older app's setup, and the person added.
    const added = (kept?.added ?? []).flatMap((i): DraftTask[] => {
      const task = kept?.drafts?.[i];
      const project = joining ? null : names().find((n) => n.toLowerCase() === task?.project?.trim().toLowerCase());
      return task ? [{ ...task, project: project ?? null }] : [];
    });
    void finish({ ...(added.length && { tasks: added }), ...(!joining && { projects: names() }), ...(edited && { member: member() }) });
  }

  let heading: HTMLHeadingElement | undefined;
  let answerBox: HTMLTextAreaElement | undefined;
  // Each step, the first one included, opens at the top and starts at its
  // heading, which a screen reader then reads. The second starts in its
  // text box, which the heading labels.
  createEffect(on(step, () => queueMicrotask(() => {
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

  const title = () => ({ uses: "What will you use Aquamarine for?", about: QUESTIONS[0].text, look: "Light or dark?" })[step()];

  const timeFormat = () => workday().time_format;

  const field = (f: PreferenceField, value: () => unknown, onChange: (value: unknown) => void) => {
    const control = <PreferenceControl field={f} value={value()} onChange={onChange} />;
    if (SINGLE_CONTROLS.has(f.type)) return <label class="field"><span class="label">{f.label}</span>{control}</label>;
    const id = `onb-${f.key}`;
    return <div class="field" role="group" aria-labelledby={id}><span class="label" id={id}>{f.label}</span>{control}</div>;
  };

  const back = () => steps[steps.indexOf(step()) - 1];
  const actions = (primary: JSX.Element) => (
    <div class="row gate-actions">
      <Show when={back()}>{(to) => <Button size="lg" variant="ghost" class="onb-back" onClick={() => go(to())} disabled={finishing()}>Back</Button>}</Show>
      {primary}
    </div>
  );

  // The person as the answers so far describe them.
  const picture = (
    <PersonPicture
      name={store().me?.user.name || ""}
      workspace={store().workspaceName}
      hours={hours() || from || step() !== "uses" ? { start: String(workday().work_start || "09:00"), end: String(workday().work_end || "17:00"), days: (workday().work_days as string[]) || [] } : null}
      projects={names().slice(0, PICTURED).map((name) => ({ name }))}
      seen={seen}
      quiet={() => quiet}
    />
  );

  const foot = () => (
    <div class="gate-foot">
      <div class="row">
        <Button variant="link" size="sm" class="h-auto p-0" onClick={() => void finish({ skip: true })} disabled={finishing()}>Skip setup and go to Today</Button>
        <Show when={previous()} fallback={<SignOutButton variant="ghost" signOut={() => askSignOut(props.store)} />}>{(from) => (
          <Button variant="ghost" size="sm" onClick={() => attempt(() => props.store.switchWorkspace(from().id))}>Back to {from().name}</Button>
        )}</Show>
      </div>
    </div>
  );

  return (
    <Gate wide picture={picture} foot={foot}>
      <div class="onboarding">
        <SetupSteps at={2} part={{ step: steps.indexOf(step()) + 1, of: steps.length }} />
        <h1 ref={heading} tabindex="-1" id="onb-title">{title()}</h1>
        <Show when={loadError()}>
          <div class="row onb-load-error" role="alert">
            <span class="error">{loadError()}</span>
            <Button variant="outline" size="sm" onClick={load}>Try again</Button>
          </div>
        </Show>
        <Switch>
          <Match when={step() === "uses"}>
            <div class="stack">
              <Show when={saveError()}><div class="error" role="alert">{saveError()}</div></Show>
              <div class="onb-question" role="group" aria-labelledby="onb-title">
                <div class="choices">
                  <For each={USES}>{(u) => (
                    <label>
                      <input type="checkbox" checked={uses().includes(u.id)} onChange={(e) => toggleUse(u.id, e.currentTarget.checked)} />
                      <Show when={uses().includes(u.id)}><Check size={12} aria-hidden="true" /></Show>
                      {u.label}
                    </label>
                  )}</For>
                </div>
              </div>
              <fieldset class="onb-question">
                <legend class="label">Usual hours</legend>
                <div class="choices">
                  <For each={HOURS}>{(h) => (
                    <label>
                      <input type="radio" name="onb-hours" checked={hours() === h.id} onChange={() => pickHours(h.id)} />
                      <Show when={hours() === h.id}><Check size={12} aria-hidden="true" /></Show>
                      {h.label}
                      <span class="onb-time">{fmtTimeOfDay(h.work_start, timeFormat())} – {fmtTimeOfDay(h.work_end, timeFormat())}</span>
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
          <Match when={step() === "about"}>
            <div class="stack">
              <textarea
                ref={answerBox}
                class="onb-answer"
                aria-labelledby="onb-title"
                aria-describedby={problem() ? "onb-problem" : undefined}
                aria-invalid={problem() ? "true" : undefined}
                aria-keyshortcuts="Control+Enter"
                rows={4}
                placeholder="One per line"
                value={text()}
                onInput={(e) => edit(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
                  e.preventDefault();
                  saveAbout(false);
                }}
              />
              <Show when={problem()}><div class="error" id="onb-problem" role="alert">{problem()}</div></Show>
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
              {actions(
                <>
                  <Button size="lg" onClick={() => saveAbout(false)}>Next</Button>
                  <Button size="lg" variant="ghost" onClick={() => saveAbout(true)}>Skip</Button>
                </>
              )}
            </div>
          </Match>
          <Match when={step() === "look"}>
            <div class="stack">
              <div class="onb-looks" role="group" aria-labelledby="onb-title">
                <For each={["light", "dark"] as Scheme[]}>{(s) => {
                  const p = () => schemePreset(preset(), s);
                  return <LookButton preset={p()} label={s === "light" ? "Light" : "Dark"} pressed={scheme() === s} onClick={() => saveLook(presetPrefs(p()))} />;
                }}</For>
              </div>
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
