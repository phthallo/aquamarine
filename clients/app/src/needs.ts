// What waits for the person: the count Today's Needs you tab, the sidebar,
// the Needs you widget and the phone's bottom bar show. It is read from what
// this device already holds, so it shows with no request.
import { createSignal, untrack } from "solid-js";
import { ApiError, Superseded } from "./api";
import type { Store } from "./store";
import type { TrayAnswer } from "./screens/today_tray";
import type { AiAction, AiRun, BrowserTask, FollowUp, LeftOffItem, RunFailure, StuckTask } from "./types";
import { followUps, refreshAgentCards, stuckTasks } from "./task_agents";
import { hostFor } from "./extensions/hosts";
import { eventTimes } from "./event_times";
import { shiftDay } from "./recurrence";
import { dayOf } from "./zone";
import { askKey, askLater, type AskLater } from "./ask_later";
import { hideUntilSent, laterDismissed } from "./ai_session";

// Proposed changes, one set per run; an MCP client's change is a set alone,
// except those over its limit, which are one set.
// A Suggest workflow's show only where they apply, as change marks. Sets the
// Reviewer held back are left out (`heldSets`), except a merged one, which
// joins the set it was merged into.
export function proposalSets(store: Store): AiAction[][] {
  const sets = new Map<string, AiAction[]>();
  const hidden = laterDismissed();
  // A set's first change says whose it is, so those merged into it go last.
  const proposals = store.ai.proposals.sort((a, b) => Number(!!mergedInto(a)) - Number(!!mergedInto(b)));
  for (const action of [...store.ai.replies, ...proposals]) {
    if (hidden.has(action.id)) continue;
    // A message to another person is always a card of its own.
    if (action.reply) { sets.set(action.id, [action]); continue; }
    // A tuning proposal has no note to show in, so it always asks.
    if (action.suggest_only && action.tool !== "workflows_tune") continue;
    if (action.review?.held && !mergedInto(action)) continue;
    const key = setKey(action);
    sets.set(key, [...(sets.get(key) ?? []), action]);
  }
  return [...sets].filter(([key]) => awake(store, `changes:${key}`)).map(([, set]) => (set[0].burst_id ? set.sort(oldestFirst) : set));
}

// The run whose card shows this held change; null when its set stands alone.
function mergedInto(action: AiAction): string | null {
  return action.review?.held && action.review.kind === "merged" ? action.review.merged_into : null;
}

// `store.ai` puts those that a sync brings first, which would move the rows
// of a card that is being read.
const oldestFirst = (a: AiAction, b: AiAction) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);

const setKey = (action: AiAction) => mergedInto(action) ?? action.run_id ?? action.burst_id ?? action.id;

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
export const ownerOf = (action: AiAction | undefined): AgentRef | null =>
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

// `order`: ids of groups already on the page, which keep their places; the
// others follow, and the group under no heading stays first.
export function inOrder(groups: AgentGroup[], order: string[]): AgentGroup[] {
  const at = (g: AgentGroup) => (!g.agent ? -1 : order.includes(g.agent.id) ? order.indexOf(g.agent.id) : order.length);
  return [...groups].sort((a, b) => at(a) - at(b));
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

// One key for each card, which the run (screens/needs_run.tsx) and Tomorrow go
// by. Those that the server knows are a kind and an id.
export const cardKey = {
  ...laterKey,
  changes: ([first]: AiAction[]) => `changes:${first.reply ? first.id : setKey(first)}`,
  stuck: (s: StuckTask) => `stuck:${s.task_id}`,
  followUp: (f: FollowUp) => `follow_up:${f.id}`,
  browser: (b: { id: string }) => `browser:${b.id}`
};

// The key Tomorrow is stored under. A suggestion's own key has its title,
// which stays on this device.
function snoozeKey(key: string) {
  if (!key.startsWith("ask:")) return key;
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193);
  return `ask:${(h >>> 0).toString(16).padStart(8, "0")}`;
}

// Whether the card has not been put off to a later day.
export const awake = (store: Store, key: string) => !((store.snoozed[snoozeKey(key)] ?? "") > todayOf(store));
export const putOff = (store: Store, key: string) => store.snooze(snoozeKey(key), shiftDay(todayOf(store), 1));
export const takeBack = (store: Store, key: string) => store.snooze(snoozeKey(key), null);

// How many cards are put off. A set decided in the AI bar meanwhile is not.
export function putOffCount(store: Store) {
  const today = todayOf(store);
  const sets = new Set(store.ai.proposals.concat(store.ai.replies).map((a) => cardKey.changes([a])));
  return Object.entries(store.snoozed).filter(([key, day]) => day > today && (!key.startsWith("changes:") || sets.has(key))).length;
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
    return last && !thread.busy && last.status === "done" && last.question && !last.question.dismissed && awake(store, laterKey.question(last.id)) ? [last] : [];
  });
}

// A question a workflow or agent run asked, which no thread on this device
// holds; from `GET /needs`. `capture`: the capture box's run asked it.
export interface RemoteQuestion { id: string; at: string; workflow_name: string | null; capture?: boolean; question: { text: string; options: string[]; goal_id?: string | null; about?: AskedAbout; unsaved?: Unsaved | null }; conversation_id: string; gone?: string }

// The record a question about the member is about, by its link, as others see
// it too when `shared`. `unsaved`: an answer there was no room for.
export interface AskedAbout { ref: string; title: string; shared: boolean }
export interface Unsaved { text: string; why: string; page: string | null }
export interface Saved { text: string; undo: () => Promise<unknown> }

// What is typed as the reply to a question, by the question's id, until the
// answer is saved. A card with words stays when its question goes,
// with the reason in `gone`. `owner`: the workspace and person it is of.
export const typedReplies = new Map<string, { owner: string | null; question: RemoteQuestion; text: string; why?: string }>();
export const replyOwner = (store: Store) => store.keptKey("replies");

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
export function change(make: (all: Remote) => Remote) {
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
  return store.stale(generation) ? [] : toStart.filter((w) => awake(store, laterKey.start(w)));
}

// What AI runs chose not to propose. It waits for nothing, so it is not in
// the count. The server can't compare a sealed title with what the member
// has, so that is done here, without subtasks, as the server does it.
export function leftOffItems(store: Store): LeftOffItem[] {
  const { generation, leftOff } = remote();
  if (store.stale(generation)) return [];
  const key = (title: unknown) => String(title ?? "").trim().toLowerCase();
  const had = new Set([
    ...[...store.tasks.values()].filter((t) => !t.parent_id && t.status !== "done" && t.status !== "wont_do").map((t) => key(t.title)),
    ...store.ai.proposals.filter((a) => a.tool === "tasks_create" || a.tool === "events_create").map((a) => key(a.arguments?.title))
  ]);
  return leftOff.filter((item) => item.data && !had.has(key(item.data.title)));
}

export const TITLE_OPEN = "You already have an open task with this title.";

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
    if (e.data?.code === "title_open") throw new Error(TITLE_OPEN);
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
  // Still here when the refresh failed.
  if (action.result?.id && store.tasks.delete(action.result.id)) store.changed();
  change((all) => ({ ...all, leftOff: [...all.leftOff.filter((i) => i.id !== item.id), item] }));
  void refreshNeeds(store);
}

export function dropToStart(id: string) {
  change((all) => ({ ...all, toStart: all.toStart.filter((w) => w.id !== id) }));
}

export function dropPaused(id: string) {
  change((all) => ({ ...all, paused: all.paused.filter((w) => w.id !== id) }));
}

// Whether the list was read in this workspace.
export const questionsRead = (store: Store) => !store.stale(remote().generation);
export const GONE = "This question no longer waits for an answer.";

export function remoteQuestions(store: Store): RemoteQuestion[] {
  const { generation, items } = remote();
  if (store.stale(generation)) return [];
  const local = new Set(store.ai.threads.flatMap((t) => t.runs.map((r) => r.id)));
  const listed = items.filter((q) => !local.has(q.id));
  // The conversation here still shows the question, or is getting its answer.
  const held = (id: string) => store.ai.threads.some((t) => t.runs.some((r) => r.id === id) && (t.busy || openQuestions(store).some((r) => r.id === id)));
  const kept = [...typedReplies.values()].filter((t) => t.owner === replyOwner(store) && !listed.some((q) => q.id === t.question.id) && !held(t.question.id))
    .map((t) => ({ ...t.question, gone: t.why ?? GONE }));
  return [...listed, ...kept].filter((q) => awake(store, laterKey.question(q.id)));
}

// Browser tasks that wait for the member's approval or answer.
export function browserNeeds(store: Store): BrowserNeed[] {
  const { generation, browser } = remote();
  return store.stale(generation) ? [] : browser.filter((b) => awake(store, cardKey.browser(b)));
}

// Fetched when Today shows and after an answer; a failure keeps the last.
export async function refreshNeeds(store: Store) {
  const generation = store.generation;
  const mine = ++asked;
  try {
    type Page = { items: ({ kind: "question" } & RemoteQuestion | { kind: "paused" | "capped" } & PausedWorkflow | { kind: "browser" } & BrowserNeed | { kind: "to_start" } & ToStart | { kind: "changes"; at: string })[]; left_off?: LeftOffItem[]; snoozed?: { key: string; back_on: string }[]; next?: string | null };
    const page = await store.api.get<Page>("/needs", { limit: "50" });
    // The server lists the newest first, and the longest waiting is on top here.
    let whole = true;
    try {
      for (let after = page.next; after && !store.stale(generation);) {
        const more = await store.api.get<Page>("/needs", { limit: "50", after });
        page.items.push(...more.items);
        after = more.next;
      }
    } catch { whole = false; }
    if (store.stale(generation) || mine < shown) return;
    // When a later page fails, what was known of the older ones stays.
    const known = untrack(remote), last = Date.parse(page.items.at(-1)?.at ?? "");
    const older = <T extends { id: string; at: string }>(was: T[], now: T[]) =>
      whole || store.stale(known.generation) ? now : [...now, ...was.filter((i) => Date.parse(i.at) <= last && !now.some((n) => n.id === i.id))];
    shown = mine;
    changes = changes.filter((c) => c.asked >= mine);
    setRemote(changes.reduce<Remote>((all, c) => c.make(all), {
      generation,
      leftOff: page.left_off ?? [],
      browser: older(known.browser, page.items.filter((i) => i.kind === "browser")),
      toStart: older(known.toStart, page.items.filter((i) => i.kind === "to_start")),
      items: older(known.items, page.items.filter((i) => i.kind === "question")),
      paused: older(known.paused, page.items.filter((i): i is { kind: "paused" } & PausedWorkflow => i.kind === "paused")),
      capped: older(known.capped, page.items.filter((i): i is { kind: "capped" } & PausedWorkflow => i.kind === "capped"))
    }));
    if (page.snoozed) store.takeSnoozed(page.snoozed);
    void store.captureChat.takeAnswers(new Set(remote().items.map((q) => q.id)));
  } catch {
    // Offline or a scoped session: the count leaves these out.
  }
}

export function refreshWaiting(store: Store) {
  refreshAgentCards(store);
  return refreshNeeds(store);
}

export function dropRemoteQuestion(id: string) {
  typedReplies.delete(id);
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
  const chat = store.captureChat;
  const runs = [...store.ai.threads.flatMap((t) => t.runs), ...[...chat.restored, ...chat.messages].map((m) => m.run)];
  for (const run of runs) if (run?.id === id && run.question) run.question.dismissed = true;
  dropRemoteQuestion(id);
  store.changed();
  store.workWatch?.changed();
}

export function todayOf(store: Store) {
  return store.today?.date || dayOf(new Date(), store.timezone);
}

// The suggestions kept to answer later.
export const asksToAnswer = (store: Store): AskLater[] => askLater(store).filter((a) => awake(store, laterKey.ask(a)));

export const PEOPLE = "people";

// Where a card stands in the one order that every place shows. `late`: the
// change sets of one agent or workflow after its first three, which let
// everybody else's cards go first.
export const RANK = { booking: 0, run: 1, reply: 2, message: 3, stuck: 4, rest: 5, late: 6 } as const;
export interface RankedCard { key: string; rank: number }
const EACH = 3;

// Whether the message answers one that somebody sent: a mail draft always
// does, and one in Slack names the thread it goes to.
export const answersMessage = (action: AiAction) => !!action.reply && (action.reply.draft || !!action.arguments?.thread_ts);

// The cards that wait, first the one to answer first. The people an answer
// named share one card.
export function rankedCards(store: Store): RankedCard[] {
  const host = hostFor(store);
  const today = todayOf(store);
  const chat = store.captureChat;
  const hidden = laterDismissed();
  const sets = proposalSets(store);
  const messages = sets.filter(([a]) => a.reply);
  const bookings = sets.filter(([a]) => a.booking).map((set) => ({ key: cardKey.changes(set), at: eventTimes(store, set[0]).end?.getTime() ?? Infinity }));
  const waits = [
    ...openQuestions(store).map((run) => ({ key: laterKey.question(run.id), at: Date.parse(run.created_at) })),
    ...remoteQuestions(store).map((q) => ({ key: laterKey.question(q.id), at: Date.parse(q.at) })),
    ...browserNeeds(store).map((b) => ({ key: cardKey.browser(b), at: Date.parse(b.at) }))
  ];
  const first = (list: { key: string; at: number }[]) => list.sort((a, b) => (a.at === b.at ? 0 : a.at - b.at)).map((c) => c.key);
  // The assistant's own and those of MCP clients, then each agent's and
  // workflow's together, in the order of its first.
  const owners = new Map<string | undefined, string[]>([[undefined, []]]);
  for (const set of sets) {
    if (set[0].reply || set[0].booking) continue;
    const owner = ownerOf(set[0])?.id;
    owners.set(owner, [...(owners.get(owner) ?? []), cardKey.changes(set)]);
  }
  const late = [...owners].flatMap(([owner, keys]) => (owner ? keys.slice(EACH) : []));
  const ranks: [number, string[]][] = [
    [RANK.booking, first(bookings)],
    [RANK.run, first(waits)],
    [RANK.reply, messages.filter(([a]) => answersMessage(a)).map(cardKey.changes)],
    [RANK.message, [...messages.filter(([a]) => !answersMessage(a)).map(cardKey.changes), ...followUps(store).map(cardKey.followUp)]],
    [RANK.stuck, [...stuckTasks(store)].sort((a, b) => (a.due_on ?? "9999").localeCompare(b.due_on ?? "9999")).map(cardKey.stuck)],
    [RANK.rest, [
      ...[...owners].flatMap(([owner, keys]) => (owner ? keys.slice(0, EACH) : keys)),
      ...workflowsToStart(store).sort((a, b) => b.at.localeCompare(a.at)).map(laterKey.start),
      ...(host?.trayRows(today).map(laterKey.offer) ?? []),
      ...(host?.peopleProposals(today).length ? [PEOPLE] : []),
      ...chat.found.filter((f) => !f.added).map(laterKey.found),
      ...chat.toFile.filter((f) => !f.filed).map(laterKey.file),
      ...asksToAnswer(store).map(laterKey.ask)
    ]],
    [RANK.late, late]
  ];
  return ranks.flatMap(([rank, keys]) => keys.filter((key) => !hidden.has(key)).map((key) => ({ key, rank })));
}

export const waitingCards = (store: Store): string[] => rankedCards(store).map((c) => c.key);

// The cards, and the workflows paused or stopped at an AI limit.
export const needsCount = (store: Store): number => waitingCards(store).length + pausedWorkflows(store).length + cappedWorkflows(store).length;

// Which of Today's tabs shows: links to Needs you set it before going to Today.
export const [todayTab, setTodayTab] = createSignal<"timeline" | "needs">("timeline");
export function openNeeds() {
  setTodayTab("needs");
  location.hash = "#/today";
}

// The run whose question Needs you scrolls to and focuses, once, when its
// card shows. Set before going to Today.
export const [questionToShow, setQuestionToShow] = createSignal<string | null>(null);

// The question Today's box is answering, picked in Needs you: an extension's,
// or with `answer` one the AI asked (question_reply.tsx).
export const [trayAnswering, setTrayAnswering] = createSignal<{ extensionId: string; id: string; answer?: (store: Store) => TrayAnswer | null } | null>(null);

// "99+" past 99; empty at 0, which shows nothing.
export function countLabel(n: number) {
  return n > 99 ? "99+" : n ? String(n) : "";
}
