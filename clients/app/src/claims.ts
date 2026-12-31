// The tasks that agents have taken (`GET /channels/claims`), for the board and
// the rows of Lists.
import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { dayLabel } from "./format";
import type { Store } from "./store";
import { notesSealed } from "./suggest_setting";
import { dayOf } from "./zone";

// `member`: whom an outside agent works for. `report`: its last message in the
// task's thread. After `until` another agent can take the task.
export interface Claim { task_id: string; agent: string; member: string | null; user_id: string; report: string | null; reported_at: string; until: string }

// A task that was given to `agent`, and that nobody works on now: it waits for the
// agent, for `checker` or for the member. `agent_id`: the agent, when it is an own one
// of that member. `away`: it neither waits nor was here lately. An older server has neither.
export interface Given { task_id: string; agent: string; agent_id?: string | null; member: string; user_id: string; state: "given" | "checking" | "yours"; checker: string; away?: boolean }

const [claims, setClaims] = createSignal<ReadonlyMap<string, Claim | Given>>(new Map());
export function claimOf(task: string) {
  const claim = claims().get(task);
  return claim && !("state" in claim) ? claim : undefined;
}
export const allClaims = () => [...claims().values()].filter((c): c is Claim => !("state" in c));

// The agent that has a task, by a claim or because it was given to it. `app`: an
// outside one, signed in for the member `user_id`, else that is the agent itself.
export function holderOf(task: string) {
  const c = claims().get(task);
  if (!c) return undefined;
  const own = "state" in c ? c.agent_id : c.member ? null : c.user_id;
  return { name: c.agent, app: !own, user_id: own || c.user_id };
}

// Where a given task stands, in words, and the agent that it is about. `mine`: this
// member gave it, and no orchestrator, so it waits for that agent until they take it back.
export function givenOf(task: string, store: Store) {
  const given = claims().get(task);
  if (!given || !("state" in given)) return undefined;
  switch (given.state) {
    case "given": return { agent: given.agent, text: `Given to ${given.agent}`, away: given.away, mine: !given.checker && given.user_id === store.me?.user.id };
    case "checking": return { agent: given.checker, text: `${given.checker} is checking` };
    case "yours": return { agent: given.agent, text: `Waits for ${given.user_id === store.me?.user.id ? "you" : given.member}` };
    default: return undefined;
  }
}

let asking = false;
let again = false;
async function load(store: Store) {
  again = true;
  if (asking) return;
  asking = true;
  try {
    // Two that ask at once share an answer.
    await Promise.resolve();
    while (again) {
      again = false;
      const { generation } = store;
      // Channels are off where notes are encrypted; offline, the last ones stay.
      const found = await notesSealed(store) ? store.pagesSealed ? [] : null : await store.api.get<(Claim | Given)[]>("/channels/claims", { all: "true" }).catch(() => null);
      if (store.stale(generation)) setClaims(new Map());
      else if (found) setClaims(new Map(found.map((c) => [c.task_id, c])));
    }
  } finally {
    asking = false;
  }
}

// Keeps the claims current while the caller is on the screen: a notice says
// that one was made or ended, and a change here to its task may have ended it.
export function watchClaims(store: Store, live: () => Store) {
  const tell = () => void load(store);
  store.channelWatch.add(tell);
  onCleanup(() => store.channelWatch.delete(tell));
  const tasks = createMemo(() => [String(live().generation), ...[...claims().keys()].map((id) => {
    const t = live().tasks.get(id);
    return [id, t?.status, t?.board_column, t?.assignee_id, t?.project_id].join();
  })].join(";"));
  createEffect(on(tasks, tell));
}

// "No report since 09:41" once a claim ran out, else null.
export function silentSince(claim: Claim, store: Store, now: number) {
  if (Date.parse(claim.until) > now) return null;
  return `No report since ${timeOf(claim.reported_at, store, now)}`;
}

// The time, after its day unless that is today.
export function timeOf(at: string, store: Store, now = Date.now()) {
  const day = dayOf(new Date(at), store.timezone);
  const today = dayOf(new Date(now), store.timezone);
  return day === today ? store.clock(at) : `${dayLabel(day, today)} ${store.clock(at)}`;
}
