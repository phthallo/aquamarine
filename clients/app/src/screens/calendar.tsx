import { createSignal, createEffect, createMemo, on, onCleanup, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { Calendar, CalendarDay, CalendarEvent, Task } from "../types";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { attempt } from "../notify";
import { draggable } from "../dnd";
import { confirm } from "./confirm";
import { Field, LocationField } from "./shared_fields";
import { fmtFullDate, fmtRange, fmtTime, fmtWeekday, isoDate, parseTime } from "../format";
import { HOUR_HEIGHT, addDays, blockStyle, lanes, slotAt, visibleHours, weekStart, type Timed } from "../calendar";

type Mode = "day" | "week";
type Item = { kind: "event"; event: CalendarEvent } | { kind: "task"; task: Task };

// The view mode survives leaving and reopening the screen within a session.
let lastMode: Mode = "week";

export function CalendarView(props: { store: Store; nav: Nav }) {
  const store = useStore(props.store);
  const startsOnSunday = () => store().pref("week_start") === "sunday";
  const [mode, setMode] = createSignal<Mode>(lastMode);
  const [anchor, setAnchor] = createSignal(store().today?.date || isoDate(new Date()));
  const [data, setData] = createSignal<Calendar | null>(null);
  const [error, setError] = createSignal("");
  const [version, setVersion] = createSignal(0);

  const range = createMemo(() => {
    if (mode() === "day") return { from: anchor(), to: anchor() };
    const from = weekStart(anchor(), startsOnSunday());
    return { from, to: addDays(from, 6) };
  });
  const today = () => data()?.today || store().today?.date || isoDate(new Date());

  let generation = 0;
  createEffect(on([range, version, () => store().syncedAt], async () => {
    const mine = ++generation;
    const { from, to } = range();
    try {
      const next = await props.store.api.calendar(from, to);
      if (mine === generation) { setData(next); setError(""); }
    } catch (e) {
      if (mine === generation) setError((e as Error).message);
    }
  }));
  onCleanup(() => { generation++; });

  const reload = () => setVersion((v) => v + 1);
  const step = (by: number) => setAnchor(addDays(mode() === "day" ? anchor() : range().from, by * (mode() === "day" ? 1 : 7)));
  const switchMode = (next: Mode) => { lastMode = next; setMode(next); };

  const timed = (day: CalendarDay): Timed<Item>[] => {
    const out: Timed<Item>[] = [];
    for (const event of day.events) {
      if (event.all_day) continue;
      const start = parseTime(event.starts_at);
      const end = parseTime(event.ends_at);
      if (start && end) out.push({ item: { kind: "event", event }, start, end });
    }
    for (const task of day.scheduled) {
      const start = parseTime(task.scheduled_at);
      const end = parseTime(task.scheduled_end) || (start && new Date(start.getTime() + Number(task.duration_minutes || 30) * 60000));
      if (start && end) out.push({ item: { kind: "task", task }, start, end });
    }
    return out;
  };
  const columns = createMemo(() => (data()?.days || []).map((day) => ({ day, blocks: lanes(timed(day)) })));
  const hours = createMemo(() => visibleHours(data()?.hours || [], columns().flatMap((c) => c.blocks)));
  const firstHour = () => hours()[0] ?? 8;

  const title = () => {
    const a = localDate(range().from);
    const b = localDate(range().to);
    if (mode() === "day") return fmtFullDate(a);
    return fmtRange(a, b);
  };

  const editEvent = (options: EventEditorOptions) => {
    const locations = (data()?.days || []).flatMap((d) => d.events.map((e) => e.location || ""));
    eventEditor(props.store, { ...options, locations }).then((changed) => { if (changed) reload(); });
  };
  const open = (item: Item) => {
    if (item.kind === "task") props.nav.task(item.task.id);
    else editEvent({ event: item.event });
  };
  // A click on the column's empty space starts an hour-long event there.
  const onColumnClick = (e: MouseEvent, ymd: string) => {
    if ((e.target as HTMLElement).closest(".block")) return;
    const col = e.currentTarget as HTMLElement;
    const start = slotAt(ymd, e.clientY - col.getBoundingClientRect().top, firstHour());
    editEvent({ start, end: new Date(start.getTime() + 3600000) });
  };
  const newEvent = () => {
    const [hh, mm] = store().pref("work_start").split(":").map(Number);
    const start = localDate(mode() === "day" ? anchor() : today());
    start.setHours(hh || 9, mm || 0);
    editEvent({ start, end: new Date(start.getTime() + 3600000) });
  };

  const hourLabel = (h: number) => {
    if (store().timeFormat !== "12h") return String(h).padStart(2, "0");
    return `${h % 12 || 12}${h < 12 ? "am" : "pm"}`;
  };

  return (
    <>
      <header>
        <h1>{title()}</h1>
        <div class="actions">
          <div class="segment" role="group" aria-label="View">
            <button type="button" aria-pressed={mode() === "day"} onClick={() => switchMode("day")}>Day</button>
            <button type="button" aria-pressed={mode() === "week"} onClick={() => switchMode("week")}>Week</button>
          </div>
          <Button size="sm" variant="ghost" aria-label={mode() === "day" ? "Previous day" : "Previous week"} onClick={() => step(-1)}>‹</Button>
          <Button size="sm" variant="ghost" onClick={() => setAnchor(today())}>Today</Button>
          <Button size="sm" variant="ghost" aria-label={mode() === "day" ? "Next day" : "Next week"} onClick={() => step(1)}>›</Button>
          <Button size="sm" variant="outline" onClick={newEvent}>New event</Button>
        </div>
      </header>
      <Show when={data()} fallback={<div class="empty">{error() || "Loading"}</div>}>
        <div class="week-wrap">
          <div class="week" style={{ "grid-template-columns": `48px repeat(${columns().length}, 1fr)` }}>
            <div class="head" />
            <For each={columns()}>{({ day }) => (
              <div class={`head${day.date === today() ? " today" : ""}`}>
                {fmtWeekday(localDate(day.date))}<small>{Number(day.date.slice(8))}</small>
              </div>
            )}</For>
            <div class="gutter" />
            <For each={columns()}>{({ day }) => (
              <div class="allday">
                <For each={day.events.filter((e) => e.all_day)}>{(event) => (
                  <button type="button" class="block event" title={event.title} onClick={() => open({ kind: "event", event })}>{event.title}</button>
                )}</For>
                <For each={day.due}>{(task) => (
                  <button type="button" class="block" title={`Due: ${task.title}`} onClick={() => props.nav.task(task.id)} {...draggable({ type: "task", task_id: task.id }, task.title)}>{task.title}</button>
                )}</For>
              </div>
            )}</For>
            <div class="gutter">
              <For each={hours()}>{(h) => <div class="hour" style={{ height: `${HOUR_HEIGHT}px`, border: "0" }}>{hourLabel(h)}</div>}</For>
            </div>
            <For each={columns()}>{({ day, blocks }) => (
              <div
                class={`col${day.date === today() ? " today" : ""}`}
                data-date={day.date}
                style={{ height: `${hours().length * HOUR_HEIGHT}px` }}
                onClick={(e) => onColumnClick(e, day.date)}
              >
                <For each={hours()}>{() => <div class="hour" />}</For>
                <For each={blocks}>{(block) => (
                  <button
                    type="button"
                    class={block.item.kind === "event" ? "block event" : `block${block.item.kind === "task" && block.item.task.status === "done" ? " done" : ""}`}
                    style={blockStyle(block, firstHour())}
                    title={block.item.kind === "event" ? block.item.event.title : block.item.task.title}
                    onClick={() => open(block.item)}
                    {...(block.item.kind === "task" ? draggable({ type: "task", task_id: block.item.task.id }, block.item.task.title) : {})}
                  >
                    <span class="n">{block.item.kind === "event" ? block.item.event.title : block.item.task.title}</span>
                    <span class="t">{fmtTime(block.start.toISOString(), store().timeFormat)}</span>
                  </button>
                )}</For>
              </div>
            )}</For>
          </div>
        </div>
        <Show when={error()}><div class="empty">{error()}</div></Show>
      </Show>
    </>
  );
}

// Midnight of a YYYY-MM-DD in the device's clock.
function localDate(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export interface EventEditorOptions {
  event?: CalendarEvent;
  start?: Date;
  end?: Date;
  // Locations of the events on screen, offered as suggestions.
  locations?: string[];
}

// Edits one event, or makes one at `start`..`end`. Resolves true once the
// event was saved or deleted, false when the dialog was dismissed.
export function eventEditor(store: Store, options: EventEditorOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const dispose = render(() => {
      const close = (result: boolean) => {
        queueMicrotask(dispose);
        resolve(result);
      };
      return (
        <Dialog open onOpenChange={(next) => { if (!next) close(false); }}>
          <DialogContent class="event-editor">
            <EventEditor store={store} options={options} onClose={close} />
          </DialogContent>
        </Dialog>
      );
    }, document.createElement("div"));
  });
}

function EventEditor(props: { store: Store; options: EventEditorOptions; onClose: (result: boolean) => void }) {
  const existing = props.options.event;
  const [title, setTitle] = createSignal(existing?.title || "");
  const [starts, setStarts] = createSignal(toLocalInput(existing ? parseTime(existing.starts_at) : props.options.start));
  const [ends, setEnds] = createSignal(toLocalInput(existing ? parseTime(existing.ends_at) : props.options.end));
  const [allDay, setAllDay] = createSignal(existing?.all_day === true);
  const [location, setLocation] = createSignal(existing?.location || "");
  const [meetingUrl, setMeetingUrl] = createSignal(existing?.meeting_url || "");
  const [status, setStatus] = createSignal("");
  let titleInput!: HTMLInputElement;

  function attrs(): Partial<CalendarEvent> {
    return {
      title: title().trim(),
      starts_at: new Date(starts()).toISOString(),
      ends_at: new Date(ends()).toISOString(),
      all_day: allDay(),
      location: location().trim() || null,
      meeting_url: meetingUrl().trim() || null
    };
  }

  async function save() {
    if (!title().trim()) { titleInput.focus(); return; }
    if (!starts() || !ends()) return;
    setStatus("Saving");
    const ok = await attempt(() => {
      const a = attrs();
      return existing ? props.store.api.updateEvent(existing.id, a) : props.store.api.createEvent(a);
    });
    setStatus("");
    if (ok) props.onClose(true);
  }

  async function remove() {
    if (!(await confirm(`Delete “${existing!.title}”?`, { action: "Delete", danger: true }))) return;
    if (await attempt(() => props.store.api.deleteEvent(existing!.id))) props.onClose(true);
  }

  return (
    <form
      class="stack"
      novalidate
      onSubmit={(e) => { e.preventDefault(); save(); }}
      onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } }}
    >
      <DialogTitle>{existing ? "Event" : "New event"}</DialogTitle>
      <Field id="event-title" label="Title">
        <input ref={titleInput} id="event-title" type="text" value={title()} onInput={(e) => setTitle(e.currentTarget.value)} autofocus maxlength="300" autocomplete="off" />
      </Field>
      <div class="form-grid">
        <Field id="event-starts_at" label="Starts">
          <input id="event-starts_at" type="datetime-local" value={starts()} onInput={(e) => setStarts(e.currentTarget.value)} />
        </Field>
        <Field id="event-ends_at" label="Ends">
          <input id="event-ends_at" type="datetime-local" value={ends()} onInput={(e) => setEnds(e.currentTarget.value)} />
        </Field>
        <LocationField store={props.store} prefix="event" value={location()} onInput={setLocation} seen={props.options.locations} />
        <Field id="event-meeting_url" label="Meeting link">
          <input id="event-meeting_url" type="url" value={meetingUrl()} placeholder="https://meet.google.com/abc-defg-hij" onInput={(e) => setMeetingUrl(e.currentTarget.value)} />
        </Field>
      </div>
      <label class="check"><input type="checkbox" checked={allDay()} onChange={(e) => setAllDay(e.currentTarget.checked)} /> All day</label>
      <Show when={existing && existing.source && existing.source !== "aquamarine"}>
        <p class="muted">From {existing!.source}. Changes here do not reach that calendar.</p>
      </Show>
      <div class="form-actions">
        <Button type="submit">{existing ? "Save" : "Add"}</Button>
        <Show when={existing}><Button variant="ghost" onClick={remove}>Delete</Button></Show>
        <Button variant="ghost" onClick={() => props.onClose(false)}>Cancel</Button>
        <span class="muted">{status()}</span>
      </div>
    </form>
  );
}

// A datetime-local value in the device's clock, or blank.
function toLocalInput(d: Date | null | undefined): string {
  if (!d || Number.isNaN(d.getTime())) return "";
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}

export function calendarScreen(store: Store, nav: Nav): Screen {
  return mountScreen(() => <CalendarView store={store} nav={nav} />, "page wide");
}
