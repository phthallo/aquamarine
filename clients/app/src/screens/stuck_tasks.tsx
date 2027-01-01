import { createResource, createSignal, For, Show } from "solid-js";
import type { Store } from "../store";
import type { FollowUp, StuckTask } from "../types";
import type { Agent } from "../agents";
import { useStore } from "../solid";
import { fmtDay } from "../format";
import { attempt, notice } from "../notify";
import { projectOfTask } from "../needs_rows";
import { agentsFor, dropStuck, giveToAgent, keepStuck, markSent, splitStuck } from "../task_agents";
import { ProjectLine } from "./needs_run";
import { Button } from "~/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { Facts } from "~/ui/facts";
import { SourceLine } from "~/ui/source-line";

// The line under a stuck task's title: why the Stuck detector flagged it.
function stuckWhy(item: StuckTask, today: string): (string | null)[] {
  const due = item.due_on ? fmtDay(item.due_on, today) : null;
  if (item.reason === "moved") return [`Moved ${item.moves} times`, due && `due ${due}`];
  return [`Overdue since ${due ?? "a while"}`];
}

// G22 in Needs you: Split (it needs AI, and a
// subtask has none), Give to agent, Drop with Undo, and Keep. Split is filled
// when the card is `primary`.
export function StuckCard(props: { store: Store; item: StuckTask; today: string; open: (id: string) => void; primary?: boolean; ref?: (el: HTMLElement) => void; done?: (text: string) => void }) {
  const store = useStore(props.store);
  const [busy, setBusy] = createSignal(false);
  const [menu, setMenu] = createSignal(false);
  const [agents] = createResource(menu, () => agentsFor(props.store).catch(() => [] as Agent[]));
  // Read now: once it is done the card is gone, and its props with it.
  const done = props.done;
  const title = props.item.title || "Untitled";
  const split = async () => {
    setBusy(true);
    if (await splitStuck(props.store, props.item)) done?.(`Split “${title}”`);
    setBusy(false);
  };
  return (
    <section class="needs-card stuck-card" data-need data-stuck={props.item.task_id} tabindex="-1" aria-label={props.item.title} ref={props.ref}>
      <Show when={props.item.agent}>{(agent) => <p class="needs-from">{agent().name}</p>}</Show>
      <button type="button" class="stuck-title" onClick={() => props.open(props.item.task_id)}>{props.item.title || "Untitled"}</button>
      <ProjectLine name={projectOfTask(store(), props.item.task_id)} />
      <SourceLine store={props.store} source={store().tasks.get(props.item.task_id)?.source} open />
      <p class="needs-why"><Facts of={stuckWhy(props.item, props.today)} /></p>
      <div class="needs-actions">
        <Show when={(store(), props.store.aiEnabled && !props.item.parent_id)}>
          <Button size="sm" variant={props.primary ? "default" : "outline"} data-key="a" disabled={busy()} onClick={() => void split()}>{busy() ? "Splitting…" : "Split"}</Button>
        </Show>
        <DropdownMenu open={menu()} onOpenChange={setMenu}>
          <DropdownMenuTrigger as={Button} size="sm" variant="outline">Give to agent</DropdownMenuTrigger>
          <DropdownMenuContent>
            <Show when={agents()} fallback={<DropdownMenuItem disabled>Loading…</DropdownMenuItem>}>{(list) => (
              <For each={list()} fallback={<DropdownMenuItem disabled>No agents yet</DropdownMenuItem>}>{(agent) => (
                <DropdownMenuItem onSelect={async () => { if (await giveToAgent(props.store, props.item, agent)) done?.(`Gave “${title}” to ${agent.name}`); }}>{agent.name}</DropdownMenuItem>
              )}</For>
            )}</Show>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button size="sm" variant="ghost" onClick={() => dropStuck(props.store, props.item)}>Drop</Button>
        <Button size="sm" variant="ghost" data-key="d" onClick={async () => { if (await keepStuck(props.store, props.item)) done?.(`Kept “${title}”`); }}>Keep</Button>
      </div>
    </section>
  );
}

// G24 in Needs you: the drafted follow-up, which is
// never sent from here. Copy (filled when `primary`), then Mark sent once
// it went.
export function FollowUpCard(props: { store: Store; item: FollowUp; today: string; open: (id: string) => void; primary?: boolean; ref?: (el: HTMLElement) => void; done?: (text: string) => void }) {
  const store = useStore(props.store);
  const done = props.done;
  const title = props.item.title || "Untitled";
  const copy = async () => {
    if (await attempt(() => navigator.clipboard.writeText(props.item.text))) notice({ text: "Copied" });
  };
  return (
    <section class="needs-card stuck-card" data-need data-follow-up={props.item.id} tabindex="-1" aria-label={props.item.title} ref={props.ref}>
      <Show when={props.item.agent}>{(agent) => <p class="needs-from">{agent().name}</p>}</Show>
      <button type="button" class="stuck-title" onClick={() => props.open(props.item.task_id)}>{props.item.title || "Untitled"}</button>
      <ProjectLine name={projectOfTask(store(), props.item.task_id)} />
      <SourceLine store={props.store} source={store().tasks.get(props.item.task_id)?.source} open />
      <p class="needs-why">{props.item.person ? `Waiting on ${props.item.person}` : "Waiting on a reply"}</p>
      <p class="follow-up-text">{props.item.text}</p>
      <div class="needs-actions">
        <Button size="sm" variant={props.primary ? "default" : "outline"} data-key="a" onClick={() => void copy()}>Copy</Button>
        <Button size="sm" variant="ghost" data-key="d" onClick={async () => { if (await markSent(props.store, props.item, props.today)) done?.(`Sent “${title}”`); }}>Mark sent</Button>
      </div>
    </section>
  );
}
