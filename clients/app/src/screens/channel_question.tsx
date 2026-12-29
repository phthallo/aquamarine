import { createSignal, For, Show } from "solid-js";
import { Button } from "~/ui/button";
import type { Channels, Question, Standing, TaskChange } from "../channels";
import { timeOf } from "../claims";
import { fmtDay } from "../format";
import { attempt } from "../notify";
import { useStore } from "../solid";
import type { Store } from "../store";
import { columnOf } from "../task_status";
import type { Task } from "../types";
import { COLUMNS } from "../views/task_views";

const OVER: Partial<Record<Question["state"], string>> = {
  withdrawn: "Withdrawn", expired: "No answer in 7 days", deleted: "The task was deleted", left: "The agent’s member left"
};

// "due Fri 8 → Mon 11, notes changed". The status and the column are one move.
export function changeWords(store: Store, changes: TaskChange[]) {
  const of = (field: string) => changes.find((c) => c.field === field);
  const pair = (from: string, to: string) => `${from} → ${to}`;
  const project = (id: unknown) => (id ? store.projects.get(String(id))?.name ?? "another project" : "no project");
  const day = (at: unknown) => (at ? fmtDay(String(at), store.today?.date) : "no date");
  const [title, due, status, column, paused, moved] = ["title", "due_on", "status", "board_column", "paused", "project_id"].map(of);
  const closed = (s: unknown) => (s === "wont_do" ? "Won’t do" : s === "done" ? COLUMNS[3]! : null);
  const place = (side: "from" | "to") => closed(status?.[side]) ?? (column ? COLUMNS[columnOf({ status: "inbox", board_column: Number(column[side]) } as Task)]! : status ? "open" : "");
  return [
    title && `title “${title.from}” → “${title.to}”`,
    due && `due ${pair(day(due.from), day(due.to))}`,
    (closed(status?.from) || closed(status?.to) || column) && pair(place("from"), place("to")),
    paused && (paused.to ? "paused" : "no longer paused"),
    moved && pair(project(moved.from), project(moved.to)),
    of("notes") && "notes changed"
  ].filter(Boolean).join(", ") || "its status";
}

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

// An agent's question in place of its message's text. All of it is the agent's
// words, so it is only ever text.
export function QuestionCard(props: { store: Store; channels: Channels; question: Question; inThread: boolean; onReply: () => void }) {
  const store = useStore(props.store);
  const q = () => props.question;
  const refused = () => props.channels.notSent(q().id)[0]();
  const [busy, setBusy] = createSignal(false);
  let card!: HTMLDivElement;
  // One at a time. The buttons aren't disabled for it, as that takes the focus
  // from the one that was pressed; once that one is gone, the keyboard goes on
  // from here.
  const during = async (run: () => Promise<unknown>) => {
    if (busy()) return;
    setBusy(true);
    const had = card.contains(document.activeElement);
    try { await run(); } finally {
      setBusy(false);
      if (had && !card.contains(document.activeElement)) (card.querySelector<HTMLElement>(".ask-done button") ?? card).focus({ preventScroll: true });
    }
  };
  const send = (reply: Parameters<Channels["answer"]>[1], seen?: string) => void during(() => props.channels.answer(q(), reply, seen));
  const anyway = async () => {
    const { reply, seen } = refused()!;
    const [draft, write] = props.channels.draft(q().channel, q().thread ?? q().id);
    if (await props.channels.answer(q(), reply, seen) && "text" in reply && draft().trim() === reply.text) write("");
  };
  // The places of the choices, the suggested one first: a button stays the same
  // one, with its focus, when the question is heard of again.
  const order = () => q().choices.map((_, n) => n).sort((a, b) => Number(b === q().suggested) - Number(a === q().suggested));
  const chosen = (n: number) => { const r = refused()?.reply; return r && "choice" in r && r.choice === n; };
  const off = () => ({ disabled: store().offline, ...(store().offline && { title: "Needs a connection" }) });
  // Who else was first, when an answer came too late.
  const late = () => (q().answer?.user_id !== store().me?.user.id ? refused()?.why : undefined);
  const line = (text: string) => <p class="ask-refused" role="alert">Not sent. {text}</p>;
  return (
    <div class="ask" data-state={q().state} aria-busy={busy()} tabindex={-1} ref={card}>
      <p class="ask-question">{q().text}</p>
      <Show when={q().state === "waiting"} fallback={
        <div class="ask-done">
          <Show when={late()}>{(why) => line(why())}</Show>
          <Show when={q().answer} fallback={<Show when={OVER[q().state]}>{(over) => <p>{over()}</p>}</Show>}>{(answer) => (
            <>
              <p>{answer().dismissed ? `Dismissed by ${answer().name}` : props.inThread ? `Answered by ${answer().name}` : `${answer().name}: ${answer().text}`}</p>
              <Show when={q().undo}><Button variant="link" size="sm" {...off()} onClick={() => void during(() => attempt(() => props.channels.undoAnswer(q())))}>Undo</Button></Show>
            </>
          )}</Show>
        </div>
      }>
        <p class="ask-reason">{q().reason}</p>
        <Show when={!props.inThread && q().standing}>{(standing) => <WhereItStands standing={standing()} />}</Show>
        <Show when={refused()}>{(refused) => line(refused().changes ? `The task changed since ${q().agent} asked: ${changeWords(store(), refused().changes!)}.` : refused().why!)}</Show>
        <div class="ask-actions">
          <For each={order()}>{(n) => (
            <Button variant="outline" size="sm" {...off()} aria-pressed={chosen(n) ? "true" : undefined} onClick={() => send({ choice: n })}>{n === q().suggested ? `${q().choices[n]} (suggested)` : q().choices[n]}</Button>
          )}</For>
          <Show when={refused()?.changes}><Button variant="outline" size="sm" {...off()} onClick={() => void during(anyway)}>Send anyway</Button></Show>
          <Button variant="ghost" size="sm" {...off()} onClick={() => props.onReply()}>Reply</Button>
          <Show when={q().for_you}><Button variant="ghost" size="sm" {...off()} onClick={() => send({ dismiss: true })}>Dismiss</Button></Show>
        </div>
      </Show>
    </div>
  );
}

// "asks" beside the agent's name.
export const askWord = (question: Question) => (question.state !== "waiting" ? "asked" : question.blocked ? "is waiting" : "asks");

export const standingFrom = (standing: { agent: string; at: string }, store: Store) => `${standing.agent}, ${timeOf(standing.at, store)}`;
