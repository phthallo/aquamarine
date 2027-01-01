// The links to the place on the screen that has a change's or a question's
// buttons (one_place.ts). Not loaded with the first screen.
import { createEffect, createMemo, createSignal, For, onCleanup, type JSX } from "solid-js";
import type { AiAction } from "./types";
import { countLabel } from "./ai_session";
import { ABOVE, CARD, flash, isDrawn, questionKey, ROW, type Place, type Spot } from "./one_place";
import { Button } from "~/ui/button";

const partOf = (spot: Spot, id: string) => {
  const mark = `[data-ai-action="${id}"]`, at = spot.at(id);
  if (at) return at.closest(mark) ?? at;
  return spot.el.matches(mark) ? spot.el : [...spot.el.querySelectorAll(mark)].find(isDrawn) ?? spot.el;
};

// `keyboard`: the focus goes along, to the first button there.
function show(spot: Spot, id: string, keyboard: boolean) {
  if (spot.go) return spot.go(id);
  const el = partOf(spot, id);
  el.scrollIntoView?.({ block: "nearest" });
  flash(el);
  if (keyboard) (el.querySelector<HTMLElement>(".ai-decide button:enabled") ?? el.querySelector<HTMLElement>(":is(button, input):enabled") ?? (el as HTMLElement)).focus?.({ preventScroll: true });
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
  const text = () => (props.spot.rank === ABOVE ? "Answer" : props.spot.rank === CARD ? `${props.label} in Needs you` : side() === "beside" ? `Show ${props.label.replace(/^[QPF]/, (first) => first.toLowerCase())}` : `${props.label} ${side()}`);
  return <Button variant="ghost" size="sm" class="ai-to-rows" data-key="a" ref={(b: HTMLElement) => { el = b; }} onClick={(e: MouseEvent) => { e.stopPropagation(); show(props.spot, props.ids[0]!, e.detail === 0); }}>{text()}</Button>;
}

export function QuestionLead(props: { spot: Spot; run: string }) {
  return <Lead spot={props.spot} ids={[questionKey(props.run)]} label="Question" />;
}

// A plan or finished work, by its key here.
export function WorkLead(props: { spot: Spot; at: string; label: string }) {
  return <Lead spot={props.spot} ids={[props.at]} label={props.label} />;
}

// One link for each place that has some of `actions`. The rows of one pane,
// such as those in the boxes of a board, are one: it goes to the first.
export function Leads(props: { place: Place; actions: AiAction[] }): JSX.Element {
  const groups = createMemo(() => {
    const out = new Map<Element, { spot: Spot; actions: AiAction[] }>();
    for (const a of props.actions) {
      const spot = props.place.elsewhere(a.id);
      if (!spot) continue;
      const key = (spot.rank === ROW && spot.el.closest(".leaf")) || spot.el;
      const group = out.get(key);
      if (group) group.actions.push(a);
      else out.set(key, { spot, actions: [a] });
    }
    return out;
  });
  const listed = createMemo(() => [...groups().keys()], [], { equals: (a, b) => a.length === b.length && a.every((s, i) => s === b[i]) });
  return <For each={listed()}>{(key) => {
    const there = createMemo((last: { spot: Spot; actions: AiAction[] }) => groups().get(key) ?? last, groups().get(key)!);
    return <Lead spot={there().spot} ids={there().actions.map((a) => a.id)} label={countLabel(there().actions)} />;
  }}</For>;
}
