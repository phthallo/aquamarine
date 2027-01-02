// What the cards in Needs you go by. Apart from `needs.ts`, which imports
// `task_agents.ts` and loads `asks_here.ts`, as those need it too.
import type { Store } from "./store";
import type { ChannelNeed, RemoteQuestion } from "./needs";
import type { AiAction, FollowUp, MomentCard, StuckTask } from "./types";
import { shiftDay } from "./recurrence";
import { dayOf } from "./zone";
import { askKey } from "./ask_later";

// The run whose card shows this held change; null when its set stands alone.
export function mergedInto(action: AiAction): string | null {
  return action.review?.held && action.review.kind === "merged" ? action.review.merged_into : null;
}

export const setKey = (action: AiAction) => mergedInto(action) ?? action.run_id ?? action.burst_id ?? action.id;

// Whether Needs you asks about a waiting change today. A tuning proposal, and
// a change to another service, has no note to show in, so it always asks.
export const asksInNeeds = (store: Store, a: AiAction) =>
  (!a.suggest_only || a.tool === "workflows_tune" || a.remote) && (!a.review?.held || !!mergedInto(a)) && awake(store, `changes:${setKey(a)}`);

// The keys of this device's own suggestions in `laterDismissed`, which wait
// the same way so that each dismiss has its Undo.
export const laterKey = {
  found: (f: { key: string }) => `found:${f.key}`,
  file: (f: { key: string }) => `file:${f.key}`,
  question: (id: string) => `question:${id}`,
  ask: (a: Parameters<typeof askKey>[0]) => `ask:${askKey(a)}`,
  offer: (o: { extensionId: string; id: string }) => `offer:${o.extensionId}:${o.id}`,
  start: (w: { id: string }) => `start:${w.id}`
};

// One key for each card, which its row and Tomorrow go by. Those that the
// server knows are a kind and an id.
export const cardKey = {
  ...laterKey,
  changes: ([first]: AiAction[]) => `changes:${first.reply ? first.id : setKey(first)}`,
  stuck: (s: StuckTask) => `stuck:${s.task_id}`,
  followUp: (f: FollowUp) => `follow_up:${f.id}`,
  browser: (b: { id: string }) => `browser:${b.id}`,
  channel: (n: ChannelNeed) => `${n.plans ? "plans" : "check"}:${n.id}`,
  access: (n: { id: string }) => `access:${n.id}`,
  sheet: (s: { id: string }) => `sheet:${s.id}`
};

// The key Tomorrow is stored under. A suggestion's own key has its title,
// which stays on this device.
function snoozeKey(key: string) {
  if (!key.startsWith("ask:")) return key;
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193);
  return `ask:${(h >>> 0).toString(16).padStart(8, "0")}`;
}

export function todayOf(store: Store) {
  return store.today?.date || dayOf(new Date(), store.timezone);
}

// Personal asks about the member by itself. A tracker asks as its member set it to.
export const asksItself = (o: { extensionId: string }) => o.extensionId === "personal";

export const asMoment = (id: string, at: string, moment: MomentCard): RemoteQuestion =>
  ({ id, at, workflow_name: "Aquamarine", question: { text: moment.title, options: [] }, conversation_id: "", moment });

// Whether the card has not been put off to a later day.
export const awake = (store: Store, key: string) => !((store.snoozed[snoozeKey(key)] ?? "") > todayOf(store));
export const putOff = (store: Store, key: string) => store.snooze(snoozeKey(key), shiftDay(todayOf(store), 1));
export const takeBack = (store: Store, key: string) => store.snooze(snoozeKey(key), null);
