import { batch, createEffect, createMemo, createResource, createSignal, For, lazy, on, onCleanup, Show, untrack } from "solid-js";
import type { Store } from "../../store";
import type { AiRun, AiServer, AiWebSearch, Device, Provider, RanOn, Workflow, WorkflowAttrs, WorkflowBlocks, WorkflowKey, WorkflowKeyHolder, WorkflowStart, WorkflowStep, WorkflowTool, WorkflowTrigger, WorkflowWriter } from "../../types";
import { confirmFullAccess, integrationStarters, scopeKinds, scopeWords, syncedScopes, unreachedKinds, writerReach } from "../../workflow_access";
import { ToolFields, toolArguments, toolValues, type ToolValues } from "./tool_fields";
import { moreOf, MoreSteps, readMore, type MoreStep } from "./workflow_steps";
import { Button } from "~/ui/button";
import { useStore } from "../../solid";
import { attempt, deleteNote, errorText, notice, undoWindow } from "../../notify";
import { fmtDay, fmtTime, noteTitle } from "../../format";
import { dayOf } from "../../zone";
import { notesSealed } from "../../suggest_setting";
import { CORE, keysFor } from "../../collection_keys";
import { KeyError, type WorkflowKeyGrant } from "../../account_keys";
import { AiRunView } from "../ai_bar";
import { WorkflowTry } from "./workflow_try";
import { Field, FormActions, MoreMenu, NEEDS_AI, Row, SettingsList, useLoad } from "./row";
import { Pref } from "./prefs";
import { IconButton } from "~/ui/icon-button";
import { X } from "lucide-solid";
import { keyHint, keyLabels, removeWorkflowKey } from "./workflow_keys";
import { confirm } from "../confirm";
import { onDevice, startWorkflowRun } from "../../device_workflows";
import { noticeWhenDone } from "../../background_notices";
import { blocksHint, blocksProblem, conditionsOf, createBlocksDraft, draftOf, listed, startsOf, WorkflowBlocksForm, type BlocksProblem, type Names } from "./workflow_blocks";
import { FALLBACK_DAYS, fallbackOn, reaches, waitsForCopy } from "../../workflow_fallback";
import { levelHint, LEVELS, type Level } from "../../workflow_levels";
import { Segmented } from "~/ui/segmented";

const WorkflowHistory = lazy(() => import("./workflow_history"));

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
const STEP_REPLIES = ["Done", "Waiting for you", DEVICE_REPLY];

// "today at 07:00", on the workspace's clock.
const dayAndTime = (iso: string, timeFormat?: string, tz?: string) => `${fmtDay(dayOf(new Date(iso), tz), dayOf(new Date(), tz))} at ${fmtTime(iso, timeFormat, tz)}`;

// When the workflow starts, how its last run went, then its next start. The
// days and times are on the workspace's clock, as `run_at` is. `needsAi`: the
// workflow follows instructions and AI is off, so its next start would fail.
// `waits`: it waits for a desktop app to give the server a key copy.
// A failed run's error is shown in the runs list, not here.
function workflowHint(w: Workflow, names: Names, needsAi: boolean, timeFormat?: string, tz?: string, waits = false) {
  const hint = hintParts(w, names, needsAi, timeFormat, tz).join(" · ");
  const device = deviceSentence(w, waits);
  return device ? `${hint.replace(/\.$/, "")}. ${device}` : hint;
}

// An extension's workflow names the extension first, in sentences.
function extensionHint(w: Workflow, names: Names, needsAi: boolean, timeFormat?: string, tz?: string, waits = false) {
  const parts = [`From ${w.extension?.name ?? w.extension?.id}`, ...hintParts(w, names, needsAi, timeFormat, tz), deviceSentence(w, waits)].filter((p): p is string => !!p);
  return parts.map((p) => p.replace(/^./, (c) => c.toUpperCase()).replace(/\.$/, "")).join(". ") + ".";
}

// Asks before pausing a workflow an extension set up, which the extension needs.
export function confirmPause(w: Workflow) {
  const ext = w.extension?.name ?? w.extension?.id ?? "An extension";
  const purpose = w.extension?.purpose ? ` uses it to ${w.extension.purpose.replace(/\.$/, "")}.` : " uses it.";
  return confirm(`Pause ${w.name}?`, { body: `${ext}${purpose} It stops until you resume it.`, action: "Pause", danger: true, cancel: "Keep running" });
}

function hintParts(w: Workflow, names: Names, needsAi: boolean, timeFormat?: string, tz?: string): string[] {
  const run = w.last_run;
  const loop = !w.enabled && w.may_loop?.client;
  const key = w.key && keyHint(w.key, tz).replace(/^./, (c) => c.toLowerCase());
  if (loop) return [`Paused: may be in a loop with ${loop}. Its last 5 runs each started from a change ${loop} made minutes after the previous run.`];
  if (!w.enabled && w.failures >= FAILURES_TO_PAUSE) return [`Paused after ${w.failures.toLocaleString()} failures`, key].filter((p): p is string => !!p);
  const when = (iso: string) => dayAndTime(iso, timeFormat, tz);
  const at = () => when(run!.at);
  // How the last run went: one that needs the member, or just when it ran.
  const status = !w.enabled ? "paused"
    : !run ? null
    : run.status === "running" ? "running"
    : run.status === "failed" ? `failed ${at()}`
    : run.status === "cancelled" ? `stopped ${at()}`
    : run.waiting ? `${run.waiting.toLocaleString()} ${run.waiting === 1 ? "change" : "changes"} to review`
    : null;
  const ran = w.enabled && run && !status ? `ran ${at()}` : null;
  const starts = w.starts ?? [];
  // A start that is due stays in `next_run_at` until the server's job takes it.
  const upcoming = w.enabled && starts.length > 0 && run?.status !== "running" && w.next_run_at && new Date(w.next_run_at).getTime() > Date.now();
  const aiOff = needsAi && w.enabled ? "Use AI is off" : null;
  const missing = starts.find((s) => s.missing);
  const gone = missing && (names.records?.some((r) => r.extension_id === missing.extension_id) ? "a start's collection is gone" : "a start's extension is no longer installed");
  // What needs the member goes first, so the two-line clamp never hides it.
  const deleted = w.conditions_gone?.length ? "a condition names something that was deleted" : null;
  const first = [status, aiOff, gone, deleted, w.warning?.message.replace(/\.$/, "")].filter((p): p is string => !!p);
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

// The member's own workflows: jobs that start at a time, on an interval, on
// a change or by hand, and run with nobody watching. `focus`: the workflow
// whose runs open once the list has loaded. `triggers`: the kinds of start
// the server accepts; an older server names none and accepts only "manual".
// `automate`: "task:<id>" or "note:<id>", to open a new workflow that starts
// when that record, or the project or folder it is in, changes. `draft`:
// `{ start, instructions }` as JSON, the composer's Workflow reading.
export function Workflows(props: { store: Store; enabled: boolean; servers: AiServer[]; webSearch: AiWebSearch | null; triggers?: WorkflowTrigger[] | undefined; blocks?: WorkflowBlocks | undefined; focus?: string | undefined; automate?: string | undefined; draft?: string | undefined }) {
  const api = () => props.store.api;
  const store = useStore(props.store);
  const { value: loaded, setValue: setList, error, load } = useLoad(() => api().workflows());
  const [sealed, setSealed] = createSignal(false);
  void notesSealed(props.store).then(setSealed);

  const [hidden, setHidden] = createSignal<ReadonlySet<string>>(new Set());
  const list = () => (loaded() ?? []).filter((w) => !hidden().has(w.id));
  // Rows are kept by id, so a list read again leaves an open menu open.
  const ids = () => loaded() && list().filter((w) => !w.extension && !w.proposed_by).map((w) => w.id);
  const extensionIds = () => list().filter((w) => w.extension).map((w) => w.id);
  const proposalIds = () => list().filter((w) => w.proposed_by && !w.extension).map((w) => w.id);
  const grouped = () => extensionIds().length > 0 || proposalIds().length > 0;
  const byId = (id: string) => list().find((w) => w.id === id);
  const replace = (w: Workflow) => setList((loaded() ?? []).map((x) => (x.id === w.id ? w : x)));

  const [open, setOpen] = createSignal<string | null>(null);
  const [runs, setRuns] = createSignal<AiRun[]>([]);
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
    // Together, so nothing reads one workflow's id with another's runs. The
    // sheet shows one thing: the runs take the place of an open form.
    batch(() => { setAdding(false); setEditing(null); setRuns(loaded); setOpen(id); setOlder(loaded.length === RUNS_PAGE); });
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
  // A change accepted or dismissed below changes its row's count.
  const waiting = createMemo(() => runs().flatMap((r) => r.actions).filter((a) => store().ai.latest(a).status === "proposed").length);
  createEffect(on(waiting, (now, before) => { if (before !== undefined && now < before) void refresh(); }));
  // With nothing left to review, its "changes to review" notification is done.
  createEffect(on([open, waiting], ([id, now]) => {
    if (!id || now > 0) return;
    const done = store().notificationList.filter((n) => n.kind === "workflow_review" && !n.read_at && n.path?.endsWith(`?workflow=${id}`));
    for (const n of done) void props.store.markNotification(n.id).catch(() => {});
  }));

  let focused = false;
  createEffect(() => {
    const id = props.focus;
    if (focused || !id || !byId(id)) return;
    focused = true;
    // A proposal has no runs: its notification opens the review.
    if (byId(id)!.proposed_by) return untrack(() => edit(byId(id)!));
    void showRuns(id).then(() => requestAnimationFrame(() => rows.get(id)?.scrollIntoView?.({ block: "center" })));
  });

  const [adding, setAdding] = createSignal(false);
  const [editing, setEditing] = createSignal<Workflow | null>(null);
  const [name, setName] = createSignal("");
  const [draft, setDraft] = createBlocksDraft();
  const [instructions, setInstructions] = createSignal("");
  // A workflow follows instructions with AI, or runs one tool without it.
  const [fixed, setFixed] = createSignal(false);
  const [toolName, setToolName] = createSignal("");
  const [values, setValues] = createSignal<ToolValues>({});
  // Null until the form's list of tools has arrived.
  const [tools, setTools] = createSignal<WorkflowTool[] | null>(null);
  const tool = () => tools()?.find((t) => t.name === toolName());
  // The steps after the first.
  const [more, setMore] = createSignal<MoreStep[]>([]);
  // A workflow of one tool or of several steps can't hold a key copy.
  const noKey = () => fixed() || more().length > 0;
  const allTools = () => fixed() && more().every((s) => s.kind === "tool");
  const usesAi = () => !allTools();
  const [fetches, setFetches] = createSignal(false);
  const [servers, setServers] = createSignal<string[]>([]);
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
  function chooseTool(name: string) {
    const chosen = tools()?.find((t) => t.name === name);
    const first = editing()?.steps?.[0];
    const saved = editing()?.tool === name ? editing()!.tool_arguments : first?.kind === "tool" && first.tool === name ? first.arguments : null;
    batch(() => {
      setToolName(name);
      setValues(chosen ? toolValues(chosen, saved) : {});
      // The server refuses a remote tool of a server the workflow was not given.
      if (chosen?.server_id && !servers().includes(chosen.server_id)) setServers([...servers(), chosen.server_id]);
    });
  }
  // Read once for each time the form is open, when "Run one tool" is first chosen.
  createEffect(() => {
    if (!(adding() || editing()) || !(fixed() || more().some((s) => s.kind === "tool")) || untrack(tools)) return;
    let current = true;
    onCleanup(() => (current = false));
    void attempt(async () => {
      const list = await api().workflowTools();
      if (!current) return;
      setTools(list);
      chooseTool(toolName());
      const steps = untrack(editing)?.steps;
      if (steps && steps.length > 1) setMore(moreOf(steps, list));
    });
  });

  function fill(w: Workflow | null) {
    batch(() => {
      // A workflow of several steps comes as `steps`; the first goes in the
      // form's first step.
      const first = w?.steps && w.steps.length > 1 ? w.steps[0] : null;
      setFixed(first ? first.kind === "tool" : !!w?.tool);
      setMore(moreOf(first ? w!.steps : null, tools()));
      setName(w?.name ?? ""); setDraft(draftOf(w));
      // A proposal comes on Ask, with "Fetch web pages" off and no remote
      // servers, whatever the client asked for.
      setInstructions(first?.kind === "ai" ? first.instructions : w?.instructions ?? ""); setFetches(!w?.proposed_by && (w?.fetches ?? false));
      setServers(w?.proposed_by ? [] : w?.remote_server_ids ?? []); setLevel(!w || w.proposed_by ? "ask" : w.level);
      setDevice(w?.runs_on === "device");
      setFullAccess(new Set(w?.full_access_clients ?? []));
      setFullIntegrations(new Set(w?.full_access_integrations ?? []));
      setChosenKeys(null); setKeyDays(FALLBACK_DAYS); setKeySearch(false); setRenewing(false);
      setSearchAfter(false); setSaveAfter(!w?.proposed_by && !!w?.save_after_read);
      chooseTool(first?.kind === "tool" ? first.tool : w?.tool ?? "");
    });
  }
  let group!: HTMLDivElement;
  const focusName = () => requestAnimationFrame(() => document.getElementById("workflow-name")?.focus());
  // What the last save refused, shown under its card until the next edit.
  const [invalid, setInvalid] = createSignal<BlocksProblem | null>(null);
  // Closing the form puts focus back where it was opened from.
  function reset() {
    const edited = editing()?.id;
    batch(() => { setAdding(false); setEditing(null); setTools(null); fill(null); setInvalid(null); });
    // A proposal's row has its Review button in place of the menu.
    requestAnimationFrame(() => (edited ? rows.get(edited)?.querySelector<HTMLElement>(".more") ?? rows.get(edited)?.querySelector<HTMLElement>("button") : group.querySelector<HTMLElement>(".workflows-head button"))?.focus());
  }
  function add() {
    // With AI off a workflow can only run one tool.
    batch(() => { setOpen(null); setEditing(null); fill(null); setFixed(!props.enabled); setAdding(true); });
    readKeys();
    focusName();
  }
  function startFrom(example: Example) {
    add();
    batch(() => {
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
      add();
      batch(() => {
        setName((task ? task.title : noteTitle(page!)).slice(0, 80));
        setDraft(draftOf({ starts: [start], conditions: narrow ? { clock: [], match: "all", items: [narrow] } : null }));
      });
    });
  });
  // The composer's reading: its start, and the rest of the words as the
  // instructions and, cut to 80 characters, the name.
  let drafted = false;
  createEffect(() => {
    if (drafted || !loaded() || !props.draft) return;
    drafted = true;
    let read: { start?: Partial<WorkflowStart>; instructions?: string } | null = null;
    try { read = JSON.parse(props.draft); } catch { return; }
    const text = typeof read?.instructions === "string" ? read.instructions.trim() : "";
    const s = read?.start;
    if (!text || !s || !["schedule", "interval", "change"].includes(String(s.kind))) return;
    const start: WorkflowStart = {
      kind: s.kind!, days: s.kind === "schedule" ? s.days ?? "daily" : null, run_at: s.kind === "schedule" ? s.run_at ?? "09:00" : null,
      every_hours: s.kind === "interval" ? s.every_hours ?? 24 : null, on_record: s.kind === "change" ? s.on_record ?? null : null, on_action: s.kind === "change" ? s.on_action ?? null : null
    };
    untrack(() => {
      add();
      batch(() => {
        setName(text.slice(0, 80));
        setInstructions(text);
        setDraft(draftOf({ starts: [start], conditions: null }));
      });
    });
  });
  function edit(w: Workflow) {
    batch(() => { setOpen(null); setAdding(false); setEditing(w); fill(w); });
    readKeys();
    focusName();
  }
  const toggled = (set: ReadonlySet<string>, value: string, on: boolean) => new Set([...set].filter((x) => x !== value).concat(on ? [value] : []));

  // `step`: the tool to run and its arguments, or null to follow the instructions.
  // `extra`: the steps after the first, read by `readMore`.
  function attrs(step: { tool: WorkflowTool; arguments: Record<string, unknown> } | null, extra: { steps: WorkflowStep[]; servers: string[] } | null = null): WorkflowAttrs {
    // A server removed since the workflow was saved is left out, or the save is refused.
    const own = outboundLocked() ? [] : servers().filter((id) => props.servers.some((s) => s.id === id));
    const first: WorkflowStep = step ? { kind: "tool", tool: step.tool.name, arguments: step.arguments } : { kind: "ai", instructions: instructions().trim() };
    // Several steps go as `steps` alone: the server refuses them sent with
    // instructions or a tool.
    const what = extra?.steps.length
      ? {
        steps: [first, ...extra.steps],
        fetches: usesAi() && !outboundLocked() && fetches(),
        remote_server_ids: [...new Set([...(usesAi() ? own : []), ...(step?.tool.server_id ? [step.tool.server_id] : []), ...extra.servers])]
      } as unknown as Pick<WorkflowAttrs, "instructions" | "tool" | "tool_arguments" | "fetches" | "remote_server_ids">
      : step
        ? { instructions: null, tool: step.tool.name, tool_arguments: step.arguments, fetches: false, remote_server_ids: step.tool.server_id ? [step.tool.server_id] : [] }
        : { instructions: instructions().trim(), tool: null, tool_arguments: null, fetches: !outboundLocked() && fetches(), remote_server_ids: own };
    return {
      name: name().trim(), level: level(),
      ...what,
      starts: startsOf(draft), conditions: conditionsOf(draft),
      runs_on: deviceOffered() && device() ? "device" : "server",
      // Off keeps the choice for when it is resumed.
      ...(level() !== "off" && { save_after_read: savesAfterRead() })
    };
  }
  // True while the native dialog that gives the server a key is open.
  let asking = false;
  async function save(e: SubmitEvent) {
    e.preventDefault();
    const problem = blocksProblem(draft, owned() ? null : editing());
    setInvalid(problem);
    if (problem) return;
    let step = null;
    if (fixed()) {
      const chosenTool = tool();
      if (!chosenTool) return notice({ kind: "failed", text: toolName() ? "Choose another tool." : "Choose a tool." });
      const read = toolArguments(chosenTool, values());
      if ("error" in read) return notice({ kind: "failed", text: read.error });
      step = { tool: chosenTool, arguments: read.arguments };
    }
    const extra = readMore(more(), tools());
    if ("error" in extra) return notice({ kind: "failed", text: extra.error });
    const current = editing();
    if (current?.extension && current.enabled && level() === "off" && !(await confirmPause(current))) return;
    const full = attrs(step, extra);
    // A proposal's save sends every setting, which the server needs to turn it on.
    const sent: Partial<WorkflowAttrs> & { name: string; enabled?: boolean; full_access_clients?: string[] } = current?.extension
      ? { name: current.name, level: level(), starts: startsOf(draft), ...(afterReadOffered() ? { save_after_read: saveAfter() } : {}) }
      : { ...full, ...(reviewing() && !turnsOn() && { enabled: false }) };
    // An unchanged level isn't sent, so an edit doesn't undo a level set
    // elsewhere or resume a workflow the server has paused since.
    if (current && !reviewing() && level() === current.level) delete sent.level;
    // The list replaces the server's, so it goes only when a tick changed.
    const before = new Set(current?.full_access_clients ?? []);
    if (trustOffered() && (before.size !== fullAccess().size || [...fullAccess()].some((id) => !before.has(id)))) sent.full_access_clients = [...fullAccess()];
    // Read now: closing the form clears them.
    const search = !!props.webSearch && keySearch();
    const scope = { collections: keyed(), days: keyDays(), search, searchAfter: search && searchAfter(), saveAfter: saves() && saveAfter() };
    // The dialog opened by default: cancelling it still saves the edit, with no copy.
    const byDefault = chosenKeys() === null;
    if (!scope.collections.length) {
      const ok = await attempt(async () => {
        if (current) {
          replace(await api().updateWorkflow(current.id, sent));
          await sendIntegrations(current.id, current);
        } else setList([...(loaded() ?? []), await api().createWorkflow(full)]);
      });
      if (ok) reset();
      return;
    }
    // A second submit while the native dialog is open would ask twice.
    if (asking) return;
    asking = true;
    try {
      // An edit is sent once, with the grant, so a cancelled dialog changes
      // nothing. A new workflow needs its id for the grant, so it is made first.
      if (current) {
        const grant = await giveKey(current.id, sent.name, saves(), scope);
        if (grant === "cancelled" && byDefault && !current.key) {
          if (await attempt(async () => {
            replace(await api().updateWorkflow(current.id, sent));
            await sendIntegrations(current.id, current);
          })) reset();
          return;
        }
        if (grant === "cancelled") return notice({ text: "Nothing was saved: you cancelled giving the server the key." });
        if ("error" in grant) return notice({ kind: "failed", text: grant.error });
        if (await attempt(async () => {
          replace(await api().updateWorkflow(current.id, { ...sent, key: grant }));
          await sendIntegrations(current.id, current);
        })) reset();
        return;
      }
      // Asked first, so a server that can't hold a key refuses before anything is made.
      const holder = await api().workflowKeyHolder().catch((e) => (notice({ kind: "failed", text: errorText(e) }), null));
      if (!holder) return;
      let created: Workflow;
      try {
        created = await api().createWorkflow(full);
      } catch (e) {
        return notice({ kind: "failed", text: errorText(e) });
      }
      setList([...(loaded() ?? []), created]);
      reset();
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
      asking = false;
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

  async function run(w: Workflow) {
    let runId = "";
    if (await attempt(async () => { runId = await startWorkflowRun(props.store, w); })) {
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
  const setEnabled = (w: Workflow, enabled: boolean) => attempt(async () => replace(await api().updateWorkflow(w.id, { enabled })));
  async function pause(w: Workflow) {
    if (!w.extension || await confirmPause(w)) await setEnabled(w, false);
  }

  // The row goes at once and the DELETE is sent when the Undo window ends,
  // so Undo brings the workflow back with its runs.
  function remove(w: Workflow) {
    // An Auto workflow's writes to encrypted notes still waiting for a device go with the workflow.
    const waitingWrites = w.waiting_for_device ?? (open() === w.id ? runs().flatMap((r) => r.actions).filter((a) => a.auto_apply && store().ai.latest(a).status === "proposed").length : 0);
    if (editing()?.id === w.id) reset();
    if (open() === w.id) setOpen(null);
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
    if (w.proposed_by) requestAnimationFrame(() => (after ? rows.get(after)?.querySelector<HTMLElement>("button") : group.querySelector<HTMLElement>(".workflows-head button"))?.focus());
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
    project: (id) => props.store.projects.get(id)?.name,
    note: (id) => { const p = props.store.pages.get(id); return p && noteTitle(p); },
    member: (id) => props.store.memberName(id),
    get records() { return props.blocks?.records; }
  };
  const runsOnDevice = () => (owned() ? editing()!.runs_on === "device" : deviceOffered() && device());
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
  async function sendIntegrations(id: string, before: Workflow) {
    if (!trustOffered()) return;
    const was = new Set(before.full_access_integrations ?? []);
    for (const p of starters()) {
      const now = fullIntegrations().has(p.provider);
      if (now !== was.has(p.provider)) replace(await api().setWorkflowIntegration(id, p.provider, now ? "full" : "limited"));
    }
  }
  const keyLive = () => (!!copy() && !copy()!.expired) || granting();
  const risky = () => usesAi() &&!runsOnDevice() && saves() && fetches() && servers().some((id) => props.servers.some((s) => s.id === id));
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
  const outboundChosen = () => !runsOnDevice() && (fetches() || servers().some((id) => props.servers.some((s) => s.id === id)));
  // Saving without a fresh grant deletes the copies when what they were given for changes.
  const dropsCopy = () => changesCopy() && !granting();
  // The server's name for a collection, where a workflow's key copy gives one, so one form never names it two ways.
  const labels = createMemo(() => new Map((loaded() ?? []).flatMap((w) => w.key?.collections ?? []).map((c) => [`${c.extension_id}|${c.collection}`, c.label])));
  const keyName = ([e, c]: [string, string]) => labels().get(`${e}|${c}`) ?? (e === CORE ? (c === "pages" ? "Notes" : c === "calendar_events" ? "Calendar" : c) : `${c.replace(/_/g, " ")} (${e})`);
  // Each keyed run read with the copies the workflow had then; the current ones name them.
  const keyedRun = (w: Workflow) => `read encrypted ${w.key ? keyLabels(w.key) : "data"}`;
  // With AI off, only a workflow that already has instructions keeps them.
  const instructionsOff = () => !props.enabled && !editing()?.instructions;
  // A workflow that runs one tool needs no AI.
  const needsAi = (w: Workflow) => (props.enabled || w.tool ? {} : { disabled: true, title: NEEDS_AI });
  const failed = (w: Workflow) => !w.enabled && w.failures >= FAILURES_TO_PAUSE;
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
    return [text.charAt(0).toUpperCase() + text.slice(1), by, ranOnText(r.ran_on, thisSession()), r.keyed && keyedRun(w), r.retry_of && "retry", usageText(r)].filter(Boolean).join(" · ");
  };
  // "1,240 tokens, about 0.02" from the member's prices per million tokens.
  const usageText = (r: AiRun) => {
    const input = r.usage?.input_tokens ?? 0;
    const output = r.usage?.output_tokens ?? 0;
    if (!input && !output) return null;
    const price = (key: string) => Number.parseFloat(String(store().preferences[key] ?? ""));
    const [pi, po] = [price("ai_price_input"), price("ai_price_output")];
    const cost = Number.isFinite(pi) || Number.isFinite(po) ? ((Number.isFinite(pi) ? pi * input : 0) + (Number.isFinite(po) ? po * output : 0)) / 1e6 : null;
    const tokens = `${(input + output).toLocaleString()} tokens`;
    return cost === null ? tokens : `${tokens}, about ${cost < 0.01 ? "<0.01" : cost.toFixed(2)}`;
  };
  // How a run stands, in a word or two, and whether its row starts open.
  const runState = (r: AiRun): { text: string; tone?: "warn" | "error"; open?: boolean } => {
    if (r.status === "running") return { text: "Running" };
    if (r.status === "cancelled") return { text: "Stopped" };
    if (r.status === "failed" && r.retrying) return { text: "Failed, retries in 5 min", tone: "warn", open: true };
    const latest = r.actions.map((a) => store().ai.latest(a));
    if (r.status === "failed" || latest.some((a) => a.status === "failed")) return { text: "Failed", tone: "error", open: true };
    const waiting = latest.filter((a) => a.status === "proposed" && !a.auto_apply).length;
    if (waiting) return { text: `${waiting} to review`, tone: "warn", open: true };
    if (latest.some((a) => a.status === "proposed")) return { text: "Waiting for a device" };
    const applied = latest.filter((a) => a.status === "applied").length;
    if (applied) return { text: `${applied} ${applied === 1 ? "change" : "changes"} made` };
    if (latest.length) return { text: latest.every((a) => a.status === "undone") ? "Undone" : "Dismissed" };
    return { text: r.reply ? "Done" : "No changes" };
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

  // A proposal can't run until it is reviewed, so its row offers only that.
  const proposalRow = (id: string) => (
    <Show when={byId(id)}>{(w) => (
      <Row label={w().name} clamp hint={`Proposed by ${w().proposed_by} · not running`} ref={(el) => rows.set(id, el)}>
        <Button size="sm" variant="outline" onClick={() => edit(w())}>Review</Button>
      </Row>
    )}</Show>
  );

  // An extension's workflow has no Delete: it goes when the extension is uninstalled.
  const workflowRow = (id: string) => (
    <Show when={byId(id)}>{(w) => (
      <>
        <Row label={w().name} clamp hint={(w().extension ? extensionHint : workflowHint)(w(), names, !props.enabled && !w().tool, store().timeFormat, store().timezone, waits(w()))} ref={(el) => rows.set(id, el)}>
          <div class="row">
            {/* A workflow that failures paused offers one button, Resume; the
                rest of its actions are in the menu. */}
            <Show when={!failed(w())} fallback={
              <Button size="sm" variant="outline" onClick={() => setEnabled(w(), true)} {...needsAi(w())}>Resume</Button>
            }>
              <Show when={w().last_run?.status === "running"} fallback={
                <Button size="sm" variant="outline" onClick={() => run(w())} {...needsAi(w())}>Run now</Button>
              }>
                <Button size="sm" variant="outline" onClick={() => stop(w())}>Stop</Button>
              </Show>
              {/* The changes waiting for review are in the runs list. */}
              <Button size="sm" variant="outline" aria-expanded={open() === id} onClick={() => (open() === id ? setOpen(null) : showRuns(id))}>
                {w().enabled && w().last_run?.waiting && open() !== id ? "Review" : "Runs"}
              </Button>
            </Show>
            <MoreMenu label={`${w().name} actions`} actions={[
              { label: "Edit", run: () => edit(w()) },
              failed(w()) && { label: "Runs", run: () => showRuns(id) },
              failed(w()) && { label: "Run now", run: () => run(w()), ...needsAi(w()) },
              w().enabled
                ? { label: "Pause", run: () => pause(w()) }
                : !failed(w()) && { label: "Resume", run: () => setEnabled(w(), true), ...needsAi(w()) },
              !w().extension && { label: "Delete", run: () => remove(w()) }
            ]} />
          </div>
        </Row>
      </>
    )}</Show>
  );

  // One workflow's runs, newest first, in the sheet.
  const runsView = (w: Workflow) => (
    <div class="ai-history-thread">
      <Show when={!w.extension && !w.proposed_by}><WorkflowHistory store={props.store} workflow={w} saved={replace} /></Show>
      <Show when={w.runs_on !== "device" && !w.proposed_by}><WorkflowTry store={props.store} workflow={w} /></Show>
      <Show when={waitingForDevice(w)}><p class="hint">{DEVICE_REPLY}</p></Show>
      <For each={runs()} fallback={<Show when={!waitingForDevice(w)}><p class="muted">No runs yet</p></Show>}>{(r) => {
        const state = () => runState(r);
        return (
          // Opened once, so a row stays open while its last change is decided.
          <details class="run-row" open={untrack(() => !!state().open)}>
            <summary>
              <span class="ai-run-when">{startedAt(r, w)}</span>
              <span class="run-state" data-tone={state().tone}>{state().text}</span>
            </summary>
            <AiRunView run={unrepeated(r)} store={props.store} bare detail={limits(r, w)} />
          </details>
        );
      }}</For>
      <Show when={older()}>
        <Button variant="link" class="run-older" onClick={() => void showOlder(w.id)}>Older runs</Button>
      </Show>
    </div>
  );
  const formOpen = () => adding() || editing() != null;
  const shownRuns = () => (formOpen() ? undefined : byId(open() ?? ""));
  const sheetTitle = () => {
    const w = editing();
    if (w) return reviewing() ? `Review ${w.name}` : w.name;
    if (adding()) return "New workflow";
    return shownRuns()?.name ?? "Workflow";
  };
  function closeSheet() {
    if (formOpen()) reset();
    else setOpen(null);
  }

  return (
    <div class="workflows" ref={group}>
      <header class="workflows-head">
        <h1 class="repeats-bar">Workflows</h1>
        <div class="workflows-pause">
          <label for="pref-background_paused">Pause all</label>
          <Pref store={props.store} name="background_paused" label="Pause all background work" />
        </div>
        <Show when={loaded()}><Button onClick={add}>New workflow</Button></Show>
        {/* After "New workflow", which a closed form gives the focus back to. */}
        <Show when={loaded()}><Button variant="outline" onClick={() => void import("./workflow_history").then((m) => m.importWorkflows(props.store, load))}>Import</Button></Show>
      </header>
      <Show when={grouped()}><h3>Yours</h3></Show>
      <SettingsList items={ids()} error={error()} retry={load} empty="No workflows yet" label="Workflows" focus={props.focus}>{workflowRow}</SettingsList>
      <Show when={props.enabled && ids()?.length === 0 && !adding() && editing() == null}>
        <div class="workflow-examples">
          <div class="row">
            <For each={EXAMPLES}>{(e) => <Button size="sm" variant="outline" onClick={() => startFrom(e)}>{e.name}</Button>}</For>
          </div>
        </div>
      </Show>
      {/* The proposal under review is in the form, not also in the list. */}
      <Show when={proposalIds().filter((id) => id !== reviewedId()).length}>
        <h3>Proposed</h3>
        <For each={proposalIds().filter((id) => id !== reviewedId())}>{proposalRow}</For>
      </Show>
      <Show when={extensionIds().length}>
        <h3>Set up by extensions</h3>
        <For each={extensionIds()}>{workflowRow}</For>
      </Show>
      {/* A workflow added to a list that failed to load would show as the only one. */}
      {/* A pane of the screen, beside the list or over it in a narrow tile, rather than an overlay. */}
      <Show when={formOpen() || shownRuns()}>
      <aside class="workflow-pane" aria-labelledby="workflow-pane-title" onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); closeSheet(); } }}>
        <header class="workflow-pane-head">
          <h2 id="workflow-pane-title">{sheetTitle()}</h2>
          <IconButton label="Close" size="sm" onClick={closeSheet}><X size={16} aria-hidden="true" /></IconButton>
        </header>
        <Show when={formOpen()} fallback={<Show when={shownRuns()}>{(w) => runsView(w())}</Show>}>
        <form class="row block ai-form" onSubmit={save} onInput={() => setInvalid(null)} onChange={() => setInvalid(null)}>
          <Show when={!owned()}>
            <div class="ai-fields">
              <Field label="Name">
                <input type="text" id="workflow-name" required maxLength={80} value={name()} onInput={(e) => setName(e.currentTarget.value)} />
              </Field>
            </div>
          </Show>
          {/* Made again for each workflow edited: the form reads `owned` and the tags once. */}
          <Show when={editing()?.id ?? "new"} keyed>{(_edited) => (
            <WorkflowBlocksForm store={props.store} draft={draft} setDraft={setDraft} triggers={props.triggers ?? ["manual"]} blocks={props.blocks} owned={owned()} warning={editing()?.warning} noInput={allTools() ? "tool" : keyLive() ? "key" : null} invalid={invalid()} />
          )}</Show>
          <Show when={!owned()}>
          <Show when={more().length}><span class="label" id="workflow-step-1">Step 1</span></Show>
          <div class="checks" role="radiogroup" aria-label={more().length ? "Step 1 kind" : "Step"}>
            <label class="check" title={instructionsOff() ? NEEDS_AI : undefined}>
              <input type="radio" name="workflow-step" checked={!fixed()} disabled={instructionsOff()} onChange={() => setFixed(false)} />Instructions
            </label>
            <label class="check"><input type="radio" name="workflow-step" checked={fixed()} onChange={() => setFixed(true)} />{more().length ? "Tool" : "Run one tool"}</label>
          </div>
          <Show when={fixed()} fallback={
            <textarea class="instructions" aria-label="Instructions" placeholder="What should it do? For example: list today's tasks in today's daily note." rows={5} required maxLength={4000} value={instructions()} onInput={(e) => setInstructions(e.currentTarget.value)} />
          }>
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
            <Show when={tool()}>{(t) => <ToolFields tool={t()} values={values()} onChange={(key, value) => setValues({ ...values(), [key]: value })} />}</Show>
          </Show>
          <MoreSteps steps={more()} setSteps={setMore} tools={tools()} aiOff={!props.enabled} />
          <Show when={deviceOffered()}>
            <div class="check-list">
              <label class="check"><input type="checkbox" checked={device()} aria-describedby="workflow-device-hint" onChange={(e) => setDevice(e.currentTarget.checked)} />Run on this device when the app is open</label>
              <div class="hint sub" id="workflow-device-hint">Needed for encrypted notes.</div>
            </div>
          </Show>
          </Show>
          <Show when={autoOnDevice()}>{(names) => <div class="hint">Runs on your devices while {names()} are encrypted</div>}</Show>
          <Show when={sealed() && !runsOnDevice() && !(!noKey() && ((copy() && !copy()!.expired) || granting()))}>
            <div class="hint">It can't read encrypted notes.</div>
          </Show>
          <Show when={runsOnDevice() && !keyLive()}>
            <div class="hint">Sends decrypted notes to your AI model.</div>
          </Show>
          <Show when={usesAi()}>
            <Show when={!owned()}>
            <div class="field" role="group" aria-labelledby="workflow-tools">
              <span class="label" id="workflow-tools">Tools</span>
              <div class="hint">{props.webSearch && !(runsOnDevice() && !keyLive()) ? "Workspace and web search" : "Workspace"}</div>
              <div class="check-list">
                <label class="check"><input type="checkbox" checked={!outboundLocked() && fetches()} disabled={outboundLocked()} onChange={(e) => setFetches(e.currentTarget.checked)} />Fetch web pages</label>
                <Show when={reviewing() && editing()!.proposed_fetches}><div class="hint sub">{editing()!.proposed_by} asked for this</div></Show>
                <For each={props.servers}>{(s) => (
                  <label class="check">
                    <input type="checkbox" checked={!outboundLocked() && servers().includes(s.id)} disabled={outboundLocked()} onChange={(e) => setServers([...toggled(new Set(servers()), s.id, e.currentTarget.checked)])} />{s.name}
                  </label>
                )}</For>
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
          <div class="field">
            <span class="label" id="workflow-changes">Changes</span>
            <Segmented labelledBy="workflow-changes" options={reviewing() ? LEVELS.slice(1) : LEVELS} value={level()}
              onChange={(next) => batch(() => { setLevel(next); if (next !== "auto") setSaveAfter(false); })} />
            <div class="check-list">
              <div class="hint">{levelHint(level())}</div>
              <Show when={reviewing() && editing()!.proposed_saves}><div class="hint">{editing()!.proposed_by} asked for Auto</div></Show>
              <Show when={afterReadOffered()} fallback={
                <Show when={granting() && saves()}>
                  <label class="check sub"><input type="checkbox" checked={saveAfter()} onChange={(e) => setSaveAfter(e.currentTarget.checked)} />Save after reading encrypted data</label>
                </Show>
              }>
                <label class="check sub"><input type="checkbox" checked={saveAfter()} aria-describedby="workflow-after-read" onChange={(e) => setSaveAfter(e.currentTarget.checked)} />Save tasks and events without asking after reading encrypted notes</label>
                <div class="hint" id="workflow-after-read">Off: saves outside encrypted notes wait for you.</div>
              </Show>
              <Show when={saves()}><div class="hint">{allTools() ? "Deletes and publishing still ask." : "Deletes, moves and publishing still ask."}</div></Show>
            </div>
            <Show when={risky()}>
              <div class="hint">A fetched page could make it leak data.</div>
            </Show>
          </div>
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
          <Show when={reviewing()} fallback={<FormActions submit={editing() ? "Save" : "Create"} onCancel={reset} />}>
            <Show when={!turnsOn()}><div class="hint">Paused while Use AI is off.</div></Show>
            <div class="form-actions">
              <Button size="sm" type="submit">{turnsOn() ? "Save and turn on" : "Save"}</Button>
              <Button size="sm" variant="outline" type="button" onClick={reset}>Cancel</Button>
              <Button size="sm" variant="danger-quiet" type="button" onClick={() => remove(editing()!)}>Discard</Button>
            </div>
          </Show>
        </form>
        </Show>
      </aside>
      </Show>
    </div>
  );
}
