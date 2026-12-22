// The first reads of Today's cards, sent as the app starts on Today, together
// with the first sync. The cards' code loads meanwhile and takes the answers.
import type { Store } from "./store";

type Answers = Map<string, Promise<unknown>>;
const asked = new WeakMap<Store, { generation: number; answers: Answers }>();

export function askEarly(store: Store, reads: Record<string, Record<string, string>>) {
  const answers: Answers = new Map();
  for (const [path, query] of Object.entries(reads)) {
    const answer = store.api.get(path, query);
    // The card that takes it handles the failure.
    answer.catch(() => {});
    answers.set(path, answer);
  }
  asked.set(store, { generation: store.generation, answers });
}

// Each answer is taken once: later reads ask again.
export function takeEarly<T>(store: Store, path: string): Promise<T> | undefined {
  const early = asked.get(store);
  if (!early || store.stale(early.generation)) return undefined;
  const answer = early.answers.get(path) as Promise<T> | undefined;
  early.answers.delete(path);
  return answer;
}
