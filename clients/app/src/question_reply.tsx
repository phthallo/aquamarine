// Answers to the questions the AI asked, typed in Today's box or picked in
// the question's card (screens/needs_you.tsx). Loaded with Needs you.
import { createSignal, Show, untrack, type Accessor, type Signal } from "solid-js";
import { Superseded } from "./api";
import { channelsOf, type Reply as ChannelReply } from "./channels";
import { awake, change, dropRemoteQuestion, GONE, laterDismissed, laterKey, listShown, questionsRead, quoteTitle, remoteQuestions, replyOwner, setTrayAnswering, showCard, todayTab, trayAnswering, typedReplies, waitingQuestions, type RemoteQuestion, type Saved, type Unsaved } from "./needs";
import { nextTask } from "./next_task";
import { errorText, notice, undoNote } from "./notify";
import { isDrawn } from "./one_place";
import { refusedWords } from "./screens/channel_question";
import type { TrayAnswer } from "./screens/today_tray";
import type { Store } from "./store";
import type { AiContext } from "./types";
import { stopReplying, turnAway } from "./unsent_replies";
import { Button } from "./ui/button";

// What an answer did: sent, saved with its Undo, or not saved for want of room.
export type Answered = true | Saved | Unsaved;

// Sends a member's answer to an outside agent's question in its channel. Undo
// lasts until an agent has it.
export async function answerInChannel(store: Store, q: RemoteQuestion, reply: ChannelReply, seen?: string): Promise<Saved> {
  const { id } = q;
  const { generation } = store;
  const channels = channelsOf(store);
  const known = () => untrack(() => channels.question(id)) ?? q.channel_question!;
  if (!await channels.answer(known(), reply, seen)) {
    if (store.stale(generation)) throw new Superseded();
    const why = refusedWords(store, known(), untrack(channels.notSent(id)[0])!);
    const typed = typedReplies.get(id);
    if (typed && known().state !== "waiting") typed.why = why;
    store.changed();
    throw new Error(why);
  }
  const answered = known();
  dropRemoteQuestion(id);
  return {
    text: `${"dismiss" in reply ? "Dismissed" : "Answered"} ${quoteTitle(answered.text)}`,
    // Not an answer that came after this one was undone elsewhere.
    undoes: () => { const now = channels.question(id); return !now || (now.undo && now.answer?.id === answered.answer?.id); },
    undo: () => channels.undoAnswer(answered, (now, words) => {
      if (now.state !== "waiting") return;
      const again = { ...q, channel_question: now };
      change((all) => ({ ...all, items: [...all.items.filter((i) => i.id !== id), again] }));
      const [text, type] = replyTo(store, again).words;
      if (words && !untrack(text).trim()) type(words);
    })
  };
}

// Sends an answer to where the question waits for it.
export async function answerQuestion(store: Store, q: RemoteQuestion, text: string): Promise<Answered> {
  const { id, conversation_id, question: { about, goal_id } } = q;
  if (q.channel_question) return answerInChannel(store, q, { text });
  if (q.moment) return (await import("./moments")).replyToMoment(store, q, text);
  // Saved on the record or in the member's memory: it starts no run.
  if (about) return (await import("./about_you")).answerAbout(store, id, text);
  const thread = store.ai.threads.find((t) => t.runs.some((r) => r.id === id));
  // Kept with the goal for the next daily check: it starts no run.
  if (goal_id) await store.api.answerGoal(goal_id, id, text);
  // Only the capture box acts on what its run answers, such as a workflow to
  // start.
  else if (q.capture) await store.captureChat.answer(text, q, () => turnAway(store, id));
  else if (thread) {
    if (!await store.ai.ask(text, {} as AiContext, thread.id)) throw thread.error ? new Error(thread.error) : new Superseded();
  }
  const run = !goal_id && !q.capture && !thread && await store.api.aiRun(text, {} as AiContext, conversation_id);
  dropRemoteQuestion(id);
  if (run) store.ai.track(run);
  return true;
}

export interface Reply {
  owner: string | null;
  busy: Signal<boolean>;
  words: Signal<string>;
  unsaved: Accessor<Unsaved | null>;
  // Takes the answer there was no room for, on this device or another.
  full: (unsaved: Unsaved | null | undefined) => void;
  // The question has the answer `sent`. Other words typed for it stay, with the
  // reason.
  done: (sent: string) => void;
  // The words go and the box is the note's.
  drop: () => void;
  // Why the question no longer waits, while its card stays for the words.
  gone: Accessor<string | undefined>;
  // Turns Today's box to the question.
  turn: () => void;
}

const replies = new Map<string, Reply>();

// Whether words are typed for the question `id`.
export const hasWords = (id: string) => !!replies.get(id)?.words[0]().trim();

// The reply to `q`, one for each question, so that its cards and the box have
// the same words. They are in `typedReplies` until the answer is saved.
export function replyTo(store: Store, q: RemoteQuestion): Reply {
  const { id, question: { text: title, about } } = q;
  const owner = replyOwner(store);
  const known = replies.get(id);
  if (known && known.owner === owner) {
    if (!untrack(known.busy[0])) known.full(q.question.unsaved);
    return known;
  }
  const [busy, setBusy] = createSignal(false);
  const [unsaved, setUnsaved] = createSignal<Unsaved | null>(null);
  const [refused, setRefused] = createSignal<string | null>(null);
  const [words, setWords] = createSignal("");
  const full = (now: Unsaved | null | undefined) => {
    const left = setUnsaved((was) => now ?? was);
    setWords(typedReplies.get(id)?.text ?? left?.text ?? "");
  };
  const keep = (text: string) => typedReplies.set(id, { ...typedReplies.get(id), owner, question: q, text });
  // Later than the words: the box empties just before it sends, and must not be
  // the note's by then.
  const [typed, setTyped] = createSignal(false);
  const type = ((next: string) => {
    const now = setWords(next);
    if (now.trim()) keep(now);
    nextTask(() => {
      const left = !!untrack(words).trim();
      if (!left && !untrack(busy) && typedReplies.delete(id)) store.changed();
      const first = left && !untrack(typed);
      setTyped(left);
      // The first words for a question that is gone bring its card back.
      if (first && untrack(gone)) store.changed();
    });
    return now;
  }) as Signal<string>[1];
  // Not while an answer is sent: the list can be without its question before
  // the server's answer comes.
  const gone = () => {
    if (busy()) return undefined;
    const listed = remoteQuestions(store).find((r) => r.id === id);
    if (listed || waitingQuestions(store).some((r) => r.id === id)) return listed?.gone;
    // The list has no question that a conversation here holds, and none at all
    // before it is read, as after a switch of workspace.
    const known = questionsRead(store) || store.ai.threads.some((t) => t.runs.some((r) => r.id === id));
    return known ? GONE : undefined;
  };
  const shared = about?.shared ? "Everyone here can read your answer." : "";
  const answering = () => trayAnswering()?.id === id;
  const done = (sent: string) => {
    const left = untrack(words);
    if (!left.trim() || left.trim() === sent) return drop();
    keep(left);
    store.changed();
  };
  const drop = () => {
    replies.delete(id);
    typedReplies.delete(id);
    setWords("");
    setTyped(false);
    if (untrack(answering)) setTrayAnswering(null);
  };
  // The channel knows why an answer wasn't sent, also one that the card sent.
  const notSent = () => {
    const channels = q.channel_question && channelsOf(store);
    if (!channels) return refused();
    const now = channels.notSent(id)[0]();
    return now && "text" in now.reply ? `Not sent: ${refusedWords(store, channels.question(id) ?? q.channel_question!, now)}` : null;
  };
  const box: TrayAnswer = {
    get question() { return <>{title}<Show when={shared}><br />{shared}</Show></>; },
    label: `Reply: ${title} ${shared}`.trim(),
    placeholder: `Reply to ${q.workflow_name ?? "AI"}`,
    text: [words, type],
    error: () => gone() ?? notSent() ?? (unsaved() && <>Not saved. {unsaved()!.why}<Show when={unsaved()!.page}>{(page) => <>{" "}<Button variant="link" size="sm" class="h-auto p-0" onClick={() => { location.hash = `#/page/${page()}`; }}>Open it</Button></>}</Show></>),
    async send(text) {
      if (busy() || gone()) return false;
      const { generation } = store;
      const list = listShown();
      const said = list?.decided(laterKey.question(id));
      setBusy(true);
      setRefused(null);
      // The box is empty while they are sent.
      keep(text);
      try {
        const made = await answerQuestion(store, q, text.trim());
        if (made !== true && "why" in made) { setUnsaved(made); return false; }
        done("");
        if (store.stale(generation)) return true;
        // The full list hides the box, which had the focus.
        const at = document.activeElement;
        if (at instanceof HTMLElement && !isDrawn(at)) at.blur();
        if (said && list!.shown()) made === true ? said(`Answered ${quoteTitle(title)}`) : said(made.text, made.undo, made.undoes);
        else if (made !== true) undoNote(made.text, made.undo);
        return true;
      } catch (e) {
        if (e instanceof Superseded || store.stale(generation)) return false;
        const why = `Not sent: ${errorText(e)}`;
        setRefused(why);
        const trays = [...document.querySelectorAll(".today-timeline > .today-tray")].some(isDrawn);
        if (!answering() || !trays) notice({ kind: "failed", text: why, action: { label: "Open reply", run: () => { if (store.stale(generation)) return; if (todayTab() === "needs") return showCard(laterKey.question(id)); turn(); if (!trays) location.hash = "#/today"; } } });
        return false;
      } finally { setBusy(false); }
    },
    cancel: () => setTrayAnswering(null)
  };
  const turn = () => {
    setTyped(!!untrack(words).trim());
    if (store.captureChat.replyOpen) stopReplying(store);
    // Once the box is the note's, only another Reply turns it back: a note may
    // be typed in it by then.
    let ended = false;
    const answer = (now: Store) => {
      if (replyOwner(now) !== owner || ended) return null;
      const key = laterKey.question(id);
      if (busy() || waitingQuestions(now).some((r) => r.id === id)) return box;
      // While the box has the focus the next letter would go into the note.
      const held = !!document.activeElement?.closest(".today-tray");
      if (!laterDismissed().has(key) && (held || (typed() && awake(now, key)))) return box;
      ended = true;
      nextTask(() => { if (untrack(trayAnswering)?.answer === answer) setTrayAnswering(null); });
      return null;
    };
    setTrayAnswering({ extensionId: "", id, answer });
  };
  const reply: Reply = {
    owner, busy: [busy, setBusy], words: [words, type], unsaved, full, done, drop, gone, turn
  };
  full(q.question.unsaved);
  replies.set(id, reply);
  return reply;
}
