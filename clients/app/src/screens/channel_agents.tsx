// The agents of a channel, behind one button in its head: what each does now,
// the subagents it runs, and which one is the orchestrator. And the line above the
// writing box that says it in short.
import { Bot } from "lucide-solid";
import { createComputed, createEffect, createMemo, createResource, createSignal, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import { Popover, PopoverContent, PopoverTrigger } from "~/ui/popover";
import { NARROW, useMedia } from "~/ui/responsive";
import { Sheet } from "~/ui/sheet";
import { WhoPicture, WhoStack } from "~/ui/who";
import { WorkList } from "~/ui/work-row";
import { askedIn, forYou, type Channel, type Channels, type Finished, type OwnOrchestrators, type People, placeFor, type Question, type Subagent } from "../channels";
import { allClaims, timeOf } from "../claims";
import { attempt } from "../notify";
import { projectTasks } from "../project_tasks";
import { workCount } from "../needs_rows";
import { useNow, useStore } from "../solid";
import type { Store } from "../store";
import { agentKey, goneText, heldText, OrchestratorPicker, ownerOf } from "./orchestrator_picker";

// The most subagents under an agent before "Show all".
const FEW = 5;

interface About { store: Store; channels: Channels; channel: Channel; people: People }
interface Props extends About { onConnect: () => void; onThread: (id: string) => void }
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

// Whether a question or work is by the agent of `row`. An own one can have another
// name by now, and only the member's agents have finished work here.
const isBy = (row: Row, one: { agent: string; agent_id?: string | null; user_id?: string }, me: string | undefined) =>
  (one.agent_id ? row.user_id === one.agent_id : row.name === one.agent && row.user_id === (one.user_id ?? me));

const threadOf = (q: Question) => q.thread ?? q.id;

// What an agent does, by what matters most. `asks`: its question to this member.
interface Doing { is: "asks" | "asks-other" | "works" | "waits" | "here"; text: string | null; asks?: Question }

function useDoing(props: About) {
  const store = useStore(props.store);
  const now = useNow();
  return (row: Row): Doing => {
    const same = (agent: { name: string; user_id?: string | undefined }) => agent.name === row.name && agent.user_id === row.user_id;
    const asked = askedIn(props.channels, props.channel.id).filter((q) => isBy(row, q, store().me?.user.id));
    const mine = asked.find(forYou);
    if (mine) return { is: "asks", text: `Waits for you: “${mine.text}”`, asks: mine };
    if (asked[0]) return { is: "asks-other", text: `Waits for ${asked[0].first ?? asked[0].member}` };
    if (row.why) return { is: "here", text: row.why };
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
    const all = rowsOf(props.people, store().me?.user.id).map((row) => ({ row, is: doing(row) }));
    const works = all.filter((a) => a.is.is === "works");
    const [one, ...more] = works.length ? works : all.filter((a) => a.is.is === "waits" || a.is.is === "asks-other");
    if (!one) return null;
    if (more.length) return { text: `${more.length + 1} agents are ${works.length ? "working" : "waiting"}` };
    const { row, is } = one;
    const name = `${row.name}${row.member ? ` for ${row.member}` : ""}`;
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
  const thread = (id: string) => {
    close();
    props.onThread(id);
  };
  const panel = () => <Agents {...props} rows={rows()} onConnect={connect} onThread={thread} />;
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

// An agent, or a subagent under it.
function AgentRow(props: { name: string; sub?: boolean; title?: JSX.Element; about?: JSX.Element; children: JSX.Element }) {
  return (
    <div class="channel-agent">
      <WhoPicture name={props.name} agent {...(props.sub && { size: "sm" })} />
      <div>
        <div class="channel-agent-name"><b>{props.title ?? props.name}</b>{props.about}</div>
        {props.children}
      </div>
    </div>
  );
}

// The descriptions are the agent's words, so they are text in quotes.
function Subagents(props: { of: string; all: Subagent[]; onOpen: (id: string) => void }) {
  const [open, setOpen] = createSignal(false);
  let el!: HTMLDivElement;
  const items = createMemo(() => props.all.map((one, n) => ({ ...one, id: one.id ?? String(n), opens: !!one.id, name: one.kind || "Subagent" })));
  return (
    <>
      <div role="group" aria-label={`Subagents of ${props.of}`} ref={el}>
        <WorkList items={open() ? items() : items().slice(0, FEW)} class="" after={() => el.closest<HTMLElement>(".channel-agents")}>{(one) => (
          <li>
            <AgentRow name={one().name} sub title={one().opens && (
              <Button variant="link" class="channel-agent-opens" aria-label={[one().name, one().description].filter(Boolean).join(", ")} onClick={() => props.onOpen(one().id)}>{one().name}</Button>
            )}>
              <Show when={one().description}><div class="channel-agent-line">“{one().description}”</div></Show>
            </AgentRow>
          </li>
        )}</WorkList>
      </div>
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
  // The plans and the finished work that wait for this member, in the words of their
  // cards, and the thread of the first.
  const decides = (row: Row) => {
    const { channels, channel } = props;
    const its = (one: Question | Finished) => one.channel === channel.id && isBy(row, one, store().me?.user.id);
    const plans = channels.plans[0]().map((id) => channels.question(id)!).filter((q) => q.state === "waiting" && its(q));
    const work = channels.finished[0]().filter(its);
    if (!plans.length && !work.length) return undefined;
    const text = [plans.length && (plans.length > 1 ? `Approve ${plans.length} plans` : "Approve a plan"), work.length && workCount(work)].filter(Boolean).join(", ");
    return { text: `Waits for you: ${text}`, thread: plans[0] ? threadOf(plans[0]) : work[0]!.task_id };
  };
  // Those that wait for this member first, with their questions in the order of those
  // above the writing box, then those that work. Else the last one here is first.
  const place = (doing: Doing) => (doing.asks ? askedIn(props.channels, props.channel.id).indexOf(doing.asks) : 0);
  const rank = ({ doing, waits }: { doing: Doing; waits: unknown }) => (doing.asks ? 0 : waits ? 1 : doing.is === "works" ? 2 : 3);
  const items = createMemo(() => props.rows.map((row) => ({ row, doing: doing(row) })).map(({ row, doing }) => ({
    id: row.key, row, doing, waits: doing.asks ? { text: doing.text, thread: threadOf(doing.asks) } : decides(row),
    subagents: (!store().offline && props.people.running?.find((r) => r.name === row.name && r.user_id === row.user_id)?.subagents) || []
  })).sort((a, b) => rank(a) - rank(b) || place(a.doing) - place(b.doing)));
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
                <Show when={item().row.member}><span>for {item().row.member}</span></Show>
              </>}>
                <Show when={item().waits} fallback={<Show when={item().doing.text}>{(text) => <div class="channel-agent-line">{text()}</div>}</Show>}>
                  <Button variant="link" size="sm" class="channel-agent-asks" ref={keepFocus} onClick={() => props.onThread(item().waits!.thread)}><span class="channel-agent-line">{item().waits!.text}</span></Button>
                </Show>
              </AgentRow>
              <Show when={item().subagents.length}><Subagents of={item().row.name} all={item().subagents} onOpen={(id) => props.onThread(placeFor(id))} /></Show>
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
          <Show when={goneText(lead().agent)}>{(text) => <div class="channel-agent-line">{text()}</div>}</Show>
        </fieldset>
      )}</Show>
    </div>
  );
}
