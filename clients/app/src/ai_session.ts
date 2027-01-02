import { createSignal } from "solid-js";
import { ApiError, Superseded, type SealedNote, type SealedRecord } from "./api";
import { addLine, clearDrafts, draftOf, dropDraft, hasDraft } from "./ai_drafts";
import { keysFor } from "./collection_keys";
import { hostFor } from "./extensions/hosts";
import type { ProposedRecord } from "./extensions/host";
import type { Store } from "./store";
import { LOCAL_IDS } from "./store/shared";
import type { AiAction, AiBlock, AiContext, AiRun, CalendarEvent, Moves, RunAgain, Task } from "./types";
import type { CanvasSpot } from "./point_context";
import { saysDay } from "./ai_refs";
import { notice, noticePartly } from "./notify";
import { allowedLabels, noteTextAllowed } from "./suggest_setting";
import type { RunPiece } from "./live";
import { calendarZone, dayOf, toInput } from "./zone";
import { fmtDate, fmtFullDate, isoDate, localDay, noteTitle, quotedDays, titleDay, workspaceTimeOfDay, workspaceToday } from "./format";
import { serverDay } from "./event_times";
import { fieldWord } from "./field_labels";
import { plainText } from "./markdown";
import { proseDates } from "./note_dates";

// The agent's note writes this device builds and encrypts where notes are
// end-to-end encrypted, as `SEALED_NOTE_WRITES` in the server's toolbox.rs.
export const SEALED_NOTE_WRITES: ReadonlySet<string> = new Set(["notes_create", "notes_append", "notes_upsert", "notes_replace_section", "notes_update", "notes_add_results", "notes_replace_line", "notes_insert_after"]);

export type Verb = "apply" | "reject" | "undo";
// "reopen": Undo on a dismiss, which puts the changes back to waiting.
export type BulkVerb = Verb | "reopen";
export interface Bulk {
  verb: BulkVerb;
  // What the done ones read as: "5 added".
  past: string;
  total: number;
  done: number;
  // `refused`: it would fail again, as one edited since does.
  failed: { action: AiAction; error: string; refused?: boolean }[];
  running: boolean;
}

// The server decides at most this many changes per batch request.
const BATCH = 100;

// Tools that change a note's body, which a sync does not bring.
const NOTE_EDITS = new Set(["notes_update", "notes_append", "notes_upsert", "notes_replace_section", "notes_add_results"]);

// How long a waiting change the server refused is left before it is tried again.
const PARKED_RETRY_MS = 5 * 60 * 1000;

// One conversation. A thread started by dragging onto something keeps
// what it was dropped on: the context sent with each of its messages, a
// label for it, and how to find that element again to point at it.
export interface Thread {
  id: string;
  runs: AiRun[];
  // How many messages come before `runs`, not loaded yet.
  earlier?: number;
  busy: boolean;
  // Messages sent while a run was going, oldest first, each with the
  // context it was typed with.
  queued: Queued[];
  error: string | null;
  // A run was asked for and its id hasn't come back; `stopAsked` is a Stop
  // pressed meanwhile, done once the id comes.
  starting?: boolean;
  stopAsked?: boolean;
  context?: AiContext | undefined;
  label?: string | undefined;
  // What sort of record the label names, such as "Calendar".
  kind?: string | undefined;
  anchor?: string | undefined;
  // Selectors of the other records asked about along with the anchor.
  also?: string[] | undefined;
  // The labels of the records asked about after the first, in order.
  others?: string[] | undefined;
  route?: string | undefined;
  parent?: string | undefined;
  // The empty spot of a canvas the thread was started on, where "Place on
  // canvas" puts an answer.
  spot?: CanvasSpot | undefined;
  // The thread's selection was read from a note (Pointed.noteText).
  noteText?: boolean | undefined;
  // It left the AI chat widget, or started anew, with unsent text, so a card
  // shows it.
  kept?: boolean;
  // Where the text it is about was drawn, for a thread without an anchor.
  place?: Place | undefined;
  // Asked from the header's search field, so its card hangs under it.
  hung?: boolean | undefined;
  // Opened again after a reload, before what it is about has been named.
  unnamed?: boolean | undefined;
  // The phone's card of it was closed.
  closed?: boolean;
  // Opened again after a reload: the ids its last message was sent with, or
  // null when that message went with text the tab doesn't keep.
  asked?: AiContext | null | undefined;
}

// A pane's selector and the index of a block of text in it.
export interface Place { pane: string; block: number }

// A card as this tab keeps it for a reload. It holds ids and no text, because
// the text may be encrypted; the messages come from the server again.
interface KeptCard extends Pick<Thread, "anchor" | "also" | "route" | "place" | "spot" | "noteText" | "hung" | "asked"> {
  conversation: string;
  context: AiContext;
  named: boolean;
  // The conversation of the card it was started from.
  parent: string | undefined;
  active: boolean;
  // It showed above the composer of a narrow window.
  phone: boolean;
  // Today's write box had it on a wide window.
  box?: boolean;
}
// `driven`: the running runs whose model this page calls.
interface KeptCards { owner: string; cards: KeptCard[]; driven: string[] }

const KEPT_CONTEXT = ["task_ids", "event_ids", "page_ids", "project_ids", "days", "records", "page_id", "extension_id", "screen", "timezone", "search_first"] as const;
const keptOf = (context: AiContext | undefined): AiContext => Object.fromEntries(KEPT_CONTEXT.flatMap((k) => (context?.[k] ? [[k, context[k]]] : [])));

// Whether a route holds text the user wrote: the words of a search, or a tag.
export const routeHasText = (route: string) => ["search", "tag"].includes(route.split("/")[0]);

// What a question goes with. `fromNotes`: the parts that hold note text.
// `highlight`: the text the person selected, which `context.selection` may
// hold after text picked with the crosshair. `said`: the person saw the line
// that says it goes (text_sent.tsx).
interface Sent extends Repeat { context: AiContext; fromNotes: ("selection" | "days" | "labels" | "found_notes")[]; highlight?: string | undefined; said: boolean }
// A question asked again: the run it repeats, and the service the member has
// signed in to since.
export interface Repeat { again?: RunAgain; signedIn?: string }
export interface Queued { id: string; prompt: string; sent: Sent }

export type Branch = Pick<Thread, "context" | "label" | "kind" | "anchor" | "also" | "others" | "route" | "parent" | "spot" | "noteText" | "place" | "hung">;

// An extension named "views" has tools that start the same.
export const makesView = (a: AiAction) => /^views_(create|update)$/.test(a.tool);
const VIEW_WORDS = /\b(view|board|kanban|table|gallery|timeline|chart|graph|(book)?shel(f|ves)|layout|covers?|arrange|group(ed)? by)s?\b/i;

let threadCount = 0;
let queuedCount = 0;
const newThread = (from: Partial<Thread> = {}): Thread => ({ id: `t${++threadCount}`, runs: [], busy: false, queued: [], error: null, ...from });

// The server stores a run's reply text every 250 ms while it streams. With
// the live stream open, the text comes from it, and the run is asked for
// when it ends, proposes a change, or has been quiet this long.
export const RUN_POLL_MS = 300;
export const LIVE_CHECK_MS = 5000;

// A thread worth keeping on screen: it has messages, is waiting, failed,
// was started about something, or holds unsent text.
export const hasContent = (t: Thread) => !!(t.runs.length || t.busy || t.queued.length || t.error || t.label || t.kept);
const conversationOf = (t: Thread | undefined) => t?.runs.at(-1)?.conversation_id;

// A run's answer as blocks. A run from before answers had them shows its
// reply, and its question apart from it.
export function blocksOf(run: AiRun): AiBlock[] {
  if (run.blocks?.length) return run.blocks;
  const list: AiBlock[] = [];
  const asked = run.question?.text;
  if (run.reply) list.push({ type: "text", text: asked && run.reply.endsWith(asked) ? run.reply.slice(0, -asked.length).trim() : run.reply });
  if (run.question) list.push({ type: "question", ...run.question });
  return list;
}

// What a run's block says of the questions that its message answered.
export const answeredText = (b: Extract<AiBlock, { type: "answered" }>) => `Answered: ${b.questions.map(proseDates).join(" ")}`;

// Whether the latest answer has buttons that send a message.
export function offersNext(t: Thread): boolean {
  const run = t.runs.at(-1);
  if (!run || t.busy || run.status !== "done") return false;
  return blocksOf(run).some((b) => (b.type === "question" && b.options.length > 0) || (b.type === "actions" && b.items.some((item) => !item.open)));
}

// The AI conversations and the changes they proposed, kept apart from what
// shows them: closing a thread leaves its proposals on the screens they
// change. After a reload the open cards and the proposals still waiting come
// back from the server. Thread objects keep their identity until closed or
// restarted, so views keyed on them keep their own state.
export class AiSession {
  threads: Thread[] = [newThread()];
  active = this.threads[0].id;
  // The thread in the AI chat widget, which no floating card shows.
  chatId: string | undefined;
  // The thread that Today's write box goes on with on a wide window, which no
  // floating card shows. A narrow window's box has the active one.
  boxId: string | undefined;
  // Every action seen in this session, newest state, oldest first.
  actions = new Map<string, AiAction>();
  // The context each run of this session was sent with, by run id.
  private sentWith = new Map<string, Sent>();

  constructor(private store: Store) {}

  get thread(): Thread { return this.threads.find((t) => t.id === this.active) || this.threads[0]; }
  get runs(): AiRun[] { return this.thread.runs; }
  get busy(): boolean { return this.thread.busy; }
  get error(): string | null { return this.thread.error; }
  // Whether any thread is waiting on the model.
  get working(): boolean { return this.threads.some((t) => t.busy); }
  find(id: string | undefined): Thread | undefined { return this.threads.find((t) => t.id === id); }

  // Undecided workspace changes; another service's are only in the bar and in
  // Needs you (needs.ts).
  // One a device applies without asking is not the member's to review.
  get proposals(): AiAction[] { return [...this.actions.values()].filter((a) => a.status === "proposed" && !a.remote && !a.auto_apply); }
  // Those to another service, and the messages to other people among them.
  get toServices(): AiAction[] { return [...this.actions.values()].filter((a) => a.status === "proposed" && (a.remote || a.reply)); }
  // Accepted workspace changes that can still be taken back.
  get undoable(): AiAction[] { return [...this.actions.values()].filter((a) => a.status === "applied" && a.undoable && !a.remote); }
  latest(action: AiAction) { return this.actions.get(action.id) || action; }
  // Whether the workspace open now is still, or again, the one open at this
  // call, for the same person. A change given with the question, such as a
  // late answer's, is shown there only.
  fromHere() {
    const key = this.store.keptKey("ai");
    return (action?: AiAction): boolean => {
      const here = key === this.store.keptKey("ai");
      if (here && action) this.set(action);
      return here;
    };
  }

  private put(thread: Thread, run: AiRun) {
    const i = thread.runs.findIndex((r) => r.id === run.id);
    thread.runs = i < 0 ? [...thread.runs, run] : thread.runs.map((r, n) => (n === i ? run : r));
    for (const action of run.actions) this.keepAction(action, run.prompt);
    if (run.status !== "running") this.driven.delete(run.id);
    // Not for each piece of a reply's text.
    if (i < 0 || run.status !== "running") this.keep();
    // A draft for encrypted notes is sealed here as soon as it comes, not at the next sync.
    if (run.actions.some((a) => a.auto_apply && a.status === "proposed" && a.tool === "notes_create")) void this.applyWaiting();
    this.store.changed();
  }

  // A new thread about what the user dropped onto, made the active one.
  branch(from: Branch = {}): Thread {
    const thread = newThread(from);
    this.threads = [...this.threads.filter((t) => hasContent(t) || t.id === this.chatId || t.id === this.boxId), thread];
    // A narrow window shows one card, so this one closes the one before.
    const before = this.find(this.active);
    if (before && this.phoneTrays.size) before.closed = true;
    this.active = thread.id;
    this.keep();
    this.store.changed();
    return thread;
  }

  // Makes a thread the AI chat widget's, a new one when none is named. The
  // write boxes go on in another thread. The one the widget showed before
  // stays in History, and here only while it `waits`.
  openInChat(id?: string): Thread {
    const thread = this.find(id) ?? newThread();
    const left = this.find(this.chatId);
    if (left) left.kept = hasDraft(left.id);
    thread.kept = false;
    this.threads = this.threads.filter((t) => t !== left || t === thread || this.waits(t));
    if (!this.threads.includes(thread)) this.threads.push(thread);
    this.chatId = thread.id;
    if (this.boxId === thread.id) this.boxId = undefined;
    if (this.active === thread.id || !this.find(this.active)) this.writeElsewhere();
    this.keep();
    this.store.changed();
    return thread;
  }

  // Whether a thread works, has a question to answer or holds unsent text, so
  // that starting another one must not close it.
  waits(t: Thread): boolean {
    const last = t.runs.at(-1);
    return t.busy || t.queued.length > 0 || hasDraft(t.id) || (last?.status === "done" && !!last.question && !last.question.dismissed);
  }

  // Whether a narrow window shows the active thread's card.
  get onPhone(): boolean { return this.phoneTrays.size > 0; }

  // Frees Today's write box on a wide window. Its thread goes on in a card
  // while it `waits`, with the box's unsent `words`, and else closes.
  leaveBox(words: string) {
    const thread = this.find(this.boxId);
    if (!thread) return;
    if (words) draftOf(thread.id)[1]((text) => addLine(text, words));
    if (!this.waits(thread)) return this.close(thread.id);
    this.boxId = undefined;
    this.keep();
    this.store.changed();
  }

  // Opens a saved conversation in the AI chat widget. Answers false when it
  // no longer exists.
  async resumeChat(conversation: string): Promise<boolean> {
    const generation = this.store.generation;
    const before = this.chatId;
    const thread = await this.load(conversation);
    // Another conversation was opened there meanwhile.
    if (this.store.stale(generation) || this.chatId !== before) return true;
    if (!thread) return false;
    this.openInChat(this.add(thread).id);
    return true;
  }

  private picks = 0;
  // The thread of a conversation picked in History, with its messages as the
  // server has them now. Null when it was deleted, and undefined when another
  // one was picked or another workspace opened meanwhile.
  async fromHistory(conversation: string): Promise<string | null | undefined> {
    const { generation } = this.store;
    const pick = ++this.picks;
    const loaded = await this.fetch(conversation);
    if (this.store.stale(generation) || pick !== this.picks) return undefined;
    if (!loaded) {
      this.forget(conversation);
      return null;
    }
    const held = this.holding(conversation);
    if (!held) return this.add(loaded).id;
    if (!held.busy) {
      held.runs = loaded.runs;
      held.earlier = loaded.earlier ?? 0;
      this.follow(held);
    }
    return held.id;
  }

  private holding(conversation: string | undefined) {
    return this.threads.find((t) => t.runs.some((r) => r.conversation_id === conversation));
  }

  // The thread of a saved conversation, not yet among `threads` when it had
  // to be fetched. Null when the conversation no longer exists.
  private async load(conversation: string, from: Partial<Thread> = {}): Promise<Thread | null> {
    return this.holding(conversation) ?? this.fetch(conversation, from);
  }

  private async fetch(conversation: string, from: Partial<Thread> = {}): Promise<Thread | null> {
    try {
      const runs = await this.messagesOf(conversation);
      return runs.length ? newThread({ runs, earlier: runs[0].earlier ?? 0, ...from }) : null;
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  }

  // The latest messages of a conversation, or those before `before`. One about a
  // thing of a sheet shows there (answer_sheet.tsx).
  private async messagesOf(conversation: string, before?: string): Promise<AiRun[]> {
    const all = await this.store.api.aiConversation(conversation, ...(before ? [before] as const : []));
    const runs = all.filter((r) => !r.thing), earlier = all[0]?.earlier;
    if (!runs.length && earlier) return this.messagesOf(conversation, all[0].id);
    return runs.length && earlier ? [{ ...runs[0], earlier }, ...runs.slice(1)] : runs;
  }

  // Whether the message of `run` was sent from this page.
  sentHere(run: AiRun) { return this.sentWith.has(run.id); }

  // Puts the messages before those a thread holds in front of them.
  async loadEarlier(id: string) {
    const thread = this.find(id);
    const [first] = thread?.runs ?? [];
    if (!thread?.earlier || !first) return;
    const generation = this.store.generation;
    const runs = await this.messagesOf(first.conversation_id, first.id);
    if (this.store.stale(generation) || thread.runs[0]?.id !== first.id) return;
    for (const action of runs.flatMap((r) => r.actions)) if (!this.actions.has(action.id)) this.keepAction(action);
    thread.runs = [...runs, ...thread.runs];
    thread.earlier = runs[0]?.earlier ?? 0;
    this.store.changed();
  }

  // Adds a loaded thread and follows its running reply. Answers the thread
  // that has the conversation, which may have been opened meanwhile.
  private add(thread: Thread): Thread {
    const held = this.holding(conversationOf(thread));
    if (held) return held;
    this.threads = [...this.threads, thread];
    this.follow(thread);
    return thread;
  }

  private follow(thread: Thread) {
    const last = thread.runs.at(-1);
    if (last?.status !== "running") return;
    thread.busy = true;
    void this.poll(thread, last, this.store.generation);
  }

  // The cards kept in this tab that are not open again yet, and the runs a
  // page before this one drove, read once for the open person and workspace.
  private readFor: string | null = null;
  private unopened: KeptCard[] = [];
  private leftRuns = new Set<string>();
  private driven = new Set<string>();
  private readCards(owner: string) {
    if (this.readFor === owner) return;
    this.readFor = owner;
    let kept: KeptCards | null = null;
    try { kept = JSON.parse(this.store.openCards || "null"); } catch { /* starts with none */ }
    const mine = kept?.owner === owner ? kept : null;
    this.unopened = mine?.cards ?? [];
    this.leftRuns = new Set(mine?.driven);
  }

  private keep() {
    const owner = this.store.keptKey("ai_cards");
    if (!owner) return;
    this.readCards(owner);
    const cards = [...this.unopened, ...this.threads.flatMap((t) => this.cardOf(t) ?? [])];
    const driven = [...this.leftRuns, ...this.driven];
    const kept: KeptCards = { owner, cards, driven };
    // A record made on this device has its server id by the next load.
    const text = cards.length || driven.length ? JSON.stringify(kept).replace(LOCAL_IDS, (id) => this.store.serverId(id)) : null;
    if (text !== this.store.openCards) this.store.openCards = text;
  }

  private cardOf(t: Thread): KeptCard | null {
    const conversation = conversationOf(t);
    if (!conversation || t.id === this.chatId || t.closed) return null;
    const context = keptOf(t.context);
    // The days of a thread about note text were read from that text.
    if (t.noteText) delete context.days;
    const { anchor, also, place, spot, noteText, hung } = t;
    const route = t.route && routeHasText(t.route) ? undefined : t.route;
    const active = t.id === this.active;
    return { conversation, context, ...(t.id === this.boxId && { box: true }), asked: this.askedOf(t), named: !!(t.label || t.unnamed), anchor, also, route, place, spot, noteText, hung, parent: conversationOf(this.find(t.parent)), active, phone: active && (this.phoneTrays.size > 0 || this.cardWaiting) };
  }

  private askedOf(t: Thread): AiContext | null | undefined {
    const sent = this.sentWith.get(t.runs.at(-1)!.id)?.context;
    if (!sent) return t.asked;
    // A day's own text is made again from its date.
    const isDay = !t.noteText && !!(t.anchor || t.context?.days) && sent.selection === t.context?.selection;
    const fromText = sent.found_notes || (t.noteText && sent.days) || (sent.selection && !isDay);
    return fromText ? null : keptOf(sent);
  }

  // The trays of a narrow window that show the active thread's card.
  private phoneTrays = new Set<symbol>();
  // The card a narrow window showed before a reload is loaded, and waits for
  // a tray to show it.
  cardWaiting = false;
  // `shown` is null on a wide window, whose cards show beside the page.
  cardIn(tray: symbol, shown: boolean | null) {
    const was = this.phoneTrays.delete(tray);
    if (shown) this.phoneTrays.add(tray);
    if (shown !== false) this.thread.closed = false;
    else if (was && !this.phoneTrays.size) this.thread.closed = true;
    this.keep();
  }

  // Opens the cards from before a reload again. One that can't be fetched
  // stays kept until the workspace next loads.
  private reopening = -1;
  private async reopen() {
    const owner = this.store.keptKey("ai_cards");
    const generation = this.store.generation;
    if (!owner || !this.store.aiEnabled || this.reopening === generation) return;
    this.readCards(owner);
    if (!this.unopened.length && !this.leftRuns.size) return;
    this.reopening = generation;
    try {
      await this.endLeftRuns();
      const loaded = await Promise.all(this.unopened.map(async (card) => {
        const { context, asked, anchor, also, route, place, spot, noteText, hung, named } = card;
        try {
          return { card, thread: await this.load(card.conversation, { context, asked, anchor, also, route, place, spot, noteText, hung, unnamed: named }) };
        } catch {
          return null;
        }
      }));
      if (this.store.stale(generation)) return;
      const opened = loaded.flatMap((l) => {
        // One deleted in History meanwhile is no longer kept.
        if (!l || !this.unopened.includes(l.card)) return [];
        this.unopened = this.unopened.filter((c) => c !== l.card);
        return l.thread ? [{ card: l.card, thread: this.add(l.thread) }] : [];
      });
      const blank = !hasContent(this.thread) && !hasDraft(this.active);
      for (const { card, thread } of opened) {
        if (thread.id === this.chatId) continue;
        thread.parent ??= this.holding(card.parent)?.id;
        if (card.box) this.boxId = thread.id;
        if (!card.active || !blank) continue;
        this.active = thread.id;
        this.cardWaiting = card.phone;
      }
      this.keep();
      this.store.changed();
    } finally {
      if (this.reopening === generation) this.reopening = -1;
    }
  }

  // A run whose model the page called stopped with that page.
  private async endLeftRuns() {
    if (!this.leftRuns.size) return;
    const { api } = this.store;
    const { endLeftRun } = await import("./device_loop");
    await Promise.all([...this.leftRuns].map(async (id) => { if (await endLeftRun(api, id)) this.leftRuns.delete(id); }));
  }

  // A conversation was deleted in History, so its next message starts another.
  forget(conversation: string) {
    this.unopened = this.unopened.filter((c) => c.conversation !== conversation);
    for (const t of this.threads) if (t.runs.some((r) => r.conversation_id === conversation)) this.restart(t.id);
    this.keep();
  }

  private writeElsewhere() {
    let next = this.threads.filter((t) => t.id !== this.chatId && !hasContent(t)).at(-1);
    if (!next) this.threads = [...this.threads, next = newThread()];
    this.active = next.id;
  }

  // "Ask about this" in a record's menu: the shell opens the AI about the
  // record with the `data-ref` given, beside it when it shows.
  // `kind` names an extension record's extension.
  private about: ((ref: string, label: string, kind?: string) => void) | null = null;
  onAskAbout(handler: (ref: string, label: string, kind?: string) => void) {
    this.about = handler;
    return () => { if (this.about === handler) this.about = null; };
  }
  askAbout(ref: string, label: string, kind?: string) {
    this.about?.(ref, label, kind);
  }

  // A record's name, read after threads about it were opened.
  named(record: string, name: string) {
    for (const t of this.threads) {
      if (t.context?.records?.includes(record) && !t.context.labels?.[record]) t.context = { ...t.context, labels: { ...t.context.labels, [record]: name } };
    }
    this.store.changed();
  }

  focus(id: string) {
    if (this.active === id || !this.find(id)) return;
    this.active = id;
    this.keep();
    this.store.changed();
  }

  // Closes a thread; its waiting changes keep showing in place. Branches
  // of it stay open on their own.
  close(id: string) {
    dropDraft(id);
    this.cardWaiting = false;
    this.threads = this.threads.filter((t) => t.id !== id);
    if (this.boxId === id) this.boxId = undefined;
    if (!this.find(this.active)) {
      const last = this.threads.filter((t) => t.id !== this.chatId).at(-1);
      if (last) this.active = last.id;
      else this.writeElsewhere();
    }
    this.keep();
    this.store.changed();
  }

  // A moved date takes the place of the skip it was made with, which may have
  // come first.
  private keepAction(action: AiAction, prompt?: string) {
    if (action.moves) this.actions.delete(action.moves.id);
    this.actions.set(action.id, withArguments(action));
    // A workflow's prompt is not what the member asks for now.
    if (action.workflow_name) prompt = "";
    if (prompt == null || action.status !== "proposed" || this.checked.has(action.id) || !SEALED_NOTE_WRITES.has(action.tool)) return;
    this.checked.add(action.id);
    void this.dropRefused(action, prompt).catch(() => this.checked.delete(action.id));
  }

  // The server can't read what a change to an encrypted note was refused for,
  // so this device leaves out a new one (sealed_corrections.ts).
  private checked = new Set<string>();
  private async dropRefused(action: AiAction, prompt: string): Promise<boolean> {
    const { store } = this;
    if (!store.holdsNotesKey || !(await store.sealsNoteOf(action))) return false;
    const here = this.fromHere();
    if (!(await (await import("./sealed_corrections")).wasRefused(store, action, prompt)) || !here()) return false;
    here(await store.api.rejectAiAction(action.id));
    return true;
  }
  private keepRefused(action: AiAction) {
    const { store } = this;
    if (SEALED_NOTE_WRITES.has(action.tool)) void store.sealsNoteOf(action).then(async (seals) => { if (seals) await (await import("./sealed_corrections")).keepRefused(store, action); }).catch(() => {});
  }

  // A run started elsewhere, such as a question asked in a note: the
  // changes it proposes wait on the screens they change, as the bar's do.
  // The run stays out of the bar's conversation.
  track(run: AiRun) {
    if (!run.actions.length) return;
    for (const action of run.actions) this.keepAction(action);
    this.store.changed();
  }

  set(action: AiAction) {
    this.keepAction(action);
    this.store.changed();
  }

  // Starts a run in a thread, the active one unless named, and answers
  // once the server has it; the run is then polled until it ends, whether
  // or not anything shows the thread. A branch sends what it was dropped
  // on along with the screen's own context. A message sent while the
  // thread is busy, or while earlier ones still wait, joins its queue and
  // goes once the runs before it end. The parts in `off` were switched off
  // and are sent from neither the screen nor the branch. `said`: the line
  // about highlighted text showed as the person sent this. A thread given
  // itself gets the message also when it was closed.
  async ask(prompt: string, screen: AiContext, to?: string | Thread, off: ReadonlySet<keyof AiContext> = new Set(), said = false, repeat: Repeat = {}): Promise<boolean> {
    const thread = (typeof to === "object" ? to : this.find(to)) || this.thread;
    const context = { ...mergeContext(thread.context, screen) };
    if (off.has("days") && saysDay(context)) delete context.selection;
    for (const part of off) delete context[part];
    const labels = labelsFor(context.labels, context.records);
    if (labels) context.labels = labels;
    else delete context.labels;
    const fromNotes: Sent["fromNotes"] = ["found_notes"];
    // A day read from a note's words is note text too (point_text.ts), and so
    // are the words of a record link on a canvas.
    if (thread.noteText) fromNotes.push("selection", "labels", ...(thread.context?.days ? ["days" as const] : []));
    const highlight = off.has("selection") ? undefined : screen.selection;
    // A queued question can't be held later, when nobody waits for it.
    if (thread.busy || thread.queued.length) {
      const generation = this.store.generation;
      if (await this.holds(highlight, said) || this.store.stale(generation)) return false;
    }
    return this.send(thread, prompt, { context, fromNotes, highlight, said, ...repeat });
  }

  // How many questions were held. The fields check the permission again when
  // it changes, so that the line shows (text_sent.tsx).
  held = 0;
  private hold() {
    this.held++;
    this.store.changed();
  }
  // Whether a question must wait until the person has seen that its
  // highlighted text goes to the AI.
  async holds(highlight: string | undefined, said: boolean): Promise<boolean> {
    if (!highlight || said || await noteTextAllowed(this.store).catch(() => false)) return false;
    this.hold();
    return true;
  }

  // The context without the encrypted text that may not go to the model now:
  // the permission can end while a question waits, or before it is tried again.
  // Text the person highlighted needs no permission once the field said that it goes.
  private async allowed({ again: _, context, fromNotes, highlight, said, ...rest }: Sent): Promise<Sent> {
    const kept = { ...context };
    const unsaid = !!highlight && !said;
    const [labels, notes] = await Promise.all([
      context.labels && allowedLabels(this.store, context.labels),
      !(unsaid || fromNotes.some((part) => context[part])) || noteTextAllowed(this.store)
    ]);
    if (labels) kept.labels = labels;
    else delete kept.labels;
    if (!notes) {
      for (const part of fromNotes) delete kept[part];
      if (unsaid) delete kept.selection;
      else if (highlight && fromNotes.includes("selection")) kept.selection = highlight;
    }
    return { ...rest, context: kept, fromNotes, highlight, said };
  }

  // Asks a run's prompt again with the context it was sent with, not the
  // route and selection of now. `screen` stands in for a run whose context
  // this session did not send, such as one from history; `said` as in ask().
  async retry(run: AiRun, screen: AiContext, threadId?: string, off: ReadonlySet<keyof AiContext> = new Set(), said = false, repeat: Repeat = { again: { retries: run.id } }): Promise<boolean> {
    const thread = this.find(threadId) || this.thread;
    const sent = this.sentWith.get(run.id);
    if (!sent) return this.ask(run.prompt, thread.asked ?? screen, thread.id, off, said, repeat);
    return this.send(thread, run.prompt, { ...sent, ...repeat }, false);
  }
  // Whether the question of `run`, whose service is now signed in to, may run
  // again by itself: nothing was asked or typed since, and it goes with what
  // it was sent with, not with what the screen shows now.
  goesOn(run: AiRun, thread: Thread): boolean {
    return thread.runs.at(-1)?.id === run.id && !thread.busy && !thread.queued.length && !hasDraft(thread.id) && (this.sentWith.has(run.id) || !!thread.asked);
  }
  signedInFor(run: AiRun): string | undefined { return this.sentWith.get(run.id)?.signedIn; }
  // Not after a reload that dropped text the run was about.
  canRetry(run: AiRun, thread: Thread) { return this.sentWith.has(run.id) || thread.asked !== null; }

  // Whether the latest message has buttons that send what the screen shows
  // now: an answer's options, or Try again on a run from history.
  sendsScreen(t: Thread): boolean {
    const run = t.runs.at(-1);
    const tryAgain = run?.status === "failed" || (!!run && blocksOf(run).some((b) => b.type === "sign_in"));
    return offersNext(t) || (!t.busy && tryAgain && !this.sentWith.has(run!.id) && t.asked === undefined);
  }

  private async send(thread: Thread, prompt: string, sent: Sent, first = true): Promise<boolean> {
    if (!thread.busy && !thread.queued.length) return this.start(thread, prompt, sent, first);
    thread.queued.push({ id: `q${++queuedCount}`, prompt, sent });
    this.store.changed();
    if (!thread.busy) void this.next(thread);
    return true;
  }

  // Stops the thread's running run before its next request to the model;
  // the poll then ends and the queue moves on.
  async cancel(threadId?: string) {
    const thread = this.find(threadId) || this.thread;
    if (thread.starting) { thread.stopAsked = true; return; }
    const run = thread.runs.at(-1);
    if (!run || run.status !== "running") return;
    await this.stopRun(thread, run);
  }

  // The run as it stands after the request.
  private async stopRun(thread: Thread, run: AiRun): Promise<AiRun> {
    const here = this.fromHere();
    try {
      const stopped = await this.store.api.cancelAiRun(run.id);
      // A local model's run stops on this device too, mid-request.
      void import("./device_loop").then((m) => m.stopDeviceRun(run.id));
      if (here()) this.put(thread, stopped);
      return stopped;
    } catch (e) {
      notice({ kind: "failed", text: (e as Error).message || "That didn't work. Try again." });
      return run;
    }
  }

  unqueue(threadId: string, queuedId: string) {
    const thread = this.find(threadId);
    if (!thread) return;
    thread.queued = thread.queued.filter((q) => q.id !== queuedId);
    this.store.changed();
  }

  // Sends the oldest queued message, also once the thread is closed. One the
  // server would not take goes back to the front, so the queue waits for the
  // next send.
  private async next(thread: Thread) {
    const item = thread.queued.shift();
    if (!item) return;
    if (!(await this.start(thread, item.prompt, item.sent, false))) {
      thread.queued.unshift(item);
      this.store.changed();
    }
  }

  // `first`: the person sends it now, so it can be held and given back
  // where its highlighted text may not go.
  private async start(thread: Thread, prompt: string, wanted: Sent, first: boolean): Promise<boolean> {
    const generation = this.store.generation;
    thread.busy = true;
    thread.error = null;
    thread.starting = true;
    thread.stopAsked = false;
    this.store.changed();
    let run: AiRun, sent: Sent;
    try {
      sent = await this.allowed(wanted);
      if (this.store.stale(generation)) return false;
      if (first && wanted.highlight && !sent.context.selection) {
        thread.starting = thread.stopAsked = thread.busy = false;
        this.hold();
        // One sent during the check doesn't wait for this one.
        void this.next(thread);
        return false;
      }
      const views = await this.viewsFor(thread, prompt, sent.context).catch(() => undefined);
      if (this.store.stale(generation)) return false;
      run = await this.store.aiRun(prompt, { ...withServerIds(this.store, sent.context), view: undefined, views }, thread.runs.at(-1)?.conversation_id, wanted.again);
    } catch (e) {
      thread.starting = thread.stopAsked = false;
      if (this.store.stale(generation)) return false;
      // The answer to an earlier press was lost, or another window asked again.
      if (wanted.again && e instanceof ApiError && e.status === 409) {
        if (await this.caughtUp(thread, generation)) return true;
        if (this.store.stale(generation)) return false;
      }
      thread.busy = false;
      thread.error = (e as Error).message;
      this.store.changed();
      return false;
    }
    const stop = thread.stopAsked;
    thread.starting = thread.stopAsked = false;
    if (this.store.stale(generation)) return false;
    const { context } = sent;
    const { device_loop: offer, ...started } = run;
    run = started;
    // A local model: this device calls it, and the run is followed as any other.
    if (offer) {
      const runId = run.id;
      const store = this.store;
      const { timezone } = store;
      // Drafts are the assistant's alone, as `makes_draft` on the server.
      const drafts = !context.light && !context.capture;
      this.driven.add(runId);
      void import("./device_loop").then(async (m) => m.driveDeviceRun(drafts ? await m.draftingApi(store, runId) : store.api, offer, m.openingOf(offer, context, timezone), undefined, store));
    }
    this.sentWith.set(run.id, sent);
    this.put(thread, run);
    if (stop && run.status === "running") run = await this.stopRun(thread, run);
    void this.poll(thread, run, generation);
    return true;
  }

  // The fields of what a saved view can show, for a message that asks for one,
  // with one open, or after one was proposed.
  private async viewsFor(thread: Thread, prompt: string, { view, light, capture }: AiContext) {
    const asked = thread.runs.flatMap((r) => r.actions).filter(makesView).at(-1);
    if (light || capture || !(view || asked || VIEW_WORDS.test(prompt))) return undefined;
    const last = asked && this.latest(asked);
    return (await import("./views/generic/ask")).viewsContext(this.store, prompt, view, last?.result?.id ?? str(last?.arguments.id));
  }

  // Shows the runs another window added to a thread's conversation, and
  // follows the last one. Answers false when there are none.
  private async caughtUp(thread: Thread, generation: number): Promise<boolean> {
    const stops = this.stops;
    const known = new Set(thread.runs.map((r) => r.id));
    const runs = await this.store.api.aiConversation(conversationOf(thread)!).catch(() => []);
    if (this.stops !== stops) return true;
    const added = runs.filter((r) => !known.has(r.id) && !r.thing);
    if (this.store.stale(generation) || !added.length) return false;
    for (const run of added) this.put(thread, run);
    void this.poll(thread, added.at(-1)!, generation);
    return true;
  }

  private async poll(thread: Thread, run: AiRun, generation: number) {
    const stops = this.stops;
    const over = () => this.stops !== stops || this.store.stale(generation);
    try {
      while (run.status === "running") {
        const heard = await this.wait(thread, run.id, this.store.live.up ? LIVE_CHECK_MS : RUN_POLL_MS);
        if (over()) return;
        if (heard === "text") {
          run = thread.runs.find((r) => r.id === run.id) ?? run;
          continue;
        }
        run = await this.store.aiRunStatus(run.id);
        if (over()) return;
        this.put(thread, run);
      }
      await this.refreshReplaced(thread, run, over);
    } catch (e) {
      if (!over()) thread.error = (e as Error).message;
    } finally {
      if (!over()) {
        thread.busy = false;
        this.store.changed();
        void this.next(thread);
        // Its question shows in Needs you, as no conversation here has it.
        if (!this.threads.includes(thread)) void import("./needs").then((m) => m.refreshNeeds(this.store));
      }
    }
  }

  // Follows no run any more: the store stops.
  stop() {
    this.stops++;
    this.heard();
  }
  private stops = 0;

  // Runs being followed, each with what ends its wait: "text" when a piece
  // from the live stream was put in place, "ask" when the run should be
  // asked for.
  private waiting = new Map<string, { thread: Thread; wake: (heard: "text" | "ask") => void }>();

  private wait(thread: Thread, id: string, ms: number): Promise<"text" | "ask"> {
    return new Promise((resolve) => {
      const wake = (heard: "text" | "ask") => {
        clearTimeout(timer);
        if (this.waiting.get(id)?.wake === wake) this.waiting.delete(id);
        resolve(heard);
      };
      const timer = setTimeout(() => wake("ask"), ms);
      this.waiting.set(id, { thread, wake });
    });
  }

  // A run's text from the live stream. Only the reply and step are taken from it;
  // an end, a new change or text that doesn't follow on asks for the run.
  // Answers whether a thread on this device follows the run.
  piece(piece: RunPiece): boolean {
    const waiting = this.waiting.get(piece.id);
    const run = waiting?.thread.runs.find((r) => r.id === piece.id);
    if (!waiting || !run) {
      if (piece.status !== "running") void this.refreshQuestion(piece.id);
      return false;
    }
    const reply = run.reply ?? "";
    // The step of a run that waits for this device's pictures (ai/pictures.rs).
    const waits = piece.step === "Opening pictures" && run.step !== piece.step;
    if (waits || piece.status !== "running" || piece.actions !== run.actions.length || piece.at > reply.length) {
      waiting.wake("ask");
      return true;
    }
    const next = reply.slice(0, piece.at) + piece.text;
    const step = piece.step ?? null;
    if (next !== reply || step !== (run.step ?? null)) this.put(waiting.thread, { ...run, reply: next, step });
    waiting.wake("text");
    return true;
  }

  // The live stream missed notices: the last question of each thread is asked
  // for again.
  refreshQuestions() {
    for (const { runs } of this.threads) void this.refreshQuestion(runs.at(-1)?.id);
  }

  // The question of a finished run held here may have been dismissed on
  // another device, or answered in another conversation.
  private async refreshQuestion(id = "") {
    const held = () => this.threads.flatMap((t) => t.runs).find((r) => r.id === id);
    const waits = held()?.question;
    if (!waits || waits.dismissed) return;
    const generation = this.store.generation;
    try {
      const { question } = await this.store.api.aiRunStatus(id);
      const run = held();
      if (this.store.stale(generation) || !run?.question || !question?.dismissed) return;
      run.question.dismissed = true;
      this.store.changed();
    } catch {
      // Best effort: the question stays until the app loads again.
    }
  }

  // The live stream opened or may have dropped notices: every followed run
  // is asked for.
  heard() {
    for (const { wake } of [...this.waiting.values()]) wake("ask");
  }

  // A run's proposal can replace one still waiting from an earlier run of
  // the conversation; the earlier runs are fetched again to show that.
  private async refreshReplaced(thread: Thread, run: AiRun, over: () => boolean) {
    if (!run.actions.length) return;
    const waiting = thread.runs.some((r) => r.id !== run.id && r.actions.some((a) => this.latest(a).status === "proposed"));
    if (!waiting) return;
    let all: AiRun[];
    try {
      all = await this.store.api.aiConversation(run.conversation_id);
    } catch {
      // Best effort; the earlier proposal is refused by the server if accepted.
      return;
    }
    if (over()) return;
    for (const r of all) if (r.id !== run.id && thread.runs.some((x) => x.id === r.id)) this.put(thread, r);
  }

  // Accepts, skips or undoes one change, then fetches what it changed.
  async decide(action: AiAction, verb: Verb): Promise<boolean> {
    const { api } = this.store;
    const here = this.fromHere();
    try {
      if (!here(await (verb === "apply" ? this.accept(action) : verb === "reject" ? api.rejectAiAction(action.id) : api.undoAiAction(action.id)))) return true;
    } catch (e) {
      // A change decided elsewhere comes back as it now stands. A note
      // edited since the change was proposed is fetched again, so the
      // change shows against what the note says now.
      const now: AiAction | undefined = e instanceof ApiError && e.status === 409 ? e.data?.action : undefined;
      // One of the member's devices applied it while this one asked.
      const done = verb === "apply" && action.auto_apply && now?.status === "applied";
      if (here(now) && now && verb === "apply" && (done || NOTE_EDITS.has(action.tool))) await this.reload([action]);
      if (done) return true;
      // This tab left the workspace meanwhile; the change stays proposed there.
      if (!(e instanceof Superseded)) notice({ kind: "failed", text: (e as Error).message || "That didn't work. Try again." });
      return false;
    }
    if (verb !== "apply") this.keepRefused(action);
    noticePartly([this.latest(action)]);
    if (verb !== "reject" && !action.remote) await this.reload([action]);
    return true;
  }

  // Accepts one change. An agent's write to an end-to-end encrypted note is
  // built and encrypted here and sent with the accept. Refused with 409
  // while the change still waits, the note changed since this device read
  // it, or a day's note is gone: the note is found or made, read and
  // encrypted again, once. `waiting`: the device applies it without being
  // asked. An error with `final` in its data means the change can never be
  // applied.
  // A device run's change refused here because its note or record changed
  // after the run read it is asked for again once: accepting an earlier
  // change of the same run moves the time the server keeps for it.
  async accept(action: AiAction, earlier: ProposedRecord[] = [], waiting = false): Promise<AiAction> {
    const here = this.fromHere();
    try {
      return await this.acceptOnce(action, earlier, waiting);
    } catch (e) {
      if (!(e instanceof ApiError && e.data?.read_stale)) throw e;
      const fresh = (await this.store.api.aiProposals().catch(() => [] as AiAction[])).find((a) => a.id === action.id);
      if (!here()) throw new Superseded();
      if (!fresh?.read_updated_at || fresh.read_updated_at === action.read_updated_at) throw e;
      this.set(fresh);
      return this.acceptOnce(fresh, earlier, waiting);
    }
  }

  private async acceptOnce(action: AiAction, earlier: ProposedRecord[], waiting: boolean): Promise<AiAction> {
    const { store } = this;
    const generation = store.generation;
    // What is encrypted after a switch has the next workspace's key.
    const current = async <T>(sealing: Promise<T>) => {
      const sealed = await sealing;
      if (store.stale(generation)) throw new Superseded();
      return sealed;
    };
    const seal = () => current(store.sealedNote(action, waiting));
    const send = async (sealed: SealedNote) => {
      // Text typed in the note while it was read and encrypted.
      if (!sealed.created) store.refuseWhileEditing(sealed.id);
      try {
        return await store.api.applyAiAction(action, sealed);
      } catch (e) {
        if (e instanceof ApiError && e.status === 422) throw new ApiError(422, e.message, { ...e.data, final: true });
        throw e;
      }
    };
    let sealed = await seal();
    if (!sealed) return store.api.applyAiAction(action, await current(this.sealedRecord(action, earlier)));
    let applied: AiAction;
    try {
      applied = await send(sealed);
    } catch (e) {
      if (sealed.created || !(e instanceof ApiError && e.status === 409 && e.data?.action?.status === "proposed")) throw e;
      sealed = await seal();
      if (!sealed) throw e;
      applied = await send(sealed);
    }
    this.notePages.set(action.id, sealed.id);
    if (!store.stale(generation)) await store.loadPage(sealed.id).catch(() => {});
    return applied;
  }

  // By action id, the note an accepted write to an encrypted note changed
  // or made. The action itself may name only a date.
  private notePages = new Map<string, string>();
  // By run id, the draft notes this device wrote itself for a local
  // model's run where notes are encrypted. In memory only: after a reload
  // such a draft shows on its note, not under the answer.
  private deviceDrafts = new Map<string, string[]>();
  addDeviceDraft(runId: string, pageId: string) {
    this.deviceDrafts.set(runId, [...(this.deviceDrafts.get(runId) ?? []), pageId]);
    this.store.changed();
  }
  draftIds(run: AiRun): string[] {
    const made = run.actions.filter((a) => isDraftAction(a) && this.latest(a).status === "applied").map((a) => this.noteOf(a));
    return [...new Set([...made, ...(this.deviceDrafts.get(run.id) ?? [])].filter((id): id is string => !!id))];
  }

  // The note an applied change made or changed, if this device knows it.
  noteOf(action: AiAction): string | null {
    const id = this.notePages.get(action.id) ?? action.result?.id;
    return typeof id === "string" ? id : null;
  }

  // Applies the note writes that "Save at once" workflow runs left waiting
  // for a device that holds the notes key, oldest first, without asking.
  // One that can never be applied (its note was deleted, or the server
  // refuses it for good) is dismissed, so the server drops its text. One
  // refused for another reason is tried again on the first sync after
  // PARKED_RETRY_MS. One that could not be sent, or whose note has an edit
  // not yet saved or sent, waits for the next sync. None of these stops
  // the ones after it.
  async applyWaiting() {
    const { store } = this;
    if (this.applying || !store.holdsNotesKey) return;
    this.applying = true;
    const generation = store.generation;
    const here = this.fromHere();
    try {
      for (const action of await store.api.aiAutoApply()) {
        if (store.stale(generation) || !store.holdsNotesKey) return;
        // The only changes a device applies without asking: note writes it has to encrypt itself.
        if (action.status !== "proposed" || !SEALED_NOTE_WRITES.has(action.tool) || (this.parked.get(action.id) ?? 0) > Date.now()) continue;
        const park = () => this.parked.set(action.id, Date.now() + PARKED_RETRY_MS);
        try {
          if (action.workflow_name && await this.dropRefused(action, "")) continue;
          here(await this.accept(action, [], true));
          this.parked.delete(action.id);
        } catch (e) {
          if (store.stale(generation)) return;
          const refusal = e instanceof ApiError ? e : null;
          const now: AiAction | undefined = refusal?.status === 409 ? refusal.data?.action : undefined;
          // Another of the member's devices applied or dismissed it first,
          // or its note changed after the run read it, so it waits for the member.
          if (now) this.set(now);
          if (now && (now.status !== "proposed" || !now.auto_apply)) continue;
          if (refusal?.data?.final) await store.api.rejectAiAction(action.id).then(here, park);
          else if (refusal?.status !== 0) park();
        }
      }
    } catch {
      // The next sync asks again.
    } finally {
      this.applying = false;
    }
  }
  private applying = false;
  // By action id, when a change the server refused is next tried.
  private parked = new Map<string, number>();

  // A record for an end-to-end encrypted extension collection, encrypted
  // here before it is accepted. `earlier`: the records sealed before it in
  // the same bulk accept.
  private async sealedRecord(action: AiAction, earlier: ProposedRecord[] = []): Promise<SealedRecord | null> {
    if (action.remote) return null;
    return (await hostFor(this.store)?.sealProposedRecord(action.tool, action.arguments, earlier, action.read_updated_at)) ?? null;
  }

  // A proposal with changed arguments, still waiting. False also when another
  // workspace is open by then, where the change can't be accepted.
  async edit(action: AiAction, args: Record<string, unknown>): Promise<boolean> {
    const here = this.fromHere();
    try {
      return here(await this.store.api.editAiAction(action.id, args));
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) here(e.data?.action);
      notice({ kind: "failed", text: (e as Error).message || "That didn't work. Try again." });
      return false;
    }
  }

  // The proposals still waiting from before the app started, and the
  // changes of the last day that can still be undone, once per workspace;
  // ones this session already has keep their newer state. `again`: asked
  // once more, after a run this device does not follow ended.
  async loadProposals(again = false) {
    void this.reopen();
    if (this.loaded && !again) return;
    this.loaded = true;
    const generation = this.store.generation;
    const before = new Map(this.actions);
    let saved: AiAction[];
    try {
      saved = await this.store.api.aiProposals();
    } catch {
      // Best effort; the next workspace load asks again.
      return;
    }
    // The server lists 100 at most.
    const whole = saved.length < 100;
    // Undo is a convenience; a reload without it still shows the proposals.
    const undoable = await this.store.api.aiUndoable().catch(() => null);
    saved = [...saved, ...undoable ?? []];
    if (this.store.stale(generation)) return;
    // A change for a goal shows on the goal too, on every device, so what was
    // decided on another one counts, unless this one decided it meanwhile. So
    // does what was saved of a reply, or closed with its task, and a run's change
    // that waits here and no longer there.
    const now = new Map(saved.map((a) => [a.id, a]));
    const known = new Map([...this.actions].flatMap(([id, a]) => {
      const decided = whole && a.status === "proposed" && !!a.run_id && now.get(id)?.status !== "proposed";
      if (!decided && (!a.goal && (!a.reply || a.status !== "proposed") || !undoable) || before.get(id) !== a) return [[id, a] as const];
      const newer = now.get(id);
      return newer ? [[id, withArguments(newer)] as const] : [];
    }));
    this.goalReads++;
    this.actions = new Map([...saved.reverse().filter((a) => !known.has(a.id)).map((a) => [a.id, withArguments(a)] as const), ...known]);
    this.store.changed();
    // What else waits, and which cards the member put off on another device, for
    // the counts.
    if (!again) void import("./needs").then((m) => m.refreshNeeds(this.store));
  }
  private loaded = false;
  // How often the server's list was read, for what is asked for with it.
  goalReads = 0;

  // Decides a group of changes in batches the server runs in order. A
  // failure does not stop the rest; `bulks` holds the progress and what
  // failed, under the caller's key, until the next run. A retry keeps
  // counting what the first pass got done.
  // `together`: a change set, where one change may use what an earlier one
  // makes (`new:<id>`). Each batch is one transaction on the server, which
  // runs undo newest first; a change encrypted here is built on the ids
  // the ones before it made. A call to another service can't be taken back
  // with a transaction, so a group with one is decided change by change.
  async bulk(key: string, actions: AiAction[], verb: BulkVerb, retry = false): Promise<Bulk["failed"]> {
    const together = !actions.some((a) => a.remote);
    const prior = this.bulks.get(key);
    if (prior?.running) return [];
    const past = verb === "apply" && actions[0] ? pastOfAll(actions) : verb === "reject" ? "dismissed" : verb === "reopen" ? "put back" : "undone";
    const done = retry && prior ? prior.done : 0;
    const accepting = verb === "apply";
    // Replaced, not changed in place, so what shows it sees each step.
    let state: Bulk = { verb, past, total: done + actions.length, done, failed: [], running: true };
    // After a workspace switch the rest still goes to the one it was made in.
    const { api, generation } = this.store;
    const left = () => this.store.stale(generation);
    const here = this.fromHere();
    const update = (next: Partial<Bulk>) => {
      state = { ...state, ...next };
      // Back in its workspace, only how it ended.
      if (!left() || (!state.running && here() && !this.bulks.has(key))) this.bulks.set(key, state);
      this.store.changed();
    };
    const put = (action: AiAction, now?: AiAction) => { if (now && here()) this.actions.set(action.id, withArguments(now)); };
    const fail = (sent: AiAction[], e: unknown) => update({ failed: [...state.failed, ...sent.map((action) => ({ action, error: (e as Error).message || "That didn't work." }))] });
    update({});
    const decision = verb === "apply" ? "accept" : verb === "reject" ? "skip" : verb;
    const proposed: ProposedRecord[] = [];
    let chunk: AiAction[] = [];
    let records: Record<string, SealedRecord> = {};
    // The tools whose changes need the open workspace's keys or records.
    // After a switch the store answers for the next one, so the last answer
    // from before it holds.
    let keyed = new Set<string>();
    const look = () => { if (accepting && !left()) keyed = new Set(actions.map((a) => a.tool).filter((tool) => this.needsKeys(tool))); };
    look();
    // Such a change that a switch interrupts is not sent, and waits there.
    const waits = (a: AiAction) => accepting && left() && !a.remote && !records[a.id] && keyed.has(a.tool);
    const send = async (): Promise<void> => {
      const sent = chunk.filter((a) => !waits(a));
      const sealed = records;
      chunk = [];
      records = {};
      if (!sent.length) return;
      try {
        const { results } = await api.decideAiActions(sent, decision, sealed, together, !left());
        let done = 0;
        const failed: Bulk["failed"] = [];
        for (const [n, result] of results.entries()) {
          const action = sent[n];
          put(action, result.action);
          if (result.status === 200) {
            done++;
            if (verb === "reject" || verb === "undo") this.keepRefused(action);
          }
          else failed.push({ action, error: result.error || "That didn't work.", refused: result.status === 409 });
        }
        update({ done: state.done + done, failed: [...state.failed, ...failed] });
      } catch (e) {
        if (!(e instanceof Superseded)) return fail(sent, e);
        // The switch came while an event of the batch was encrypted.
        chunk = sent.filter((a) => sealed[a.id] || !waits(a));
        records = sealed;
        if (chunk.length < sent.length) return send();
        chunk = [];
        records = {};
      }
    };
    for (const listed of actions) {
      let action = listed;
      try {
        if (accepting && !left()) {
          // A change encrypted here holds the ids it uses, so what it uses
          // is made first; the server swaps them in the others itself.
          const waiting = madeIdsUsed(action).some((id) => chunk.some((c) => c.id === id));
          if (waiting && ((await this.store.sealsNoteOf(action)) || (await this.sealedRecord(action, [...proposed])))) await send();
          action = this.withMadeIds(action);
          // Each is built on the note as the one before left it, so these
          // are accepted one at a time.
          if ((await this.store.sealsNoteOf(action)) && !left()) {
            await send();
            if (left()) continue;
            put(action, await this.accept(action));
            update({ done: state.done + 1 });
            continue;
          }
          const record = await this.sealedRecord(action, proposed);
          look();
          if (record && !left()) records[action.id] = record;
        }
        if (!waits(action)) chunk.push(action);
      } catch (e) {
        if (e instanceof Superseded) continue;
        if (e instanceof ApiError && e.status === 409) put(action, e.data?.action);
        fail([action], e);
      }
      if (chunk.length >= BATCH) await send();
    }
    await send();
    update({ running: false });
    noticePartly(actions.map((a) => this.latest(a)));
    if ((verb === "apply" || verb === "undo") && state.done && here()) await this.reload(actions.filter((a) => !a.remote));
    return state.failed;
  }

  bulks = new Map<string, Bulk>();

  // Whether this device encrypts what accepting a change of `tool` writes,
  // by what it knows now. True while it doesn't know.
  private needsKeys(tool: string): boolean {
    const collection = tool === "events_create" ? "calendar_events" : SEALED_NOTE_WRITES.has(tool) ? "pages" : null;
    if (!collection) return !!hostFor(this.store)?.sealsProposed(tool);
    const keys = keysFor(this.store);
    return keys.stateUnknown || keys.encrypted("aquamarine", collection);
  }

  // `action` with each `new:<id>` of a change already accepted swapped for
  // the id of what that change made; the server does the same on accept.
  private withMadeIds(action: AiAction): AiAction {
    const made = new Map<string, string>();
    for (const id of madeIdsUsed(action)) {
      const created = this.actions.get(id)?.created_id;
      if (created) made.set(id, created);
    }
    if (!made.size) return action;
    const swap = (value: unknown): unknown => {
      if (typeof value === "string") return value.replace(NEW_ID, (whole, id: string) => made.get(id.toLowerCase()) ?? whole);
      if (Array.isArray(value)) return value.map(swap);
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, swap(v)]));
      return value;
    };
    return { ...action, arguments: swap(action.arguments) as Record<string, unknown> };
  }

  // A sync brings tasks, events and the page list; a note's body is only
  // fetched when asked for.
  async reload(actions: AiAction[]) {
    await this.store.refresh();
    for (const action of actions) {
      const id = this.notePages.get(action.id) ?? (NOTE_EDITS.has(action.tool) ? action.arguments.id : null);
      if (typeof id === "string" && this.store.pages.has(id)) await this.store.loadPage(id).catch(() => {});
    }
  }

  // A new conversation in place of a thread's; changes still waiting keep
  // showing in place, and other threads keep theirs and their Undo. The
  // thread is replaced under the same id, so a run still being polled lands
  // in the old object and not in the new conversation.
  restart(threadId?: string) {
    const thread = this.find(threadId) || this.thread;
    const otherRuns = this.threads.filter((t) => t !== thread).flatMap((t) => t.runs);
    const others = new Set(otherRuns.flatMap((r) => r.actions.map((a) => a.id)));
    for (const run of thread.runs) for (const a of run.actions) if (!others.has(a.id) && this.latest(a).status !== "proposed") this.actions.delete(a.id);
    // Screen bulks and this thread's go; another thread's groups keep theirs.
    const kept = otherRuns.map((r) => `${r.id}:`);
    for (const [key, bulk] of this.bulks) if (!bulk.running && !kept.some((p) => key.startsWith(p))) this.bulks.delete(key);
    // noteText goes with the context: without it an encrypted note's text is
    // sent without the opt-in.
    const { id, context, noteText, label, kind, also, others: labels, anchor, route, parent, spot, place, hung, unnamed } = thread;
    const fresh: Thread = { id, runs: [], busy: false, queued: [], error: null, context, noteText, label, kind, also, others: labels, anchor, route, parent, spot, place, hung, unnamed, kept: hasDraft(id) };
    thread.queued = [];
    this.threads = this.threads.map((t) => (t === thread ? fresh : t));
    this.keep();
    this.store.changed();
  }

  clear() {
    clearDrafts();
    this.threads = [newThread()];
    this.active = this.threads[0].id;
    this.chatId = undefined;
    this.boxId = undefined;
    this.loaded = false;
    this.actions.clear();
    this.bulks.clear();
    this.notePages.clear();
    this.parked.clear();
    this.sentWith.clear();
    this.readFor = null;
    this.unopened = [];
    this.leftRuns.clear();
    this.driven.clear();
    this.cardWaiting = false;
  }
}

// `new:<action id>`: in a proposed change, what an earlier change of the
// same run makes, as `actions::NEW` on the server.
const NEW_ID = /new:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/g;

// The changes `action` uses what they make, by action id.
export function madeIdsUsed(action: AiAction): string[] {
  const found = new Set<string>(action.depends_on ?? []);
  for (const match of JSON.stringify(action.arguments ?? {}).matchAll(NEW_ID)) found.add(match[1].toLowerCase());
  return [...found];
}

// `context` with the ids of records made on this device swapped for the ids
// the server gave them. A note made here keeps its local id in the route
// after its first sync, and the server knows only its own.
function withServerIds(store: Pick<Store, "serverId">, context: AiContext): AiContext {
  const out: AiContext = { ...context };
  if (out.page_id) out.page_id = store.serverId(out.page_id);
  for (const key of ["task_ids", "event_ids", "page_ids", "project_ids"] as const) {
    if (out[key]) out[key] = out[key]!.map((id) => store.serverId(id));
  }
  return out;
}

// Whether two routes show the same record, one possibly by its local id and
// the other by the id the server gave it.
export function sameRoute(store: Pick<Store, "serverId">, a: string, b: string) {
  const key = (route: string) => {
    const [head, id, ...rest] = route.split("/");
    return id ? [head, store.serverId(id), ...rest].join("/") : route;
  };
  return a === b || key(a) === key(b);
}

// A branch's own context with the screen's laid over it: ids are joined,
// and the screen's selection, if any, comes after what was dropped on.
export function mergeContext(base: AiContext | undefined, now: AiContext): AiContext {
  if (!base) return now;
  const out: AiContext = { ...now, ...base };
  for (const key of ["task_ids", "event_ids", "page_ids", "project_ids", "days", "records"] as const) {
    // The server reads at most 20 of each. The open note goes as `page_id`.
    const ids = [...new Set([...(base[key] || []), ...(now[key] || [])])].filter((id) => key !== "page_ids" || id !== out.page_id).slice(0, 20);
    if (ids.length) out[key] = ids;
    else delete out[key];
  }
  const labels = labelsFor({ ...now.labels, ...base.labels }, out.records);
  if (labels) out.labels = labels;
  else delete out.labels;
  // The calendar the message is sent from may show another zone by now.
  if (now.timezone) out.timezone = now.timezone;
  // The view that is open now, not when the thread started.
  if (now.view) out.view = now.view;
  else delete out.view;
  const selection = [base.selection, now.selection].filter(Boolean).join("\n\n");
  if (selection) out.selection = selection;
  return out;
}

// The labels of the records given only, or undefined when none is left.
function labelsFor(labels: Record<string, string> | undefined, records: string[] | undefined) {
  const kept = Object.entries(labels || {}).filter(([ref]) => records?.includes(ref));
  return kept.length ? Object.fromEntries(kept) : undefined;
}

// A change can come without its arguments: it reads as one that names nothing.
const withArguments = (action: AiAction): AiAction => (action.arguments ? action : { ...action, arguments: {} });

const str = (v: unknown) => (typeof v === "string" && v ? v : null);

// The record an action changes or made, for showing and linking to it.
export function targetOf(action: AiAction): { kind: "task" | "page" | "event"; id: string } | null {
  const id = str(action.arguments.id) || (action.status === "applied" || action.status === "undone" ? str(action.result?.id) : null);
  if (!id || action.remote) return null;
  const kind = action.tool.startsWith("tasks_") ? "task" : action.tool.startsWith("notes_") ? "page" : action.tool.startsWith("events_") ? "event" : null;
  return kind && { kind, id };
}

// The task a proposed tasks_create would make, as the lists would show it.
export function pendingTask(action: AiAction): Task {
  const a = action.arguments;
  const scheduled = str(a.scheduled_at);
  return {
    id: `ai-${action.id}`,
    title: str(a.title) || "Untitled",
    status: scheduled ? "planned" : "inbox",
    tags: Array.isArray(a.tags) ? a.tags.filter((t): t is string => typeof t === "string") : [],
    due_on: str(a.due_on),
    scheduled_at: scheduled,
    duration_minutes: typeof a.duration_minutes === "number" ? a.duration_minutes : null,
    priority: typeof a.priority === "number" ? a.priority : 0,
    project_id: str(a.project_id),
    page_id: str(a.page_id),
    parent_id: str(a.parent_id),
    source: action.source
  };
}

export function pendingEvent(action: AiAction): CalendarEvent {
  const a = action.arguments;
  return {
    id: `ai-${action.id}`,
    title: str(a.title) || "Untitled",
    starts_at: str(a.starts_at) || "",
    ends_at: str(a.ends_at) || "",
    all_day: a.all_day === true,
    timezone: str(a.timezone),
    location: str(a.location),
    tags: Array.isArray(a.tags) ? a.tags.filter((t): t is string => typeof t === "string") : []
  };
}

// The event a proposed events_update would leave. Its times are the ones
// `withInstants` gives, which adds the end of an event moved by its start.
export function movedEvent(action: AiAction, before: CalendarEvent): CalendarEvent {
  const a = action.arguments;
  return { ...before, id: `ai-${action.id}`, title: str(a.title) || before.title, starts_at: str(a.starts_at) || before.starts_at, ends_at: str(a.ends_at) || before.ends_at, ...(typeof a.all_day === "boolean" && { all_day: a.all_day }) };
}

export const CORE: Record<string, [string, string]> = {
  tasks_create: ["Add", "task"], tasks_update: ["Change", "task"], tasks_complete: ["Complete", "task"], tasks_reopen: ["Reopen", "task"],
  tasks_pause: ["Pause", "task"], tasks_resume: ["Resume", "task"], tasks_unschedule: ["Unschedule", "task"], tasks_schedule: ["Plan", "task"],
  events_create: ["Add", "event"], events_update: ["Change", "event"], events_delete: ["Delete", "event"],
  notes_create: ["Add", "note"], notes_update: ["Edit", "note"], notes_append: ["Edit", "note"], notes_upsert: ["Edit", "note"], notes_replace_section: ["Edit", "note"], notes_move: ["Move", "note"], notes_archive: ["Archive", "note"],
  notes_replace_line: ["Edit", "line"], notes_insert_after: ["Add", "line"],
  notes_restore: ["Restore", "note"], notes_publish: ["Publish", "note"], notes_unpublish: ["Unpublish", "note"],
  projects_create: ["Add", "project"], projects_update: ["Change", "project"], projects_archive: ["Archive", "project"],
  routines_start: ["Start", "routine"], routines_advance: ["Advance", "routine"], routines_defer: ["Defer", "routine step"],
  routines_abandon: ["Stop", "routine"], routines_create: ["Add", "routine"], workflows_create: ["Add", "workflow"],
  views_create: ["Add", "saved view"], views_update: ["Change", "saved view"],
  notes_merge: ["Merge", "note"], tasks_merge: ["Merge", "task"], tags_merge: ["Merge", "tag"],
  workflows_tune: ["Change", "workflow"], workflows_set_level: ["Change", "workflow"], services_allow_tool: ["Always allow", "tool"], instructions_remove_line: ["Remove", "instruction"], notify_me: ["Send", "notification"],
  tasks_hand_off: ["Hand off", "task"], notes_add_card: ["Add", "card"], notes_edit_canvas: ["Change", "canvas"],
  notes_add_results: ["Add", "result list"], notes_draft_answer: ["Draft", "answer"], notes_check_watches: ["Check", "watch list"],
  collections_create: ["Create", "collection"], collections_change: ["Change", "collection"],
  notes_reading_digest: ["Write", "reading digest"], meetings_tasks: ["Add", "meeting task list"]
};
const VERBS: Record<string, string> = { create: "Add", add: "Add", new: "Add", update: "Change", edit: "Change", delete: "Delete", remove: "Remove" };

// One run's workspace changes, or its changes in one other service, shown
// as one card: "Add 8 people", "3 changes".
export interface Group { key: string; label: string; actions: AiAction[] }

// A new note the assistant saved as a draft: its own card keeps or
// discards it, so it is left out of the run's changes.
export const isDraftAction = (action: AiAction) => action.tool === "notes_create" && action.arguments.draft === true;

// A change's status, which is dismissed for a draft note the member discarded
// until they undo that.
export function statusNow(store: Store, action: AiAction): AiAction["status"] {
  if (!isDraftAction(action) || action.status !== "applied") return action.status;
  const page = store.pages.get(store.serverId(store.ai.noteOf(action) ?? ""));
  return page?.draft && page.archived_at ? "rejected" : action.status;
}

// What stands beside Stop while a run goes on.
export const busyLine = (run: AiRun | undefined) => `${(run?.status === "running" && run.step) || "Working"}…`;

// A sent notification isn't a change, and can't be undone with the rest of
// its run.
export const isSentNotification = (action: AiAction) => action.tool === "notify_me" && action.status === "applied";
// A workflow's question whether it may save without asking
// (routes/ai/auto_offer.rs). The server keeps it among the proposed changes.
const AUTO_OFFER = "workflows_set_level";
// The question whether to always allow one tool (routes/ai/tool_offer.rs).
export const TOOL_OFFER = "services_allow_tool";
export const isOffer = (action: AiAction) => action.tool === AUTO_OFFER || action.tool === TOOL_OFFER;

export const sentText = (n: number) => (n === 1 ? "Notification sent" : `${n} notifications sent`);

export function groupActions(run: AiRun): Group[] {
  const groups = new Map<string, Group>();
  for (const action of run.actions) {
    if (isDraftAction(action)) continue;
    // Messages are sent one by one, never as a set.
    const key = `${run.id}:${action.reply ? `reply:${action.id}` : action.remote ? `remote:${action.server}` : "workspace"}`;
    const group = groups.get(key) || { key, label: "", actions: [] };
    group.actions.push(action);
    groups.set(key, group);
  }
  for (const group of groups.values()) group.label = groupLabel(group.actions);
  return [...groups.values()];
}

const IRREGULAR: Record<string, string> = { people: "person", syllabi: "syllabus" };
const singular = (word: string) => IRREGULAR[word] ?? (word.endsWith("ies") ? `${word.slice(0, -3)}y` : word.endsWith("ss") || !word.endsWith("s") ? null : word.slice(0, -1));
const plural = (word: string) =>
  Object.keys(IRREGULAR).find((many) => IRREGULAR[many] === word) ?? (/[^aeiou]y$/.test(word) ? `${word.slice(0, -1)}ies` : /(s|x|ch|sh)$/.test(word) ? `${word}es` : `${word}s`);

// What a change is called by.
type Named = Pick<AiAction, "tool" | "remote" | "summary" | "moves"> & { arguments?: AiAction["arguments"]; workflow_name?: AiAction["workflow_name"] };

// A talk a workflow found in a note, such as People pages' "Maya Chen ·
// last talked about: budget, 18 Dec": one row each, not a change set. An
// added one leaves; Activity keeps its Undo.
export const isTalk = (action: Named) => action.tool === "people_log_interaction" && !!action.workflow_name;

// Whether a change gives a task a day or a time and does nothing else. A list
// of finished runs sends no arguments, but the server's words say it
// (change_titles.rs `with_schedule`).
function schedules({ tool, summary, arguments: args }: Named): boolean {
  if (tool !== "tasks_update") return false;
  if (!args) return summary.startsWith("Schedule ");
  const keys = Object.keys(args).filter((key) => key !== "id");
  return keys.length > 0 && keys.every((key) => (key === "due_on" || key === "scheduled_at") && serverDay(args[key]));
}

// The verb and the kind of record an action works on, for one and for
// several: ["Add", "task", "tasks"]. An extension's summary reads
// "People: log interaction “2026-12-18”" or "Study: courses add “Biology”";
// one that names no kind, "People: add “Ben”", takes it from the
// extension's name.
function verbOf(action: Named): [string, string, string] | null {
  // The Reviewer either held another agent's set back or showed it with the
  // set it overlaps (ai/reviewer.rs); its summary starts with which.
  if (action.tool === "needs_hold") return [action.summary.startsWith("Showed") ? "Show" : "Hold back", "change set", "change sets"];
  const core = action.moves ? [moveVerb(movesShown(action.moves)), "event"] : action.tool === "notes_replace_line" && action.arguments?.remove ? ["Remove", "line"] : schedules(action) ? ["Schedule", "task"] : CORE[action.tool];
  if (core) return [core[0], core[1], plural(core[1])];
  if (action.remote) return null;
  const match = action.summary.match(/^([^:“]+):\s*([^“(]*)/);
  const words = match?.[2].trim().toLowerCase().split(/\s+/) ?? [];
  if (!match || !words[0]) return null;
  const at = Math.max(0, words.findIndex((w) => VERBS[w]));
  const verb = VERBS[words[at]] || words[at][0].toUpperCase() + words[at].slice(1);
  const named = words.filter((_, i) => i !== at).join(" ") || match[1].toLowerCase();
  const one = singular(named) ?? (words.length > 1 ? named : "record");
  return [verb, /\sand\s/.test(named) ? "record" : one, /\sand\s/.test(named) ? "records" : plural(one)];
}

const sameKind = (actions: AiAction[]) => actions.every((a) => a.tool === actions[0].tool && !!a.moves === !!actions[0].moves);

export function groupLabel(all: AiAction[]) {
  if (all.length === 1) return summaryText(all[0]);
  const changes = all.filter((a) => !isSentNotification(a));
  const actions = changes.length ? changes : all;
  const first = actions[0];
  const n = actions.length;
  if (!first) return "";
  if (n === 1) return "1 change";
  if (first.remote) return `${n} changes in ${first.server || "another service"}`;
  const verb = verbOf(actions.find((a) => !schedules(a)) ?? first);
  if (!verb || !sameKind(actions)) return `${n} changes`;
  return `${verb[0]} ${n} ${verb[2]}`;
}

// "2 tasks", for a link to changes another part of the screen shows.
export function countLabel(actions: AiAction[]) {
  const first = actions[0];
  const n = actions.length;
  const verb = first && sameKind(actions) ? verbOf(first) : null;
  if (!verb) return n === 1 ? "1 change" : `${n} changes`;
  return `${n} ${n === 1 ? verb[1] : verb[2]}`;
}

export const PAST: Record<string, string> = {
  Add: "added", Create: "made", Change: "changed", Edit: "edited", Complete: "completed", Reopen: "reopened", Delete: "deleted", Remove: "removed",
  Move: "moved", Archive: "archived", Publish: "published", Unpublish: "unpublished", Start: "started",
  Pause: "paused", Resume: "resumed", Unschedule: "unscheduled", Restore: "restored", Advance: "advanced", Defer: "deferred", Stop: "stopped",
  Log: "logged", Settle: "settled", Import: "imported", Plan: "planned", Schedule: "scheduled", Merge: "merged", "Hold back": "held back", Show: "showed", Send: "sent", "Hand off": "handed off", Draft: "drafted", Mark: "marked", Check: "checked", Write: "written"
};

// "added", for "6 added · Undo all". A change saved at once was never
// accepted, so a verb this list lacks reads "saved".
export function pastOf(action: AiAction) {
  const verb = verbOf(action);
  return (verb && PAST[verb[0]]) || "saved";
}

// A group label once every change in it is done: "Add 2 tasks" reads
// "2 tasks added". Null for a label that isn't one verb and a count.
export function doneLabel(label: string) {
  const [verb, ...rest] = label.split(" ");
  const past = PAST[verb ?? ""];
  const what = rest.join(" ");
  return past && /^\d+ [^,]+$/.test(what) ? `${what} ${past}` : null;
}

// What changes that are done did, one kind after another: "2 tasks added,
// event moved". More than two kinds, or one with no words, are counted.
export function doneText(actions: AiAction[]) {
  const kinds = new Map<string, AiAction[]>();
  for (const a of actions) {
    const kind = `${verbOf(a) ?? ""}`;
    kinds.set(kind, [...(kinds.get(kind) ?? []), a]);
  }
  if (kinds.size > 2 || kinds.has("")) return actions.length === 1 ? "1 change" : `${actions.length} changes`;
  return [...kinds].map(([kind, { length: n, 0: a }]) => `${n > 1 ? `${n} ` : ""}${kind.split(",")[n > 1 ? 2 : 1]} ${pastOf(a!)}`).join(", ");
}

export function pastOfAll(actions: AiAction[]) {
  const verbs = new Set(actions.map(pastOf));
  return verbs.size === 1 ? [...verbs][0] : "saved";
}

// What a change adds rather than changes, by its verb.
const ADDS = new Set(["Add", "Create", "Draft", "Import", "Log", "Write"]);

// The word on a change's accept button: "Add" for something new, "Apply" for a
// change or a removal.
export function acceptVerb(action: AiAction) {
  if (action.tool === "workflows_set_level" && action.arguments.level === "auto") return "Turn on Auto";
  if (action.tool === "collections_change") return action.collection?.parts.every((part) => part.op === "add") ? "Add" : "Apply";
  // Another server's tool says what it does in its own name: "Linear: create issue".
  const own = action.remote ? VERBS[action.summary.match(/^[^:“]+:\s*(\p{L}+)/u)?.[1]?.toLowerCase() ?? ""] : verbOf(action)?.[0];
  // The app's own plan of a day (screens/autoplan.tsx), which no AI makes.
  if (action.tool === "tasks_schedule") return "Plan";
  return ADDS.has(own ?? "") ? "Add" : "Apply";
}

// The accept button of a set, for the `picked` ones of it: "Add 2" when
// all of those add something, "Apply 3" when they differ. A set of one, or
// one with none picked, has the verb alone.
export const setVerb = (picked: AiAction[], set = picked) => countVerbs(picked.map(acceptVerb), set.map(acceptVerb));
export function countVerbs(picked: string[], set = picked) {
  const verbs = new Set(picked.length ? picked : set);
  const [verb = "Apply"] = verbs.size === 1 ? verbs : [];
  return set.length < 2 || !picked.length ? verb : `${verb} ${picked.length}`;
}

// Words of a note in a change's title, in quotes and at most 80 characters
// (toolbox.rs `quoted`).
const inQuotes = (text: string) => {
  const chars = [...text.trim().replace(/\s+/g, " ")];
  return `“${chars.length > 80 ? `${chars.slice(0, 77).join("")}...` : chars.join("") || "untitled"}”`;
};
export const quotedLine = (text: string) => inQuotes(text.split("\n").map(plainText).join(" "));
// A heading can come without its marks, and then start with a number of its own.
export const headingText = (text: string) => plainText(/^\s*#+\s/.test(text) ? text : `# ${text}`);

// The server writes a merge's days as "Mon 28 Dec 2026", with a time after some
// (merges.rs `beside`, `in_words`), outside the titles that it quotes. An older
// one has no year, which is then the nearest in which that day is that weekday,
// and a 24-hour time.
const MERGE_DAY = /[“”]|\b([A-Z][a-z]{2} \d\d? [A-Z][a-z]{2})(?: (\d{4}))?(?: (\d\d:\d\d)(?! [ap]m))?\b/g;
function mergeDays(summary: string) {
  let quotes = 0;
  const now = +workspaceToday().slice(0, 4);
  return summary.replace(MERGE_DAY, (all: string, day?: string, year?: string, time?: string) => {
    if (!day) quotes += all === "“" ? 1 : -1;
    const ymd = day && !quotes && (year ? [+year] : [0, -1, 1, -2, 2, -3, 3].map((by) => now + by))
      .map((y) => new Date(`${day.slice(4)} ${y} 12:00`)).find((d) => `${d}`.startsWith(day.slice(0, 3)) && d.getDate() === parseInt(day.slice(4)));
    return ymd ? `${titleDate(isoDate(ymd))}${time ? ` ${workspaceTimeOfDay(time)}` : ""}` : all;
  });
}

// The summary with the words of a note that it quotes as the note shows them.
// An older one, and one that only this device can read, quotes the Markdown.
// Only what is exactly that is replaced, so no words are read twice
// (change_titles.rs `with_plain_lines`).
function summaryOf(action: Named) {
  const { tool, arguments: args } = action;
  let { summary } = action;
  if (schedules(action)) return summary.replace(/^Change /, "Schedule ");
  if (tool === "tasks_merge") return mergeDays(summary);
  if (/^(notes|facts)_/.test(tool)) for (const key of ["text", "line", "by", "heading", "section"]) {
    const text = (str(args?.[key]) ?? "").trim(), first = text.split("\n")[0]!;
    const [was, words] = [[inQuotes(text), text], [inQuotes(first), first], [`“${text}”`, text]].find(([was]) => summary.includes(was!)) ?? [];
    if (text && was) summary = summary.replace(was, () => (key === "heading" || key === "section" ? inQuotes(headingText(words!)) : quotedLine(words!)));
  }
  return summary;
}

// The summary with a quoted YYYY-MM-DD as the app shows dates. Where the
// change names no record the server holds (an agent left out or garbled the
// id), the server quotes "unknown task"; that reads as "a task" here.
const UNKNOWN: Record<string, string> = { task: "task", event: "event", project: "project", page: "note" };
// An update's fields, which the server lists by their codes ("project id"),
// read in the app's words. The server does the same (change_titles.rs).
const UPDATE = /^((?:Change|Schedule) (?:task|event|project) “.*?”: )([^“”:]+?)(, title to “.*)?$/s;
const namedSummary = (summary: string) =>
  summary.replace(UPDATE, (_all, subject: string, fields: string, title = "") =>
    subject + fields.split(", ").map((field) => fieldWord(field.replace(/ /g, "_"))).join(", ") + title)
  .replace(/(?:(?:task|event|project) )?“unknown (task|event|project|page)”/g, (_all, kind: string) => `a ${UNKNOWN[kind]}`);
// A summary the server wrote, as the app shows it.
export const shownSummary = (summary: string) => quotedDays(namedSummary(summary));
// An extension's summary reads as a sentence here: "People: update
// interaction “…”" is "Change interaction “…”", and "Reading list: add
// “Dune”" is "Add “Dune” to Reading list".
export const summaryText = (action: Named) => extensionTitle(action) ?? sentenceOf(action);
function sentenceOf(action: Named) {
  if (action.moves) return moveTitle(action.moves, action.arguments?.title);
  const verb = CORE[action.tool] || action.tool === "needs_hold" ? null : verbOf(action);
  const summary = verb && verb[1] !== "record" ? action.summary.replace(/^[^:“]+:[^“(]*(?=“)/, `${verb[0]} ${verb[1]} `) : summaryOf(action);
  return shownSummary(summary);
}

// A day in a change's title: the year is left out when it is this one in the
// workspace's zone.
export function titleDate(ymd: string): string {
  return (workspaceToday().slice(0, 4) === ymd.slice(0, 4) ? fmtDate : fmtFullDate)(localDay(ymd));
}

// The server names a move's days and times on the workspace's clock. Where a
// calendar shows another zone they are on that one.
export function movesShown(moves: Moves): Moves {
  const zone = calendarZone(), { old, new: next, at: _at, was, ...rest } = moves;
  if (!zone || (!old && !next)) return moves;
  const day = (at: string) => dayOf(new Date(at), zone);
  const clock = (times: [string, string]) => times.map((at) => toInput(new Date(at), zone).slice(11)) as [string, string];
  const days = ([start, end]: [string, string]) => Date.parse(day(end)) - Date.parse(day(start));
  if (old) rest.from = day(old[0]);
  if (!next) return { ...rest, ...(was && old && { was: clock(old) }) };
  rest.to = day(next[0]);
  const same = old && days(old) === days(next) && `${clock(old)}` === `${clock(next)}`;
  return same ? rest : { ...rest, at: clock(next), was: old ? clock(old) : [] };
}

// A date that keeps its day and times has only other fields changed.
const moveVerb = ({ from, to, at, all_day }: Moves) => (from !== to || at || all_day ? "Move" : "Change");

// "Move “Toy library swap” from today to Sun 27 Dec", with the times where
// they change. The server words it the same (`move_title` in change_titles.rs).
function moveTitle(of: Moves, title: unknown): string {
  const moves = movesShown(of), zone = calendarZone();
  const renamed = str(title);
  const name = moves.title || renamed;
  const day = (ymd: string) => (ymd === (zone ? dayOf(new Date(), zone) : workspaceToday()) ? "today" : titleDate(ymd));
  const from = day(moves.from);
  const times = moves.at ? moves.at.map(workspaceTimeOfDay).join("–") : moves.all_day ? "all day" : "";
  const where = moves.from === moves.to
    ? `${from === "today" ? from : `on ${from}`}${times && ` to ${times}`}`
    : `from ${from} to ${day(moves.to)}${times && `, ${times}`}`;
  return `${moveVerb(moves)} ${name ? `“${name}”` : "an event"} ${where}${moves.until ? ` until ${day(moves.until)}` : ""}${renamed && renamed !== name ? `, title to “${renamed}”` : ""}`;
}

// A change to a record that its summary names no kind of: "Add “Dune” to
// Reading list", "Change an encrypted record in People". Null for any other
// change.
function extensionTitle(action: Named): string | null {
  const verb = CORE[action.tool] || action.tool === "needs_hold" || isTalk(action) ? null : verbOf(action);
  const text = sentenceOf(action);
  const name = verb && text.match(/^([^:“]+): /)?.[1];
  if (!verb || !name) return null;
  const what = text.match(/“.*/s)?.[0] ?? (text.endsWith("(end-to-end encrypted record)") ? "an encrypted record" : `${/^[aeiou]/.test(verb[1]) ? "an" : "a"} ${verb[1]}`);
  return `${verb[0]} ${what} ${verb[0] === "Add" ? "to" : /^(Delete|Remove)$/.test(verb[0]) ? "from" : "in"} ${name}`;
}

// The name an action's summary quotes, or the whole summary. A quoted
// YYYY-MM-DD is a daily note's title, or for an extension's record without a
// name, its date: "Interaction on 18 Dec" for "People: log interaction
// “2026-12-18”".
export function itemLabel(action: AiAction) {
  const text = namedSummary(summaryOf(action));
  const quoted = text.match(/“([^”]*)”/)?.[1];
  if (!quoted) return text;
  if (!titleDay(quoted)) return quoted;
  const day = noteTitle({ title: quoted });
  const noun = action.tool in CORE ? undefined : action.summary.match(/^[^:]+:\s*\S+\s+([^“]+?)\s*“/)?.[1];
  return noun ? `${noun.charAt(0).toUpperCase()}${noun.slice(1)} on ${day}` : day;
}

// A change's row in a card. A daily note's name is only its date, so its row
// is the whole summary: "Edit “18 Dec”: − 1 line". So is the row of a change
// to another server, whose summary says where it goes (sent_args.tsx), and of
// a moved date, as two of one event have the same name.
export function rowLabel(action: AiAction) {
  return action.remote || action.moves || action.collection || action.tool in CORE && titleDay(action.summary.match(/“([^”]*)”/)?.[1] ?? "") ? summaryText(action) : itemLabel(action);
}

// The extension a tool belongs to: its MCP name starts with the
// extension's id, dashes as underscores.
export function extensionOf(action: AiAction, extensionId: string) {
  return !action.remote && !CORE[action.tool] && action.tool.startsWith(`${extensionId.replace(/-/g, "_")}_`);
}

// The changes by verb and kind of record, largest first. Two edits of one
// record count it once; an edited line is named by its note's id, so each
// one counts.
export function kindsOf(actions: AiAction[]) {
  const kinds = new Map<string, { verb: string; noun: string; many: string; n: number }>();
  const seen = new Set<string>();
  for (const action of actions) {
    const [verb, noun, many] = verbOf(action) ?? ["Accept", "change", "changes"];
    const key = `${verb} ${noun}`;
    const id = /^(Change|Edit|Schedule)$/.test(verb) && noun !== "line" ? action.arguments?.id : null;
    if (id && seen.has(`${key} ${id}`)) continue;
    if (id) seen.add(`${key} ${id}`);
    const kind = kinds.get(key) ?? { verb, noun, many, n: 0 };
    kind.n++;
    kinds.set(key, kind);
  }
  return [...kinds.values()].sort((a, b) => b.n - a.n);
}

// A change set by kind, with a count for each and the largest first: "Add 24
// tasks, delete 1 event", or once done "Added 24 tasks, deleted 1 event". The
// kinds of one record stand together and name it once: "Added 3 tasks, changed 1".
export function kindSummary(actions: AiAction[], done = false) {
  const nouns = new Map<string, { one: string; many: string; verbs: Map<string, number> }>();
  for (const { verb, noun, many, n } of kindsOf(actions)) {
    const word = done ? PAST[verb] ?? "saved" : verb.toLowerCase();
    const of = nouns.get(noun) ?? { one: noun, many, verbs: new Map<string, number>() };
    nouns.set(noun, of);
    of.verbs.set(word, (of.verbs.get(word) ?? 0) + n);
  }
  const text = [...nouns.values()].flatMap(({ one, many, verbs }) => [...verbs].map(([word, n], i) => `${word} ${n}${i ? "" : ` ${n === 1 ? one : many}`}`)).join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}
