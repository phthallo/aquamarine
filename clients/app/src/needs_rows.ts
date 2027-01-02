// What a card's row in Needs you says: its title, the project it belongs to,
// who asks, and one plain reason. A reason states what the data says, so only a
// run or a person that can't go on without the answer "is waiting".
import type { Store } from "./store";
import type { AiAction, CalendarEvent } from "./types";
import { accessTitle } from "./access_words";
import { askText } from "./browser_task";
import { ownAsk, ownTitle } from "./own_changes";
import { askedLine } from "./screens/ai_args";
import { waitingWords } from "./screens/entry_rows";
import { hostFor } from "./extensions/hosts";
import { isOffer, isTalk, kindsOf, kindSummary } from "./ai_session";
import { eventTimes, timePassed } from "./event_times";
import { filingTitle, pageOf } from "./filing";
import { fmtDay, noteTitle } from "./format";
import { conversationOf, titleOf } from "./reply_send";
import { followUps, stuckTasks } from "./task_agents";
import { dayOf } from "./zone";
import {
  accessNeeds, answersMessage, asksToAnswer, browserNeeds, cappedWorkflows, cardKey, channelNeeds, heldSets, laterKey, offersOf, openQuestions, ownerOf, pausedWorkflows, PEOPLE, proposalSets, remoteQuestions, samePairs, sheetNeeds, todayOf, workCount, workflowRef, workflowsToStart,
  type AgentRef, type ChannelNeed, type PausedWorkflow, type RemoteQuestion, type ToStart
} from "./needs";
import { setTitle } from "./needs_titles";
import type { ResultIcon } from "./ui/result-row";

export type Mark = "ai" | "workflow" | "agent" | "client" | "browser" | "message" | "booking" | "extension" | "journal" | "note" | "people" | "place" | "study" | "goal" | "project" | "date";
// `icon`: in place of the mark's, that of the record a change is about.
export interface NeedRow { title: string; project?: string | undefined; why: string; mark: Mark; icon?: ResultIcon | undefined }

export const noteName = (store: Store, id: string) => {
  const page = pageOf(store, id);
  return page ? noteTitle(page) : "a note";
};

const dayAt = (store: Store, at: string) => fmtDay(dayOf(new Date(at), store.timezone), todayOf(store));
export const askedOn = (store: Store, w: Pick<ToStart, "at">) => `Asked ${dayAt(store, w.at)}`;

// The name of the project that a card belongs to; none for one of no project, or
// of several. The server says the same of the items of `GET /needs`
// (routes/needs/projects.rs).
const projectName = (store: Store, id: unknown) => store.projects.get(String(id))?.name;

// `new:<id>` is the task that another change makes.
function projectIdOfTask(store: Store, id: unknown): unknown {
  const made = typeof id === "string" && id.startsWith("new:") ? store.ai.actions.get(id.slice(4)) : undefined;
  return made ? made.arguments?.project_id : store.knownTask(String(id))?.project_id;
}
export const projectOfTask = (store: Store, id: string) => projectName(store, projectIdOfTask(store, id));

// The project that a change names, or that of the task it names. A new subtask
// without one is its parent's, and a task that moves between two is of neither.
function projectIdOf(store: Store, action: AiAction): unknown {
  const { tool, reply } = action, args = action.arguments ?? {};
  if (reply) return reply.task_id && projectIdOfTask(store, reply.task_id);
  if (action.remote) return null;
  if (tool.startsWith("projects_")) return args.id;
  if (!tool.startsWith("tasks_")) return null;
  const tasks = [args.id, args.from, tool === "tasks_create" && !args.project_id && args.parent_id];
  const ids = new Set([args.project_id, ...tasks.map((id) => id && projectIdOfTask(store, id))].filter(Boolean));
  return ids.size === 1 ? [...ids][0] : null;
}

// The title of a change to a project names it.
export function projectOfSet(store: Store, set: AiAction[]) {
  const ids = new Set(set.every((a) => a.tool.startsWith("projects_")) ? [] : set.map((a) => projectIdOf(store, a) || null));
  return ids.size === 1 ? projectName(store, [...ids][0]) : undefined;
}

function projectOfQuestion(store: Store, q: RemoteQuestion) {
  if (q.channel_question) return projectName(store, q.channel_question.channel);
  const [, kind, id] = q.question.about?.ref.match(/^aquamarine\/(project|task)-(.+)$/) ?? [];
  if (kind === "task") return projectOfTask(store, id!);
  const name = kind && projectName(store, id);
  return name && !q.question.text.includes(name) ? name : undefined;
}

// Who gets the answer to a question.
export const askerOf = (q: Pick<RemoteQuestion, "workflow_name">) => q.workflow_name ?? "AI";

export function setLabel(store: Store, set: AiAction[]): string {
  const [first] = set;
  if (first.reply) return titleOf(first, conversationOf(first.id)?.thread);
  if (first.burst_id) return burstTitle(set);
  const asked = askedLine(first);
  if (asked) return `Still true? ${asked}`;
  return set.length > 1 && set.every(isTalk) ? `Add ${set.length} talks` : setTitle(store, set);
}

// The words of the first change of a set, whose card has the record's name for
// a title. None for one that asks something else, such as an offer.
export function setWords(store: Store, set: AiAction[], before?: CalendarEvent) {
  const [first] = set;
  const asks = !first || first.reply || first.burst_id || first.booking || first.memory || first.remote && !first.summary.includes("“") || askedLine(first) || ownAsk(first) || isOffer(first) || set.some(isTalk) || ["workflows_tune", "notes_add_results"].includes(first.tool);
  return asks ? undefined : waitingWords(store, first, { before });
}

// The title of a set's card, which every other place calls the card by. A set
// of one is called by its record. `before`: as the event is now.
export const cardTitle = (store: Store, set: AiAction[], before?: CalendarEvent) =>
  (set.length === 1 && !set[0]!.burst_id && (ownTitle(set[0]!) || setWords(store, set, before)?.name)) || setLabel(store, set);

// The row of a set: the first record's name, and how many changes wait.
function setRow(store: Store, set: AiAction[], why: string): NeedRow {
  const words = setWords(store, set), row = { title: words?.name ?? setLabel(store, set), project: projectOfSet(store, set), why, mark: markOf(set[0]!) };
  return words ? { ...row, icon: words.icon, ...(set.length > 1 && { why: `${why}, ${set.length} to review` }) } : row;
}

function markOf(action: AiAction): Mark {
  if (action.booking) return "booking";
  if (action.reply) return "message";
  const owner = ownerOf(action);
  return owner ? (owner.workflow ? "workflow" : "agent") : action.client ? "client" : "ai";
}

// "Claude wants to complete 26 more tasks", over the changes of a client that
// is over its limit; of more than one kind, "… wants to make 5 more changes:
// add 4 tasks and delete an event".
function burstTitle(actions: AiAction[]): string {
  const n = actions.length;
  const wants = `${actions[0].client} wants to`;
  const kinds = kindsOf(actions);
  const [kind] = kinds;
  const known = kinds.every((k) => k.verb !== "Accept");
  if (known && kind.n === n) return `${wants} ${kind.verb.toLowerCase()} ${n} more ${n === 1 ? kind.noun : kind.many}`;
  const what = kindSummary(actions);
  return `${wants} make ${n} more ${n === 1 ? "change" : "changes"}${known ? `: ${what.charAt(0).toLowerCase()}${what.slice(1)}` : ""}`;
}

// Whose change it is.
export const sourceOf = (action: AiAction) => ownerOf(action)?.name ?? action.client ?? "AI";

function fromOf(action: AiAction): string {
  if (ownerOf(action) || action.client) return sourceOf(action);
  if (action.memory) return action.memory.note ? `From ${action.memory.note.title}` : "From your notes";
  return action.run_id ? "From your AI conversation" : "From AI";
}

function setWhy(store: Store, action: AiAction): string {
  if (action.booking) {
    const { start, end } = eventTimes(store, action);
    if (timePassed(store, action, Date.now())) return "This time has passed";
    if (!start) return action.booking;
    // Its end, as `timePassed` goes by.
    const by = new Date(Math.max(start.getTime(), end?.getTime() ?? 0)).toISOString();
    const on = dayAt(store, by), at = store.clock(by);
    return `Answer by ${on === "today" ? at : `${on} at ${at}`}`;
  }
  // The service is asked who it goes to as the card or its row first shows.
  const thread = action.reply && conversationOf(action.id)?.thread;
  const to = thread && (thread.person ?? (thread.channel && `#${thread.channel}`));
  if (!to) return fromOf(action);
  return answersMessage(action) && thread.person && thread.messages.at(-1)?.mine === false ? `${thread.person} is waiting for a reply` : `Message to ${to}`;
}

// "Claude Code, Codex and Gemini CLI", or their number past three.
export function agentNames(items: readonly { agent: string }[]) {
  const names = [...new Set(items.map((i) => i.agent))];
  return names.length > 3 ? `${names.length} agents` : names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "";
}

// "Codex finished", without those that stopped before they were done, unless all did.
export function workBy(work: readonly { agent: string; why: string | null }[]) {
  const finished = work.filter((w) => w.why !== "stopped");
  return finished.length ? `${agentNames(finished)} finished` : `${agentNames(work)} stopped`;
}

// "2 finished tasks", or "2 tasks" when one of them isn't.
function channelRow({ plans, checks = [] }: ChannelNeed): NeedRow {
  if (!plans) return { title: checks.length > 1 ? workCount(checks) : checks[0]!.title, why: workBy(checks), mark: "client" };
  const agents = new Set(plans.map((p) => p.agent)).size;
  return { title: plans.length > 1 ? `Approve ${plans.length} plans` : plans[0]!.reason, why: agents > 1 ? `${agents} agents are waiting` : `${plans[0]!.agent} is waiting`, mark: "client" };
}

// The rows of every card that waits, by its key, and of the sets that the
// Reviewer held back.
export function needRows(store: Store): Map<string, NeedRow> {
  const rows = new Map<string, NeedRow>();
  const today = todayOf(store);
  const host = hostFor(store);
  for (const set of proposalSets(store)) rows.set(cardKey.changes(set), setRow(store, set, setWhy(store, set[0])));
  for (const set of heldSets(store)) rows.set(heldKey(set), setRow(store, set, `Held back from ${sourceOf(set[0])}`));
  for (const run of openQuestions(store)) rows.set(laterKey.question(run.id), { title: run.question!.text, why: "AI is waiting", mark: "ai" });
  for (const q of remoteQuestions(store)) {
    if (q.moment) { rows.set(laterKey.question(q.id), { title: q.moment.title, project: q.moment.place, why: q.moment.row, mark: q.moment.mark }); continue; }
    // No run goes on with the answer to one about the member or a goal, or
    // with one that is gone. An agent waits once it said that it can't go on.
    const waits = !q.gone && (q.channel_question ? q.channel_question.blocked : !q.question.about && !q.question.goal_id);
    rows.set(laterKey.question(q.id), { title: q.question.text, project: projectOfQuestion(store, q), why: waits ? `${askerOf(q)} is waiting` : `From ${askerOf(q)}`, mark: q.channel_question ? "client" : q.workflow_name ? "workflow" : "ai" });
  }
  for (const n of channelNeeds(store)) rows.set(cardKey.channel(n), { ...channelRow(n), project: projectName(store, n.channel) });
  for (const n of accessNeeds(store)) rows.set(cardKey.access(n), { title: accessTitle(n.access), why: `${n.access.agent} is waiting`, mark: "client" });
  for (const s of sheetNeeds(store)) rows.set(cardKey.sheet(s), { title: s.title, project: projectName(store, s.project_id), why: s.questions.join(" "), mark: "ai" });
  for (const b of browserNeeds(store)) rows.set(cardKey.browser(b), { title: b.browser.title || askText(b.browser.waiting[0]!), why: "Your browser task is waiting", mark: "browser" });
  for (const f of followUps(store)) {
    const paused = store.tasks.get(f.task_id)?.paused_at;
    rows.set(cardKey.followUp(f), { title: f.title || "Untitled", project: projectOfTask(store, f.task_id), why: f.person && paused ? `No reply from ${f.person} since ${dayAt(store, paused)}` : `From ${f.agent?.name ?? "AI"}`, mark: "agent" });
  }
  for (const p of samePairs(store)) rows.set(p.key, p);
  for (const s of stuckTasks(store)) {
    const why = s.due_on ? `${s.due_on < today ? "Overdue since" : "Due"} ${fmtDay(s.due_on, today)}` : s.reason === "moved" ? `Moved ${s.moves} times` : `Stuck since ${dayAt(store, s.flagged_at)}`;
    rows.set(cardKey.stuck(s), { title: s.title || "Untitled", project: projectOfTask(store, s.task_id), why, mark: "agent" });
  }
  for (const w of workflowsToStart(store)) rows.set(laterKey.start(w), { title: `Run ${w.workflow_name}`, why: askedOn(store, w), mark: "workflow" });
  for (const o of offersOf(store)) rows.set(laterKey.offer(o), { title: o.text, why: `From ${o.extensionName}`, mark: "extension" });
  const people = host?.peopleProposals(today) ?? [];
  if (people.length) rows.set(PEOPLE, { title: "Add to People", why: people[0].question ? `From “${people[0].question}”` : "From your answer", mark: "people" });
  const chat = store.captureChat;
  for (const f of chat.found) rows.set(laterKey.found(f), { title: f.title, why: "From your journal", mark: "journal" });
  for (const f of chat.toFile) rows.set(laterKey.file(f), { title: `File “${f.filed?.title ?? filingTitle(store, f.block)}”`, project: f.block.kind === "project" ? projectName(store, f.block.destination_id) : undefined, why: "From your journal", mark: "journal" });
  for (const a of asksToAnswer(store)) rows.set(laterKey.ask(a), { title: a.label, why: `From ${noteName(store, a.pageId)}`, mark: "note" });
  return rows;
}

export const heldKey = (set: AiAction[]) => `held:${cardKey.changes(set)}`;

// What only needs knowing, by agent or workflow: the sets the Reviewer held
// back from it, and its workflows paused or stopped at the AI limit.
export interface AgentStatus { agent: AgentRef; held: AiAction[][]; paused: PausedWorkflow[]; capped: PausedWorkflow[] }
export function agentStatus(store: Store): AgentStatus[] {
  const all = new Map<string, AgentStatus>();
  const of = (agent: AgentRef) => all.get(agent.id) ?? all.set(agent.id, { agent, held: [], paused: [], capped: [] }).get(agent.id)!;
  for (const set of heldSets(store)) of(ownerOf(set[0]) ?? { id: "", name: "AI" }).held.push(set);
  for (const w of pausedWorkflows(store)) of(w.agent ?? workflowRef(w.workflow_name)).paused.push(w);
  for (const w of cappedWorkflows(store)) of(w.agent ?? workflowRef(w.workflow_name)).capped.push(w);
  return [...all.values()];
}
