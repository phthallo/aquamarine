import { createMemo, createResource, createSignal, For, Show } from "solid-js";
import { ZoomIn, ZoomOut } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { Task } from "../types";
import { fmtMinutes } from "../format";
import { dayOf, instant } from "../zone";
import { buildTimeline, pastDay, type PastRow, type Row } from "../today_timeline";
import { clock, createOpenRow, dayTasks, defaultMinutes, HOUR, keepRows, LEFT, PlainRow, QuietRow, unscheduledTasks, workWindow } from "./today_timeline";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { IconButton } from "../ui/icon-button";
import { Progress } from "../ui/progress";

// Hours between the times of an empty day, by how far it is zoomed in.
const EMPTY_STEPS = [2, 1, 0.5];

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
    for (const t of dayTasks(store())) {
      if (onDay(t.scheduled_at)) scheduled.push(t);
      else if (t.status === "done" && onDay(t.completed_at)) doneThatDay.push(t);
    }
    return { scheduled, doneThatDay, due: props.past ? [] : unscheduledTasks(store(), props.date, false) };
  });
  const plan = createMemo(() => {
    const { scheduled, doneThatDay, due } = tasks();
    if (props.past) return { rows: pastDay({ events: events() || [], scheduled, doneThatDay }), left: [] as Task[] };
    const window = workWindow(store(), props.date, tz());
    // A task at midnight counts as running at the start of the day; it is
    // only planned here. A task with no time never leads the day.
    const built = buildTimeline({
      now: instant(props.date, 0, 0, tz()).getTime(), workStart: window.start, workEnd: window.end,
      events: events() || [], scheduled, doneToday: [], unscheduled: due, skipped: new Set(due.map((t) => t.id)), defaultMinutes: defaultMinutes(store())
    });
    return {
      rows: built.rows.map((r): Row => r.kind === "now" ? { ...r, kind: "task" } : r),
      left: built.left
    };
  });
  const rows = keepRows((): (Row | PastRow)[] => plan().rows);
  const gaps = () => plan().rows.filter((r) => r.kind === "gap");
  const free = createOpenRow(() => `${store().accountId} ${props.date}`, (open) => [
    ...rows().map((r) => "task" in r ? r.task.id : r.kind === "event" ? r.event.id : r.until),
    ...(open === LEFT ? plan().left : gaps().find((g) => g.until === open)?.tasks ?? []).map((t) => t.id)
  ]);
  const done = () => rows().filter((r) => r.kind === "done").length;
  const total = () => rows().filter((r) => r.kind === "done" || r.kind === "missed").length;
  // A past day with nothing on it draws its work hours, empty; a day off
  // draws 9 to 5.
  const [zoom, setZoom] = createSignal(0);
  const zoomBy = (by: -1 | 1) => setZoom((z) => Math.min(Math.max(z + by, 0), EMPTY_STEPS.length - 1));
  // A trackpad pinch arrives as a wheel with Ctrl held, in many small moves.
  let pinched = 0;
  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey || !e.deltaY) return;
    e.preventDefault();
    if (Math.sign(e.deltaY) !== Math.sign(pinched)) pinched = 0;
    pinched += e.deltaY;
    if (Math.abs(pinched) < 20) return;
    zoomBy(pinched < 0 ? 1 : -1);
    pinched = 0;
  };
  const emptyHours = createMemo(() => {
    const window = workWindow(store(), props.date, tz());
    let start = window.start, end = window.end;
    if (start == null || end == null || end <= start) { start = instant(props.date, 9, 0, tz()).getTime(); end = start + 8 * HOUR; }
    // On the hour in the day's own time, which may be offset by a half hour.
    const first = start + (HOUR - ((start - instant(props.date, 0, 0, tz()).getTime()) % HOUR)) % HOUR;
    const last = first + Math.floor((end - first) / HOUR) * HOUR;
    const step = EMPTY_STEPS[zoom()]! * HOUR;
    const marks = [first];
    // The last hour always shows, and no mark is closer to it than a step.
    while (marks.at(-1)! + 2 * step <= last) marks.push(marks.at(-1)! + step);
    if (last > first) marks.push(last);
    return marks.map((at, i) => ({ at, hours: ((marks[i + 1] ?? at) - at) / HOUR }));
  });
  const empty = () => props.past && !events.loading && !rows().length;
  return (
    <>
      <Show when={empty()}>
        <div class="tl-zoom" role="group" aria-label="Zoom">
          <IconButton size="sm" label="Zoom out" aria-disabled={zoom() === 0} onClick={() => zoomBy(-1)}><ZoomOut size={16} /></IconButton>
          <IconButton size="sm" label="Zoom in" aria-disabled={zoom() === EMPTY_STEPS.length - 1} onClick={() => zoomBy(1)}><ZoomIn size={16} /></IconButton>
        </div>
      </Show>
      <ol class="tl" data-clock={store().timeFormat} data-zoom={empty() && zoom() ? zoom() : undefined} ref={(el) => { free.settle(el); el.addEventListener("wheel", (e) => { if (empty()) onWheel(e); }, { passive: false }); }}>
        <For each={rows()} fallback={events.loading ? <li class="tl-empty" /> : props.past ? (<>
          <li class="sr-only">Nothing was planned this day.</li>
          <For each={emptyHours()}>{(mark) => <li class="tl-row tl-hour" style={{ "--hours": mark.hours }} aria-hidden="true"><time>{clock(mark.at, store().timeFormat, tz())}</time></li>}</For>
        </>) : (
          <Show when={!plan().left.length}><li class="tl-empty">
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
      <Show when={props.past && total()}>
        <div class="tl-progress">
          <Progress label="Tasks done that day" value={done()} max={total()} tone="ok" />
          {done()} of {total()} done
        </div>
      </Show>
    </>
  );
}
