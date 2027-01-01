// A channel's plans and its finished work as the member decides them in one card
// (screens/channel_cards.tsx). What is ticked, on its way or refused is kept here,
// so that the card in Needs you, in the chat and in a thread are the same one.
import { batch, createSignal, untrack, type Signal } from "solid-js";
import { ApiError } from "./api";
import { picksOf, type Channels, type Finished, type Question, type TaskChange } from "./channels";
import { quoteTitle } from "./needs";
import { errorText } from "./notify";
import type { Store } from "./store";

export type Kind = "plans" | "check";
// One row: the plan or the work, with the version that the member sees.
export interface Item { id: string; version: number; agent: string; at: string; channel: string; thread: string; title: string; plan?: Question; work?: Finished }
export const planItem = (plan: Question): Item => ({ id: plan.id, version: plan.version, agent: plan.agent, at: plan.at, channel: plan.channel, thread: plan.thread ?? plan.id, title: plan.task?.title ?? "Deleted task", plan });
export const workItem = (work: Finished): Item => ({ id: work.id, version: work.version, agent: work.agent, at: work.at, channel: work.channel, thread: work.task_id, title: work.title, work });

// Why a row wasn't sent. With `seen`, the changed task that the member can send it
// for all the same.
export interface NotSent { why?: string; changes?: TaskChange[]; seen?: string }
// `open`: a part of the plan's sheet waits for a press.
interface Mark { ticked: Signal<boolean>; refused: Signal<NotSent | null>; replying: Signal<boolean>; open: Signal<boolean>; version: number; listed?: boolean; request?: { of: string; id: string } }
// What was decided last, for the line that has its Undo.
export interface Done { text: string; undo: () => Promise<unknown>; undoes: () => boolean }

// Work that passed its check starts ticked, unless the member wanted to look at it.
export const clean = ({ work }: Item) => !work || (work.why === "passed" && !work.by_member);

export class Deck {
  readonly busy = createSignal(false);
  // Why nothing more was sent.
  readonly failed = createSignal<string | null>(null);
  readonly done = createSignal<Done | null>(null);
  // What the member sent from here, in whichever place: its row leaves them all.
  readonly sent = new Set<string>();
  private marks = new Map<string, Mark>();

  constructor(private store: Store, private channels: Channels, readonly kind: Kind) {}

  mark(item: Item, late = false) {
    let mark = this.marks.get(item.id);
    if (!mark) this.marks.set(item.id, mark = { ticked: createSignal(!late && clean(item)), refused: createSignal<NotSent | null>(null), replying: createSignal(false), open: createSignal(!!item.plan?.sheet), version: item.version });
    return mark;
  }

  // A card shows the item. `late`: it came, or changed, while the card was open, so
  // the member may not have seen it as it is. `alone`: in its thread, whose card
  // needs no tick, so that the chat's open card still gets it without one.
  shows(item: Item, late: boolean, alone = false) {
    const mark = this.mark(item, late);
    if (!mark.listed && !alone) {
      if (late) mark.ticked[1](false);
      mark.listed = true;
    }
    if (mark.version !== item.version) {
      if (late) mark.ticked[1](false);
      mark.refused[1]((was) => (was?.changes ? null : was));
      mark.version = item.version;
    }
    return mark;
  }

  // The same id for the same answer, so that one whose response was lost is not
  // given twice.
  private request(mark: Mark, of: string) {
    if (mark.request?.of !== of) mark.request = { of, id: crypto.randomUUID() };
    return mark.request.id;
  }

  // Answers whether it was sent. Throws what isn't about this row, such as no
  // connection.
  private async send(item: Item, answer: { yes: true } | { text: string }, anyway: boolean) {
    const mark = this.mark(item);
    const { version } = item, text = "text" in answer ? answer.text : undefined;
    // Words are sent for a changed task too, once the row said what changed.
    const seen = anyway || text !== undefined ? untrack(mark.refused[0])?.seen : undefined;
    const { generation } = this.store;
    const picks = item.plan && text === undefined ? await picksOf(this.channels, item.plan) : undefined;
    this.sent.add(item.id);
    const body = { version, request_id: this.request(mark, JSON.stringify([version, seen, text, picks])), ...(seen && { task_version: seen }) };
    let plan: Question | undefined;
    try {
      if (item.plan) plan = await this.store.api.post<Question>(`/channels/questions/${item.id}/answer`, { ...body, ...(text === undefined ? { choice: 0, ...(picks && { picks }) } : { text }) });
      else await this.store.api.post(`/channels/checks/${item.id}`, { ...body, ...(text === undefined ? { done: true } : { text }) });
    } catch (e) {
      if (this.store.stale(generation)) return false;
      this.sent.delete(item.id);
      if (!(e instanceof ApiError) || !e.status || e.status >= 500) throw e;
      const { question, changes, task_version } = e.data ?? {};
      batch(() => {
        if (question) this.channels.hear(question);
        mark.refused[1](changes ? { changes, seen: task_version } : { why: errorText(e) });
        mark.ticked[1](false);
      });
      // Its version may be a newer one by now.
      if (!changes) void this.channels.touched(item.channel);
      return false;
    }
    if (this.store.stale(generation)) return false;
    batch(() => {
      mark.refused[1](null);
      delete mark.request;
      if (plan) this.channels.hear(plan);
      else this.channels.settled(item.work!, false);
    });
    return true;
  }

  // Approves the plans, closes the tasks, or with `text` sends one task back or
  // refuses one plan. One
  // after the other, and what failed stays: only those that were sent are done.
  async decide(items: Item[], { text, anyway = false }: { text?: string; anyway?: boolean } = {}): Promise<Done | null> {
    if (untrack(this.busy[0]) || !items.length) return null;
    const { generation } = this.store;
    const sent: Item[] = [];
    batch(() => { this.busy[1](true); this.failed[1](null); });
    try {
      for (const item of items) if (await this.send(item, text === undefined ? { yes: true } : { text }, anyway)) sent.push(item);
    } catch (e) {
      if (!this.store.stale(generation)) this.failed[1](errorText(e));
    } finally {
      this.busy[1](false);
    }
    if (!sent.length || this.store.stale(generation)) return null;
    const [first] = sent, n = sent.length;
    if (this.kind === "check") void this.store.sync();
    const done: Done = {
      text: text !== undefined ? (first!.plan ? `Replied to ${first!.agent}` : `Sent ${quoteTitle(first!.title)} back to ${first!.agent}`)
        : this.kind === "plans" ? `Approved ${n} ${n > 1 ? "plans" : "plan"}` : n > 1 ? `Moved ${n} tasks to Done` : `Moved ${quoteTitle(first!.title)} to Done`,
      undo: () => this.undo(sent, done, text),
      // An answer to a plan until an agent has it.
      undoes: () => this.kind === "check" || sent.some((item) => this.channels.question(item.id)?.undo)
    };
    this.done[1](done);
    return done;
  }

  // Takes each of them back that still can be, then says why another couldn't.
  private async undo(sent: Item[], done: Done, text?: string) {
    let why: unknown;
    const left: Item[] = [];
    for (const item of sent) {
      try {
        // Ticked as it was, for the version that waits again.
        const mark = this.mark(item);
        if (item.plan) {
          const now = await this.store.api.delete<Question>(`/channels/questions/${item.id}/answer`);
          mark.version = now.version;
          this.sent.delete(item.id);
          this.channels.hear(now);
        } else {
          const now = await this.store.api.delete<Finished>(`/channels/checks/${item.id}`);
          mark.version = now.version;
          this.sent.delete(item.id);
          // Taken back already, and gone since.
          if ((now as { state?: string }).state === "yours") this.channels.settled({ ...item.work!, ...now }, true);
        }
        if (text === undefined) continue;
        const [words, write] = this.channels.words(item.channel, item.thread);
        if (!untrack(words).trim()) write(text);
        this.mark(item).replying[1](true);
      } catch (e) {
        why ??= e;
        left.push(item);
      }
    }
    if (left.length < sent.length) {
      if (untrack(this.done[0]) === done) this.done[1](null);
      if (this.kind === "check") void this.store.sync();
      void this.channels.touched(sent[0]!.channel);
    }
    sent.splice(0, sent.length, ...left);
    if (why) throw why;
  }
}

const decks = new WeakMap<Channels, Map<string, Deck>>();
export function deckOf(store: Store, channels: Channels, kind: Kind, channel: string): Deck {
  let all = decks.get(channels);
  if (!all) decks.set(channels, all = new Map());
  const key = `${kind}/${channel}`;
  return all.get(key) ?? all.set(key, new Deck(store, channels, kind)).get(key)!;
}
