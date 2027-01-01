// A waiting change or question can show in several places on one screen, and
// only one of them has its buttons: the record's own row or slot, else the
// open conversation it belongs to, else its card in Needs you, else its thread,
// else its place above a channel's writing box, else an entry of the day's note
// or the history. The others link to that one. A place counts only while its
// buttons are drawn.
import { createContext, createEffect, createMemo, createSignal, on, onCleanup, useContext, type Accessor } from "solid-js";
import type { Store } from "./store";

// An extension's frame draws its rows' buttons itself, so it comes before the
// app's own rows, which can draw a link instead.
// TALK: the latest answer of a conversation that has its write box under it.
export const FRAME = 0, ROW = 1, TALK = 2, CARD = 3, PAST = 4, ABOVE = 5, LAST = 6;
export type Rank = typeof FRAME | typeof ROW | typeof TALK | typeof CARD | typeof PAST | typeof ABOVE | typeof LAST;
// `at`: the box with the buttons of a change, where a row or a bar drew them.
// `shows`: the one of `ids` that is in view, where only one is.
export interface Spot { el: Element; rank: Rank; ids: () => readonly string[]; at: (id: string) => Element | undefined; go?: ((id: string) => void) | undefined; shows?: (() => string) | undefined }

export const questionKey = (run: string) => `question:${run}`;

const spots = new Set<Spot>();
const [holders, setHolders] = createSignal<ReadonlyMap<string, Spot>>(new Map(), { equals: (a, b) => a.size === b.size && [...a].every(([id, spot]) => b.get(id) === spot) });

// Whether `el` is drawn: a box in a tile that is too small hides its cards.
export const isDrawn = (el: Element) => el.checkVisibility?.() !== false;

function look() {
  const full = document.querySelector(".workspace .leaf.full");
  // What a dialog covers can't be reached.
  const dialog = [...document.querySelectorAll("dialog[open], [role=dialog]:not([data-nonmodal])")].at(-1);
  const seen = [...spots].filter(({ el }) => el.isConnected && isDrawn(el) && !el.closest("[inert]")
    && (!full || full.contains(el) || !el.closest(".workspace")));
  const order = (s: Spot) => (dialog?.contains(s.el) ? 0 : 9) + s.rank;
  seen.sort((a, b) => order(a) - order(b) || (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  const next = new Map<string, Spot>();
  for (const spot of seen) for (const id of spot.ids()) if (!next.has(id)) next.set(id, spot);
  setHolders(next);
}

let soon = false, frame = 0;
// After the screen changed in a way that no spot's size tells.
export function placesMoved() {
  if (!soon) queueMicrotask(() => { soon = false; look(); });
  soon = true;
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(look);
}
const sizes = typeof ResizeObserver === "function" ? new ResizeObserver(placesMoved) : null;

function add(spot: Spot) {
  if (!spots.size) document.addEventListener("scroll", placesMoved, true);
  spots.add(spot);
  sizes?.observe(spot.el);
  placesMoved();
  return () => {
    spots.delete(spot);
    sizes?.unobserve(spot.el);
    if (!spots.size) document.removeEventListener("scroll", placesMoved, true);
    placesMoved();
  };
}

// The place that has the buttons of `id`, for one that isn't a spot itself.
export const holderOf = (id: string) => holders().get(id);

// The cards that Needs you on this screen leaves out, once a conversation has
// been drawn (needs_talk.ts).
export const [talkCards, setTalkCards] = createSignal((_: Store): string[] => []);

export interface Place {
  elsewhere(id: string): Spot | undefined;
  // `el` in this place has the buttons of `ids`, or a link where they are
  // elsewhere, until the answer is called.
  draws(el: Element, ids: readonly string[]): () => void;
}
const PlaceContext = createContext<Place>();
export const PlaceProvider = PlaceContext.Provider;
export const usePlaced = () => useContext(PlaceContext);

// Makes `el` a place that could have the buttons of `ids`, or without them of
// what the rows and bars in it draw. `go` shows one of them there, where
// scrolling to it is not enough.
export function createPlace(rank: Rank, el: Accessor<Element | undefined>, ids?: Accessor<readonly string[]>, go?: (id: string) => void, shows?: () => string): Place {
  const [own, setOwn] = createSignal<Spot>();
  const parts = new Map<Element, readonly string[]>();
  const drawn = () => [...parts].filter(([part]) => part.isConnected && isDrawn(part));
  const key = createMemo(() => ids?.().join(" "));
  createEffect(on([el, key], ([at, list]) => {
    if (!at || list === "") return void setOwn(undefined);
    const all = list?.split(" ");
    const spot: Spot = {
      el: at, rank, go, shows,
      ids: () => all ?? drawn().flatMap(([, of]) => of),
      // A change's own row before a bar for several.
      at: (id) => drawn().filter(([, of]) => of.includes(id)).sort((a, b) => a[1].length - b[1].length)[0]?.[0]
    };
    setOwn(spot);
    onCleanup(add(spot));
  }));
  return {
    draws(part, of) {
      parts.set(part, of);
      sizes?.observe(part);
      placesMoved();
      return () => { parts.delete(part); sizes?.unobserve(part); placesMoved(); };
    },
    elsewhere(id) {
      const holder = holders().get(id);
      // One that just went is still listed until the next look.
      return holder && spots.has(holder) && own() && holder.el !== own()!.el ? holder : undefined;
    }
  };
}

// Tells `place` that `el` has the buttons of `ids`.
export function drawsIn(place: Place | undefined, el: Accessor<Element | undefined>, ids: Accessor<readonly string[]>) {
  const key = createMemo(() => ids().join(" "));
  createEffect(on([el, key], ([at, list]) => { if (at && list && place) onCleanup(place.draws(at, list.split(" "))); }));
}

export function flash(el: Element) {
  el.classList.remove("ai-flash");
  void (el as HTMLElement).offsetWidth;
  el.classList.add("ai-flash");
  setTimeout(() => el.classList.remove("ai-flash"), 1200);
}
