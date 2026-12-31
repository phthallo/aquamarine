// Needs you beside an open conversation. Loaded with the first answer, not with
// the first screen.
import type { Store } from "./store";
import type { AiRun } from "./types";
import { cardKey, change, laterDismissed, laterKey, openQuestions, proposalSets, refreshNeeds } from "./needs";
import { CARD, holderOf, questionKey, setTalkCards, TALK } from "./one_place";

// Whether an open conversation has the buttons of `ids`, but for those that
// rows have, so that their card would have none.
const inTalk = (ids: string[]) => {
  const ranks = ids.map((id) => holderOf(id)?.rank ?? CARD);
  return ranks.includes(TALK) && ranks.every((rank) => rank < CARD);
};

setTalkCards(() => (store: Store) => {
  const hidden = laterDismissed();
  return [
    ...proposalSets(store).filter((set) => inTalk(set.map((a) => a.id))).map(cardKey.changes),
    ...openQuestions(store).filter((run) => inTalk([questionKey(run.id)])).map((run) => laterKey.question(run.id))
  ].filter((key) => !hidden.has(key));
});

// The question of a conversation that was closed or replaced shows in Needs
// you at once, also offline. A thread of this device showed it until now.
export function keepQuestion(store: Store, run: AiRun) {
  if (!run.question || run.question.dismissed || store.ai.threads.some((t) => t.runs.some((r) => r.id === run.id))) return;
  const { generation } = store;
  const item = { id: run.id, at: run.created_at, workflow_name: null, question: run.question, conversation_id: run.conversation_id };
  change((all) => (store.stale(all.generation)
    ? { generation, items: [item], channels: [], access: [], paused: [], capped: [], browser: [], toStart: [], leftOff: [] }
    : { ...all, items: [item, ...all.items.filter((q) => q.id !== run.id)] }));
  void refreshNeeds(store);
}
