// What waits for the person: the count Today's Needs you tab, the sidebar,
// the Needs you widget and the phone's bottom bar show. It is read from what
// this device already holds, so it shows with no request.
import { createSignal } from "solid-js";
import type { Store } from "./store";
import type { AiAction, AiRun, FollowUp, StuckTask } from "./types";
import { followUps, stuckTasks } from "./task_agents";
import { hostFor } from "./extensions/hosts";
import { dayOf } from "./zone";
import { askLater } from "./ask_later";

// Proposed changes, one set per run; an MCP client's change is a set alone.
// A Suggest agent's show only where they apply, as change marks. Sets the
// Reviewer held back are left out (`heldSets`), except a merged one, which
// joins the set it was merged into.
export function proposalSets(store: Store): AiAction[][] {
  const sets = new Map<string, AiAction[]>();
  for (const action of store.ai.proposals) {
    // A tuning proposal has no note to show in, so it always asks.
    if (action.agent?.tier === "suggest" && action.tool !== "workflows_tune") continue;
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
    if (!action.review?.held || mergedInto(action) || action.agent?.tier === "suggest") continue;
    const key = action.run_id ?? action.id;
    sets.set(key, [...(sets.get(key) ?? []), action]);
  }
  return [...sets.values()];
}

// Sets grouped by the agent that proposed them, in the order each agent
// first shows; sets of no agent (the AI, MCP clients, plain workflows)
// come first, under no heading. Each group carries the sets the Reviewer
// held back from it.
// The Stuck detector's tasks and Waiting-on's follow-ups (`task_agents.ts`)
// join their agent's group.
export interface AgentGroup { agent: { id: string; name: string } | null; sets: AiAction[][]; held: AiAction[][]; stuck: StuckTask[]; followUps: FollowUp[] }
export function agentGroups(sets: AiAction[][], held: AiAction[][], stuck: StuckTask[] = [], followUps: FollowUp[] = []): AgentGroup[] {
  const groups = new Map<string, AgentGroup>();
  const empty = (agent: AgentGroup["agent"]): AgentGroup => ({ agent, sets: [], held: [], stuck: [], followUps: [] });
  const none = empty(null);
  const of = (agent: { id: string; name: string } | null | undefined) => {
    if (!agent) return none;
    let group = groups.get(agent.id);
    if (!group) groups.set(agent.id, (group = empty({ id: agent.id, name: agent.name })));
    return group;
  };
  for (const item of stuck) of(item.agent).stuck.push(item);
  for (const item of followUps) of(item.agent).followUps.push(item);
  for (const set of sets) of(set[0]?.agent).sets.push(set);
  for (const set of held) of(set[0]?.agent).held.push(set);
  return [...(none.sets.length || none.stuck.length || none.followUps.length ? [none] : []), ...groups.values()];
}

// Undoes the Reviewer's hold on a set, which then waits in Needs you again.
export async function putBack(store: Store, set: AiAction[]) {
  const receipt = set[0]?.review?.receipt_id;
  if (!receipt) return;
  await store.api.undoAiAction(receipt);
  for (const { review: _, ...action } of set) store.ai.actions.set(action.id, action);
  store.changed();
}

// Questions the AI asked in a thread on this device that nobody answered.
export function openQuestions(store: Store): AiRun[] {
  return store.ai.threads.flatMap((thread) => {
    const last = thread.runs[thread.runs.length - 1];
    return last && !thread.busy && last.status === "done" && last.question ? [last] : [];
  });
}

// A question a workflow or agent run asked, which no thread on this device
// holds; from `GET /needs`.
export interface RemoteQuestion { id: string; at: string; workflow_name: string | null; question: { text: string; options: string[] }; conversation_id: string }

// A workflow the server paused after 3 failed runs in a row, with its last
// run's error; `id` is the workflow's.
export interface PausedWorkflow { id: string; at: string; workflow_name: string; error: string | null }

// With the store generation they were fetched in, so another workspace's
// questions never show.
const [remote, setRemote] = createSignal<{ generation: number; items: RemoteQuestion[]; paused: PausedWorkflow[] }>({ generation: -1, items: [], paused: [] });

export function pausedWorkflows(store: Store): PausedWorkflow[] {
  const { generation, paused } = remote();
  return store.stale(generation) ? [] : paused;
}

export function dropPaused(id: string) {
  setRemote((all) => ({ ...all, paused: all.paused.filter((w) => w.id !== id) }));
}

export function remoteQuestions(store: Store): RemoteQuestion[] {
  const { generation, items } = remote();
  if (store.stale(generation)) return [];
  const local = new Set(store.ai.threads.flatMap((t) => t.runs.map((r) => r.id)));
  return items.filter((q) => !local.has(q.id));
}

// Fetched when Today shows and after an answer; a failure keeps the last.
export async function refreshNeeds(store: Store) {
  const generation = store.generation;
  try {
    const page = await store.api.get<{ items: ({ kind: "question" } & RemoteQuestion | { kind: "paused" } & PausedWorkflow | { kind: "changes" })[] }>("/needs", { limit: "50" });
    if (store.stale(generation)) return;
    setRemote({
      generation,
      items: page.items.filter((i): i is { kind: "question" } & RemoteQuestion => i.kind === "question"),
      paused: page.items.filter((i): i is { kind: "paused" } & PausedWorkflow => i.kind === "paused")
    });
  } catch {
    // Offline or a scoped session: the count leaves these out.
  }
}

export function dropRemoteQuestion(id: string) {
  setRemote((all) => ({ ...all, items: all.items.filter((q) => q.id !== id) }));
}

export function todayOf(store: Store) {
  return store.today?.date || dayOf(new Date(), store.timezone);
}

// One per card Needs you shows: the people an answer named share one card.
export function needsCount(store: Store): number {
  const host = hostFor(store);
  const today = todayOf(store);
  const chat = store.captureChat;
  return proposalSets(store).length
    + openQuestions(store).length
    + remoteQuestions(store).length
    + pausedWorkflows(store).length
    + (host?.trayRows(today).length ?? 0)
    + (host?.peopleProposals(today).length ? 1 : 0)
    + chat.found.filter((f) => !f.added).length
    + chat.toFile.filter((f) => !f.filed).length
    + askLater(store).length
    + stuckTasks(store).length
    + followUps(store).length;
}

// Which of Today's tabs shows: links to Needs you set it before going to Today.
export const [todayTab, setTodayTab] = createSignal<"timeline" | "needs">("timeline");

// The extension question Today's box is answering, picked in Needs you.
export const [trayAnswering, setTrayAnswering] = createSignal<{ extensionId: string; id: string } | null>(null);

// "99+" past 99; empty at 0, which shows nothing.
export function countLabel(n: number) {
  return n > 99 ? "99+" : n ? String(n) : "";
}
