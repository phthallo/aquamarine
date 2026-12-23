// The person's answer to the server opening the links they save, asked for
// where notes are encrypted. It is apart from the AI's (suggest_setting.ts),
// so it works with AI off and turns no AI on.
import type { Store } from "./store";

const KEY = "aquamarine.saved-links";
// The wording the answer was given under; one to an older wording is asked
// for again.
const TERMS = 1;
type Answer = "allowed" | "declined";

// The workspace a waiting link asks in.
const asking = new WeakMap<Store, string | null>();
const nameOf = (store: Store) => `${KEY}.${store.accountId ?? ""}`;

// The answer kept on this device for the workspace, or null.
export function linksAnswer(store: Store): Answer | null {
  try {
    const saved = JSON.parse(localStorage.getItem(nameOf(store)) ?? "null");
    return saved?.terms === TERMS ? saved.answer : null;
  } catch {
    return null;
  }
}

// Whether the question shows under the box on Today.
export const linksAsked = (store: Store) => asking.has(store) && asking.get(store) === store.accountId && !linksAnswer(store);

export function askLinks(store: Store) {
  if (linksAsked(store) || linksAnswer(store)) return;
  asking.set(store, store.accountId);
  store.changed();
}

export function stopAskingLinks(store: Store) {
  if (asking.delete(store)) store.changed();
}

// "Not now" stops the question under the box; a page in Saved still asks.
export function answerLinks(store: Store, answer: Answer) {
  asking.delete(store);
  try { localStorage.setItem(nameOf(store), JSON.stringify({ terms: TERMS, answer })); } catch { /* storage unavailable */ }
  store.changed();
}
