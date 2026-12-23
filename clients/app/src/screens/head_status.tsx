import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import { CalendarDays, CircleStop, Pause } from "lucide-solid";
import type { FocusSession } from "../types";
import type { Store } from "../store";
import type { Nav } from "./shell";
import { addDays } from "../calendar";
import { draggable } from "../dnd";
import { fmtClock, fmtMinutes } from "../format";
import { attempt } from "../notify";
import { useNow, useStore } from "../solid";
import { minutesUntil, nextEvents } from "../tray_status";
import { instant } from "../zone";
import { IconButton } from "~/ui/icon-button";
import { tip } from "~/ui/tip";
import { openEvent } from "./open_reference";
import "../styles/head_status.css";

// The event that starts next today, and how long until it. `at` fixes the
// time, for the preview.
export function NextEvent(props: { store: Store; nav: Pick<Nav, "go" | "open">; at?: number | undefined }) {
  const store = useStore(props.store);
  const clockNow = useNow();
  const now = () => props.at ?? clockNow();
  const next = createMemo(() => {
    const today = store().today;
    if (!today) return null;
    const end = instant(addDays(today.date, 1), 0, 0, store().timezone).getTime();
    const events = nextEvents(now(), today.events || [], end);
    return events.length ? { events, date: today.date } : null;
  });
  const when = () => {
    const [first] = next()!.events;
    const minutes = minutesUntil(first.at, now());
    return minutes === null ? `at ${store().clock(first.iso)}` : `in ${fmtMinutes(minutes)}`;
  };
  const name = () => {
    const { events } = next()!;
    return events.length > 1 ? `${events[0].title} and ${events.length - 1} more` : events[0].title;
  };
  const open = () => {
    const { events, date } = next()!;
    const event = events.length === 1 ? events[0].event : null;
    // An extension's event opens its record, and one click opens one screen.
    if (!event?.extension_id || !event.record_id) props.nav.open("calendar", { filter: { date } });
    if (event) void openEvent(props.store, props.nav, event);
  };
  // They start together, so one time does for all of them.
  const full = () => {
    const events = next()?.events;
    return events ? `${store().clock(events[0].iso)} ${events.map((e) => e.title).join(", ")}` : "";
  };
  return (
    <Show when={next()}>
      <button type="button" class="head-item head-event" ref={(el) => tip(el, full)} onClick={open}>
        <CalendarDays size={15} aria-hidden="true" />
        <span class="name">{name()}</span> <span class="when">{when()}</span>
      </button>
    </Show>
  );
}

function FocusClock(props: { session: FocusSession; minutesOnly?: boolean | undefined }) {
  const [now, setNow] = createSignal(Date.now());
  const timer = setInterval(() => setNow(Date.now()), props.minutesOnly ? 30_000 : 1000);
  onCleanup(() => clearInterval(timer));
  const text = () => {
    const started = Date.parse(props.session.started_at);
    // `now` can be older than a session that just started.
    const left = Math.round((started + props.session.planned_minutes * 60_000 - Math.max(now(), started)) / 1000);
    const size = Math.abs(left);
    const shown = props.minutesOnly ? fmtMinutes(Math.ceil(size / 60)) || "0 min" : fmtClock(size);
    return left < 0 ? `${shown} over` : shown;
  };
  return <span class="when clock">{text()}</span>;
}

// The running focus session with its time left, and Pause. A session
// without a task has nothing to pause, so it stops, as on the Focus screen.
export function RunningFocus(props: { store: Store; current: boolean; minutesOnly?: boolean | undefined }) {
  const store = useStore(props.store);
  const finish = (session: FocusSession, button: HTMLElement) => {
    // The button goes with the session: focus moves on to the control after it.
    const next = document.activeElement === button ? button.closest(".head-status")?.querySelector<HTMLElement>(".widget-picker button") : null;
    void attempt(() => props.store.finishFocus(session.id, "stopped", session.task_id ? "pause" : undefined));
    next?.focus();
  };
  return (
    <Show when={store().runningFocus}>{(session) => (
      <span class="head-focus">
        <a href="#/focus" class="head-item" aria-current={props.current ? "page" : undefined} ref={(el) => tip(el, () => (session().task_title ? `Focus: ${session().task_title}` : "Focus"))} {...draggable({ type: "route", route: "focus" }, "Focus")}>
          <span class="dot" aria-hidden="true" />
          <Show when={session().task_title}><span class="sr-only">Focus: </span></Show>
          <span class="name">{session().task_title || "Focus"}</span> <FocusClock session={session()} minutesOnly={props.minutesOnly} />
        </a>
        <IconButton label={session().task_id ? "Pause focus" : "Stop focus"} onClick={(e) => finish(session(), e.currentTarget)}>
          <Show when={session().task_id} fallback={<CircleStop size={16} aria-hidden="true" />}><Pause size={16} aria-hidden="true" /></Show>
        </IconButton>
      </span>
    )}</Show>
  );
}
