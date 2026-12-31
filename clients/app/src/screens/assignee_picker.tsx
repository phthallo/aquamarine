import { createSignal, Show } from "solid-js";
import { Button } from "~/ui/button";
import { MemberPicker } from "~/ui/member-picker";
import { ApiError } from "../api";
import { GENERAL, type OwnOrchestrators } from "../channels";
import { givenOf, holderOf, type Given } from "../claims";
import { attempt, notice, updateWithUndo } from "../notify";
import { useStore } from "../solid";
import { isLocal, type Store } from "../store";
import { isClosed } from "../task_status";
import type { Task } from "../types";

// An outside agent isn't a user, so the list has it by its app's name. A user id is
// a UUID, so neither of these ever is one.
const APP = "app:";
const OTHERS = "others";
export const appOf = (value: string) => (value.startsWith(APP) ? value.slice(APP.length) : null);

type Held = Pick<Task, "id" | "title" | "assignee_id">;

// The member's own outside agents that may read and change tasks, by name, as last read.
// A screen with the picker asks for them, as the picker may show only when there are some.
const [apps, setApps] = createSignal<{ store: Store; generation: number; names: string[] } | null>(null);
export function ownApps(store: Store): string[] {
  const a = apps();
  return a && a.store === store && a.generation === store.generation && !store.offline && !store.pagesSealed ? a.names : [];
}
export async function loadApps(store: Store) {
  const { generation } = store;
  // Refused where notes are encrypted, as channels are off there.
  const found = await store.api.get<OwnOrchestrators>("/channels/orchestrator").catch(() => null);
  if (!store.stale(generation)) setApps({ store, generation, names: found?.agents.filter((a) => !a.member_id).map((a) => a.client) ?? [] });
}

// Who has `task`, as the picker's value: the agent that works on it or was given it,
// else the one it is assigned to.
export function whoHas(store: Store, task: Held) {
  const holder = holderOf(task.id);
  if (!holder) return task.assignee_id ?? "";
  if (!holder.app) return holder.user_id;
  return holder.user_id === store.me?.user.id ? APP + holder.name : OTHERS;
}

// Picks who has a task: a member, an agent or nobody. The agent of another member
// shows while it has the task, and can't be chosen.
export function AssigneePicker(props: { store: Store; id: string; task: Task | undefined; value: string; onChange: (value: string) => void }) {
  const store = useStore(props.store);
  const agents = () => {
    const names = props.task && isClosed(props.task) ? [] : ownApps(store());
    const now = appOf(props.value);
    // One that is signed out keeps its task.
    const all = now && !names.includes(now) ? [...names, now] : names;
    return [...store().agents, ...all.map((name) => ({ user_id: APP + name, name }))];
  };
  const members = () => {
    const holder = props.value === OTHERS && props.task && holderOf(props.task.id);
    return holder ? [{ user_id: OTHERS, name: holder.name, disabled: true }, ...store().members] : store().members;
  };
  return <MemberPicker id={props.id} label="Assignee" none="Anyone" members={members()} agents={agents()} value={props.value}
    onChange={(to) => { if (to !== props.value) props.onChange(to); }} />;
}

// Takes back in one press what this member gave to an agent that didn't take it yet.
export function TakeBack(props: { store: Store; task: Held }) {
  const store = useStore(props.store);
  return (
    <Show when={givenOf(props.task.id, store())?.mine}>
      <Button type="button" variant="outline" size="sm" disabled={store().offline} onClick={() => void assign(props.store, props.task, props.task.assignee_id ?? "")}>Take back</Button>
    </Show>
  );
}

// Gives the task to `to` on the server, and answers whether an agent that gets it is away.
async function put(store: Store, id: string, to: string) {
  const client = appOf(to);
  let away = false;
  if (client) {
    const now = await store.api.put<Given | null>(`/channels/given/${id}`, { client });
    away = !!now?.away;
  } else {
    await store.api.delete(`/channels/given/${id}`);
    await store.updateTask(id, { assignee_id: to || null });
  }
  for (const tell of [...store.channelWatch]) tell(null);
  return away;
}

// Gives `task` to `to`, a value of the picker, with Undo. Resolves false when it
// couldn't, with a note that says why.
export function assign(store: Store, task: Held, to: string): Promise<boolean> {
  const { id, title } = task;
  const was = whoHas(store, task);
  const before = task.assignee_id ?? "";
  const client = appOf(to);
  const had = appOf(was);
  if (to === was) return Promise.resolve(true);
  if (!client && !holderOf(id)) {
    return updateWithUndo(store, store.tasks.get(id) ?? (task as Task), { assignee_id: to || null }, to ? `Gave ${title} to ${store.memberName(to)}` : `${title} is anyone's`);
  }
  if (isLocal(id)) {
    notice({ kind: "warning", text: "Nothing was given, as the task isn’t saved yet" });
    return Promise.resolve(false);
  }
  return attempt(async () => {
    let away: boolean;
    try {
      away = await put(store, id, to);
    } catch (e) {
      if (!(e instanceof ApiError) || e.data?.code !== "channel_off") throw e;
      const project = store.tasks.get(id)?.project_id;
      const on = () => attempt(async () => {
        await store.api.put(`/channels/${project ?? GENERAL}`, { on: true });
        await assign(store, task, to);
      });
      notice({ kind: "warning", text: `The channel of ${store.projects.get(project ?? "")?.name ?? "General"} is off`, action: { label: "Turn on and give", run: () => void on() }, stay: true });
      return;
    }
    const undo = async () => {
      if (had) {
        await put(store, id, was);
        // Giving it leaves nobody else's name on it.
        if (!before) await store.updateTask(id, { assignee_id: null });
      } else await put(store, id, before);
    };
    const text = client ? `Gave ${title} to ${client}${away ? ", not connected now" : ""}` : had && to === before ? `Took ${title} back from ${had}` : to ? `Gave ${title} to ${store.memberName(to)}` : `${title} is anyone's`;
    notice({ text, undo: { run: undo, redo: () => put(store, id, to) } });
  });
}
