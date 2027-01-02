import { batch, createEffect, createMemo, createResource, createSignal, For, on, onCleanup, Show, untrack } from "solid-js";
import { unwrap } from "solid-js/store";
import type { Store } from "../../store";
import { keptEdits } from "../../kept_edits";
import type { AiAction, AiRun, AiServer, AiService, AiWebSearch, Device, Provider, RanOn, Workflow, WorkflowAttrs, WorkflowBlocks, WorkflowDraft, WorkflowKey, WorkflowKeyHolder, WorkflowStart, WorkflowStep, WorkflowTool, WorkflowTrigger, WorkflowWriter } from "../../types";
import { confirmFullAccess, integrationStarters, scopeKinds, scopeWords, syncedScopes, unreachedKinds, writerReach } from "../../workflow_access";
import { refusedField, ToolFields, toolArguments, toolValues, type ToolValues } from "./tool_fields";
import { moreOf, MoreSteps, readMore, refusedStep, StepError, type MoreStep, type StepProblem } from "./workflow_steps";
import { cardsOf, nextSource, ServerUnreadable, SourceCards, sourcesOf, sourcesProblem, WHATS_NEW, type SourceCard } from "./workflow_sources";
import { Button } from "~/ui/button";
import { Switch, SwitchControl, SwitchThumb } from "~/ui/switch";
import { useStore } from "../../solid";
import { causeOf, IN_NEEDS, runState } from "../../run_result";
import { cardKey, cardSets, openNeeds, openSet, runSets } from "../../needs";
import { cardTitle, setWords } from "../../needs_rows";
import { ApiError } from "../../api";
import { attempt, deleteNote, errorText, notice } from "../../notify";
import { noteTitle } from "../../format";
import { notesSealed } from "../../suggest_setting";
import { CORE, keysFor } from "../../collection_keys";
import { KeyError, type WorkflowKeyGrant } from "../../account_keys";
import { AiRunView } from "../ai_bar";
import { WorkflowTry } from "./workflow_try";
import { Field, FormActions, LoadState, MoreMenu, NEEDS_AI, UNSAVED, UnsavedStatus, type MenuAction } from "./row";
import { EmptyState, NothingMatches } from "~/ui/empty-state";
import { choiceField, FilterRow } from "~/ui/filter-row";
import { capital, dayAndTime, LevelMenu, Pane, SearchBox, shortWhen, Table, usesModel, type Loaded } from "../workflows/shared";
import { aboutCost, lowKept, NOT_ALL_REPORTED, type Agent } from "../../agents";
import { keyHint, keyLabels, removeWorkflowKey } from "./workflow_keys";
import { confirm, unsavedGuard } from "../confirm";
import { onDevice, startWorkflowRun } from "../../device_workflows";
import { noticeWhenDone } from "../../background_notices";
import { inDemo } from "../../extensions/hosts";
import { blocksHint, blocksProblem, conditionsOf, createBlocksDraft, draftOf, listed, startsOf, startsPhrase, tagGone, WorkflowBlocksForm, type BlocksDraft, type BlocksProblem, type Names } from "./workflow_blocks";
import { FALLBACK_DAYS, fallbackOn, reaches, waitsForCopy } from "../../workflow_fallback";
import { autoSinceText, levelHint, LEVELS, setLevel as moveToLevel, turnWorkflow, type Level } from "../../workflow_levels";
import { Segmented } from "~/ui/segmented";
import { Facts } from "~/ui/facts";
import { ResultRow } from "~/ui/result-row";
import { WRITERS } from "~/ui/work-row";

// The server pauses a workflow after this many failed runs in a row.
const FAILURES_TO_PAUSE = 3;
const RUNNING_POLL_MS = 3000;
// The server sends a workflow's runs 10 at a time.
const RUNS_PAGE = 10;
// Offered while there are no workflows, to start the form from.
type Example = { name: string; instructions: string; starts: WorkflowStart[] };
const at = (run_at: string, days: string): WorkflowStart => ({ kind: "schedule", days, run_at, every_hours: null, on_record: null, on_action: null });
const EXAMPLES: Example[] = [
  { name: "Morning list", instructions: "List today's tasks and events in today's daily note.", starts: [at("07:00", "daily")] },
  { name: "Friday review", instructions: "Write a note with what I finished this week and what is still open.", starts: [at("16:00", "FR")] },
  { name: "Sort new tasks", instructions: "Give each new unscheduled task the project and tags that fit it.", starts: [{ kind: "change", days: null, run_at: null, every_hours: null, on_record: "Task", on_action: "created" }] }
];

// How a fixed step's reply starts (`fixed_step::run` on the server).
const DEVICE_REPLY = "Waiting for one of your devices";
const SAVE_FIRST = "Save your edits first";
// How the kept edits of a new workflow, and of a duplicate, are filed.
const NEW = "new:";
const COPY = "copy:";
const STEP_REPLIES = ["Done", "Waiting for you", DEVICE_REPLY];

const failed = (w: Workflow) => !w.enabled && w.failures >= FAILURES_TO_PAUSE;

// Why the server paused it, when it did.
function pausedWhy(w: Workflow) {
  const loop = !w.enabled && w.may_loop?.client;
  if (loop) return `Paused: may be in a loop with ${loop}. Its last 5 runs each started from a change ${loop} made minutes after the previous run.`;
  return failed(w) ? `Paused after ${w.failures.toLocaleString()} failures` : null;
}

// What stops it from running or needs a change of its settings.
function problemsOf(w: Workflow, names: Names, needsAi: boolean) {
  const missing = (w.starts ?? []).find((s) => s.missing);
  return [
    needsAi && w.enabled && "Use AI is off",
    missing && (tagGone(missing, names.records) ? "a start's tag was deleted" : names.records?.some((r) => r.extension_id === missing.extension_id) ? "a start's collection is gone" : "a start's extension is no longer installed"),
    w.conditions_gone?.length && "a condition names something that was deleted",
    w.warning?.message.replace(/\.$/, "")
  ].filter((p): p is string => !!p);
}

const waitingText = (n: number) => `${n.toLocaleString()} ${n === 1 ? "change" : "changes"} to review`;

// When the workflow starts, how its last run went, then its next start. The
// days and times are on the workspace's clock, as `run_at` is. `needsAi`: the
// workflow follows instructions and AI is off, so its next start would fail.
// `waits`: it waits for a desktop app to give the server a key copy.
// `inNeeds`: its changes have a card in Needs you.
// A failed run's error is shown in the runs list, not here.
function workflowHint(w: Workflow, names: Names, needsAi: boolean, timeFormat?: string, tz?: string, waits = false, inNeeds = false) {
  const hint = sentences(hintParts(w, names, needsAi, timeFormat, tz, inNeeds));
  const device = deviceSentence(w, waits);
  return device ? `${hint}. ${device}` : hint;
}

const sentences = (parts: string[]) => parts.map((p) => p.replace(/^./, (c) => c.toUpperCase()).replace(/\.$/, "")).join(". ");

// An extension's workflow names the extension first, in sentences.
function extensionHint(w: Workflow, names: Names, needsAi: boolean, timeFormat?: string, tz?: string, waits = false, inNeeds = false) {
  const parts = [`From ${w.extension?.name ?? w.extension?.id}`, ...hintParts(w, names, needsAi, timeFormat, tz, inNeeds), deviceSentence(w, waits)].filter((p): p is string => !!p);
  return `${sentences(parts)}.`;
}

// Asks before pausing a workflow an extension set up, which the extension needs.
export function confirmPause(w: Workflow) {
  const ext = w.extension?.name ?? w.extension?.id ?? "An extension";
  const purpose = w.extension?.purpose ? ` uses it to ${w.extension.purpose.replace(/\.$/, "")}.` : " uses it.";
  return confirm(`Pause ${w.name}?`, { body: `${ext}${purpose} It stops until you turn it on.`, action: "Pause", danger: true, cancel: "Keep running" });
}

// Whether a workflow is on, in its row and on its own page. `aiOff`: Use AI
// is off, which the server refuses to turn one on with that follows instructions.
export function WorkflowSwitch(props: { store: Store; workflow: Workflow; aiOff: boolean; saved: (w: Workflow) => void }) {
  // What was pressed, until the server answers.
  const [asked, setAsked] = createSignal<boolean | null>(null);
  const held = () => !props.workflow.enabled && asked() === null && props.aiOff && usesModel(props.workflow);
  async function turn(on: boolean) {
    const { store, workflow, saved } = props;
    if (asked() !== null || (!on && workflow.extension && !(await confirmPause(workflow)))) return;
    setAsked(on);
    await attempt(() => turnWorkflow(store.api, workflow, on, saved));
    setAsked(null);
  }
  return (
    <Switch class="workflow-switch" title={held() ? NEEDS_AI : undefined} checked={asked() ?? props.workflow.enabled} disabled={held()} onChange={(on) => void turn(on)}>
      <SwitchControl size="sm" label={props.workflow.name}><SwitchThumb /></SwitchControl>
    </Switch>
  );
}

function hintParts(w: Workflow, names: Names, needsAi: boolean, timeFormat?: string, tz?: string, inNeeds = false): string[] {
  const run = w.last_run;
  const key = w.key && keyHint(w.key, tz).replace(/^./, (c) => c.toLowerCase());
  const why = pausedWhy(w);
  if (why) return [why, !w.may_loop?.client && key].filter((p): p is string => !!p);
  const when = (iso: string) => dayAndTime(iso, timeFormat, tz);
  const at = () => when(run!.at);
  // How the last run went: one that needs the member, or just when it ran.
  const status = !w.enabled || !run ? null
    : run.status === "running" ? "running"
    : run.status === "failed" ? `failed ${at()}`
    : run.status === "cancelled" ? `stopped ${at()}`
    : w.waiting ? (inNeeds ? IN_NEEDS : waitingText(w.waiting))
    : null;
  const ran = w.enabled && run && !status ? `ran ${at()}` : null;
  const starts = w.starts ?? [];
  // A start that is due stays in `next_run_at` until the server's job takes it.
  const upcoming = w.enabled && starts.length > 0 && run?.status !== "running" && w.next_run_at && new Date(w.next_run_at).getTime() > Date.now();
  const aiOff = needsAi && w.enabled;
  const first = [status, ...problemsOf(w, names, needsAi)].filter((p): p is string => !!p);
  const blocks = blocksHint({ ...w, starts }, names, timeFormat);
  if (first.length) {
    first[0] = first[0].charAt(0).toUpperCase() + first[0].slice(1);
    blocks[0] = blocks[0].replace(/^(When|Every|Only when)\b/, (word) => word.toLowerCase());
  }
  return [...first, ...blocks, ran, !aiOff && upcoming && `next ${when(w.next_run_at!)}`, key].filter((p): p is string => !!p);
}

// Where a device workflow runs, as a sentence after the hint.
function deviceSentence(w: Workflow, waits: boolean) {
  // With a live copy the server also runs it, and the hint names the copy.
  if (!w.enabled || !onDevice(w) || (w.key && !w.key.expired)) return null;
  // The server lists its due runs for runners only.
  if (w.tool === "dev_pull_requests") return "Runs on a runner set up for code changes.";
  if (waits) return "Runs on your devices until your desktop app is next open.";
  return w.due && w.last_run?.status !== "running" ? "Runs the next time the app is open." : "Runs when the app is open.";
}

// Where a run happened, in its hint line. Runs from before this was recorded say nothing.
function ranOnText(on: RanOn | null | undefined, thisSession: string | null) {
  if (!on) return null;
  if (on.kind === "server") return "On the server";
  if (on.session_id === thisSession) return "On this device";
  if (on.platform === "runner") return on.device_name ? `On your runner ${on.device_name}` : "On your runner";
  return on.device_name ? `On ${on.device_name}` : "On a device";
}

const STEP_FIELD = "textarea, select, .wf-empty button";

// The member's own workflows: jobs that start at a time, on an interval, on
// a change or by hand, and run with nobody watching. `focus`: the workflow
// that opens at its runs once the list has loaded. `triggers`: the kinds of
// start the server accepts; one that names none accepts only "manual".
// `automate`: "task:<id>" or "note:<id>", to open a new workflow that starts
// when that record, or the project or folder it is in, changes. `draft`:
// a WorkflowDraft as JSON.
// `bindAdd` gives the page the function its "New workflow" button calls, and
// `bindOpen` the one that opens a workflow named on another tab, at the
// changes that wait in `run` when it is given.
export function Workflows(props: {
  store: Store; workflows: Loaded<Workflow[]>; agents: Agent[]; defaultModel?: string | undefined; bindAdd: (add: () => void) => void; bindOpen: (open: (id: string, run?: string) => void) => void; onNewAgent?: (() => void) | undefined;
  enabled: boolean; servers: AiServer[]; webSearch: AiWebSearch | null; triggers?: WorkflowTrigger[] | undefined; blocks?: WorkflowBlocks | undefined; focus?: string | undefined; focusRun?: string | undefined; focusForm?: boolean | undefined; automate?: string | undefined; draft?: string | undefined;
}) {
  const api = () => props.store.api;
  const store = useStore(props.store);
  const { value: loaded, setValue: setList, error, load } = props.workflows;
  const [sealed, setSealed] = createSignal(false);
  void notesSealed(props.store).then(setSealed);

  const [hidden, setHidden] = createSignal<ReadonlySet<string>>(new Set());
  const list = () => (loaded() ?? []).filter((w) => !hidden().has(w.id));
  const [q, setQ] = createSignal("");
  const [withFilter, setWithFilter] = createSignal("");
  const [levelFilter, setLevelFilter] = createSignal("");
  const filtered = () => !!(q().trim() || withFilter() || levelFilter());
  const agentName = (id: string | null | undefined) => props.agents.find((a) => a.id === id)?.name;
  // What "Runs with" says of a workflow, as the filter's value and its words.
  const runsWithOf = (w: Workflow): [string, string] => {
    if (!usesModel(w)) return ["none", "No AI"];
    const agent = agentName(w.agent_id);
    return agent ? [w.agent_id!, agent] : ["default", "Default model"];
  };
  const matches = (w: Workflow) =>
    (!q().trim() || `${w.name} ${runsWithOf(w)[1]}`.toLowerCase().includes(q().trim().toLowerCase()))
    && (!withFilter() || runsWithOf(w)[0] === withFilter())
    && (!levelFilter() || w.level === levelFilter());
  // Rows are kept by id, so a list read again leaves an open menu open.
  const proposed = (w: Workflow) => !!w.proposed_by && !w.extension;
  const proposalIds = () => list().filter(proposed).map((w) => w.id);
  // Proposals first: each waits for the member. The one under review is in
  // the form, not also in the list.
  const rowIds = () => {
    const shown = list().filter(matches);
    return [...shown.filter((w) => proposed(w) && w.id !== reviewedId()), ...shown.filter((w) => !proposed(w))].map((w) => w.id);
  };
  const byId = (id: string) => list().find((w) => w.id === id);
  const replace = (w: Workflow) => setList((loaded() ?? []).map((x) => (x.id === w.id ? w : x)));
  // An answer that may come while its form is open and unchanged.
  const changed = (w: Workflow) => {
    replace(w);
    const shown = editing();
    if (shown?.id !== w.id) return;
    batch(() => {
      // The form of one that is off has no level to choose.
      if (level() === shown.level || shown.level === "off" || w.level === "off") setLevel(w.level);
      setEditing(w);
      // The saved level isn't an edit, also beside one.
      setFilled(JSON.stringify({ ...JSON.parse(filled()) as Fields, level: w.level }));
    });
  };

  const [open, setOpen] = createSignal<string | null>(null);
  const [runs, setRuns] = createSignal<AiRun[]>([]);
  // Whether each run's row was left open, for when the list is read again.
  const unfolded = new Map<string, boolean>();
  const rows = new Map<string, HTMLElement>();

  // This session's id, to name a run it drove "On this device". Read once,
  // when a run list first shows a device run.
  const [thisSession, setThisSession] = createSignal<string | null>(null);
  let sessionAsked = false;
  // Whether the server may have runs older than the ones shown.
  const [older, setOlder] = createSignal(false);
  async function showRuns(id: string) {
    let loaded: AiRun[] = [];
    if (!(await attempt(async () => { loaded = await api().workflowRuns(id); }))) return;
    if (editing()?.id !== id) return;
    // Together, so nothing reads one workflow's id with another's runs.
    batch(() => { setRuns(loaded); setOpen(id); setOlder(loaded.length === RUNS_PAGE); });
    if (!sessionAsked && runs().some((r) => r.ran_on?.kind === "device")) {
      sessionAsked = true;
      void api().devices().then((list) => setThisSession(list.find((d) => d.current)?.id ?? null), () => {});
    }
  }
  async function showOlder(id: string) {
    const last = runs().at(-1);
    if (!last) return;
    let loaded: AiRun[] = [];
    if (!(await attempt(async () => { loaded = await api().workflowRuns(id, last.id); }))) return;
    if (open() !== id) return;
    batch(() => { setRuns([...runs(), ...loaded]); setOlder(loaded.length === RUNS_PAGE); });
  }
  // Reads the list and the open runs again, saying nothing when it fails.
  // Older runs already shown stay below the newest page.
  async function refresh() {
    const shown = open();
    try {
      setList(await api().workflows());
      if (shown) {
        const next = await api().workflowRuns(shown);
        const seen = new Set(next.map((r) => r.id));
        const oldest = next.at(-1)?.created_at ?? "";
        const kept = next.length < RUNS_PAGE ? [] : runs().filter((r) => !seen.has(r.id) && r.created_at < oldest);
        if (open() === shown) setRuns([...next, ...kept]);
      }
    } catch {
      // The next read, or the member's next action, reports it.
    }
  }
  createEffect(() => {
    if (!list().some((w) => w.last_run?.status === "running")) return;
    const timer = setInterval(refresh, RUNNING_POLL_MS);
    onCleanup(() => clearInterval(timer));
  });
  // A change accepted or dismissed below changes its row's count, and an Undo
  // moves a workflow on Auto to Ask.
  const count = (status: AiAction["status"]) => runs().flatMap((r) => r.actions).filter((a) => store().ai.latest(a).status === status).length;
  const waiting = createMemo(() => count("proposed"));
  const undone = createMemo(() => count("undone"));
  createEffect(on(waiting, (now, before) => { if (before !== undefined && now < before) void refresh(); }));
  createEffect(on(undone, (now, before) => { if (before !== undefined && now > before) void refresh(); }));
  // A run that started or ended since the list was read shows below first.
  const newest = createMemo(() => { const r = runs()[0]; return r && `${r.id} ${r.status}`; });
  createEffect(on(newest, (now) => {
    const id = open();
    const last = id ? byId(id)?.last_run : undefined;
    if (now && now !== (last && `${last.id} ${last.status}`)) void refresh();
  }));
  // The open form follows a level that changed outside it.
  createEffect(on(() => current()?.level, () => {
    const w = current();
    if (w && w.level !== editing()?.level) changed(w);
  }, { defer: true }));
  // Its open runs show why it was paused. With nothing left to review, its
  // "changes to review" notification is done too.
  // A change can wait in a run older than the ones loaded, which only the
  // workflow's own count has.
  const toDecide = createMemo(() => Math.max(waiting(), byId(open() ?? "")?.waiting ?? 0));
  createEffect(on([open, toDecide], ([id, now]) => {
    if (!id) return;
    const seen = now > 0 ? ["workflow_paused"] : ["workflow_paused", "workflow_review"];
    const done = store().notificationList.filter((n) => seen.includes(n.kind) && !n.read_at && n.path?.split("&")[0]!.endsWith(`?workflow=${id}`));
    for (const n of done) void props.store.markNotification(n.id).catch(() => {});
  }));

  let focused = false;
  createEffect(() => {
    const id = props.focus;
    if (focused || !id || !byId(id)) return;
    focused = true;
    // A link to a workflow is about its runs, unless it asks for the form; a
    // proposal has none.
    void untrack(() => edit(byId(id)!)).then(() => { if (props.focusForm) focusStep(); else void landOnRuns(props.focusRun); });
  });
  // Scrolls to the open workflow's runs and opens `run`, else the newest whose
  // changes wait, with focus on it. Loads older runs until that one shows.
  async function landOnRuns(run?: string) {
    const id = open();
    const wanted = (r: AiRun) => (run ? r.id === run : r.actions.some((a) => { const now = store().ai.latest(a); return now.status === "proposed" && !now.auto_apply; }));
    const exists = !!run || (!!id && !!byId(id)?.waiting);
    while (exists && id && open() === id && older() && !runs().some(wanted)) {
      const had = runs().length;
      await showOlder(id);
      if (runs().length === had) break;
    }
    requestAnimationFrame(() => {
      if (!runs().length) return;
      document.getElementById("workflow-runs")?.scrollIntoView?.({ block: "start" });
      const row = group.querySelectorAll<HTMLDetailsElement>(".run-row")[listedRuns().findIndex(wanted)];
      if (!row) return;
      row.open = true;
      row.scrollIntoView?.({ block: "nearest" });
      row.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
    });
  }

  const [adding, setAdding] = createSignal(false);
  const [editing, setEditing] = createSignal<Workflow | null>(null);
  // The workflow a new one is filled from, by Duplicate.
  const [copied, setCopied] = createSignal<Workflow | null>(null);
  // The agent it runs with; "" is the member's default model.
  const [agent, setAgent] = createSignal("");
  const [name, setName] = createSignal("");
  const [draft, setDraft] = createBlocksDraft();
  const [instructions, setInstructions] = createSignal("");
  // What step 1 is: instructions for the AI, a tool run without it, or "What's new".
  const [first, setFirst] = createSignal<"ai" | "tool" | "news">("ai");
  const fixed = () => first() === "tool";
  const news = () => first() === "news";
  // Null until the member changes them; a first card then shows by itself, so
  // looking at "What's new" is no edit.
  const [sources, setSources] = createSignal<SourceCard[] | null>(null);
  const cards = createMemo(() => sources() ?? [nextSource([], props.servers)!]);
  const [toolName, setToolName] = createSignal("");
  const [values, setValues] = createSignal<ToolValues>({});
  // Null until the form's list of tools has arrived.
  const [tools, setTools] = createSignal<WorkflowTool[] | null>(null);
  const tool = () => tools()?.find((t) => t.name === toolName());
  // The steps after the first.
  const [more, setMore] = createSignal<MoreStep[]>([]);
  // Under "What's new", what its step 2 is: the instructions of step 1, "moved"
  // there, or a step of its "own". Null when the form had later steps before.
  type NewsStep = "moved" | "own" | null;
  let newsStep: NewsStep = null;
  // A workflow of one tool or of several steps can't hold a key copy.
  const noKey = () => first() !== "ai" || more().length > 0;
  const allTools = () => first() !== "ai" && more().every((s) => s.kind === "tool");
  const usesAi = () => !allTools();
  const [fetches, setFetches] = createSignal(false);
  const [servers, setServers] = createSignal<string[]>([]);
  // The services a draft named that the member no longer has.
  const [goneServers, setGoneServers] = createSignal<string[]>([]);
  // Which switches each listed service has, read once a listed one is ticked.
  const [services, setServices] = createSignal<AiService[] | null>(null);
  let servicesAsked = false;
  createEffect(() => {
    if (servicesAsked || !formOpen() || !props.servers.some((s) => s.preset && servers().includes(s.id))) return;
    servicesAsked = true;
    api().aiServices().then(setServices, () => { servicesAsked = false; });
  });
  const [level, setLevel] = createSignal<Level>("ask");
  const saves = () => level() === "auto";
  const [device, setDevice] = createSignal(false);
  // The clients whose changes start the workflow with its whole reach.
  const [fullAccess, setFullAccess] = createSignal<ReadonlySet<string>>(new Set());
  // The connected accounts' providers whose syncs start it with its whole reach.
  const [fullIntegrations, setFullIntegrations] = createSignal<ReadonlySet<string>>(new Set());
  // An extension's workflow takes only its level and the time of day from the form.
  const owned = () => !!editing()?.extension;
  // An outside client's proposal, opened for review. Saving turns it on,
  // except one that follows instructions while AI is off, which stays paused.
  const reviewing = () => !!editing()?.proposed_by;
  const reviewedId = () => (reviewing() ? editing()!.id : null);
  const turnsOn = () => props.enabled || allTools();

  // Encrypted data: the workspace's end-to-end encrypted collections, those
  // this device holds, and whether it can give the server a copy of them.
  const keys = () => keysFor(props.store);
  const [encrypted, setEncrypted] = createSignal<[string, string][]>([]);
  const [heldKeys, setHeldKeys] = createSignal<[string, string][]>([]);
  const [grants, setGrants] = createSignal(false);
  // Read each time the form opens: a device approval or a new key changes them.
  const readKeys = () => void keys().ready().then(() => batch(() => {
    setEncrypted(keys().encryptedCollections());
    setHeldKeys(keys().encryptedCollections().filter(([e, c]) => keys().holds(e, c)));
    setGrants(keys().grantsWorkflowKeys);
  }), () => {});
  readKeys();
  // Null until the member changes the choice; the form then shows the default picks.
  const [chosenKeys, setChosenKeys] = createSignal<ReadonlySet<string> | null>(null);
  const [keyDays, setKeyDays] = createSignal(FALLBACK_DAYS);
  const [keySearch, setKeySearch] = createSignal(false);
  // Opt-outs of the rule that a run, once it has read encrypted data, stops
  // searching the web and saving without asking. Each needs its parent on.
  const [searchAfter, setSearchAfter] = createSignal(false);
  const [saveAfter, setSaveAfter] = createSignal(false);
  // A copy exists and the member asked to give it again.
  const [renewing, setRenewing] = createSignal(false);

  // The saved arguments for the saved tool, the schema's defaults for another.
  function valuesFor(name: string): ToolValues {
    const chosen = tools()?.find((t) => t.name === name);
    const from = editing() ?? copied();
    const first = from?.steps?.[0];
    const saved = from?.tool === name ? from.tool_arguments : first?.kind === "tool" && first.tool === name ? first.arguments : null;
    return chosen ? toolValues(chosen, saved) : {};
  }
  function chooseTool(name: string) {
    const chosen = tools()?.find((t) => t.name === name);
    batch(() => {
      setToolName(name);
      setValues(valuesFor(name));
      // The server refuses a remote tool of a server the workflow was not given.
      if (chosen?.server_id && !servers().includes(chosen.server_id)) setServers([...servers(), chosen.server_id]);
    });
  }
  // Read once for each time the form is open, when "Tool" is first chosen.
  createEffect(() => {
    if (!(adding() || editing()) || !(fixed() || more().some((s) => s.kind === "tool")) || untrack(tools)) return;
    let current = true;
    onCleanup(() => (current = false));
    void attempt(async () => {
      const list = await api().workflowTools();
      if (!current) return;
      const steps = untrack(() => editing() ?? copied())?.steps;
      const [untyped, typed] = [moreOf(steps, null), moreOf(steps, list)];
      // Only a saved step the member hasn't changed is read again.
      const read = (all: MoreStep[]) => all.map((s, i) => (JSON.stringify(s) === JSON.stringify(untyped[i]) ? typed[i]! : s));
      keepClean(() => {
        const was = JSON.parse(untrack(filled)) as Fields;
        setTools(list);
        chooseTool(toolName());
        setMore(read(more()));
        if (restored) putBack(restored, ["values"]);
        setFilled(JSON.stringify({ ...was, values: valuesFor(was.toolName), more: read(was.more) }));
      });
    });
  });

  // What the form holds, to tell whether the member changed it since it was filled.
  const fields = () => ({
    name: name(), starts: startsOf(draft), conditions: conditionsOf(draft), agent: agent(), instructions: instructions(), first: first(), toolName: toolName(), values: values(), sources: sources(), more: more(),
    fetches: fetches(), servers: servers(), level: level(), device: device(), fullAccess: [...fullAccess()], fullIntegrations: [...fullIntegrations()],
    chosenKeys: chosenKeys() && [...chosenKeys()!], keyDays: keyDays(), keySearch: keySearch(), searchAfter: searchAfter(), saveAfter: saveAfter()
  });
  type Fields = ReturnType<typeof fields>;
  const formState = () => {
    // Tracks every field of the draft: `startsOf` and `conditionsOf` read it untracked.
    JSON.stringify(draft);
    return JSON.stringify(fields());
  };
  const [filled, setFilled] = createSignal("");
  const unsaved = () => formOpen() && formState() !== filled();
  // Runs `change`, which fills the form without the member, so it isn't an edit.
  function keepClean(change: () => void) {
    const edited = untrack(unsaved);
    batch(() => {
      change();
      if (!edited) setFilled(untrack(formState));
    });
  }
  // Runs `go`, which fills the form again or closes it, asking first when it holds an edit.
  const leave = (go: () => unknown) => void unsavedGuard(() => { forget(); go(); }, unsaved).dismiss();

  // Edits outlast the screen: it is drawn anew each time the member comes to
  // it. `from` is what the form was filled with, so only what the member
  // changed goes back over a workflow that changed since.
  interface Edits { from: string; now: string; draft: BlocksDraft; newsStep: NewsStep; goneServers: string[] }
  const kept = keptEdits<Edits>(props.store, "workflow");
  // What a new workflow was started from, by the words `add` takes; "" for nothing.
  const [source, setSource] = createSignal("");
  const record = () => editing()?.id ?? NEW + source();
  const forget = () => {
    if (!formOpen()) return;
    kept.set(record(), null);
    // The next new workflow isn't the one being made.
    if (!editing()) setSaving((s) => s && { ...s, record: null });
  };
  createEffect(() => {
    if (!formOpen()) return;
    const now = formState();
    kept.set(record(), now === filled() ? null : { from: filled(), now, draft: structuredClone(unwrap(draft)), newsStep, goneServers: goneServers() });
  });
  // The edits put back since the form was filled, until its tools have loaded.
  let restored: Edits | null = null;
  function putBack(edits: Edits, only?: (keyof Fields)[]) {
    const [from, now] = [JSON.parse(edits.from), JSON.parse(edits.now)] as [Fields, Fields];
    const put: { [F in keyof Fields]: (value: Fields[F]) => void } = {
      name: setName, agent: setAgent, instructions: setInstructions, first: setFirst, toolName: setToolName, values: (v) => { setToolName(now.toolName); setValues(v); }, sources: setSources, more: setMore, fetches: setFetches,
      servers: setServers, level: (v) => { if (reviewing() || editing()?.level !== "off") setLevel(v); }, device: setDevice, keyDays: setKeyDays, keySearch: setKeySearch, searchAfter: setSearchAfter, saveAfter: setSaveAfter,
      starts: () => setDraft(structuredClone(edits.draft)), conditions: () => setDraft(structuredClone(edits.draft)),
      fullAccess: (v) => setFullAccess(new Set(v)), fullIntegrations: (v) => setFullIntegrations(new Set(v)), chosenKeys: (v) => setChosenKeys(v && new Set(v))
    };
    const one = <F extends keyof Fields>(field: F) => { if (JSON.stringify(from[field]) !== JSON.stringify(now[field])) put[field](now[field]); };
    batch(() => { for (const field of only ?? (Object.keys(put) as (keyof Fields)[])) one(field); });
  }
  // Puts the kept edits of the record just filled in back, and answers whether there were any.
  function restore() {
    const edits = kept.get(untrack(record));
    if (!edits) return false;
    batch(() => {
      if (editing()) putBack(edits);
      else {
        // A new one is put back whole: what it was filled from isn't saved anywhere.
        putBack({ ...edits, from: formState() });
        setFilled(edits.from);
      }
    });
    restored = edits;
    newsStep = edits.newsStep;
    setGoneServers(edits.goneServers);
    return true;
  }
  // Counts the forms filled, so a save's answer can tell whether its own is still open.
  let form = 0;
  let gone = false;
  onCleanup(() => { form++; gone = true; });
  function fill(w: Workflow | null) {
    restored = null;
    form++;
    batch(() => {
      // A workflow of several steps comes as `steps`; the first goes in the
      // form's first step.
      const saved = w?.steps && w.steps.length > 1 ? w.steps[0]! : null;
      const reads = saved?.kind === "tool" && saved.tool === WHATS_NEW ? saved : null;
      setFirst(reads ? "news" : (saved ? saved.kind === "tool" : w?.tool) ? "tool" : "ai");
      setSources(reads ? cardsOf(reads.arguments) : null);
      setGoneServers([]);
      newsStep = reads ? "own" : null;
      clearRefusal();
      setMore(moreOf(saved ? w!.steps : null, tools()));
      setName(w?.name ?? ""); setDraft(draftOf(w)); setAgent(w?.agent_id ?? "");
      // A proposal comes on Ask, with "Fetch web pages" off and no remote
      // servers, whatever the client asked for.
      setInstructions(saved?.kind === "ai" ? saved.instructions : w?.instructions ?? ""); setFetches(!w?.proposed_by && (w?.fetches ?? false));
      setServers(w?.proposed_by ? [] : w?.remote_server_ids ?? []); setLevel(!w || w.proposed_by ? "ask" : w.level);
      setDevice(w?.runs_on === "device");
      setFullAccess(new Set(w?.full_access_clients ?? []));
      setFullIntegrations(new Set(w?.full_access_integrations ?? []));
      setChosenKeys(null); setKeyDays(FALLBACK_DAYS); setKeySearch(false); setRenewing(false);
      setSearchAfter(false); setSaveAfter(!w?.proposed_by && !!w?.save_after_read);
      chooseTool(reads ? "" : saved?.kind === "tool" ? saved.tool : w?.tool ?? "");
      setFilled(untrack(formState));
    });
  }
  // Each type keeps what it had. "What's new" needs a step after it: with none
  // it takes the instructions of step 1 there, and gives them back.
  function chooseFirst(next: "ai" | "tool" | "news") {
    const typed = !!instructions().trim();
    const only = more().length === 1 ? more()[0]! : null;
    batch(() => {
      if (next === "news") {
        newsStep = more().length ? null : typed ? "moved" : "own";
        if (newsStep) {
          setMore([props.enabled || typed ? { kind: "ai", instructions: instructions() } : { kind: "tool", tool: "", values: {} }]);
          setInstructions("");
        }
      } else if (newsStep && only) {
        const empty = only.kind === "ai" ? !only.instructions.trim() : !only.tool;
        // Its own step stays beside a tool, so saving doesn't drop it.
        if (empty) setMore([]);
        else if (only.kind === "ai" && !typed && (next === "ai" || newsStep === "moved")) {
          setInstructions(only.instructions);
          setMore([]);
        }
      }
      if (next !== "news") newsStep = null;
      setFirst(next);
    });
  }
  let group!: HTMLDivElement;
  const focusName = () => requestAnimationFrame(() => document.getElementById("workflow-name")?.focus());
  // The heading, so a phone doesn't open its keyboard over the workflow.
  const focusTitle = () => requestAnimationFrame(() => document.getElementById("workflow-pane-title")?.focus());
  // The step of the form that a run stopped at, for "Edit workflow".
  const focusStep = (step = 1) => void requestAnimationFrame(() => {
    const field = group.querySelectorAll(".workflow-step")[step - 1]?.querySelector<HTMLElement>(STEP_FIELD);
    if (!field) return focusTitle();
    field.scrollIntoView?.({ block: "center" });
    field.focus({ preventScroll: true });
  });
  // What the last save refused, shown under its card until the next edit.
  const [invalid, setInvalid] = createSignal<BlocksProblem | null>(null);
  const [refused, setRefused] = createSignal<StepProblem | null>(null);
  const atFirst = () => { const at = refused(); return at?.step === 1 && at.key ? { key: at.key, text: at.text } : null; };
  const clearRefusal = () => batch(() => { setInvalid(null); setRefused(null); });
  // A source's card takes focus itself (workflow_sources.tsx).
  createEffect(on(refused, (at) => {
    const step = at && !at.at && group.querySelectorAll(".workflow-step")[at.step - 1];
    if (step) step.querySelector<HTMLElement>(at.key ? "[aria-invalid]" : STEP_FIELD)?.focus();
  }, { defer: true }));
  function reset() { forget(); close(); }
  // Keeps the edits, and puts focus back where the form was opened from.
  function close() {
    const edited = editing()?.id;
    batch(() => { setAdding(false); setEditing(null); setCopied(null); setOpen(null); setRuns([]); setTools(null); fill(null); });
    requestAnimationFrame(() => (edited ? rowButton(edited) : newButton())?.focus());
  }
  const rowButton = (id: string) => rows.get(id)?.querySelector<HTMLElement>("button");
  // The page's "New workflow", where focus goes when there is no row for it.
  const newButton = () => group.closest(".page")?.querySelector<HTMLElement>(".workflows-new");
  // `from`: "copy:<id>" of a duplicate, or what else the caller fills it
  // from. Answers whether that one's kept edits are back, so the caller must not.
  function add(from = "") {
    let back = false;
    batch(() => {
      setOpen(null); setEditing(null); setCopied((from.startsWith(COPY) && byId(from.slice(COPY.length))) || null); setSource(from); fill(null); setAdding(true);
      // With AI off a workflow can only run one tool.
      keepClean(() => setFirst(props.enabled ? "ai" : "tool"));
      back = restore();
    });
    readKeys();
    focusName();
    return back;
  }
  // One that is open already keeps its form as it is.
  function openRow(w: Workflow) {
    if (editing()?.id !== w.id) leave(() => edit(w));
  }
  function review(w: Workflow, run?: string) {
    if (editing()?.id === w.id) void refresh().then(() => landOnRuns(run));
    else leave(() => edit(w).then(() => landOnRuns(run)));
  }
  props.bindAdd(() => leave(() => add()));
  props.bindOpen((id, run) => {
    const w = byId(id);
    if (!w) return;
    if (run) return review(w, run);
    if (editing()?.id === id) focusTitle();
    openRow(w);
  });
  function duplicate(w: Workflow) {
    if (!add(COPY + w.id)) fill({ ...w, name: `${w.name.slice(0, 75)} copy`, full_access_clients: [], full_access_integrations: [] });
  }
  function startFrom(example: Example) {
    if (!add(`example:${example.name}`)) keepClean(() => {
      setName(example.name);
      setInstructions(example.instructions);
      setDraft(draftOf({ starts: example.starts, conditions: null }));
    });
  }
  // "Automate…" on a record: a change start for its kind, narrowed to its
  // project or folder when it has one, named after it.
  let automated = false;
  createEffect(() => {
    const [kind, id] = (props.automate ?? "").split(":");
    if (automated || !loaded() || !id) return;
    automated = true;
    untrack(() => {
      const task = kind === "task" ? props.store.tasks.get(id) : undefined;
      const page = kind === "note" ? props.store.pages.get(id) : undefined;
      if (!task && !page) return;
      const start: WorkflowStart = { kind: "change", days: null, run_at: null, every_hours: null, on_record: task ? "Task" : "Page", on_action: "updated" };
      const narrow = task?.project_id ? { kind: "task_project", project_id: task.project_id } : page?.parent_id ? { kind: "note_folder", page_id: page.parent_id } : null;
      if (!add(`automate:${props.automate}`)) keepClean(() => {
        setName((task ? task.title : noteTitle(page!)).slice(0, 80));
        setDraft(draftOf({ starts: [start], conditions: narrow ? { clock: [], match: "all", items: [narrow] } : null }));
      });
    });
  });
  // A new workflow filled from words: the composer's reading or a request to
  // the AI, with one start at most and named after its instructions, or the
  // whole draft of an answer.
  let drafted = false;
  createEffect(() => {
    if (drafted || !loaded() || !props.draft) return;
    drafted = true;
    let read: WorkflowDraft | null = null;
    try { read = JSON.parse(props.draft); } catch { return; }
    if (!read || typeof read !== "object") return;
    const text = typeof read.instructions === "string" ? read.instructions.trim() : "";
    const s = read.start;
    if (s && !["schedule", "interval", "change"].includes(String(s.kind))) return;
    const starts: WorkflowStart[] = Array.isArray(read.starts) ? read.starts : s ? [{
      kind: s.kind!, days: s.kind === "schedule" ? s.days ?? "daily" : null, run_at: s.kind === "schedule" ? s.run_at ?? "09:00" : null,
      every_hours: s.kind === "interval" ? s.every_hours ?? 24 : null, on_record: s.kind === "change" ? s.on_record ?? null : null, on_action: s.kind === "change" ? s.on_action ?? null : null
    }] : [];
    const services = Array.isArray(read.services) ? read.services : [];
    const has = (service: { id: string }) => props.servers.some((own) => own.id === service.id);
    untrack(() => {
      if (!add(`draft:${props.draft}`)) batch(() => {
        setName(String(read.name ?? text).slice(0, 80));
        // Also with AI off, so that the words show.
        if (text) setFirst("ai");
        setInstructions(text);
        setDraft(draftOf({ starts, conditions: null }));
        setServers(services.filter(has).map((service) => service.id));
        setGoneServers(services.filter((service) => !has(service)).map((service) => service.name));
        setFetches(read.fetches === true);
      });
    });
  });
  async function edit(w: Workflow) {
    batch(() => { setOpen(null); setRuns([]); setAdding(false); setCopied(null); setTools(null); setEditing(w); fill(w); restore(); });
    readKeys();
    focusTitle();
    if (!w.proposed_by) await showRuns(w.id);
  }
  // The form the member left with edits opens again, unless the address
  // names what to open.
  let reopened = false;
  createEffect(() => {
    if (reopened || !loaded()) return;
    reopened = true;
    if (props.focus || props.automate || props.draft) return;
    untrack(() => {
      for (const id of kept.records()) {
        const w = byId(id);
        if (w) return void edit(w);
        if (id.startsWith(NEW)) { add(id.slice(NEW.length)); return focusTitle(); }
        // Deleted since.
        kept.set(id, null);
      }
    });
  });
  const toggled = (set: ReadonlySet<string>, value: string, on: boolean) => new Set([...set].filter((x) => x !== value).concat(on ? [value] : []));

  // `step`: the tool to run and its arguments, or null to follow the instructions.
  // `extra`: the steps after the first, read by `readMore`.
  function attrs(step: { tool: Pick<WorkflowTool, "name" | "server_id">; arguments: Record<string, unknown> } | null, extra: { steps: WorkflowStep[]; servers: string[] } | null = null): WorkflowAttrs {
    // A server removed since the workflow was saved is left out, or the save is refused.
    const own = outboundLocked() ? [] : servers().filter((id) => props.servers.some((s) => s.id === id));
    const first: WorkflowStep = step ? { kind: "tool", tool: step.tool.name, arguments: step.arguments } : { kind: "ai", instructions: instructions().trim() };
    // Several steps go as `steps` alone: the server refuses them sent with
    // instructions or a tool.
    const what = extra?.steps.length
      ? {
        steps: [first, ...extra.steps],
        fetches: usesAi() && !fetchesOff() && fetches(),
        remote_server_ids: [...new Set([...(usesAi() ? own : []), ...(step?.tool.server_id ? [step.tool.server_id] : []), ...extra.servers])]
      } as unknown as Pick<WorkflowAttrs, "instructions" | "tool" | "tool_arguments" | "fetches" | "remote_server_ids">
      : step
        ? { instructions: null, tool: step.tool.name, tool_arguments: step.arguments, fetches: false, remote_server_ids: step.tool.server_id ? [step.tool.server_id] : [] }
        : { instructions: instructions().trim(), tool: null, tool_arguments: null, fetches: !outboundLocked() && fetches(), remote_server_ids: own };
    return {
      name: name().trim(), level: level(),
      ...what,
      ...(!editing() && agent() && usesAi() && { agent_id: agent() }),
      starts: startsOf(draft), conditions: conditionsOf(draft),
      runs_on: runsOnDevice() ? "device" : "server",
      // Off keeps the choice for when it is resumed.
      ...(level() !== "off" && { save_after_read: savesAfterRead() })
    };
  }
  // What is being saved, until its answer or the end of the native dialog that
  // gives the server a key: a second press would save, or ask, twice.
  const [saving, setSaving] = createSignal<{ form: number; record: string | null } | null>(null);
  // Whether the open form is of the record that an earlier, closed form is saving.
  const locked = () => formOpen() && !!saving() && saving()!.form !== form && saving()!.record === record();
  async function save(e: SubmitEvent) {
    e.preventDefault();
    const mine = form;
    const ours = () => form === mine;
    const problem = blocksProblem(draft, owned() ? null : editing(), props.blocks?.records);
    batch(() => { setInvalid(problem); setRefused(null); });
    if (problem) return;
    let step = null;
    if (news()) {
      const wrong = sourcesProblem(cards());
      if (wrong) return void setRefused({ ...wrong, step: 1 });
      step = { tool: { name: WHATS_NEW, server_id: null }, arguments: { sources: sourcesOf(cards()) } };
    } else if (fixed()) {
      const chosenTool = tool();
      if (!chosenTool) return notice({ kind: "failed", text: toolName() ? "Choose another tool." : "Choose a tool." });
      const read = toolArguments(chosenTool, values());
      if ("error" in read) return read.key ? void setRefused({ step: 1, key: read.key, text: read.error }) : notice({ kind: "failed", text: read.error });
      step = { tool: chosenTool, arguments: read.arguments };
    }
    const extra = readMore(more(), tools(), news());
    if ("problem" in extra) return void setRefused(extra.problem);
    const current = editing();
    const full = attrs(step, extra);
    // A proposal's save sends every setting, which the server needs to turn it on.
    const sent: Partial<WorkflowAttrs> & { name: string; enabled?: boolean; full_access_clients?: string[] } = current?.extension
      ? { name: current.name, level: level(), starts: startsOf(draft), ...(afterReadOffered() ? { save_after_read: saveAfter() } : {}) }
      : { ...full, ...(reviewing() && !turnsOn() && { enabled: false }) };
    // An unchanged level isn't sent, so an edit doesn't undo a level set
    // elsewhere or resume a workflow the server has paused since.
    if (current && !reviewing() && level() === current.level) delete sent.level;
    if (current && !current.extension && agent() !== (current.agent_id ?? "")) sent.agent_id = agent() || null;
    // The list replaces the server's, so it goes only when a tick changed.
    const before = new Set(current?.full_access_clients ?? []);
    if (trustOffered() && (before.size !== fullAccess().size || [...fullAccess()].some((id) => !before.has(id)))) sent.full_access_clients = [...fullAccess()];
    // Read now: closing the form clears them.
    const search = !!props.webSearch && keySearch();
    const scope = { collections: keyed(), days: keyDays(), search, searchAfter: search && searchAfter(), saveAfter: saves() && saveAfter() };
    const ticks = current ? integrationTicks(current) : [];
    const steps = more().length + 1;
    const [sentRecord, sentState] = [record(), formState()];
    const unsavedText = (text: string) => (ours() ? text : `${sent.name} wasn't saved. ${text}`);
    const send = async (request: () => Promise<Workflow>) => {
      try {
        const answer = await request();
        // Closed with "Back", the form left its edits kept.
        if (!ours() && kept.get(sentRecord)?.now === sentState) kept.set(sentRecord, null);
        return answer;
      } catch (e) {
        throw ours() || !(e instanceof ApiError) ? e : new ApiError(e.status, unsavedText(e.message), e.data);
      }
    };
    const done = () => { if (ours() || (!gone && locked())) reset(); };
    // The dialog opened by default: cancelling it still saves the edit, with no copy.
    const byDefault = chosenKeys() === null;
    if (saving()) return;
    setSaving({ form: mine, record: sentRecord });
    if (!scope.collections.length) {
      // A refusal that names a step shows at that step instead of in a note.
      let refusal = false;
      const ok = await attempt(async () => {
        try {
          if (current) {
            replace(await send(() => api().updateWorkflow(current.id, sent)));
            await sendIntegrations(current.id, ticks);
          } else {
            const created = await send(() => api().createWorkflow(full));
            setList([...(loaded() ?? []), created]);
          }
        } catch (e) {
          if (!ours() || !(e instanceof ApiError)) throw e;
          const named = refusedStep(e.message);
          const later = named && named > 1 ? more()[named - 2] : undefined;
          const at = refusedField(later ? tools()?.find((t) => later.kind === "tool" && t.name === later.tool) : fixed() ? tool() : undefined, e.message);
          const step = named ?? (at && 1);
          if (!step || step > steps) throw e;
          refusal = true;
          setRefused({ step, text: e.message, ...at });
        }
      });
      if (ok && !refusal) done();
      setSaving(null);
      return;
    }
    try {
      // An edit is sent once, with the grant, so a cancelled dialog changes
      // nothing. A new workflow needs its id for the grant, so it is made first.
      if (current) {
        const grant = await giveKey(current.id, sent.name, saves(), scope);
        if (grant === "cancelled" && byDefault && !current.key) {
          if (await attempt(async () => {
            replace(await send(() => api().updateWorkflow(current.id, sent)));
            await sendIntegrations(current.id, ticks);
          })) done();
          return;
        }
        if (grant === "cancelled") return notice({ text: "Nothing was saved: you cancelled giving the server the key." });
        if ("error" in grant) return notice({ kind: "failed", text: unsavedText(grant.error) });
        if (await attempt(async () => {
          replace(await send(() => api().updateWorkflow(current.id, { ...sent, key: grant })));
          await sendIntegrations(current.id, ticks);
        })) done();
        return;
      }
      // Asked first, so a server that can't hold a key refuses before anything is made.
      const holder = await api().workflowKeyHolder().catch((e) => (notice({ kind: "failed", text: unsavedText(errorText(e)) }), null));
      if (!holder) return;
      let created: Workflow;
      try {
        created = await send(() => api().createWorkflow(full));
      } catch (e) {
        return notice({ kind: "failed", text: errorText(e) });
      }
      setList([...(loaded() ?? []), created]);
      done();
      const keyless = (why: string) => created.runs_on === "device"
        ? `Created ${created.name}. It runs only on your devices: ${why}`
        : `Created ${created.name}. It can't read encrypted data: ${why}`;
      const grant = await giveKey(created.id, created.name, created.level === "auto", scope, holder);
      if (grant === "cancelled") return notice({ text: keyless("you cancelled giving the server the key.") });
      if ("error" in grant) return notice({ kind: "failed", text: keyless(grant.error) });
      try {
        replace(await api().grantWorkflowKey(created.id, grant));
      } catch (e) {
        notice({ kind: "failed", text: keyless(errorText(e)) });
      }
    } finally {
      setSaving(null);
    }
  }

  // Asks in the desktop's native dialog and answers the grant to send, or
  // what went wrong.
  async function giveKey(
    id: string, workflowName: string, saving: boolean,
    scope: { collections: [string, string][]; days: number; search: boolean; searchAfter: boolean; saveAfter: boolean }, known?: WorkflowKeyHolder
  ): Promise<WorkflowKeyGrant | "cancelled" | { error: string }> {
    try {
      const holder = known ?? await api().workflowKeyHolder();
      const { members } = await api().members();
      return await keys().workflowKey({
        workflow_id: id, workflow_name: workflowName, collections: scope.collections, days: scope.days,
        provider_host: holder.provider_host ?? "", holder_public_key: holder.public_key,
        web_search: scope.search, search_host: holder.search_host, saves: saving, shared: members.length > 1,
        search_after_read: scope.searchAfter, save_after_read: saving && scope.saveAfter
      });
    } catch (e) {
      if (e instanceof KeyError && e.kind === "declined") return "cancelled";
      return { error: errorText(e) };
    }
  }

  async function turnOff(w: Workflow) {
    if (!(await removeWorkflowKey(props.store, w.id, w.name, "Turn off"))) return;
    const off = { ...w, key: null };
    replace(off);
    if (editing()?.id === w.id) batch(() => { setEditing(off); setRenewing(false); });
  }
  function renew(key: WorkflowKey) {
    batch(() => {
      setChosenKeys(new Set(key.collections.map((c) => `${c.extension_id}|${c.collection}`)));
      setKeySearch(key.web_search && !!props.webSearch);
      setSearchAfter(key.search_after_read && key.web_search && !!props.webSearch);
      // A device workflow's own switch stays as the member set it.
      if (!afterReadOffered()) setSaveAfter(key.save_after_read && saves());
      setRenewing(true);
    });
  }

  // `retries`: the failed run it runs again.
  async function run(w: Workflow, retries?: string) {
    let runId = "";
    if (await attempt(async () => { runId = await startWorkflowRun(props.store, w, retries); })) {
      notice({ text: `Started ${w.name}` });
      void noticeWhenDone(props.store, w, runId);
    }
    // A run that could not start is saved as failed.
    await refresh();
  }
  // The server stops the run before its next request to the model.
  async function stop(w: Workflow) {
    const id = w.last_run?.id;
    if (id && await attempt(() => api().cancelAiRun(id))) notice({ text: `Stopped ${w.name}` });
    await refresh();
  }
  const changeLevel = (w: Workflow, next: Level) => attempt(() => moveToLevel(api(), w, next, changed));

  // The row goes at once and the DELETE is sent when the Undo window ends,
  // so Undo brings the workflow back with its runs.
  function remove(w: Workflow) {
    // An Auto workflow's writes to encrypted notes still waiting for a device go with the workflow.
    const waitingWrites = w.waiting_for_device ?? (open() === w.id ? runs().flatMap((r) => r.actions).filter((a) => a.auto_apply && store().ai.latest(a).status === "proposed").length : 0);
    if (editing()?.id === w.id) reset();
    const show = () => setHidden(toggled(hidden(), w.id, false));
    const hold = props.store.holdWorkflowDelete(w.id);
    held.add(hold.end);
    void hold.sent.then((deleted) => {
      held.delete(hold.end);
      if (deleted) setList((loaded() ?? []).filter((x) => x.id !== w.id));
      show();
    });
    // A discarded proposal hands focus to the next proposal's Review, else
    // the one before, else New workflow.
    const proposals = proposalIds();
    const after = w.proposed_by ? proposals[proposals.indexOf(w.id) + 1] ?? proposals[proposals.indexOf(w.id) - 1] : undefined;
    setHidden(toggled(hidden(), w.id, true));
    if (w.proposed_by) requestAnimationFrame(() => (after ? rowButton(after) : newButton())?.focus());
    const discarded = !waitingWrites ? ""
      : waitingWrites === 1 ? " Its change waiting for one of your devices is discarded."
      : ` Its ${waitingWrites.toLocaleString()} changes waiting for one of your devices are discarded.`;
    deleteNote(w.proposed_by ? `Discarded ${w.name}` : `Deleted ${w.name}. Its run history goes with it.${discarded}`, {
      undo: hold.undo,
      settled: hold.settled
    });
  }
  // Leaving Settings ends the Undo window.
  const held = new Set<() => unknown>();
  onCleanup(() => { for (const end of [...held]) void end(); });

  // The server runs only timed or hand-started instructions on a device, and
  // a proposal on the server.
  const deviceOffered = () => !owned() && !reviewing() && draft.starts.every((s) => s.start.kind === "schedule" || s.start.kind === "interval");
  const names: Names = {
    project: (id) => props.store.project(id)?.name,
    note: (id) => { const p = props.store.pages.get(id); return p && noteTitle(p); },
    member: (id) => props.store.memberName(id),
    get records() { return props.blocks?.records; }
  };
  const runsOnDevice = () => (owned() ? editing()!.runs_on === "device" : deviceOffered() && device() && !news());
  // An extension's "auto" workflow the server moved to devices: the
  // encrypted collections that put it there, as "Posts" or "Notes and Posts".
  const autoOnDevice = () => {
    const w = editing();
    if (!w?.runs_on_auto || w.runs_on !== "device") return null;
    const reach = w.device_context;
    const names = (reach?.records ?? []).map(([, c]) => { const words = c.replace(/[_-]+/g, " "); return `${words[0]!.toUpperCase()}${words.slice(1)}`; });
    if (sealed() && reach?.collections?.some(([e, c]) => e === "aquamarine" && c === "pages")) names.unshift("Notes");
    // People's own records are sent apart from `records`.
    if (!names.length && reach?.people) names.push("People");
    if (!names.length) return "its collections";
    return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]!;
  };
  // The trust list, for a saved workflow of the member's own that a change starts.
  const trustable = () => !owned() && !reviewing() && !!editing() && draft.starts.some((s) => s.start.kind === "change");
  const [devices] = createResource(() => trustable() && editing()!.id, () => api().devices().catch(() => [] as Device[]), { initialValue: [] });
  const [connections] = createResource(() => trustable() && editing()!.id, () => api().connections().catch(() => [] as Provider[]), { initialValue: [] });
  const starters = () => integrationStarters(connections(), draft.starts.map((s) => s.start));
  const trustOffered = () => trustable() && (!!editing()!.writers?.length || starters().length > 0);
  // A tick shows only once the confirm is allowed.
  async function tickFull(writer: WorkflowWriter, box: HTMLInputElement) {
    const on = box.checked;
    if (on) {
      box.checked = false;
      if (!(await confirmFullAccess(writer.name))) return;
    }
    setFullAccess((set) => toggled(set, writer.id, on));
  }
  async function tickIntegration(p: Provider, box: HTMLInputElement) {
    const on = box.checked;
    if (on) {
      box.checked = false;
      if (!(await confirmFullAccess(p.name, true))) return;
    }
    setFullIntegrations((set) => toggled(set, p.provider, on));
  }
  // Each connected account has its own route; only those whose tick changed are sent.
  function integrationTicks(before: Workflow): [string, "full" | "limited"][] {
    if (!trustOffered()) return [];
    const was = new Set(before.full_access_integrations ?? []);
    return starters().filter((p) => fullIntegrations().has(p.provider) !== was.has(p.provider)).map((p) => [p.provider, was.has(p.provider) ? "limited" : "full"]);
  }
  async function sendIntegrations(id: string, ticks: [string, "full" | "limited"][]) {
    for (const [provider, access] of ticks) replace(await api().setWorkflowIntegration(id, provider, access));
  }
  const keyLive = () => (!!copy() && !copy()!.expired) || granting();
  const risky = () => usesAi() &&!runsOnDevice() && saves() && !fetchesOff() && fetches() && servers().some((id) => props.servers.some((s) => s.id === id));
  // The server's copies for the workflow being edited.
  const copy = () => editing()?.key ?? null;
  // Saving would delete the copy, because what it was given for changed.
  const changesCopy = () => {
    const w = editing();
    if (!w?.key) return false;
    if (noKey() || instructions().trim() !== (w.instructions ?? "")) return true;
    // Off changes nothing the copy was given for.
    return level() !== "off" && (saves() !== (w.level === "auto") || savesAfterRead() !== !!w.save_after_read);
  };
  // "Save after read" of a device workflow in a workspace whose notes are
  // encrypted. A copy granted for it is given the same choice.
  const afterReadOffered = () => sealed() && runsOnDevice() && saves();
  const savesAfterRead = () => afterReadOffered() && saveAfter();
  // The collection choices show on a desktop that holds keys, for a new
  // grant or a renewal. A device workflow whose edit would delete its copy
  // is offered a new one at once. One on Off doesn't run, so it needs none.
  const choosing = () => level() !== "off" && !noKey() && grants() && offered().length > 0 && (!copy() || renewing() || (runsOnDevice() && changesCopy()));
  // The held collections whose switch "Run workflows while my devices are
  // off" is on: the only ones a copy may be given for.
  const offered = () => heldKeys().filter(([e, c]) => (store(), fallbackOn(props.store, e, c)));
  // A device workflow reads the encrypted notes on the device, so the copy
  // that lets the server run it while the devices are off is chosen by
  // default: every collection offered, or for a copy being replaced, those
  // of the copy.
  const defaultPicks = () => {
    if (!runsOnDevice()) return new Set<string>();
    const w = editing();
    const ids = offered().filter(([e, c]) => !w || reaches(w, e, c)).map((p) => p.join("|"));
    const from = copy() ? copy()!.collections.map((c) => `${c.extension_id}|${c.collection}`) : ids;
    return new Set(from.filter((id) => ids.includes(id)));
  };
  const picked = () => chosenKeys() ?? defaultPicks();
  // Away from a desktop that holds the whole key, a device workflow with no
  // copy waits for one; such a desktop asks for it when it next starts.
  const waits = (w: Workflow) => !grants() && encrypted().length > 0 && (store(), waitsForCopy(props.store, w));
  // The collections a save would give the server a key to: those chosen that
  // this device holds. A choice it no longer holds is not sent.
  const keyed = createMemo(() => (choosing() ? offered().filter(([e, c]) => picked().has(`${e}|${c}`)) : []));
  const granting = () => keyed().length > 0;
  // What a run of the grant being given stops doing once it reads encrypted data.
  const stopsAfterRead = () => listed([keySearch() && props.webSearch && "searching the web", saves() && "saving without asking"].filter((s): s is string => !!s));
  // The server refuses a workflow that reads encrypted data, or decrypted notes from a device, and can send it out.
  const outboundLocked = () => !noKey() && (!!copy() || granting() || runsOnDevice());
  const fetchesOff = () => outboundLocked() || news();
  const outboundChosen = () => !runsOnDevice() && (fetches() || servers().some((id) => props.servers.some((s) => s.id === id)));
  // Saving without a fresh grant deletes the copies when what they were given for changes.
  const dropsCopy = () => changesCopy() && !granting();
  // The server's name for a collection, where a workflow's key copy gives one, so one form never names it two ways.
  const labels = createMemo(() => new Map((loaded() ?? []).flatMap((w) => w.key?.collections ?? []).map((c) => [`${c.extension_id}|${c.collection}`, c.label])));
  const keyName = ([e, c]: [string, string]) => labels().get(`${e}|${c}`) ?? (e === CORE ? (c === "pages" ? "Notes" : c === "calendar_events" ? "Calendar" : c) : `${c.replace(/_/g, " ")} (${e})`);
  // Each keyed run read with the copies the workflow had then; the current ones name them.
  const keyedRun = (w: Workflow) => `read encrypted ${w.key ? keyLabels(w.key) : "data"}`;
  // With AI off, only a workflow that already has instructions keeps them.
  const instructionsOff = () => !props.enabled && !instructions().trim() && !(editing() ?? copied())?.instructions;
  // Set while AI is off for a workflow that uses a model.
  const needsAi = (w: Workflow) => (props.enabled || !usesModel(w) ? {} : { disabled: true, title: NEEDS_AI });
  const cantRun = (w: Workflow) => (inDemo(props.store) ? { disabled: true, title: "The demo doesn't run workflows" } : needsAi(w));
  // A run uses the saved workflow, not the open form's edits.
  const needsSave = (w: Workflow) => (unsaved() && !inDemo(props.store) ? { disabled: true, title: SAVE_FIRST } : cantRun(w));
  // Tasks are handed to an agent through this workflow, so it stays with it.
  const takesTasks = () => !!editing()?.agent_id && JSON.stringify(editing()!.conditions ?? null).includes('"task_assignee"');
  // Choosing a model makes step 1 Instructions, so not while it is "What's new".
  const noModel = () => instructionsOff() || (news() && allTools());
  const runsWith = () => (allTools() ? "none" : agent());
  function chooseRunsWith(select: HTMLSelectElement) {
    const next = select.value;
    if (next === "new") { select.value = runsWith(); return props.onNewAgent?.(); }
    batch(() => {
      if (next !== "none") setAgent(next);
      if ((next === "none") !== allTools()) setFirst(next === "none" ? "tool" : "ai");
    });
  }
  // The workspace's own tools, then each remote server's under its name.
  const toolGroups = () => {
    const groups = new Map<string, WorkflowTool[]>();
    for (const t of tools() ?? []) groups.set(t.server ?? "", [...(groups.get(t.server ?? "") ?? []), t]);
    return [...groups].sort(([a], [b]) => Number(!!a) - Number(!!b));
  };
  // A run is headed by when it started: its prompt is the workflow's own
  // instructions, and for a change the record ids the model was given.
  const startedAt = (r: AiRun, w: Workflow) => {
    const text = dayAndTime(r.created_at, store().timeFormat, store().timezone);
    const by = r.asked_by ? `asked by ${r.asked_by}` : r.started_by && `started by ${r.started_by.name}`;
    return [text, by, ranOnText(r.ran_on, thisSession()), r.keyed && keyedRun(w), r.retry_of && (r.went_on_from ? `went on from step ${r.went_on_from}` : "tried again"), usageText(r)]
      .filter((p): p is string => !!p).map(capital).join(". ");
  };
  // "1,240 tokens, about 0.02".
  const usageText = (r: AiRun) => {
    const output = r.usage?.output_tokens ?? 0;
    const counted = r.usage?.counted_tokens ?? (r.usage?.input_tokens ?? 0) + output;
    if (!counted) return r.usage?.unreported ? "tokens not reported" : null;
    return `${counted.toLocaleString()} tokens${r.usage?.unreported ? NOT_ALL_REPORTED : aboutCost(counted, output, store().preferences)}`;
  };
  // Whose access a run held to its starter's scopes ran with, after the
  // reply, and the way to give that starter full access: a client of the
  // member's (by id), or a connected account (no id, found by its name). A
  // client that asked is named by id only when it can be listed, and need
  // not be one of the workflow's writers.
  const limits = (r: AiRun, w: Workflow) => {
    const scopes = r.limited_to;
    if (!scopes) return undefined;
    const client = !r.asked_by || r.started_by?.id ? r.started_by : null;
    const kinds = scopeKinds(scopes) || "nothing";
    const trusts = !!client && !w.extension && (client.id
      ? (!!r.asked_by || !!w.writers?.some((x) => x.id === client.id)) && !w.full_access_clients?.includes(client.id)
      : true);
    return (
      <p class="ai-run-limits">
        {client ? `Ran with ${client.name}'s access (${kinds} only)` : `Ran with limited access (${kinds} only)`}
        <Show when={trusts}>{" "}<Button variant="link" onClick={() => void giveFull(r, w)}>Give full access</Button></Show>
      </p>
    );
  };
  async function giveFull(r: AiRun, w: Workflow) {
    const client = r.started_by!;
    const unreached = unreachedKinds(r.limited_to!, w.fetches, w.remote_server_ids.length > 0);
    await attempt(async () => {
      let provider: Provider | undefined;
      if (!client.id) {
        provider = (await api().connections()).find((p) => p.name === client.name && p.connection);
        if (!provider) throw new Error(`${client.name} is no longer connected.`);
      }
      if (!(await confirmFullAccess(client.name, !!provider, unreached))) return;
      replace(await (provider ? api().setWorkflowIntegration(w.id, provider.provider, "full") : api().setWorkflowClient(w.id, client.id!, "full")));
      notice({ text: `${client.name} has full access to ${w.name}` });
    });
  }
  // A device workflow whose start has come, which no device has taken and no key copy lets the server run.
  const waitingForDevice = (w: Workflow) => w.enabled && onDevice(w) && !!w.due && w.last_run?.status !== "running" && !(w.key && !w.key.expired);
  // A run that failed on one change's error shows it on that change only.
  // A fixed step's reply that only restates its one change is left out: the
  // change's row shows the same summary and its status. A reply with a reason stays.
  // A device's write never has one, and its summary may be shortened once applied.
  const restates = (r: AiRun) => r.actions.length === 1 && (
    STEP_REPLIES.some((head) => r.reply === `${head}: ${r.actions[0].summary}.`) ||
    (r.actions[0].auto_apply && !!r.reply?.startsWith(`${DEVICE_REPLY}: `))
  );
  const unrepeated = (r: AiRun) => {
    let shown = r;
    if (r.error && r.actions.some((a) => a.error === r.error)) shown = { ...shown, error: null };
    if (restates(r)) shown = { ...shown, reply: null };
    return shown;
  };
  const toolHint = () => (tools() && toolName() && !tool() ? "This tool is no longer available." : tool()?.description);
  const toolOption = (t: WorkflowTool) => <option value={t.name} selected={t.name === toolName()}>{t.label}</option>;

  const running = (w: Workflow) => w.last_run?.status === "running";
  const aiOff = (w: Workflow) => !props.enabled && usesModel(w);
  const hintOf = (w: Workflow) => (w.extension ? extensionHint : workflowHint)(w, names, aiOff(w), store().timeFormat, store().timezone, waits(w), setsOf(w).length > 0);
  // What the row says under the name, when something needs the member.
  const attention = (w: Workflow) => {
    if (proposed(w)) return `Proposed by ${w.proposed_by}`;
    const why = pausedWhy(w);
    const parts = why ? [why] : [
      ...problemsOf(w, names, aiOff(w)),
      ...(waitingForDevice(w) ? [DEVICE_REPLY] : [])
    ];
    return parts.map(capital).join(". ");
  };
  const toReview = (w: Workflow) => (!proposed(w) && w.waiting) || 0;
  // The cards in Needs you that have its changes.
  const setsOf = (w: Workflow) => (toReview(w) ? cardSets(store(), (a) => (a.workflow_id ? a.workflow_id === w.id : a.workflow_name === w.name)) : []);
  const openCard = (w: Workflow) => openSet(props.store, () => setsOf(byId(w.id) ?? w), openNeeds, (run) => { void refresh(); review(w, run); });
  const startsText = (w: Workflow) => startsPhrase(w.starts ?? [], store().timeFormat, names.records);
  const lastRun = (w: Workflow) => {
    const run = w.last_run;
    if (!run) return "";
    if (run.status === "running") return "Running";
    const when = shortWhen(run.at, store().timeFormat, store().timezone);
    return run.status === "failed" ? `Failed ${when}` : run.status === "cancelled" ? `Stopped ${when}` : when;
  };
  // A failed run's text opens the workflow at that run.
  const failed = (w: Workflow) => w.last_run?.status === "failed";
  const lastRunText = (w: () => Workflow) => (
    <Show when={failed(w())} fallback={lastRun(w())}>
      <Button variant="link" data-tone="danger" class="workflows-failed" aria-label={`${lastRun(w())}, ${w().name}`} onClick={() => review(w(), w().last_run!.id)}>{lastRun(w())}</Button>
    </Show>
  );
  const history = () => import("./workflow_history");
  // An extension's workflow has no Delete: it goes when the extension is uninstalled.
  const actionsOf = (w: Workflow): (MenuAction | false)[] => [
    !w.extension && !inDemo(props.store) && { label: "Duplicate", run: () => leave(() => duplicate(w)) },
    !w.extension && !inDemo(props.store) && { label: "History", run: () => void history().then((m) => m.openWorkflowHistory(props.store, w, changed)) },
    !w.extension && { label: "Export", run: () => void history().then((m) => m.exportWorkflow(w)) },
    !w.extension && { label: "Delete", run: () => remove(w) }
  ];

  const workflowRow = (id: string) => (
    <Show when={byId(id)}>{(w) => (
      <tr ref={(el) => rows.set(id, el)} class="workflows-row" classList={{ off: !w().enabled && !proposed(w()) }} aria-current={editing()?.id === id ? "true" : undefined}
        onClick={(e) => { if (!(e.target as Element).closest("button, a, [role=menu], [role=dialog], .workflows-switch")) openRow(w()); }}>
        <td class="workflows-name">
          <button type="button" class="gview-open" onClick={() => openRow(w())}>{w().name}</button>
          <Show when={w().extension}>{(ext) => <span class="hint">From {ext().name ?? ext().id}</span>}</Show>
          <span class="hint workflows-under">
            <Facts of={[(running(w()) || failed(w())) && lastRunText(w), startsText(w())]} />
          </span>
          <Show when={setsOf(w()).map((set) => cardTitle(store(), set)).join(", ")} fallback={
            <Show when={toReview(w())}>{(n) => (
              <Button variant="link" class="workflows-review" aria-label={`${waitingText(n())}, ${w().name}`} onClick={() => review(w())}>{waitingText(n())}</Button>
            )}</Show>
          }>{(title) => (
            <span class="hint workflows-attention">{title()} <Button variant="link" aria-label={`${IN_NEEDS}: ${title()}, ${w().name}`} onClick={() => void openCard(w())}>{IN_NEEDS}</Button></span>
          )}</Show>
          <Show when={editing()?.id === id ? unsaved() : (w(), kept.get(id))}><span class="hint workflows-attention">{UNSAVED}</span></Show>
          <Show when={attention(w())}>{(text) => <span class="hint workflows-attention">{text()}</span>}</Show>
          <Show when={w().week && lowKept(w().week!) && (w().level === "ask" || w().level === "auto")}>
            <span class="hint workflows-attention">{w().week!.kept}% kept <Button variant="link" onClick={() => void changeLevel(w(), "suggest")}>Lower to Suggest</Button></span>
          </Show>
        </td>
        <td class="workflows-starts" title={hintOf(w())}>{startsText(w())}</td>
        <td class="workflows-with">{runsWithOf(w())[1]}</td>
        <Show when={!proposed(w())} fallback={
          <td class="workflows-level" colSpan={4}><Button size="sm" variant="outline" onClick={() => openRow(w())}>Review</Button></td>
        }>
          <td class="workflows-level">
            <Show when={w().level !== "off"}><LevelMenu name={w().name} level={w().level} onLevel={(next) => void changeLevel(w(), next)} /></Show>
          </td>
          <td class="workflows-switch"><WorkflowSwitch store={props.store} workflow={w()} aiOff={!props.enabled} saved={changed} /></td>
          <td class="num workflows-last">{lastRunText(w)}</td>
          <td class="workflows-more">
            <MoreMenu label={`${w().name} actions`} actions={[
              running(w()) ? { label: "Stop", run: () => void stop(w()) } : { label: "Run now", run: () => void run(w()), ...cantRun(w()) },
              { label: "Edit", run: () => openRow(w()) },
              ...actionsOf(w())
            ]} />
          </td>
        </Show>
      </tr>
    )}</Show>
  );

  // A run that found nothing new is the "Last checked" above the list, not a row.
  const listedRuns = () => runs().filter((r) => !r.nothing_new);
  // When it last found nothing new and next starts, its key copy and where it runs.
  const facts = (w: Workflow) => {
    const next = w.enabled && w.starts?.length && !running(w) && w.next_run_at && new Date(w.next_run_at).getTime() > Date.now()
      && `Next ${dayAndTime(w.next_run_at, store().timeFormat, store().timezone)}`;
    const checked = runs().find((r) => r.nothing_new);
    return [checked && `Last checked ${dayAndTime(checked.created_at, store().timeFormat, store().timezone)}`, next, w.key && keyHint(w.key, store().timezone), !waitingForDevice(w) && deviceSentence(w, waits(w))]
      .filter((p): p is string => !!p).map((p) => p.replace(/\.$/, "")).join(". ");
  };

  // The open workflow's runs, newest first, under its form.
  const runsView = (w: Workflow) => (
    <section class="ai-history-thread workflow-runs" aria-labelledby="workflow-runs">
      <h3 id="workflow-runs">Runs</h3>
      <Show when={facts(w)}>{(text) => <p class="hint">{text()}</p>}</Show>
      <Show when={w.runs_on !== "device"}><WorkflowTry store={props.store} workflow={w} blocked={unsaved() ? SAVE_FIRST : undefined} /></Show>
      <Show when={waitingForDevice(w)}><p class="hint">{DEVICE_REPLY}</p></Show>
      <For each={listedRuns()} fallback={<Show when={!waitingForDevice(w) && !runs().length}><EmptyState size="line" title="No runs yet" /></Show>}>{(r) => {
        const state = () => runState(store(), r);
        // By the card's key, so that a row keeps the focus over a sync.
        const cards = createMemo(() => new Map(runSets(store(), r).map((set) => [cardKey.changes(set), set])));
        const keys = createMemo(() => [...cards().keys()], [], { equals: (a, b) => a.join() === b.join() });
        const shown = createMemo(() => {
          const there = new Set([...cards().values()].flat().map((a) => a.id)), run = unrepeated(r);
          return there.size ? { ...run, actions: run.actions.filter((a) => !there.has(a.id)) } : run;
        });
        const cardRows = () => <For each={keys()}>{(key) => {
          const set = createMemo((last: AiAction[]) => cards().get(key) ?? last, untrack(cards).get(key)!);
          const title = () => cardTitle(store(), set());
          const open = () => openSet(props.store, () => runSets(props.store, r).filter((s) => cardKey.changes(s) === key), openNeeds, () => void refresh());
          return <ResultRow icon={setWords(store(), set())?.icon ?? WRITERS.workflow.icon} tone="ask" name={title()} action={{ label: IN_NEEDS, name: `${IN_NEEDS}: ${title()}`, run: () => void open() }} />;
        }}</For>;
        return (
          // Read once, so a row stays open while its last change is decided.
          <details class="run-row" open={untrack(() => unfolded.get(r.id) ?? state().open)} onToggle={(e) => unfolded.set(r.id, e.currentTarget.open)}>
            <summary data-focus-key={`run:${r.id}`}>
              <span class="ai-run-when">{startedAt(r, w)}</span>
              <span class="run-state" data-tone={state().tone}>{state().text}<Show when={r.status === "failed" && unrepeated(r).error}>{(error) => <span class="run-cause">{state().also ? ". " : ": "}{causeOf(error())}</span>}</Show></span>
            </summary>
            <AiRunView run={shown()} first={keys().length ? cardRows : undefined} store={props.store} bare detail={limits(r, w)} workflow={w.id}
              edit={() => focusStep(r.failure?.step)}
              retry={running(w) || needsSave(w).disabled ? undefined : () => void run(w, r.id)} />
          </details>
        );
      }}</For>
      <Show when={older()}>
        <Button variant="link" class="run-older" onClick={() => void showOlder(w.id)}>Older runs</Button>
      </Show>
    </section>
  );
  const formOpen = () => adding() || editing() != null;
  // The open workflow as the list has it: the form keeps the copy it was filled from.
  const current = () => (editing() && !reviewing() ? byId(editing()!.id) : undefined);
  const paneTitle = () => {
    const w = editing();
    return !w ? "New workflow" : reviewing() ? `Review ${w.name}` : w.name;
  };
  // Only what the list holds: each agent used, the default model and "No AI".
  const withOptions = () => {
    const used = new Map(list().map(runsWithOf));
    const first = (["default", "none"] as const).filter((v) => used.has(v)).map((v): [string, string] => [v, used.get(v)!]);
    return [...first, ...[...used].filter(([v]) => v !== "default" && v !== "none").sort(([, a], [, b]) => a.localeCompare(b))];
  };

  return (
    <div class="workflows" ref={group}>
      <div class="workflows-list">
        <Show when={loaded()} fallback={<LoadState error={error()} retry={load} />}>
          <Show when={list().length} fallback={
            <EmptyState size="line" title="No workflows yet" action={
              <Show when={props.enabled && !formOpen()}>
                <div class="workflow-examples">
                  <For each={EXAMPLES}>{(e) => <Button size="sm" variant="outline" onClick={() => startFrom(e)}>{e.name}</Button>}</For>
                </div>
              </Show>
            } />
          }>
            <Show when={!formOpen()}>
              <FilterRow search={<SearchBox label="Search workflows" value={q()} onInput={setQ} />} onClear={() => batch(() => { setWithFilter(""); setLevelFilter(""); })} fields={[
                choiceField({ key: "with", label: "Runs with", any: "Any", options: withOptions(), value: withFilter(), pick: setWithFilter }),
                choiceField({ key: "level", label: "Changes", any: "Any", options: LEVELS, value: levelFilter(), pick: setLevelFilter })
              ]} />
            </Show>
            <Show when={rowIds().length} fallback={<Show when={filtered()}><NothingMatches words={q()} filters={!!(withFilter() || levelFilter())} /></Show>}>
              <Table label="Workflows">
                <thead><tr>
                  <th scope="col">Name</th><th scope="col" class="workflows-starts">Starts</th><th scope="col" class="workflows-with">Runs with</th>
                  <th scope="col" class="workflows-level">Changes</th><th scope="col" class="workflows-switch"><span class="sr-only">On</span></th><th scope="col" class="num workflows-last">Last run</th><th scope="col" class="workflows-more"><span class="sr-only">Actions</span></th>
                </tr></thead>
                <tbody><For each={rowIds()}>{workflowRow}</For></tbody>
              </Table>
            </Show>
          </Show>
        </Show>
      </div>
      {/* A pane of the screen, beside the list or over it in a narrow tile, rather than an overlay. */}
      <Show when={formOpen()}>
      <Pane id="workflow-pane-title" title={paneTitle()} record={editing()?.id} onBack={close} onClose={() => leave(reset)} actions={
        <Show when={current()}>{(w) => (
          <>
            <Show when={w().id} keyed>{(_opened) => <WorkflowSwitch store={props.store} workflow={w()} aiOff={!props.enabled} saved={changed} />}</Show>
            <Show when={running(w())} fallback={<Button size="sm" variant="outline" onClick={() => void run(w())} {...needsSave(w())}>Run now</Button>}>
              <Button size="sm" variant="outline" onClick={() => void stop(w())}>Stop</Button>
            </Show>
            <MoreMenu label={`${w().name} actions`} actions={actionsOf(w())} />
          </>
        )}</Show>
      }>
        <form class="row block ai-form" inert={locked()} onSubmit={save} onInput={clearRefusal} onChange={clearRefusal}>
          <Show when={!owned()}>
            <div class="ai-fields">
              <Field label="Name">
                <input type="text" id="workflow-name" required maxLength={80} value={name()} onInput={(e) => setName(e.currentTarget.value)} />
              </Field>
            </div>
          </Show>
          {/* Made again for each workflow edited: the form reads `owned` and the tags once. */}
          <Show when={editing()?.id ?? "new"} keyed>{(_edited) => (
            <WorkflowBlocksForm store={props.store} draft={draft} setDraft={setDraft} triggers={props.triggers ?? ["manual"]} blocks={props.blocks} owned={owned()} warning={editing()?.warning} noInput={news() ? "news" : allTools() ? "tool" : keyLive() ? "key" : null} invalid={invalid()} />
          )}</Show>
          <Show when={reviewing() || editing()?.level !== "off"}>
          <div class="field">
            <span class="label" id="workflow-changes">Changes</span>
            <Segmented labelledBy="workflow-changes" options={editing() ? LEVELS.slice(1) : LEVELS} value={level()}
              onChange={(next) => batch(() => { setLevel(next); if (next !== "auto") setSaveAfter(false); })} />
            <div class="hint">{levelHint(level())}<Show when={level() === "auto" && editing() && autoSinceText(editing()!, store().timezone)}>{(since) => <> {since()}.</>}</Show></div>
            <Show when={reviewing() && editing()!.proposed_saves}><div class="hint">{editing()!.proposed_by} asked for Auto</div></Show>
            <Show when={saves()}><div class="hint">{allTools() ? "Deletes and publishing still ask." : "Deletes, moves and publishing still ask."}</div></Show>
            <Show when={!owned() && risky()}><div class="hint">On Auto, a fetched page could make it leak data.</div></Show>
          </div>
          </Show>
          <Show when={!owned()}>
          <div class="workflow-step" role="group" aria-labelledby="workflow-step-1">
          <div class="workflow-step-head"><span class="label" id="workflow-step-1">{more().length ? "Step 1" : "Step"}</span></div>
          <div class="checks" role="radiogroup" aria-label={more().length ? "Step 1 kind" : "Step"}>
            <label class="check" title={instructionsOff() ? NEEDS_AI : undefined}>
              <input type="radio" name="workflow-step" checked={first() === "ai"} disabled={instructionsOff()} onChange={() => chooseFirst("ai")} />Instructions
            </label>
            <label class="check"><input type="radio" name="workflow-step" checked={fixed()} onChange={() => chooseFirst("tool")} />Tool</label>
            <label class="check"><input type="radio" name="workflow-step" checked={news()} onChange={() => chooseFirst("news")} />What's new</label>
          </div>
          <Show when={news()}><SourceCards cards={cards()} setCards={(cards) => { setSources(cards); clearRefusal(); }} servers={props.servers} problem={refused()?.at ? refused() : null} /></Show>
          <Show when={first() === "ai"}>
            <textarea class="instructions field-sizing-content min-h-[7lh]" aria-label="Instructions" placeholder="What should it do? For example: list today's tasks in today's daily note." rows={5} required maxLength={4000} value={instructions()} onInput={(e) => setInstructions(e.currentTarget.value)} />
          </Show>
          <Show when={fixed()}>
            {/* The description sits outside the label, so it is not read as the select's name. */}
            <div class="field">
              <label class="label" for="workflow-tool">Tool</label>
              <select id="workflow-tool" required aria-describedby={toolHint() ? "workflow-tool-hint" : undefined} value={toolName()} onChange={(e) => chooseTool(e.currentTarget.value)}>
                <option value="" />
                <Show when={toolName() && !tool()}><option value={toolName()} selected>{toolName()}</option></Show>
                <For each={toolGroups()}>{([server, list]) => (
                  <Show when={server} fallback={<For each={list}>{toolOption}</For>}>
                    <optgroup label={server}><For each={list}>{toolOption}</For></optgroup>
                  </Show>
                )}</For>
              </select>
              <Show when={toolHint()}><span class="hint" id="workflow-tool-hint">{toolHint()}</span></Show>
            </div>
            <Show when={tool()}>{(t) => <ToolFields store={props.store} step={1} problem={atFirst()} tool={t()} values={values()} onChange={(key, value) => { setValues({ ...values(), [key]: value }); clearRefusal(); }} />}</Show>
          </Show>
          <StepError step={1} text={refused()?.step === 1 && !refused()!.at && !refused()!.key ? refused()!.text : null} />
          </div>
          <MoreSteps store={props.store} steps={more()} setSteps={(steps) => { setMore(steps); clearRefusal(); }} tools={tools()} aiOff={!props.enabled} afterNews={news()} problem={refused()} />
          <div class="ai-fields">
            <Field label="Runs with">
              <select value={runsWith()} disabled={takesTasks()} onChange={(e) => chooseRunsWith(e.currentTarget)}>
                <option value="" selected={runsWith() === ""} disabled={noModel()}>{props.defaultModel ? `Default model (${props.defaultModel})` : "Default model"}</option>
                <For each={props.agents}>{(a) => <option value={a.id} selected={runsWith() === a.id} disabled={noModel()}>{a.name}</option>}</For>
                <option value="none" selected={runsWith() === "none"} disabled={more().some((s) => s.kind !== "tool")}>No AI</option>
                <Show when={props.onNewAgent}><option value="new">New agent…</option></Show>
              </select>
            </Field>
          </div>
          <Show when={deviceOffered()}>
            <div class="check-list">
              <label class="check"><input type="checkbox" checked={runsOnDevice()} disabled={news()} aria-describedby="workflow-device-hint" onChange={(e) => setDevice(e.currentTarget.checked)} />Run on this device when the app is open</label>
              <div class="hint sub" id="workflow-device-hint">{news() ? "Off with What's new." : "Needed for encrypted notes."}</div>
            </div>
          </Show>
          </Show>
          <Show when={autoOnDevice()}>{(names) => <div class="hint">Runs on your devices while {names()} are encrypted</div>}</Show>
          <Show when={sealed() && !runsOnDevice() && !(!noKey() && ((copy() && !copy()!.expired) || granting()))}>
            <div class="hint">It can't read encrypted notes.</div>
          </Show>
          <Show when={usesAi() && runsOnDevice() && !keyLive()}>
            <div class="hint">Sends decrypted notes to your AI model.</div>
          </Show>
          <Show when={usesAi()}>
            <Show when={!owned()}>
            <div class="field" role="group" aria-labelledby="workflow-tools">
              <span class="label" id="workflow-tools">Tools</span>
              <div class="hint">{props.webSearch && !(runsOnDevice() && !keyLive()) ? "Workspace and web search" : "Workspace"}</div>
              <div class="check-list">
                <label class="check"><input type="checkbox" checked={!fetchesOff() && fetches()} disabled={fetchesOff()} aria-describedby={news() ? "workflow-fetch-hint" : undefined} onChange={(e) => setFetches(e.currentTarget.checked)} />Fetch web pages</label>
                <Show when={news()}><div class="hint sub" id="workflow-fetch-hint">Off with What's new.</div></Show>
                <Show when={reviewing() && editing()!.proposed_fetches}><div class="hint sub">{editing()!.proposed_by} asked for this</div></Show>
                <For each={props.servers}>{(s) => (
                  <>
                  <label class="check">
                    <input type="checkbox" checked={!outboundLocked() && servers().includes(s.id)} disabled={outboundLocked()} onChange={(e) => setServers([...toggled(new Set(servers()), s.id, e.currentTarget.checked)])} />{s.name}
                  </label>
                  <Show when={!outboundLocked() && servers().includes(s.id)}><ServerUnreadable server={s} services={services()} /></Show>
                  </>
                )}</For>
                <Show when={goneServers().length}><div class="hint">{listed(goneServers())} {goneServers().length > 1 ? "are" : "is"} no longer connected.</div></Show>
              </div>
              <Show when={outboundLocked()}><div class="hint">{runsOnDevice() && !copy() && !granting() ? "Off while it runs on this device." : "Off while it reads encrypted data."}</div></Show>
            </div>
            </Show>
            {/* The server refuses a key copy for a proposal. */}
            <Show when={encrypted().length && !reviewing() && !noKey()}>
              <div class="field" role="group" aria-labelledby="workflow-encrypted">
                <span class="label" id="workflow-encrypted">Encrypted data</span>
                <Show when={runsOnDevice()}>
                  <div class="hint">{keyLive() ? "The server runs it when devices are off." : "Lets the server run it while devices are off."}</div>
                </Show>
                <Show when={copy()}>{(key) => (
                  <div class="row key-status">
                    <div class="hint">{keyHint(key(), props.store.timezone)}</div>
                    <div class="row">
                      <Show when={grants() && offered().length && !renewing()}><Button size="sm" variant="outline" type="button" onClick={() => renew(key())}>Renew</Button></Show>
                      <Button size="sm" variant="outline" type="button" onClick={() => turnOff(editing()!)}>Turn off</Button>
                    </div>
                  </div>
                )}</Show>
                <Show when={choosing()} fallback={
                  <Show when={!grants() || !heldKeys().length} fallback={
                    <Show when={!offered().length}><div class="hint">Turned off in Settings &gt; Encryption.</div></Show>
                  }><div class="hint">Needs a desktop app holding the key.</div></Show>
                }>
                  <div class="check-list">
                    <For each={offered()}>{(pair) => (
                      <label class="check">
                        <input type="checkbox" checked={picked().has(pair.join("|"))} disabled={outboundChosen()} onChange={(e) => setChosenKeys(toggled(picked(), pair.join("|"), e.currentTarget.checked))} />{keyName(pair)}
                      </label>
                    )}</For>
                  </div>
                  <Show when={outboundChosen()}><div class="hint">Turn off Fetch web pages first.</div></Show>
                  <Show when={granting()}>
                    <div class="ai-fields">
                      <Field label="Ends after">
                        <select value={keyDays()} onChange={(e) => setKeyDays(Number(e.currentTarget.value))}>
                          <For each={[7, 30, 90]}>{(n) => <option value={n}>{n} days</option>}</For>
                        </select>
                      </Field>
                    </div>
                    <Show when={props.webSearch}>
                      <div class="check-list">
                        <label class="check"><input type="checkbox" checked={keySearch()} onChange={(e) => batch(() => { setKeySearch(e.currentTarget.checked); setSearchAfter(false); })} />Allow web search</label>
                        <Show when={keySearch()}>
                          <label class="check sub"><input type="checkbox" checked={searchAfter()} onChange={(e) => setSearchAfter(e.currentTarget.checked)} />Search after reading encrypted data</label>
                        </Show>
                      </div>
                    </Show>
                    <Show when={stopsAfterRead()}>
                      <div class="hint">After reading encrypted data, a run stops {stopsAfterRead()}.</div>
                    </Show>
                    <div class="hint">Saving asks you to confirm.</div>
                  </Show>
                </Show>
              </div>
            </Show>
          </Show>
          <Show when={afterReadOffered() || (saves() && granting() && !reviewing())}>
            <div class="check-list">
              <label class="check"><input type="checkbox" checked={saveAfter()} aria-describedby={afterReadOffered() ? "workflow-after-read" : undefined} onChange={(e) => setSaveAfter(e.currentTarget.checked)} />{afterReadOffered() ? "Save tasks and events without asking after reading encrypted notes" : "Save after reading encrypted data"}</label>
              <Show when={afterReadOffered()}><div class="hint" id="workflow-after-read">Off: saves outside encrypted notes wait for you.</div></Show>
            </div>
          </Show>
          <Show when={trustOffered()}>
            <div class="field" role="group" aria-labelledby="workflow-full-access" id="workflow-full-access-group">
              <span class="label" id="workflow-full-access">Full access when started by</span>
              <div class="check-list">
                <label class="check"><input type="checkbox" checked disabled />You, in the app</label>
                <For each={editing()!.writers}>{(writer) => (
                  <label class="check">
                    <input type="checkbox" checked={fullAccess().has(writer.id)} onChange={(e) => void tickFull(writer, e.currentTarget)} />
                    <span>{writer.name}<Show when={writerReach(writer, devices())}>{(reach) => <span class="sub">{reach()}</span>}</Show></span>
                  </label>
                )}</For>
                <For each={starters()}>{(p) => (
                  <label class="check">
                    <input type="checkbox" checked={fullIntegrations().has(p.provider)} onChange={(e) => void tickIntegration(p, e.currentTarget)} />
                    <span>{p.name}<span class="sub">can {scopeWords(syncedScopes(p.provider))}</span></span>
                  </label>
                )}</For>
                <div class="hint">{starters().length ? "Connected accounts bring in others' text." : "Others run with their own access."}</div>
              </div>
            </div>
          </Show>
          <Show when={dropsCopy()}>
            <div class="hint">
              Saving removes the server's copy of the key, because {more().length ? "this workflow would have more than one step" : fixed() ? "this workflow would run one tool" : "the instructions or Changes setting changed"}.{!noKey() && grants() && offered().length ? " Renew to keep it." : ""}
            </div>
          </Show>
          <Show when={reviewing()} fallback={<FormActions submit={locked() ? "Saving…" : editing() ? "Save" : "Create"} unsaved={unsaved()} onCancel={() => leave(reset)} />}>
            <Show when={!turnsOn()}><div class="hint">Paused while Use AI is off.</div></Show>
            <FormActions submit={locked() ? "Saving…" : turnsOn() ? "Save and turn on" : "Save"} unsaved={unsaved()} onCancel={() => leave(reset)}
              start={<Button size="sm" variant="danger-quiet" type="button" onClick={() => remove(editing()!)}>Discard</Button>} />
          </Show>
        </form>
        {/* Made again for each workflow opened: `runsView` reads which one once. */}
        <Show when={current()?.id} keyed>{(_opened) => runsView(current()!)}</Show>
      </Pane>
      </Show>
    </div>
  );
}
