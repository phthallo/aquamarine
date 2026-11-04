import { For, Show, type JSX } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { CalendarEvent, Task } from "../types";
import { fmtDate, fmtTime } from "../format";
import { TaskRow, autoplan } from "./tasks";
import { draggable } from "../dnd";

export function Section(props: { title: string; count?: number; children: JSX.Element }) {
  return (
    <div class="section">
      <h2>{props.title}<Show when={props.count}><span class="count">{props.count}</span></Show></h2>
      {props.children}
    </div>
  );
}

export function Today(props: { store: Store; nav: Nav }) {
  const store = useStore(props.store);
  const day = () => store().today;
  const date = () => { const d = day()?.date; return d ? new Date(`${d}T00:00:00`) : new Date(); };
  // Events and scheduled tasks in one list, in time order.
  const timeline = () => {
    const d = day();
    if (!d) return [];
    const items: { at: string; row: JSX.Element }[] = [
      ...(d.events || []).map((e) => ({ at: e.starts_at || "", row: <EventRow event={e} timeFormat={store().timeFormat} /> })),
      ...(d.scheduled || []).map((t: Task) => ({ at: t.scheduled_at || "", row: <TaskRow store={props.store} task={t} showTime /> }))
    ];
    return items.sort((a, b) => a.at.localeCompare(b.at));
  };
  return (
    <>
      <header>
        <h1>Today</h1><span class="sub">{fmtDate(date())}</span>
        <div class="actions">
          <a class="btn small" href="#/report">Week report</a>
          <button class="btn small" title={store().offline ? "Autoplan needs the server" : "Schedule unscheduled tasks into today's free time"} disabled={store().offline} onClick={() => autoplan(props.store, day()?.date)}>Autoplan</button>
        </div>
      </header>
      <Show when={day()} fallback={<div class="empty">{store().error || "Loading"}</div>}>
        {(d) => (
          <>
            <Show when={d().next_task}>
              {(next) => (
                <div class="next-up" title="Next task" onClick={() => props.nav.task(next().id)} {...draggable(() => ({ type: "task", task_id: next().id }), () => next().title)}>
                  <div class="title">{next().title}</div>
                  <Show when={next().scheduled_at}><span class="muted" style={{ "margin-left": "auto" }}>{fmtTime(next().scheduled_at, store().timeFormat)}</span></Show>
                </div>
              )}
            </Show>
            <Show when={d().routines?.length}>
              <Section title="Routines">
                <For each={d().routines}>{(r) => (
                  <button class="routine-pill" onClick={() => props.nav.routine(r.id)} {...draggable({ type: "routine", routine_id: r.id }, r.name)}>
                    <span class="icon">{r.icon || "◷"}</span>
                    <span>{r.name}</span>
                    <span class="when">{r.finish_by ? `by ${r.finish_by}` : ""}</span>
                  </button>
                )}</For>
              </Section>
            </Show>
            <Section title="Schedule">
              <For each={timeline()} fallback={<div class="empty">Nothing scheduled</div>}>{(x) => x.row}</For>
            </Section>
            <Show when={d().overdue?.length}>
              <Section title="Overdue" count={d().overdue.length}>
                <For each={d().overdue}>{(t) => <TaskRow store={props.store} task={t} showDue />}</For>
              </Section>
            </Show>
            <Show when={d().due?.length}>
              <Section title="Due today" count={d().due.length}>
                <For each={d().due}>{(t) => <TaskRow store={props.store} task={t} />}</For>
              </Section>
            </Show>
            <Show when={d().inbox_count}>
              <div class="section"><button class="link" onClick={() => props.nav.go("inbox")} {...draggable({ type: "route", route: "inbox" }, "Inbox")}>{d().inbox_count} in inbox</button></div>
            </Show>
          </>
        )}
      </Show>
    </>
  );
}

function EventRow(props: { event: CalendarEvent; timeFormat: string }) {
  return (
    <div class="event">
      <span class="time">{props.event.all_day ? "all day" : fmtTime(props.event.starts_at, props.timeFormat)}</span>
      <span class="bar" />
      <span>{props.event.title}</span>
      <Show when={props.event.location}><span class="muted"> · {props.event.location}</span></Show>
    </div>
  );
}

export function todayScreen(store: Store, nav: Nav) {
  return mountScreen(() => <Today store={store} nav={nav} />);
}
