// Today's Needs you tab: what waits for the person, one card each. Changes
// the AI or a workflow proposed (one set per run), questions it asked,
// extensions' questions, people an answer named, tasks the journal sweep
// found and entries waiting to be filed. A D E J K act on the card in focus.
import { createMemo, createResource, createSignal, For, lazy, onCleanup, onMount, Show, Suspense } from "solid-js";
import { X } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { AiAction, AiContext } from "../types";
import type { FileFound } from "../capture";
import type { ExtensionHost, TrayOffer } from "../extensions/host";
import { hostFor } from "../extensions/hosts";
import { attempt } from "../notify";
import { kindSummary, summaryText, type Verb } from "../ai_session";
import { noteTitle } from "../format";
import { askLater, dismissAskLater } from "../ask_later";
import { isTyping } from "../keys";
import { agentGroups, dropPaused, dropRemoteQuestion, heldSets, openQuestions, pausedWorkflows, proposalSets, putBack, refreshNeeds, remoteQuestions, setTrayAnswering, todayOf, type AgentGroup, type PausedWorkflow } from "../needs";
import { failingWatches, refreshWatches } from "../web_watches";
import { FailingWatches } from "./failing_watch";
import { followUps, refreshFollowUps, refreshStuck, stuckTasks } from "../task_agents";
import { FollowUpCard, StuckCard } from "./stuck_tasks";
import { Button } from "~/ui/button";
import { ChangeSet } from "~/ui/change-set";
import { EmptyState } from "~/ui/empty-state";
import { IconButton } from "~/ui/icon-button";
import { InstructionsDiff } from "~/ui/instructions-diff";
import { MoreMenu } from "./settings/row";

import "../styles/needs_you.css";

// A group of small suggestions shows this many until asked for the rest.
const SHOWN = 3;

export default function NeedsYou(props: { store: Store; nav: Nav }) {
  const store = useStore(props.store);
  onMount(() => {
    void refreshNeeds(props.store);
    void refreshWatches(props.store);
    void refreshStuck(props.store);
    void refreshFollowUps(props.store);
    document.addEventListener("keydown", onKey);
    onCleanup(() => document.removeEventListener("keydown", onKey));
  });
  const host = () => (store(), hostFor(props.store));
  const today = () => (store(), todayOf(props.store));
  const sets = createMemo(() => (store(), proposalSets(props.store)));
  const held = createMemo(() => (store(), heldSets(props.store)));
  const stuck = () => (store(), stuckTasks(props.store));
  const drafts = () => (store(), followUps(props.store));
  const groups = createMemo(() => agentGroups(sets(), held(), stuck(), drafts()));
  const asked = () => (store(), openQuestions(props.store));
  const remote = () => (store(), remoteQuestions(props.store));
  const paused = () => (store(), pausedWorkflows(props.store));
  const offers = () => host()?.trayRows(today()) ?? [];
  const people = () => host()?.peopleProposals(today()) ?? [];
  // Mounted from the first proposal on, so the Added line and its Undo
  // outlive the proposal.
  const proposing = createMemo((was: boolean) => was || people().length > 0, false);
  const chat = () => (store(), props.store.captureChat);
  // Added and filed ones stay, as a done line with Undo.
  const found = () => chat().found;
  const toFile = () => chat().toFile;
  const PeopleProposals = lazy(() => (hostFor(props.store) as ExtensionHost).peopleProposalView());
  const asks = () => askLater(props.store);
  const noteTitleOf = (id: string) => {
    const page = props.store.pages.get(id) ?? [...props.store.pages.values()].find((p) => props.store.serverId(p.id) === id);
    return page ? noteTitle(page) : "a note";
  };
  const empty = () => !sets().length && !held().length && !asked().length && !remote().length && !paused().length && !offers().length && !proposing() && !found().length && !toFile().length && !(store(), failingWatches(props.store)).length && !asks().length && !stuck().length && !drafts().length;

  let list!: HTMLDivElement;
  const cards = () => [...list.querySelectorAll<HTMLElement>("[data-need]")];
  const current = () => cards().find((c) => c.contains(document.activeElement)) ?? null;
  const press = (selector: string) => {
    const card = current() ?? cards()[0];
    card?.querySelector<HTMLButtonElement>(selector)?.click();
  };
  // Keys work from anywhere on Today's page, such as the tab just clicked,
  // but not from another pane or a dialog.
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
    const scope = list.closest(".page") ?? list;
    if (!(e.target === document.body || (e.target instanceof Node && scope.contains(e.target)))) return;
    const key = e.key.toLowerCase();
    if (key === "j" || key === "k") {
      const all = cards();
      const at = current();
      const i = at ? all.indexOf(at) : -1;
      all[Math.max(0, Math.min(all.length - 1, key === "j" ? i + 1 : i < 0 ? 0 : i - 1))]?.focus();
    } else if (key === "a") press("[data-key=a], .uc-decide .accept");
    else if (key === "d") press("[data-key=d], .uc-decide button:last-child");
    else if (key === "e") press("[data-key=e]");
    else return;
    e.preventDefault();
  };

  return (
    <div class="needs" ref={list}>
      <Show when={!empty()} fallback={<EmptyState title="Nothing needs you" />}>
        <For each={groups()}>{(group) => <AgentSets store={props.store} nav={props.nav} group={group} />}</For>
        <For each={asked()}>{(run) => (
          <Asked title={run.question!.text} from="AI" options={run.question!.options}
            answer={(text) => props.store.ai.ask(text, {} as AiContext, props.store.ai.threads.find((t) => t.runs.includes(run))?.id)}
            open={() => props.nav.ai?.()} />
        )}</For>
        <For each={remote()}>{(q) => (
          <Asked title={q.question.text} from={q.workflow_name ?? "AI"} options={q.question.options}
            answer={async (text) => {
              const run = await props.store.api.aiRun(text, {} as AiContext, q.conversation_id);
              dropRemoteQuestion(q.id);
              props.store.ai.track(run);
              return true;
            }} />
        )}</For>
        <For each={paused()}>{(w) => <Paused store={props.store} nav={props.nav} workflow={w} />}</For>
        <FailingWatches store={props.store} />
        <For each={offers()}>{(offer) => <Offer store={props.store} offer={offer} today={today()} />}</For>
        <Show when={proposing() ? host() : null}>{(h) => (
          <section class="needs-card" data-need tabindex="-1" aria-label="People to add">
            <Suspense><PeopleProposals store={props.store} host={h()} proposals={people()} go={(route) => props.nav.go(route)} /></Suspense>
          </section>
        )}</Show>
        <Group title="Tasks from your journal" items={found()}
          label={(f) => f.title} detail={(f) => f.quote}
          done={(f) => (f.added ? `Added “${f.title}”` : null)}
          add={(f) => props.store.captureChat.addFound(f.key)} dismiss={(f) => props.store.captureChat.dismissFound(f.key)}
          undo={(f) => props.store.captureChat.dismissFound(f.key)} />
        <Group title="Entries to file" items={toFile()}
          label={(f) => `${f.block.title} in ${filingPlace(props.store, f)}`} detail={(f) => f.entry.text}
          done={(f) => (f.filed ? `Filed “${f.block.title}” in ${filingPlace(props.store, f)}` : null)}
          add={(f) => props.store.captureChat.addFiling(f.key)} dismiss={(f) => props.store.captureChat.dismissFiling(f.key)}
          undo={(f) => props.store.captureChat.dismissFiling(f.key, (id) => props.nav.page(id))} />
        <Group title="Suggestions to answer" items={asks()} action="Open"
          label={(a) => `${a.label} in ${noteTitleOf(a.pageId)}`} detail={(a) => a.text} done={() => null}
          add={async (a) => props.nav.page(a.pageId)} dismiss={async (a) => dismissAskLater(props.store, a)}
          undo={async () => {}} />
      </Show>
    </div>
  );
}

// One agent's sets under its name, three until asked for the rest, then
// the sets the Reviewer held back, behind Show. Sets of no agent stand
// alone, as before.
function AgentSets(props: { store: Store; nav: Nav; group: AgentGroup }) {
  const [all, setAll] = createSignal(false);
  const [showHeld, setShowHeld] = createSignal(false);
  const more = () => (all() ? 0 : Math.max(0, props.group.sets.length - SHOWN));
  const shown = () => (more() ? props.group.sets.slice(0, SHOWN) : props.group.sets);
  const card = (set: AiAction[], held = false) => (held || !set.every(isTalk)
    ? <ProposalCard store={props.store} nav={props.nav} actions={set} held={held} />
    : <TalkRows store={props.store} actions={set} />);
  const stuck = () => <>
    <For each={props.group.stuck}>{(item) => <StuckCard store={props.store} item={item} today={todayOf(props.store)} open={(id) => props.nav.task(id)} />}</For>
    <For each={props.group.followUps}>{(item) => <FollowUpCard store={props.store} item={item} today={todayOf(props.store)} open={(id) => props.nav.task(id)} />}</For>
  </>;
  return (
    <Show when={props.group.agent} fallback={<>{stuck()}<For each={props.group.sets}>{(set) => card(set)}</For></>}>{(agent) => (
      <section class="needs-group" aria-label={agent().name}>
        <h2 class="needs-agent"><span class="needs-dot" aria-hidden="true" />{agent().name}</h2>
        {stuck()}
        <For each={shown()}>{(set) => card(set)}</For>
        <Show when={more() || props.group.held.length}>
          <p class="needs-foot">
            <Show when={more()}>
              <Button variant="link" size="sm" class="h-auto p-0" onClick={() => setAll(true)}>+{more()} more</Button>
            </Show>
            <Show when={props.group.held.length}>
              <span class="needs-held">
                Reviewer held back {props.group.held.length}
                <Button variant="link" size="sm" class="h-auto p-0" aria-expanded={showHeld()} onClick={() => setShowHeld(!showHeld())}>{showHeld() ? "Hide" : "Show"}</Button>
              </span>
            </Show>
          </p>
        </Show>
        <Show when={showHeld()}><For each={props.group.held}>{(set) => card(set, true)}</For></Show>
      </section>
    )}</Show>
  );
}

// The Reviewer's line on a card: why it held the set back, why it put
// another agent's changes in it, or, when it may not hold, what it found.
function reviewLine(actions: AiAction[], held: boolean): string | null {
  const own = actions[0]?.review;
  if (held) return own?.reason ?? null;
  const merged = actions.find((a) => a.review?.held && a.review.kind === "merged");
  if (merged?.review) return `With ${merged.agent?.name ?? "another agent"}'s changes: ${merged.review.reason}`;
  return own && !own.held ? `Reviewer: ${own.reason}` : null;
}

// One run's proposed changes, decided together. `held`: the Reviewer held
// it back, so it says why and can be put back in Needs you.
function ProposalCard(props: { store: Store; nav: Nav; actions: AiAction[]; held?: boolean }) {
  const store = useStore(props.store);
  const [why, setWhy] = createSignal(false);
  const review = () => reviewLine(props.actions, !!props.held);
  const [returning, setReturning] = createSignal(false);
  // The held set, or the set merged into this card, which Restore separates.
  const held = () => props.actions.filter((a) => a.review?.held && a.review.receipt_id);
  const back = async () => {
    setReturning(true);
    try { await attempt(() => putBack(props.store, held())); } finally { setReturning(false); }
  };
  const actions = () => (store(), props.actions.map((a) => props.store.ai.latest(a)));
  const first = () => props.actions[0];
  const from = () => first().workflow_name ?? first().client ?? "AI";
  const [reply] = createResource(() => (why() ? first().run_id : null), (id) => props.store.api.aiRunStatus(id).then((r) => r.reply).catch(() => null));
  const [busy, setBusy] = createSignal(false);
  const decide = async (list: AiAction[], verb: Verb) => {
    setBusy(true);
    try { await props.store.ai.bulk(`needs:${first().run_id ?? first().id}`, list, verb); } finally { setBusy(false); }
  };
  return (
    <section class="needs-card needs-set" data-need tabindex="-1">
      <Show when={first().booking} fallback={
        <p class="needs-from">{from()}
          <Button variant="link" size="sm" tone="quiet" class="h-auto p-0" aria-expanded={why()} onClick={() => setWhy(!why())}>Why?</Button>
          <button type="button" hidden data-key="e" onClick={() => props.nav.ai?.()} />
        </p>
      }>{(title) => <p class="needs-from">{title()}</p>}</Show>
      <Show when={why()}>
        <p class="needs-why">{reply.loading ? "" : reply() || (first().workflow_name ? `The workflow ${first().workflow_name} proposed these.` : "The AI didn't say why.")}</p>
      </Show>
      <Show when={review()}>{(line) => (
        <p class="needs-review">
          <span>{line()}</span>
          <Show when={held().length}>
            <Button variant="link" size="sm" class="h-auto p-0" disabled={returning()} onClick={back}>Restore</Button>
          </Show>
        </p>
      )}</Show>
      <ChangeSet label={kindSummary(actions())} actions={actions()} busy={busy()} decide={decide}
        item={(a, tick) => (
          <li class="needs-change" data-status={a.status}>{tick}
            <span class="needs-change-text">{summaryText(a)}
              <Show when={first().booking && bookingMessage(a)}>{(text) => <VisitorMessage text={text()} />}</Show>
              <Show when={a.tool === "workflows_tune"}>
                <InstructionsDiff before={String(a.arguments.before ?? "")} after={String(a.arguments.instructions ?? "")} />
              </Show>
            </span>
          </li>
        )} />
    </section>
  );
}

// A talk a workflow found in a note, such as People pages' "Maya Chen ·
// last talked about: budget, 18 Dec": one row each, not a change set. An
// added one leaves; Activity keeps its Undo.
const isTalk = (a: AiAction) => a.tool === "people_log_interaction" && !!a.workflow_name;

function TalkRows(props: { store: Store; actions: AiAction[] }) {
  const store = useStore(props.store);
  const shown = () => (store(), props.actions.map((a) => props.store.ai.latest(a)).filter((a) => a.status === "proposed"));
  const decide = (a: AiAction, verb: Verb) => attempt(() => props.store.ai.bulk(`needs:${a.id}`, [a], verb));
  return (
    <For each={shown()}>{(a) => (
      <div class="needs-card needs-small" data-need tabindex="-1">
        <span class="needs-text">{summaryText(a)}</span>
        <Button variant="outline" size="sm" data-key="a" onClick={() => decide(a, "apply")}>Add</Button>
        <IconButton label={`Dismiss ${summaryText(a)}`} size="sm" data-key="d" onClick={() => decide(a, "reject")}><X size={14} aria-hidden="true" /></IconButton>
      </div>
    )}</For>
  );
}

// The message a booking page's visitor wrote, which the request keeps as
// the quoted lines that end the event's description.
function bookingMessage(action: AiAction): string | null {
  const description = action.arguments?.description;
  if (typeof description !== "string") return null;
  const lines = description.replace(/\n+$/, "").split("\n");
  let start = lines.length;
  while (start > 0 && lines[start - 1].startsWith("> ")) start--;
  const quoted = lines.slice(start).map((line) => line.slice(2));
  return start > 0 && lines[start - 1] === "" && quoted.join("").trim() ? quoted.join("\n") : null;
}

// Outside text, so shown as text only: two lines, the rest on More.
function VisitorMessage(props: { text: string }) {
  const [open, setOpen] = createSignal(false);
  const [long, setLong] = createSignal(false);
  let line!: HTMLSpanElement;
  onMount(() => setLong(line.scrollHeight > line.clientHeight + 1));
  return (
    <span class="needs-message" data-untrusted="true">
      <span ref={line} class="needs-message-text" data-open={open() ? "true" : undefined}>{props.text}</span>
      <Show when={long() || open()}>
        <Button variant="link" size="sm" tone="quiet" class="h-auto p-0" aria-expanded={open()} onClick={() => setOpen(!open())}>{open() ? "Less" : "More"}</Button>
      </Show>
    </span>
  );
}

// A question the AI asked, with its suggested answers as buttons.
function Asked(props: { title: string; from: string; options: string[]; answer: (text: string) => Promise<boolean>; open?: () => void }) {
  const [busy, setBusy] = createSignal(false);
  const send = async (text: string) => {
    setBusy(true);
    try { await attempt(() => props.answer(text)); } finally { setBusy(false); }
  };
  return (
    <section class="needs-card" data-need tabindex="-1">
      <p class="needs-from">{props.from} asks</p>
      <p class="needs-question">{props.title}</p>
      <div class="needs-actions">
        <For each={props.options}>{(option, i) => (
          <Button variant="outline" size="sm" disabled={busy()} data-key={i() === 0 ? "a" : undefined} onClick={() => send(option)}>{option}</Button>
        )}</For>
        <Show when={props.open}><Button variant="ghost" size="sm" data-key="e" onClick={() => props.open?.()}>Reply</Button></Show>
      </div>
    </section>
  );
}

// A workflow paused after 3 failed runs in a row: Resume turns it back on.
function Paused(props: { store: Store; nav: Nav; workflow: PausedWorkflow }) {
  const [busy, setBusy] = createSignal(false);
  const resume = async () => {
    setBusy(true);
    try {
      if (await attempt(() => props.store.api.updateWorkflow(props.workflow.id, { enabled: true }))) dropPaused(props.workflow.id);
    } finally { setBusy(false); }
  };
  return (
    <section class="needs-card" data-need tabindex="-1">
      <p class="needs-from">{props.workflow.workflow_name} paused after 3 failed runs</p>
      <Show when={props.workflow.error}><p class="needs-why">{props.workflow.error}</p></Show>
      <div class="needs-actions">
        <Button variant="outline" size="sm" disabled={busy()} data-key="a" onClick={resume}>Resume</Button>
        <Button variant="ghost" size="sm" data-key="e" onClick={() => props.nav.go(`workflows?workflow=${props.workflow.id}`)}>Runs</Button>
      </div>
    </section>
  );
}

// An extension's question: Answer turns Today's box to it.
function Offer(props: { store: Store; offer: TrayOffer; today: string }) {
  const host = () => hostFor(props.store) as ExtensionHost;
  return (
    <section class="needs-card needs-small" data-need tabindex="-1" data-extension={props.offer.extensionId}>
      <span class="needs-text"><span class="needs-from">{props.offer.extensionName} asks</span> {props.offer.text}</span>
      <Button variant="outline" size="sm" data-key="a" onClick={() => setTrayAnswering({ extensionId: props.offer.extensionId, id: props.offer.id })}>Answer</Button>
      <IconButton label="Not now" size="sm" data-key="d" onClick={() => host().trayNotNow(props.offer.extensionId, props.offer.id, props.today)}><X size={14} aria-hidden="true" /></IconButton>
      <MoreMenu label={`${props.offer.extensionName} questions`} actions={[{ label: "Stop asking", run: () => host().trayStop(props.offer.extensionId) }]} />
    </section>
  );
}

// Small suggestions of one kind, three at a time, with Add all and Dismiss
// all. One added or filed shows `done` and Undo in its place.
function Group<T>(props: {
  title: string;
  items: T[];
  label: (item: T) => string;
  detail: (item: T) => string;
  done: (item: T) => string | null;
  add: (item: T) => Promise<unknown>;
  dismiss: (item: T) => Promise<unknown>;
  undo: (item: T) => Promise<unknown>;
  // The item's action when it is not Add; such a group has no "all" actions.
  action?: string;
}) {
  const [all, setAll] = createSignal(false);
  const shown = () => (all() ? props.items : props.items.slice(0, SHOWN));
  const pending = () => props.items.filter((item) => !props.done(item));
  const every = (run: (item: T) => Promise<unknown>) => attempt(async () => { for (const item of pending()) await run(item); });
  return (
    <Show when={props.items.length}>
      <section class="needs-group" aria-label={props.title}>
        <div class="needs-group-head">
          <h2>{props.title}</h2>
          <Show when={!props.action && pending().length > 1}>
            <Button variant="ghost" size="sm" onClick={() => every(props.add)}>Add all</Button>
            <Button variant="ghost" size="sm" onClick={() => every(props.dismiss)}>Dismiss all</Button>
          </Show>
        </div>
        <For each={shown()}>{(item) => (
          <Show when={props.done(item)} fallback={
            <div class="needs-card needs-small" data-need tabindex="-1">
              <span class="needs-text" title={props.detail(item)}>{props.label(item)}</span>
              <Button variant="outline" size="sm" data-key="a" onClick={() => attempt(() => props.add(item))}>{props.action ?? "Add"}</Button>
              <IconButton label={`Dismiss ${props.label(item)}`} size="sm" data-key="d" onClick={() => attempt(() => props.dismiss(item))}><X size={14} aria-hidden="true" /></IconButton>
            </div>
          }>{(text) => (
            <p class="needs-done" aria-live="polite">
              <span>{text()}</span>
              <Button variant="link" size="sm" class="h-auto p-0" onClick={() => attempt(() => props.undo(item))}>Undo</Button>
            </p>
          )}</Show>
        )}</For>
        <Show when={!all() && props.items.length > SHOWN}>
          <Button variant="link" size="sm" class="h-auto p-0" onClick={() => setAll(true)}>{props.items.length - SHOWN} more</Button>
        </Show>
      </section>
    </Show>
  );
}

// Where an entry held unfiled would go.
function filingPlace(store: Store, item: FileFound) {
  const { kind, destination_id: id } = item.block;
  if (kind === "recipe") return "Recipes";
  if (kind === "project") return (id && store.projects.get(id)?.name) || "a project";
  const page = id ? store.pages.get(id) ?? [...store.pages.values()].find((p) => store.serverId(p.id) === id) : undefined;
  return page ? noteTitle(page) : "the top level";
}

