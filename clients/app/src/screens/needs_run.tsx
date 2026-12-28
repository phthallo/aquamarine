// The ten-minute run in Needs you: the cards that waited when it started, one
// at a time, in the tab in place of its list.
import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, type Accessor, type JSX } from "solid-js";
import { Clock, X } from "lucide-solid";
import type { Store } from "../store";
import { addDays } from "../calendar";
import { instant } from "../zone";
import { eventTimes } from "../event_times";
import { onlyHere } from "../ask_later";
import { cardKey, laterKey, openQuestions, proposalSets, remoteQuestions, todayOf, workflowsToStart } from "../needs";
import { PAST } from "../ai_session";
import { MOVED_MS } from "../views/task_day";
import { flowOf } from "../reply_send";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";

const MINUTE = 60_000;
const LENGTH = 10 * MINUTE;
// `QUESTION_DAYS` in routes/needs.rs.
const KEPT_DAYS = 7;

export type Run = ReturnType<typeof createRun>;

// `waiting`: the keys of the cards that wait now, in the page's order.
export function createRun(waiting: Accessor<string[]>) {
  const [run, setRun] = createSignal<{ order: string[]; until: number } | null>(null);
  const [skipped, setSkipped] = createSignal<ReadonlySet<string>>(new Set());
  const [pressed, setPressed] = createSignal<ReadonlySet<string>>(new Set());
  const [timeUp, setTimeUp] = createSignal(false);
  const [minutes, setMinutes] = createSignal(0);
  let changed = 0;
  const live = createMemo(() => new Set(waiting()));
  // Handled here. A card that goes without a press was decided on another
  // device, and is not in the count.
  const handled = (key: string) => skipped().has(key) || (pressed().has(key) && !live().has(key));
  const left = createMemo(() => run()?.order.filter((key) => !handled(key) && live().has(key)) ?? []);
  const card = createMemo((): string | null => left()[0] ?? null);
  const before = () => run()?.order.filter(handled).length ?? 0;
  // `abs`, as a clock set back would otherwise block presses until it catches up.
  const settling = () => Math.abs(Date.now() - changed) < MOVED_MS;
  const end = (byTime: boolean) => { changed = Date.now(); setTimeUp(byTime); setRun(null); };

  createEffect(on(card, (now, was) => {
    const { until } = run() ?? {};
    if (!until) return;
    changed = Date.now();
    if (!now) end(false);
    else if (was && Date.now() >= until) end(true);
  }, { defer: true }));

  createEffect(on(run, (now) => {
    if (!now) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const ms = Math.max(0, now.until - Date.now());
      setMinutes(Math.ceil(ms / MINUTE));
      if (ms) timer = setTimeout(tick, ms % MINUTE || MINUTE);
    };
    tick();
    onCleanup(() => clearTimeout(timer));
  }));

  return {
    going: () => !!run(),
    card, handled, settling, minutes, timeUp,
    place: () => ({ at: before() + 1, of: before() + left().length }),
    // For a card that stays with one row less.
    settle: () => { changed = Date.now(); },
    start: () => {
      changed = Date.now();
      setSkipped(new Set<string>());
      setPressed(new Set<string>());
      setRun({ order: waiting(), until: Date.now() + LENGTH });
    },
    stop: () => end(false),
    press: () => { const key = card(); if (key) setPressed(new Set([...pressed(), key])); },
    skip: (key: string, on: boolean) => setSkipped(new Set(on ? [...skipped(), key] : [...skipped()].filter((k) => k !== key)))
  };
}

export function RunBar(props: { run: Run; count: number }) {
  return (
    <div class="needs-bar">
      <p role="status" aria-live="polite">{props.run.card() ? `${props.run.place().at} of ${props.run.place().of}` : `${props.count} waiting`}</p>
      <Show when={props.run.card()} fallback={
        <Show when={props.count > 1}>
          <Button variant="outline" size="sm" data-start-run onClick={props.run.start}>
            <Show when={!props.run.timeUp()} fallback="Keep going"><Clock aria-hidden="true" />10 minutes</Show>
          </Button>
        </Show>
      }>
        <span class="needs-left">{props.run.minutes()} min left</span>
        <IconButton label="Stop" size="touch" onClick={props.run.stop}><X size={16} aria-hidden="true" /></IconButton>
      </Show>
    </div>
  );
}

// The card that shows, Skip and Tomorrow. `ref` gets the box that has the
// focus while a card loads.
export function RunCard(props: { run: Run; card: (key: string) => JSX.Element; tomorrow: boolean; skip: () => void; putOff: () => void; ref: (el: HTMLElement) => void }) {
  let box!: HTMLDivElement;
  onMount(() => box.addEventListener("click", (e) => {
    const button = e.target instanceof Element ? e.target.closest(".needs-run-card button, .needs-run-card a") : null;
    // Not one that only opens something in the card, such as "Why?".
    if (button && (!button.hasAttribute("aria-expanded") || button.hasAttribute("aria-haspopup"))) props.run.press();
  }, true));
  return (
    <div class="needs-run" ref={box}>
      <div class="needs-run-card" data-focus-key="needs-run" tabindex="-1" ref={props.ref}>
        <Show when={props.run.card()} keyed>{(key) => props.card(key)}</Show>
      </div>
      <div class="needs-run-foot">
        <Button variant="outline" size="sm" onClick={props.skip}>Skip</Button>
        <Show when={props.tomorrow}><Button variant="outline" size="sm" onClick={props.putOff}>Tomorrow</Button></Show>
      </div>
    </div>
  );
}

// Whether the card can still wait once the next day starts. An offer has "Not
// now", which does the same. The people an answer named, the tasks the sweep
// found and the entries to file are kept for their day only, and suggestions
// of an encrypted workspace only until the app closes.
export function canPutOff(store: Store, key: string): boolean {
  const start = instant(addDays(todayOf(store), 1), 0, 0, store.timezone).getTime();
  const lasts = (at: string | undefined) => !at || Date.parse(at) + KEPT_DAYS * 24 * 60 * MINUTE > start;
  switch (key.split(":", 1)[0]) {
    case "changes": {
      const [action] = proposalSets(store).find((s) => cardKey.changes(s) === key) ?? [];
      if (!action) return false;
      if (action.reply) return !["waiting", "sending"].includes(flowOf(action.id)?.at ?? "");
      const end = action.booking ? eventTimes(store, action).end : null;
      return !end || end.getTime() > start;
    }
    case "question": return !remoteQuestions(store).some((q) => q.gone && laterKey.question(q.id) === key) && lasts(remoteQuestions(store).find((q) => laterKey.question(q.id) === key)?.at
      ?? openQuestions(store).find((run) => laterKey.question(run.id) === key)?.created_at);
    case "start": return lasts(workflowsToStart(store).find((w) => laterKey.start(w) === key)?.at);
    case "ask": return !onlyHere(store);
    case "stuck": case "follow_up": case "browser": return true;
    default: return false;
  }
}

const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// "Added 2 tasks, changed 1 event" for the set titled "Add 2 tasks, change 1
// event". A title with a name in quotes is one change.
export function acceptedText(title: string) {
  const [verb = "", ...rest] = title.split(" ");
  const past = verb === "Check" ? "accepted" : PAST[verb];
  if (!past) return `Accepted “${title}”`;
  const what = rest.join(" ");
  return `${upper(past)} ${title.includes("“") ? what : what.replace(/, ([a-z]+(?: back| off)?)(?= \d)/g, (_, next: string) => `, ${PAST[upper(next)] ?? "accepted"}`)}`;
}

const TITLES = ".uc-label, .needs-question, .reply-title, .stuck-title, .pp-title, .needs-text";
export const titleIn = (card: Element) => card.querySelector<HTMLElement>(TITLES);
// Without the detail that a row has beside its title.
export const titleText = (card: Element) => {
  const title = titleIn(card);
  if (!title?.matches(".needs-text")) return title?.textContent?.trim() ?? "";
  return [...title.childNodes].filter((n) => n instanceof Text).map((n) => n.textContent).join("").trim();
};
// A title can hold a record's name in quotes.
export const quoteTitle = (title: string) => `“${title.replaceAll("“", "‘").replaceAll("”", "’")}”`;
