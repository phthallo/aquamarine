// What waits for the person: the count Today's Needs you tab, the sidebar,
// the Needs you widget and the phone's bottom bar show. It is read from what
// this device already holds, so it shows with no request.
import { createSignal } from "solid-js";
import type { Store } from "./store";
import type { AiAction, AiRun } from "./types";
import { hostFor } from "./extensions/hosts";
import { dayOf } from "./zone";

// Proposed changes, one set per run; an MCP client's change is a set alone.
export function proposalSets(store: Store): AiAction[][] {
  const sets = new Map<string, AiAction[]>();
  for (const action of store.ai.proposals) {
    const key = action.run_id ?? action.id;
    sets.set(key, [...(sets.get(key) ?? []), action]);
  }
  return [...sets.values()];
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
    + chat.toFile.filter((f) => !f.filed).length;
}

// Which of Today's tabs shows: links to Needs you set it before going to Today.
export const [todayTab, setTodayTab] = createSignal<"timeline" | "needs">("timeline");

// The extension question Today's box is answering, picked in Needs you.
export const [trayAnswering, setTrayAnswering] = createSignal<{ extensionId: string; id: string } | null>(null);

// "99+" past 99; empty at 0, which shows nothing.
export function countLabel(n: number) {
  return n > 99 ? "99+" : n ? String(n) : "";
}
