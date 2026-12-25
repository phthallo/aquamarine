// What waits for the person: the count Today's Needs you tab, the sidebar,
// the Needs you widget and the phone's bottom bar show. It is read from what
// this device already holds, so it shows with no request.
import { createSignal } from "solid-js";
import { ApiError, Superseded } from "./api";
import type { Store } from "./store";
import type { AiAction, AiRun, BrowserTask, FollowUp, LeftOffItem, RunFailure, StuckTask } from "./types";
import { followUps, stuckTasks } from "./task_agents";
import { hostFor } from "./extensions/hosts";
import { eventTimes, nextTimes } from "./event_times";
import { shiftDay } from "./recurrence";
import { allDayDays, dayOf } from "./zone";
import { askKey, askLater } from "./ask_later";
import { extensionTitle, hideUntilSent, kindsOf, kindSummary, laterDismissed, summaryText } from "./ai_session";
import { fmtDate, fmtFullDate, noteTitle } from "./format";

// Proposed changes, one set per run; an MCP client's change is a set alone.
// A Suggest workflow's show only where they apply, as change marks. Sets the
// Reviewer held back are left out (`heldSets`), except a merged one, which
// joins the set it was merged into.
export function proposalSets(store: Store): AiAction[][] {
  const sets = new Map<string, AiAction[]>();
  const hidden = laterDismissed();
  for (const action of [...store.ai.replies, ...store.ai.proposals]) {
    if (hidden.has(action.id)) continue;
    // A message to another person is always a card of its own.
    if (action.reply) { sets.set(action.id, [action]); continue; }
    // A tuning proposal has no note to show in, so it always asks.
    if (action.suggest_only && action.tool !== "workflows_tune") continue;
    const into = mergedInto(action);
    if (action.review?.held && !into) continue;
    const key = into ?? action.run_id ?? action.id;
    sets.set(key, [...(sets.get(key) ?? []), action]);
  }
  return [...sets.values()];
}

// The run whose card shows this held change; null when its set stands alone.
function mergedInto(action: AiAction): string | null {
  return action.review?.held && action.review.kind === "merged" ? action.review.merged_into : null;
}

// Sets the Reviewer held back, one per run, shown when the member asks.
export function heldSets(store: Store): AiAction[][] {
  const sets = new Map<string, AiAction[]>();
  for (const action of store.ai.proposals) {
    if (!action.review?.held || mergedInto(action) || action.suggest_only) continue;
    const key = action.run_id ?? action.id;
    sets.set(key, [...(sets.get(key) ?? []), action]);
  }
  return [...sets.values()];
}

// Sets grouped by the agent that proposed them, or for a workflow of no
// agent by the workflow, in the order each first shows; the rest (the AI,
// MCP clients, booking requests) come first, under no heading, so nothing
// time-sensitive folds away. Each group carries the sets the Reviewer
// held back from it, and its workflows paused or stopped at the AI limit.
// The Stuck detector's tasks and Waiting-on's follow-ups (`task_agents.ts`)
// join their agent's group. `kept`: groups that stay though they have
// nothing left, such as one showing a Dismissed line with Undo.
// `workflow`: the group is a plain workflow's, keyed by its name.
export type AgentRef = { id: string; name: string; workflow?: boolean };
const workflowRef = (name: string): AgentRef => ({ id: `workflow:${name}`, name, workflow: true });
const ownerOf = (action: AiAction | undefined): AgentRef | null =>
  action?.agent ?? (action?.workflow_name && !action.booking ? workflowRef(action.workflow_name) : null);
export interface AgentGroup { agent: AgentRef | null; sets: AiAction[][]; held: AiAction[][]; stuck: StuckTask[]; followUps: FollowUp[]; paused: PausedWorkflow[]; capped: PausedWorkflow[] }
export interface GroupSources { sets: AiAction[][]; held?: AiAction[][]; stuck?: StuckTask[]; followUps?: FollowUp[]; paused?: PausedWorkflow[]; capped?: PausedWorkflow[]; kept?: (AgentRef | null)[] }
export function agentGroups(from: GroupSources): AgentGroup[] {
  const groups = new Map<string, AgentGroup>();
  const empty = (agent: AgentGroup["agent"]): AgentGroup => ({ agent, sets: [], held: [], stuck: [], followUps: [], paused: [], capped: [] });
  const none = empty(null);
  const of = (agent: AgentRef | null | undefined) => {
    if (!agent) return none;
    let group = groups.get(agent.id);
    if (!group) groups.set(agent.id, (group = empty({ id: agent.id, name: agent.name, ...(agent.workflow && { workflow: true }) })));
    return group;
  };
  for (const item of from.stuck ?? []) of(item.agent).stuck.push(item);
  for (const item of from.followUps ?? []) of(item.agent).followUps.push(item);
  for (const set of from.sets) of(ownerOf(set[0])).sets.push(set);
  for (const set of from.held ?? []) of(ownerOf(set[0])).held.push(set);
  for (const w of from.paused ?? []) of(w.agent ?? workflowRef(w.workflow_name)).paused.push(w);
  for (const w of from.capped ?? []) of(w.agent ?? workflowRef(w.workflow_name)).capped.push(w);
  for (const agent of from.kept ?? []) of(agent);
  return [...(decides(none) || from.kept?.includes(null) ? [none] : []), ...groups.values()];
}

// A group with something to decide; one without has only status.
export const decides = (g: AgentGroup) => g.sets.length + g.stuck.length + g.followUps.length > 0;

export { hideUntilSent, laterDismissed };
// The keys of this device's own suggestions in `laterDismissed`, which wait
// the same way so that each dismiss has its Undo.
export const laterKey = {
  found: (f: { key: string }) => `found:${f.key}`,
  file: (f: { key: string }) => `file:${f.key}`,
  question: (id: string) => `question:${id}`,
  ask: (a: Parameters<typeof askKey>[0]) => `ask:${askKey(a)}`,
  offer: (o: { extensionId: string; id: string }) => `offer:${o.extensionId}:${o.id}`,
  start: (w: { id: string }) => `start:${w.id}`
};

// A set's title in Needs you: the change itself for one; "Check N changes
// to <note>" when every change is to one note, or "… in <service>" to one
// service; "Add 2 tasks and 1 event" when every change adds; else the
// changes by kind.
export function setTitle(store: Store, actions: AiAction[]): string {
  const [first] = actions;
  if (actions.length === 1) return oneTitle(store, first);
  const check = `Check ${actions.length} changes`;
  if (first.remote && first.server && actions.every((a) => a.remote && a.server === first.server)) return `${check} in ${first.server}`;
  const note = noteOf(first);
  if (note && actions.every((a) => noteOf(a) === note)) {
    const page = store.pages.get(note) ?? [...store.pages.values()].find((p) => store.serverId(p.id) === note);
    return `${check} to ${page ? noteTitle(page) : "a note"}`;
  }
  const kinds = kindsOf(actions);
  if (kinds.some((k) => k.verb !== "Add")) return kindSummary(actions, false, ", ");
  const parts = kinds.map((k) => `${k.n} ${k.n === 1 ? k.noun : k.many}`);
  const last = parts.pop();
  return `Add ${parts.length ? `${parts.join(", ")} and ` : ""}${last}`;
}

// The summaries of these start with a name: "Linear: create issue “Bug”",
// "Sprint planner · dismissed 5 times in 14 days", "Reading list: add “Dune”".
function oneTitle(store: Store, action: AiAction): string {
  if (action.remote && action.server && action.summary.startsWith(`${action.server}: `)) {
    const text = action.summary.slice(action.server.length + 2);
    return `${text.charAt(0).toUpperCase()}${text.slice(1)} in ${action.server}`;
  }
  const tuned = tuning(action);
  return tuned ? `Change the instructions of “${tuned.name}”` : extensionTitle(action) ?? changeLine(store, action);
}

// The workflow a tuning proposal is for, and why it was made.
export function tuning(action: AiAction): { name: string; reason: string } | null {
  const [, name, reason] = (action.tool === "workflows_tune" && action.summary.match(/^(.+) · dismissed (\d+ times in \d+ days)$/)) || [];
  return name ? { name, reason: `Dismissed ${reason}` } : null;
}

// A change's line in Needs you. The server's summary of an update names
// the fields only ("Change task “Venue walkthrough”: due on"), so two
// merged changes read alike; this adds the new values from the arguments:
// "…: due Mon 21 Dec, priority". A change of the date alone reads "Move
// “Venue walkthrough” to Mon 21 Dec". A repeating event's names its next
// day and its repeat. The server words the Android widget and notifications
// the same (routes/ai/change_titles.rs). Any other summary, or one whose field
// list isn't the server's (such as a sealed change's), stays as it is.
const UPDATES = new Set(["tasks_update", "events_update", "projects_update"]);
const DAYS: Record<string, string> = { due_on: "due", scheduled_on: "scheduled" };
const TIMES: Record<string, string> = { starts_at: "starts", ends_at: "ends" };
const REPEAT = "repeat";
export function changeLine(store: Store, action: AiAction): string {
  const text = summaryText(action);
  const args = action.arguments ?? {};
  // The server lists the fields in key order (a serde_json map).
  const keys = Object.keys(args).filter((k) => k !== "id").sort();
  if (!UPDATES.has(action.tool) || !keys.length) return text;
  const named = keys.map((k) => (k === "title" ? `title to “${args.title}”` : k.replace(/_/g, " "))).join(", ");
  if (!text.endsWith(`: ${named}`)) return text;
  const times = keys.some((k) => TIMES[k]) ? nextTimes(store, action) : undefined;
  if (times === null) return text;
  const fields = times?.repeat ? keys.filter((k) => k !== "recurrence") : keys;
  const day = movedTo(store, action, fields, times?.start);
  if (day) return `Move ${text.slice(0, -named.length - 2).replace(/^Change (task |event )?/, "")} to ${[dayText(day), times?.repeat].filter(Boolean).join(", ")}`;
  // An event's start reads before its end, and its repeat after both.
  const place = (k: string) => (k === "starts_at" ? "ends_at" : k === "ends_at" ? "ends_at_" : k === REPEAT ? "ends_at__" : k);
  const shown = [...fields, ...(times?.repeat ? [REPEAT] : [])].sort((a, b) => (place(a) < place(b) ? -1 : 1));
  return text.slice(0, text.length - named.length) + shown.map((k) => (k === REPEAT ? times!.repeat : fieldValue(store, action, k, times))).join(", ");
}

// The day a change moves a task's due date or an event to, when it changes
// nothing else. An event's move names both its times, so its clock times and
// length must be the ones this device has for it. `next`: when it starts next.
function movedTo(store: Store, action: AiAction, keys: string[], next?: Date | null): string | null {
  const { due_on } = action.arguments;
  if (action.tool === "tasks_update") return keys.length === 1 && isDay(due_on) ? due_on : null;
  if (action.tool !== "events_update" || keys.join() !== "ends_at,starts_at") return null;
  const to = eventTimes(store, action);
  const from = eventTimes(store, { ...action, arguments: { id: action.arguments.id } });
  if (!to.start || !to.end || !from.start || !from.end) return null;
  if (to.allDay !== from.allDay || lengthOf(to) !== lengthOf(from)) return null;
  const zone = to.allDay ? to.zone : store.timezone;
  const sameClock = to.allDay || store.clock(to.start.toISOString()) === store.clock(from.start.toISOString());
  return sameClock && dayOf(to.start, zone) !== dayOf(from.start, zone) ? dayOf(next ?? to.start, zone) : null;
}

// An all-day event's is its number of days, which a clock change can make
// longer or shorter.
function lengthOf({ start, end, allDay, zone }: ReturnType<typeof eventTimes>): number {
  if (!allDay) return end!.getTime() - start!.getTime();
  const { first, last } = allDayDays(start!.toISOString(), end!.toISOString(), zone);
  return Date.parse(last) - Date.parse(first);
}

function fieldValue(store: Store, action: AiAction, key: string, times?: ReturnType<typeof eventTimes>): string {
  const value = action.arguments[key];
  if (key === "title") return `title to “${value}”`;
  const day = DAYS[key];
  if (day && value === null) return `no ${day} date`;
  if (day && isDay(value)) return `${day} ${dayText(value)}`;
  if (TIMES[key] && times && typeof value === "string") {
    const { start, end, allDay, zone } = times;
    const at = key === "starts_at" ? start : end;
    // An all-day event ends at the midnight after its last day.
    const on = at && dayOf(allDay && at === end ? new Date(at.getTime() - 1) : at, allDay ? zone : store.timezone);
    if (on) return `${TIMES[key]} ${dayText(on)}${allDay ? "" : ` ${store.clock(at.toISOString())}`}`;
  }
  // Other values are codes, ids or text that read badly on one line.
  return key.replace(/_/g, " ");
}

// Whether it is a YYYY-MM-DD on the calendar, which 2026-13-45 isn't.
const isDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && shiftDay(value, 0) === value;
function dayText(ymd: string): string {
  const [year, month, day] = ymd.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  return year === new Date().getFullYear() ? fmtDate(date) : fmtFullDate(date);
}

// The note a change writes to. A new task's page_id is only its link.
function noteOf(action: AiAction): string | null {
  const id = !action.remote && action.tool.startsWith("notes_") ? action.arguments?.id : null;
  return typeof id === "string" ? id : null;
}

// Undoes the Reviewer's hold on a set, which then waits in Needs you again.
export async function putBack(store: Store, set: AiAction[]) {
  const receipt = set[0]?.review?.receipt_id;
  if (!receipt) return;
  await store.api.undoAiAction(receipt);
  for (const { review: _, ...action } of set) store.ai.actions.set(action.id, action);
  store.changed();
}

// Questions the AI asked in a thread on this device that nobody answered or
// dismissed.
export function openQuestions(store: Store): AiRun[] {
  return store.ai.threads.flatMap((thread) => {
    const last = thread.runs[thread.runs.length - 1];
    return last && !thread.busy && last.status === "done" && last.question && !last.question.dismissed ? [last] : [];
  });
}

// A question a workflow or agent run asked, which no thread on this device
// holds; from `GET /needs`. `capture`: the capture box's run asked it.
export interface RemoteQuestion { id: string; at: string; workflow_name: string | null; capture?: boolean; question: { text: string; options: string[] }; conversation_id: string }

// A workflow the server paused after 3 failed runs in a row, with its last
// run's error; `id` is the workflow's, `agent` the agent's that owns it.
export interface PausedWorkflow { id: string; at: string; workflow_name: string; error: string | null; failure?: RunFailure | null; agent?: AgentRef }

// A task in the member's own browser that waits for them; `id` is its run's.
export interface BrowserNeed { id: string; at: string; browser: BrowserTask }

// A workflow that a journal entry the server wrote asked for and that waits
// for the member's Run; `id` is the entry's, and its run's once it starts.
// `page_id`: the note that still has the entry's line.
export interface ToStart { id: string; at: string; workflow_id: string; workflow_name: string; page_id: string | null }

// With the store generation they were fetched in, so another workspace's
// questions never show. `capped`: workflows the member's monthly token or
// daily run limit stopped, shaped as paused ones, with the limit's message.
interface Remote { generation: number; items: RemoteQuestion[]; paused: PausedWorkflow[]; capped: PausedWorkflow[]; browser: BrowserNeed[]; toStart: ToStart[]; leftOff: LeftOffItem[] }
const [remote, setRemote] = createSignal<Remote>({ generation: -1, items: [], paused: [], capped: [], browser: [], toStart: [], leftOff: [] });

// An answer older than the one shown is dropped. One asked for before a
// change made here is still used, as a newer request may fail, with that
// change made to it again.
let asked = 0;
let shown = 0;
let changes: { asked: number; make: (all: Remote) => Remote }[] = [];
function change(make: (all: Remote) => Remote) {
  changes.push({ asked, make });
  setRemote(make);
}

export function pausedWorkflows(store: Store): PausedWorkflow[] {
  const { generation, paused } = remote();
  return store.stale(generation) ? [] : paused;
}

export function cappedWorkflows(store: Store): PausedWorkflow[] {
  const { generation, capped } = remote();
  return store.stale(generation) ? [] : capped;
}

export function workflowsToStart(store: Store): ToStart[] {
  const { generation, toStart } = remote();
  return store.stale(generation) ? [] : toStart;
}

// What AI runs chose not to propose. It waits for nothing, so it is not in
// the count. The server can't compare a sealed title with what the member
// has, so that is done here.
export function leftOffItems(store: Store): LeftOffItem[] {
  const { generation, leftOff } = remote();
  if (store.stale(generation)) return [];
  const key = (title: unknown) => String(title ?? "").trim().toLowerCase();
  const had = new Set([
    ...[...store.tasks.values()].filter((t) => t.status !== "done" && t.status !== "wont_do").map((t) => key(t.title)),
    ...store.ai.proposals.filter((a) => a.tool === "tasks_create" || a.tool === "events_create").map((a) => key(a.arguments?.title))
  ]);
  return leftOff.filter((item) => item.data && !had.has(key(item.data.title)));
}

// Makes the task of a left-off item. Not queued while offline: the outbox
// would keep the title of a sealed one on this device in plain text.
export async function addLeftOff(store: Store, item: LeftOffItem): Promise<AiAction> {
  const generation = store.generation;
  try {
    const { action } = await store.api.addLeftOff(item.id, item.data!.title);
    if (store.stale(generation)) throw new Superseded();
    change((all) => ({ ...all, leftOff: all.leftOff.filter((i) => i.id !== item.id) }));
    void store.refresh();
    return action;
  } catch (e) {
    if (store.stale(generation)) throw new Superseded();
    if (!(e instanceof ApiError) || e.unreachable) throw e;
    // Another device added it, or made the task, or it was deleted.
    void store.sync();
    void refreshNeeds(store);
    if (e.status === 404) throw new Error("This is no longer in the list.");
    // The server's words name the task by its id.
    if (/^Task \S+ with this title is already open\.$/.test(e.message)) throw new Error("You already have an open task with this title.");
    throw e;
  }
}

// Takes back the task that `action` made, which puts the item in the list again.
export async function undoLeftOff(store: Store, item: LeftOffItem, action: AiAction) {
  const generation = store.generation;
  try {
    await store.api.undoAiAction(action.id);
  } catch (e) {
    if (store.stale(generation)) throw new Superseded();
    // Another device undid it first.
    if (!(e instanceof ApiError && e.data?.action?.status === "undone")) throw e;
  }
  // First the task goes from this device, as the list leaves out what has
  // the title of an open one.
  await store.refresh();
  if (store.stale(generation)) throw new Superseded();
  change((all) => ({ ...all, leftOff: [...all.leftOff.filter((i) => i.id !== item.id), item] }));
  void refreshNeeds(store);
}

export function dropToStart(id: string) {
  change((all) => ({ ...all, toStart: all.toStart.filter((w) => w.id !== id) }));
}

export function dropPaused(id: string) {
  change((all) => ({ ...all, paused: all.paused.filter((w) => w.id !== id) }));
}

export function remoteQuestions(store: Store): RemoteQuestion[] {
  const { generation, items } = remote();
  if (store.stale(generation)) return [];
  const local = new Set(store.ai.threads.flatMap((t) => t.runs.map((r) => r.id)));
  return items.filter((q) => !local.has(q.id));
}

// Browser tasks that wait for the member's approval or answer.
export function browserNeeds(store: Store): BrowserNeed[] {
  const { generation, browser } = remote();
  return store.stale(generation) ? [] : browser;
}

// Fetched when Today shows and after an answer; a failure keeps the last.
export async function refreshNeeds(store: Store) {
  const generation = store.generation;
  const mine = ++asked;
  try {
    const page = await store.api.get<{ items: ({ kind: "question" } & RemoteQuestion | { kind: "paused" | "capped" } & PausedWorkflow | { kind: "browser" } & BrowserNeed | { kind: "to_start" } & ToStart | { kind: "changes" })[]; left_off?: LeftOffItem[] }>("/needs", { limit: "50" });
    if (store.stale(generation) || mine < shown) return;
    shown = mine;
    changes = changes.filter((c) => c.asked >= mine);
    setRemote(changes.reduce<Remote>((all, c) => c.make(all), {
      generation,
      leftOff: page.left_off ?? [],
      browser: page.items.filter((i): i is { kind: "browser" } & BrowserNeed => i.kind === "browser"),
      toStart: page.items.filter((i): i is { kind: "to_start" } & ToStart => i.kind === "to_start"),
      items: page.items.filter((i): i is { kind: "question" } & RemoteQuestion => i.kind === "question"),
      paused: page.items.filter((i): i is { kind: "paused" } & PausedWorkflow => i.kind === "paused"),
      capped: page.items.filter((i): i is { kind: "capped" } & PausedWorkflow => i.kind === "capped")
    }));
  } catch {
    // Offline or a scoped session: the count leaves these out.
  }
}

export function dropRemoteQuestion(id: string) {
  change((all) => ({ ...all, items: all.items.filter((q) => q.id !== id) }));
}

// The questions that wait, by the id of the run that asked, without those
// whose Dismissed line still shows.
export function waitingQuestions(store: Store): { id: string; text: string }[] {
  const hidden = laterDismissed();
  return [
    ...openQuestions(store).map((run) => ({ id: run.id, text: run.question!.text })),
    ...remoteQuestions(store).map((q) => ({ id: q.id, text: q.question.text }))
  ].filter((q) => !hidden.has(laterKey.question(q.id)));
}

// Waits for a dismiss. An item the server no longer has needs none.
export async function unlessGone(sent: Promise<unknown>) {
  try { await sent; } catch (e) { if (!(e instanceof ApiError && e.status === 404)) throw e; }
}

// Takes a run's question out of Needs you, unanswered. The AI bar's and the
// capture box's copies of the run are marked as the server marks its own.
export async function dismissQuestion(store: Store, id: string) {
  await unlessGone(store.api.dismissAiQuestion(id));
  const runs = [...store.ai.threads.flatMap((t) => t.runs), ...store.captureChat.messages.map((m) => m.run)];
  for (const run of runs) if (run?.id === id && run.question) run.question.dismissed = true;
  dropRemoteQuestion(id);
  store.changed();
  store.workWatch?.changed();
}

export function todayOf(store: Store) {
  return store.today?.date || dayOf(new Date(), store.timezone);
}

// One per card Needs you shows: the people an answer named share one card.
export function needsCount(store: Store): number {
  const host = hostFor(store);
  const today = todayOf(store);
  const chat = store.captureChat;
  const hidden = laterDismissed();
  return proposalSets(store).length
    + waitingQuestions(store).length
    + pausedWorkflows(store).length
    + cappedWorkflows(store).length
    + browserNeeds(store).length
    + workflowsToStart(store).filter((w) => !hidden.has(laterKey.start(w))).length
    + (host?.trayRows(today).filter((o) => !hidden.has(laterKey.offer(o))).length ?? 0)
    + (host?.peopleProposals(today).length ? 1 : 0)
    + chat.found.filter((f) => !f.added && !hidden.has(laterKey.found(f))).length
    + chat.toFile.filter((f) => !f.filed && !hidden.has(laterKey.file(f))).length
    + askLater(store).filter((a) => !hidden.has(laterKey.ask(a))).length
    + stuckTasks(store).length
    + followUps(store).length;
}

// Which of Today's tabs shows: links to Needs you set it before going to Today.
export const [todayTab, setTodayTab] = createSignal<"timeline" | "needs">("timeline");
export function openNeeds() {
  setTodayTab("needs");
  location.hash = "#/today";
}

// The run whose question Needs you scrolls to and focuses, once, when its
// card shows. Set before going to Today.
export const [questionToShow, setQuestionToShow] = createSignal<string | null>(null);

// The extension question Today's box is answering, picked in Needs you.
export const [trayAnswering, setTrayAnswering] = createSignal<{ extensionId: string; id: string } | null>(null);

// "99+" past 99; empty at 0, which shows nothing.
export function countLabel(n: number) {
  return n > 99 ? "99+" : n ? String(n) : "";
}
