import { createSignal } from "solid-js";

// The app's place in the session history, so Back and Forward know when the
// next step would leave the app (the web build's sign-in is another page).
// Each app entry's history.state carries `aqPos`; `start` is the first entry
// of this visit, `top` the newest one Forward can reach. Both live in
// sessionStorage, so a reload keeps them.
const KEY = "aquamarine.history";

const posOf = (state: unknown) => {
  const pos = (state as { aqPos?: unknown } | null)?.aqPos;
  return typeof pos === "number" ? pos : null;
};

const [pos, setPos] = createSignal(0);
const [start, setStart] = createSignal(0);
const [top, setTop] = createSignal(0);

function save() {
  try { sessionStorage.setItem(KEY, `${start()} ${top()}`); } catch { /* storage unavailable */ }
}

// Gives the current entry its place. A new entry drops what Forward reached.
// The browser's own Back can go past `start`; a screen opened from there
// replaces the entries after it, so Back starts again from that screen.
function mark(next: number, isNew = true) {
  if (isNew && pos() < start()) setStart(pos());
  history.replaceState({ ...(history.state ?? {}), aqPos: next }, "");
  setPos(next);
  if (isNew) { setTop(next); save(); }
}

// An entry without a place is one the app did not push itself, such as a
// followed link; one with a place is a step back or forward.
function arrived() {
  const known = posOf(history.state);
  if (known === null) mark(pos() + 1);
  else setPos(known);
}

let watching = false;
// Called as the app's screens start. Again after a sign-in, Back stops there.
export function watchHistory() {
  if (watching) return restartHistory();
  watching = true;
  let saved: number[] = [];
  try { saved = (sessionStorage.getItem(KEY) ?? "").split(" ").map(Number).filter(Number.isFinite); } catch { /* storage unavailable */ }
  const [first, last] = saved.length === 2 ? saved : [];
  const known = posOf(history.state);
  if (known === null) {
    // A new visit in this tab starts after the last one's entries.
    mark((last ?? -1) + 1);
    restartHistory();
  } else {
    setPos(known);
    setStart(first ?? known);
    setTop(Math.max(last ?? known, known));
  }
  addEventListener("popstate", arrived);
  addEventListener("hashchange", arrived);
  // A changed address keeps the entry's place. Wrapped here so code that
  // loads at startup can call replaceState without importing this module.
  // Other state the entry held (an extension's step) belonged to the old
  // address.
  const replace = history.replaceState.bind(history);
  history.replaceState = (state: unknown, unused: string, url?: string | URL | null) =>
    replace({ ...(state as object | null), aqPos: posOf(state) ?? posOf(history.state) }, unused, url);
}

// Back stops here from now on: after a sign-out or a workspace switch.
export function restartHistory() {
  setStart(pos());
  save();
}

// Goes to `route` and gives the new entry its place at once: the hash can
// change again before the hashchange event arrives. The same hash adds no
// entry and keeps its place.
export function pushRoute(route: string) {
  location.hash = `#/${route}`;
  if (posOf(history.state) === null) mark(pos() + 1);
}

// Goes to `route` in place of the current entry, keeping its place. The path is
// needed: the web page's <base href="/client/"> would send a bare "#/route" to
// another page.
export function replaceHash(route: string) {
  location.replace(`${location.pathname}${location.search}#/${route}`);
  if (posOf(history.state) === null) mark(pos(), false);
}

export const canGoBack = () => pos() > start();
export const canGoForward = () => pos() < top();
