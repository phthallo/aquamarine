// The questions that wait for this member in the open channel, one at a time
// above its writing box. Their messages in the chat have a link to here.
import { createComputed, createEffect, createMemo, createSignal, on, onCleanup, Show, untrack } from "solid-js";
import { Button } from "~/ui/button";
import { Stepper } from "~/ui/stepper";
import { askedIn, forYou, type Channels, type Question, type Reply } from "../channels";
import { quoteTitle } from "../needs";
import { notice, undoNote } from "../notify";
import { ABOVE, createPlace, flash, holderOf, questionKey } from "../one_place";
import type { Store } from "../store";
import { MOVED_MS } from "../views/task_day";
import { QuestionCard, refusedWords } from "./channel_question";

// Whether the answer shows in the chat, at the question's message.
function seenIn(chat: Element | null | undefined, id: string) {
  const done = chat?.querySelector(`[data-message="${id}"] .ask-done`)?.getBoundingClientRect(), box = chat?.getBoundingClientRect();
  return !!done?.height && done.top >= box!.top - 1 && done.bottom <= box!.bottom + 1;
}

// Answers a question from above the writing box or from the box itself. `at`: an
// element of the channel.
export async function answerAbove(store: Store, channels: Channels, at: Element, q: Question, reply: Reply, seen?: string) {
  const chat = at.closest(".channel-body")?.querySelector(".channel-log");
  const sent = await channels.answer(q, reply, seen);
  if (store.stale(channels.generation)) return sent;
  const now = untrack(() => channels.question(q.id)) ?? q;
  // The chat says what became of a question where that is in view.
  if (sent) {
    if (!seenIn(chat, q.id)) undoNote(`${"dismiss" in reply ? "Dismissed" : "Answered"} ${quoteTitle(q.text)}`, () => channels.undoAnswer(now, channels.backAbove));
  } else if (now.state !== "waiting" && !seenIn(chat, q.id)) notice({ kind: "failed", text: refusedWords(store, now, untrack(channels.notSent(q.id)[0])!) });
  return sent;
}

export function AskedAbove(props: { store: Store; channels: Channels; channel: string; onThread: (id: string, reply?: boolean) => void; onShown: (question: Question | undefined) => void }) {
  const [card, setCard] = createSignal<HTMLElement>();
  // Not one whose buttons are in Needs you, in the open thread or in this place of
  // another pane.
  const all = createMemo(() => askedIn(props.channels, props.channel).filter((q) => {
    const holder = holderOf(questionKey(q.id));
    return forYou(q) && !(holder && holder.el !== card() && holder.rank <= ABOVE);
  }));
  const [picked, setPicked] = createSignal<string>();
  // The one that shows stays while it waits, whatever comes.
  const id = createMemo<string | undefined>((was) => {
    const ids = all().map((q) => q.id);
    return [picked(), was].find((one) => one && ids.includes(one)) ?? ids[0];
  });
  const at = () => all().findIndex((q) => q.id === id());
  const show = (to: string) => {
    setPicked(to);
    card()!.scrollTop = 0;
  };
  createPlace(ABOVE, card, () => all().map((q) => questionKey(q.id)), (key) => {
    show(key.slice(questionKey("").length));
    card()!.focus({ preventScroll: true });
    flash(card()!);
  }, () => questionKey(id()!));
  // A press meant for what was here before must not answer this one. And when that
  // one ended, here or on another device, the focus that it had stays in the card,
  // or in the chat after the last one.
  let changed = 0;
  let had: Element | null | undefined;
  createComputed(on(id, () => { had = card()?.contains(document.activeElement) ? card()!.closest(".channel-body") : null; }));
  createEffect(on(id, (now, was) => {
    changed = Date.now();
    if (had && was && props.channels.question(was)?.state !== "waiting") (now ? card()! : had.querySelector<HTMLElement>(".channel-log"))?.focus({ preventScroll: true });
  }));
  const step = (by: -1 | 1) => {
    show(all()[at() + by]!.id);
    // The arrow is off at the end and would lose the keyboard.
    if (!all()[at() + by]) card()!.focus({ preventScroll: true });
  };
  const answer = async (q: Question, reply: Reply, seen?: string) => {
    if (Math.abs(Date.now() - changed) < MOVED_MS) return false;
    return answerAbove(props.store, props.channels, card()!, q, reply, seen);
  };
  createEffect(() => props.onShown(all()[at()]));
  onCleanup(() => props.onShown(undefined));
  return (
    <Show when={all()[at()]}>{(q) => (
      <QuestionCard store={props.store} channels={props.channels} question={q()} inThread={false} onReply={() => { props.channels.replying[1](q()); props.onThread(q().thread ?? q().id, true); }} above={{
        ref: setCard,
        where: <Show when={q().task?.title}>{(title) => <p class="ask-where"><Button variant="link" tone="quiet" onClick={() => props.onThread(q().thread ?? q().id)}>{title()}</Button></p>}</Show>,
        step: <Show when={all().length > 1}><Stepper unit="question" atStart={!at()} atEnd={at() === all().length - 1} onStep={step}><span role="status">{at() + 1} of {all().length}<span class="sr-only">: {q().text}</span></span></Stepper></Show>,
        answer: (reply, seen) => answer(q(), reply, seen)
      }} />
    )}</Show>
  );
}
