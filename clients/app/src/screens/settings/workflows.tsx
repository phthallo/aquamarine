import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, Show, untrack } from "solid-js";
import type { Store } from "../../store";
import type { AiRun, AiServer, AiWebSearch, RanOn, Workflow, WorkflowAttrs, WorkflowKey, WorkflowKeyHolder, WorkflowTool, WorkflowTrigger } from "../../types";
import { ToolFields, toolArguments, toolValues, type ToolValues } from "./tool_fields";
import { Button } from "~/ui/button";
import { useStore } from "../../solid";
import { attempt, deleteNote, errorText, note, undoWindow } from "../../notify";
import { fmtDay, fmtTime } from "../../format";
import { dayOf } from "../../zone";
import { notesSealed } from "../../suggest_setting";
import { CORE, keysFor } from "../../collection_keys";
import { KeyError, type WorkflowKeyGrant } from "../../account_keys";
import { AiRunView } from "../ai_bar";
import { AddForm, Field, FormActions, MoreMenu, NEEDS_AI, Row, SettingsList, useLoad } from "./row";
import { keyHint, keyLabels, removeWorkflowKey } from "./workflow_keys";
import { confirm } from "../confirm";
import { onDevice, startWorkflowRun } from "../../device_workflows";
import { FALLBACK_DAYS, fallbackOn, reaches, waitsForCopy } from "../../workflow_fallback";

const STARTS: { value: WorkflowTrigger; label: string }[] = [
  { value: "manual", label: "Only when I run it" },
  { value: "schedule", label: "On days at a time" },
  { value: "interval", label: "Every few hours" },
  { value: "change", label: "When something changes" }
];

const DAYS = [["MO", "Mon"], ["TU", "Tue"], ["WE", "Wed"], ["TH", "Thu"], ["FR", "Fri"], ["SA", "Sat"], ["SU", "Sun"]] as const;
const RECORDS = [["Task", "Task", "a task", "tasks"], ["CalendarEvent", "Calendar event", "a calendar event", "calendar events"], ["Page", "Note", "a note", "notes"]] as const;
const ACTIONS = [["created", "is added", "add"], ["updated", "is changed", "change"], ["deleted", "is deleted", "delete"]] as const;

// The server pauses a workflow after this many failed runs in a row.
const FAILURES_TO_PAUSE = 3;
const RUNNING_POLL_MS = 3000;
// How a fixed step's reply starts (`fixed_step::run` on the server).
const DEVICE_REPLY = "Waiting for one of your devices";
const STEP_REPLIES = ["Done", "Waiting for you", DEVICE_REPLY];

function startText(w: Workflow, timeFormat?: string) {
  if (w.trigger === "schedule") {
    const days = w.days === "daily" ? "Every day" : w.days === "weekdays" ? "Weekdays" : (w.days || "").split(",").map((code) => DAYS.find(([c]) => c === code)?.[1] ?? code).join(", ");
    return `${days} at ${fmtTime(`2000-01-01T${w.run_at}`, timeFormat)}`;
  }
  if (w.trigger === "interval") return w.every_hours === 1 ? "Every hour" : `Every ${w.every_hours} hours`;
  if (w.trigger === "change") {
    const record = RECORDS.find(([value]) => value === w.on_record)?.[2] ?? "a record";
    return `When ${record} ${ACTIONS.find(([value]) => value === w.on_action)?.[1] ?? "changes"}`;
  }
  return "Only when you run it";
}

// "today at 07:00", on the workspace's clock.
const dayAndTime = (iso: string, timeFormat?: string, tz?: string) => `${fmtDay(dayOf(new Date(iso), tz), dayOf(new Date(), tz))} at ${fmtTime(iso, timeFormat, tz)}`;

// When the workflow starts, how its last run went, then its next start. The
// days and times are on the workspace's clock, as `run_at` is. `needsAi`: the
// workflow follows instructions and AI is off, so its next start would fail.
// `waits`: it waits for a desktop app to give the server a key copy.
// A failed run's error is shown in the runs list, not here.
function workflowHint(w: Workflow, needsAi: boolean, timeFormat?: string, tz?: string, waits = false) {
  const hint = hintParts(w, needsAi, timeFormat, tz).join(" · ");
  const device = deviceSentence(w, waits);
  return device ? `${hint.replace(/\.$/, "")}. ${device}` : hint;
}

// An extension's workflow names the extension first, in sentences.
function extensionHint(w: Workflow, needsAi: boolean, timeFormat?: string, tz?: string, waits = false) {
  const parts = [`From ${w.extension?.name ?? w.extension?.id}`, ...hintParts(w, needsAi, timeFormat, tz), deviceSentence(w, waits)].filter((p): p is string => !!p);
  return parts.map((p) => p.replace(/^./, (c) => c.toUpperCase()).replace(/\.$/, "")).join(". ") + ".";
}

// Asks before pausing a workflow an extension set up, which the extension needs.
export function confirmPause(w: Workflow) {
  const ext = w.extension?.name ?? w.extension?.id ?? "An extension";
  const purpose = w.extension?.purpose ? ` uses it to ${w.extension.purpose.replace(/\.$/, "")}.` : " uses it.";
  return confirm(`Pause ${w.name}?`, { body: `${ext}${purpose} It stops until you resume it.`, action: "Pause", danger: true, cancel: "Keep running" });
}

function hintParts(w: Workflow, needsAi: boolean, timeFormat?: string, tz?: string): string[] {
  const run = w.last_run;
  const loop = !w.enabled && w.may_loop?.client;
  const key = w.key && keyHint(w.key, tz).replace(/^./, (c) => c.toLowerCase());
  if (loop) return [`Paused: may be in a loop with ${loop}. Its last 5 runs each started from a change ${loop} made minutes after the previous run.`];
  if (!w.enabled && w.failures >= FAILURES_TO_PAUSE) return [`Paused after ${w.failures.toLocaleString()} failures`, key].filter((p): p is string => !!p);
  const when = (iso: string) => dayAndTime(iso, timeFormat, tz);
  const at = () => when(run!.at);
  const status = !w.enabled ? "paused"
    : !run ? null
    : run.status === "running" ? "running"
    : run.status === "failed" ? `failed ${at()}`
    : run.status === "cancelled" ? `stopped ${at()}`
    : run.waiting ? `${run.waiting.toLocaleString()} ${run.waiting === 1 ? "change" : "changes"} to review`
    : `ran ${at()}`;
  // A start that is due stays in `next_run_at` until the server's job takes it.
  const upcoming = w.enabled && w.trigger !== "manual" && run?.status !== "running" && w.next_run_at && new Date(w.next_run_at).getTime() > Date.now();
  const next = needsAi && w.enabled ? "Use AI is off" : upcoming && `next ${when(w.next_run_at!)}`;
  return [startText(w, timeFormat), status, next, key].filter((p): p is string => !!p);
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

// "Claude", "Claude and Cursor", "Claude, Cursor and Zed".
const listed = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

// MCP clients that write the kind of record a workflow watches may answer
// its changes with their own, which start it again.
function writersHint(names: string[], record: string, action: string) {
  const noun = RECORDS.find(([value]) => value === record)?.[3] ?? "records";
  const verb = ACTIONS.find(([value]) => value === action)?.[2] ?? "change";
  const loops = names.length > 1 ? "If one of them reacts to this workflow by itself, they may loop." : "If it reacts to this workflow by itself, the two may loop.";
  return `${listed(names)} can also ${verb} ${noun} here. ${loops}`;
}

// The member's own workflows: jobs that start at a time, on an interval, on
// a change or by hand, and run with nobody watching. `focus`: the workflow
// whose runs open once the list has loaded. `triggers`: the kinds of start
// the server accepts; an older server names none and accepts only "manual".
export function Workflows(props: { store: Store; enabled: boolean; servers: AiServer[]; webSearch: AiWebSearch | null; triggers?: WorkflowTrigger[]; focus?: string }) {
  const api = () => props.store.api;
  const store = useStore(props.store);
  const { value: loaded, setValue: setList, error, load } = useLoad(() => api().workflows());
  const [sealed, setSealed] = createSignal(false);
  void notesSealed(props.store).then(setSealed);

  // Deleted workflows whose DELETE waits for the Undo window, by id.
  const held = new Map<string, () => void>();
  const [hidden, setHidden] = createSignal<ReadonlySet<string>>(new Set());
  const list = () => (loaded() ?? []).filter((w) => !hidden().has(w.id));
  // Rows are kept by id, so a list read again leaves an open menu open.
  const ids = () => loaded() && list().filter((w) => !w.extension).map((w) => w.id);
  const extensionIds = () => list().filter((w) => w.extension).map((w) => w.id);
  const byId = (id: string) => list().find((w) => w.id === id);
  const replace = (w: Workflow) => setList((loaded() ?? []).map((x) => (x.id === w.id ? w : x)));

  const [open, setOpen] = createSignal<string | null>(null);
  const [runs, setRuns] = createSignal<AiRun[]>([]);
  const rows = new Map<string, HTMLElement>();

  // This session's id, to name a run it drove "On this device". Read once,
  // when a run list first shows a device run.
  const [thisSession, setThisSession] = createSignal<string | null>(null);
  let sessionAsked = false;
  async function showRuns(id: string) {
    if (!(await attempt(async () => setRuns(await api().workflowRuns(id))))) return;
    setOpen(id);
    if (!sessionAsked && runs().some((r) => r.ran_on?.kind === "device")) {
      sessionAsked = true;
      void api().devices().then((list) => setThisSession(list.find((d) => d.current)?.id ?? null), () => {});
    }
  }
  // Reads the list and the open runs again, saying nothing when it fails.
  async function refresh() {
    const shown = open();
    try {
      setList(await api().workflows());
      if (shown) {
        const next = await api().workflowRuns(shown);
        if (open() === shown) setRuns(next);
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

  let focused = false;
  createEffect(() => {
    const id = props.focus;
    if (focused || !id || !byId(id)) return;
    focused = true;
    void showRuns(id).then(() => requestAnimationFrame(() => rows.get(id)?.scrollIntoView?.({ block: "center" })));
  });

  const [adding, setAdding] = createSignal(false);
  const [editing, setEditing] = createSignal<Workflow | null>(null);
  const [name, setName] = createSignal("");
  const [trigger, setTrigger] = createSignal<WorkflowTrigger>("manual");
  const [days, setDays] = createSignal<"daily" | "weekdays" | "chosen">("daily");
  const [chosen, setChosen] = createSignal<ReadonlySet<string>>(new Set());
  const [runAt, setRunAt] = createSignal("07:00");
  const [hours, setHours] = createSignal(6);
  const [record, setRecord] = createSignal<string>("Task");
  const [action, setAction] = createSignal<string>("created");
  const [instructions, setInstructions] = createSignal("");
  // A workflow follows instructions with AI, or runs one tool without it.
  const [fixed, setFixed] = createSignal(false);
  const [toolName, setToolName] = createSignal("");
  const [values, setValues] = createSignal<ToolValues>({});
  // Null until the form's list of tools has arrived.
  const [tools, setTools] = createSignal<WorkflowTool[] | null>(null);
  const tool = () => tools()?.find((t) => t.name === toolName());
  const [fetches, setFetches] = createSignal(false);
  const [servers, setServers] = createSignal<string[]>([]);
  const [saves, setSaves] = createSignal(false);
  const [device, setDevice] = createSignal(false);
  // An extension's workflow takes only "Ask first" and the time of day from the form.
  const owned = () => !!editing()?.extension;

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

  // The MCP clients that can write the chosen kind of record, asked for
  // when the kind is chosen. No answer shows nothing.
  const [writers, setWriters] = createSignal<string[]>([]);
  createEffect(() => {
    setWriters([]);
    if (trigger() !== "change") return;
    let current = true;
    onCleanup(() => (current = false));
    void api().workflowWriters(record()).then((answer) => { if (current) setWriters(answer?.mcp_writers ?? []); }, () => {});
  });

  // The saved arguments for the saved tool, the schema's defaults for another.
  function chooseTool(name: string) {
    const chosen = tools()?.find((t) => t.name === name);
    const saved = editing()?.tool === name ? editing()!.tool_arguments : null;
    batch(() => {
      setToolName(name);
      setValues(chosen ? toolValues(chosen, saved) : {});
      // The server refuses a remote tool of a server the workflow was not given.
      if (chosen?.server_id && !servers().includes(chosen.server_id)) setServers([...servers(), chosen.server_id]);
    });
  }
  // Read once for each time the form is open, when "Run one tool" is first chosen.
  createEffect(() => {
    if (!(adding() || editing()) || !fixed() || untrack(tools)) return;
    let current = true;
    onCleanup(() => (current = false));
    void attempt(async () => {
      const list = await api().workflowTools();
      if (!current) return;
      setTools(list);
      chooseTool(toolName());
    });
  });

  function fill(w: Workflow | null) {
    const custom = !!w?.days && w.days !== "daily" && w.days !== "weekdays";
    batch(() => {
      setFixed(!!w?.tool);
      setName(w?.name ?? ""); setTrigger(w?.trigger ?? "manual");
      setDays(custom ? "chosen" : w?.days === "weekdays" ? "weekdays" : "daily");
      setChosen(new Set(custom ? w!.days!.split(",") : []));
      setRunAt(w?.run_at ?? "07:00"); setHours(w?.every_hours ?? 6);
      setRecord(w?.on_record ?? "Task"); setAction(w?.on_action ?? "created");
      setInstructions(w?.instructions ?? ""); setFetches(w?.fetches ?? false);
      setServers(w?.remote_server_ids ?? []); setSaves(w?.saves ?? false);
      setDevice(w?.runs_on === "device");
      setChosenKeys(null); setKeyDays(FALLBACK_DAYS); setKeySearch(false); setRenewing(false);
      setSearchAfter(false); setSaveAfter(!!w?.save_after_read);
      chooseTool(w?.tool ?? "");
    });
  }
  let group!: HTMLDivElement;
  const focusName = () => requestAnimationFrame(() => document.getElementById("workflow-name")?.focus());
  // Closing the form puts focus back where it was opened from.
  function reset() {
    const edited = editing()?.id;
    batch(() => { setAdding(false); setEditing(null); setTools(null); fill(null); });
    requestAnimationFrame(() => (edited ? rows.get(edited)?.querySelector<HTMLElement>(".more") : group.querySelector<HTMLElement>(".row.add button"))?.focus());
  }
  function add() {
    // With AI off a workflow can only run one tool.
    batch(() => { setFixed(!props.enabled); setAdding(true); });
    readKeys();
    focusName();
  }
  function edit(w: Workflow) {
    batch(() => { setEditing(w); fill(w); });
    readKeys();
    focusName();
  }
  const toggled = (set: ReadonlySet<string>, value: string, on: boolean) => new Set([...set].filter((x) => x !== value).concat(on ? [value] : []));

  // `step`: the tool to run and its arguments, or null to follow the instructions.
  function attrs(step: { tool: WorkflowTool; arguments: Record<string, unknown> } | null): WorkflowAttrs {
    const t = trigger();
    const schedule = t === "schedule";
    const change = t === "change";
    return {
      name: name().trim(), saves: saves(),
      ...(step
        ? { instructions: null, tool: step.tool.name, tool_arguments: step.arguments, fetches: false, remote_server_ids: step.tool.server_id ? [step.tool.server_id] : [] }
        : {
          instructions: instructions().trim(), tool: null, tool_arguments: null, fetches: !outboundLocked() && fetches(),
          // A server removed since the workflow was saved is left out, or the save is refused.
          remote_server_ids: outboundLocked() ? [] : servers().filter((id) => props.servers.some((s) => s.id === id))
        }),
      trigger: t,
      days: !schedule ? null : days() === "chosen" ? DAYS.map(([code]) => code).filter((code) => chosen().has(code)).join(",") : days(),
      run_at: schedule ? runAt() : null,
      every_hours: t === "interval" ? hours() : null,
      on_record: change ? record() : null,
      on_action: change ? action() : null,
      runs_on: deviceOffered() && device() ? "device" : "server",
      save_after_read: savesAfterRead()
    };
  }
  // True while the native dialog that gives the server a key is open.
  let asking = false;
  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (trigger() === "schedule" && days() === "chosen" && !chosen().size) return note("Choose at least one day.", "error");
    let step = null;
    if (fixed()) {
      const chosenTool = tool();
      if (!chosenTool) return note(toolName() ? "Choose another tool." : "Choose a tool.", "error");
      const read = toolArguments(chosenTool, values());
      if ("error" in read) return note(read.error, "error");
      step = { tool: chosenTool, arguments: read.arguments };
    }
    const current = editing();
    const full = attrs(step);
    const sent: Partial<WorkflowAttrs> & { name: string; saves: boolean } = current?.extension
      ? { name: current.name, saves: saves(), ...(afterReadOffered() ? { save_after_read: saveAfter() } : {}), ...(current.trigger === "schedule" ? { run_at: runAt() } : {}) }
      : full;
    // Read now: closing the form clears them.
    const search = !!props.webSearch && keySearch();
    const scope = { collections: keyed(), days: keyDays(), search, searchAfter: search && searchAfter(), saveAfter: sent.saves && saveAfter() };
    // The dialog opened by default: cancelling it still saves the edit, with no copy.
    const byDefault = chosenKeys() === null;
    if (!scope.collections.length) {
      const ok = await attempt(async () => {
        if (current) replace(await api().updateWorkflow(current.id, sent));
        else setList([...(loaded() ?? []), await api().createWorkflow(full)]);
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
        const grant = await giveKey(current.id, sent.name, sent.saves, scope);
        if (grant === "cancelled" && byDefault && !current.key) {
          if (await attempt(async () => replace(await api().updateWorkflow(current.id, sent)))) reset();
          return;
        }
        if (grant === "cancelled") return note("Nothing was saved: you cancelled giving the server the key.");
        if ("error" in grant) return note(grant.error, "error");
        if (await attempt(async () => replace(await api().updateWorkflow(current.id, { ...sent, key: grant })))) reset();
        return;
      }
      // Asked first, so a server that can't hold a key refuses before anything is made.
      const holder = await api().workflowKeyHolder().catch((e) => (note(errorText(e), "error"), null));
      if (!holder) return;
      let created: Workflow;
      try {
        created = await api().createWorkflow(full);
      } catch (e) {
        return note(errorText(e), "error");
      }
      setList([...(loaded() ?? []), created]);
      reset();
      const keyless = (why: string) => created.runs_on === "device"
        ? `Created ${created.name}. It runs only on your devices: ${why}`
        : `Created ${created.name}. It can't read encrypted data: ${why}`;
      const grant = await giveKey(created.id, created.name, created.saves, scope, holder);
      if (grant === "cancelled") return note(keyless("you cancelled giving the server the key."));
      if ("error" in grant) return note(keyless(grant.error), "error");
      try {
        replace(await api().grantWorkflowKey(created.id, grant));
      } catch (e) {
        note(keyless(errorText(e)), "error");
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
    if (await attempt(() => startWorkflowRun(props.store, w))) note(`Started ${w.name}`);
    // A run that could not start is saved as failed.
    await refresh();
  }
  // The server stops the run before its next request to the model.
  async function stop(w: Workflow) {
    const id = w.last_run?.id;
    if (id && await attempt(() => api().cancelAiRun(id))) note(`Stopped ${w.name}`);
    await refresh();
  }
  const setEnabled = (w: Workflow, enabled: boolean) => attempt(async () => replace(await api().updateWorkflow(w.id, { enabled })));
  async function pause(w: Workflow) {
    if (!w.extension || await confirmPause(w)) await setEnabled(w, false);
  }

  // The row goes at once and the DELETE is sent when the Undo window ends,
  // so Undo brings the workflow back with its runs.
  function remove(w: Workflow) {
    // "Save at once" writes to encrypted notes still waiting for a device go with the workflow.
    const waitingWrites = w.waiting_for_device ?? (open() === w.id ? runs().flatMap((r) => r.actions).filter((a) => a.auto_apply && store().ai.latest(a).status === "proposed").length : 0);
    if (editing()?.id === w.id) reset();
    if (open() === w.id) setOpen(null);
    let settle!: () => void;
    const settled = new Promise<void>((done) => (settle = done));
    const show = () => setHidden(toggled(hidden(), w.id, false));
    // An earlier delete of the same workflow, since undone, still has its timer.
    const current = () => held.get(w.id) === commit;
    const commit = async () => {
      if (!current()) return;
      held.delete(w.id);
      settle();
      if (await attempt(() => api().deleteWorkflow(w.id))) setList((loaded() ?? []).filter((x) => x.id !== w.id));
      show();
    };
    held.set(w.id, commit);
    setHidden(toggled(hidden(), w.id, true));
    void undoWindow().then(commit);
    const discarded = !waitingWrites ? ""
      : waitingWrites === 1 ? " Its change waiting for one of your devices is discarded."
      : ` Its ${waitingWrites.toLocaleString()} changes waiting for one of your devices are discarded.`;
    deleteNote(`Deleted ${w.name}. Its run history goes with it.${discarded}`, {
      undo: () => {
        if (!current()) throw new Error("It was already deleted, so it can't be brought back.");
        held.delete(w.id);
        settle();
        show();
      },
      settled
    });
  }
  onCleanup(() => { for (const commit of [...held.values()]) void commit(); });

  // The kind of the workflow being edited stays, so the form shows it.
  const starts = () => STARTS.filter((s) => (props.triggers ?? ["manual"]).includes(s.value) || s.value === editing()?.trigger);
  // The server runs only timed or hand-started instructions on a device.
  const deviceOffered = () => !owned() && !fixed() && trigger() !== "change";
  const runsOnDevice = () => (owned() ? editing()!.runs_on === "device" : deviceOffered() && device());
  const keyLive = () => (!!copy() && !copy()!.expired) || granting();
  const risky = () =>!fixed() && !runsOnDevice() && saves() && fetches() && servers().some((id) => props.servers.some((s) => s.id === id));
  // The server's copies for the workflow being edited.
  const copy = () => editing()?.key ?? null;
  // Saving would delete the copy, because what it was given for changed.
  const changesCopy = () => {
    const w = editing();
    return !!w?.key && (fixed() || instructions().trim() !== (w.instructions ?? "") || saves() !== w.saves || savesAfterRead() !== !!w.save_after_read);
  };
  // "Save after read" of a device workflow in a workspace whose notes are
  // encrypted. A copy granted for it is given the same choice.
  const afterReadOffered = () => sealed() && runsOnDevice() && saves();
  const savesAfterRead = () => afterReadOffered() && saveAfter();
  // The collection choices show on a desktop that holds keys, for a new
  // grant or a renewal. A device workflow whose edit would delete its copy
  // is offered a new one at once.
  const choosing = () => !fixed() && grants() && offered().length > 0 && (!copy() || renewing() || (runsOnDevice() && changesCopy()));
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
  const outboundLocked = () => !fixed() && (!!copy() || granting() || runsOnDevice());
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
  // The workspace's own tools, then each remote server's under its name.
  const toolGroups = () => {
    const groups = new Map<string, WorkflowTool[]>();
    for (const t of tools() ?? []) groups.set(t.server ?? "", [...(groups.get(t.server ?? "") ?? []), t]);
    return [...groups].sort(([a], [b]) => Number(!!a) - Number(!!b));
  };
  // A run is headed by when it started: its prompt is the workflow's own
  // instructions, and for a change the record ids the model was given. A run
  // with nothing else to show says how it stands.
  const startedAt = (r: AiRun, w: Workflow) => {
    const text = dayAndTime(r.created_at, store().timeFormat, store().timezone);
    const state = r.status === "running" ? "running" : r.status === "done" && !r.reply && !r.actions.length ? "no changes" : null;
    return [text.charAt(0).toUpperCase() + text.slice(1), ranOnText(r.ran_on, thisSession()), r.keyed && keyedRun(w), state].filter(Boolean).join(" · ");
  };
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

  // An extension's workflow has no Delete: it goes when the extension is uninstalled.
  const workflowRow = (id: string) => (
    <Show when={byId(id)}>{(w) => (
      <>
        <Row label={w().name} hint={(w().extension ? extensionHint : workflowHint)(w(), !props.enabled && !w().tool, store().timeFormat, store().timezone, waits(w()))} ref={(el) => rows.set(id, el)}>
          <div class="row">
            <Button size="sm" variant="outline" aria-expanded={open() === id} onClick={() => (open() === id ? setOpen(null) : showRuns(id))}>Runs</Button>
            <MoreMenu label={`${w().name} actions`} actions={[
              w().last_run?.status === "running"
                ? { label: "Run now", run: () => {}, disabled: true, title: "It is running now." }
                : { label: "Run now", run: () => run(w()), ...needsAi(w()) },
              w().last_run?.status === "running" && { label: "Stop", run: () => stop(w()) },
              { label: "Edit", run: () => edit(w()) },
              w().enabled
                ? { label: "Pause", run: () => pause(w()) }
                : { label: "Resume", run: () => setEnabled(w(), true), ...needsAi(w()) },
              !w().extension && { label: "Delete", run: () => remove(w()) }
            ]} />
          </div>
        </Row>
        <Show when={open() === id}>
          <div class="ai-history-thread">
            <Show when={waitingForDevice(w())}><p class="hint">{DEVICE_REPLY}</p></Show>
            <For each={runs()} fallback={<Show when={!waitingForDevice(w())}><p class="muted">No runs yet</p></Show>}>{(r) => <AiRunView run={unrepeated(r)} store={props.store} when={startedAt(r, w())} />}</For>
          </div>
        </Show>
      </>
    )}</Show>
  );

  return (
    <div class="group workflows" ref={group}>
      <h2>Workflows</h2>
      <Show when={extensionIds().length}><h3>Yours</h3></Show>
      <SettingsList items={ids()} error={error()} retry={load} empty="No workflows yet" label="Workflows" focus={props.focus}>{workflowRow}</SettingsList>
      <Show when={extensionIds().length}>
        <h3>Set up by extensions</h3>
        <For each={extensionIds()}>{workflowRow}</For>
      </Show>
      {/* A workflow added to a list that failed to load would show as the only one. */}
      <Show when={loaded()}><AddForm label="Add workflow" open={adding() || editing() != null} onOpen={add}>
        <form class="row block ai-form" onSubmit={save}>
          <Show when={editing()}>{(w) => <div class="form-title">Edit {w().name}</div>}</Show>
          <div class="ai-fields">
            <Show when={!owned()}>
              <Field label="Name">
                <input type="text" id="workflow-name" required maxLength={80} value={name()} onInput={(e) => setName(e.currentTarget.value)} />
              </Field>
              <Field label="Starts">
                <select value={trigger()} onChange={(e) => setTrigger(e.currentTarget.value as WorkflowTrigger)}>
                  <For each={starts()}>{(s) => <option value={s.value}>{s.label}</option>}</For>
                </select>
              </Field>
            </Show>
            <Show when={trigger() === "schedule"}>
              <Show when={!owned()}>
                <Field label="Days">
                  <select value={days()} onChange={(e) => setDays(e.currentTarget.value as "daily" | "weekdays" | "chosen")}>
                    <option value="daily">Every day</option>
                    <option value="weekdays">Weekdays</option>
                    <option value="chosen">Chosen days</option>
                  </select>
                </Field>
              </Show>
              <Field label="Time">
                <input type="time" required value={runAt()} onInput={(e) => setRunAt(e.currentTarget.value)} />
              </Field>
            </Show>
            <Show when={trigger() === "interval" && !owned()}>
              <Field label="Hours">
                <input type="number" required min={1} max={168} value={hours()} onInput={(e) => setHours(e.currentTarget.valueAsNumber)} />
              </Field>
            </Show>
            <Show when={trigger() === "change" && !owned()}>
              <Field label="Record">
                <select value={record()} onChange={(e) => setRecord(e.currentTarget.value)}>
                  <For each={RECORDS}>{([value, label]) => <option value={value}>{label}</option>}</For>
                </select>
              </Field>
              <Field label="Change">
                <select value={action()} onChange={(e) => setAction(e.currentTarget.value)}>
                  <For each={ACTIONS}>{([value, label]) => <option value={value}>{label}</option>}</For>
                </select>
              </Field>
            </Show>
          </div>
          <Show when={trigger() === "schedule" && days() === "chosen" && !owned()}>
            <div class="checks" role="group" aria-label="Days">
              <For each={DAYS}>{([code, label]) => (
                <label><input type="checkbox" checked={chosen().has(code)} onChange={(e) => setChosen(toggled(chosen(), code, e.currentTarget.checked))} />{label}</label>
              )}</For>
            </div>
          </Show>
          <Show when={trigger() === "change" && record() === "Page" && action() === "updated"}>
            <div class="hint">Starts at most once every 5 minutes while the note is being edited.</div>
          </Show>
          <Show when={writers().length}><div class="hint">{writersHint(writers(), record(), action())}</div></Show>
          <Show when={!owned()}>
          <div class="checks" role="radiogroup" aria-label="Step">
            <label class="check" title={instructionsOff() ? NEEDS_AI : undefined}>
              <input type="radio" name="workflow-step" checked={!fixed()} disabled={instructionsOff()} onChange={() => setFixed(false)} />Instructions
            </label>
            <label class="check"><input type="radio" name="workflow-step" checked={fixed()} onChange={() => setFixed(true)} />Run one tool</label>
          </div>
          <Show when={fixed()} fallback={
            <textarea aria-label="Instructions" rows={5} required maxLength={4000} value={instructions()} onInput={(e) => setInstructions(e.currentTarget.value)} />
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
          <Show when={deviceOffered()}>
            <div class="check-list">
              <label class="check"><input type="checkbox" checked={device()} onChange={(e) => setDevice(e.currentTarget.checked)} />Run on this device when the app is open</label>
            </div>
          </Show>
          </Show>
          <Show when={sealed() && !runsOnDevice() && !(!fixed() && ((copy() && !copy()!.expired) || granting()))}>
            <div class="hint">Notes here are end-to-end encrypted. A workflow can't read them, and what it writes is added when you next open the app.</div>
          </Show>
          <Show when={runsOnDevice() && !keyLive()}>
            <div class="hint">Each run gets the notes changed since the last one from an open app, which decrypts them and sends them to your AI model.</div>
          </Show>
          <Show when={!fixed()}>
            <Show when={!owned()}>
            <div class="field" role="group" aria-labelledby="workflow-tools">
              <span class="label" id="workflow-tools">Tools</span>
              <div class="hint">{props.webSearch && !(runsOnDevice() && !keyLive()) ? "Workspace and web search" : "Workspace"}</div>
              <div class="check-list">
                <label class="check"><input type="checkbox" checked={!outboundLocked() && fetches()} disabled={outboundLocked()} onChange={(e) => setFetches(e.currentTarget.checked)} />Fetch web pages</label>
                <For each={props.servers}>{(s) => (
                  <label class="check">
                    <input type="checkbox" checked={!outboundLocked() && servers().includes(s.id)} disabled={outboundLocked()} onChange={(e) => setServers([...toggled(new Set(servers()), s.id, e.currentTarget.checked)])} />{s.name}
                  </label>
                )}</For>
              </div>
              <Show when={outboundLocked()}><div class="hint">{runsOnDevice() && !copy() && !granting() ? "Off while this workflow runs on this device." : "Off while this workflow reads encrypted data."}</div></Show>
            </div>
            </Show>
            <Show when={encrypted().length}>
              <div class="field" role="group" aria-labelledby="workflow-encrypted">
                <span class="label" id="workflow-encrypted">Encrypted data</span>
                <Show when={runsOnDevice()}>
                  <div class="hint">{keyLive() ? "Your devices run it first. While they are off, the server runs it with the key." : "Giving the server a key lets it run while your devices are off."}</div>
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
                    <Show when={!offered().length}><div class="hint">Off under "Run workflows while my devices are off" in Settings &gt; Encryption.</div></Show>
                  }><div class="hint">Needs the desktop app on a device that holds the key.</div></Show>
                }>
                  <div class="check-list">
                    <For each={offered()}>{(pair) => (
                      <label class="check">
                        <input type="checkbox" checked={picked().has(pair.join("|"))} disabled={outboundChosen()} onChange={(e) => setChosenKeys(toggled(picked(), pair.join("|"), e.currentTarget.checked))} />{keyName(pair)}
                      </label>
                    )}</For>
                  </div>
                  <Show when={outboundChosen()}><div class="hint">Turn off Fetch web pages and remote servers first.</div></Show>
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
                      <div class="hint">After reading encrypted data, a run stops {stopsAfterRead()}. Each one you allow notifies you when used.</div>
                    </Show>
                    <div class="hint">Saving asks you to confirm in a dialog.</div>
                  </Show>
                </Show>
              </div>
            </Show>
          </Show>
          <div class="field" role="group" aria-labelledby="workflow-changes">
            <span class="label" id="workflow-changes">Changes</span>
            <div class="check-list">
              <label class="check"><input type="radio" name="workflow-saves" checked={!saves()} onChange={() => batch(() => { setSaves(false); setSaveAfter(false); })} />Ask me first</label>
              <label class="check"><input type="radio" name="workflow-saves" checked={saves()} onChange={() => setSaves(true)} />Save at once</label>
              <Show when={afterReadOffered()} fallback={
                <Show when={granting() && saves()}>
                  <label class="check sub"><input type="checkbox" checked={saveAfter()} onChange={(e) => setSaveAfter(e.currentTarget.checked)} />Save after reading encrypted data</label>
                </Show>
              }>
                <label class="check sub"><input type="checkbox" checked={saveAfter()} aria-describedby="workflow-after-read" onChange={(e) => setSaveAfter(e.currentTarget.checked)} />Save tasks and events without asking after reading encrypted notes</label>
                <div class="hint" id="workflow-after-read">Off: what it saves outside encrypted notes waits for you, because text in a note could tell it what to copy.</div>
              </Show>
              <div class="hint">{fixed() ? "Deletes and publishing still ask." : "Deletes, moves and publishing still ask."}</div>
            </div>
            <Show when={risky()}>
              <div class="hint">A fetched page could tell this workflow to send your data to a remote server, and nothing asks you first.</div>
            </Show>
          </div>
          <Show when={dropsCopy()}>
            <div class="hint">
              Saving removes the server's copy of the key, because {fixed() ? "this workflow would run one tool" : "the instructions or Changes setting changed"}.{!fixed() && grants() && offered().length ? " Renew to keep it." : ""}
            </div>
          </Show>
          <FormActions submit={editing() ? "Save" : "Create"} onCancel={reset} />
        </form>
      </AddForm></Show>
    </div>
  );
}
