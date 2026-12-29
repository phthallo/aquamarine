// What a card's row in Needs you says: its title, who asks, and one plain
// reason. A reason states what the data says, so only a run or a person that
// can't go on without the answer "is waiting".
import type { Store } from "./store";
import type { AiAction } from "./types";
import { askText } from "./browser_task";
import { oldInstruction } from "./screens/ai_args";
import { hostFor } from "./extensions/hosts";
import { eventTimes, timePassed } from "./event_times";
import { pageOf } from "./filing";
import { fmtDay, noteTitle } from "./format";
import { conversationOf, titleOf } from "./reply_send";
import { followUps, stuckTasks } from "./task_agents";
import { dayOf } from "./zone";
import {
  answersMessage, asksToAnswer, browserNeeds, cardKey, heldSets, laterKey, openQuestions, ownerOf, PEOPLE, proposalSets, remoteQuestions, todayOf, workflowsToStart,
  type RemoteQuestion
} from "./needs";
import { burstTitle, isTalk, setTitle } from "./needs_titles";

export type Mark = "ai" | "workflow" | "agent" | "client" | "browser" | "message" | "booking" | "extension" | "journal" | "note" | "people";
export interface NeedRow { title: string; why: string; mark: Mark }

export const noteName = (store: Store, id: string) => {
  const page = pageOf(store, id);
  return page ? noteTitle(page) : "a note";
};

// Who gets the answer to a question.
export const askerOf = (q: Pick<RemoteQuestion, "workflow_name">) => q.workflow_name ?? "AI";

export function setLabel(store: Store, set: AiAction[]): string {
  const [first] = set;
  if (first.reply) return titleOf(first, conversationOf(first.id)?.thread);
  if (first.burst_id) return burstTitle(set);
  const asked = oldInstruction(first);
  if (asked) return `Still true? ${asked}`;
  return set.length > 1 && set.every(isTalk) ? `Add ${set.length} talks` : setTitle(store, set);
}

function markOf(action: AiAction): Mark {
  if (action.booking) return "booking";
  if (action.reply) return "message";
  const owner = ownerOf(action);
  return owner ? (owner.workflow ? "workflow" : "agent") : action.client ? "client" : "ai";
}

function fromOf(action: AiAction): string {
  const name = ownerOf(action)?.name ?? action.client;
  if (name) return `From ${name}`;
  if (action.memory) return action.memory.note ? `From ${action.memory.note.title}` : "From your notes";
  return action.run_id ? "From your AI conversation" : "From AI";
}

function setWhy(store: Store, action: AiAction): string {
  const day = (at: Date) => fmtDay(dayOf(at, store.timezone), todayOf(store));
  if (action.booking) {
    const { start, end } = eventTimes(store, action);
    if (timePassed(store, action, Date.now())) return "This time has passed";
    if (!start) return action.booking;
    // Its end, as `timePassed` goes by.
    const by = new Date(Math.max(start.getTime(), end?.getTime() ?? 0));
    const on = day(by), at = store.clock(by.toISOString());
    return `Answer by ${on === "today" ? at : `${on} at ${at}`}`;
  }
  // The service is asked who it goes to as the card or its row first shows.
  const thread = action.reply && conversationOf(action.id)?.thread;
  const to = thread && (thread.person ?? (thread.channel && `#${thread.channel}`));
  if (!to) return fromOf(action);
  return answersMessage(action) && thread.person && thread.messages.at(-1)?.mine === false ? `${thread.person} is waiting for a reply` : `Message to ${to}`;
}

// The rows of every card that waits, by its key, and of the sets that the
// Reviewer held back.
export function needRows(store: Store): Map<string, NeedRow> {
  const rows = new Map<string, NeedRow>();
  const today = todayOf(store);
  const dayAt = (at: string) => fmtDay(dayOf(new Date(at), store.timezone), today);
  const host = hostFor(store);
  for (const set of proposalSets(store)) rows.set(cardKey.changes(set), { title: setLabel(store, set), why: setWhy(store, set[0]), mark: markOf(set[0]) });
  for (const set of heldSets(store)) rows.set(heldKey(set), { title: setLabel(store, set), why: `Held back from ${ownerOf(set[0])?.name ?? "AI"}`, mark: markOf(set[0]) });
  for (const run of openQuestions(store)) rows.set(laterKey.question(run.id), { title: run.question!.text, why: "AI is waiting", mark: "ai" });
  for (const q of remoteQuestions(store)) {
    // No run goes on with the answer to one about the member or a goal, or
    // with one that is gone.
    const waits = !q.question.about && !q.question.goal_id && !q.gone;
    rows.set(laterKey.question(q.id), { title: q.question.text, why: waits ? `${askerOf(q)} is waiting` : `From ${askerOf(q)}`, mark: q.workflow_name ? "workflow" : "ai" });
  }
  for (const b of browserNeeds(store)) rows.set(cardKey.browser(b), { title: b.browser.title || askText(b.browser.waiting[0]!), why: "Your browser task is waiting", mark: "browser" });
  for (const f of followUps(store)) {
    const paused = store.tasks.get(f.task_id)?.paused_at;
    rows.set(cardKey.followUp(f), { title: f.title || "Untitled", why: f.person && paused ? `No reply from ${f.person} since ${dayAt(paused)}` : `From ${f.agent?.name ?? "AI"}`, mark: "agent" });
  }
  for (const s of stuckTasks(store)) {
    const why = s.due_on ? `${s.due_on < today ? "Overdue since" : "Due"} ${fmtDay(s.due_on, today)}` : s.reason === "moved" ? `Moved ${s.moves} times` : `Stuck since ${dayAt(s.flagged_at)}`;
    rows.set(cardKey.stuck(s), { title: s.title || "Untitled", why, mark: "agent" });
  }
  for (const w of workflowsToStart(store)) rows.set(laterKey.start(w), { title: `Run ${w.workflow_name}`, why: `Asked ${dayAt(w.at)}`, mark: "workflow" });
  for (const o of host?.trayRows(today) ?? []) rows.set(laterKey.offer(o), { title: o.text, why: `From ${o.extensionName}`, mark: "extension" });
  const people = host?.peopleProposals(today) ?? [];
  if (people.length) rows.set(PEOPLE, { title: "Add to People", why: people[0].question ? `From “${people[0].question}”` : "From your answer", mark: "people" });
  const chat = store.captureChat;
  for (const f of chat.found) rows.set(laterKey.found(f), { title: f.title, why: "From your journal", mark: "journal" });
  for (const f of chat.toFile) rows.set(laterKey.file(f), { title: `File “${f.block.title}”`, why: "From your journal", mark: "journal" });
  for (const a of asksToAnswer(store)) rows.set(laterKey.ask(a), { title: a.label, why: `From ${noteName(store, a.pageId)}`, mark: "note" });
  return rows;
}

export const heldKey = (set: AiAction[]) => `held:${cardKey.changes(set)}`;
