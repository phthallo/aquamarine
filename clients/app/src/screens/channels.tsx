import { batch, createComputed, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack, type JSX } from "solid-js";
import { Dynamic, Portal } from "solid-js/web";
import { ArrowDown, ChevronDown, Circle, CircleCheck, CloudOff, Ellipsis, Hash, ListChecks, Plug, Plus, PowerOff, Reply, X } from "lucide-solid";
import { BackButton } from "~/ui/back-button";
import { Button } from "~/ui/button";
import { Chip } from "~/ui/chip";
import { Composer } from "~/ui/composer";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { EmptyState } from "~/ui/empty-state";
import { IconButton } from "~/ui/icon-button";
import { COARSE, NARROW, useMedia } from "~/ui/responsive";
import { Tabs } from "~/ui/tabs";
import { WhoPicture } from "~/ui/who";
import { channelPanel } from "../channel_panel";
import { channelsOf, GENERAL, MAX_CHARS, placeFor, subagentAt, type Author, type Brief, type Channel, type Channels, type Left, type Mentionable, type Message, type MessageTask, type People, type Question, type Quote, type Row, type Unsent, type Waiting } from "../channels";
import { timeOf, watchClaims } from "../claims";
import { followBottom } from "../follow_bottom";
import { dayLabel } from "../format";
import { plainText } from "../markdown";
import { cardKey, channelNeeds, countLabel, GONE, remoteQuestions, waitingCards } from "../needs";
import { nextTask } from "../next_task";
import { renderMessage } from "../markdown_render";
import { attempt, undoNote } from "../notify";
import { flash } from "../one_place";
import { signalPer } from "../signal_per";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import { columnOf, isClosed } from "../task_status";
import type { Task } from "../types";
import { COLUMNS } from "../views/task_views";
import { dayOf } from "../zone";
import { CaretMenu, stepIndex } from "./caret_menu";
import { askWord, QuestionCard, standingFrom, WhereItStands } from "./channel_question";
import { deckOf, planItem, workItem, type Item, type Kind } from "../channel_sets";
import { answerAbove, AskedAbove } from "./channel_asked";
import { DecidedInChannel, PlanView, WaitingCard } from "./channel_cards";
import type { AccessAnswered, AccessCard as Card } from "../access_words";
import AccessCard, { AccessDone } from "./access_card";
import { AgentsButton, AgentsLine } from "./channel_agents";
import { QuoteBar } from "./channel_quote";
import { SinceYouLeft } from "./channel_left";
import { LoadState } from "./load_state";
import type { Nav } from "./shell";
import { assign, AssigneePicker, loadApps, TakeBack, whoHas } from "./assignee_picker";
import { GivenLine } from "./claim_line";
import { moveWithUndo, TaskViews } from "./views";
import "../styles/channels.css";

const ARCHIVED = "This project is archived, so its channel is read only.";
// How near the top, in pixels, older messages start to load.
const NEAR_TOP = 400;
// After this long the member has left, as on the server (routes/channels/left.rs).
const AWAY_MS = 30 * 60_000;
// How long after coming back the chat may still go to what came in between.
const OPENS_MS = 1000;
// The column of Next.
const NEXT = 1;
// The most characters that the server takes for a task's title.
const TITLE_CHARS = 300;

// On the phone the board opens at Doing when a card is there, else at the first
// column with a card that an agent has, until the member moves it. After a thread
// that covered it, it is where it was.
function openAtWork(el: HTMLElement) {
  if (!window.matchMedia?.(NARROW).matches) return;
  const board = () => el.querySelector<HTMLElement>(".vboard");
  let left = 0;
  const look = () => {
    const columns = [...board()?.children ?? []] as HTMLElement[];
    const at = columns[2]?.querySelector(".vcard") ? columns[2] : columns.find((c) => c.querySelector(".claim"));
    if (!at || !el.clientWidth) return;
    drawn.disconnect();
    board()!.scrollLeft += at.getBoundingClientRect().left - board()!.getBoundingClientRect().left;
  };
  const drawn = new MutationObserver(look);
  drawn.observe(el, { childList: true, subtree: true });
  for (const event of ["pointerdown", "wheel", "keydown"]) el.addEventListener(event, () => drawn.disconnect(), { passive: true });
  el.addEventListener("scroll", () => { if (el.clientWidth) left = board()!.scrollLeft; }, { capture: true, passive: true });
  const shown = new ResizeObserver(() => { if (el.clientWidth && left && !board()?.scrollLeft) board()!.scrollLeft = left; });
  shown.observe(el);
  onCleanup(() => { drawn.disconnect(); shown.disconnect(); });
  onMount(look);
}

// `channels/<general or a project's id>`, with `/board` for its board and
// `/thread/<a message or a task>` for the thread open beside either, and there
// `/<number>` for the message to mark, or `/subagent/<its id>` for a subagent
// there, which `thread` then has the place of.
interface Place { id: string | undefined; board: boolean; thread: string | undefined; mark?: number }
function placeOf(route: string): Place {
  const [, id, ...rest] = route.split("/");
  const at = rest.findIndex((part) => part === "thread" || part === "subagent");
  const beside = at < 0 ? undefined : rest[at + 1];
  const subagent = rest[at] === "subagent";
  return { id: id || undefined, board: rest[0] === "board", thread: beside && subagent ? placeFor(beside) : beside, mark: at < 0 || subagent ? 0 : Number(rest[at + 2]) || 0 };
}
const besideOf = (place: string) => { const subagent = subagentAt(place); return subagent ? `subagent/${subagent}` : `thread/${place}`; };
const routeOf = (p: Place) => ["channels", p.id, p.board && "board", p.thread && besideOf(p.thread)].filter(Boolean).join("/");

const threadOf = (m: Message) => m.thread ?? m.id;
// What an agent asks access for in the chat, or what became of it.
interface Ask { under: string; card?: Card; done?: AccessAnswered }
const nameOf = (store: Store, c: Channel) => (c.project_id && store.projects.get(c.project_id)?.name) || c.name;
// An archived project's channel is only there to be read.
const isListed = (c: Channel) => !c.read_only || (c.on && c.last_number > 0);

// The list is asked for again when the projects change here.
function useChannels(given: Store) {
  const store = useStore(given);
  const channels = createMemo(() => (store(), channelsOf(given)));
  const projects = createMemo(() => store().projectList.map((p) => p.id).join());
  createEffect(on(projects, () => void channels().refresh(), { defer: true }));
  createEffect(() => channels().watch());
  createEffect(on(createMemo(() => store().offline), (offline) => { if (!offline) void channels().touched(null); }, { defer: true }));
  createEffect(on(createMemo(() => store().pagesSealed), () => void channels().refresh(), { defer: true }));
  return { store, channels };
}

// How many cards of Needs you are about the channel. A question that only its
// typed words keep there waits no more.
const waitingIn = (store: Store, channel: string) => {
  const cards = waitingCards(store);
  return remoteQuestions(store).filter((q) => !q.gone && q.channel_question?.channel === channel && cards.includes(cardKey.question(q.id))).length
    + channelNeeds(store).filter((n) => n.channel === channel && cards.includes(cardKey.channel(n))).length;
};

// The channels, in the panel beside the icon column and as the phone's page.
export function ChannelList(props: { store: Store; route: string; page?: boolean }) {
  const { store, channels } = useChannels(props.store);
  const listed = createMemo(() => (channels().list[0]() ?? []).filter(isListed).sort((a, b) => Number(a.read_only) - Number(b.read_only)));
  const ids = createMemo(() => listed().map((c) => c.id), [], { equals: (a, b) => a.join() === b.join() });
  const current = () => placeOf(props.route).id ?? (props.page ? undefined : GENERAL);
  return (
    <div class="channel-list" role="navigation" aria-label="Channels">
      <Show when={props.page} fallback={<h2>Channels</h2>}><h1 class="repeats-bar">Channels</h1></Show>
      <Show when={!channels().refused[0]()} fallback={props.page && <p class="channel-line">{channels().refused[0]()}</p>}>
        <Show when={channels().list[0]()} fallback={<LoadState error={channels().error[0]()} retry={() => void channels().refresh()} />}>
          <For each={ids()}>{(id) => {
            let last: Channel;
            const channel = () => (last = listed().find((c) => c.id === id) ?? last);
            const waits = createMemo(() => waitingIn(store(), id));
            return (
              <a href={`#/channels/${id}`} class="tree-row channel-row" aria-current={current() === id ? "page" : undefined} data-unread={channel().unread || waits() ? "" : undefined} data-off={channel().on ? undefined : ""}>
                <Hash size={16} aria-hidden="true" />
                <span class="title">{nameOf(store(), channel())}</span>
                <Show when={waits()}><span class="count" aria-hidden="true">{countLabel(waits())}</span><span class="sr-only">, {waits()} waiting</span></Show>
                <Show when={channel().unread}><span class="presence-dot" aria-hidden="true" /><span class="sr-only">, unread</span></Show>
                <Show when={!channel().on}><span class="sr-only">, off</span></Show>
              </a>
            );
          }}</For>
        </Show>
      </Show>
    </div>
  );
}

function ChannelsScreen(props: { store: Store; nav: Nav; route: () => string; replace: (route: string) => void }) {
  const { channels } = useChannels(props.store);
  const place = createMemo(() => placeOf(props.route()));
  const id = createMemo(() => place().id ?? (channelPanel() ? GENERAL : undefined));
  const channel = createMemo(() => (channels().refused[0]() ? undefined : channels().list[0]()?.find((c) => c.id === id())));
  return (
    <Show when={id()} keyed fallback={<ChannelList store={props.store} route={props.route()} page />}>{(id) => (
      <Show when={channel()} fallback={
        <div class="channel-missing">
          <h1 class="sr-only">Channels</h1>
          <Show when={channels().refused[0]() ?? (channels().list[0]() && "This project was deleted.")} fallback={<LoadState error={channels().error[0]()} retry={() => void channels().refresh()} />}>
            {(line) => <p class="channel-line">{line()}</p>}
          </Show>
        </div>
      }>{(channel) => <ChannelView store={props.store} nav={props.nav} channels={channels()} id={id} channel={channel()} place={place()} replace={props.replace} />}</Show>
    )}</Show>
  );
}

function ChannelView(props: { store: Store; nav: Nav; channels: Channels; id: string; channel: Channel; place: Place; replace: (route: string) => void }) {
  const store = useStore(props.store);
  watchClaims(props.store, store);
  const name = () => nameOf(store(), props.channel);
  // Lists shows no archived project, and General has no tasks of its own.
  const project = () => (props.channel.read_only ? null : props.channel.project_id);
  const board = () => props.place.board && !!project();
  const thread = () => props.place.thread;
  const people = createMemo(() => (props.channel.on ? props.channels.peopleOf(props.id)() : null));
  const at = (change: Partial<Place>) => routeOf({ ...props.place, id: props.id, ...change });

  // Focus goes into the thread and back to what opened it, and Back closes one
  // that was opened in this tab.
  let opener: HTMLElement | null = null;
  let opened = false;
  // Reply was pressed, so the thread's box gets the focus, but on touch that
  // would bring up the keyboard.
  let replying = false;
  const coarse = useMedia(COARSE);
  const focusThread = (el: HTMLElement) => {
    el.focus({ preventScroll: true });
    if (replying && !coarse()) el.querySelector("textarea")?.focus({ preventScroll: true });
    replying = false;
  };
  const openThread = (id: string, reply = false) => {
    replying = reply;
    if (id === thread()) {
      if (reply) focusThread(document.querySelector<HTMLElement>(".channel-thread")!);
      return;
    }
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (thread()) return props.replace(at({ thread: id }));
    opened = true;
    props.nav.go(at({ thread: id }));
  };
  const closeThread = () => {
    if (opened) history.back();
    else props.replace(at({ thread: undefined }));
  };
  createEffect(on(thread, (now, before) => {
    if (now || !before) return;
    opened = false;
    if (opener?.isConnected) opener.focus();
  }));

  const turn = (on: boolean) => props.channels.turn(props.id, on);
  const turnOff = () => attempt(async () => {
    await turn(false);
    undoNote(`Turned off ${name()}`, () => turn(true), () => turn(false));
  });
  const boardNav: Nav = {
    ...props.nav,
    task: (id) => (props.channel.on ? openThread(id) : props.nav.task(id)),
    newTask: (patch) => props.nav.newTask({ project_id: props.id, ...patch })
  };
  // The app's form for a new task, filled from a message. Its title is not read
  // for a day or a project, as nobody typed it.
  const makeTask = (m: Message) => {
    const title = m.text.split("\n").map(plainText).find((line) => /[\p{L}\p{N}]/u.test(line)) ?? "";
    const patch = { title: [...title].slice(0, TITLE_CHARS).join("").trim(), notes: m.text, ...(props.channel.project_id && { project_id: props.channel.project_id }) };
    void import("./task_editor").then((form) => form.taskEditor(props.store, { patch, parseTitle: false }));
  };
  // The question that shows above the writing box.
  const [above, setAbove] = createSignal<Question>();
  const connect = () => void attempt(async () => { void (await import("./connect_agent")).connectAgent(props.store, props.id, name()); });
  const off = () => (
    <EmptyState size="line" title={props.channel.read_only ? ARCHIVED : "This channel is off"}
      action={!props.channel.read_only && <Button variant="outline" size="sm" disabled={store().offline} title={store().offline ? "Needs a connection" : undefined} onClick={() => attempt(() => turn(true))}>Turn on</Button>} />
  );
  return (
    <div class="channel" onKeyDown={(e) => {
      // Not one in a menu or a panel that opened over the channel.
      if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || !thread() || !e.currentTarget.contains(e.target)) return;
      e.preventDefault();
      closeThread();
    }}>
      <section class="channel-body" aria-label={name()}>
        <header class="channel-head">
          <Show when={!channelPanel()}>
            <BackButton class="channel-back" title="All channels" onClick={() => props.nav.go("channels")} />
          </Show>
          <h1 class="repeats-bar">{name()}</h1>
          <Show when={project()}>
            <Tabs id="channel" label={name()} items={[{ id: "chat", label: "Chat" }, { id: "board", label: "Board" }]} value={board() ? "board" : "chat"} onChange={(tab) => { opened = false; props.replace(at({ board: tab === "board" })); }} />
          </Show>
          <div class="actions">
            <Show when={project()}>
              <Button variant="outline" size="sm" class="channel-to" aria-label="Open in Lists" title="Open in Lists" onClick={() => props.nav.open("tasks/list", { filter: { project_id: props.id } })}><ListChecks aria-hidden="true" /><span>Open in Lists</span></Button>
            </Show>
            <Show when={people()}>{(people) => <AgentsButton store={props.store} channels={props.channels} channel={props.channel} people={people()} onConnect={connect} onThread={(id) => openThread(id)} />}</Show>
            <Show when={props.channel.on && !props.channel.read_only}>
              <DropdownMenu>
                <DropdownMenuTrigger as={IconButton} label="Channel options"><Ellipsis size={16} aria-hidden="true" /></DropdownMenuTrigger>
                <DropdownMenuContent sheet={name()}>
                  <DropdownMenuItem onSelect={connect}><Plug size={16} aria-hidden="true" />Connect an agent</DropdownMenuItem>
                  <DropdownMenuItem disabled={store().offline} onSelect={() => void turnOff()}><PowerOff size={16} aria-hidden="true" />Turn off</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </Show>
            <Show when={board()}>
              <Button size="sm" class="channel-new" aria-label="New task" title="New task" onClick={() => boardNav.newTask({})}><Plus aria-hidden="true" /><span>New task</span></Button>
            </Show>
          </div>
        </header>
        <div class="channel-panel" {...(project() && { role: "tabpanel", id: "channel-panel", "aria-labelledby": `channel-${board() ? "board" : "chat"}` })}>
          <Show when={board()} fallback={
            <Show when={props.channel.on} fallback={off()}>
              <Talk store={props.store} nav={props.nav} channels={props.channels} channel={props.id} thread={null} quotes={!props.channel.read_only} open={thread()} onThread={openThread} onTask={props.channel.read_only ? undefined : makeTask} onConnect={props.channel.read_only ? undefined : connect} />
              <AskedAbove store={props.store} channels={props.channels} channel={props.id} onThread={openThread} onShown={setAbove} />
              <p class="channel-waiting"><Show when={!props.channel.read_only && !store().offline && people()}>{(people) => <AgentsLine store={props.store} channels={props.channels} channel={props.channel} people={people()} />}</Show></p>
              <Write store={props.store} channels={props.channels} channel={props.channel} thread={null} mention={people()?.mention ?? []} above={above} />
            </Show>
          }>
            <div class="channel-board" ref={openAtWork}>
              <TaskViews store={props.store} nav={boardNav} compact own scope="local" owner="everyone" showFilter={false} view="kanban" filter={{ project_id: props.id }} opened={thread()} />
            </div>
          </Show>
        </div>
      </section>
      <Show when={thread()} keyed>{(id) => subagentAt(id) ? (
        <SubagentPanel store={props.store} nav={props.nav} channels={props.channels} channel={props.channel} place={id} people={people()} onOpen={focusThread} onClose={closeThread} />
      ) : (
        <Thread store={props.store} nav={props.nav} channels={props.channels} channel={props.channel} id={id} mark={props.place.mark} mention={people()?.mention ?? []} onOpen={focusThread} onClose={closeThread} />
      )}</Show>
    </div>
  );
}

function Thread(props: { store: Store; nav: Nav; channels: Channels; channel: Channel; id: string; mark?: number | undefined; mention: Mentionable[]; onOpen: (el: HTMLElement) => void; onClose: () => void }) {
  const store = useStore(props.store);
  const log = props.channels.log(props.channel.id, props.id);
  const known = createMemo(() => store().knownTask(props.id));
  const task = (): MessageTask | null => known() ?? log.task[0]() ?? null;
  // A thread that starts at no message and has no task any more.
  const deleted = () => !task() && log.loaded[0]() && !log.more[0]() && !log.rows[0]().some((r) => r.id === props.id);
  createEffect(on(known, (now, before) => { if (before && !now) void log.catchUp(); }));
  const coarse = useMedia(COARSE);
  let el!: HTMLElement;
  onMount(() => props.onOpen(el));
  return (
    <aside class="channel-thread" aria-labelledby="channel-thread" ref={el} tabIndex={-1}>
      <header>
        <BackButton class="thread-back" onClick={() => props.onClose()} />
        <h2 id="channel-thread">Thread</h2>
        <IconButton size="sm" class="thread-close" label="Close thread" onClick={() => props.onClose()}><X size={16} aria-hidden="true" /></IconButton>
      </header>
      <Show when={task()}>{(task) => <TaskHead store={props.store} nav={props.nav} task={task()} known={known()} />}</Show>
      <Show when={props.channel.on && log.standing[0]()}>{(standing) => <WhereItStands standing={standing()} from={standingFrom(standing(), store())} />}</Show>
      <Show when={props.channel.on} fallback={<p class="channel-line">{props.channel.read_only ? ARCHIVED : "This channel is off."}</p>}>
        <Talk store={props.store} nav={props.nav} channels={props.channels} channel={props.channel.id} thread={props.id} quotes={!props.channel.read_only && !deleted()} mark={props.mark} onAnswer={() => { if (!coarse()) el.querySelector("textarea")?.focus({ preventScroll: true }); }} />
        <Show when={!deleted()} fallback={<p class="channel-line">This task was deleted.</p>}>
          <Write store={props.store} channels={props.channels} channel={props.channel} thread={props.id} mention={props.mention} />
        </Show>
      </Show>
    </aside>
  );
}

// A subagent, by what its agent's program reported, and what this channel has of the
// messages to it. Nothing here comes from the subagent itself.
function SubagentPanel(props: { store: Store; nav: Nav; channels: Channels; channel: Channel; place: string; people: People | null; onOpen: (el: HTMLElement) => void; onClose: () => void }) {
  const store = useStore(props.store);
  const log = props.channels.log(props.channel.id, props.place);
  const now = createMemo(() => props.people?.running?.flatMap((agent) => agent.subagents.map((one) => ({ one, agent }))).find(({ one }) => one.id === subagentAt(props.place)));
  // It stays as it was once it ended.
  const last = createMemo<ReturnType<typeof now>>((was) => now() ?? was);
  const written = () => log.rows[0]()[0]?.message[0]().subagent;
  const name = () => (last() ? last()!.one.kind : written()?.name) || "Subagent";
  const agent = () => last()?.agent.name ?? written()?.agent;
  const user = () => last()?.agent.user_id ?? written()?.user_id;
  const mine = () => user() === store().me?.user.id;
  const closed = () => {
    if (!props.people || store().offline) return undefined;
    if (!now()) return `${name()} has ended`;
    return props.people.mention.some((m) => m.user_id === user() && (m.name === agent() || m.name.startsWith(`${agent()}/`))) ? undefined : `You can’t write to ${agent()} here`;
  };
  // A task as the form makes any, in Next, where an agent can take it, and its words
  // to the subagent in the task's thread.
  const giveTask = () => {
    const patch = { board_column: NEXT, ...(props.channel.project_id && { project_id: props.channel.project_id }) };
    const onCreated = (_: string, id: string) => {
      const task = props.store.knownTask(id);
      if (!task) return;
      const words = [task.title, task.notes?.trim()].filter(Boolean).join("\n\n");
      props.channels.post(props.channel.id, props.place, [...words].length > MAX_CHARS ? task.title : words, id);
    };
    void import("./task_editor").then((form) => form.taskEditor(props.store, { patch, onCreated }));
  };
  let el!: HTMLElement;
  onMount(() => props.onOpen(el));
  // The box that had the focus is closed now.
  createEffect(on(closed, (why) => { if (why && (document.activeElement === document.body || el.querySelector(".channel-write")?.contains(document.activeElement))) el.focus({ preventScroll: true }); }, { defer: true }));
  return (
    <aside class="channel-thread channel-subagent" aria-labelledby="channel-subagent" ref={el} tabIndex={-1}>
      <header>
        <BackButton class="thread-back" onClick={() => props.onClose()} />
        <WhoPicture name={name()} agent size="sm" />
        <h2 id="channel-subagent">{name()}</h2>
        <IconButton size="sm" class="thread-close" label={`Close ${name()}`} onClick={() => props.onClose()}><X size={16} aria-hidden="true" /></IconButton>
      </header>
      <Show when={agent()}>
        <div class="subagent-about">
          <p>Run by {agent()}{!mine() && user() ? ` for ${store().memberName(user()!)}` : ""}<Show when={!store().offline && now()?.one.waits === false && now()!.one.at}>{(at) => `, last here ${timeOf(at(), store())}`}</Show></p>
          <Show when={last()?.one.description}>{(what) => <p>“{what()}”</p>}</Show>
          <Show when={mine() && now() && props.channel.on && !props.channel.read_only}>
            <Button variant="outline" size="sm" disabled={store().offline} onClick={giveTask}>Give task</Button>
          </Show>
        </div>
      </Show>
      <Show when={props.channel.on} fallback={<p class="channel-line">{props.channel.read_only ? ARCHIVED : "This channel is off."}</p>}>
        <Talk store={props.store} nav={props.nav} channels={props.channels} channel={props.channel.id} thread={props.place} />
        <Write store={props.store} channels={props.channels} channel={props.channel} thread={props.place} mention={props.people?.mention ?? []} to={name()} closed={closed()} />
      </Show>
    </aside>
  );
}

// What a task's thread is about: its title, its column and who has it.
function TaskHead(props: { store: Store; nav: Nav; task: MessageTask; known: Task | undefined }) {
  const store = useStore(props.store);
  void loadApps(props.store);
  return (
    <div class="thread-task">
      <Show when={props.known} fallback={<h3>{props.task.title}</h3>}>{(known) => (
        <>
          <h3><button type="button" class="open-task" onClick={() => props.nav.task(props.task.id)}>{known().title}</button></h3>
          <div class="thread-fields">
            <DropdownMenu>
              <DropdownMenuTrigger as={Button} type="button" size="sm" variant="outline" class="member-picker" aria-label={`Column: ${COLUMNS[columnOf(known())]}`}>
                <span>{COLUMNS[columnOf(known())]}</span><ChevronDown size={12} aria-hidden="true" class="chev" />
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuRadioGroup value={String(columnOf(known()))} onChange={(n: string) => attempt(() => moveWithUndo(props.store, known(), { board_column: Number(n) }))}>
                  <For each={COLUMNS}>{(name, n) => <DropdownMenuRadioItem value={String(n())} closeOnSelect>{name}</DropdownMenuRadioItem>}</For>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <AssigneePicker store={props.store} id="thread-assignee" task={known()} value={whoHas(store(), known())} onChange={(to) => void assign(props.store, known(), to)} />
            <TakeBack store={props.store} task={known()} />
          </div>
        </>
      )}</Show>
      <GivenLine store={props.store} task={props.task.id} />
    </div>
  );
}

// The messages of a channel or a thread, the newest at the bottom.
function Talk(props: { store: Store; nav: Nav; channels: Channels; channel: string; thread: string | null; quotes?: boolean; open?: string | undefined; mark?: number | undefined; onThread?: (id: string, reply?: boolean) => void; onTask?: ((m: Message) => void) | undefined; onConnect?: (() => void) | undefined; onAnswer?: () => void }) {
  const store = useStore(props.store);
  const log = props.channels.log(props.channel, props.thread);
  const rows = createMemo(() => log.rows[0]().filter((row) => !props.channels.undone(row.message[0]())), [], { equals: (a, b) => a.length === b.length && a.every((row, i) => row === b[i]) });
  const [unsent] = props.channels.unsentIn(props.channel, props.thread);
  const [unseen, setUnseen] = createSignal(false);
  // The first message with a reply that the member hasn't seen, out of view.
  const [missed, setMissed] = createSignal<Waiting>();
  const [said, setSaid] = createSignal("");
  // The thread's box answers the question.
  const reply = (question: Question) => {
    props.channels.replying[1](question);
    if (props.onThread) props.onThread(question.thread ?? question.id, true);
    else props.onAnswer?.();
  };
  const quote = (id: string, text: string) => {
    const message = log.rows[0]().find((row) => row.id === id)?.message[0]();
    if (!message) return;
    props.channels.quote(props.channel, threadOf(message), { message: id, text, name: message.author.name });
    if (props.onThread) props.onThread(threadOf(message), true);
    else props.onAnswer?.();
  };
  let list!: HTMLDivElement;
  const follow = followBottom(() => list);
  const dayOfRow = (row: Row) => dayOf(new Date(row.message[0]().at), store().timezone);
  // The messages that a line with their date goes over.
  const days = createMemo(() => new Map(rows().flatMap((row, i) => (i && dayOfRow(rows()[i - 1]!) === dayOfRow(row) ? [] : [[row.id, dayOfRow(row)] as const]))));

  // The first message and how far down it is, so that older ones put above it
  // leave what is read where it is.
  let first: { id: string; top: number } | undefined;
  const find = (id: string) => list.querySelector<HTMLElement>(`[data-message="${id}"]`);
  const note = () => {
    const id = rows()[0]?.id;
    first = id ? { id, top: find(id)?.offsetTop ?? 0 } : undefined;
  };
  let asking = false;
  const older = () => {
    if (asking || !log.more[0]() || store().offline || !list.clientHeight || list.scrollTop > NEAR_TOP) return;
    asking = true;
    void log.older().finally(() => {
      asking = false;
      if (!log.error[0]()) requestAnimationFrame(older);
    });
  };
  const inView = (el: Element | null | undefined) => {
    const [at, box] = [el?.getBoundingClientRect(), list.getBoundingClientRect()];
    return !!at?.height && at.top >= box.top - 1 && at.bottom <= box.bottom + 1;
  };
  // Whether the replies to a message are on screen: the line under it that counts
  // them, or its thread.
  const shown = (one: Waiting) => {
    const row = rows().find((r) => r.id === one.id);
    if (!row || !props.open || threadOf(row.message[0]()) !== props.open) return inView(find(one.id)?.querySelector(".message-replies"));
    const thread = props.channels.log(props.channel, props.open);
    return thread.loaded[0]() && !thread.gap[0]() && thread.last[0]() >= one.last;
  };
  // Whether the member comes back now, after which the next page says what agents did
  // since. A window that sleeps hears no event for it.
  let opens = log.loaded[0]() ? 0 : Infinity;
  const back = () => {
    if (props.thread || document.hidden || !document.hasFocus()) return false;
    const away = !!log.here && Date.now() - log.here >= AWAY_MS;
    log.here = Date.now();
    if (away) {
      log.asksLeft = true;
      opens = performance.now() + OPENS_MS;
    }
    return away;
  };
  // Those lines stand under the last message from before: undefined while it isn't
  // loaded, null when there is none.
  const leftUnder = createMemo(() => {
    const left = log.left[0]();
    if (!left) return undefined;
    const at = Date.parse(left.at);
    return rows().filter((r) => Date.parse(r.message[0]().at) <= at).at(-1)?.id ?? (log.more[0]() ? undefined : null);
  });
  // The last ones, for as long as it takes them to go.
  const left = createMemo<Left | null>((was) => log.left[0]() ?? was, null);
  const lines = () => <SinceYouLeft store={props.store} left={left()!} onThread={(id) => props.onThread?.(id)} />;
  // Opens the chat at them, once, when they are above what the newest messages leave.
  const toLeft = () => {
    const el = list.querySelector<HTMLElement>(".channel-left");
    if (!log.goes || !el?.offsetHeight || !follow.atBottom()) return;
    log.goes = false;
    list.scrollTop = list.scrollHeight;
    if (el.getBoundingClientRect().top >= list.getBoundingClientRect().top) return;
    list.scrollTop = el.offsetTop - 8;
    setUnseen(true);
    scrolled();
  };
  // Else what is read keeps its place when they come or go. A computed runs before
  // the page changes.
  let held: { el: HTMLElement; top: number } | undefined;
  createComputed(on(log.left[0], () => {
    const box = list?.getBoundingClientRect();
    const el = box && [...list.querySelectorAll<HTMLElement>("[data-message]")].find((one) => one.getBoundingClientRect().bottom > box.top);
    held = el && { el, top: el.getBoundingClientRect().top };
  }, { defer: true }));

  // The member has read up to the newest message once it was in view, but not
  // past a reply that wasn't.
  const look = () => {
    if (props.thread || !log.loaded[0]()) return;
    if (back()) void log.catchUp();
    const { threads, to } = log.unread[0]();
    const here = !document.hidden && document.hasFocus();
    // Also when only replies came since it was.
    const newestSeen = (list.clientHeight && follow.atBottom()) || (rows().at(-1)?.number ?? 0) <= (log.seen.get("") ?? -1);
    if (here && !log.gap[0]() && newestSeen) log.seen.set("", log.last[0]());
    let read = Math.min(log.seen.get("") ?? 0, to);
    let next: Waiting | undefined;
    for (const one of threads) {
      if (one.last <= (log.seen.get(one.id) ?? 0)) continue;
      const now = shown(one);
      if (now && here) log.seen.set(one.id, one.last);
      else read = Math.min(read, one.first - 1);
      if (!now) next ??= one;
    }
    setMissed(next);
    if (here && read) void props.channels.read(props.channel, read);
  };
  const newest = async () => {
    const one = missed();
    if (one) {
      const lineOf = () => find(one.id)?.querySelector<HTMLElement>(".message-replies");
      if (!lineOf()) await log.around(one.number);
      const line = lineOf();
      // Nothing to go to, so it must not keep the button.
      if (!line && !log.error[0]()) log.seen.set(one.id, one.last);
      line?.scrollIntoView({ block: "center" });
      line?.focus({ preventScroll: true });
      return scrolled();
    }
    if (log.gap[0]()) void log.load();
    setUnseen(false);
    follow.reveal(true);
    list.focus({ preventScroll: true });
  };
  const scrolled = () => {
    follow.onScroll();
    note();
    if (follow.atBottom()) setUnseen(false);
    older();
    look();
  };

  // What waits for this member: all of the channel in the chat, the work on its own
  // task in a thread, where a plan's message has the plan.
  props.channels.watchCards();
  const decks = { plans: deckOf(props.store, props.channels, "plans", props.channel), check: deckOf(props.store, props.channels, "check", props.channel) };
  onCleanup(() => { if (!props.thread) for (const deck of Object.values(decks)) deck.done[1](null); });
  const waiting: Record<Kind, () => Item[]> = {
    plans: createMemo(() => (props.thread ? [] : props.channels.plans[0]().flatMap((id) => {
      const plan = props.channels.question(id);
      return plan?.channel === props.channel && plan.state === "waiting" ? [planItem(plan)] : [];
    }))),
    check: createMemo(() => props.channels.finished[0]().filter((w) => w.channel === props.channel && (!props.thread || w.task_id === props.thread)).map(workItem))
  };
  // The message that a card stands under: the last one before its newest plan or
  // work. A card that is in view stays where it is.
  const under = (kind: Kind) => createMemo<string | undefined>((was) => {
    const all = rows();
    const at = Math.max(...waiting[kind]().map((item) => Date.parse(item.at)));
    if (was && all.some((r) => r.id === was) && (at === -Infinity || inSight(untrack(() => list?.querySelector(`.channel-card[data-kind="${kind}"]`))))) return was;
    return at === -Infinity ? all.at(-1)?.id : (all.filter((r) => Date.parse(r.message[0]().at) <= at).at(-1) ?? all[0])?.id;
  });
  const inSight = (el: Element | null | undefined) => {
    const [at, box] = [el?.getBoundingClientRect(), list?.getBoundingClientRect()];
    return !!at?.height && at.top < box.bottom && at.bottom > box.top;
  };
  const places = { plans: under("plans"), check: under("check") };
  const [typing, setTyping] = createSignal<Kind | null>(null);
  const cardOf = (kind: Kind, row: string) => (
    <Show when={places[kind]() === row}>
      <Show when={!props.thread && decks[kind].done[0]()}>{(done) => <DecidedInChannel store={props.store} done={done()} />}</Show>
      <Show when={waiting[kind]().length || typing() === kind}>
        <WaitingCard store={props.store} nav={props.nav} channels={props.channels} kind={kind} channel={props.channel} items={waiting[kind]()} inThread={!!props.thread} typing={(on) => setTyping((was) => (on ? kind : was === kind ? null : was))} onThread={props.onThread && ((id) => props.onThread!(id))} />
      </Show>
    </Show>
  );

  // What agents ask more access for stands where it was asked, also once answered:
  // under the last message before it, or under "" where there is none.
  const access = props.thread ? null : props.channels.accessIn(props.channel);
  const asks = createMemo(() => {
    const { waiting, answered } = access?.() ?? { waiting: [], answered: [] };
    const under = (at: string) => rows().filter((r) => Date.parse(r.message[0]().at) <= Date.parse(at)).at(-1)?.id ?? "";
    const all = new Map<string, Ask>();
    for (const done of answered) all.set(`done:${done.id}`, { under: under(done.at), done });
    for (const card of waiting) all.set(card.id, { under: under(card.at), card });
    return all;
  });
  const asksUnder = (row: string) => (
    <For each={[...asks()].filter(([, ask]) => ask.under === row).map(([key]) => key)}>{(key) => {
      const ask = createMemo((was: Ask) => asks().get(key) ?? was, untrack(asks).get(key)!);
      return (
        <Show when={ask().card} fallback={<AccessDone store={props.store} answered={ask().done!} touched={() => void props.channels.touched(props.channel)} />}>
          {(card) => <AccessCard store={props.store} card={card()} />}
        </Show>
      );
    }}</For>
  );

  createEffect(on(rows, (now, before) => {
    if (first) list.scrollTop += (find(first.id)?.offsetTop ?? first.top) - first.top;
    const last = before?.at(-1);
    const added = last && now[0] ? now.filter((r) => r.number > last.number).map((r) => r.message[0]()) : [];
    const others = added.filter((m) => !own(store(), m));
    if (others.length) {
      setSaid(others.length > 1 ? `${others.length} new messages` : `${nameWithKind(others[0]!.author)}: ${others[0]!.brief?.goal ?? others[0]!.text}`);
      if (!follow.atBottom()) setUnseen(true);
    }
    follow.reveal(!before?.length);
    queueMicrotask(() => { note(); older(); });
  }));
  createEffect(on(log.left[0], (left) => {
    const goes = left && follow.atBottom() && performance.now() < opens;
    if (!follow.atBottom() && held?.el.isConnected) list.scrollTop += held.el.getBoundingClientRect().top - held.top;
    follow.reveal();
    if (goes) queueMicrotask(toLeft);
    else if (list.clientHeight) log.goes = false;
    note();
  }, { defer: true }));
  // On a phone a thread covered the chat.
  createEffect(on(() => props.open, (open) => { if (!open) queueMicrotask(toLeft); }, { defer: true }));
  createEffect(on(() => {
    const thread = props.open && props.channels.log(props.channel, props.open);
    return [log.last[0](), log.unread[0](), thread && [thread.last[0](), thread.loaded[0](), thread.gap[0]()]];
  }, () => queueMicrotask(look)));
  // Goes to the message that a search found, once.
  createEffect(on(() => log.loaded[0]() && props.mark, async (number) => {
    if (!number) return;
    const at = () => rows().find((r) => r.number === number);
    if (!at() && !log.error[0]()) await log.around(number);
    requestAnimationFrame(() => {
      const el = at() && find(at()!.id);
      if (!el) return;
      el.scrollIntoView({ block: "center" });
      // What loads next must not take the thread back to its end.
      follow.onScroll();
      flash(el);
    });
  }));
  createEffect(on(() => unsent().length, (now, before = 0) => { if (now > before) follow.reveal(true); }));
  createEffect(on(() => unsent().map((one) => one.error[0]()), () => follow.reveal()));
  onMount(() => {
    log.shown++;
    if (back() || !log.loaded[0]() || log.stale) void log.catchUp();
    const looks = setInterval(look, 60_000);
    onCleanup(() => clearInterval(looks));
    for (const event of ["focus", "visibilitychange"]) {
      window.addEventListener(event, look, true);
      onCleanup(() => window.removeEventListener(event, look, true));
    }
  });
  onCleanup(() => { log.shown--; });

  return (
    <div class="channel-talk">
      <div class="sr-only" role="status">{said()}</div>
      <div class="channel-log" ref={(el) => { list = el; follow.watch(el); }} onScroll={scrolled} role="group" aria-label={props.thread && !subagentAt(props.thread) ? "Thread" : "Messages"} tabIndex={0}>
        <Show when={log.loaded[0]()} fallback={<LoadState error={log.error[0]()} retry={() => void log.load()} />}>
          <Show when={rows().length || unsent().length || asks().size} fallback={<EmptyState size="line" title="No messages yet" action={props.onConnect && <Button variant="link" tone="quiet" size="sm" onClick={props.onConnect}>Connect an agent</Button>} />}>
            <Show when={leftUnder() === null}>{lines()}</Show>
            {asksUnder("")}
            <For each={rows()}>{(row) => (
              <>
                <Show when={days().get(row.id)}>{(day) => <p class="channel-day">{dayLabel(day(), dayOf(new Date(), store().timezone))}</p>}</Show>
                <MessageView store={props.store} channels={props.channels} onReply={reply} message={row.message[0]()} to={!subagentAt(props.thread)} open={!!props.open && threadOf(row.message[0]()) === props.open} onThread={props.onThread} onTask={props.onTask} />
                <Show when={leftUnder() === row.id}>{lines()}</Show>
                {cardOf("plans", row.id)}
                {cardOf("check", row.id)}
                {asksUnder(row.id)}
              </>
            )}</For>
          </Show>
          <For each={unsent()}>{(one) => <UnsentView store={props.store} one={one} retry={() => void props.channels.send(props.channel, props.thread, one)} discard={() => props.channels.discard(props.channel, props.thread, one)} />}</For>
        </Show>
      </div>
      <Show when={props.quotes && !store().offline}><QuoteBar log={() => list} onQuote={quote} /></Show>
      <Show when={missed() || unseen() || log.gap[0]()}><Button size="sm" variant="outline" class="channel-newer" onClick={() => void newest()}><ArrowDown aria-hidden="true" />New messages</Button></Show>
    </div>
  );
}

const nameWithKind = (author: Author) => (author.kind === "agent" ? `${author.name}, agent` : author.name);
const own = (store: Store, m: Message) => m.author.kind === "member" && m.author.user_id === store.me?.user.id;

function MessageView(props: { store: Store; channels: Channels; onReply: (question: Question) => void; message: Message; to: boolean; open: boolean; onThread: ((id: string, reply?: boolean) => void) | undefined; onTask: ((m: Message) => void) | undefined }) {
  const store = useStore(props.store);
  const author = () => props.message.author;
  // Whom an agent works for, when that isn't the reader.
  const member = () => (author().member && author().user_id !== store().me?.user.id ? author().member : null);
  const question = () => props.message.question && props.channels.question(props.message.id);
  const plan = () => { const q = question(); return q && q.kind === "plan" ? q : undefined; };
  const known = () => (props.message.task ? store().knownTask(props.message.task.id) : undefined);
  const closed = () => { const status = (known() ?? props.message.task)?.status; return !!status && isClosed({ status }); };
  const column = () => {
    const task = known() ?? props.message.task;
    return task?.status ? COLUMNS[columnOf({ status: task.status, ...(task.board_column != null && { board_column: task.board_column }) })] : null;
  };
  return (
    <article class="message" data-message={props.message.id} data-agent={author().kind === "agent" ? "" : undefined} data-open={props.open ? "" : undefined}>
      <WhoPicture name={author().name} agent={author().kind === "agent"} />
      <div class="message-main">
        <header>
          <b>{author().name}<Show when={author().kind === "agent"}><span class="sr-only">, agent</span></Show></b>
          <Show when={member()}><span>for {member()}</span></Show>
          <Show when={!plan() && question()}>{(question) => <span>{askWord(question())}</span>}</Show>
          <time dateTime={props.message.at}>{store().clock(props.message.at)}</time>
          <Show when={props.onTask && !store().offline}>
            <span class="message-actions">
              <Show when={!props.message.replies}>
                <IconButton size="sm" label={question() ? "Open thread" : `Reply to ${author().name}`} title={question() ? "Open thread" : "Reply"} onClick={() => props.onThread!(threadOf(props.message), true)}><Reply size={16} aria-hidden="true" /></IconButton>
              </Show>
              <Show when={!props.message.task}>
                <IconButton size="sm" label={`Make a task of the message by ${author().name}`} title="Make a task" onClick={() => props.onTask!(props.message)}><CircleCheck size={16} aria-hidden="true" /></IconButton>
              </Show>
            </span>
          </Show>
        </header>
        <Show when={props.to && props.message.subagent && !props.message.subagent.answers && props.message.subagent}>{(to) => <p class="message-to">To {to().name}, run by {to().agent}</p>}</Show>
        <Show when={props.message.quote}>{(quote) => <QuoteView quote={quote()} />}</Show>
        <Show when={question()} fallback={
          <Show when={props.message.brief} fallback={
            // A choice is the asking agent's words, so it is only text.
            <Show when={props.message.picked} fallback={<Text text={props.message.text} names={props.message.mentions} />}><p class="message-text prose as-text">{props.message.text}</p></Show>
          }>{(brief) => <BriefView brief={brief()} short={!!props.onThread} />}</Show>
        }>{(question) => (
          <Show when={plan()} fallback={<QuestionCard store={props.store} channels={props.channels} question={question()} inThread={!props.onThread} onReply={() => props.onReply(question())} />}>
            {(plan) => <PlanView store={props.store} channels={props.channels} plan={plan()} inThread={!props.onThread} />}
          </Show>
        )}</Show>
        <Show when={props.message.subagent?.ended && props.message.subagent}>{(to) => <p class="message-to">{to().name} ended before {to().agent} got this</p>}</Show>
        <Show when={props.onThread && props.message.task}>{(task) => (
          <Chip size="md" class="message-task" onClick={() => props.onThread!(task().id)}>
            <Dynamic component={closed() ? CircleCheck : Circle} size={16} aria-hidden="true" /><span class="name" data-closed={closed() ? "" : undefined}>{known()?.title ?? task().title ?? "Deleted task"}</span><Show when={column()}><span class="message-column">{column()}</span></Show>
          </Chip>
        )}</Show>
        <Show when={props.onThread && props.message.replies}>{(n) => (
          <button type="button" class="message-replies" onClick={() => props.onThread!(threadOf(props.message))}>
            <b>{n() === 1 ? "1 reply" : `${n()} replies`}</b><Show when={props.message.last_reply_at}>{(at) => <span>Last at {timeOf(at(), store())}</span>}</Show>
          </button>
        )}</Show>
      </div>
    </article>
  );
}

// An agent's words that the message is about.
const QuoteView = (props: { quote: Quote }) => (
  <div class="message-text prose"><blockquote><span class="sr-only">{props.quote.name} wrote: </span>{props.quote.text}</blockquote></div>
);

// What an agent was given to do, as plain text: the chat has the goal, the task's
// thread all of it. A member gives only the goal.
function BriefView(props: { brief: Brief; short: boolean }) {
  return (
    <Show when={!props.short} fallback={<p class="message-text prose as-text">{props.brief.goal}</p>}>
      <div class="message-text prose message-brief">
        <p>Given to {props.brief.agent}</p>
        <dl>
          <For each={[["Goal", props.brief.goal], ["Settled", props.brief.settled], ["How to check", props.brief.check], ["When to ask", props.brief.stop]].filter(([, text]) => text)}>{([label, text]) => <><dt>{label}</dt><dd class="as-text">{text}</dd></>}</For>
        </dl>
      </div>
    </Show>
  );
}

function UnsentView(props: { store: Store; one: Unsent; retry: () => void; discard: () => void }) {
  const store = useStore(props.store);
  const name = () => store().me?.user.name ?? "";
  return (
    <article class="message unsent">
      <WhoPicture name={name()} agent={false} />
      <div class="message-main">
        <header><b>{name()}</b></header>
        <Show when={props.one.quote}>{(quote) => <QuoteView quote={quote()} />}</Show>
        <Text text={props.one.text} names={[]} />
        <Show when={props.one.error[0]()}>{(why) => (
          <div class="draft-error" role="alert">
            <span>{why()}</span>
            <Button variant="link" size="sm" onClick={props.retry}>Try again</Button>
            <Button variant="link" size="sm" onClick={props.discard}>Discard</Button>
          </div>
        )}</Show>
      </div>
    </article>
  );
}

// A message's Markdown, with whom it mentions in bold.
function Text(props: { text: string; names: string[] }) {
  const html = createMemo(() => renderMessage(props.text));
  return <div class="message-text prose" innerHTML={html()} ref={(el) => createEffect(() => { html(); boldNames(el, props.names); })} />;
}

function boldNames(el: HTMLElement, names: string[]) {
  if (!names.length) return;
  const wanted = new RegExp(`@(?:${[...names].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\p{L}\\p{N}])`, "giu");
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const texts: globalThis.Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (!n.parentElement?.closest("code, pre, a, b.mention")) texts.push(n as globalThis.Text);
  for (const text of texts) {
    for (const found of [...text.data.matchAll(wanted)].reverse()) {
      const bold = document.createElement("b");
      bold.className = "mention";
      text.splitText(found.index + found[0].length);
      bold.append(text.splitText(found.index));
      text.after(bold);
    }
  }
}

const folded = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function Write(props: { store: Store; channels: Channels; channel: Channel; thread: string | null; mention: Mentionable[]; above?: () => Question | undefined; to?: string; closed?: string | undefined }) {
  const store = useStore(props.store);
  const { channels } = props;
  const draft = channels.draft(props.channel.id, props.thread);
  // The question that the chat's box answers: the one above it, unless a message was
  // begun or the member turned the box back. Words typed for one that ended, or that
  // shows elsewhere now, stay its answer, and the box is still its while it is sent.
  const [sending, setSending] = createSignal<string>();
  const above = createMemo<Question | undefined>((last) => {
    const busy = sending();
    if (busy) return channels.question(busy);
    const now = props.above?.();
    const was = last && channels.question(last.id);
    if (was && was.id !== now?.id && (!now || was.state !== "waiting") && channels.answerTo(was)[0]().trim()) return was;
    return now && (channels.answerTo(now)[0]().trim() || (!draft[0]().trim() && !channels.aside[0]().has(now.id))) ? now : undefined;
  });
  const aboveId = createMemo(() => above()?.id);
  // Turned back for one question, the box answers the next.
  createEffect(on(() => props.above?.()?.id, (id, was: string | undefined) => {
    if (id && was && id !== was) channels.aside[1]((all) => new Set([...all].filter((one) => one !== was)));
    return id ?? was;
  }));
  const text = () => { const q = above(); return q ? channels.answerTo(q) : draft; };
  const count = createMemo(() => [...text()[0]().trim()].length);
  const coarse = useMedia(COARSE);
  // The "@" before the caret and what is typed after it.
  const [typed, setTyped] = signalPer<{ from: number; query: string } | null>(aboveId, null);
  const [index, setIndex] = createSignal(0);
  let input!: HTMLTextAreaElement;
  const choices = createMemo(() => {
    const at = typed();
    if (!at) return [];
    const query = folded(at.query);
    const starts = (m: Mentionable) => folded(m.name).startsWith(query);
    return props.mention.filter((m) => (m.member || m.user_id !== store().me?.user.id) && (starts(m) || folded(m.name).includes(` ${query}`)))
      .sort((a, b) => Number(starts(b)) - Number(starts(a))).slice(0, 50);
  });
  const changed = (text: string, caret: number) => {
    const found = /(?:^|[^\p{L}\p{N}])@([^@\n]{0,120})$/u.exec(text.slice(0, caret));
    setIndex(0);
    setTyped(found ? { from: caret - found[1]!.length - 1, query: found[1]! } : null);
  };
  // What is typed to answer `q` becomes a message.
  const asMessage = (q: Question) => batch(() => {
    channels.aside[1]((all) => new Set([...all, q.id]));
    channels.moveWords(channels.answerTo(q), draft);
  });
  const pick = (i: number) => {
    const at = typed();
    const name = choices()[i]?.name;
    if (!at || !name) return;
    input.setRangeText(`@${name} `, at.from, at.from + 1 + at.query.length, "end");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    setTyped(null);
    // Words that start with somebody else's name are a message to them.
    const q = above();
    if (!q || name === q.agent || input.value.slice(0, at.from).trim()) return;
    const caret = input.selectionStart;
    asMessage(q);
    if (input.value === untrack(draft[0])) input.setSelectionRange(caret, caret);
  };
  // Heard before the box's own keys, which would send on Enter.
  const keys = (e: KeyboardEvent) => {
    if (!choices().length || e.isComposing) return;
    const to = stepIndex(e.key, index(), choices().length);
    if (to != null) setIndex(to);
    else if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") pick(index());
    else if (e.key === "Escape") setTyped(null);
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  // The question that the box answers. Words typed for one that ended stay its
  // answer, which the server refuses, and don't become an ordinary reply.
  const answering = () => {
    const id = props.channels.replying[0]()?.id;
    const question = id ? props.channels.question(id) : undefined;
    return question?.channel === props.channel.id && (question.thread ?? question.id) === props.thread ? question : undefined;
  };
  const quote = () => (props.thread && !props.to && !answering() ? channels.quoted(props.channel.id, props.thread) : undefined);
  createEffect(() => {
    const question = answering();
    if (question && question.state !== "waiting" && !untrack(draft[0]).trim()) props.channels.replying[1](null);
  });
  // Set as the member sends, before the box empties.
  let to: string | undefined;
  const start = () => {
    setSending(to = aboveId());
    // Nothing was sent.
    nextTask(() => { if (!answers) setSending(undefined); });
  };
  let answers = 0;
  const answerIt = async (q: Question, text: string) => {
    answers++;
    try {
      if (q.state !== "waiting" || !await answerAbove(props.store, channels, input, q, { text })) return false;
      // What was typed meanwhile is a message.
      if (untrack(channels.answerTo(q)[0]).trim()) channels.moveWords(channels.answerTo(q), draft);
      return true;
    } finally {
      // After the box took back words that weren't sent.
      nextTask(() => { if (!--answers) setSending(undefined); });
    }
  };
  // Answers false for a text that wasn't sent, which then stays in the box.
  const send = (text: string) => {
    text = text.trim();
    if ([...text].length > MAX_CHARS) return Promise.resolve(false);
    const one = to && channels.question(to);
    if (one) return answerIt(one, text);
    const question = answering();
    if (question) return props.channels.answer(question, { text });
    const about = quote();
    props.channels.post(props.channel.id, props.thread, text, undefined, about);
    if (about) channels.quote(props.channel.id, props.thread!, null);
  };
  const label = () => (props.to ? `Message ${props.to}` : above() ?`Reply to ${above()!.agent}` : answering() ? "Answer" : props.thread ? "Reply" : "Message");
  const stop = () => {
    const q = above();
    if (q) asMessage(q);
    else if (quote()) channels.quote(props.channel.id, props.thread!, null);
    else channels.replying[1](null);
    input.focus();
  };
  return (
    <Show when={!props.channel.read_only} fallback={<p class="channel-line">{ARCHIVED}</p>}>
      <fieldset class="channel-write" data-bottom-chrome disabled={store().offline || !!props.closed}>
        <Composer placeholder={label()} label={above() ? `${label()}: ${above()!.text}` : props.thread ? label() : `Message ${nameOf(store(), props.channel)}`} text={text()} onStart={start} onSend={send as (text: string) => Promise<boolean>} onChange={changed}
          ref={(el) => { input = el; el.addEventListener("keydown", keys); el.addEventListener("blur", () => setTyped(null)); }}
          onEscape={(answering() ?? above() ?? quote()) && stop}
          context={context(store().offline, count(), props.closed) ??((answering() ?? above()) && <><p><Show when={above()} fallback={answering()?.text}>{(q) => <><span class="write-asked">{q().text}</span><Show when={q().state !== "waiting"}><span role="alert">{GONE}</span></Show></>}</Show></p><IconButton label="Stop answering" size="sm" onClick={stop}><X size={16} aria-hidden="true" /></IconButton></>)
            ?? (quote() && <><p>“{quote()!.text}”</p><IconButton label="Remove quote" size="sm" onClick={stop}><X size={16} aria-hidden="true" /></IconButton></>)} />
      </fieldset>
      <Show when={choices().length}>
        <Portal>
          <CaretMenu label="Mention" items={choices()} index={index()} onHover={setIndex} onPick={pick} anchor={coarse() ? null : input}
            row={(m) => <><span class="ref-title">{m.name}</span><Show when={m.member && m.user_id !== store().me?.user.id}><span class="ref-sub">for {m.member}</span></Show></>} />
        </Portal>
      </Show>
    </Show>
  );
}

function context(offline: boolean, count: number, closed?: string): JSX.Element {
  if (offline) return <p class="channel-offline"><CloudOff size={16} aria-hidden="true" />Offline</p>;
  if (closed) return <p role="status">{closed}</p>;
  if (count > MAX_CHARS) return <p role="status">{count.toLocaleString("en")} characters. A message can have at most {MAX_CHARS.toLocaleString("en")}.</p>;
  return undefined;
}

export function channelsScreen(store: Store, nav: Nav, path: string) {
  const [route, setRoute] = createSignal(path);
  const replace = (to: string) => {
    nav.replace(to);
    setRoute(to);
  };
  const screen = mountScreen(() => <ChannelsScreen store={store} nav={nav} route={route} replace={replace} />, "page wide channels-page");
  return {
    ...screen,
    show: (to: string) => {
      if (to.split("/")[0] !== "channels") return false;
      setRoute(to);
      return true;
    },
    focus: () => {
      const box = screen.el.querySelector<HTMLElement>(".channel-write textarea");
      box?.focus();
      return !!box;
    }
  };
}
