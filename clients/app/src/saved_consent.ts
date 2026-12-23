// The person's answer to the server opening the links they save, asked for
// where notes are encrypted. It is apart from the AI's (suggest_setting.ts),
// so it works with AI off and turns no AI on.
import type { Store } from "./store";
import { personKey } from "./suggest_setting";

const KEY = "aquamarine.saved-links";
// The wording the answer was given under. Version 2 added the page's picture;
// an answer to an older one is asked for again.
const TERMS = 2;
type Answer = "allowed" | "declined";

// The person and workspace a waiting link asks in.
const asking = new WeakMap<Store, string>();

// The answer kept on this device for the person and workspace, or null.
export function linksAnswer(store: Store): Answer | null {
  const person = personKey(store);
  if (!person) return null;
  try {
    const saved = JSON.parse(localStorage.getItem(`${KEY}.${person}`) ?? "null");
    return saved?.terms === TERMS ? saved.answer : null;
  } catch {
    return null;
  }
}

// Whether the question shows under the box on Today.
export const linksAsked = (store: Store) => asking.has(store) && asking.get(store) === personKey(store) && !linksAnswer(store);

export function askLinks(store: Store) {
  const person = personKey(store);
  if (!person || linksAsked(store) || linksAnswer(store)) return;
  asking.set(store, person);
  store.changed();
}

export function stopAskingLinks(store: Store) {
  if (asking.delete(store)) store.changed();
}

// "Not now" stops the question under the box; a page in Saved still asks.
export function answerLinks(store: Store, answer: Answer) {
  const person = personKey(store);
  if (!person) return;
  asking.delete(store);
  try { localStorage.setItem(`${KEY}.${person}`, JSON.stringify({ terms: TERMS, answer })); } catch { /* storage unavailable */ }
  store.changed();
}
