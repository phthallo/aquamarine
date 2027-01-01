// What the member says to a sheet: in Today's write box, which then names the
// sheet, or in the field under one of its things. Both are turns of the
// sheet's conversation, and are kept on this device until a run has read them
// (unsent_replies.ts). Loaded with the first sheet.
import { createEffect, createMemo, createRoot, on, untrack } from "solid-js";
import { readSheet, refetch, sheetKey, sheetNow } from "./answer_sheet";
import { ApiError } from "./api";
import { setAskMode, setSheetAnswer, sheetAnswer } from "./ask_mode";
import { UNREAD } from "./capture";
import { setTrayAnswering, trayAnswering } from "./needs";
import { errorText, notice } from "./notify";
import { holderOf } from "./one_place";
import { screenContext } from "./screen_context";
import { useNow, useStore } from "./solid";
import type { Store } from "./store";
import type { AiRun } from "./types";
import { draftOf, sendAnswer, sendReply, SHEET, stopReplying, trayReplying, type ReplyDraft } from "./unsent_replies";
import { dayOf } from "./zone";

const GONE = "The conversation was deleted.";
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const threadOf = (store: Store, run: string) => store.ai.threads.find((t) => t.runs.some((r) => r.id === run));

// A conversation takes one message at a time, so they go in the order sent.
const turns = new WeakMap<Store, Map<string, Promise<unknown>>>();
function inTurn<T>(store: Store, conversation: string, work: () => Promise<T>): Promise<T> {
  const all = turns.get(store) ?? new Map<string, Promise<unknown>>();
  turns.set(store, all);
  const next = (all.get(conversation) ?? Promise.resolve()).then(work, work);
  all.set(conversation, next);
  return next;
}

// The write box ----------------------------------------------------------------

let leave: (() => void) | undefined, at: { store: Store; run: string } | undefined;

// Turns Today's box to the sheet of `run`, as the last one that was used. Not
// while the box holds what is for something else, nor for a sheet whose own
// conversation has a field under it, as a card's and the AI chat widget's have.
export function writeTo(store: Store, run: AiRun) {
  if (leave && at?.store === store && at.run === run.id) return;
  const box = store.trayDrafts.get(store.keptKey("draft") ?? ""), { ai, captureChat: chat } = store;
  const thread = threadOf(store, run.id);
  const title = () => { const sheet = sheetNow(store, run), read = sheet && readSheet(sheet); return read ? read.title : ""; };
  if (!box || !store.aiEnabled || !title() || (thread && thread.id !== (ai.onPhone ? ai.active : ai.boxId))) return;
  const draft = draftOf(store, { id: run.id, conversation_id: run.conversation_id, text: title(), part: SHEET });
  const replying = trayReplying(store);
  if (!untrack(sheetAnswer)) {
    if (untrack(trayAnswering) || (replying && untrack(replying.words[0]).trim())) return;
    if (untrack(box.text[0]).trim() || untrack(box.pieces[0]).length || untrack(box.links[0]).length) return;
    draft.error[1](null);
  }
  leave?.();
  if (replying) stopReplying(store);
  setTrayAnswering(null);
  setAskMode(false);
  const { generation } = store;
  const turned = (now: Store, its: typeof box) => (its !== box || now.stale(generation) ? null : {
    question: title(), stop: `Stop writing to ${title()}`, calm: true as const, label: `Add to ${title()}`, placeholder: "Add or change something",
    text: box.text, error: draft.error[0], cancel: () => stop(true),
    send: async (text: string) => {
      await sendReply(store, draft, text, (_, to, words, started, sentId) => inTurn(store, to.conversation_id, () => say(store, to, words, started, sentId)));
      const why = untrack(draft.error[0]);
      if (why && !store.stale(generation) && untrack(sheetAnswer) !== turned) notice({ kind: "failed", text: why });
      return true;
    }
  });
  let dispose!: () => void;
  // With `close`, the conversation in the card over the box closes too, whose
  // reply field the box would still be. The words stay in the box.
  const stop = (close = false) => {
    dispose();
    if (leave === stop) leave = undefined;
    setSheetAnswer((now) => (now === turned ? null : now));
    const open = close && threadOf(store, run.id);
    if (open) {
      if (open.id === ai.boxId) ai.close(open.id);
      else ai.branch();
      box.answerIn[1](null);
    }
  };
  leave = stop;
  at = { store, run: run.id };
  createRoot((end) => {
    dispose = end;
    const current = useStore(store), now = useNow(), day = createMemo(() => dayOf(new Date(now()), current().timezone));
    createEffect(on(day, () => stop(), { defer: true }));
    createEffect(() => { if (current().stale(generation) || chat.replyOpen || trayAnswering()) stop(); });
    // Drawn anew it is gone for a moment.
    createEffect(() => {
      if (holderOf(sheetKey(run.id))) return;
      void wait(300).then(() => { if (leave === stop && !untrack(() => holderOf(sheetKey(run.id)))) stop(); });
    });
  });
  setSheetAnswer(() => turned);
}

const AGE = 5 * 60_000;
const turnedFor = new Set<string>();
// Whether the message that gave the sheet or went on with it was the last one
// sent from here, just now. Each message counts once, and none of an app that
// was opened since.
export function justAsked(store: Store, run: AiRun) {
  const last = store.captureChat.messages.at(-1), latest = threadOf(store, run.id)?.runs.at(-1);
  const goesOn = (r: AiRun) => r.status === "done" && (r.answers === run.id || !!r.blocks?.some((b) => b.type === "sheet_at" && b.run === run.id));
  const from = last?.run?.id === run.id ? run : latest && (latest.id === run.id || goesOn(latest)) ? latest : undefined;
  if (!from || turnedFor.has(from.id)) return false;
  if (Date.now() - (last?.run?.id === from.id ? last.sent.getTime() : Date.parse(from.created_at)) >= AGE) return false;
  if (last?.run?.id !== from.id && !store.ai.sentHere(from)) return false;
  turnedFor.add(from.id);
  return true;
}

type Send = typeof sendAnswer;

// Sends the box's words, as a reply in the card over it or under the entry.
const say: Send = async (store, to, text, started, sentId) => {
  const { ai } = store, { generation } = store, thread = threadOf(store, to.id);
  if (!thread) return sendAnswer(store, to, text, started, sentId).catch((e) => { throw errorText(e) === "not found" ? new Error(GONE) : e; });
  if (store.offline) throw new Error("You're offline.");
  const sent = await ai.ask(text, { ...screenContext("today"), answers: to.id, sent_id: sentId! }, thread.id, new Set(["selection"]));
  if (!sent) {
    const why = thread.error;
    // The box says it.
    thread.error = null;
    store.changed();
    throw new Error(why ?? UNREAD);
  }
  const mine = () => thread.runs.find((r) => r.sent_id === sentId);
  while (!mine() && thread.queued.some((q) => q.sent.context.sent_id === sentId) && !store.stale(generation)) await wait(300);
  const run = mine();
  if (run) started?.(run);
  // The card shows how it ended, with Try again.
  return { ...run, status: "done" } as AiRun;
};

// A thing ------------------------------------------------------------------------

// What was typed about the thing `id` of the sheet of `run`, if anything was.
export function askedOf(store: Store, run: AiRun, id: string): ReplyDraft | undefined {
  return store.captureChat.replies.find((d) => d.to.id === run.id && d.to.part === id);
}
export const draftFor = (store: Store, run: AiRun, id: string, text: string) => draftOf(store, { id: run.id, conversation_id: run.conversation_id, text, part: id });

const stopped = new Set<string>();
const STOPPED = "Stopped";

// Asks about the thing. The answer comes with the sheet.
export async function askThing(store: Store, draft: ReplyDraft, text: string) {
  const { generation } = store, { id } = draft.to;
  const sending = sendReply(store, draft, text, (_, to, words, started, sentId) => inTurn(store, to.conversation_id, () => sendThing(store, to, words, started, sentId)));
  store.changed();
  await sending;
  if (store.stale(generation)) return;
  await refetch(store, id);
  store.changed();
}

const sendThing: Send = async (store, to, text, started, sentId) => {
  const { generation, captureChat: chat } = store;
  const halt = () => { if (stopped.delete(sentId!)) throw new Error(STOPPED); };
  halt();
  // The day's entries go to the AI by the member's permission where notes are
  // encrypted, and so do the words about what came of one.
  const agreed = threadOf(store, to.id) ? {} : await chat.mayRun(true);
  if (!agreed) throw new Error(chat.consent ? "This is encrypted, so the AI didn't read it. Choose Allow in Today, then send it again." : UNREAD);
  const { part } = to as { part: string };
  const context = { answers: to.id, thing: part, sent_id: sentId!, timezone: store.pref("timezone") || Intl.DateTimeFormat().resolvedOptions().timeZone, ...agreed };
  let run: AiRun | null = null;
  while (!run) {
    halt();
    try {
      run = await store.aiRun(text, context, to.conversation_id);
    } catch (e) {
      if (!(e instanceof ApiError) || store.stale(generation)) throw e;
      if (e.status === 404) throw new Error(GONE);
      // An answer in the conversation is still being written.
      const busy = e.status === 409 && (await store.api.aiConversation(to.conversation_id)).find((r) => r.status === "running");
      if (busy) await chat.endedRun(busy.id, generation);
      else if (!e.unreachable || !(run = await chat.sentRun(to, sentId!).catch(() => null))) throw e;
    }
  }
  started?.(run);
  if (stopped.delete(sentId!)) await store.api.cancelAiRun(run.id);
  const ended = await chat.endedRun(run.id, generation);
  return ended?.status === "cancelled" ? { ...ended, status: "failed", error: STOPPED } : ended ?? { ...run, status: "failed", error: GONE };
};

// Ends the answer that is being written. The words come back to the field.
export async function stopAsking(store: Store, draft: ReplyDraft) {
  const sent = draft.sent[0];
  if (!sent) return;
  if (sent.run) await store.api.cancelAiRun(sent.run);
  else stopped.add(sent.id);
}
