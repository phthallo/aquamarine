import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { ZoomIn, ZoomOut } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import { instant, wallClock } from "../zone";
import type { More, Placed, Timed } from "../calendar";
import { textScale } from "../text_size";
import { blockStyle, fitLanes, hourRows, lanesThatFit, MORE_STRIP, visibleHours } from "../calendar_grid";
import { minutesOf, type DayRow } from "../today_timeline";
import { draggable } from "../dnd";
import { timeId } from "../task_times";
import type { CalendarEvent, Task } from "../types";
import { AllDayRows, clock, defaultMinutes, lengthAndBlockers, openEvent, Place, workWindow } from "./today_timeline";
import { DraftNotice } from "./tasks";
import { IconButton } from "../ui/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { COARSE, useMedia } from "../ui/responsive";
import { SourceLine } from "../ui/source-line";

// The least height of an hour; below it the day scrolls.
const LEAST_HOUR = 24;
// The least space between two hour marks; below it they stand every 2 or more hours.
const LEAST_MARK = 40;
const ROW = 24;
const TOUCH_ROW = 44;
// Today's rows have this much space above their text (.tl-row).
const TOP = 6;
const ZOOMS = [1, 2, 4];

const titleOf = (row: DayRow) => (row.kind === "event" ? row.event.title : row.task.title) || "Untitled";

// A past or later day, with Today's rows on an even scale: every hour has the
// same height, a row is at its time, and an event is as tall as it is long.
// The hours share the pane's height. `none` is what screen readers hear of a
// day without rows.
export function DayHours(props: { store: Store; nav: Nav; date: string; rows: DayRow[]; events: CalendarEvent[]; loading: boolean; none: string }) {
  const store = useStore(props.store);
  const tz = () => store().pref("timezone") || undefined;
  const at = (ms: number) => clock(ms, store().timeFormat, tz());
  const coarse = useMedia(COARSE);
  const least = () => (coarse() ? TOUCH_ROW : ROW * textScale());
  // The time column and the track beside it, as `.tl` has them.
  const aside = () => (store().timeFormat === "12h" ? 64 : 44) + 20;
  const empty = () => !props.loading && !props.rows.length;
  const allDay = () => props.events.some((e) => e.all_day);

  // An event may run into the day from the one before, or out of it.
  const timed = createMemo<Timed<DayRow>[]>(() => {
    const first = instant(props.date, 0, 0, tz()).getTime(), last = instant(props.date, 23, 59, tz()).getTime();
    const within = (ms: number) => new Date(Math.min(Math.max(ms, first), last));
    return props.rows.map((row) => {
      const end = (row.kind === "event" && Date.parse(row.event.ends_at || "")) || row.at;
      return { item: row, start: within(row.at), end: within(end) };
    });
  });
  // The work hours, 9 to 5 on a day off, widened to hold every block.
  const hours = createMemo(() => {
    const { start, end } = workWindow(store(), props.date, tz());
    const work = start != null && end != null && end > start
      ? { first: wallClock(new Date(start), tz()).hour, last: wallClock(new Date(end - 60_000), tz()).hour } : { first: 9, last: 16 };
    return visibleHours([work.first, work.last], timed(), tz());
  });

  const [zoom, setZoom] = createSignal(0);
  const zoomBy = (by: -1 | 1) => setZoom((z) => Math.min(Math.max(z + by, 0), ZOOMS.length - 1));
  // A trackpad pinch arrives as a wheel with Ctrl held, in many small moves.
  let pinched = 0;
  const onWheel = (e: WheelEvent) => {
    if (!empty() || !e.ctrlKey || !e.deltaY) return;
    e.preventDefault();
    if (Math.sign(e.deltaY) !== Math.sign(pinched)) pinched = 0;
    pinched += e.deltaY;
    if (Math.abs(pinched) < 20) return;
    zoomBy(pinched < 0 ? 1 : -1);
    pinched = 0;
  };

  // The box takes the room left in the pane, measured while not zoomed in.
  const [room, setRoom] = createSignal({ width: 0, height: 0 });
  const zoomed = () => (empty() ? ZOOMS[zoom()]! : 1);
  // A row that starts late in the last hour may be taller than what is left of it.
  const tail = () => TOP + (timed().some((p) => wallClock(p.start, tz()).hour === hours().at(-1)) ? least() : 0);
  const observer = new ResizeObserver(([entry]) => {
    const { width, height } = entry!.contentRect;
    setRoom((was) => ({ width, height: zoomed() === 1 ? height : was.height }));
  });
  onCleanup(() => observer.disconnect());
  const hourHeight = createMemo(() => Math.max(LEAST_HOUR, Math.floor(((room().height - tail()) / hours().length) * 4) / 4) * zoomed());
  const marks = createMemo(() => hourRows(hours(), hourHeight(), LEAST_MARK * textScale()));
  const boxHeight = () => (zoomed() === 1 ? LEAST_HOUR : hourHeight()) * hours().length + tail();

  const fits = () => lanesThatFit(room().width - aside());
  const fitted = createMemo(() => fitLanes(timed(), room().width ? fits() : Infinity, hourHeight(), least()));
  // The rows keep their elements, so a refresh doesn't move the focus.
  const placed = createMemo(() => new Map(fitted().placed.map((p) => [p.item, p])));
  const box = (p: Placed<unknown>) => {
    const { top, height } = blockStyle(p, hours()[0]!, hourHeight(), tz(), least());
    const lane = `(100% - ${p.capped ? MORE_STRIP : 0}px) / ${p.lanes}`;
    return { top, height, left: `calc(${lane} * ${p.lane})`, width: `calc(${lane} - ${p.lanes > 1 ? 8 : 0}px)` };
  };
  const open = (row: DayRow) => { if (row.kind === "event") openEvent(props.store, props.nav, row.event); else props.nav.task(row.task.id); };
  const when = (p: Timed<DayRow>) => {
    const row = p.item;
    if (row.kind === "missed") return `${at(row.at)}, not done`;
    if (row.kind === "done") return at(row.at);
    if (row.kind === "planned") return `${at(row.at)}, ${lengthAndBlockers(store(), row.task, minutesOf(row.task, defaultMinutes(store())))}`;
    if (store().eventNotSent(row.event.id)) return `${at(row.at)}, Not saved yet`;
    return p.end > p.start ? `${at(row.at)} – ${at(Date.parse(row.event.ends_at!))}` : at(row.at);
  };

  return (
    <>
      <Show when={allDay()}>
        <ol class="tl" data-clock={store().timeFormat}><AllDayRows store={props.store} nav={props.nav} date={props.date} events={props.events} /></ol>
      </Show>
      <Show when={empty()}>
        <div class="tl-zoom" role="group" aria-label="Zoom">
          <IconButton size="sm" label="Zoom out" aria-disabled={zoom() === 0} onClick={() => zoomBy(-1)}><ZoomOut size={16} /></IconButton>
          <IconButton size="sm" label="Zoom in" aria-disabled={zoom() === ZOOMS.length - 1} onClick={() => zoomBy(1)}><ZoomIn size={16} /></IconButton>
        </div>
      </Show>
      <div class="day-hours" style={{ "min-height": `${boxHeight()}px` }} ref={(el) => { observer.observe(el); el.addEventListener("wheel", onWheel, { passive: false }); }}>
        <div class="tl" data-clock={store().timeFormat}>
          <For each={marks()}>{({ hour, height }) => <div class="tl-row day-mark" style={{ height: `${height}px` }} aria-hidden="true"><time>{at(instant(props.date, hour, 0, tz()).getTime())}</time><i /></div>}</For>
          <Show when={!empty()} fallback={<Show when={!allDay()}><p class="sr-only">{props.none}</p></Show>}>
            <div class="day-rows">
              <ol>
                <For each={props.rows}>{(row) => (
                  <Show when={placed().get(row)}>{(p) => (
                    <li class={`tl-row ${row.kind === "event" ? "tl-event" : row.kind}${row.kind === "event" && row.event.feed ? ` from-feed c-${row.event.feed.colour}` : ""}`} classList={{ beside: p().lane > 0 }}
                      style={box(p())} title={`${titleOf(row)}, ${when(p())}`} data-ref={row.kind === "event" ? `event:${row.event.id}` : `task:${row.task.id}`}>
                      <i />
                      <button type="button" class="tl-title" onClick={() => open(row)}
                        {...(row.kind === "planned" ? draggable(() => ({ type: "task", task_id: row.task.id, time_id: timeId(row.task) }), () => titleOf(row)) : {})}>{titleOf(row)}</button>
                      <Show when={row.kind === "done"}><span class="sr-only">done</span></Show>
                      <Show when={row.kind === "planned" && store().draftError(row.task.id)} fallback={<>
                        <Show when={row.kind !== "event" && row.task.source}>{(source) => <SourceLine store={props.store} source={source()} open />}</Show>
                        <Show when={row.kind === "event" && store().eventNotSent(row.event.id)} fallback={<small>{when(p())}</small>}>
                          {(why) => <small class="tl-not-sent" title={`Not saved yet: ${why()}`}>Not saved yet</small>}
                        </Show>
                      </>}>
                        <DraftNotice store={props.store} id={(row as { task: Task }).task.id} />
                      </Show>
                      <Show when={row.kind === "event" && parseFloat(box(p()).height) >= 2 * least() && row}>{(r) => <Place event={r().event} />}</Show>
                    </li>
                  )}</Show>
                )}</For>
              </ol>
              <For each={fitted().more}>{(m) => <MoreRows more={m} top={box({ ...m.hidden[0]!, start: m.start, lane: 0, lanes: 1 }).top} narrow={fits() > 0} time={(row) => at(row.at)} open={open} />}</For>
            </div>
          </Show>
        </div>
      </div>
    </>
  );
}

// The rows that don't fit side by side.
function MoreRows(props: { more: More<DayRow>; top: string; narrow: boolean; time: (row: DayRow) => string; open: (row: DayRow) => void }) {
  const [opened, setOpened] = createSignal(false);
  const label = () => `${props.more.hidden.length} more at ${props.time(props.more.hidden[0]!.item)}`;
  return (
    <Popover open={opened()} onOpenChange={setOpened} placement="bottom-end">
      <PopoverTrigger as="button" type="button" class="block-more" style={{ top: props.top, width: props.narrow ? `${MORE_STRIP - 4}px` : "calc(100% - 4px)" }} aria-label={label()}>+{props.more.hidden.length}</PopoverTrigger>
      <PopoverContent class="tl-slots w-60 p-1.5" arrowKeys aria-label={label()}>
        <For each={props.more.hidden}>{({ item }) => (
          <button type="button" class="tl-slot" onClick={() => { setOpened(false); props.open(item); }}>
            <span>{titleOf(item)}</span>
            <small>{props.time(item)}{item.kind === "missed" ? ", not done" : item.kind === "done" ? ", done" : ""}</small>
          </button>
        )}</For>
      </PopoverContent>
    </Popover>
  );
}
