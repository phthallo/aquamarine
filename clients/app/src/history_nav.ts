import { createSignal } from "solid-js";
import { screenUrl } from "./app_links";

// The app's place in the session history, so Back and Forward know when the
// next step would leave the app (the web build's sign-in is another page).
// Each app entry's history.state carries `aqPos`; `start` is the first entry
// of this visit, `top` the newest one Forward can reach. Both live in
// sessionStorage, so a reload keeps them, as does `base`, the place of the
// entry that layBase puts under the first screen.
const KEY = "aquamarine.history";

const posOf = (state: unknown) => {
  const pos = (state as { aqPos?: unknown } | null)?.aqPos;
  return typeof pos === "number" ? pos : null;
};

const [pos, setPos] = createSignal(0);
const [start, setStart] = createSignal(0);
const [top, setTop] = createSignal(0);
let base = NaN;

// What is open on top of the screen (ui/history-buttons.tsx). `close` closes
// it, or asks, and calls `go` when nothing holds the step.
export interface Layers { open(): boolean; close(steps: number, go: () => void): void }
let layers: Layers | undefined;
// The browser moves before the page can act. With a layer open the page goes
// forward again at once and only then closes the layer. Meanwhile `at` is the
// entry the browser is on, `pos` the one on screen, `held` the steps taken
// back, and `passed` the address nobody must see.
let at = 0;
let held = 0;
let passed: string | null = null;
// The app asked for the next step itself, after its own look at the layers.
let own = false;

function save() {
  try { sessionStorage.setItem(KEY, `${start()} ${top()} ${base}`); } catch { /* storage unavailable */ }
}

// Gives the current entry its place. A new entry drops what Forward reached.
// The browser's own Back can go past `start`; a screen opened from there
// replaces the entries after it, so Back starts again from that screen.
function mark(next: number, isNew = true) {
  if (isNew && at < start()) setStart(at);
  history.replaceState({ ...(history.state ?? {}), aqPos: next }, "");
  setPos(at = next);
  held = 0;
  passed = null;
  if (isNew) { setTop(next); save(); }
}

const onBase = () => !!(history.state as { aqBase?: boolean } | null)?.aqBase && at < start();

// The entry before the first screen is another page, and the browser leaves
// for that without asking. So the first press of a visit puts an entry with
// the same address under the first screen: Back with a layer open then stays
// in the app, and without one goes on to the page before. Not sooner:
// browsers skip entries that a page adds before anyone has pressed anything.
function layBase() {
  if (!layers || held) return;
  if (onBase()) return history.go(1);
  if (base < start() || at !== start() || at !== top()) return;
  const state = history.state;
  base = at - 1;
  history.replaceState({ ...state, aqPos: base, aqBase: true }, "");
  history.pushState(state, "");
  save();
}

// An entry without a place is one the app did not push itself, such as a
// followed link; one with a place is a step back or forward. popstate and
// hashchange both lead here, and the second finds nothing new.
function arrived() {
  const known = posOf(history.state);
  if (known === null) return mark(at + 1);
  if (known === at) return;
  const mine = own;
  own = false;
  const steps = pos() - known;
  at = known;
  if (held) {
    if (steps) return history.go(steps);
    const back = held;
    held = 0;
    return layers!.close(back, () => { own = true; history.go(-back); });
  }
  if (steps > 0 && !mine && layers?.open()) {
    held = steps;
    passed = location.href;
    return history.go(steps);
  }
  setPos(known);
  passed = null;
  if (!onBase()) return;
  // One step back leaves the app. Several were to the first screen.
  if (steps === 1) passed = location.href;
  history.go(steps === 1 ? -1 : 1);
}

// The screen listens for this event, and must not draw an address that was
// only passed. The shell calls this before its own listeners.
export function hashChanged(e: HashChangeEvent) {
  arrived();
  if (passed === null || (e.newURL !== passed && e.oldURL !== passed)) return;
  e.stopImmediatePropagation();
  // With no page before the app, it stays on this entry.
  if (onBase()) history.replaceState(history.state, "", e.oldURL);
}

let watching = false;
// Called as the app's screens start. Again after a sign-in, Back stops there.
export function watchHistory(over?: Layers) {
  layers = over;
  if (watching) return restartHistory();
  watching = true;
  let saved: number[] = [];
  try { saved = (sessionStorage.getItem(KEY) ?? "").split(" ").map(Number).filter(Number.isFinite); } catch { /* storage unavailable */ }
  const [first, last] = saved.length >= 2 ? saved : [];
  const known = posOf(history.state);
  if (known === null) {
    // A new visit in this tab starts after the last one's entries.
    mark((last ?? -1) + 1);
    restartHistory();
  } else {
    setPos(at = known);
    base = saved[2] ?? NaN;
    setStart(first ?? known);
    setTop(Math.max(last ?? known, known));
  }
  addEventListener("popstate", arrived);
  addEventListener("hashchange", hashChanged);
  addEventListener("pointerup", layBase, true);
  addEventListener("keydown", layBase, true);
  const back = history.back.bind(history);
  history.back = () => { own = true; back(); };
  // A changed address keeps the entry's place. Wrapped here so code that
  // loads at startup can call replaceState without importing this module.
  // Other state the entry held (an extension's step) belonged to the old
  // address.
  const replace = history.replaceState.bind(history);
  history.replaceState = (state: unknown, unused: string, url?: string | URL | null) =>
    replace({ ...(state as object | null), aqPos: posOf(state) ?? posOf(history.state) }, unused, url);
  // Forward from the page before the app comes in at the base.
  const enter = () => { if (onBase()) history.go(1); };
  addEventListener("pageshow", (e) => { if (e.persisted) enter(); });
  enter();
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
  layBase();
  location.hash = `#/${route}`;
  if (posOf(history.state) === null) mark(at + 1);
}

// Goes to `route` in place of the current entry, keeping its place.
export function replaceHash(route: string) {
  location.replace(screenUrl(route));
  if (posOf(history.state) === null) mark(pos(), false);
}

export const canGoBack = () => pos() > start();
export const canGoForward = () => pos() < top();
