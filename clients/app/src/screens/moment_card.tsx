// The card of what the app asks by itself: the question, its reason, up to
// three answers, or ticks that are added together, Reply and Dismiss. The words
// can be a model's, so they are text only, under "AI asks".
import { createMemo, createSignal, createUniqueId, For, Show, untrack } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { MomentAnswer } from "../types";
import { dropRemoteQuestion, trayAnswering, type Decided, type RemoteQuestion, type Saved } from "../needs";
import { replyTo } from "../question_reply";
import { attempt } from "../notify";
import { answerMoment, dismissMoment } from "../moments";
import { ProjectLine } from "./needs_run";
import { Button } from "~/ui/button";

export function MomentCard(props: { store: Store; question: RemoteQuestion; primary: boolean; reply: () => void; decided: () => Decided; ref: (el: HTMLElement) => void }) {
  const { store, question: q } = untrack(() => ({ store: props.store, question: props.question }));
  const seen = useStore(store);
  const card = q.moment!;
  const reply = replyTo(store, q);
  const [busy, setBusy] = reply.busy;
  const gone = createMemo(() => (seen(), reply.gone()));
  const title = createUniqueId();
  const [ticked, setTicked] = createSignal(card.answers.filter((a) => a.on));
  const tick = (a: MomentAnswer, on: boolean) => setTicked((was) => card.answers.filter((b) => (b === a ? on : was.includes(b))));
  const run = async (send: () => Promise<Saved>) => {
    const decided = props.decided();
    setBusy(true);
    try {
      let done!: Saved;
      if (!await attempt(async () => { done = await send(); })) return;
      reply.drop();
      decided(done.text, done.undo);
    } finally { setBusy(false); }
  };
  const add = () => `Add ${ticked().length || ""} ${ticked().length === 1 ? "course" : "courses"}`.replace(/ {2}/, " ");
  return (
    <section class="needs-card" data-need data-question={q.id} tabindex="-1" aria-busy={busy()} aria-labelledby={title} ref={props.ref}>
      <Show when={card.ai}><p class="needs-from">AI asks</p></Show>
      <p class="needs-question" id={title}>{card.title}</p>
      <ProjectLine name={card.place} />
      <p class="needs-why">{card.why}</p>
      <Show when={trayAnswering()?.id !== q.id && gone()}>{(why) => <p class="needs-why" role="alert">{why()}</p>}</Show>
      <Show when={!gone()} fallback={<div class="needs-actions"><Button variant="outline" size="sm" onClick={() => { reply.drop(); dropRemoteQuestion(q.id); }}>Discard</Button></div>}>
        <Show when={card.ticks && card.answers.length}>
          <ul class="card-rows needs-ticks" aria-labelledby={title}>
            <For each={card.answers}>{(a) => (
              <li><label class="card-row">
                <span class="card-tick"><input type="checkbox" class="uc-tick" checked={ticked().includes(a)} onChange={(e) => tick(a, e.currentTarget.checked)} /></span>
                <span class="card-text"><span>{a.label}</span><small>{a.detail}</small></span>
              </label></li>
            )}</For>
          </ul>
        </Show>
        <div class="needs-actions" data-answers={!card.ticks && card.answers.length > 1 ? "" : undefined}>
          <Show when={card.ticks} fallback={
            <For each={card.answers}>{(a, i) => (
              <Button variant="outline" size="sm" disabled={busy()} data-key={i() === 0 ? "a" : undefined} onClick={() => void run(() => answerMoment(store, q, [a]))}>{a.label}</Button>
            )}</For>
          }>
            <Show when={card.answers.length}>
              <Button variant={props.primary ? "default" : "outline"} size="sm" disabled={busy() || !ticked().length} data-key="a" onClick={() => void run(() => answerMoment(store, q, ticked()))}>{add()}</Button>
            </Show>
          </Show>
          <Button variant="ghost" size="sm" data-key="e" hidden={props.primary} onClick={props.reply}>Reply</Button>
          <Button variant="ghost" size="sm" disabled={busy()} data-key="d" aria-describedby={title} onClick={() => void run(() => dismissMoment(store, q))}>Dismiss</Button>
        </div>
      </Show>
    </section>
  );
}
