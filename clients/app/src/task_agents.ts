// What the task agents (WP 7.5) leave in Needs you besides change sets: the
// Stuck detector's tasks (G22) from `GET /stuck_tasks` and Waiting-on's
// follow-ups (G24), fetched when Needs you opens and after each change made
// here.
import { createSignal } from "solid-js";
import type { Store } from "./store";
import type { FollowUp, StuckTask } from "./types";
import { attempt, deleteNote } from "./notify";
import { fetchAgents, type Agent } from "./agents";
import { hostFor } from "./extensions/hosts";
import { awake, cardKey } from "./needs_keys";

const [held, setHeld] = createSignal<{ store: Store; generation: number; items: StuckTask[] } | null>(null);

export function stuckTasks(store: Store): StuckTask[] {
  const h = held();
  return h && h.store === store && !store.stale(h.generation) ? h.items.filter((s) => awake(store, cardKey.stuck(s))) : [];
}

export async function refreshStuck(store: Store) {
  const generation = store.generation;
  try {
    const page: { stuck: StuckTask[] } = await store.api.send("GET", "/stuck_tasks", {});
    if (!store.stale(generation)) setHeld({ store, generation, items: page.stuck });
  } catch {
    // Offline or a scoped session: Needs you shows the rest.
  }
}

function hide(store: Store, item: StuckTask) {
  const h = held();
  if (h && h.store === store) setHeld({ ...h, items: h.items.filter((s) => s.task_id !== item.task_id) });
}

const path = (item: StuckTask, action: string) => `/stuck_tasks/${encodeURIComponent(item.task_id)}/${action}`;

export function keepStuck(store: Store, item: StuckTask) {
  return attempt(async () => {
    await store.api.send("POST", path(item, "keep"), {});
    hide(store, item);
  });
}

// The subtasks come back as a change set of the Stuck detector, which takes
// the card's place in its group.
export function splitStuck(store: Store, item: StuckTask) {
  return attempt(async () => {
    await store.api.send("POST", path(item, "split"), {});
    hide(store, item);
    await store.ai.loadProposals(true);
  });
}

export function dropStuck(store: Store, item: StuckTask) {
  hide(store, item);
  const handle = store.holdDelete("task", item.task_id);
  deleteNote(`Deleted ${item.title || "task"}`, {
    undo: () => { handle.undo(); void refreshStuck(store); },
    settled: handle.settled
  });
}

export function giveToAgent(store: Store, item: StuckTask, agent: Agent) {
  return attempt(async () => {
    await store.updateTask(item.task_id, { assignee_id: agent.id });
    await keepStuck(store, item);
  });
}

// The member's agents, for Give to agent; loaded when its menu opens.
export function agentsFor(store: Store): Promise<Agent[]> {
  return fetchAgents(store.api);
}

// Waiting-on's drafted follow-ups (G24) from `GET /follow_ups`. Nothing is
// sent from here: the member copies the text, sends it themselves, and Mark
// sent logs a message with the person in People.
const [drafts, setDrafts] = createSignal<{ store: Store; generation: number; items: FollowUp[] } | null>(null);

export function followUps(store: Store): FollowUp[] {
  const d = drafts();
  return d && d.store === store && !store.stale(d.generation) ? d.items.filter((f) => awake(store, cardKey.followUp(f))) : [];
}

export async function refreshFollowUps(store: Store) {
  const generation = store.generation;
  try {
    const page: { follow_ups: FollowUp[] } = await store.api.send("GET", "/follow_ups", {});
    if (!store.stale(generation)) setDrafts({ store, generation, items: page.follow_ups });
  } catch {
    // Offline or a scoped session: Needs you shows the rest.
  }
}

// Both lists again, where a screen has asked for them.
export function refreshAgentCards(store: Store) {
  if (held()?.store === store) void refreshStuck(store);
  if (drafts()?.store === store) void refreshFollowUps(store);
}

export function markSent(store: Store, item: FollowUp, today: string) {
  return attempt(async () => {
    await store.api.send("POST", `/follow_ups/${encodeURIComponent(item.id)}/sent`, {});
    const d = drafts();
    if (d && d.store === store) setDrafts({ ...d, items: d.items.filter((f) => f.id !== item.id) });
    const person = item.person_ref.split("/")[1];
    await hostFor(store)?.createRecord("people", "interactions", { person_ids: [person], date: today, kind: "message", summary: item.title });
  });
}
