import { createSignal, untrack, type Signal } from "solid-js";
import { Superseded } from "./api";
import { underLock, UNREAD } from "./capture";
import { CORE, keysFor } from "./collection_keys";
import { dropRemoteQuestion, refreshNeeds, setTrayAnswering } from "./needs";
import { errorText, notice } from "./notify";
import type { Store } from "./store";
import { notesSealed } from "./suggest_setting";
import { addLine } from "./tray_draft";
import type { AiRun } from "./types";

// Replies to what the AI said, typed in Today's box, one draft for each
// question. A draft is kept on this device until a run has read it, so
// neither a failed send nor a reload loses its words.

// `id` and `conversation_id`: the run's that is answered. `text`: its
// question, or the entry it is about, which shows over the box.
export interface ReplyTo { id: string; conversation_id: string; text: string }
// `run`: the run that reads the words, once there is one.
interface Sent { text: string; run?: string }
export interface ReplyDraft {
  to: ReplyTo;
  words: Signal<string>;
  // Why the words are still here after a send.
  error: Signal<string | null>;
  sent: Sent[];
  // This tab changed it, so what it holds replaces what is kept.
  changed?: boolean;
}
interface Kept { to: ReplyTo; words: string; error: string | null; sent: Sent[] }
// `open`: the question the box was turned to.
interface KeptReplies { items: Kept[]; open: string | null }

const REPLIES = "capture_replies";
// The id the list is sealed under while notes are encrypted.
const REPLIES_ID = "capture-replies";
const REPLIES_MAX = 20;

function draftOf(store: Store, { id, conversation_id, text }: ReplyTo, kept?: Pick<Kept, "words" | "error">): ReplyDraft {
  const chat = store.captureChat;
  const known = chat.replies.find((d) => d.to.id === id);
  if (known) return known;
  const [words, set] = createSignal(kept?.words ?? "");
  const draft: ReplyDraft = {
    to: { id, conversation_id, text }, sent: [], error: createSignal<string | null>(kept?.error ?? null),
    words: [words, ((next: string) => { const now = set(next); draft.changed = true; keep(store); return now; }) as Signal<string>[1]]
  };
  chat.replies.push(draft);
  return draft;
}

// The reply that Today's box is turned to.
export const trayReplying = (store: Store) => store.captureChat.replies.find((d) => d.to.id === store.captureChat.replyOpen) ?? null;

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
export async function sendAnswer(store: Store, to: Omit<ReplyTo, "text">, text: string, started?: (run: AiRun) => void) {
  const message = await store.captureChat.reply(text, to, (run) => {
    dropRemoteQuestion(to.id);
    started?.(run);
  });
  // The question waits again.
  if (message.run!.status === "failed") void refreshNeeds(store);
  return message.run!;
}

// Sends the box's words. They come back to it with the reason when no run read
// them.
export async function sendReply(store: Store, draft: ReplyDraft, text: string) {
  const { generation } = store;
  const chat = store.captureChat;
  const [words, setWords] = draft.words;
  const [, setError] = draft.error;
  const sent: Sent = { text };
  draft.sent.push(sent);
  draft.changed = true;
  setError(null);
  keep(store);
  const settled = (error?: string) => {
    draft.sent = draft.sent.filter((s) => s !== sent);
    if (error) {
      setError(error);
      setWords(untrack(words).trim() ? `${text}\n${untrack(words)}` : text);
    } else keep(store);
  };
  try {
    const run = await sendAnswer(store, draft.to, text, ({ id }) => {
      sent.run = id;
      // More typed meanwhile is a second reply.
      if (chat.replyOpen === draft.to.id && !untrack(words).trim()) chat.replyOpen = null;
      keep(store);
      store.changed();
    });
    if (store.stale(generation)) return;
    // One whose end couldn't be asked for is looked at again after a reload.
    if (run.status !== "running") settled(run.status === "failed" ? run.error || UNREAD : undefined);
  } catch (e) {
    if (e instanceof Superseded || store.stale(generation)) return;
    const why = `Not sent: ${errorText(e)}`;
    settled(why);
    if (chat.replyOpen !== draft.to.id) notice({ kind: "failed", text: why, action: { label: "Open reply", run: () => { if (!store.stale(generation)) replyInTray(store, draft.to, draft.to.text); } } });
  }
}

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
    for (const { to, words, error, sent } of kept.items) {
      const unsent = sent.filter((s) => !s.run).map((s) => s.text);
      const text = [...unsent, words].filter((w) => w.trim()).join("\n");
      const why = unsent.length ? "Not sent: the app closed before it went out." : error;
      const typed = chat.replies.find((d) => d.to.id === to.id);
      const draft = typed ?? draftOf(store, to, { words: text, error: why });
      // The person opened it before this was read.
      if (typed && text) {
        typed.error[1](why);
        typed.words[1](untrack(() => (typed.words[0]().trim() ? addLine(text, typed.words[0]()) : text)));
      }
      for (const one of sent) if (one.run) void readBefore(store, draft, one, generation);
    }
    // One kept in plain text before notes were encrypted is sealed.
    if (kept.items.length) keep(store);
    if (kept.open && !chat.replyOpen && free() && chat.replies.some((d) => d.to.id === kept.open && untrack(d.words[0]).trim())) chat.replyOpen = kept.open;
    store.changed();
  } catch {
    if (!store.stale(generation)) chat.restoringReplies = null;
  }
}

// Words that a run was reading as the app closed come back if it failed.
async function readBefore(store: Store, draft: ReplyDraft, one: Sent, generation: number) {
  draft.sent.push(one);
  const run = await store.captureChat.endedRun(one.run!, generation).catch(() => undefined);
  if (run === undefined || store.stale(generation)) return;
  draft.sent = draft.sent.filter((s) => s !== one);
  draft.changed = true;
  if (run && run.status !== "failed") return keep(store);
  draft.error[1](run?.error || UNREAD);
  draft.words[1](untrack(() => addLine(one.text, draft.words[0]())).trim());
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
    const mine = chat.replies.filter((d) => d.changed).map((d): Kept => ({ to: d.to, words: untrack(d.words[0]), error: untrack(d.error[0]), sent: [...d.sent] }));
    const items = [...stored.items.filter((k) => !mine.some((m) => m.to.id === k.to.id)), ...mine.filter((m) => m.words.trim() || m.sent.length)].slice(-REPLIES_MAX);
    const list: KeptReplies = { items, open: chat.replyOpen };
    const text = !items.length ? null : sealed ? JSON.stringify({ sealed: await keysFor(store).seal(CORE, "pages", REPLIES_ID, { ...list }) }) : JSON.stringify(list);
    if (!store.stale(generation)) await store.writeKept(key, text);
  })).catch((e) => {
    if (!store.stale(generation)) chat.keepingReplies = false;
    console.warn("A reply could not be kept on this device", e);
  });
}
