// The questions that wait for this member in the open channel, one at a time
// above its writing box. Their messages in the chat have a link to here.
import { createEffect, createMemo, createSignal, on, Show, untrack } from "solid-js";
import { Button } from "~/ui/button";
import { Stepper } from "~/ui/stepper";
import type { Channels, Question, Reply } from "../channels";
import { quoteTitle } from "../needs";
import { notice, undoNote } from "../notify";
import { ABOVE, createPlace, flash, holderOf, questionKey } from "../one_place";
import type { Store } from "../store";
import { MOVED_MS } from "../views/task_day";
import { QuestionCard, refusedWords } from "./channel_question";

export function AskedAbove(props: { store: Store; channels: Channels; channel: string; onThread: (id: string, reply?: boolean) => void }) {
  const [card, setCard] = createSignal<HTMLElement>();
  // Not one whose buttons are in Needs you, in the open thread or in this place of
  // another pane. Those that an agent can't go on without are first, then the
  // longest waiting.
  const all = createMemo(() => props.channels.asks[0]().flatMap((id): Question[] => {
    const q = props.channels.question(id);
    if (!q || q.channel !== props.channel || q.state !== "waiting" || !(q.waits_for_you ?? q.for_you)) return [];
    const holder = holderOf(questionKey(id));
    return holder && holder.el !== card() && holder.rank <= ABOVE ? [] : [q];
  }).sort((a, b) => Number(b.blocked) - Number(a.blocked) || Date.parse(a.at) - Date.parse(b.at)));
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
  });
  // A press meant for what was here before must not answer this one.
  let changed = 0;
  createEffect(on(id, () => { changed = Date.now(); }));
  const step = (by: -1 | 1) => {
    show(all()[at() + by]!.id);
    // The arrow is off at the end and would lose the keyboard.
    if (!all()[at() + by]) card()!.focus({ preventScroll: true });
  };
  const answer = async (q: Question, reply: Reply, seen?: string) => {
    if (Math.abs(Date.now() - changed) < MOVED_MS) return false;
    const { channels, store } = props;
    const el = card()!;
    const had = el.contains(document.activeElement);
    const sent = await channels.answer(q, reply, seen);
    if (store.stale(channels.generation)) return sent;
    const now = untrack(() => channels.question(q.id)) ?? q;
    // The chat shows what became of a question whose message is in it.
    if (!untrack(channels.log(q.channel, null).rows[0]).some((r) => r.id === q.id)) {
      if (sent) undoNote(`${"dismiss" in reply ? "Dismissed" : "Answered"} ${quoteTitle(q.text)}`, () => channels.undoAnswer(now));
      else if (now.state !== "waiting") notice({ kind: "failed", text: refusedWords(store, now, untrack(channels.notSent(q.id)[0])!) });
    }
    if (had && now.state !== "waiting") (el.isConnected ? el : document.querySelector<HTMLElement>(".channel-body .channel-log"))?.focus({ preventScroll: true });
    return sent;
  };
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
