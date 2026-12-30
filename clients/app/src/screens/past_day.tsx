import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { Link2, ZoomIn, ZoomOut } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { Task } from "../types";
import { attempt, finishTask } from "../notify";
import { isWontDo } from "../task_status";
import { instant, wallClock } from "../zone";
import { blockStyle, eventClass, fitLanes, hourName, hourRows, isShort, lanesThatFit, MIN_BLOCK_HEIGHT, MORE_STRIP, taskClass, visibleHours, type More, type Timed } from "../calendar";
import type { PastRow } from "../today_timeline";
import { clock, minutesOf, openEvent, workWindow } from "./today_timeline";
import { CheckButton } from "../ui/check-button";
import { IconButton } from "../ui/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { COARSE, useMedia } from "../ui/responsive";
import { SourceLine } from "../ui/source-line";

// The least height of an hour; below it the day scrolls.
const LEAST_HOUR = 20;
const GUTTER = 48;
const TOUCH_BLOCK = 44;
const ZOOMS = [1, 2, 4];

const titleOf = (row: PastRow) => (row.kind === "event" ? row.event.title : row.task.title) || "Untitled";

// A day that is over, drawn as the calendar draws a day: every hour has the
// same height, and a block starts at its time and is as tall as it is long.
// The hours share the pane's height.
export function PastDay(props: { store: Store; nav: Nav; date: string; rows: PastRow[]; loading: boolean }) {
  const store = useStore(props.store);
  const tz = () => store().pref("timezone") || undefined;
  const at = (ms: number) => clock(ms, store().timeFormat, tz());
  const coarse = useMedia(COARSE);
  const least = () => (coarse() ? TOUCH_BLOCK : undefined);
  const empty = () => !props.loading && !props.rows.length;

  // An event may run into the day from the one before, or out of it.
  const timed = createMemo<Timed<PastRow>[]>(() => {
    const first = instant(props.date, 0, 0, tz()).getTime(), last = instant(props.date, 23, 59, tz()).getTime();
    const within = (ms: number) => new Date(Math.min(Math.max(ms, first), last));
    return props.rows.map((row) => {
      const planned = row.kind !== "event" && !!row.task.scheduled_at && Date.parse(row.task.scheduled_at) === row.at;
      const end = row.kind === "event" ? Date.parse(row.event.ends_at || "") || row.at : planned ? row.at + minutesOf(row.task, store()) * 60_000 : row.at;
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
  // A block that starts late in the last hour may be taller than what is left of it.
  const tail = () => (timed().some((p) => wallClock(p.start, tz()).hour === hours().at(-1)) ? least() ?? MIN_BLOCK_HEIGHT : 0);
  const observer = new ResizeObserver(([entry]) => {
    const { width, height } = entry!.contentRect;
    setRoom((was) => ({ width, height: zoomed() === 1 ? height : was.height }));
  });
  onCleanup(() => observer.disconnect());
  const hourHeight = createMemo(() => Math.max(LEAST_HOUR, Math.floor(((room().height - tail()) / hours().length) * 4) / 4) * zoomed());
  const boxHeight = () => (zoomed() === 1 ? LEAST_HOUR : hourHeight()) * hours().length + tail();
  const marks = createMemo(() => hourRows(hours(), hourHeight()));

  const fitted = createMemo(() => fitLanes(timed(), room().width ? lanesThatFit(room().width - GUTTER) : Infinity, hourHeight(), least()));
  // The rows keep their elements, so a refresh doesn't move the focus.
  const placed = createMemo(() => new Map(fitted().placed.map((p) => [p.item, p])));
  const box = (p: Parameters<typeof blockStyle>[0]) => blockStyle(p, hours()[0]!, hourHeight(), tz(), least());
  const open = (row: PastRow) => { if (row.kind === "event") openEvent(props.store, props.nav, row.event); else props.nav.task(row.task.id); };
  const check = (task: Task) => { void (task.status === "done" ? attempt(() => props.store.reopenTask(task.id)) : finishTask(props.store, task.id)); };
  const when = (p: Timed<PastRow>) => {
    const row = p.item;
    if (row.kind === "missed") return `${at(row.at)}, not done`;
    if (row.kind === "done") return at(row.at);
    if (store().eventNotSent(row.event.id)) return `${at(row.at)}, Not saved yet`;
    return p.end > p.start ? `${at(row.at)} – ${at(Date.parse(row.event.ends_at!))}` : at(row.at);
  };

  return (
    <>
      <Show when={empty()}>
        <div class="tl-zoom" role="group" aria-label="Zoom">
          <IconButton size="sm" label="Zoom out" aria-disabled={zoom() === 0} onClick={() => zoomBy(-1)}><ZoomOut size={16} /></IconButton>
          <IconButton size="sm" label="Zoom in" aria-disabled={zoom() === ZOOMS.length - 1} onClick={() => zoomBy(1)}><ZoomIn size={16} /></IconButton>
        </div>
      </Show>
      <div class="day-hours" style={{ "min-height": `${boxHeight()}px` }} ref={(el) => { observer.observe(el); el.addEventListener("wheel", onWheel, { passive: false }); }}>
        <div class="week">
          <div class="gutter" aria-hidden="true">
            <For each={marks()}>{(m) => <div class="hour" style={{ height: `${m.height}px` }}>{hourName(m.hour, store().timeFormat)}</div>}</For>
          </div>
          <div class="col">
            <For each={marks()}>{(m) => <div class="hour" style={{ height: `${m.height}px` }} aria-hidden="true" />}</For>
            <Show when={!empty()} fallback={<p class="sr-only">Nothing was planned this day.</p>}>
              <ol>
                <For each={props.rows}>{(row) => (
                  <Show when={placed().get(row)}>{(p) => {
                    const short = () => !coarse() && isShort(p(), hourHeight());
                    const label = () => <><span class="n">{row.kind === "event" && row.event.feed ? <Link2 class="feed-mark" size={12} aria-hidden="true" /> : null}{titleOf(row)}</span><span class="t">{when(p())}</span></>;
                    return row.kind === "event" ? (
                      <li><button type="button" class={`block event${eventClass(row.event, store().tagColors)}`} classList={{ short: short(), "not-sent": !!store().eventNotSent(row.event.id) }}
                        style={box(p())} title={`${titleOf(row)}, ${when(p())}`} data-ref={`event:${row.event.id}`} onClick={() => open(row)}>{label()}</button></li>
                    ) : (
                      <li class={`block task${taskClass(row.task, store().tagColors, store().projects)}`} classList={{ done: row.kind === "done", missed: row.kind === "missed", short: short() }}
                        style={box(p())} title={`${titleOf(row)}, ${when(p())}`} data-ref={`task:${row.task.id}`}>
                        <CheckButton done={row.kind === "done"} wontDo={isWontDo(row.task)} label={titleOf(row)} onCheck={() => check(row.task)} />
                        <button type="button" class="open" onClick={() => open(row)}>{label()}</button>
                        <SourceLine store={props.store} source={row.task.source} open />
                      </li>
                    );
                  }}</Show>
                )}</For>
              </ol>
              <For each={fitted().more}>{(m) => <MoreRows more={m} top={box({ ...m.hidden[0]!, start: m.start, lane: 0, lanes: 1 }).top!} narrow={lanesThatFit(room().width - GUTTER) > 0} time={(row) => at(row.at)} open={open} />}</For>
            </Show>
          </div>
        </div>
      </div>
    </>
  );
}

// The blocks that don't fit side by side, in the list the calendar uses.
function MoreRows(props: { more: More<PastRow>; top: string; narrow: boolean; time: (row: PastRow) => string; open: (row: PastRow) => void }) {
  const [opened, setOpened] = createSignal(false);
  const label = () => `${props.more.hidden.length} more at ${props.time(props.more.hidden[0]!.item)}`;
  return (
    <Popover open={opened()} onOpenChange={setOpened} placement="bottom-end">
      <PopoverTrigger as="button" type="button" class="block-more" style={{ top: props.top, width: props.narrow ? `${MORE_STRIP - 4}px` : "calc(100% - 4px)" }} aria-label={label()}>+{props.more.hidden.length}</PopoverTrigger>
      <PopoverContent class="allday-list" arrowKeys aria-label={label()}>
        <For each={props.more.hidden}>{({ item }) => (
          <button type="button" class={`block ${item.kind === "event" ? "event" : "task"}${item.kind === "done" ? " done" : ""}`} onClick={() => { setOpened(false); props.open(item); }}>
            <span class="n">{titleOf(item)}</span>
            <span class="t">{props.time(item)}{item.kind === "missed" ? ", not done" : ""}</span>
          </button>
        )}</For>
      </PopoverContent>
    </Popover>
  );
}
