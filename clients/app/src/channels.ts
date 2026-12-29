// The workspace's channels (docs/behaviour/ai/channels.md) as this window has
// them: the list, the messages loaded so far, and what is typed or not sent.
// Kept while the workspace is open, so what was loaded can be read offline and
// after leaving the screen.
import { batch, createSignal, onCleanup, untrack, type Signal } from "solid-js";
import { ApiError } from "./api";
import { underLock } from "./capture";
import { errorText } from "./notify";
import type { Store } from "./store";
import type { Task } from "./types";

export const GENERAL = "general";
export const MAX_CHARS = 8000;
// Asks again this often while there is no live stream to say what is new.
const ASK_MS = 15_000;
// After a long break the newest messages load instead of all the missed ones.
const MISSED_PAGES = 4;

// `id`: the project's, or "general".
export interface Channel { id: string; project_id: string | null; name: string; on: boolean; read_only: boolean; last_number: number; unread: number }
export interface Author { kind: "member" | "agent"; name: string; user_id: string | null; member?: string }
// `title` is null once the task is deleted.
export type MessageTask = { id: string; title: string | null } & Partial<Pick<Task, "status" | "board_column">>;
// `thread`: its thread's first message, or a task. The last three are only in
// the chat's form of a message.
export interface Message {
  id: string; number: number; author: Author; text: string; thread: string | null; task_id: string | null; mentions: string[]; at: string;
  replies?: number; last_reply_at?: string | null; task?: MessageTask | null;
}
export interface Mentionable { name: string; user_id: string; member: string | null }
export interface People { mention: Mentionable[]; recent: Author[] }
// A message whose thread has replies that the member hasn't read, and the numbers
// of the first and the last of them.
export interface Waiting { id: string; number: number; first: number; last: number }
// `to`: the number up to which `threads` has all of them.
interface Unread { threads: Waiting[]; to: number }
interface Page { messages: Message[]; more: boolean; last: number; unread?: Unread; answered?: Pick<Message, "id" | "replies" | "last_reply_at" | "task">[]; task?: MessageTask | null }

// One message on the screen, which keeps its place while its replies are counted.
export interface Row { id: string; number: number; message: Signal<Message> }
// A message that is on its way, or that couldn't be sent and says why.
export interface Unsent { id: string; text: string; error: Signal<string | null> }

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
  // The number of the last message that it has heard of.
  readonly last = createSignal(0);
  readonly unread = createSignal<Unread>({ threads: [], to: 0 });
  // The number up to which the chat was on screen, under "", and the replies
  // to each message.
  readonly seen = new Map<string, number>();
  stale = false;
  shown = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private store: Store, readonly channel: string, readonly thread: string | null) {}

  // One request at a time, so that no answer is older than the one before.
  private ask(run: (get: (query?: Record<string, string>) => Promise<Page>) => Promise<void>) {
    const { generation } = this.store;
    const get = async (query = {}) => {
      const page = await this.store.api.get<Page>(`/channels/${this.channel}/messages`, { ...(this.thread ? { thread: this.thread } : { chat: "true" }), ...query });
      if (this.store.stale(generation)) throw new Error("left");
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
  load() {
    return this.ask(async (get) => {
      const page = await get();
      batch(() => {
        this.rows[1]([]);
        this.put(page.messages);
        this.more[1](page.more);
        this.gap[1](false);
        this.task[1](page.task);
        this.loaded[1](true);
        this.last[1](page.last);
        if (page.unread) this.unread[1](page.unread);
      });
      this.stale = false;
    });
  }

  // The messages around `number`, in place of what is loaded.
  around(number: number) {
    return this.ask(async (get) => {
      const before = await get({ before: String(number + 1) });
      const after = await get({ after: String(number) });
      batch(() => {
        this.rows[1]([]);
        this.put([...before.messages, ...after.messages]);
        this.more[1](before.more);
        this.gap[1](after.more);
        this.last[1](after.more ? after.messages.at(-1)!.number : after.last);
        this.unread[1](after.unread!);
      });
    });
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
    if (!untrack(this.loaded[0])) return this.load();
    return this.ask(async (get) => {
      this.stale = false;
      for (let n = 0; n < MISSED_PAGES; n++) {
        const page = await get({ after: String(untrack(this.last[0])) });
        batch(() => {
          this.put(page.messages);
          if (this.thread) this.task[1](page.task);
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
interface Kept { drafts: Record<string, string>; unsent: Record<string, { id: string; text: string }[]> }

export class Channels {
  readonly list = createSignal<Channel[] | null>(null);
  readonly error = createSignal<string | null>(null);
  // The server's line while it refuses every channel, for encrypted notes.
  readonly refused = createSignal<string | null>(null);
  private logs = new Map<string, Log>();
  private people = new Map<string, Signal<People | null>>();
  // Each with a way to set it that isn't a change by this window.
  private drafts = new Map<string, { draft: Signal<string>; put: (text: string) => void }>();
  private unsent = new Map<string, Signal<Unsent[]>>();
  // The number each channel was marked read to in this window.
  private marked = new Map<string, number>();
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

  // Something in channel `id`, or in any of them, may be new. The list comes
  // first, as it says which are off and refuse the rest.
  async touched(id: string | null) {
    const hear = (key: string) => !id || key === id;
    for (const log of this.logs.values()) if (hear(log.channel)) log.stale = true;
    await this.refresh();
    if (this.store.stale(this.generation)) return;
    const on = (key: string) => hear(key) && !untrack(this.list[0])?.some((c) => c.id === key && !c.on);
    for (const log of this.logs.values()) if (log.shown && on(log.channel)) void log.catchUp();
    for (const key of this.people.keys()) if (on(key)) void this.askPeople(key);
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
    if (!log) this.logs.set(key, log = new Log(this.store, channel, thread));
    return log;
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
    if (found && !this.store.stale(this.generation)) this.people.get(channel)![1](found);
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

  post(channel: string, thread: string | null, text: string) {
    const one: Unsent = { id: crypto.randomUUID(), text, error: createSignal<string | null>(null) };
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
    try {
      const message = await this.store.api.post<Message>(`/channels/${channel}/messages`, { text: one.text, request_id: one.id, ...(thread && { thread }) });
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
        if (one) (kept.unsent[place] ??= []).push({ id, text: one.text });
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

const open = new WeakMap<Store, Channels>();

// The channels of the workspace that is open now.
export function channelsOf(store: Store): Channels {
  let channels = open.get(store);
  if (!channels || store.stale(channels.generation)) open.set(store, channels = new Channels(store));
  return channels;
}
