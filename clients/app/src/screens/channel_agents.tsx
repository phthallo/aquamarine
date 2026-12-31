// The agents of a channel, behind one button in its head: what each does now,
// and which one is the orchestrator.
import { Bot } from "lucide-solid";
import { createMemo, createResource, createSignal, For, onMount, Show } from "solid-js";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import { Popover, PopoverContent, PopoverTrigger } from "~/ui/popover";
import { NARROW, useMedia } from "~/ui/responsive";
import { Sheet } from "~/ui/sheet";
import { WhoPicture, WhoStack } from "~/ui/who";
import type { Channel, Channels, OwnOrchestrators, People } from "../channels";
import { allClaims, timeOf } from "../claims";
import { attempt } from "../notify";
import { useNow, useStore } from "../solid";
import type { Store } from "../store";
import { agentKey, goneText, heldText, OrchestratorPicker, ownerOf } from "./orchestrator_picker";

interface Props { store: Store; channels: Channels; channel: Channel; people: People; onConnect: () => void }
// `member`: whose agent it is, unless it is this member's. `why`: what keeps an own
// agent from starting.
interface Row { key: string; name: string; user_id: string | null; member: string | undefined; at: string | undefined; why: string | null }

// Those that used the channel, the last one first, and an orchestrator that hasn't yet.
function rowsOf(people: People, me: string | undefined): Row[] {
  const rows = people.recent.filter((r) => r.kind === "agent").map((r): Row => ({ key: agentKey(r.user_id ?? "", r.name), name: r.name, user_id: r.user_id, member: r.user_id === me ? undefined : r.member, at: r.at, why: heldText(r.why) }));
  const lead = people.orchestrator?.agent;
  const key = lead && agentKey(lead.user_id, lead.client);
  // The one that was deleted is only in the last row.
  if (lead && key && lead.why !== "deleted" && !rows.some((r) => r.key === key)) {
    rows.push({ key, name: lead.name, user_id: lead.user_id, member: ownerOf(lead) === me ? undefined : lead.member, at: undefined, why: heldText(lead.why) });
  }
  return rows;
}

export function AgentsButton(props: Props) {
  const [open, setOpen] = createSignal(false);
  const narrow = useMedia(NARROW);
  const store = useStore(props.store);
  const rows = createMemo(() => rowsOf(props.people, store().me?.user.id));
  const pictures = () => (
    <Show when={rows().length} fallback={<Bot size={16} aria-hidden="true" />}>
      <WhoStack max={narrow() ? 1 : 4} people={rows().map((r) => ({ name: r.name, agent: true }))} />
    </Show>
  );
  const look = { variant: "ghost", size: "sm", class: "channel-agents-button", "aria-label": "Agents", title: "Agents" } as const;
  const connect = () => {
    close();
    props.onConnect();
  };
  let button!: HTMLButtonElement;
  // The sheet leaves the focus where it is, so it is moved here.
  const close = () => {
    setOpen(false);
    button.focus();
  };
  const panel = () => <Agents {...props} rows={rows()} onConnect={connect} />;
  return (
    <Show when={narrow()} fallback={
      <Popover open={open()} onOpenChange={setOpen} placement="bottom-end">
        <PopoverTrigger as={Button} ref={(el: HTMLButtonElement) => { button = el; }} {...look}>{pictures()}</PopoverTrigger>
        <PopoverContent class="channel-agents-popover w-80 p-0" aria-label="Agents" trapFocus onOpenAutoFocus={(e: Event) => e.preventDefault()}>{panel()}</PopoverContent>
      </Popover>
    }>
      <Button ref={(el: HTMLButtonElement) => { button = el; }} {...look} aria-haspopup="dialog" aria-expanded={open()} onClick={() => (open() ? close() : setOpen(true))}>{pictures()}</Button>
      <Sheet open={open()} onClose={close} title="Agents" class="channel-agents-sheet">{panel()}</Sheet>
    </Show>
  );
}

function Agents(props: Props & { rows: Row[] }) {
  const store = useStore(props.store);
  const now = useNow();
  const keys = createMemo(() => props.rows.map((r) => r.key), [], { equals: (a, b) => a.join("\n") === b.join("\n") });
  const lead = () => props.people.orchestrator;
  const leadKey = () => { const agent = lead()?.agent; return agent && agentKey(agent.user_id, agent.client); };
  // Only the member's own agents can be chosen, and none in an archived project.
  const [own] = createResource(() => !!lead() && !props.channel.read_only, () => props.store.api.get<OwnOrchestrators>("/channels/orchestrator").then((found) => found.agents, () => []));
  const line = (row: Row) => {
    if (row.why) return row.why;
    const same = (agent: { name: string; user_id: string }) => agent.name === row.name && agent.user_id === row.user_id;
    const task = allClaims().filter((c) => same({ name: c.agent, user_id: c.user_id }) && Date.parse(c.until) > now())
      .sort((a, b) => Date.parse(b.reported_at) - Date.parse(a.reported_at))
      .map((c) => store().knownTask(c.task_id)).find((t) => t && (t.project_id ?? null) === props.channel.project_id);
    if (task) return task.title;
    if (!store().offline && props.people.waiting?.some(same)) return "Waiting";
    return row.at ? `Last here ${timeOf(row.at, store(), now())}` : null;
  };
  let el!: HTMLDivElement;
  onMount(() => queueMicrotask(() => el.focus({ preventScroll: true })));
  return (
    <div class="channel-agents" ref={el} tabIndex={-1}>
      <Show when={props.rows.length} fallback={
        <EmptyState size="line" title="No agents yet" action={!props.channel.read_only && <Button variant="link" tone="quiet" size="sm" onClick={() => props.onConnect()}>Connect an agent</Button>} />
      }>
        <ul aria-label="Agents" tabIndex={0}>
          <For each={keys()}>{(key) => {
            let last: Row;
            const row = () => (last = props.rows.find((r) => r.key === key) ?? last);
            return (
              <li>
                <WhoPicture name={row().name} agent />
                <div>
                  <div class="channel-agent-name">
                    <b>{row().name}</b>
                    <Show when={leadKey() === key}><span class="channel-agent-leads">Orchestrator</span></Show>
                    <Show when={row().member}><span>for {row().member}</span></Show>
                  </div>
                  <Show when={line(row())}>{(text) => <div class="channel-agent-line">{text()}</div>}</Show>
                </div>
              </li>
            );
          }}</For>
        </ul>
      </Show>
      <Show when={props.rows.length || own()?.length ? lead() : undefined}>{(lead) => (
        <fieldset class="channel-lead" disabled={store().offline}>
          <span>Orchestrator</span>
          <Show when={!props.channel.read_only} fallback={<span class="channel-agent-chosen">{lead().agent?.name ?? "None"}</span>}>
            <OrchestratorPicker id="channel-orchestrator" label="Orchestrator" agents={own() ?? []} agent={lead().agent} me={store().me?.user.id} onChoose={(agent) => void attempt(() => props.channels.choose(props.channel.id, agent))} />
          </Show>
          <Show when={goneText(lead().agent)}>{(text) => <div class="channel-agent-line">{text()}</div>}</Show>
        </fieldset>
      )}</Show>
    </div>
  );
}
