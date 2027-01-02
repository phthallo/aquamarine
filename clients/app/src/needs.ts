// What waits for the person: the count Today's Needs you tab, the sidebar,
// the Needs you widget and the phone's bottom bar show. It is read from what
// this device already holds, so it shows with no request.
import { createSignal, untrack } from "solid-js";
import { ApiError } from "./api";
import type { Store } from "./store";
import type { TrayAnswer } from "./screens/today_tray";
import type { TrayOffer } from "./extensions/host";
import type { Finished, Question } from "./channels";
import type { AccessCard } from "./access_words";
import type { AiAction, AiRun, BrowserTask, LeftOffItem, MomentCard, RunFailure, Task } from "./types";
import { followUps, refreshAgentCards, stuckTasks } from "./task_agents";
import { hostFor } from "./extensions/hosts";
import { eventTimes } from "./event_times";
import { isClosed } from "./task_status";
import { askLater, type AskLater } from "./ask_later";
import { laterDismissed } from "./later_dismissed";
import { asksInNeeds, asksItself, asMoment, awake, cardKey, laterKey, mergedInto, putOff, setKey, takeBack, todayOf } from "./needs_keys";

// Proposed changes, one set per run; an MCP client's change is a set alone,
// except those over its limit, which are one set.
// A Suggest workflow's show only where they apply, as change marks. Sets the
// Reviewer held back are left out (`heldSets`), except a merged one, which
// joins the set it was merged into.
export function proposalSets(store: Store, hidden = laterDismissed()): AiAction[][] {
  const sets = new Map<string, AiAction[]>();
  // A set's first change says whose it is, so those merged into it go last.
  const proposals = store.ai.proposals.concat(store.ai.toServices).sort((a, b) => Number(!!mergedInto(a)) - Number(!!mergedInto(b)));
  for (const action of proposals) {
    if (hidden.has(action.id)) continue;
    // A message to another person is always a card of its own.
    if (action.reply) {
      if (!shownReplies().some((r) => r.id === action.id) && !closedWith(store, action.reply.task_id)) sets.set(action.id, [action]);
      continue;
    }
    if (!asksInNeeds(store, action)) continue;
    const key = setKey(action);
    sets.set(key, [...(sets.get(key) ?? []), action]);
  }
  return [...sets].filter(([key]) => awake(store, `changes:${key}`)).map(([, set]) => (set[0].burst_id ? set.sort(oldestFirst) : set));
}

// The sets with one of these changes that have a card in Needs you, the newest
// first. One whose dismiss can still be undone counts, as the Undo is there.
export function cardSets(store: Store, of: (action: AiAction) => boolean): AiAction[][] {
  const at = (set: AiAction[]) => set.map((a) => a.created_at).sort().at(-1)!;
  return proposalSets(store, new Set()).filter((set) => set.some(of)).sort((a, b) => at(b).localeCompare(at(a)));
}

// Those of a run, whose own list can be newer than what this device holds.
export const runSets = (store: Store, run: Pick<AiRun, "actions">) =>
  cardSets(store, (a) => run.actions.some((given) => given.id === a.id && given.status === "proposed"));

// The replies that a task's card shows, which Needs you then leaves out. Of two
// cards with the same one, the later has it.
export const [shownReplies, setShownReplies] = createSignal<{ id: string }[]>([]);

// Whether a reply's task was closed or deleted here: its reply goes with it.
export function closedWith(store: Store, id: string | null | undefined) {
  const task = id && store.knownTask(id);
  return !!id && (task ? isClosed(task) : store.heldBack(id));
}

// The waiting reply that a task's card shows.
export const replyOf = (store: Store, task: Task) =>
  store.ai.toServices.find((a) => a.reply?.task_id === task.id && !isClosed(task) && store.mine(task) && !laterDismissed().has(a.id));

// `store.ai` puts those that a sync brings first, which would move the rows
// of a card that is being read.
const oldestFirst = (a: AiAction, b: AiAction) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);

// Sets the Reviewer held back, one per run, shown when the member asks.
export function heldSets(store: Store): AiAction[][] {
  const sets = new Map<string, AiAction[]>();
  for (const action of store.ai.proposals.concat(store.ai.toServices)) {
    if (!action.review?.held || mergedInto(action) || action.suggest_only) continue;
    const key = action.run_id ?? action.id;
    sets.set(key, [...(sets.get(key) ?? []), action]);
  }
  return [...sets.values()];
}

// The agent whose run made a change, or for a workflow of no agent the
// workflow, keyed by its name.
export type AgentRef = { id: string; name: string; workflow?: boolean };
export const workflowRef = (name: string): AgentRef => ({ id: `workflow:${name}`, name, workflow: true });
export const ownerOf = (action: AiAction | undefined): AgentRef | null =>
  action?.agent ?? (action?.workflow_name && !action.booking ? workflowRef(action.workflow_name) : null);

export { awake, cardKey, laterDismissed, laterKey, putOff, takeBack, todayOf };

// How many cards are put off. A set decided in the AI bar meanwhile is not.
export function putOffCount(store: Store) {
  const today = todayOf(store);
  const sets = new Set(store.ai.proposals.concat(store.ai.toServices).map((a) => cardKey.changes([a])));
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
// `channel_question`: an outside agent asked it in a channel (channels.ts),
// `workflow_name` is the agent's name, and there is no conversation.
// `moment`: the app asks it by itself (moments.ts), and there is none either.
export interface RemoteQuestion { id: string; at: string; workflow_name: string | null; capture?: boolean; question: { text: string; options: string[]; goal_id?: string | null; about?: AskedAbout; unsaved?: Unsaved | null }; conversation_id: string; channel_question?: Question; moment?: MomentCard; gone?: string }

// The record a question about the member is about, by its link, as others see
// it too when `shared`. `unsaved`: an answer there was no room for.
export interface AskedAbout { ref: string; title: string; shared: boolean }
export interface Unsaved { text: string; why: string; page: string | null }
// `undoes`: whether it can still be undone.
export interface Saved { text: string; undo: () => Promise<unknown>; undoes?: () => boolean }

// What is typed as the reply to a question, by the question's id, until the
// answer is saved. A card with words stays when its question goes,
// with the reason in `gone`. `owner`: the workspace and person it is of.
export const typedReplies = new Map<string, { owner: string | null; question: RemoteQuestion; text: string; why?: string }>();
export const replyOwner = (store: Store) => store.keptKey("replies");

// The plans that wait in a channel for this member's yes, or the finished work that
// does, as one card. `id` is the channel's row, `channel` its project or "general".
export interface ChannelNeed { kind: "channel_plans" | "channel_check"; id: string; at: string; channel: string; plans?: Question[]; checks?: Finished[] }

// What an outside agent asks more access for, or asks to delete.
export interface AccessNeed { id: string; at: string; access: AccessCard }

// A sheet with a part that is still open; `id` is the run's that it stands under.
export interface SheetNeed { id: string; at: string; title: string; questions: string[]; project_id?: string | null }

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
// questions never show. `drawn`: the moments that this device finds itself, where
// records are encrypted. `places`: the extensions' questions that may show,
// of those that ask by themselves (asks_here.ts). `capped`: workflows the member's monthly token or
// daily run limit stopped, shaped as paused ones, with the limit's message.
interface Remote { generation: number; items: RemoteQuestion[]; channels: ChannelNeed[]; access: AccessNeed[]; paused: PausedWorkflow[]; capped: PausedWorkflow[]; browser: BrowserNeed[]; toStart: ToStart[]; leftOff: LeftOffItem[]; sheets?: SheetNeed[]; drawn?: RemoteQuestion[]; places?: Set<string> }
const [remote, setRemote] = createSignal<Remote>({ generation: -1, items: [], channels: [], access: [], paused: [], capped: [], browser: [], toStart: [], leftOff: [] });

// An answer older than the one shown is dropped. One asked for before a
// change made here is still used, as a newer request may fail, with that
// change made to it again.
let asked = 0;
let shown = 0;
let runsOut: ReturnType<typeof setTimeout>;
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
  const { generation, items, drawn = [] } = remote();
  if (store.stale(generation)) return [];
  const local = new Set(store.ai.threads.flatMap((t) => t.runs.map((r) => r.id)));
  const listed = [...items, ...drawn].filter((q) => !local.has(q.id));
  // The conversation here still shows the question, or is getting its answer.
  const held = (id: string) => store.ai.threads.some((t) => t.runs.some((r) => r.id === id) && (t.busy || openQuestions(store).some((r) => r.id === id)));
  const kept = [...typedReplies.values()].filter((t) => t.owner === replyOwner(store) && !listed.some((q) => q.id === t.question.id) && !held(t.question.id))
    .map((t) => ({ ...t.question, gone: t.why ?? GONE }));
  return [...listed, ...kept].filter((q) => awake(store, laterKey.question(q.id)));
}

// The questions extensions ask, and those that went while the box answers them
// or has words for them, with the reason in `gone`.
export function offersOf(store: Store): (TrayOffer & { gone?: string })[] {
  const host = hostFor(store);
  if (!host) return [];
  const listed = host.trayRows(todayOf(store)).filter((o) => !asksItself(o) || remote().places?.has(laterKey.offer(o)));
  const typed = [...store.trayDrafts.get(store.keptKey("draft") ?? "")?.answers.values() ?? []];
  const left = ({ offer, words }: (typeof typed)[number]) => {
    if (listed.some((o) => laterKey.offer(o) === laterKey.offer(offer))) return false;
    const at = trayAnswering();
    return !!words[0]().trim() || (at?.extensionId === offer.extensionId && at.id === offer.id);
  };
  return [...listed, ...typed.filter(left).map((t) => ({ ...t.offer, gone: GONE }))];
}

// Browser tasks that wait for the member's approval or answer.
export function browserNeeds(store: Store): BrowserNeed[] {
  const { generation, browser } = remote();
  return store.stale(generation) ? [] : browser.filter((b) => awake(store, cardKey.browser(b)));
}

export function channelNeeds(store: Store): ChannelNeed[] {
  const { generation, channels } = remote();
  return store.stale(generation) ? [] : channels.filter((n) => awake(store, cardKey.channel(n)));
}

export function accessNeeds(store: Store): AccessNeed[] {
  const { generation, access } = remote();
  return store.stale(generation) ? [] : access.filter((n) => awake(store, cardKey.access(n)));
}

export function sheetNeeds(store: Store): SheetNeed[] {
  const { generation, sheets = [] } = remote();
  return store.stale(generation) ? [] : sheets.filter((s) => awake(store, cardKey.sheet(s)));
}

export function workCount(work: readonly { why: string | null }[]) {
  return `${work.length} ${work.some((w) => w.why === "stopped") ? "" : "finished "}${work.length === 1 ? "task" : "tasks"}`;
}

// What agents wait for the member to do: a question to answer, else the plans and
// the finished work to decide.
export function waitsText(asked: Question | undefined, plans: readonly Question[], work: readonly Finished[]) {
  const text = asked ? `“${asked.text}”` : [plans.length && (plans.length > 1 ? `Approve ${plans.length} plans` : "Approve a plan"), work.length && workCount(work)].filter(Boolean).join(", ");
  return text && `Waits for you: ${text}`;
}

// The same for one task, with the agent, also when the member put the card off.
export function waitsOnTask(store: Store, task: string) {
  const { generation, items, channels } = remote();
  if (store.stale(generation)) return undefined;
  const asked = items.flatMap((q) => q.channel_question ?? []).filter((q) => q.task?.id === task)[0];
  const plans = channels.flatMap((n) => n.plans ?? []).filter((q) => q.task?.id === task), work = channels.flatMap((n) => n.checks ?? []).filter((w) => w.task_id === task);
  const agent = (asked ?? plans[0] ?? work[0])?.agent;
  return agent ? { agent, text: waitsText(asked, plans, work) } : undefined;
}

// Fetched when Today shows and after an answer; a failure keeps the last.
export async function refreshNeeds(store: Store) {
  const generation = store.generation;
  const mine = ++asked;
  try {
    type Page = { items: ({ kind: "question" | "channel_question" } & RemoteQuestion | { kind: "paused" | "capped" } & PausedWorkflow | { kind: "browser" } & BrowserNeed | { kind: "access" } & AccessNeed | { kind: "sheet" } & SheetNeed | ChannelNeed | { kind: "to_start" } & ToStart | { kind: "changes"; at: string } | { kind: "moment"; id: string; at: string; card: MomentCard })[]; left_off?: LeftOffItem[]; snoozed?: { key: string; back_on: string }[]; next?: string | null };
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
      ...(!store.stale(known.generation) && known),
      generation,
      leftOff: page.left_off ?? [],
      browser: older(known.browser, page.items.filter((i) => i.kind === "browser")),
      channels: older(known.channels, page.items.filter((i): i is ChannelNeed => i.kind === "channel_plans" || i.kind === "channel_check")),
      access: older(known.access, page.items.filter((i) => i.kind === "access")),
      sheets: older(known.sheets ?? [], page.items.filter((i) => i.kind === "sheet")),
      toStart: older(known.toStart, page.items.filter((i) => i.kind === "to_start")),
      items: older(known.items, page.items.flatMap((i) => (i.kind === "moment" ? asMoment(i.id, i.at, i.card) : i.kind === "question" || i.kind === "channel_question" ? i : []))),
      paused: older(known.paused, page.items.filter((i): i is { kind: "paused" } & PausedWorkflow => i.kind === "paused")),
      capped: older(known.capped, page.items.filter((i): i is { kind: "capped" } & PausedWorkflow => i.kind === "capped"))
    }));
    // Asked again as the oldest question or plan runs out. This device's clock can be
    // ahead of the server's, or so far behind that a timer can't hold the wait.
    const { items, channels, access, sheets = [] } = remote();
    const oldest = [...items, ...access, ...sheets, ...channels.flatMap((n) => n.plans ?? [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
    clearTimeout(runsOut);
    if (oldest) runsOut = setTimeout(() => void refreshNeeds(store), Math.min(Math.max(Date.parse(oldest.at) + 7 * 864e5 - Date.now(), 6e4), 6048e5));
    if (page.snoozed) store.takeSnoozed(page.snoozed);
    void import("./same_person").then((m) => m.look(store)).catch(() => {});
    void import("./asks_here").then((m) => m.askHere(store, change)).catch(() => {});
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

// The suggestions kept to answer later.
export const asksToAnswer = (store: Store): AskLater[] => askLater(store).filter((a) => awake(store, laterKey.ask(a)));

export const PEOPLE = "people";

// Where a card stands in the one order that every place shows. `late`: the
// change sets of one agent or workflow after its first three, which let
// everybody else's cards go first.
const RANK = { booking: 0, run: 1, reply: 2, message: 3, stuck: 4, ask: 5, rest: 6, late: 7 } as const;
export interface RankedCard { key: string; rank: number }
const EACH = 3;

// Whether the message answers one that somebody sent: a mail draft always
// does, and one in Slack names the thread it goes to.
export const answersMessage = (action: AiAction) => !!action.reply && (action.reply.draft || !!action.arguments?.thread_ts);

// Pairs of records that may be one person, organisation, place or project
// (same_person.ts). One card asks about the first; the others wait their turn.
export interface SamePair { key: string; title: string; why: string; mark: "people" | "place" | "project" }
const [same, setSame] = createSignal<{ generation: number; pairs: SamePair[] }>({ generation: -1, pairs: [] });
export { setSame };
export const samePairs = (store: Store) => (store.stale(same().generation) ? [] : same().pairs);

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
  const questions = remoteQuestions(store);
  // Nobody started what these are about. The nearest day is first.
  const itself = (q: RemoteQuestion) => !!(q.moment || q.question.about || q.question.goal_id);
  const near = ({ moment, at }: RemoteQuestion) => (moment?.on ? Math.abs(Date.parse(moment.on) - Date.parse(today)) : Date.parse(at));
  const waits = [
    ...openQuestions(store).map((run) => ({ key: laterKey.question(run.id), at: Date.parse(run.created_at) })),
    ...questions.filter((q) => !itself(q)).map((q) => ({ key: laterKey.question(q.id), at: Date.parse(q.at) })),
    ...browserNeeds(store).map((b) => ({ key: cardKey.browser(b), at: Date.parse(b.at) })),
    ...channelNeeds(store).map((n) => ({ key: cardKey.channel(n), at: Date.parse(n.at) })),
    ...accessNeeds(store).map((n) => ({ key: cardKey.access(n), at: Date.parse(n.at) })),
    ...sheetNeeds(store).map((s) => ({ key: cardKey.sheet(s), at: Date.parse(s.at) }))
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
    [RANK.ask, first(questions.filter(itself).map((q) => ({ key: laterKey.question(q.id), at: near(q) })))],
    [RANK.rest, [
      ...[...owners].flatMap(([owner, keys]) => (owner ? keys.slice(0, EACH) : keys)),
      ...workflowsToStart(store).sort((a, b) => b.at.localeCompare(a.at)).map(laterKey.start),
      ...offersOf(store).map(laterKey.offer),
      ...(host?.peopleProposals(today).length ? [PEOPLE] : []),
      ...chat.found.filter((f) => !f.added).map(laterKey.found),
      ...chat.toFile.filter((f) => !f.filed).map(laterKey.file),
      ...asksToAnswer(store).map(laterKey.ask),
      ...samePairs(store).slice(0, 1).map((p) => p.key)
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

// The card, by its key, that Needs you opens once it has it. Set before going
// to Today. A second press for the same card asks again.
export const [cardToShow, setCardToShow] = createSignal<string | null>(null, { equals: false });
export function showCard(key: string) {
  setCardToShow(key);
  openNeeds();
}

// How long a press waits for the server, which knows what was decided on
// another device. After that it goes by what this one holds.
const PRESS_MS = 1000;

// Opens the newest of the sets that `find` answers as its card, or `other` when
// it was answered meanwhile. `go` goes to Today.
export async function openSet(store: Store, find: () => AiAction[][], go: () => void, other: (run?: string) => void) {
  const { generation } = store;
  const run = find()[0]?.[0]?.run_id;
  if (!store.offline) await Promise.race([store.ai.loadProposals(true), new Promise((done) => setTimeout(done, PRESS_MS))]);
  if (store.stale(generation)) return;
  const [set] = find();
  if (!set) return other(run ?? undefined);
  setCardToShow(cardKey.changes(set));
  setTodayTab("needs");
  go();
}

// The question Today's box is answering: an extension's, or with `answer` one
// the AI asked (question_reply.tsx).
export const [trayAnswering, setTrayAnswering] = createSignal<{ extensionId: string; id: string; answer?: (store: Store) => TrayAnswer | null } | null>(null);

// A Needs you on screen. `decided` is asked for as the card is pressed or its
// answer sent, and called once that is done, when another card may show.
export type Decided = (text: string, undo?: () => Promise<unknown>, undoes?: () => boolean) => void;
interface List { shown: () => boolean; decided: (key: string) => Decided }
export const lists = new Set<List>();
export const listShown = () => [...lists].find((l) => l.shown());

// A title can hold a record's name in quotes.
export const quoteTitle = (title: string) => `“${title.replaceAll("“", "‘").replaceAll("”", "’")}”`;

// "99+" past 99; empty at 0, which shows nothing.
export function countLabel(n: number) {
  return n > 99 ? "99+" : n ? String(n) : "";
}
