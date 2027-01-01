import { createComputed, createEffect, createMemo, createSignal, createUniqueId, For, on, Show, Suspense, type JSX } from "solid-js";
import { lazy } from "../lazy";
import { Button } from "~/ui/button";
import { forYou, type Channels, type Question, type Refused, type Reply, type Standing, type TaskChange } from "../channels";
import { timeOf } from "../claims";
import { fmtDate, fmtFullDate, localDay } from "../format";
import { todayOf } from "../needs";
import { attempt } from "../notify";
import { ABOVE, createPlace, LAST, PAST, questionKey } from "../one_place";
import { QuestionLead } from "../one_place_links";
import { useStore } from "../solid";
import type { Store } from "../store";
import { columnOf } from "../task_status";
import type { Task } from "../types";
import { COLUMNS } from "../views/task_views";
import "../styles/channel_cards.css";
import "../styles/channel_question.css";

const ChannelSheet = lazy(() => import("./channel_sheet"));

// The press on a card's button comes after the arrow keys picked on its sheet,
// which the sheet takes once the focus leaves them.
export const leaveSheet = (card: HTMLElement) => { if (document.activeElement?.closest(".answer-sheet") && card.contains(document.activeElement)) card.focus({ preventScroll: true }); };

// The parts of a question or a plan that the member fills.
export const SheetOn = (props: { store: Store; channels: Channels; question: Question; open: (open: boolean) => void }) => (
  <Show when={props.question.sheet}><Suspense><ChannelSheet {...props} /></Suspense></Show>
);

const OVER: Partial<Record<Question["state"], string>> = {
  withdrawn: "Withdrawn", expired: "No answer in 7 days", deleted: "The task was deleted", left: "The agent’s member left"
};

// "due date Fri 8 Jan → Mon 11 Jan, notes changed". The status and the column are one move.
export function changeWords(store: Store, changes: TaskChange[]) {
  const of = (field: string) => changes.find((c) => c.field === field);
  const pair = (from: string, to: string) => `${from} → ${to}`;
  const project = (id: unknown) => (id ? store.projects.get(String(id))?.name ?? "another project" : "no project");
  const day = (at: unknown) => {
    const date = localDay(String(at));
    return String(at).slice(0, 4) === todayOf(store).slice(0, 4) ? fmtDate(date) : fmtFullDate(date);
  };
  const [title, due, status, column, paused, moved] = ["title", "due_on", "status", "board_column", "paused", "project_id"].map(of);
  const closed = (s: unknown) => (s === "wont_do" ? "Won’t do" : s === "done" ? COLUMNS[3]! : null);
  const place = (side: "from" | "to") => closed(status?.[side]) ?? (column ? COLUMNS[columnOf({ status: "inbox", board_column: Number(column[side]) } as Task)]! : status ? "open" : "");
  return [
    title && `title “${title.from}” → “${title.to}”`,
    due && (!due.from ? `due date added: ${day(due.to)}` : due.to ? `due date ${pair(day(due.from), day(due.to))}` : "due date removed"),
    (closed(status?.from) || closed(status?.to) || column) && pair(place("from"), place("to")),
    paused && (paused.to ? "paused" : "no longer paused"),
    moved && pair(project(moved.from), project(moved.to)),
    of("notes") && "notes changed"
  ].filter(Boolean).join(", ") || "its status";
}

// Why an answer wasn't sent.
export const refusedWords = (store: Store, question: Question, { changes, why }: Refused) =>
  (changes ? `The task changed since ${question.agent} asked: ${changeWords(store, changes)}.` : why!);

// Where the work stands: in the card in the chat, and at the top of a thread.
export function WhereItStands(props: { standing: Standing; from?: string }) {
  const steps = (name: string, all: string[]) => <Show when={all.length}><div><p>{name}</p><ul><For each={all}>{(step) => <li>{step}</li>}</For></ul></div></Show>;
  return (
    <section class="ask-standing" aria-label="Where it stands" tabindex={props.from ? 0 : undefined}>
      <p>Where it stands<Show when={props.from}><span>{props.from}</span></Show></p>
      <Show when={props.standing.text}><p class="ask-standing-text">{props.standing.text}</p></Show>
      {steps("Done", props.standing.done)}
      {steps("Left", props.standing.left)}
    </section>
  );
}

// What differs in Needs you, where the card is one of its cards and goes once
// it is answered. `where`: a link to its thread. `gone`: why it no longer waits,
// while words are typed for it. `said`: the write box tells that, and why the
// typed answer wasn't sent. `boxed`: the box is there without "Reply". Without it
// there is no room for a sheet, and `show` opens the card where there is.
export interface NeedCard {
  ref: (card: HTMLElement) => void;
  where: JSX.Element;
  gone: () => string | undefined;
  discard: () => void;
  said: () => boolean;
  boxed: () => boolean;
  show: () => void;
  answer: (reply: Reply, seen?: string) => Promise<unknown>;
}

// What differs above the writing box (channel_asked.tsx), where it goes too once
// it is answered. `step`: the arrows, when several wait.
export interface AboveCard {
  ref: (card: HTMLElement) => void;
  where: JSX.Element;
  step: JSX.Element;
  answer: (reply: Reply, seen?: string) => Promise<boolean>;
}

// An agent's question, in place of its message's text or in Needs you. All of it
// is the agent's words, so it is only ever text.
export function QuestionCard(props: { store: Store; channels: Channels; question: Question; inThread: boolean; onReply: () => void; need?: NeedCard; above?: AboveCard }) {
  const store = useStore(props.store);
  const q = () => props.question;
  const refused = () => props.channels.notSent(q().id)[0]();
  const [busy, setBusy] = createSignal(false);
  const { need, above } = props;
  const own = need ?? above;
  const titleId = createUniqueId();
  let card!: HTMLElement;
  const [drawn, setDrawn] = createSignal<HTMLElement>();
  // On one screen the card in Needs you has the buttons, else the thread's, else
  // the one above the writing box, else the chat's.
  const place = own ? undefined : createPlace(props.inThread ? PAST : LAST, drawn, () => (q().state === "waiting" ? [questionKey(q().id)] : []));
  const elsewhere = () => (q().state === "waiting" ? place?.elsewhere(questionKey(q().id)) : undefined);
  // A link is drawn a moment longer than what it goes to.
  const there = createMemo((was: ReturnType<typeof elsewhere>) => elsewhere() ?? was);
  // One at a time. The buttons aren't disabled for it, as that takes the focus
  // from the one that was pressed; once that one is gone, the keyboard goes on
  // from here, unless the person has moved the focus meanwhile.
  const during = async (run: () => Promise<unknown>) => {
    if (busy()) return;
    setBusy(true);
    const had = card.contains(document.activeElement);
    try { await run(); } finally {
      setBusy(false);
      const at = document.activeElement;
      if (had && (!at || at === document.body || at.matches("h1"))) (card.querySelector<HTMLElement>(".ask-done button") ?? card).focus({ preventScroll: true });
    }
  };
  // The same when it ends on another device, or its buttons go to another place.
  if (!need) {
    const drawn = () => `${q().state} ${!!elsewhere()}`;
    let had = false;
    createComputed(on(drawn, () => { had = !!card?.contains(document.activeElement); }));
    createEffect(on(drawn, () => { if (had && document.activeElement === document.body) (card.querySelector<HTMLElement>(".ask-done button") ?? card).focus({ preventScroll: true }); }));
  }
  const answer = (reply: Reply, seen?: string) => (above ? above.answer(reply, seen) : props.channels.answer(q(), reply, seen));
  const send = (reply: Reply) => void (leaveSheet(card), during)(() => (need ? need.answer(reply) : answer(reply)));
  const anyway = async () => {
    const { reply, seen } = refused()!;
    if (need) return need.answer(reply, seen);
    const [draft, write] = above ? props.channels.answerTo(q()) : props.channels.draft(q().channel, q().thread ?? q().id);
    if (await answer(reply, seen) && "text" in reply && draft().trim() === reply.text) write("");
  };
  // The places of the choices, the suggested one first: a button stays the same
  // one, with its focus, when the question is heard of again.
  const order = () => q().choices.map((_, n) => n).sort((a, b) => Number(b === q().suggested) - Number(a === q().suggested));
  const facts = () => (q().facts?.some(Boolean) ? q().facts! : null);
  // Beside the timeline Needs you fills no button, and one that was pressed shows
  // that instead.
  const filled = (n: number) => (n === q().suggested || (!!q().sheet && q().choices.length === 1)) && !chosen(n) && (!need || need.boxed()) && !(q().sheet && open());
  const [open, setOpen] = createSignal(true);
  // Beside the timeline the card leads to the one with the sheet.
  const away = () => !!q().sheet && !!need && !need.boxed();
  const named = (n: number) => (n === q().suggested ? `${q().choices[n]} (suggested)` : q().choices[n]);
  const choose = (n: number, i: number, factId?: string) => (
    <Button variant={filled(n) ? "default" : "outline"} size="sm" {...off()} data-key={i === 0 ? "a" : undefined} aria-pressed={chosen(n) ? "true" : undefined} aria-label={factId && `Choose ${named(n)}`} aria-describedby={factId} onClick={() => send({ choice: n })}>{factId ? "Choose" : named(n)}</Button>
  );
  const choices = () => <For each={order()}>{(n, i) => choose(n, i())}</For>;
  const chosen = (n: number) => { const r = refused()?.reply; return r && "choice" in r && r.choice === n; };
  const off = () => (need ? {} : { disabled: store().offline, ...(store().offline && { title: "Needs a connection" }) });
  // Who else was first, when an answer came too late.
  const late = () => (q().answer?.user_id !== store().me?.user.id ? refused()?.why : undefined);
  const from = () => <p class="needs-from">{q().agent} {askWord(q())}</p>;
  const asked = () => <p class={own ? "needs-question" : "ask-question"} id={titleId}>{q().text}</p>;
  const about = () => <>
    <p class="ask-reason">{q().reason}</p>
    {need?.where}
    <Show when={!props.inThread && q().standing}>{(standing) => <WhereItStands standing={standing()} />}</Show>
  </>;
  const line = (text: () => string) => <p class="ask-refused" role="alert">Not sent. {text()}</p>;
  return (
    <section class={need ? "needs-card" : above ? "channel-card ask-above" : "ask"} data-state={q().state} data-above={elsewhere()?.rank === ABOVE ? "" : undefined} aria-busy={busy()} tabindex={-1} role={need ? undefined : "group"} aria-labelledby={titleId} data-need={need && ""} data-question={need && q().id} ref={(el) => { card = el; setDrawn(el); own?.ref(el); }}>
      <Show when={need}>{from()}</Show>
      <Show when={above}><div class="ask-head">{from()}{above!.where}{above!.step}</div></Show>
      {above ? <div class="ask-text">{asked()}{about()}</div> : asked()}
      <Show when={!elsewhere()} fallback={<Show when={there()!.shows?.() !== questionKey(q().id)}><div class="ask-actions"><QuestionLead spot={there()!} run={q().id} /></div></Show>}>
      <Show when={need ? !need.gone() : q().state === "waiting"} fallback={need ? <>
        <Show when={!need.said()}><p class="needs-why" role="alert">{need.gone()}</p></Show>
        <div class="needs-actions"><Button variant="outline" size="sm" onClick={need.discard}>Discard</Button></div>
      </> :
        <div class="ask-done">
          <Show when={late()}>{(why) => line(why)}</Show>
          <Show when={q().answer} fallback={<Show when={OVER[q().state]}>{(over) => <p>{over()}</p>}</Show>}>{(answer) => (
            <>
              <p>{answer().dismissed ? `Dismissed by ${answer().name}` : props.inThread ? `Answered by ${answer().name}` : `${answer().name}: ${answer().text}`}</p>
              <Show when={q().undo}><Button variant="link" size="sm" {...off()} onClick={() => void during(() => attempt(() => props.channels.undoAnswer(q(), !props.inThread && forYou(q()) ? props.channels.backAbove : undefined)))}>Undo</Button></Show>
            </>
          )}</Show>
        </div>
      }>
        {!above && about()}
        <Show when={!(need?.said() && "text" in (refused()?.reply ?? {})) && refused()}>{(refused) => line(() => refusedWords(store(), q(), refused()))}</Show>
        <Show when={!away()}><SheetOn store={props.store} channels={props.channels} question={q()} open={setOpen} /></Show>
        <Show when={!away() && facts()}>{(facts) => (
          <ul class="card-rows ask-rows">
            <For each={order()}>{(n, i) => {
              const factId = createUniqueId();
              const fact = () => facts()[n];
              return (
                <li class="card-row">
                  <div class="card-text"><p class="card-main"><bdi>{q().choices[n]}</bdi><Show when={n === q().suggested}> (suggested)</Show></p><Show when={fact()}><p id={factId}><bdi>{fact()}</bdi></p></Show></div>
                  {choose(n, i(), factId)}
                </li>
              );
            }}</For>
          </ul>
        )}</Show>
        <div class={own ? "needs-actions" : "ask-actions"}>
          <Show when={away()}><Button variant="outline" size="sm" data-key="a" onClick={() => need!.show()}>Answer</Button></Show>
          <Show when={!away() && !facts()}>{above ? <div class="ask-choices">{choices()}</div> : choices()}</Show>
          <Show when={refused()?.changes}><Button variant="outline" size="sm" {...off()} onClick={() => void during(anyway)}>Send anyway</Button></Show>
          <Button variant="ghost" size="sm" {...off()} data-key="e" hidden={need?.boxed()} onClick={() => props.onReply()}>Reply</Button>
          <Show when={q().for_you}><Button variant="ghost" size="sm" {...off()} data-key="d" aria-describedby={titleId} onClick={() => send({ dismiss: true })}>Dismiss</Button></Show>
        </div>
      </Show>
      </Show>
    </section>
  );
}

// "asks" beside the agent's name.
export const askWord = (question: Question) => (question.state !== "waiting" ? "asked" : question.blocked ? "is waiting" : "asks");

export const standingFrom = (standing: { agent: string; at: string }, store: Store) => `${standing.agent}, ${timeOf(standing.at, store)}`;
