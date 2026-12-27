// Answers to the questions the AI asked, typed in Today's box or in the
// question's card (screens/needs_you.tsx). Loaded with Needs you.
import { createSignal, Show, untrack, type Accessor, type Signal } from "solid-js";
import { Superseded } from "./api";
import { awake, dropRemoteQuestion, GONE, laterDismissed, laterKey, questionsRead, remoteQuestions, replyOwner, setTrayAnswering, trayAnswering, typedReplies, waitingQuestions, type RemoteQuestion, type Saved, type Unsaved } from "./needs";
import { nextTask } from "./next_task";
import { errorText, notice, undoNote } from "./notify";
import { isDrawn } from "./one_place";
import type { TrayAnswer } from "./screens/today_tray";
import type { Store } from "./store";
import type { AiContext } from "./types";
import { stopReplying, turnAway } from "./unsent_replies";
import { Button } from "./ui/button";

// What an answer did: sent, saved with its Undo, or not saved for want of room.
export type Answered = true | Saved | Unsaved;

// Sends an answer to where the question waits for it.
export async function answerQuestion(store: Store, q: RemoteQuestion, text: string): Promise<Answered> {
  const { id, conversation_id, question: { about, goal_id } } = q;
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

// A Needs you on screen. `answered` is asked for before the answer is sent,
// and called once it is, when another card may show.
interface List { root: () => HTMLElement; shown: () => boolean; answered: (q: RemoteQuestion) => (done: true | Saved) => void }
export const lists = new Set<List>();
const listShown = () => [...lists].find((l) => l.shown());

const trayOf = (el: Element) => el.closest(".today-timeline")?.querySelector<HTMLElement>(":scope > .today-tray");
// Whether the card `el` has Today's box beside or under it. The full list
// hides the box until it answers.
export const hasBox = (el: Element) => { const tray = trayOf(el); return !!tray && (tray.hidden || isDrawn(tray)); };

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
  // Turns the box beside the card `from` to the question. False where none
  // can be shown.
  open: (from: Element) => boolean;
}

const replies = new Map<string, Reply>();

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
  const box: TrayAnswer = {
    get question() { return <>{title}<Show when={shared}><br />{shared}</Show></>; },
    label: `Reply: ${title} ${shared}`.trim(),
    placeholder: "Reply",
    text: [words, type],
    error: () => gone() ?? refused() ?? (unsaved() && <>Not saved. {unsaved()!.why}<Show when={unsaved()!.page}>{(page) => <>{" "}<Button variant="link" size="sm" class="h-auto p-0" onClick={() => { location.hash = `#/page/${page()}`; }}>Open it</Button></>}</Show></>),
    async send(text) {
      if (busy() || gone()) return false;
      const { generation } = store;
      const list = listShown();
      const said = list?.answered(q);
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
        if (said && list!.shown()) said(made);
        else if (made !== true) undoNote(made.text, made.undo);
        return true;
      } catch (e) {
        if (e instanceof Superseded || store.stale(generation)) return false;
        const why = `Not sent: ${errorText(e)}`;
        setRefused(why);
        const trays = [...document.querySelectorAll(".today-timeline > .today-tray")].some(isDrawn);
        if (!answering() || !trays) notice({ kind: "failed", text: why, action: { label: "Open reply", run: () => { if (store.stale(generation)) return; turn(); if (!trays) location.hash = "#/today"; } } });
        return false;
      } finally { setBusy(false); }
    },
    cancel() {
      setTrayAnswering(null);
      const card = listShown()?.root().querySelector<HTMLElement>(`[data-question="${id}"]`);
      const tray = card && trayOf(card);
      if (tray && !isDrawn(tray)) card.querySelector<HTMLElement>("[data-key='e']")?.focus();
    }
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
    owner, busy: [busy, setBusy], words: [words, type], unsaved, full, done, drop,
    open(from) {
      const tray = trayOf(from);
      if (!tray) return false;
      turn();
      if (!isDrawn(tray)) { setTrayAnswering(null); return false; }
      tray.querySelector("textarea")?.focus();
      return true;
    }
  };
  full(q.question.unsaved);
  replies.set(id, reply);
  return reply;
}
