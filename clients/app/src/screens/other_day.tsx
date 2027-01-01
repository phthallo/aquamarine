import { createMemo, createResource, Show } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { CalendarEvent, Task } from "../types";
import { dayOf, instant } from "../zone";
import { timesOf } from "../task_times";
import { reuse } from "../calendar_grid";
import { buildTimeline, byUrgency, dayRows, type DayRow } from "../today_timeline";
import { createOpenRow, dayTasks, defaultMinutes, LEFT, QuietRow, unscheduledTasks, workWindow } from "./today_timeline";
import { DayHours } from "./day_hours";
import { Button } from "../ui/button";
import { Progress } from "../ui/progress";

// Another day: what happened on a past one, what is planned on a later one.
export default function OtherDay(props: { store: Store; nav: Nav; date: string; past: boolean }) {
  const store = useStore(props.store);
  const tz = () => store().pref("timezone") || undefined;
  const [events] = createResource(() => props.date, async (date) => {
    try { return (await props.store.calendar(date, date, tz())).days.find((d) => d.date === date)?.events || []; } catch { return []; }
  });
  const tasks = createMemo(() => {
    const onDay = (iso: string | null | undefined) => !!iso && dayOf(new Date(iso), tz()) === props.date;
    const scheduled: Task[] = [], doneThatDay: Task[] = [];
    for (const t of dayTasks(store()).flatMap((task) => timesOf(task, tz()))) {
      if (onDay(t.scheduled_at)) scheduled.push(t);
      else if (t.status === "done" && onDay(t.completed_at)) doneThatDay.push(t);
    }
    return { scheduled, doneThatDay };
  });
  // Rows that didn't change keep their identity, so a refresh keeps the focus.
  const rows = createMemo<DayRow[]>((before) => reuse(before, dayRows({ events: events() || [], ...tasks(), past: props.past })), []);
  const done = () => rows().filter((r) => r.kind === "done").length;
  const total = () => rows().filter((r) => r.kind !== "event").length;
  return (
    <>
      <DayHours store={props.store} nav={props.nav} date={props.date} rows={rows()} events={events() || []} loading={events.loading}
        none={props.past ? "Nothing was planned this day." : "Nothing planned"} />
      <Show when={props.past} fallback={
        <LaterDay store={props.store} nav={props.nav} date={props.date} events={events() || []} scheduled={tasks().scheduled} empty={!events.loading && !rows().length && !events()?.length} />
      }>
        <Show when={total()}>
          <div class="tl-progress">
            <Progress label="Tasks done that day" value={done()} max={total()} tone="ok" />
            {done()} of {total()} done
          </div>
        </Show>
      </Show>
    </>
  );
}

// Under a later day's hours: the tasks due that day that have no time, or
// "Add a task" on a day with nothing at all.
function LaterDay(props: { store: Store; nav: Nav; date: string; events: CalendarEvent[]; scheduled: Task[]; empty: boolean }) {
  const store = useStore(props.store);
  const tz = () => store().pref("timezone") || undefined;
  const due = createMemo(() => unscheduledTasks(store(), props.date, false).sort(byUrgency));
  // The free stretches that a task's menu offers.
  const gaps = createMemo(() => {
    const window = workWindow(store(), props.date, tz());
    return buildTimeline({
      now: instant(props.date, 0, 0, tz()).getTime(), workStart: window.start, workEnd: window.end,
      events: props.events, scheduled: props.scheduled, doneToday: [], unscheduled: due(), skipped: new Set(due().map((t) => t.id)), defaultMinutes: defaultMinutes(store())
    }).rows.filter((r) => r.kind === "gap");
  });
  const free = createOpenRow(() => `${store().accountId} ${props.date}`, (open) => (open === LEFT ? due() : []).map((t) => t.id));
  return (
    <Show when={due().length} fallback={
      <Show when={props.empty}><Button variant="link" tone="quiet" size="sm" class="self-start" onClick={() => props.nav.newTask({ due_on: props.date })}>Add a task</Button></Show>
    }>
      <ol class="tl" data-clock={store().timeFormat} ref={free.settle}>
        <QuietRow store={props.store} nav={props.nav} date={props.date} label="Without a time" count
          id={LEFT} free={free} tasks={due()} gaps={gaps()} now={Date.now()} tick={Date.now} />
      </ol>
    </Show>
  );
}
