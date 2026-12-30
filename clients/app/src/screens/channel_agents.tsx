// The agents of a channel, behind one button in its head: what each does now,
// the subagents it runs, and which one is the orchestrator. And the line above the
// writing box that says it in short.
import { Bot } from "lucide-solid";
import { createComputed, createEffect, createMemo, createResource, createSignal, Index, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import { Popover, PopoverContent, PopoverTrigger } from "~/ui/popover";
import { NARROW, useMedia } from "~/ui/responsive";
import { Sheet } from "~/ui/sheet";
import { WhoPicture, WhoStack } from "~/ui/who";
import { WorkList } from "~/ui/work-row";
import type { Channel, Channels, OwnOrchestrators, People, Question, Subagent } from "../channels";
import { allClaims, timeOf } from "../claims";
import { attempt } from "../notify";
import { projectTasks } from "../project_tasks";
import { useNow, useStore } from "../solid";
import type { Store } from "../store";
import { agentKey, OrchestratorPicker, signedOut } from "./orchestrator_picker";

// The most subagents under an agent before "Show all".
const FEW = 5;

interface About { store: Store; channels: Channels; channel: Channel; people: People }
interface Props extends About { onConnect: () => void; onQuestion: (question: Question) => void }
// `member`: whom an outside agent works for. One of the workspace has none.
interface Row { key: string; name: string; user_id: string | null; member: string | undefined; at: string | undefined }

// Those that used the channel, the last one first, and an orchestrator that hasn't yet.
function rowsOf(people: People): Row[] {
  const rows = people.recent.filter((r) => r.kind === "agent").map((r): Row => ({ key: agentKey(r.user_id ?? "", r.name), name: r.name, user_id: r.user_id, member: r.member, at: r.at }));
  const lead = people.orchestrator?.agent;
  const key = lead && agentKey(lead.user_id, lead.client);
  if (lead && key && !rows.some((r) => r.key === key)) rows.push({ key, name: lead.name, user_id: lead.user_id, member: lead.member, at: undefined });
  return rows;
}

// What an agent does, by what matters most. `asks`: its question to this member.
interface Doing { is: "asks" | "asks-other" | "works" | "waits" | "here"; text: string | null; asks?: Question }

function useDoing(props: About) {
  const store = useStore(props.store);
  const now = useNow();
  return (row: Row): Doing => {
    const same = (agent: { name: string; user_id?: string | undefined }) => agent.name === row.name && agent.user_id === row.user_id;
    const first = (q: Question) => props.people.asked_first?.find((f) => f.question === q.id)?.agent;
    const asked = props.channels.asked[0]().map((id) => props.channels.question(id)!)
      .filter((q) => q.state === "waiting" && q.channel === props.channel.id && same({ name: q.agent, user_id: q.user_id }))
      .sort((a, b) => Number(b.blocked) - Number(a.blocked) || Date.parse(a.at) - Date.parse(b.at));
    const mine = asked.find((q) => q.for_you && !first(q));
    if (mine) return { is: "asks", text: `Waits for you: ${mine.text}`, asks: mine };
    if (asked[0]) return { is: "asks-other", text: `Waits for ${first(asked[0]) ?? asked[0].member}` };
    const task = allClaims().filter((c) => same({ name: c.agent, user_id: c.user_id }) && Date.parse(c.until) > now())
      .sort((a, b) => Date.parse(b.reported_at) - Date.parse(a.reported_at))
      .map((c) => store().knownTask(c.task_id)).find((t) => t && (t.project_id ?? null) === props.channel.project_id);
    if (task) return { is: "works", text: task.title };
    if (!store().offline && props.people.waiting?.some(same)) return { is: "waits", text: "Waiting" };
    return { is: "here", text: row.at ? `Last here ${timeOf(row.at, store(), now())}` : null };
  };
}

// Above the writing box. What waits for this member has its own card, and is
// left out. Nothing announces it.
export function AgentsLine(props: About) {
  const store = useStore(props.store);
  const doing = useDoing(props);
  const line = createMemo(() => {
    const all = rowsOf(props.people).map((row) => ({ row, is: doing(row) }));
    const works = all.filter((a) => a.is.is === "works");
    const [one, ...more] = works.length ? works : all.filter((a) => a.is.is === "waits" || a.is.is === "asks-other");
    if (!one) return null;
    if (more.length) return { text: `${more.length + 1} agents are ${works.length ? "working" : "waiting"}` };
    const { row, is } = one;
    const name = `${row.name}${row.member && row.user_id !== store().me?.user.id ? ` for ${row.member}` : ""}`;
    if (!works.length) return { text: `${name} is waiting` };
    const { open, done } = projectTasks(store(), props.channel.project_id ?? "");
    const finished = done.filter((t) => t.status === "done").length;
    return { text: `${name} is working on “${is.text}”`, tasks: props.channel.project_id && `, ${finished} of ${open.length + finished} tasks done` };
  });
  return <Show when={line()}>{(line) => <><span>{line().text}</span><span>{line().tasks}</span></>}</Show>;
}

export function AgentsButton(props: Props) {
  // The board has no chat, which asks for the questions.
  props.channels.watchCards();
  const [open, setOpen] = createSignal(false);
  const narrow = useMedia(NARROW);
  const rows = createMemo(() => rowsOf(props.people));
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
  const question = (asked: Question) => {
    close();
    props.onQuestion(asked);
  };
  const panel = () => <Agents {...props} rows={rows()} onConnect={connect} onQuestion={question} />;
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

const RANK: Partial<Record<Doing["is"], number>> = { asks: 0, works: 1 };

// An agent, or a subagent under it.
function AgentRow(props: { name: string; sub?: boolean; about?: JSX.Element; children: JSX.Element }) {
  return (
    <div class="channel-agent">
      <WhoPicture name={props.name} agent {...(props.sub && { size: "sm" })} />
      <div>
        <div class="channel-agent-name"><b>{props.name}</b>{props.about}</div>
        {props.children}
      </div>
    </div>
  );
}

// The descriptions are the agent's words, so they are text in quotes.
function Subagents(props: { of: string; all: Subagent[] }) {
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <ul aria-label={`Subagents of ${props.of}`}>
        <Index each={open() ? props.all : props.all.slice(0, FEW)}>{(one) => (
          <li><AgentRow name={one().kind || "Subagent"} sub><Show when={one().description}><div class="channel-agent-line">“{one().description}”</div></Show></AgentRow></li>
        )}</Index>
      </ul>
      <Show when={!open() && props.all.length > FEW}><Button variant="link" tone="quiet" size="sm" class="channel-agents-more" ref={keepFocus} onClick={() => setOpen(true)}>Show all {props.all.length}</Button></Show>
    </>
  );
}

// A button that goes while it has the focus gives it to the panel around it.
function keepFocus(button: HTMLElement) {
  onCleanup(() => {
    const panel = document.activeElement === button && button.closest<HTMLElement>(".channel-agents");
    if (panel) queueMicrotask(() => { if (document.activeElement === document.body) panel.focus({ preventScroll: true }); });
  });
}

function Agents(props: Props & { rows: Row[] }) {
  const store = useStore(props.store);
  const doing = useDoing(props);
  // Those that wait for this member first, then those that work. Else the last
  // one here is first.
  const items = createMemo(() => props.rows.map((row) => ({
    id: row.key, row, doing: doing(row),
    subagents: (!store().offline && props.people.running?.find((r) => r.name === row.name && r.user_id === row.user_id)?.subagents) || []
  })).sort((a, b) => (RANK[a.doing.is] ?? 2) - (RANK[b.doing.is] ?? 2)));
  const lead = () => props.people.orchestrator;
  const leadKey = () => { const agent = lead()?.agent; return agent && agentKey(agent.user_id, agent.client); };
  // Only the member's own agents can be chosen, and none in an archived project.
  const [own] = createResource(() => !!lead() && !props.channel.read_only, () => props.store.api.get<OwnOrchestrators>("/channels/orchestrator").then((found) => found.agents, () => []));
  let el!: HTMLDivElement;
  let list: HTMLDivElement | undefined;
  onMount(() => queueMicrotask(() => el.focus({ preventScroll: true })));
  // Rows that come and go above what is read leave it where it is. Not every
  // browser does that itself. The middle one, as a row can also move up the list.
  const topOf = (row: Element) => row.getBoundingClientRect().top;
  let seen: [Element, number][] = [];
  createComputed(on(items, () => {
    const box = list?.scrollTop ? list.getBoundingClientRect() : undefined;
    seen = box ? [...list!.querySelectorAll("li")].map((row): [Element, number] => [row, topOf(row)]).filter(([, top]) => top >= box.top && top < box.bottom) : [];
  }));
  createEffect(on(items, () => {
    const moved = seen.filter(([row]) => row.isConnected).map(([row, top]) => topOf(row) - top).sort((a, b) => a - b);
    if (moved.length) list!.scrollTop += moved[moved.length >> 1]!;
  }));
  return (
    <div class="channel-agents" ref={el} tabIndex={-1}>
      <Show when={props.rows.length} fallback={
        <EmptyState size="line" title="No agents yet" action={!props.channel.read_only && <Button variant="link" tone="quiet" size="sm" onClick={() => props.onConnect()}>Connect an agent</Button>} />
      }>
        <div class="channel-agents-list" ref={list} role="group" aria-label="Agents" tabIndex={0}>
          <WorkList items={items()} class="" after={() => el}>{(item) => (
            <li>
              <AgentRow name={item().row.name} about={<>
                <Show when={leadKey() === item().id}><span class="channel-agent-leads">Orchestrator</span></Show>
                <Show when={item().row.member && item().row.user_id !== store().me?.user.id}><span>for {item().row.member}</span></Show>
              </>}>
                <Show when={item().doing.asks} fallback={<Show when={item().doing.text}>{(text) => <div class="channel-agent-line">{text()}</div>}</Show>}>
                  <Button variant="link" size="sm" class="channel-agent-asks" ref={keepFocus} onClick={() => props.onQuestion(item().doing.asks!)}><span class="channel-agent-line">{item().doing.text}</span></Button>
                </Show>
              </AgentRow>
              <Show when={item().subagents.length}><Subagents of={item().row.name} all={item().subagents} /></Show>
            </li>
          )}</WorkList>
        </div>
      </Show>
      <Show when={props.rows.length || own()?.length ? lead() : undefined}>{(lead) => (
        <fieldset class="channel-lead" disabled={store().offline}>
          <span>Orchestrator</span>
          <Show when={!props.channel.read_only} fallback={<span class="channel-agent-chosen">{lead().agent?.name ?? "None"}</span>}>
            <OrchestratorPicker id="channel-orchestrator" label="Orchestrator" agents={own() ?? []} agent={lead().agent} me={store().me?.user.id} onChoose={(agent) => void attempt(() => props.channels.choose(props.channel.id, agent))} />
          </Show>
          <Show when={signedOut(lead().agent)}>{(text) => <div class="channel-agent-line">{text()}</div>}</Show>
        </fieldset>
      )}</Show>
    </div>
  );
}
