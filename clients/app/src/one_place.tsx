// A waiting change or question can show in several places on one screen, and
// only one of them has its buttons: the record's own row or slot, else its
// card in Needs you, else the conversation. The others link to that one.
import { createContext, createEffect, createMemo, createSignal, For, on, onCleanup, useContext, type Accessor, type JSX } from "solid-js";
import type { AiAction } from "./types";
import { countLabel } from "./ai_session";
import { Button } from "~/ui/button";

// An extension's frame draws its rows' buttons itself, so it comes before the
// app's own rows, which can draw a link instead.
export const FRAME = 0, ROW = 1, CARD = 2, TALK = 3;
type Rank = typeof FRAME | typeof ROW | typeof CARD | typeof TALK;
interface Spot { el: Element; rank: Rank; ids: readonly string[]; go?: ((id: string) => void) | undefined }

export const questionKey = (run: string) => `question:${run}`;

const spots = new Set<Spot>();
const [holders, setHolders] = createSignal<ReadonlyMap<string, Spot>>(new Map(), { equals: (a, b) => a.size === b.size && [...a].every(([id, spot]) => b.get(id) === spot) });

// Whether `el` is drawn: a box in a tile that is too small hides its cards.
export const isDrawn = (el: Element) => el.checkVisibility?.() !== false;

function look() {
  const full = document.querySelector(".workspace .leaf.full");
  // What a dialog covers can't be reached.
  const dialog = [...document.querySelectorAll("dialog[open], [role=dialog]:not([data-nonmodal])")].at(-1);
  const seen = [...spots].filter(({ el, ids }) => ids.length && el.isConnected && isDrawn(el) && !el.closest("[inert]")
    && (!full || full.contains(el) || !el.closest(".workspace")));
  const order = (s: Spot) => (dialog?.contains(s.el) ? 0 : 4) + s.rank;
  seen.sort((a, b) => order(a) - order(b) || (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  const next = new Map<string, Spot>();
  for (const spot of seen) for (const id of spot.ids) if (!next.has(id)) next.set(id, spot);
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

export interface Place { elsewhere(id: string): Spot | undefined }
const PlaceContext = createContext<Place>();
export const PlaceProvider = PlaceContext.Provider;
export const usePlaced = () => useContext(PlaceContext);

// Makes `el` a place that could have the buttons of `ids`. `go` shows one of
// them there, where scrolling to it is not enough.
export function createPlace(rank: Rank, el: Accessor<Element | undefined>, ids: Accessor<readonly string[]>, go?: (id: string) => void): Place {
  const [own, setOwn] = createSignal<Spot>();
  const key = createMemo(() => ids().join(" "));
  createEffect(on([el, key], ([at, list]) => {
    if (!at || !list) return void setOwn(undefined);
    const spot: Spot = { el: at, rank, ids: list.split(" "), go };
    setOwn(spot);
    onCleanup(add(spot));
  }));
  return {
    elsewhere(id) {
      const holder = holders().get(id);
      // One that just went is still listed until the next look.
      return holder && spots.has(holder) && own() && holder.el !== own()!.el ? holder : undefined;
    }
  };
}

const partOf = (spot: Spot, id: string) => {
  const mark = `[data-ai-action="${id}"]`;
  return spot.el.matches(mark) ? spot.el : [...spot.el.querySelectorAll(mark)].find(isDrawn) ?? spot.el;
};

export function flash(el: Element) {
  el.classList.remove("ai-flash");
  void (el as HTMLElement).offsetWidth;
  el.classList.add("ai-flash");
  setTimeout(() => el.classList.remove("ai-flash"), 1200);
}

// `keyboard`: the focus goes along, to the first button there.
function show(spot: Spot, id: string, keyboard: boolean) {
  if (spot.go) return spot.go(id);
  const el = partOf(spot, id);
  el.scrollIntoView?.({ block: "nearest" });
  flash(el);
  if (keyboard) (el.querySelector<HTMLElement>("button:enabled") ?? (el as HTMLElement)).focus?.({ preventScroll: true });
}

// "1 task below": what shows at `spot`, and a press goes there.
function Lead(props: { spot: Spot; ids: readonly string[]; label: string }) {
  const [side, setSide] = createSignal<"above" | "below" | "beside">("below");
  let el!: HTMLElement;
  const measure = () => {
    const own = (el.closest(".ai-group") ?? el).getBoundingClientRect(), row = partOf(props.spot, props.ids[0]!).getBoundingClientRect();
    if (!own.height) return;
    setSide(row.right <= own.left || row.left >= own.right ? "beside" : row.top + row.height / 2 < own.top + own.height / 2 ? "above" : "below");
  };
  createEffect(() => {
    props.ids.join();
    let raf = requestAnimationFrame(measure);
    const again = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(measure); };
    document.addEventListener("scroll", again, true);
    const size = typeof ResizeObserver === "function" ? new ResizeObserver(again) : null;
    size?.observe(el);
    size?.observe(props.spot.el);
    onCleanup(() => { cancelAnimationFrame(raf); size?.disconnect(); document.removeEventListener("scroll", again, true); });
  });
  const text = () => (props.spot.rank === CARD ? `${props.label} in Needs you` : side() === "beside" ? `Show ${props.label.replace(/^Q/, "q")}` : `${props.label} ${side()}`);
  return <Button variant="ghost" size="sm" class="ai-to-rows" data-key="a" ref={(b: HTMLElement) => { el = b; }} onClick={(e: MouseEvent) => { e.stopPropagation(); show(props.spot, props.ids[0]!, e.detail === 0); }}>{text()}</Button>;
}

export function QuestionLead(props: { spot: Spot; run: string }) {
  return <Lead spot={props.spot} ids={[questionKey(props.run)]} label="Question" />;
}

// One link for each place that has some of `actions`.
export function Leads(props: { place: Place; actions: AiAction[] }): JSX.Element {
  const groups = createMemo(() => {
    const out = new Map<Spot, AiAction[]>();
    for (const a of props.actions) {
      const spot = props.place.elsewhere(a.id);
      if (spot) out.set(spot, [...(out.get(spot) ?? []), a]);
    }
    return out;
  });
  const listed = createMemo(() => [...groups().keys()], [], { equals: (a, b) => a.length === b.length && a.every((s, i) => s === b[i]) });
  return <For each={listed()}>{(spot) => {
    const there = createMemo((last: AiAction[]) => groups().get(spot) ?? last, []);
    return <Lead spot={spot} ids={there().map((a) => a.id)} label={countLabel(there())} />;
  }}</For>;
}
