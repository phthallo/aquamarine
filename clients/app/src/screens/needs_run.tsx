// Parts of Needs you: the clock of the ten minutes, what can wait until
// tomorrow, and the words of a card's title.
import { createEffect, createSignal, on, onCleanup, Show } from "solid-js";
import { Clock, X } from "lucide-solid";
import type { Store } from "../store";
import { addDays } from "../calendar";
import { instant } from "../zone";
import { eventTimes } from "../event_times";
import { onlyHere } from "../ask_later";
import { cardKey, laterKey, openQuestions, proposalSets, remoteQuestions, sheetNeeds, todayOf, workflowsToStart } from "../needs";
import { PAST } from "../ai_session";
import { flowOf } from "../reply_send";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";

const MINUTE = 60_000;
const LENGTH = 10 * MINUTE;
// `QUESTION_DAYS` in routes/needs.rs.
const KEPT_DAYS = 7;

// Ten minutes for this page. They change nothing else on it.
export function createClock() {
  const [until, setUntil] = createSignal<number | null>(null);
  const [minutes, setMinutes] = createSignal(0);
  createEffect(on(until, (end) => {
    if (!end) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const ms = Math.max(0, end - Date.now());
      setMinutes(Math.ceil(ms / MINUTE));
      if (ms) timer = setTimeout(tick, ms % MINUTE || MINUTE);
    };
    tick();
    onCleanup(() => clearTimeout(timer));
  }));
  return {
    // Null while it is off.
    left: () => (until() ? minutes() : null),
    start: () => { setMinutes(LENGTH / MINUTE); setUntil(Date.now() + LENGTH); },
    stop: () => setUntil(null)
  };
}
export type TenMinutes = ReturnType<typeof createClock>;

const over = (clock: TenMinutes) => clock.left() === 0;
export const ClockLine = (props: { clock: TenMinutes }) => (
  <>
    <Show when={props.clock.left()}>{(left) => <span class="needs-left">{left()} min left</span>}</Show>
    <span role="status" class="needs-left">{over(props.clock) ? "10 minutes are over" : ""}</span>
  </>
);

// The project that a card belongs to, under its title, unless the card names it elsewhere.
export const ProjectLine = (props: { name: string | undefined }) => <Show when={props.name}><p class="needs-project">{props.name}</p></Show>;

export function NeedsBar(props: { clock: TenMinutes; count: number }) {
  return (
    <div class="needs-bar">
      <p><Show when={!over(props.clock)}>{props.count} waiting</Show></p>
      <ClockLine clock={props.clock} />
      <Show when={props.clock.left()} fallback={
        <Show when={props.count > 1}><Button variant="outline" size="sm" onClick={props.clock.start}><Clock aria-hidden="true" />10 minutes</Button></Show>
      }><IconButton label="Stop the clock" size="touch" onClick={props.clock.stop}><X size={16} aria-hidden="true" /></IconButton></Show>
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
    case "question": {
      const until = remoteQuestions(store).find((q) => laterKey.question(q.id) === key)?.moment?.until;
      if (until && until <= todayOf(store)) return false;
      return !remoteQuestions(store).some((q) => q.gone && laterKey.question(q.id) === key) && lasts(remoteQuestions(store).find((q) => laterKey.question(q.id) === key)?.at
      ?? openQuestions(store).find((run) => laterKey.question(run.id) === key)?.created_at);
    }
    case "start": return lasts(workflowsToStart(store).find((w) => laterKey.start(w) === key)?.at);
    case "ask": return !onlyHere(store);
    case "stuck": case "follow_up": case "browser": case "plans": case "check": case "access": return true;
    case "sheet": return lasts(sheetNeeds(store).find((s) => cardKey.sheet(s) === key)?.at);
    default: return false;
  }
}

// "Added 2 tasks" for the set titled "Add 2 tasks".
export function acceptedText(title: string) {
  const [verb = "", ...rest] = title.split(" ");
  const past = verb === "Check" ? "accepted" : PAST[verb];
  return past ? `${past.charAt(0).toUpperCase()}${past.slice(1)} ${rest.join(" ")}` : `Accepted “${title}”`;
}

const TITLES = ".uc-label, .needs-question, .reply-title, .stuck-title, .pp-title, .asheet-title, .needs-text";
export const titleIn = (card: Element) => card.querySelector<HTMLElement>(TITLES);
// Without the detail that a row has beside its title.
export const titleText = (card: Element) => {
  const title = titleIn(card);
  if (!title?.matches(".needs-text")) return title?.textContent?.trim() ?? "";
  return [...title.childNodes].filter((n) => n instanceof Text).map((n) => n.textContent).join("").trim();
};
