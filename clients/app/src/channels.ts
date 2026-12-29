// The workspace's channels (docs/behaviour/ai/channels.md) as this window has
// them: the list, the messages loaded so far, and what is typed or not sent.
// Kept while the workspace is open, so what was loaded can be read offline and
// after leaving the screen.
import { batch, createSignal, onCleanup, untrack, type Signal } from "solid-js";
import { ApiError } from "./api";
import { errorText } from "./notify";
import type { Store } from "./store";
import type { Task } from "./types";

export const GENERAL = "general";
export const MAX_CHARS = 8000;
// Asks again this often while there is no live stream to say what is new.
const ASK_MS = 15_000;
// After a long break the newest messages load instead of all the missed ones.
const MISSED_PAGES = 4;
const KEEP_MS = 300;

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
interface Page { messages: Message[]; more: boolean; last: number; answered?: Pick<Message, "id" | "replies" | "last_reply_at" | "task">[]; task?: MessageTask | null }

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
      });
      this.stale = false;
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

interface Kept { drafts: Record<string, string>; unsent: Record<string, { id: string; text: string }[]> }

export class Channels {
  readonly list = createSignal<Channel[] | null>(null);
  readonly error = createSignal<string | null>(null);
  // The server's line while it refuses every channel, for encrypted notes.
  readonly refused = createSignal<string | null>(null);
  private logs = new Map<string, Log>();
  private people = new Map<string, Signal<People | null>>();
  private drafts = new Map<string, Signal<string>>();
  private unsent = new Map<string, Signal<Unsent[]>>();
  // The number each channel was marked read to in this window.
  private marked = new Map<string, number>();
  private watchers = 0;
  private unwatch: (() => void) | undefined;
  private listing: Promise<void> | null = null;
  private listAgain = false;
  private keeping: ReturnType<typeof setTimeout> | undefined;
  private restored: Promise<void>;
  readonly generation: number;

  constructor(private store: Store) {
    this.generation = store.generation;
    this.restored = this.restore();
  }

  // Hears what is new for as long as a caller is on the screen.
  watch() {
    if (!this.watchers++) {
      const tell = (id: string | null) => void this.touched(id);
      const ask = setInterval(() => { if (!this.store.live.up && !this.store.offline && !document.hidden) tell(null); }, ASK_MS);
      this.store.channelWatch.add(tell);
      this.unwatch = () => { clearInterval(ask); this.store.channelWatch.delete(tell); };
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
    const key = `${channel}/${thread ?? ""}`;
    let draft = this.drafts.get(key);
    if (!draft) {
      const [text, set] = createSignal("");
      draft = [text, ((next: string) => { const now = set(next); this.keep(); return now; }) as Signal<string>[1]];
      this.drafts.set(key, draft);
    }
    return draft;
  }

  unsentIn(channel: string, thread: string | null): Signal<Unsent[]> {
    const key = `${channel}/${thread ?? ""}`;
    let unsent = this.unsent.get(key);
    if (!unsent) this.unsent.set(key, unsent = createSignal<Unsent[]>([]));
    return unsent;
  }

  post(channel: string, thread: string | null, text: string) {
    const one: Unsent = { id: crypto.randomUUID(), text, error: createSignal<string | null>(null) };
    this.unsentIn(channel, thread)[1]((all) => [...all, one]);
    void this.send(channel, thread, one);
  }

  // Sent again with the same id, so the server posts it once.
  async send(channel: string, thread: string | null, one: Unsent) {
    one.error[1](null);
    this.keep();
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
    this.keep();
  }

  async read(channel: string, number: number) {
    if (number <= (this.marked.get(channel) ?? 0)) return;
    this.marked.set(channel, number);
    this.list[1]((list) => list && list.map((c) => (c.id === channel && c.unread ? { ...c, unread: 0 } : c)));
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

  // Drafts and messages that weren't sent stay on this device over a reload.
  private keep() {
    clearTimeout(this.keeping);
    const key = this.store.keptKey("channel_drafts");
    if (key) this.keeping = setTimeout(() => void this.restored.then(() => {
      if (this.store.stale(this.generation)) return;
      const kept: Kept = { drafts: {}, unsent: {} };
      for (const [at, [text]] of this.drafts) if (untrack(text).trim()) kept.drafts[at] = untrack(text);
      for (const [at, [all]] of this.unsent) if (untrack(all).length) kept.unsent[at] = untrack(all).map(({ id, text }) => ({ id, text }));
      const any = Object.keys(kept.drafts).length || Object.keys(kept.unsent).length;
      return this.store.writeKept(key, any ? JSON.stringify(kept) : null);
    }).catch(() => {}), KEEP_MS);
  }

  private async restore() {
    const key = this.store.keptKey("channel_drafts");
    const text = key && await this.store.readKept(key).catch(() => null);
    if (!text || this.store.stale(this.generation)) return;
    const kept = JSON.parse(text) as Kept;
    const at = (place: string) => place.split("/") as [string, string];
    batch(() => {
      for (const [place, draft] of Object.entries(kept.drafts)) {
        const [channel, thread] = at(place);
        const [now, set] = this.draft(channel, thread || null);
        if (!untrack(now)) set(draft);
      }
      for (const [place, unsent] of Object.entries(kept.unsent)) {
        const [channel, thread] = at(place);
        this.unsentIn(channel, thread || null)[1]((all) => [...unsent.filter((u) => !all.some((o) => o.id === u.id)).map(({ id, text }): Unsent => ({ id, text, error: createSignal<string | null>("Not sent") })), ...all]);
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
