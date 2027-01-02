import { createSignal, untrack, type Signal } from "solid-js";
import { ApiError, Superseded } from "./api";
import { underLock, UNREAD } from "./capture";
import { CORE, keysFor } from "./collection_keys";
import { dropRemoteQuestion, laterKey, listShown, quoteTitle, refreshNeeds, setTrayAnswering, showCard, todayTab, waitingCards } from "./needs";
import { errorText, notice } from "./notify";
import type { Store } from "./store";
import { notesSealed } from "./suggest_setting";
import type { AiRun } from "./types";

// Replies to what the AI said, typed in Today's box, one draft for each
// question. A draft is kept on this device until a run has read it, so
// neither a failed send nor a reload loses its words.

// `id` and `conversation_id`: the run's that is answered. `text`: its
// question, or the entry it is about, which shows in the box. `part`: SHEET for
// words to the run's sheet, which are the box's own, or the id of the thing of
// it that they are about.
export interface ReplyTo { id: string; conversation_id: string; text: string; part?: string | undefined }
export const SHEET = "sheet";
const isTo = (a: ReplyTo, b: ReplyTo) => a.id === b.id && a.part === b.part;
// `id`: what the words are sent with. `run`: the run that reads them, once
// there is one.
interface Sent { id: string; text: string; run?: string }
// Words in the box again after a send. `asked`: the server was asked for a run
// that read them and had none.
interface Back { id: string; text: string; asked?: boolean }
export interface ReplyDraft {
  to: ReplyTo;
  words: Signal<string>;
  // Why the words are still here after a send.
  error: Signal<string | null>;
  sent: Sent[];
  back: Back[];
  // This tab changed it, so what it holds replaces what is kept.
  changed?: boolean;
  // What of it this tab wrote last. Until it changes again, another tab's newer
  // one stays, and one that was cleared there stays cleared.
  written?: string;
}
interface Kept { to: ReplyTo; words: string; error: string | null; sent: Sent[]; back: Back[] }
// `open`: the question the box was turned to.
interface KeptReplies { items: Kept[]; open: string | null }

const REPLIES = "capture_replies";
// The id the list is sealed under while notes are encrypted.
const REPLIES_ID = "capture-replies";
const REPLIES_MAX = 20;

export function draftOf(store: Store, { id, conversation_id, text, part }: ReplyTo, kept?: Pick<Kept, "words" | "error" | "back">): ReplyDraft {
  const chat = store.captureChat;
  const to: ReplyTo = { id, conversation_id, text, ...(part && { part }) };
  const known = chat.replies.find((d) => isTo(d.to, to));
  if (known) return known;
  const [words, set] = createSignal(kept?.words ?? "");
  const draft: ReplyDraft = {
    to, sent: [], back: kept?.back ?? [], error: createSignal<string | null>(kept?.error ?? null),
    words: [words, ((next: string) => { const now = set(next); draft.changed = true; keep(store); return now; }) as Signal<string>[1]]
  };
  chat.replies.push(draft);
  return draft;
}

// The reply that Today's box is turned to.
export const trayReplying = (store: Store) => store.captureChat.replies.find((d) => d.to.id === store.captureChat.replyOpen && !d.to.part) ?? null;

// Changes the words in today's box.
function changeBox(store: Store, change: (words: string) => string) {
  store.trayDrafts.get(store.keptKey("draft") ?? "")?.text[1](change);
}
// Words to a sheet that came back are in the box, and are kept here until that
// empties.
export function boxEmptied(store: Store) {
  for (const { to, words } of store.captureChat.replies) if (to.part === SHEET && untrack(words[0])) words[1]("");
}

export function replyInTray(store: Store, run: { id: string; conversation_id: string }, text: string) {
  setTrayAnswering(null);
  open(store, draftOf(store, { id: run.id, conversation_id: run.conversation_id, text }).to.id);
}

// The words stay with the question.
export const stopReplying = (store: Store) => open(store, null);

function open(store: Store, id: string | null) {
  store.captureChat.replyOpen = id;
  keep(store);
  store.changed();
}

// Sends an answer picked under an entry. Throws when no run could read it.
export async function sendAnswer(store: Store, to: Omit<ReplyTo, "text">, text: string, started?: (run: AiRun) => void, sentId?: string) {
  const message = await store.captureChat.reply(text, to, (run) => {
    dropRemoteQuestion(to.id);
    turnAway(store, to.id);
    started?.(run);
  }, sentId);
  // The question waits again.
  if (message.run!.status === "failed") void refreshNeeds(store);
  return message.run!;
}

const joined = (first: string, then: string) => (then.trim() ? `${first}\n${then}` : first);

// `words` without the lines `text`, or null when they aren't in it as they were.
function without(words: string, text: string): string | null {
  const [all, lines] = [`\n${words.trimEnd()}\n`, `\n${text.trimEnd()}\n`];
  const at = all.indexOf(lines);
  return at < 0 ? null : (all.slice(0, at) + all.slice(at + lines.length - 1)).replace(/^\n|\n$/g, "");
}

// Held while a tab sends the reply `id`, so that another tab waits before it
// asks what became of it.
const sending = (key: string, id: string) => `${key}|${id}`;

// Puts words that no run read back in the box, with the reason. `back`: they
// may still have reached the server, so they keep their id.
function giveBack(store: Store, draft: ReplyDraft, one: Sent, why: string, back?: Pick<Back, "asked">) {
  draft.sent = draft.sent.filter((s) => s !== one);
  if (back) draft.back.push({ id: one.id, text: one.text, ...back });
  draft.error[1](why);
  putBack(store, draft, one.text);
}

function putBack(store: Store, draft: ReplyDraft, text: string) {
  draft.words[1](joined(text, untrack(draft.words[0])));
  if (draft.to.part === SHEET) changeBox(store, (words) => joined(text, words));
}

// Sends the box's words. They come back to it with the reason when no run read
// them.
export async function sendReply(store: Store, draft: ReplyDraft, text: string, send = sendAnswer) {
  const { generation } = store;
  const chat = store.captureChat;
  const [words] = draft.words;
  const key = store.keptKey(REPLIES);
  const same = draft.back.find((b) => b.text.trim() === text.trim());
  const { part } = draft.to;
  const said = part ? undefined : listShown()?.decided(laterKey.question(draft.to.id));
  const sent: Sent = { id: same?.id ?? crypto.randomUUID(), text };
  let out!: () => void;
  const going = new Promise<void>((resolve) => { out = resolve; });
  if (key != null) void underLock(sending(key, sent.id), () => going);
  // The words of an earlier send that this one takes along.
  const along = same ? [] : draft.back.filter((b) => !b.asked && without(text, b.text) != null);
  draft.back = along;
  draft.sent.push(sent);
  draft.changed = true;
  draft.error[1](null);
  keep(store);
  try {
    for (const one of along) {
      const run = await chat.sentRun(draft.to, one.id);
      if (store.stale(generation)) return;
      draft.back = draft.back.filter((b) => b !== one);
      if (!run || run.status === "failed") continue;
      found(store, draft, one, run, generation);
      sent.text = text = without(text, one.text)!;
      keep(store);
    }
    if (text.trim()) {
      const run = await send(store, draft.to, text, ({ id }) => {
        sent.run = id;
        said?.(`Answered ${quoteTitle(draft.to.text)}`);
        keep(store);
        store.changed();
        void chat.keeping.then(out);
      }, sent.id);
      if (store.stale(generation)) return;
      // One whose end couldn't be asked for is looked at again after a reload.
      if (run.status === "running") return;
      if (run.status === "failed") return giveBack(store, draft, sent, run.error || UNREAD);
    } else if (!part) turnAway(store, draft.to.id);
    draft.sent = draft.sent.filter((s) => s !== sent);
    keep(store);
    store.changed();
  } catch (e) {
    if (e instanceof Superseded || store.stale(generation)) return;
    const why = `Not sent: ${errorText(e)}`;
    // With one along, these words never went out.
    giveBack(store, draft, sent, why, draft.back.length ? undefined : {});
    if (!part && chat.replyOpen !== draft.to.id) notice({ kind: "failed", text: why, action: { label: "Open reply", run: () => {
      if (store.stale(generation)) return;
      const key = laterKey.question(draft.to.id);
      if (todayTab() === "needs" && waitingCards(store).includes(key)) showCard(key);
      else replyInTray(store, draft.to, draft.to.text);
    } } });
  } finally {
    void chat.keeping.then(out);
  }
}

// The box is the note's again, unless more was typed, which is another reply.
export function turnAway(store: Store, id: string) {
  const draft = trayReplying(store);
  if (draft?.to.id === id && !untrack(draft.words[0]).trim()) stopReplying(store);
}

// The question was dismissed: its words go and the box is the note's.
export function dropReply(store: Store, id: string) {
  const draft = store.captureChat.replies.find((d) => d.to.id === id && !d.to.part);
  if (!draft) return;
  draft.back = [];
  draft.error[1](null);
  draft.words[1]("");
  turnAway(store, id);
}

// `run` read the words of `one`, which this tab didn't hear when it sent them.
function found(store: Store, draft: ReplyDraft, { id, text }: Back, run: AiRun, generation: number) {
  if (!run.thing) dropRemoteQuestion(draft.to.id);
  store.captureChat.showReply(run);
  void readBefore(store, draft, { id, text, run: run.id }, generation);
}

// Once the server can be reached: asks for the runs of words that came back
// while it couldn't be. Words that the person changed since stay in the box.
export async function askAgain(store: Store) {
  const { generation, captureChat: chat } = store;
  for (const draft of chat.replies) {
    for (const one of draft.back.filter((b) => !b.asked && !asking.has(b))) {
      asking.add(one);
      try {
        const run = await chat.sentRun(draft.to, one.id);
        if (store.stale(generation)) return;
        const rest = without(untrack(draft.words[0]), one.text);
        // Sent again meanwhile.
        if (!draft.back.includes(one)) continue;
        if (run || rest == null) draft.back = draft.back.filter((b) => b !== one);
        else one.asked = true;
        draft.changed = true;
        if (run && rest != null) {
          draft.error[1](run.status === "failed" ? run.error || UNREAD : null);
          if (run.status !== "failed") {
            draft.words[1](rest);
            if (draft.to.part === SHEET) changeBox(store, (words) => without(words, one.text) ?? words);
            found(store, draft, one, run, generation);
            if (!draft.to.part) turnAway(store, draft.to.id);
          }
        }
        keep(store);
        store.changed();
      } catch (e) {
        if (store.stale(generation)) return;
        if (e instanceof ApiError && !e.unreachable) one.asked = true;
      } finally {
        asking.delete(one);
      }
    }
  }
}
const asking = new WeakSet<Back>();

// Once the workspace's person is known: the words of replies that no run read
// before the app last closed. `free`: whether the box holds nothing else, so
// that it may turn to the question again.
export function restoreReplies(store: Store, free: () => boolean): Promise<void> {
  const key = store.keptKey(REPLIES);
  return key == null ? Promise.resolve() : store.captureChat.restoringReplies ??= restore(store, key, free);
}

async function restore(store: Store, key: string, free: () => boolean) {
  const chat = store.captureChat;
  const { generation } = store;
  try {
    const kept = await read(store, key);
    if (store.stale(generation)) return;
    const turn = (id: string) => {
      if (kept.open === id && !chat.replyOpen && free() && chat.replies.some((d) => d.to.id === id && !d.to.part && untrack(d.words[0]).trim())) chat.replyOpen = id;
    };
    for (const { to, words, error, sent, back } of kept.items) {
      const typed = chat.replies.find((d) => isTo(d.to, to));
      const draft = typed ?? draftOf(store, to, { words, error, back });
      if (to.part === SHEET && words) changeBox(store, (typed) => (without(typed, words) == null ? joined(words, typed) : typed));
      if (!to.part && words) void toBoxIfGone(store, draft, generation).catch(() => {});
      // The person opened it before this was read.
      if (typed && words) {
        typed.back.push(...back);
        typed.error[1](error);
        typed.words[1](joined(words, untrack(typed.words[0])));
      }
      for (const one of sent) if (one.run) void readBefore(store, draft, one, generation);
      const unheard = sent.filter((s) => !s.run);
      draft.sent.push(...unheard);
      void (async () => {
        // The last first, as each goes before the words in the box.
        for (const one of unheard.reverse()) await askFor(store, key, draft, one, generation).catch(() => {});
        if (!unheard.length || store.stale(generation)) return;
        turn(to.id);
        keep(store);
        store.changed();
      })();
    }
    // One kept in plain text before notes were encrypted is sealed.
    if (kept.items.length) keep(store);
    if (kept.open) turn(kept.open);
    store.changed();
  } catch {
    if (!store.stale(generation)) chat.restoringReplies = null;
  }
}

// Nothing can read a reply to a conversation that was deleted, so its words go
// to the box itself.
async function toBoxIfGone(store: Store, draft: ReplyDraft, generation: number) {
  const gone = await store.api.aiConversation(draft.to.conversation_id).then(() => false, (e) => e instanceof ApiError && e.status === 404);
  const words = untrack(draft.words[0]);
  if (!gone || store.stale(generation) || !words.trim() || !store.trayDrafts.has(store.keptKey("draft") ?? "")) return;
  changeBox(store, (typed) => joined(words, typed));
  await store.keepDrafts();
  if (!store.stale(generation) && untrack(draft.words[0]) === words) dropReply(store, draft.to.id);
}

// What became of words whose send this device didn't see the end of. They come
// back when the server has no run that read them, or can't be asked.
async function askFor(store: Store, key: string, draft: ReplyDraft, one: Sent, generation: number) {
  await underLock(sending(key, one.id), async () => {});
  if (store.stale(generation)) return;
  // Another tab that was sending them has said how that ended.
  const listed = (await read(store, key)).items.find((k) => isTo(k.to, draft.to))?.sent.find((s) => s.id === one.id);
  if (store.stale(generation)) return;
  const drop = () => { draft.sent = draft.sent.filter((s) => s !== one); };
  if (!listed) return drop();
  if (listed.run) {
    drop();
    return void readBefore(store, draft, listed, generation);
  }
  let run: AiRun | null;
  try {
    run = await store.captureChat.sentRun(draft.to, one.id);
  } catch (e) {
    if (!store.stale(generation)) giveBack(store, draft, one, `Not sent: ${errorText(e)}`, { asked: e instanceof ApiError && !e.unreachable });
    return;
  }
  if (store.stale(generation)) return;
  if (!run) return giveBack(store, draft, one, "Not sent: the app closed before it went out.", { asked: true });
  if (run.status === "failed") return giveBack(store, draft, one, run.error || UNREAD);
  drop();
  draft.changed = true;
  found(store, draft, one, run, generation);
}

// Words that a run was reading as the app closed come back if it failed.
async function readBefore(store: Store, draft: ReplyDraft, one: Sent, generation: number) {
  draft.sent.push(one);
  const run = await store.captureChat.endedRun(one.run!, generation).catch(() => undefined);
  if (run === undefined || store.stale(generation)) return;
  draft.sent = draft.sent.filter((s) => s !== one);
  draft.changed = true;
  store.changed();
  if (run && run.status !== "failed") return keep(store);
  draft.error[1](run?.error || UNREAD);
  putBack(store, draft, one.text);
}

async function read(store: Store, key: string): Promise<KeptReplies> {
  const text = await store.readKept(key);
  const saved = text ? JSON.parse(text) as KeptReplies & { sealed?: { ciphertext: string; key_version: number } } : null;
  if (!saved?.sealed) return { items: saved?.items ?? [], open: saved?.open ?? null };
  const keys = keysFor(store);
  await keys.ready();
  const at = new Date().toISOString();
  const [row] = await keys.openAll([{ id: REPLIES_ID, extension_id: CORE, collection: "pages", created_at: at, updated_at: at, ...saved.sealed }]);
  if (!row.data) throw new Error("The replies couldn't be opened.");
  return row.data as unknown as KeptReplies;
}

// Keeps the drafts on this device, sealed while notes are encrypted, beside
// another tab's. A burst of changes is written once.
function keep(store: Store) {
  const chat = store.captureChat;
  const key = store.keptKey(REPLIES);
  if (key == null || chat.keepingReplies) return;
  chat.keepingReplies = true;
  const { generation } = store;
  chat.keeping = chat.keeping.then(() => restoreReplies(store, () => false)).then(() => underLock(key, async () => {
    if (store.stale(generation)) return;
    const stored = await read(store, key);
    const sealed = await notesSealed(store).catch(() => true);
    if (store.stale(generation)) return;
    chat.keepingReplies = false;
    const written = new Map<ReplyDraft, string>();
    const mine = chat.replies.filter((d) => d.changed).flatMap((d): Kept[] => {
      const now: Kept = { to: d.to, words: untrack(d.words[0]), error: untrack(d.error[0]), sent: [...d.sent], back: [...d.back] };
      const text = JSON.stringify(now);
      if (text === d.written) return [];
      written.set(d, text);
      return [now];
    });
    const items = [...stored.items.filter((k) => !mine.some((m) => isTo(m.to, k.to))), ...mine.filter((m) => m.words.trim() || m.sent.length)].slice(-REPLIES_MAX);
    const list: KeptReplies = { items, open: chat.replyOpen };
    const text = !items.length ? null : sealed ? JSON.stringify({ sealed: await keysFor(store).seal(CORE, "pages", REPLIES_ID, { ...list }) }) : JSON.stringify(list);
    if (store.stale(generation)) return;
    await store.writeKept(key, text);
    for (const [draft, text] of written) draft.written = text;
  })).catch((e) => {
    if (!store.stale(generation)) chat.keepingReplies = false;
    console.warn("A reply could not be kept on this device", e);
  });
}
