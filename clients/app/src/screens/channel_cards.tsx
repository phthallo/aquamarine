// The card for a channel's plans that wait for the member's yes, and the one for
// its finished work: one component in Needs you, in the chat and in a thread. All
// that agents wrote in it is only ever text.
import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, onMount, Show, untrack, type Accessor } from "solid-js";
import { lazy } from "../lazy";
import { Button } from "~/ui/button";
import { Composer } from "~/ui/composer";
import { MAX_CHARS, type Channels, type Question } from "../channels";
import { clean, deckOf, planItem, type Done, type Item, type Kind, type NotSent } from "../channel_sets";
import { refreshNeeds, workCount } from "../needs";
import { agentNames, workBy } from "../needs_rows";
import { attempt } from "../notify";
import { createPlace, LAST, PAST, questionKey } from "../one_place";
import { WorkLead } from "../one_place_links";
import { useStore } from "../solid";
import type { Store } from "../store";
import { MOVED_MS } from "../views/task_day";
import { changeWords, leaveSheet, SheetOn } from "./channel_question";
import type { Go } from "./receipts";
import "../styles/change-set.css";
import "../styles/channel_cards.css";

// Loads with the first work that has records.
const Changed = lazy(() => import("./channel_records"));

// What differs in Needs you, which has its own line for what was decided. Where it
// isn't `primary` there is no room for a sheet, and `show` opens the card where there is.
export interface InNeeds { ref: (card: HTMLElement) => void; where: string; primary: boolean; show: () => void; done: (done: Done) => void }

export const cardIds = (items: readonly Item[]) => items.map((i) => (i.plan ? questionKey(i.id) : `check:${i.id}`));

interface Props { store: Store; nav?: Go; channels: Channels; kind: Kind; channel: string; items: Item[]; inThread?: boolean; onThread?: ((id: string) => void) | undefined; need?: InNeeds; typing?: ((on: boolean) => void) | undefined }

interface Row { item: Item; gone: boolean; late: boolean }

// Those that need a look first, then the longest waiting.
const inOrder = (items: Item[]) => [...items].sort((a, b) => Number(clean(a)) - Number(clean(b)) || Date.parse(a.at) - Date.parse(b.at));

export function WaitingCard(props: Props) {
  const store = useStore(props.store);
  const { need } = props;
  const deck = untrack(() => deckOf(props.store, props.channels, props.kind, props.channel));
  const plans = props.kind === "plans";
  const titleId = createUniqueId();
  // Those that this member just decided leave. One that went for another reason
  // keeps its place, so that no row moves under a press, and one that comes is last.
  const rows = createMemo<Row[]>((was) => {
    const now = new Map(props.items.map((item) => [item.id, item]));
    const kept = was.flatMap((row): Row[] => {
      const item = now.get(row.item.id);
      now.delete(row.item.id);
      if (item) return [row.item === item && !row.gone ? row : { item, gone: false, late: true }];
      return deck.sent.has(row.item.id) ? [] : [row.gone ? row : { ...row, gone: true }];
    });
    return [...kept, ...inOrder([...now.values()]).map((item) => ({ item, gone: false, late: was.length > 0 }))];
  }, []);
  const ids = createMemo(() => rows().map((r) => r.item.id), [], { equals: (a, b) => a.join() === b.join() });
  const live = createMemo(() => rows().filter((r) => !r.gone).map((r) => r.item));
  const markOf = (row: Row) => untrack(() => deck.shows(row.item, row.late, props.inThread));
  createMemo(() => { for (const row of rows()) if (!row.gone) markOf(row); });
  // Also for the last that is left, so that one without a tick doesn't get a button
  // that sends it where the others' was.
  const many = createMemo((was: boolean) => rows().length > (was ? 0 : 1), false);
  const refusedOf = (item: Item) => (rows(), deck.mark(item).refused[0]());
  const ticked = createMemo(() => (many() ? live().filter((item) => !refusedOf(item)?.changes && deck.mark(item).ticked[0]()) : live()));
  const changed = () => (many() ? null : live().map(refusedOf).find((r) => r?.changes));

  // The channel keeps the card while words are typed in it, also once nothing waits.
  const [writing, setWriting] = createSignal(false);
  createEffect(() => props.typing?.(writing() && rows().length > 0));
  onCleanup(() => props.typing?.(false));
  const focus = (e: FocusEvent) => setWriting(e.type === "focusin" && e.target instanceof HTMLTextAreaElement);

  let card!: HTMLElement;
  const [drawn, setDrawn] = createSignal<HTMLElement>();
  // On one screen the card in Needs you has the buttons, else the chat's, which has
  // all of them, else the thread's.
  const place = need ? undefined : createPlace(props.inThread ? LAST : PAST, drawn, () => cardIds(live()));
  const elsewhere = createMemo(() => {
    for (const id of cardIds(live())) { const spot = place?.elsewhere(id); if (spot) return { spot, id }; }
    return undefined;
  });
  // A link is drawn a moment longer than what it goes to.
  const there = createMemo((was: ReturnType<typeof elsewhere>) => elsewhere() ?? was);
  const off = () => ({ disabled: store().offline, ...(store().offline && { title: "Needs a connection" }) });
  // The buttons aren't disabled while it is sent, as that takes the focus from the
  // one that was pressed.
  const decide = async (items: Item[], how: { text?: string; anyway?: boolean } = {}) => {
    const had = card.contains(document.activeElement);
    const done = await deck.decide(items, how);
    ended = Date.now();
    if (done) need?.done(done);
    const at = document.activeElement;
    if (had && card.isConnected && (!at || at === document.body || at.matches("h1, :disabled"))) card.focus({ preventScroll: true });
    return !!done;
  };
  // The second press of two, or a key still held, was meant for what the button said
  // before the answer to the first.
  let ended = 0;
  const press = (items: Item[], anyway: boolean) => {
    leaveSheet(card);
    if (Math.abs(Date.now() - ended) < MOVED_MS) ended = Date.now();
    else void decide(items, { anyway });
  };
  const verb = () => (plans ? "Approve" : "Move to Done");
  const label = () => {
    const n = ticked().length;
    if (changed()) return plans ? "Approve anyway" : "Move to Done anyway";
    return !many() || !n ? verb() : plans ? `Approve ${n}` : `Move ${n} to Done`;
  };
  const title = () => {
    const n = live().length;
    if (!many()) return plans ? "Approve a plan" : rows()[0]?.item.title;
    if (!n) return plans ? "Plans" : "Finished work";
    return plans ? (n === 1 ? "Approve 1 plan" : `Approve ${n} plans`) : workCount(works(live()));
  };
  const works = (items: Item[]) => items.map((i) => i.work!);
  const about = () => (live().length ? live() : rows().map((r) => r.item));
  const from = () => `${plans ? agentNames(about()) : workBy(works(about()))}${need ? ` in ${need.where}` : ""}`;
  const lead = () => (plans ? (live().length > 1 ? `${live().length} plans` : "Plan") : live().length > 1 ? workCount(works(live())) : live()[0]?.work!.why === "stopped" ? "Task" : "Finished task");
  // Not done, so the filled button is Reply, and the title comes first.
  const stopped = () => !plans && about().every((i) => i.work!.why === "stopped");
  // The rows say that it stopped, where they show.
  const under = () => (need ? need.where : elsewhere() && !props.inThread ? workBy(works(about())) : null);
  const open = (item: Item) => (props.onThread ? () => props.onThread!(item.thread) : undefined);
  const filled = () => (need && !need.primary ? "outline" : "default");
  const parts = () => ticked().some((item) => item.plan?.sheet && deck.mark(item).open[0]());
  const small = () => !!need && !need.primary && live().some((item) => item.plan?.sheet);
  const reply = (variant: "default" | "ghost") => (
    <Show when={!many() && live()[0]}>{(item) => {
      const [replying, setReplying] = deck.mark(item()).replying;
      return <Button variant={variant === "default" ? filled() : variant} size="sm" data-key="e" {...off()} aria-expanded={replying()} onClick={() => setReplying(!replying())}>Reply</Button>;
    }}</Show>
  );
  return (
    <section class={need ? "needs-card" : "channel-card"} data-kind={props.kind} data-state="waiting" data-need={need && ""} aria-busy={deck.busy[0]()} tabindex={-1} role={need ? undefined : "group"} aria-labelledby={titleId} onFocusIn={focus} onFocusOut={focus}
      ref={(el) => { card = el; setDrawn(el); need?.ref(el); }}>
      <Show when={!stopped() && (!props.inThread || !plans)}><p class="needs-from">{from()}</p></Show>
      <p class="needs-question" id={titleId}><Show when={!plans && !many() && props.onThread && rows()[0]} fallback={title()}>{(row) => <Button variant="link" tone="quiet" onClick={() => props.onThread!(row().item.thread)}>{title()}</Button>}</Show></p>
      <Show when={stopped() && under()}>{(text) => <p class="needs-from">{text()}</p>}</Show>
      {/* A thread has what its agent wrote, also where the buttons are elsewhere. */}
      <Show when={!elsewhere() || props.inThread}>
        <ul class="card-rows">
          <For each={ids()}>{(id) => {
            const row = createMemo((was: Row) => rows().find((r) => r.item.id === id) ?? was, untrack(rows).find((r) => r.item.id === id)!);
            const mark = markOf(untrack(row));
            return <CardRow store={props.store} nav={props.nav} channels={props.channels} item={row().item} gone={row().gone} away={!!elsewhere()} many={many()} ticked={mark.ticked} refused={mark.refused[0]} replying={mark.replying} off={off()} sheet={small() ? undefined : mark.open[1]}
              open={props.inThread ? undefined : open(row().item)} anyway={() => press([row().item], true)} reply={(text) => decide([row().item], { text })} />;
          }}</For>
        </ul>
      </Show>
      <Show when={!elsewhere()} fallback={<div class="needs-actions"><WorkLead spot={there()!.spot} at={there()!.id} label={lead()} /></div>}>
        <Show when={deck.failed[0]()}>{(why) => <p class="card-refused" role="alert">Not sent. {why()}</p>}</Show>
        <Show when={live().length}>
          <div class="needs-actions">
            <Show when={stopped()}>{reply("default")}</Show>
            <Show when={!small()} fallback={<Button variant="outline" size="sm" data-key="a" onClick={() => need!.show()}>Answer</Button>}>
            <Button variant={!stopped() ? (parts() ? "outline" : filled()) : many() ? "outline" : "ghost"} size="sm" data-key="a" {...off()} disabled={store().offline || !ticked().length} onClick={() => press(ticked(), !!changed())}>{label()}</Button>
            </Show>
            <Show when={!stopped()}>{reply("ghost")}</Show>
          </div>
        </Show>
      </Show>
    </section>
  );
}

// "Checked by Gemini CLI", or why nobody did.
function checkLine({ work }: Item) {
  const { checker, why, agent } = work!;
  if (why === "stopped") return `${agent} stopped before it was done`;
  if (!checker) return "Nobody checked it";
  if (why !== "passed" && why !== "failed") return `${checker} didn’t check it`;
  return checker === agent ? `Checked by ${checker}, another session` : `Checked by ${checker}`;
}

function CardRow(props: {
  store: Store; nav: Go | undefined; channels: Channels; item: Item; gone: boolean; away: boolean; many: boolean; ticked: ReturnType<typeof createSignal<boolean>>; refused: Accessor<NotSent | null>; replying: ReturnType<typeof createSignal<boolean>>;
  off: { disabled: boolean; title?: string }; open: (() => void) | undefined; sheet: ((open: boolean) => void) | undefined; anyway: () => void; reply: (text: string) => Promise<boolean>;
}) {
  const store = useStore(props.store);
  const id = createUniqueId();
  const work = () => props.item.work;
  const draft = props.channels.words(props.item.channel, props.item.thread);
  const long = createMemo(() => [...draft[0]().trim()].length > MAX_CHARS);
  // Words that were typed for a row that went stay in sight.
  const typing = () => !props.away && props.replying[0]() && (!props.gone || !!draft[0]().trim());
  const [replying, setReplying] = props.replying;
  let box: HTMLTextAreaElement | undefined, button: HTMLButtonElement | undefined;
  const send = async (text: string) => !long() && await props.reply(text.trim());
  // `lead` is in the link, as a button's words don't wrap with those before it.
  const title = (lead = "") => (
    <Show when={props.open} fallback={lead + props.item.title}>{(open) => <Button variant="link" tone="quiet" onClick={() => open()()}>{lead}{props.item.title}</Button>}</Show>
  );
  return (
    <li class="card-row" data-gone={props.gone ? "" : undefined}>
      <Show when={props.many}>
        <Show when={!props.gone && !props.refused()?.changes} fallback={<span class="card-tick" aria-hidden="true" />}>
          <label class="card-tick"><input type="checkbox" class="uc-tick" checked={props.ticked[0]()} aria-labelledby={id} onChange={(e) => props.ticked[1](e.currentTarget.checked)} /></label>
        </Show>
      </Show>
      <div class="card-text">
        <Show when={work()} fallback={<>
          <p class="card-main" id={id}>{props.item.plan!.reason}</p>
          <p>{props.item.plan!.text}</p>
          <p>{title(props.many ? `${props.item.agent} in ` : "")}</p>
          <Show when={!props.gone && !props.away && props.sheet}>{(open) => <SheetOn store={props.store} channels={props.channels} question={props.item.plan!} open={open()} />}</Show>
        </>}>{(work) => <>
          <p class="card-main" id={id} hidden={!props.many}>{title()}</p>
          <Show when={work().said}><Said text={work().said} /></Show>
          <Show when={props.nav && work().records?.length}><Changed store={props.store} nav={props.nav!} records={work().records!} off={props.off} undone={() => { void props.channels.touched(props.item.channel); void refreshNeeds(props.store); }} /></Show>
          <p class="card-check"><Show when={props.many && work().why !== "stopped"}><span>{props.item.agent} finished</span></Show><span>{checkLine(props.item)}</span><Show when={work().by_member}><span>Waits for your check</span></Show></p>
          <Show when={work().wrong}><p><Show when={work().why === "failed"}><b>Still wrong</b></Show>{work().wrong}</p></Show>
          <Show when={work().recommend}><p><b>{work().checker} recommends</b>{work().recommend}</p></Show>
        </>}</Show>
        <Show when={props.gone}><p class="card-refused">{props.item.plan ? planOver(props.channels.question(props.item.id) ?? props.item.plan) : "This no longer waits for you."}</p></Show>
        <Show when={!props.gone && !props.away && props.refused()}>{(refused) => (
          <p class="card-refused" role="alert">Not sent. {refused().changes ? `The task changed since ${props.item.plan ? `${props.item.agent} made the plan` : "it was finished"}: ${changeWords(store(), refused().changes!)}.` : refused().why}</p>
        )}</Show>
        <Show when={props.many && !props.gone && !props.away}>
          <div class="card-actions">
            <Show when={props.refused()?.changes}><Button variant="outline" size="sm" {...props.off} onClick={() => props.anyway()}>{props.item.plan ? "Approve anyway" : "Move to Done anyway"}</Button></Show>
            <Button ref={button} variant="ghost" size="sm" {...props.off} aria-expanded={replying()} aria-describedby={id} onClick={() => setReplying(!replying())}>Reply</Button>
          </div>
        </Show>
        <Show when={typing()}>
          <fieldset class="card-reply" disabled={store().offline}>
            <Composer placeholder={`Reply to ${props.item.agent}`} text={draft} onSend={send} onEscape={() => { setReplying(false); button?.focus(); }}
              ref={(el) => { box = el; onMount(() => { if (!document.activeElement?.matches("textarea, input:not([type=checkbox])")) box!.focus({ preventScroll: true }); }); }}
              context={long() ? <p role="status">A message can have at most {MAX_CHARS.toLocaleString("en")} characters.</p> : undefined} />
          </fieldset>
        </Show>
      </div>
    </li>
  );
}

// What became of a plan.
const planOver = ({ answer, state }: Question) => (answer ? (answer.picked ? `Approved by ${answer.name}` : "Not approved") : state === "expired" ? "No answer in 7 days" : "This plan no longer waits.");

// What the agent wrote last, cut after some lines until More.
function Said(props: { text: string }) {
  const [open, setOpen] = createSignal(false);
  const [long, setLong] = createSignal(false);
  let line!: HTMLParagraphElement;
  onMount(() => requestAnimationFrame(() => setLong(line.scrollHeight > line.clientHeight + 1)));
  return (
    <>
      <p ref={line} class="card-said" data-open={open() ? "" : undefined}>{props.text}</p>
      <Show when={long() || open()}><p><Button variant="link" size="sm" tone="quiet" aria-expanded={open()} onClick={() => setOpen(!open())}>{open() ? "Less" : "More"}</Button></p></Show>
    </>
  );
}

// What was decided last in the channel, over what waits still.
export function DecidedInChannel(props: { store: Store; done: Done }) {
  const store = useStore(props.store);
  return (
    <p class="card-done" role="status">
      <span>{props.done.text}</span>
      <Show when={props.done.undoes()}><Button variant="link" size="sm" disabled={store().offline} title={store().offline ? "Needs a connection" : undefined} onClick={() => void attempt(props.done.undo)}>Undo</Button></Show>
    </p>
  );
}

// A plan in place of its message's text: the card in its thread while it waits, and
// text in the chat, whose card has all of them.
export function PlanView(props: { store: Store; channels: Channels; plan: Question; inThread: boolean }) {
  const store = useStore(props.store);
  const plan = () => props.plan;
  const waits = () => plan().state === "waiting";
  const over = () => (waits() ? null : planOver(plan()));
  const refused = () => { const { answer } = plan(); return answer && !answer.picked ? answer : null; };
  // Typed words go back to the card's box, not to the thread's.
  const undo = () => attempt(() => props.channels.undoAnswer(plan(), (now, words) => {
    if (!words || now.state !== "waiting") return;
    const item = planItem(now), [draft, write] = props.channels.words(item.channel, item.thread);
    if (!untrack(draft).trim()) write(words);
    const deck = deckOf(props.store, props.channels, "plans", item.channel), done = untrack(deck.done[0]);
    deck.mark(item).replying[1](true);
    // The chat's line about the reply says nothing true any more.
    if (done && !untrack(done.undoes)) deck.done[1](null);
  }));
  return (
    <Show when={props.inThread && waits()} fallback={
      <div class="message-text prose as-text plan-text">
        <p>{plan().text}</p>
        <p>Waits for: {plan().reason}</p>
        <Show when={(props.inThread || refused()) && over()}>{(over) => (
          <div class="card-done"><span>{over()}<Show when={refused()}>{(answer) => <>. {answer().name}: {answer().text}</>}</Show></span>
            <Show when={plan().undo}><Button variant="link" size="sm" disabled={store().offline} title={store().offline ? "Needs a connection" : undefined} onClick={() => void undo()}>Undo</Button></Show>
          </div>
        )}</Show>
      </div>
    }>
      <WaitingCard store={props.store} channels={props.channels} kind="plans" channel={plan().channel} items={[planItem(plan())]} inThread />
    </Show>
  );
}
