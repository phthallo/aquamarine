// Sending a message to another person from its card in Needs you
// (screens/reply_card.tsx). Send waits WAIT_MS on this device, with Undo,
// before anything goes to the server; closing the tab or going offline in
// that time cancels it. While no card shows the wait, a notice does. The
// server makes sure that one message is sent once, whatever a second tab
// or device does. A mail draft goes to the member's own mailbox, so it is
// saved without the wait.
import { batch, createSignal } from "solid-js";
import type { Store } from "./store";
import type { AiAction, ReplyThread } from "./types";
import { ApiError } from "./api";
import { attempt, errorText, holdNote, notice, undoFirst } from "./notify";
import { summaryText } from "./ai_session";
import { closedWith, openNeeds } from "./needs";
import { retries } from "./note_words";
import { isClosed } from "./task_status";
import { DRAFTS, dropText, keepText, nextOrder, openText } from "./stored_text";

export const WAIT_MS = 5000;
// A wait that ends this much later than it should ran in a page the system
// had stopped, such as an app in the background.
const LATE_MS = 10000;
// How often a send from another tab or device is asked about.
export const RECHECK_MS = 5000;

// What this device knows of a send beyond the action's own state.
// "unanswered": it went to the server and no answer came back.
export type Flow =
  | { at: "waiting" | "sending" | "unanswered" }
  // `from`: the last message the card had shown. `text`: the draft refused.
  | { at: "newer"; from: string | null; text: string }
  | { at: "failed"; error: string };

// `error`: why it could not be read, and `code` the server's name for it.
// `unsent`: a send found that out, and sent nothing.
export interface Conversation { thread?: ReplyThread | undefined; error?: string | undefined; code?: string | undefined; unsent?: boolean; loading?: boolean | undefined }
// Only the service's page in Settings can put these right.
export const signedOut = (talk: Conversation | undefined) => ["sign_in", "off", "gone"].includes(talk?.code ?? "");

interface Pending { store: Store; id: string; name: string; draft: boolean; text: string; seen: string; again: string | undefined; generation: number; started: number; end: () => void }
type Undo = () => Promise<unknown>;
type Sent = (name: string, link: string, undo: Undo | undefined) => void;

const [flows, setFlows] = createSignal<ReadonlyMap<string, Flow>>(new Map());
const [conversations, setConversations] = createSignal<ReadonlyMap<string, Conversation>>(new Map());
const [online, setOnline] = createSignal(typeof navigator === "undefined" || navigator.onLine !== false);
export { online };

const pending = new Map<string, Pending>();
// The cards on screen, by action id, and what each does once it is sent. A
// task's card does nothing: a notice says so.
const cards = new Map<string, Sent | undefined>();

function put<T>(map: ReadonlyMap<string, T>, id: string, value: T | null) {
  const next = new Map(map);
  if (value != null) next.set(id, value);
  else next.delete(id);
  return next;
}
const setFlow = (id: string, flow: Flow | null) => setFlows((all) => put(all, id, flow));
const setConversation = (id: string, value: Conversation | null) => setConversations((all) => put(all, id, value));

export const flowOf = (id: string) => flows().get(id);
export const conversationOf = (id: string) => conversations().get(id);

// Edits not on the server yet, kept on this device: one made offline, or
// still being typed. `sealed` (stored_text.ts) in place of `text` unless the
// notes of its workspace, `account`, are known to be plain: the AI may have
// quoted them. An earlier build's draft has no `account`. One with neither
// text was cleared: another window's older one, stored late, stays out. `at`:
// its nextOrder.
// `to`: the conversation, by the service's ids, where a newer draft can take
// the place of the one edited.
export interface StoredDraft { text?: string; sealed?: string; account?: string; at: number; to?: string }
const DRAFTS_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
function loadDrafts(): Record<string, StoredDraft> {
  try {
    const all = JSON.parse(localStorage.getItem(DRAFTS) || "{}") as Record<string, StoredDraft>;
    return Object.fromEntries(Object.entries(all).filter(([, d]) => d?.at > Date.now() - DRAFTS_KEPT_MS));
  } catch { return {}; }
}
function storeDraft(id: string, draft: StoredDraft) {
  // Read again: another tab may have added one.
  const { [id]: stored, ...next } = loadDrafts();
  // One stored late doesn't replace another tab's newer one.
  if (stored && stored.at > draft.at) return;
  localStorage.setItem(DRAFTS, JSON.stringify({ ...next, [id]: draft }));
}
const [drafts, setDrafts] = createSignal<ReadonlyMap<string, string>>(new Map());
// The sealed drafts this device had at start and could not open yet.
const unopened = new Set<string>();
for (const [id, { text }] of Object.entries(loadDrafts())) {
  if (text != null) setDrafts((all) => put(all, id, text));
  else unopened.add(id);
}
function openDrafts() {
  for (const id of [...unopened]) {
    unopened.delete(id);
    const { sealed, account } = loadDrafts()[id] ?? {};
    // Typed on or sent meanwhile.
    if (!sealed || drafts().has(id)) continue;
    openText(account ?? "", id, sealed).catch(() => null).then((text) => {
      if (text == null || loadDrafts()[id]?.sealed !== sealed) unopened.add(id);
      else if (!drafts().has(id)) setDrafts((all) => put(all, id, text));
    });
  }
}
openDrafts();
retries.add(openDrafts);
// Drafts cleared here with no room in storage yet to say so, and when.
const cleared = new Map<string, number>();
function storeCleared() {
  for (const [id, at] of cleared) {
    try { storeDraft(id, { at }); cleared.delete(id); } catch { /* storage full or unavailable */ }
  }
}
retries.add(storeCleared);
const orderOf = (id: string) => nextOrder(loadDrafts()[id]?.at);
function clear(id: string) {
  const at = orderOf(id);
  dropText(id, at);
  cleared.set(id, at);
  storeCleared();
}
export function setDraft(store: Store, action: AiAction, text: string | null) {
  const { id } = action;
  const account = store.accountId ?? "";
  const kept = text !== action.reply!.text ? text : null;
  setDrafts((all) => put(all, id, kept));
  if (kept == null) return clear(id);
  cleared.delete(id);
  const at = orderOf(id);
  void keepText(store, account, id, kept, at, (value) => storeDraft(id, { ...(value === kept ? { text: kept } : { sealed: value }), account, at, to: placeOf(action) }))
    // No room in storage: it stays in `unstored`.
    .catch(() => {});
}
export const draftOf = (action: AiAction) => drafts().get(action.id) ?? action.reply!.text;

const placeOf = ({ arguments: a, reply }: AiAction) => [reply!.service, a.channel_id, a.thread_ts, a.threadId].join(" ");
// The words typed on a draft that a newer one took the place of go on there.
// Answers whether its box was still open.
export function takeOver(store: Store, action: AiAction): boolean {
  if (drafts().has(action.id)) return false;
  const place = placeOf(action);
  const old = Object.entries(loadDrafts()).find(([id, d]) => d.to === place && d.account === store.accountId && drafts().has(id) && store.ai.actions.get(id)?.status !== "proposed");
  if (!old) return false;
  setDraft(store, action, drafts().get(old[0])!);
  setDrafts((all) => put(all, old[0], null));
  clear(old[0]);
  return old[0] === leftOpen;
}
// The card that went last with its box open.
let leftOpen: string | undefined;
export const leaveOpen = (id: string) => { leftOpen = id; };

const edit = async (store: Store, action: AiAction, text: string) => {
  const generation = store.generation;
  const edited = await store.api.editAiAction(action.id, { ...action.arguments, [action.reply!.field]: text });
  if (store.stale(generation)) return;
  store.ai.set(edited);
  // Unless it was typed on meanwhile.
  if (drafts().get(action.id) === text) setDraft(store, edited, null);
};

// Saves an edited draft. Without a connection it stays on this device and
// goes with the send.
export async function saveDraft(store: Store, action: AiAction) {
  const text = draftOf(action);
  if (text === action.reply!.text) return;
  try {
    await edit(store, action, text);
  } catch (e) {
    if (e instanceof ApiError && e.unreachable) return;
    if (e instanceof ApiError && e.data?.action) store.ai.set(e.data.action as AiAction);
    notice({ kind: "failed", text: errorText(e) });
  }
}

// Who a message goes to, as far as its service's answer says.
export function nameOf(action: AiAction, thread: ReplyThread | undefined): string {
  const { service, direct, draft } = action.reply!;
  if (draft && thread?.person) return thread.person;
  if (thread?.person) return `${thread.person} in ${direct ? "a direct message" : thread.channel ? `#${thread.channel}` : service}`;
  return thread?.channel ? `#${thread.channel}` : service;
}
export function titleOf(action: AiAction, thread: ReplyThread | undefined): string {
  if (thread?.person) return `Reply to ${nameOf(action, thread)}`;
  if (!thread?.channel) return summaryText(action);
  // A new post in a channel comes with no messages.
  return `${thread.messages.length ? "Reply in a thread in" : "Message to"} #${thread.channel}`;
}

export const sentTo = (draft: boolean, name: string) => (draft ? `Draft to ${name} saved` : `Sent to ${name}`);
const notSentTo = (p: Pick<Pending, "draft" | "name">) => (p.draft ? `Draft to ${p.name} not saved` : `Not sent to ${p.name}`);

export async function loadConversation(store: Store, id: string) {
  if (conversationOf(id)?.loading) return;
  const generation = store.generation;
  setConversation(id, { ...conversationOf(id), loading: true });
  let next: Conversation;
  try {
    const thread = await store.api.aiReplyThread(id);
    next = { thread: withNames(thread, conversationOf(id)?.thread) };
  } catch (e) {
    next = { thread: conversationOf(id)?.thread, error: errorText(e), code: e instanceof ApiError ? e.data?.code : undefined };
  }
  setConversation(id, store.stale(generation) ? null : next);
  // Its task was open again, and the member had answered meanwhile.
  const action = store.ai.actions.get(id);
  if (next.code === "answered" && action && !store.stale(generation)) return store.ai.set({ ...action, status: "replaced" });
  void showNames(store, id);
}

// `thread` with the names in `named`, another reading of the same messages.
function withNames(thread: ReplyThread, named: ReplyThread | undefined): ReplyThread {
  if (named?.names !== false || named.seen !== thread.seen) return thread;
  return { ...thread, names: false, person: named.person, messages: thread.messages.map((m, i) => ({ ...m, name: named.messages[i]?.name ?? m.name })) };
}

// The names people show in the service take longer to read: the card shows
// with the ones it has until then, and keeps them when this fails.
const naming = new Set<string>();
async function showNames(store: Store, id: string) {
  if (naming.has(id) || !conversationOf(id)?.thread?.names) return;
  naming.add(id);
  const asked = conversationOf(id)!.thread!.seen;
  const named = await store.api.aiReplyThread(id, true).catch(() => null);
  naming.delete(id);
  const now = conversationOf(id);
  // Failed, or sent meanwhile.
  if (!named || !now?.thread) return;
  const thread = withNames(now.thread, named);
  if (thread === now.thread) {
    // Another message was read meanwhile, so its people are asked for.
    if (thread.seen !== asked) void showNames(store, id);
    return;
  }
  setConversation(id, { ...now, thread });
  const p = pending.get(id), action = store.ai.actions.get(id);
  if (p && action?.reply) p.name = nameOf(action, thread);
}

// A card came on screen; the function answered says that it left.
export function showCard(id: string, sent?: Sent) {
  cards.set(id, sent);
  showAway();
  return () => {
    if (cards.get(id) === sent) cards.delete(id);
    // A card drawn again in the same turn takes over without a notice.
    queueMicrotask(showAway);
  };
}

// The waits no card shows, in one notice with one Undo that nothing else can
// close or cover.
let hideNotice: (() => void) | null = null;
let shown: Pending[] = [];
function showAway() {
  const away = [...pending.values()].filter((p) => !cards.has(p.id));
  // Drawn again, the button would lose focus or a press under way.
  if (away.length === shown.length && away.every((p, i) => p === shown[i])) return;
  hideNotice?.();
  hideNotice = null;
  shown = away;
  if (!away.length) return;
  hideNotice = holdNote(away.length === 1 ? `Sending to ${away[0].name}` : `Sending ${away.length} messages`, {
    label: "Undo",
    run: () => {
      for (const p of away) undoSend(p.id);
      if (away.length === 1) tell(away[0], `Not sent to ${away[0].name}`, "done");
      else notice({ text: `${away.length} messages not sent`, action: { label: "Open", run: openNeeds } });
    }
  });
}

// Starts the wait for what the card shows now, or saves it as a draft.
// `again`: the member decided to repeat a send that got no answer.
export function startSend(store: Store, action: AiAction, text: string, thread: ReplyThread) {
  const { id, reply } = action;
  if (pending.has(id) || flowOf(id)?.at === "sending") return;
  const p: Pending = {
    store, id, text, name: nameOf(action, thread), draft: reply!.draft, seen: thread.seen, generation: store.generation, started: Date.now(),
    again: reply!.state === "unconfirmed" ? reply!.started_at ?? undefined : undefined,
    end: () => {}
  };
  if (p.draft) return void fire(p);
  const timer = setTimeout(() => void fire(p), WAIT_MS);
  const forget = undoFirst(() => {
    undoSend(id);
    tell(p, notSentTo(p), "done");
  });
  p.end = () => {
    clearTimeout(timer);
    forget();
    pending.delete(id);
  };
  pending.set(id, p);
  setFlow(id, { at: "waiting" });
  showAway();
}

export function undoSend(id: string) {
  const p = pending.get(id);
  if (!p) return;
  p.end();
  setFlow(id, null);
  showAway();
}

function cancelAll(error?: string) {
  for (const p of [...pending.values()]) {
    undoSend(p.id);
    if (error) fail(p, error);
  }
}

function tell(p: Pending, text: string, kind: "warning" | "done" = "warning") {
  if (cards.has(p.id)) return;
  notice({ ...(kind === "warning" && { kind }), text, ...(!p.store.stale(p.generation) && { action: { label: "Open", run: openNeeds } }) });
}

function fail(p: Pending, error: string) {
  setFlow(p.id, { at: "failed", error });
  tell(p, `${notSentTo(p)}. ${error}`);
}

async function fire(p: Pending) {
  p.end();
  const { store, id } = p;
  const late = Date.now() - p.started > WAIT_MS + LATE_MS;
  const action = store.ai.actions.get(id);
  // Finished or deleted here during the wait, which closes the reply unsent.
  if (closedWith(store, action?.reply?.task_id)) {
    setFlow(id, null);
    showAway();
    return tell(p, notSentTo(p));
  }
  if (store.stale(p.generation)) {
    setFlow(id, null);
    showAway();
    return tell(p, `${notSentTo(p)}. You left its workspace.`);
  }
  if (late) {
    showAway();
    return fail(p, "The app was in the background.");
  }
  // Other words were saved on another device, and the card shows them.
  if (action?.reply && action.status === "proposed" && draftOf(action) !== p.text) {
    showAway();
    return fail(p, "The draft changed.");
  }
  setFlow(id, { at: "sending" });
  showAway();
  try {
    if (action?.reply && action.status === "proposed" && action.reply.text !== p.text) {
      try {
        await edit(store, action, p.text);
      } catch (e) {
        if (e instanceof ApiError && e.data?.action) store.ai.set(e.data.action as AiAction);
        return fail(p, errorText(e));
      }
      if (store.stale(p.generation)) {
        setFlow(id, null);
        return tell(p, `${notSentTo(p)}. You left its workspace.`);
      }
    }
    sent(p, await store.api.sendAiReply(id, { text: p.text, seen: p.seen, again: p.again }));
  } catch (e) {
    await refused(p, e);
  }
}

// Asks how a send from another tab or device ended.
export async function follow(store: Store, action: AiAction) {
  const generation = store.generation;
  const now = await recheck(store, action.id);
  if (now?.status === "applied") sent({ store, id: action.id, generation, draft: action.reply!.draft, name: nameOf(action, conversationOf(action.id)?.thread) }, now);
}

function sent(p: Pick<Pending, "store" | "id" | "name" | "draft" | "generation">, done: AiAction) {
  const link = done.result?.link || conversationOf(p.id)?.thread?.link || "";
  const show = cards.get(p.id);
  const { store } = p, id = done.result?.task, task = id && !store.stale(p.generation) ? store.tasks.get(id) : undefined;
  const undo = id && !store.stale(p.generation) ? async () => {
    await store.reopenTask(id);
    notice({ text: "Task reopened. The message stays sent." });
  } : undefined;
  batch(() => {
    setFlow(p.id, null);
    setConversation(p.id, null);
    if (p.store.stale(p.generation)) return;
    if (done.reply) setDraft(p.store, done, null);
    // The server finished it with the send.
    if (task && !isClosed(task)) store.tasks.set(task.id, { ...task, status: "done", completed_at: done.applied_at ?? new Date().toISOString() });
    show?.(p.name, link, undo);
    p.store.ai.set(done);
  });
  if (!show) notice({ text: sentTo(p.draft, p.name), ...(undo && { action: { label: "Undo", run: () => void attempt(undo) } }) });
  if (!undo) return;
  void import("./task_lines").then((m) => m.syncTaskLines(store, id!, true)).catch(() => {});
  void store.sync();
}

async function refused(p: Pending, e: unknown) {
  const { store, id } = p;
  const data = e instanceof ApiError ? e.data : null;
  if (store.stale(p.generation)) return setFlow(id, null);
  if (e instanceof ApiError && e.unreachable) return unanswered(p);
  const now = data?.action as AiAction | undefined;
  // Another tab or device sent it first.
  if (now?.status === "applied") return sent(p, now);
  if (data?.code === "newer") {
    const before = conversationOf(id)?.thread?.messages;
    batch(() => {
      setConversation(id, { thread: data.thread as ReplyThread });
      setFlow(id, { at: "newer", from: before?.[before.length - 1]?.id ?? null, text: p.text });
    });
    void showNames(store, id);
    return tell(p, `${notSentTo(p)}. There’s a newer message.`);
  }
  if (now) store.ai.set(now);
  // The conversation could not be read, so this send did not go out. An
  // earlier one that got no answer still may have.
  const talk: Conversation = { thread: conversationOf(id)?.thread, error: errorText(e), code: data?.code, unsent: true };
  if (signedOut(talk) || (data?.code && now?.reply?.state === "unconfirmed")) {
    setConversation(id, talk);
    setFlow(id, null);
    return tell(p, `${notSentTo(p)}. ${errorText(e)}`);
  }
  // The card shows a send that got no answer from the action itself.
  if (now && (now.status !== "proposed" || now.reply?.state !== "waiting")) {
    setFlow(id, null);
    return tell(p, now.reply?.state === "unconfirmed" ? notConfirmed(p) : errorText(e));
  }
  fail(p, errorText(e));
}

const notConfirmed = (p: Pending) => (p.draft ? `Your draft to ${p.name} may not have been saved.` : `Your message to ${p.name} may not have been sent.`);

async function unanswered(p: Pending) {
  setFlow(p.id, { at: "unanswered" });
  const now = await recheck(p.store, p.id);
  if (now?.status === "applied") return sent(p, now);
  const action = now ?? p.store.ai.actions.get(p.id);
  if (action?.reply) tell(p, notConfirmed(p));
}

// The action as the server has it now, from its run. Null when there is no
// answer.
export async function recheck(store: Store, id: string): Promise<AiAction | null> {
  const generation = store.generation;
  const known = store.ai.actions.get(id);
  if (!known?.run_id) return null;
  try {
    const found = (await store.api.aiRunStatus(known.run_id)).actions.find((a) => a.id === id);
    if (!found || store.stale(generation)) return null;
    if (found.reply?.state !== "waiting" && flowOf(id)?.at === "unanswered") setFlow(id, null);
    if (found.status !== "applied") store.ai.set(found);
    return found;
  } catch { return null; }
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => setOnline(true));
  window.addEventListener("offline", () => {
    setOnline(false);
    cancelAll("The connection dropped.");
  });
  window.addEventListener("pagehide", () => cancelAll());
}
