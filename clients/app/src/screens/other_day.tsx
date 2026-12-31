import { createMemo, createResource, For, Show } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { CalendarEvent, Task } from "../types";
import { fmtMinutes } from "../format";
import { dayOf, instant } from "../zone";
import { timesOf } from "../task_times";
import { reuse } from "../calendar_grid";
import { buildTimeline, pastDay, type PastRow, type Row } from "../today_timeline";
import { AllDayRows, createOpenRow, dayTasks, defaultMinutes, keepRows, LEFT, PlainRow, QuietRow, unscheduledTasks, workWindow } from "./today_timeline";
import { PastDay } from "./past_day";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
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
  const past = createMemo<PastRow[]>((before) => (props.past ? reuse(before, pastDay({ events: events() || [], ...tasks() })) : []));
  const done = () => past().filter((r) => r.kind === "done").length;
  const total = () => past().filter((r) => r.kind !== "event").length;
  return (
    <Show when={props.past} fallback={<LaterDay store={props.store} nav={props.nav} date={props.date} events={events() || []} loading={events.loading} scheduled={tasks().scheduled} />}>
      <PastDay store={props.store} nav={props.nav} date={props.date} rows={past()} events={events() || []} loading={events.loading} />
      <Show when={total()}>
        <div class="tl-progress">
          <Progress label="Tasks done that day" value={done()} max={total()} tone="ok" />
          {done()} of {total()} done
        </div>
      </Show>
    </Show>
  );
}

function LaterDay(props: { store: Store; nav: Nav; date: string; events: CalendarEvent[]; loading: boolean; scheduled: Task[] }) {
  const store = useStore(props.store);
  const tz = () => store().pref("timezone") || undefined;
  const plan = createMemo(() => {
    const window = workWindow(store(), props.date, tz());
    const due = unscheduledTasks(store(), props.date, false);
    // A task at midnight counts as running at the start of the day; it is
    // only planned here. A task with no time never leads the day.
    const built = buildTimeline({
      now: instant(props.date, 0, 0, tz()).getTime(), workStart: window.start, workEnd: window.end,
      events: props.events, scheduled: props.scheduled, doneToday: [], unscheduled: due, skipped: new Set(due.map((t) => t.id)), defaultMinutes: defaultMinutes(store())
    });
    return {
      rows: built.rows.map((r): Row => r.kind === "now" ? { ...r, kind: "task" } : r),
      left: built.left
    };
  });
  const rows = keepRows((): Row[] => plan().rows);
  const gaps = () => plan().rows.filter((r) => r.kind === "gap");
  const free = createOpenRow(() => `${store().accountId} ${props.date}`, (open) => [
    ...rows().map((r) => "task" in r ? r.task.id : r.kind === "event" ? r.event.id : r.until),
    ...(open === LEFT ? plan().left : gaps().find((g) => g.until === open)?.tasks ?? []).map((t) => t.id)
  ]);
  return (
    <ol class="tl" data-clock={store().timeFormat} ref={free.settle}>
      <AllDayRows store={props.store} nav={props.nav} date={props.date} events={props.events} />
      <For each={rows()} fallback={props.loading ? <li class="tl-empty" /> : (
        <Show when={!plan().left.length && !props.events.some((e) => e.all_day)}><li class="tl-empty">
          <EmptyState title="Nothing planned" action={<Button size="sm" onClick={() => props.nav.newTask({ due_on: props.date })}>Add a task</Button>} />
        </li></Show>
      )}>{(row) => (
        row.kind !== "free" ? <PlainRow store={props.store} nav={props.nav} row={row} /> : (
          <Show when={gaps().find((g) => g.until === row.until)}>{(g) => (
            <QuietRow store={props.store} nav={props.nav} date={props.date} at={g().at} label={`${fmtMinutes(g().minutes)} free`}
              id={row.until} free={free} tasks={g().tasks} gaps={gaps()} now={Date.now()} tick={Date.now} />
          )}</Show>
        )
      )}</For>
      <Show when={plan().left.length}>
        <QuietRow store={props.store} nav={props.nav} date={props.date} label="Without a time" count
          id={LEFT} free={free} tasks={plan().left} gaps={gaps()} now={Date.now()} tick={Date.now} />
      </Show>
    </ol>
  );
}
