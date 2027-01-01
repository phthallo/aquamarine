// The workspace's channels (docs/behaviour/ai/channels.md) as this window has
// them: the list, the messages loaded so far, and what is typed or not sent.
// Kept while the workspace is open, so what was loaded can be read offline and
// after leaving the screen.
import { batch, createSignal, onCleanup, untrack, type Signal } from "solid-js";
import type { ReceiptItem } from "./activity";
import { ApiError } from "./api";
import type { ChannelAccess } from "./access_words";
import { underLock } from "./capture";
import { change, refreshNeeds } from "./needs";
import { errorText } from "./notify";
import { isLocal, type Store } from "./store";
import type { AnswerSheet, Task } from "./types";

export const GENERAL = "general";
export const MAX_CHARS = 8000;
// Asks again this often while there is no live stream to say what is new.
const ASK_MS = 15_000;
// After a long break the newest messages load instead of all the missed ones.
const MISSED_PAGES = 4;
// Asks this often whether an agent still waits or runs subagents, as nothing says that it stopped.
const WAITS_MS = 45_000;
const PICKS_MS = 8 * 864e5;

// `id`: the project's, or "general".
export interface Channel { id: string; project_id: string | null; name: string; on: boolean; read_only: boolean; last_number: number; unread: number }
// `at`: when an agent last used the channel, in `recent`, and `why`: what keeps an
// own agent from starting now.
export interface Author { kind: "member" | "agent"; name: string; user_id: string | null; member?: string; at?: string; why?: string | null }
// `title` is null once the task is deleted.
export type MessageTask = { id: string; title: string | null } & Partial<Pick<Task, "status" | "board_column">>;
// `thread`: its thread's first message, or a task. The last three are only in
// the chat's form of a message.
// `answers`: the question that it answers, `picked` with one of its choices.
export interface Message {
  id: string; number: number; author: Author; text: string; thread: string | null; task_id: string | null; mentions: string[]; at: string;
  quote?: Quote;
  question?: Question; answers?: string; picked?: boolean; brief?: Brief; subagent?: ForSubagent;
  replies?: number; last_reply_at?: string | null; task?: MessageTask | null;
}
// The words of an agent's `message` that a member writes about. `name`: that agent's.
export interface Quote { message: string; text: string; name: string }
// The message is for a subagent that `agent`, signed in for `user_id`, runs, or with
// `answers` that agent's answer to such a one. `name`: others' words. `ended`: before
// the agent got the message.
export interface ForSubagent { id: string; name: string; agent: string; user_id: string; answers: string | null; ended: boolean }
// The message gives its task to `agent`. All of it is an agent's words, or only `goal`,
// a task's title and notes, when a member gave it.
export interface Brief { agent: string; goal: string; settled: string; check: string; stop: string }
// Where an agent's work stands, by what it said with a question.
export interface Standing { text: string; done: string[]; left: string[] }
export interface Answer { id: string; name: string; user_id: string | null; text: string; picked: boolean; dismissed: boolean; at: string }
// What an agent asked. `suggested`: its place in `choices`. `facts`: one for each of
// them, or empty text. `version` changes with each answer, undo and end.
// `member`: whose agent `agent` is, and `agent_id` which, when it is an own one.
// `first`: the orchestrator that has it before that member. `undo`: this member can take the answer back.
// `kind`: a plan is one too, with the step in `reason` that its agent leaves out
// until its own member approves it. An older server says nothing.
// `sheet`: parts that the member fills, sent with a choice (channel_sheet.ts).
export interface Question {
  id: string; kind?: "question" | "plan"; at: string; channel: string; thread: string | null; task?: Pick<MessageTask, "id" | "title"> | null; agent: string; member?: string; user_id?: string; agent_id?: string | null; text: string; reason: string; choices: string[]; facts?: string[] | null; sheet?: AnswerSheet | null; suggested: number | null;
  standing: Standing | null; blocked: boolean; state: "waiting" | "answered" | "withdrawn" | "left" | "expired" | "deleted" | "archived" | "off"; version: number;
  for_you: boolean; first?: string | null; undo: boolean; answer: Answer | null;
}
// The questions of a channel that wait: those that an agent can't go on without
// first, then the longest waiting. `forYou`: as in Needs you.
export const forYou = (q: Question) => q.for_you && !q.first;
export const askedIn = (channels: Channels, channel: string) => channels.asked[0]().map((id) => channels.question(id)!)
  .filter((q) => q.state === "waiting" && q.channel === channel)
  .sort((a, b) => Number(b.blocked) - Number(a.blocked) || Date.parse(a.at) - Date.parse(b.at));
// Work that waits for this member to close it. `said`: what `agent` wrote last. `why`
// is "passed" or "failed" once `checker` looked, else why it didn't. `records`: what
// the server knows that `agent` changed for it; an older one says nothing.
export interface Finished {
  id: string; task_id: string; title: string; channel: string; at: string; version: number; agent: string; said: string;
  agent_id?: string | null; checker: string | null; why: string | null; wrong: string | null; recommend: string | null; by_member: boolean; records?: ReceiptItem[];
}
export interface TaskChange { field: string; from?: unknown; to?: unknown }
export type Reply = { choice: number } | { text: string } | { dismiss: true };
// An answer that wasn't sent, with why, or with what changed on the task since the
// question was asked.
export interface Refused { reply: Reply; why?: string; changes?: TaskChange[]; seen?: string }
export interface Mentionable { name: string; user_id: string; member: string | null }
// An agent that waits now.
export interface WaitingAgent { name: string; member: string; user_id: string }
// The subagents that an agent runs now. Both texts can be empty, and are others' words.
// `id`: null for one that can't be written to. `waits` and `at`: whether the session
// that runs it waits, and when that was last here. An older server has none of these.
export interface Subagent { kind: string; description: string; id?: string | null; waits?: boolean; at?: string }
export interface RunningAgent { name: string; user_id: string; subagents: Subagent[] }
// An outside agent: the app `client`, signed in for the member `user_id`. For an own
// agent `user_id` is its own, and `member_id` its owner's. `why`: what keeps that one
// from being chosen or from starting.
export interface OutsideAgent { user_id: string; client: string; name: string; member: string; member_id?: string; why?: string | null }
// `version`: what a change of the choice was made on.
export interface Orchestrator { agent: OutsideAgent & { signed_in: boolean } | null; picked: boolean; version: number }
// The member's default, and those of their agents that they can choose.
export interface OwnOrchestrators { agent: Orchestrator["agent"]; agents: OutsideAgent[] }
// `waiting` and what follows it: not from an older server.
export interface People { mention: Mentionable[]; recent: Author[]; waiting?: WaitingAgent[]; running?: RunningAgent[]; orchestrator?: Orchestrator }
// A message whose thread has replies that the member hasn't read, and the numbers
// of the first and the last of them.
export interface Waiting { id: string; number: number; first: number; last: number }
// What agents did since the member left, `at`: the lines above the `first` newer
// message of the chat, and how many `more` there are. `text`: the question, or the
// task's title.
export interface LeftLine { kind: "asked" | "finished" | "started"; agent: string; user_id: string; member: string | null; thread: string; text: string }
export interface Left { at: string; first: number | null; lines: LeftLine[]; more: number }
// `to`: the number up to which `threads` has all of them.
interface Unread { threads: Waiting[]; to: number }
interface Page { messages: Message[]; more: boolean; last: number; unread?: Unread; left?: Left | null; answered?: Pick<Message, "id" | "replies" | "last_reply_at" | "task" | "subagent">[]; task?: MessageTask | null; standing?: Standing & { agent: string; at: string } | null }

// What is written to a subagent has a place as a thread has, of its id after this.
const TO = "to:";
export const placeFor = (subagent: string) => TO + subagent;
export const subagentAt = (place: string | null | undefined) => (place?.startsWith(TO) ? place.slice(TO.length) : undefined);
const sentTo = (place: string | null) => {
  const subagent = subagentAt(place);
  return subagent ? { subagent } : place ? { thread: place } : {};
};

// One message on the screen, which keeps its place while its replies are counted.
export interface Row { id: string; number: number; message: Signal<Message> }
// A message that is on its way, or that couldn't be sent and says why.
// `task`: the one whose thread it goes in, when its place doesn't say that.
export interface Unsent { id: string; text: string; task?: string; quote?: Quote; error: Signal<string | null> }

// The messages of a channel's chat, or of one of its threads.
export class Log {
  readonly rows = createSignal<Row[]>([]);
  // Whether there are older ones, and whether some between these and the newest are missing.
  readonly more = createSignal(false);
  readonly gap = createSignal(false);
  readonly loaded = createSignal(false);
  readonly error = createSignal<string | null>(null);
  // The task of its thread: undefined for no answer yet, null for none.
  readonly task = createSignal<MessageTask | null | undefined>();
  readonly standing = createSignal<Page["standing"]>();
  // The number of the last message that it has heard of.
  readonly last = createSignal(0);
  readonly unread = createSignal<Unread>({ threads: [], to: 0 });
  // The number up to which the chat was on screen, under "", and the replies
  // to each message.
  readonly seen = new Map<string, number>();
  readonly left = createSignal<Left | null>(null);
  // The next page has to say what came since the member left, `goes` for lines that
  // the chat didn't open at yet, and when the member was last here in this window.
  asksLeft = true;
  goes = false;
  here = 0;
  stale = false;
  shown = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private store: Store, readonly channel: string, readonly thread: string | null, private asked: (question: Question) => void) {}

  // One request at a time, so that no answer is older than the one before.
  private ask(run: (get: (query?: Record<string, string>) => Promise<Page>) => Promise<void>) {
    const { generation } = this.store;
    const get = async (query = {}) => {
      const page = await this.store.api.get<Page>(`/channels/${this.channel}/messages`, { ...(this.thread ? sentTo(this.thread) : { chat: "true", ...(this.asksLeft && { left: "true" }) }), ...query });
      if (this.store.stale(generation)) throw new Error("left");
      this.asksLeft = false;
      return page;
    };
    const asked = this.queue.then(() => run(get)).then(() => { this.error[1](null); }, (e) => {
      this.stale = true;
      if (!this.store.stale(generation)) this.error[1](errorText(e));
    });
    this.queue = asked;
    return asked;
  }

  // The newest messages, in place of what is loaded.
  load() { return this.ask((get) => this.newest(get)); }

  private async newest(get: (query?: Record<string, string>) => Promise<Page>) {
    const page = await get();
    const first = page.left?.first;
    // More than a page came since the member left: from the first of it on.
    if (first && first < (page.messages[0]?.number ?? 0)) {
      await this.near(get, first, () => { this.sinceLeft(page); this.loaded[1](true); });
      this.stale = false;
      return;
    }
    batch(() => {
      this.rows[1]([]);
      this.put(page.messages);
      this.sinceLeft(page);
      this.more[1](page.more);
      this.gap[1](false);
      this.task[1](page.task);
      this.standing[1](page.standing);
      this.loaded[1](true);
      this.last[1](page.last);
      if (page.unread) this.unread[1](page.unread);
    });
    this.stale = false;
  }

  // The messages around `number`, in place of what is loaded.
  around(number: number) {
    return this.ask((get) => this.near(get, number));
  }

  private async near(get: (query: Record<string, string>) => Promise<Page>, number: number, then?: () => void) {
    const before = await get({ before: String(number + 1) });
    const after = await get({ after: String(number) });
    batch(() => {
      this.rows[1]([]);
      this.put([...before.messages, ...after.messages]);
      this.more[1](before.more);
      this.gap[1](after.more);
      this.last[1](after.more ? after.messages.at(-1)!.number : after.last);
      this.unread[1](after.unread!);
      then?.();
    });
  }

  // An older server says nothing.
  private sinceLeft(page: Page) {
    if (page.left === undefined) return;
    this.goes = !!page.left;
    this.left[1](page.left);
  }

  older() {
    return this.ask(async (get) => {
      const first = untrack(this.rows[0])[0];
      if (!first || !untrack(this.more[0])) return;
      const page = await get({ before: String(first.number) });
      batch(() => {
        this.put(page.messages);
        this.more[1](page.more);
      });
    });
  }

  // What came since: new messages, and new replies to earlier ones.
  catchUp() {
    return this.ask(async (get) => {
      if (!untrack(this.loaded[0])) return this.newest(get);
      this.stale = false;
      for (let n = 0; n < MISSED_PAGES; n++) {
        const page = await get({ after: String(untrack(this.last[0])) });
        batch(() => {
          this.put(page.messages);
          this.sinceLeft(page);
          if (this.thread) this.task[1](page.task);
          if (this.thread) this.standing[1](page.standing);
          for (const change of page.answered ?? []) {
            untrack(this.rows[0]).find((r) => r.id === change.id)?.message[1]((m) => ({ ...m, ...change }));
          }
          this.gap[1](page.more);
          if (page.unread) this.unread[1](page.unread);
          this.last[1]((last) => (page.more ? page.messages.at(-1)!.number : Math.max(last, page.last)));
        });
        if (!page.more) return;
      }
    });
  }

  put(messages: Message[]) {
    for (const m of messages) if (m.question) this.asked(m.question);
    const had = untrack(this.rows[0]);
    const known = new Map(had.map((r) => [r.id, r]));
    const fresh = messages.filter((m) => {
      const row = known.get(m.id);
      row?.message[1]((now) => ({ ...now, ...m }));
      return !row;
    });
    if (fresh.length) this.rows[1]([...had, ...fresh.map((m): Row => ({ id: m.id, number: m.number, message: createSignal(m) }))].sort((a, b) => a.number - b.number));
  }
}

// By their place, "<channel>/<thread or nothing>".
interface Kept { drafts: Record<string, string>; unsent: Record<string, Omit<Unsent, "error">[]> }

export class Channels {
  readonly list = createSignal<Channel[] | null>(null);
  readonly error = createSignal<string | null>(null);
  // The server's line while it refuses every channel, for encrypted notes.
  readonly refused = createSignal<string | null>(null);
  private logs = new Map<string, Log>();
  private people = new Map<string, Signal<People | null>>();
  // The choices of an orchestrator that are on their way, and what the server had last.
  private choosing = new Map<string, { saved: Orchestrator; left: number; failed: boolean; queue: Promise<void> }>();
  private asksAgain = new Map<string, ReturnType<typeof setTimeout>>();
  // Each with a way to set it that isn't a change by this window.
  private drafts = new Map<string, { draft: Signal<string>; put: (text: string) => void }>();
  private unsent = new Map<string, Signal<Unsent[]>>();
  // The number each channel was marked read to in this window.
  private marked = new Map<string, number>();
  private questions = new Map<string, Signal<Question | undefined>>();
  private refusals = new Map<string, Signal<Refused | null>>();
  // The question that the box of its thread answers.
  readonly replying = createSignal<Question | null>(null);
  // The questions above a channel's writing box that its box doesn't answer, as the
  // member writes an ordinary message.
  readonly aside = createSignal<ReadonlySet<string>>(new Set());
  // What waits for this member in all channels, once a screen shows its cards.
  readonly plans = createSignal<string[]>([]);
  // The questions that wait, for whomever.
  readonly asked = createSignal<string[]>([]);
  readonly finished = createSignal<Finished[]>([]);
  // What agents ask more access for in a project, by its channel, once it shows.
  private access = new Map<string, Signal<ChannelAccess>>();
  private cards = 0;
  private knowsPlans = false;
  private knowsWork = false;
  private questionsAt = "1970-01-01T00:00:00Z";
  private watchers = 0;
  private unwatch: (() => void) | undefined;
  private listing: Promise<void> | null = null;
  private listAgain = false;
  private sending = new Map<string, Promise<void>>();
  // What this window changed since it was last kept: the places of drafts, and
  // the ids of unsent messages with their place, or null for one that is gone.
  private changed = { drafts: new Set<string>(), unsent: new Map<string, string | null>() };
  // The drafts typed in here since the box or the window lost the focus.
  private typed = new Set<string>();
  private keeping = false;
  private restored = false;
  private windows: BroadcastChannel | undefined;
  readonly generation: number;

  constructor(private store: Store) {
    this.generation = store.generation;
    const key = store.keptKey("channel_drafts");
    if (key && typeof BroadcastChannel !== "undefined") {
      this.windows = new BroadcastChannel(`aquamarine:${key}`);
      this.windows.onmessage = () => this.keep();
    }
    this.keep();
  }

  // Hears what is new for as long as a caller is on the screen.
  watch() {
    if (!this.watchers++) {
      const tell = (id: string | null) => void this.touched(id);
      const ask = setInterval(() => { if (!this.store.live.up && !this.store.offline && !document.hidden) tell(null); }, ASK_MS);
      this.store.channelWatch.add(tell);
      const left = () => { this.typed.clear(); this.keep(); };
      window.addEventListener("blur", left, true);
      this.unwatch = () => { left(); window.removeEventListener("blur", left, true); clearInterval(ask); this.store.channelWatch.delete(tell); };
      tell(null);
    }
    onCleanup(() => { if (!--this.watchers) this.unwatch?.(); });
  }

  // For as long as a caller shows the cards of plans and finished work.
  watchCards() {
    if (!this.cards++) void this.askQuestions(), void this.askFinished();
    onCleanup(() => { this.cards--; });
  }

  // Something in channel `id`, or in any of them, may be new. The list comes
  // first, as it says which are off and refuse the rest.
  async touched(id: string | null) {
    const hear = (key: string) => !id || key === id;
    for (const log of this.logs.values()) if (hear(log.channel)) log.stale = true;
    await this.refresh();
    if (this.store.stale(this.generation)) return;
    const on = (key: string) => hear(key) && !untrack(this.list[0])?.some((c) => c.id === key && !c.on);
    const caught = [...this.logs.values()].filter((log) => log.shown && on(log.channel)).map((log) => log.catchUp());
    if (this.questions.size || this.cards) void Promise.all(caught).then(() => this.askQuestions());
    if (this.cards) void this.askFinished();
    for (const key of this.people.keys()) if (on(key)) void this.askPeople(key);
    for (const key of this.access.keys()) if (hear(key)) void this.askAccess(key);
  }

  accessIn(channel: string) {
    let access = this.access.get(channel);
    if (!access) {
      this.access.set(channel, access = createSignal<ChannelAccess>({ waiting: [], answered: [] }));
      void this.askAccess(channel);
    }
    return access[0];
  }

  // General has none, as events have no project. An older server has no such route.
  private async askAccess(channel: string) {
    if (channel === GENERAL) return;
    const found = await this.store.api.get<ChannelAccess>("/agent_access", { project: channel }).catch(() => null);
    if (found && !this.store.stale(this.generation)) this.access.get(channel)![1](found);
  }

  refresh(): Promise<void> {
    if (this.listing) {
      this.listAgain = true;
      return this.listing;
    }
    const ask = async () => {
      do {
        this.listAgain = false;
        try {
          const list = await this.store.api.get<Channel[]>("/channels");
          if (this.store.stale(this.generation)) return;
          batch(() => { this.list[1](list); this.refused[1](null); this.error[1](null); });
        } catch (e) {
          if (this.store.stale(this.generation)) return;
          if (e instanceof ApiError && e.status === 422) this.refused[1](e.message);
          else this.error[1](errorText(e));
        }
      } while (this.listAgain);
    };
    this.listing = ask().finally(() => { this.listing = null; });
    return this.listing;
  }

  log(channel: string, thread: string | null) {
    const key = `${channel}/${thread ?? ""}`;
    let log = this.logs.get(key);
    if (!log) this.logs.set(key, log = new Log(this.store, channel, thread, (question) => this.hear(question)));
    return log;
  }

  private questionAt(id: string) {
    let question = this.questions.get(id);
    if (!question) this.questions.set(id, question = createSignal<Question>());
    return question;
  }

  question(id: string) { return this.questionAt(id)[0](); }

  // Whether the message is an answer that was undone.
  undone(m: Message) {
    const question = m.answers && this.question(m.answers);
    return !!question && question.answer?.id !== m.id;
  }

  notSent(id: string) {
    let refused = this.refusals.get(id);
    if (!refused) this.refusals.set(id, refused = createSignal<Refused | null>(null));
    return refused;
  }

  // The newest of what is known of a question. An answer that was undone is no
  // reply any more, which the chat isn't told. Needs you has those that wait for
  // this member.
  hear(question: Question) {
    const [now, set] = this.questionAt(question.id);
    const was = untrack(now);
    if (was && was.version > question.version) return;
    batch(() => {
      set(question);
      if (was && question.version > was.version) this.notSent(question.id)[1](null);
      if (was && question.for_you && question.state !== was.state) {
        if (question.state === "waiting") void refreshNeeds(this.store);
        else this.leaves(question.id);
      }
      if (!was?.answer || was.answer.id === question.answer?.id) return;
      const thread = question.thread ?? question.id;
      const row = untrack(this.log(question.channel, null).rows[0]).find((r) => { const m = untrack(r.message[0]); return (m.thread ?? m.id) === thread; });
      row?.message[1]((m) => ({ ...m, ...(m.replies && { replies: m.replies - 1 }) }));
    });
  }

  // A question, a plan or finished work doesn't wait in Needs you any more.
  private leaves(id: string) {
    const rest = <T extends { id: string }>(all: T[]) => all.filter((one) => one.id !== id);
    change((all) => ({
      ...all, items: rest(all.items),
      channels: all.channels.flatMap((n) => {
        const { plans, checks } = n;
        const now = { ...n, ...(plans && { plans: rest(plans) }), ...(checks && { checks: rest(checks) }) };
        return now.plans?.length || now.checks?.length ? [now] : [];
      })
    }));
  }

  // The member closed the work or sent it back, or with `again` took that back.
  settled(work: Finished, again: boolean) {
    this.finished[1]((all) => [...all.filter((w) => w.id !== work.id), ...(again ? [work] : [])]);
    if (again) void refreshNeeds(this.store);
    else this.leaves(work.id);
  }

  // An older server has no such route.
  private async askFinished() {
    const found = await this.store.api.get<Finished[]>("/channels/checks").catch(() => null);
    if (!found || this.store.stale(this.generation)) return;
    batch(() => {
      this.finished[1](found);
      this.knowsWork = true;
      this.keepWords();
    });
  }

  // Words for a plan or for work that went are kept in the thread's box, unless they
  // are being typed now. Once it is known what waits.
  private keepWords() {
    if (!this.knowsWork || !this.knowsPlans) return;
    const waits = new Set([...untrack(this.finished[0]).map((w) => w.task_id), ...[...this.questions.values()].flatMap(([q]) => { const plan = untrack(q); return plan?.kind === "plan" && plan.state === "waiting" ? [plan.thread ?? plan.id] : []; })]);
    for (const [place, { draft: [words, write] }] of [...this.drafts]) {
      const [channel, thread, reply] = place.split("/");
      if (reply !== "reply" || this.typed.has(place) || !untrack(words).trim() || waits.has(thread!)) continue;
      this.moveWords([words, write], this.draft(channel!, thread!));
    }
  }

  // Puts typed words after those of another box.
  moveWords([words, write]: Signal<string>, [there, put]: Signal<string>) {
    put([untrack(there), untrack(words)].filter((text) => text.trim()).join("\n"));
    write("");
  }

  // What is typed in a channel's own box to answer the question above it.
  answerTo(q: Question) { return this.draft(q.channel, `${q.id}/answer`); }

  // For `undoAnswer`, where that box shows the question again.
  readonly backAbove = (now: Question, words: string) => {
    const [draft, write] = this.answerTo(now);
    if (words && now.state === "waiting" && !untrack(draft).trim()) write(words);
  };

  // The agent's words that the box of a thread answers, kept as what is typed there.
  quoted(channel: string, thread: string): Quote | undefined {
    const text = this.draft(channel, `${thread}/quote`)[0]();
    try { return text ? JSON.parse(text) as Quote : undefined; } catch { return undefined; }
  }

  quote(channel: string, thread: string, quote: Quote | null) {
    this.draft(channel, `${thread}/quote`)[1](quote ? JSON.stringify(quote) : "");
    if (quote) this.replying[1](null);
  }

  // What is typed to send the work on `task` back, or to refuse a plan for it.
  words(channel: string, task: string) { return this.draft(channel, `${task}/reply`); }

  // What the member pressed on the sheet of a question and didn't send.
  picked(q: Question) { return this.draft(q.channel, `${q.id}/picks`); }

  // What changed on the questions since they were last asked for.
  private async askQuestions() {
    const found = await this.store.api.get<{ at: string; questions: Question[] }>("/channels/questions", { since: this.questionsAt }).catch(() => null);
    if (!found || this.store.stale(this.generation)) return;
    this.questionsAt = found.at;
    batch(() => {
      for (const question of found.questions) this.hear(question);
      // An answer typed for a question that ended goes to the box of its thread, as
      // the words for finished work do.
      for (const [place, { draft }] of [...this.drafts]) {
        const [, id, answer] = place.split("/");
        // No question waits that long.
        if (answer === "picks" && Date.parse(untrack(draft[0]).slice(0, 24)) < Date.now() - PICKS_MS) draft[1]("");
        const question = answer === "answer" && !this.typed.has(place) && untrack(draft[0]).trim() ? untrack(() => this.question(id!)) : undefined;
        if (question && question.state !== "waiting") this.moveWords(draft, this.draft(question.channel, question.thread ?? question.id));
      }
      this.asked[1](found.questions.filter((q) => q.kind !== "plan" && q.state === "waiting").map((q) => q.id));
      this.plans[1](found.questions.filter((q) => q.kind === "plan" && q.for_you && q.state === "waiting").map((q) => q.id));
      this.knowsPlans = true;
      this.keepWords();
    });
  }

  // Answers whether the reply was sent. `seen` is the changed task that the
  // member sends it for all the same.
  async answer(question: Question, reply: Reply, seen?: string) {
    const [, refuse] = this.notSent(question.id);
    try {
      const picks = "choice" in reply ? await picksOf(this, question) : undefined;
      this.hear(await this.store.api.post<Question>(`/channels/questions/${question.id}/answer`, { ...reply, ...(picks && { picks }), version: question.version, request_id: crypto.randomUUID(), ...(seen && { task_version: seen }) }));
      batch(() => {
        refuse(null);
        if (untrack(this.replying[0])?.id === question.id) this.replying[1](null);
      });
      void this.touched(question.channel);
      return true;
    } catch (e) {
      if (this.store.stale(this.generation)) return false;
      const { question: now, changes, task_version } = (e instanceof ApiError && e.data) || {};
      batch(() => {
        if (now) this.hear(now);
        if (now && now.state !== "waiting" && untrack(this.replying[0])?.id === question.id) this.replying[1](null);
        refuse(changes ? { reply, changes, seen: task_version } : { reply, why: errorText(e) });
      });
      return false;
    }
  }

  // Typed words go back to the box they came from: the thread's, or `put`.
  async undoAnswer(question: Question, put?: (now: Question, words: string) => void) {
    const { answer } = question;
    try {
      const now = await this.store.api.delete<Question>(`/channels/questions/${question.id}/answer`);
      batch(() => {
        this.hear(now);
        const words = answer && !answer.picked && !answer.dismissed ? answer.text : "";
        if (put) put(now, words);
        else if (words && now.state === "waiting") {
          const [draft, write] = this.draft(question.channel, question.thread ?? question.id);
          if (!untrack(draft).trim()) write(words);
          this.replying[1](now);
        }
      });
    } finally {
      void this.touched(question.channel);
    }
  }

  peopleOf(channel: string) {
    let people = this.people.get(channel);
    if (!people) {
      this.people.set(channel, people = createSignal<People | null>(null));
      void this.askPeople(channel);
    }
    return people[0];
  }

  private async askPeople(channel: string) {
    const found = await this.store.api.get<People>(`/channels/${channel}/people`).catch(() => null);
    if (this.store.stale(this.generation)) return;
    const [now, set] = this.people.get(channel)!;
    // A choice that is on its way, or that an earlier answer doesn't have yet, stays.
    if (found) set((had) => (had?.orchestrator && found.orchestrator && (this.choosing.has(channel) || found.orchestrator.version < had.orchestrator.version) ? { ...found, orchestrator: had.orchestrator } : found));
    clearTimeout(this.asksAgain.get(channel));
    const people = untrack(now);
    if (people?.waiting?.length || people?.running?.length) this.asksAgain.set(channel, setTimeout(() => { if (this.watchers) void this.askPeople(channel); }, WAITS_MS));
  }

  // Shows the choice at once. When it can't be saved, it shows what the server
  // has and throws, and choices made after it aren't sent.
  async choose(channel: string, agent: OutsideAgent | null) {
    const set = this.people.get(channel)![1];
    const show = (orchestrator: Orchestrator) => set((people) => people && { ...people, orchestrator });
    const now = untrack(this.people.get(channel)![0])!.orchestrator!;
    let turn = this.choosing.get(channel);
    if (!turn) this.choosing.set(channel, turn = { saved: now, left: 0, failed: false, queue: Promise.resolve() });
    const { queue } = turn;
    turn.left++;
    show({ ...now, picked: true, agent: agent && { ...agent, signed_in: true } });
    const save = async () => {
      try {
        if (!turn.failed) turn.saved = await this.store.api.put<Orchestrator>(`/channels/${channel}/orchestrator`, { agent: agent && { user_id: agent.user_id, client: agent.client }, version: turn.saved.version });
      } catch (e) {
        turn.failed = true;
        if (e instanceof ApiError && e.data?.orchestrator) turn.saved = e.data.orchestrator;
        throw e;
      } finally {
        if (!--turn.left) {
          this.choosing.delete(channel);
          if (!this.store.stale(this.generation)) show(turn.saved);
          // It may have been saved though the answer was lost.
          if (turn.failed) void this.askPeople(channel);
        }
      }
    };
    const saving = queue.then(save);
    turn.queue = saving.catch(() => undefined);
    return saving;
  }

  // What is typed for a channel, or for one of its threads.
  draft(channel: string, thread: string | null): Signal<string> {
    return this.draftAt(`${channel}/${thread ?? ""}`).draft;
  }

  private draftAt(place: string) {
    let kept = this.drafts.get(place);
    if (!kept) {
      const [text, put] = createSignal("");
      const set = (next: string) => { const now = put(next); this.changed.drafts.add(place); this.typed.add(place); this.keep(); return now; };
      this.drafts.set(place, kept = { draft: [text, set as Signal<string>[1]], put });
    }
    return kept;
  }

  unsentIn(channel: string, thread: string | null): Signal<Unsent[]> {
    return this.unsentAt(`${channel}/${thread ?? ""}`);
  }

  private unsentAt(place: string) {
    let unsent = this.unsent.get(place);
    if (!unsent) this.unsent.set(place, unsent = createSignal<Unsent[]>([]));
    return unsent;
  }

  post(channel: string, thread: string | null, text: string, task?: string, quote?: Quote) {
    const one: Unsent = { id: crypto.randomUUID(), text, ...(task && { task }), ...(quote && { quote }), error: createSignal<string | null>(null) };
    this.unsentIn(channel, thread)[1]((all) => [...all, one]);
    this.changed.unsent.set(one.id, `${channel}/${thread ?? ""}`);
    this.keep();
    this.send(channel, thread, one);
  }

  // One after the other in a channel, so that they are posted in the order they
  // were written. Sent again with the same id, so the server posts it once.
  send(channel: string, thread: string | null, one: Unsent) {
    one.error[1](null);
    this.sending.set(channel, (this.sending.get(channel) ?? Promise.resolve()).then(() => this.deliver(channel, thread, one)));
  }

  private async deliver(channel: string, thread: string | null, one: Unsent) {
    // Discarded in another window while it waited.
    if (this.store.stale(this.generation) || !untrack(this.unsentIn(channel, thread)[0]).includes(one)) return;
    if (one.task) {
      // A task made just now has its own id on the server only once it is there.
      if (isLocal(this.store.serverId(one.task))) await this.store.flush();
      if (this.store.stale(this.generation)) return;
      one.task = this.store.serverId(one.task);
      this.changed.unsent.set(one.id, `${channel}/${thread ?? ""}`);
      this.keep();
      if (isLocal(one.task)) return void one.error[1]("Not sent");
    }
    try {
      const message = await this.store.api.post<Message>(`/channels/${channel}/messages`, { text: one.text, request_id: one.id, ...sentTo(thread), ...(one.task && { thread: one.task }), ...(one.quote && { quote: one.quote }) });
      if (this.store.stale(this.generation)) return;
      const log = this.log(channel, thread);
      // It is among the newest, which a gap parts from what is loaded.
      if (untrack(log.gap[0])) await log.load();
      batch(() => {
        log.put([message]);
        this.discard(channel, thread, one);
      });
      void this.touched(channel);
    } catch (e) {
      if (!this.store.stale(this.generation)) one.error[1](`Not sent: ${errorText(e)}`);
    }
  }

  discard(channel: string, thread: string | null, one: Unsent) {
    this.unsentIn(channel, thread)[1]((all) => all.filter((o) => o !== one));
    this.changed.unsent.set(one.id, null);
    this.keep();
  }

  async read(channel: string, number: number) {
    if (number <= (this.marked.get(channel) ?? 0)) return;
    this.marked.set(channel, number);
    this.list[1]((list) => list && list.map((c) => (c.id === channel && c.unread && number >= c.last_number ? { ...c, unread: 0 } : c)));
    try {
      await this.store.api.post(`/channels/${channel}/read`, { number });
    } catch {
      if (this.marked.get(channel) === number) this.marked.delete(channel);
    }
  }

  async turn(channel: string, on: boolean) {
    const now = await this.store.api.put<Channel>(`/channels/${channel}`, { on });
    if (this.store.stale(this.generation)) return;
    this.list[1]((list) => list && list.map((c) => (c.id === channel ? now : c)));
    void this.touched(channel);
  }

  // Drafts and messages that weren't sent stay on this device over a reload,
  // beside another window's: this one writes only what it changed, and takes the
  // rest from there. A burst of changes is written once.
  private keep() {
    const key = this.store.keptKey("channel_drafts");
    if (!key || this.keeping) return;
    this.keeping = true;
    void underLock(key, async () => {
      const text = await this.store.readKept(key);
      this.keeping = false;
      if (this.store.stale(this.generation)) return this.windows?.close();
      const kept = text ? JSON.parse(text) as Kept : { drafts: {}, unsent: {} };
      const { drafts, unsent } = this.changed;
      for (const place of drafts) kept.drafts[place] = untrack(this.draftAt(place).draft[0]);
      for (const place in kept.unsent) kept.unsent[place] = kept.unsent[place]!.filter((one) => !unsent.has(one.id));
      for (const [id, place] of unsent) {
        const one = place != null && untrack(this.unsentAt(place)[0]).find((o) => o.id === id);
        if (one) (kept.unsent[place] ??= []).push({ id, text: one.text, ...(one.task && { task: one.task }), ...(one.quote && { quote: one.quote }) });
      }
      for (const all of [kept.drafts, kept.unsent]) for (const place in all) if (!all[place]!.length) delete all[place];
      this.take(kept);
      if (!drafts.size && !unsent.size) return;
      this.changed = { drafts: new Set(), unsent: new Map() };
      try {
        await this.store.writeKept(key, Object.keys(kept.drafts).length || Object.keys(kept.unsent).length ? JSON.stringify(kept) : null);
        this.windows?.postMessage(null);
      } catch (e) {
        // Written with the next change.
        this.changed = { drafts: new Set([...drafts, ...this.changed.drafts]), unsent: new Map([...unsent, ...this.changed.unsent]) };
        throw e;
      }
    }).catch((e) => {
      this.keeping = false;
      console.warn("What was typed in Channels could not be kept on this device", e);
    });
  }

  // What another window typed, sent or discarded. It never replaces a draft while
  // someone types in it. The other's unsent messages show here only after a
  // reload, as they may be on their way.
  private take(kept: Kept) {
    batch(() => {
      for (const place of Object.keys(kept.drafts)) this.draftAt(place);
      for (const [place, { draft, put }] of this.drafts) if (!this.typed.has(place) || !untrack(draft[0])) put(kept.drafts[place] ?? "");
      for (const [place, [, set]] of this.unsent) {
        const ids = kept.unsent[place]?.map((one) => one.id) ?? [];
        set((all) => (all.every((one) => ids.includes(one.id)) ? all : all.filter((one) => ids.includes(one.id))));
      }
      if (this.restored) return;
      this.restored = true;
      for (const [place, unsent] of Object.entries(kept.unsent)) {
        this.unsentAt(place)[1]((all) => unsent.map((one) => all.find((o) => o.id === one.id) ?? { ...one, error: createSignal<string | null>("Not sent") }));
      }
    });
  }
}

// What an answer to a question with a sheet sends beside the choice.
export const picksOf = async (channels: Channels, q: Question) => (q.sheet ? (await import("./channel_sheet")).picks(channels, q) : undefined);

const open = new WeakMap<Store, Channels>();

// The channels of the workspace that is open now.
export function channelsOf(store: Store): Channels {
  let channels = open.get(store);
  if (!channels || store.stale(channels.generation)) open.set(store, channels = new Channels(store));
  return channels;
}
