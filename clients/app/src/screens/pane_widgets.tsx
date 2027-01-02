import { createSignal, createEffect, createMemo, For, Show, Suspense, on, onCleanup } from "solid-js";
import { lazy } from "../lazy";
import { render as mount } from "solid-js/web";
import { useNow, useStore } from "../solid";
import type { Store } from "../store";
import { OpenButton, WidgetMenu, type WidgetProps } from "./widgets";
import type { Calendar, CalendarEvent, Page, Routine, RoutineStep, Task } from "../types";
import { addDays } from "../calendar";
import type { Widget } from "../layout";
import type { CalendarWidgetSettings } from "./calendar";
import { attempt } from "../notify";
import { draggable } from "../dnd";
import { editedAt, fmtFullDate, fmtMonth, fmtRelative, fmtSecondsShort, fmtTime, fmtWeekday, noteTitle } from "../format";
import { todayOf } from "../needs";
import { wallClock } from "../zone";
import { outline } from "../markdown";
import { byDue } from "./task_row";
import { ownedTasks } from "../views/task_filters";
import { CalendarCheck } from "lucide-solid";
import { projectTasks } from "../project_tasks";
import { openRecord } from "./open_reference";
import { WeekCard } from "./week_card";
import { tagRoute } from "./routes";
import { tagChipClass, taskDay } from "../views/task_day";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { EmptyState, NothingMatches } from "~/ui/empty-state";
import { WidgetBody, WidgetEmpty, WidgetFailed } from "~/ui/widget";
import { glideTo } from "~/lib/glide";
import { Stepper } from "~/ui/stepper";
import { isClosed } from "../task_status";
import { timeId, timesOf } from "../task_times";
import { atLeast, COARSE, rowsThatFit, useBox, useMedia } from "~/ui/responsive";
import { monthLayout } from "./month_fit";
import { einkOn, onDisplayChange } from "../eink";
import { textScale } from "../text_size";
import "../styles/later/pane_widgets.css";

const CalendarView = lazy(() => import("./calendar").then((m) => ({ default: m.CalendarView })));
const CalendarWidgetItems = lazy(() => import("./calendar").then((m) => ({ default: m.CalendarWidgetItems })));
const ZoneDialog = lazy(() => import("./calendar").then((m) => ({ default: m.ZoneDialog })));
const LinkGraphWidget = lazy(() => import("./link_graph_widget").then((m) => ({ default: m.LinkGraphWidget })));

export function pickRecord(store: Store, needs: "page" | "task" | "routine", title?: string): Promise<Partial<Widget> | null> {
  const noun = needs === "page" ? "note" : needs;
  const asks = title ?? `Pin a ${noun}`;
  // A daily note's title is its ISO date; it reads as "Sun 13 Dec" and still matches the date typed.
  const items = needs === "page" ? (store.pageList as Page[]).filter((p) => !title || !p.locked).map((p) => ({ id: p.id, label: noteTitle(p), match: p.title, field: "page_id" as const }))
    : needs === "task" ? (store.openTasks as Task[]).map((t) => ({ id: t.id, label: t.title, match: t.title, field: "task_id" as const }))
    : store.routineList.map((r) => ({ id: r.id, label: r.name, match: r.name, field: "routine_id" as const }));
  return new Promise((resolve) => {
    const dispose = mount(() => {
      const [query, setQuery] = createSignal("");
      const shown = createMemo(() => {
        const q = query().trim().toLowerCase();
        return items.filter((i) => !q || i.label.toLowerCase().includes(q) || i.match.toLowerCase().includes(q)).slice(0, 12);
      });
      const close = (value: Partial<Widget> | null) => {
        queueMicrotask(dispose);
        resolve(value);
      };
      const [selected, setSelected] = createSignal(0);
      const pick = (at: number) => {
        const item = shown()[at];
        if (item) close({ [item.field]: item.id });
      };
      const onKey = (e: KeyboardEvent) => {
        const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
        if (step && shown().length) {
          e.preventDefault();
          setSelected((at) => (at + step + shown().length) % shown().length);
        } else if (e.key === "Enter") {
          e.preventDefault();
          pick(selected());
        }
      };
      return (
        <Dialog open onOpenChange={(open) => { if (!open) close(null); }}>
          <DialogContent variant="launcher" class="palette">
            <DialogTitle class="sr-only">{asks}</DialogTitle>
            <input
              type="search" enterkeyhint="search" placeholder={asks} aria-label={asks} role="combobox" aria-expanded="true" aria-controls="record-picker-list"
              aria-activedescendant={shown().length ? `record-picker-opt-${selected()}` : undefined}
              value={query()} onInput={(e) => { setQuery(e.currentTarget.value); setSelected(0); }} onKeyDown={onKey}
              ref={(el) => queueMicrotask(() => el.focus())}
            />
            <ul id="record-picker-list" role="listbox" aria-label="Results">
              <For each={shown()} fallback={<li class="none [&>.empty]:p-0!" role="presentation">{items.length ? <NothingMatches words={query()} /> : <EmptyState size="line" title={`No ${noun}s yet`} />}</li>}>{(i, at) => (
                <li id={`record-picker-opt-${at()}`} role="option" aria-selected={at() === selected()} onClick={() => pick(at())} onMouseMove={() => setSelected(at())}>{i.label}</li>
              )}</For>
            </ul>
          </DialogContent>
        </Dialog>
      );
    }, document.createElement("div"));
  });
}

// Loads the page body once so the outline and links can read it. The
// store's change event re-runs whatever reads the page. `again` loads one that
// didn't load.
function useActivePage(props: WidgetProps) {
  const store = useStore(props.store);
  const page = () => {
    const id = props.view().pageId;
    return id ? (store().pages.get(id) as Page | undefined) || null : null;
  };
  const [failed, setFailed] = createSignal<string>();
  const load = (id: string) => props.store.loadPage(id).then(() => { setFailed(); }, () => { setFailed(id); });
  createEffect(() => {
    const now = page();
    if (!now || now.body != null || now.loading) return;
    now.loading = true;
    void load(now.id);
  });
  const again = () => { const now = page(); return now && now.body == null && failed() === now.id ? () => load(now.id) : undefined; };
  return { store, page, again };
}

const MAIN_HEADINGS = ".workspace .main .doc .prose :is(h1, h2, h3)";
// A heading this far below the top of the note's scroll area still counts
// as the one being read.
const READING_LINE = 48;

// The index of the heading of the section being read in the main view: the
// last one above the reading line, or the first while none is.
function readingHeading() {
  const heads = document.querySelectorAll(MAIN_HEADINGS);
  if (!heads.length) return -1;
  const top = (heads[0].closest(".main")?.getBoundingClientRect().top ?? 0) + READING_LINE;
  let at = 0;
  heads.forEach((h, i) => { if (h.getBoundingClientRect().top <= top) at = i; });
  return at;
}

export function TocWidget(props: WidgetProps) {
  const { page, again } = useActivePage(props);
  const heads = () => { const p = page(); return p?.body == null ? [] : outline(p.body); };
  const [current, setCurrent] = createSignal(-1);
  let frame = 0;
  const track = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; setCurrent(readingHeading()); });
  };
  document.addEventListener("scroll", track, true);
  onCleanup(() => { document.removeEventListener("scroll", track, true); cancelAnimationFrame(frame); });
  createEffect(on(heads, track));
  function jump(e: MouseEvent, index: number) {
    e.preventDefault();
    const heading = document.querySelectorAll<HTMLElement>(MAIN_HEADINGS)[index];
    if (!heading) return;
    glideTo(heading);
    // Picked with the keyboard, the next key is for the note: the caret goes
    // there, or in Read mode the focus.
    if (e.detail) return;
    const editor = heading.closest<HTMLElement>("[contenteditable]");
    if (!editor) heading.tabIndex = -1;
    (editor ?? heading).focus({ preventScroll: true });
    if (editor) getSelection()?.collapse(heading, 0);
  }
  return (
    <WidgetBody>
      <Show when={page()} fallback={<WidgetEmpty text="No note open" />}>{(p) => (
        <Show when={heads().length} fallback={<Show when={again()} fallback={<WidgetEmpty text={p().body == null ? "Loading" : "No headings yet"} />}>{(load) => <WidgetFailed text="The note didn't load" retry={load()} />}</Show>}>
          <nav class="toc" classList={{ long: heads().length > 8 }}>
            <For each={heads()}>{(h, i) => (
              <a href="#" class={`l${h.level}`} aria-current={i() === current() ? "location" : undefined} onClick={(e) => jump(e, i())}>{h.text}</a>
            )}</For>
          </nav>
        </Show>
      )}</Show>
    </WidgetBody>
  );
}

export function LinksWidget(props: WidgetProps) {
  const { page, again } = useActivePage(props);
  return <LinkGraphWidget store={props.store} nav={props.nav} page={page} config={props.config} tools={props.tools} head={props.head} again={again()} />;
}

export function TagsWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const counts = createMemo(() => {
    const counts = new Map<string, number>();
    for (const t of store().tasks.values()) for (const name of t.tags || []) counts.set(name, (counts.get(name) || 0) + 1);
    for (const p of store().pages.values() as Iterable<Page>) for (const name of p.tags || []) counts.set(name, (counts.get(name) || 0) + 1);
    return [...counts.entries()].filter(([name]) => !store().heldTags.has(name)).sort(([a], [b]) => a.localeCompare(b));
  });
  // A compact tile lists tags by name; a wider one puts the most used first,
  // larger, in three steps of size.
  const ranked = () => atLeast(props.size(), "medium");
  const shown = createMemo(() => (ranked() ? [...counts()].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)) : counts()));
  const most = () => Math.max(1, ...counts().map(([, n]) => n));
  const weight = (n: number) => (!ranked() ? 1 : n / most() > 0.66 ? 3 : n / most() > 0.33 ? 2 : 1);
  return (
    <WidgetBody>
      <Show when={counts().length} fallback={<WidgetEmpty text="No tags yet" />}>
        <div class="tag-cloud">
          <For each={shown()}>{([name, n]) => (
            <button type="button" class={tagChipClass(store().tagColors[name])} data-weight={weight(n)} data-tag-menu={name} onClick={() => props.nav.open(tagRoute(name))} {...draggable({ type: "route", route: tagRoute(name) }, `#${name}`)}><span class="name">{name}</span><span class="count">{n}</span></button>
          )}</For>
        </div>
      </Show>
    </WidgetBody>
  );
}

function shiftMonth(month: string, by: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + by, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

// The calendar's events by day over `range`, fetched again when the range
// changes or a sync lands. Tasks come from the store instead, so edits show
// at once.
function useEvents(store: Store, range: () => [string, string]) {
  const s = useStore(store);
  const [events, setEvents] = createSignal(new Map<string, CalendarEvent[]>());
  const syncedAt = createMemo(() => s().syncedAt?.getTime());
  // False until the first fetch answers, so "nothing here" isn't said early.
  const [loaded, setLoaded] = createSignal(false);
  // An answer shows unless a later one for the same days already has, so
  // syncs landing one after another do not hold the events back.
  let generation = 0;
  let answered = 0;
  let asked = "";
  let disposed = false;
  const show = (calendar: Calendar) => { setEvents(new Map(calendar.days.map((d) => [d.date, d.events]))); setLoaded(true); };
  async function load() {
    const mine = ++generation;
    const [from, to] = range();
    const key = `${from}:${to}`;
    if (key !== asked) {
      answered = 0;
      asked = key;
      // This device's copy of these days shows until the server answers.
      const kept = store.keptCalendar(from, to);
      if (kept) show(kept);
    }
    try {
      const calendar = await store.calendar(from, to);
      if (!disposed && asked === key && mine > answered) { answered = mine; show(calendar); }
    } catch {
      // Events stay as last fetched; the status bar reports the sync error.
    }
  }
  // A memo, as `on` reruns whenever an accessor's sources change, and range() reads the store.
  const span = createMemo(() => range().join());
  createEffect(on([span, syncedAt], load));
  onCleanup(() => { disposed = true; });
  return { events, loaded, reload: load };
}

function monthRange(month: string): [string, string] {
  const [y, m] = month.split("-").map(Number);
  return [`${month}-01`, `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`];
}

// The widget's own month, or the calendar screen's day, 3 days or week with
// that screen's settings. All of them are kept in the widget's config.
export function CalendarWidget(props: WidgetProps) {
  const [settings, setSettings] = createSignal<CalendarWidgetSettings>({ ...props.config.calendar });
  const set = (patch: CalendarWidgetSettings) => {
    const next: CalendarWidgetSettings = { ...settings(), ...patch };
    for (const key of Object.keys(next) as (keyof CalendarWidgetSettings)[]) if (next[key] === undefined) delete next[key];
    setSettings(next);
    props.config.calendar = next as NonNullable<Widget["calendar"]>;
    props.tools.save();
  };
  const [zoneOpen, setZoneOpen] = createSignal(false);
  const timed = () => { const m = settings().mode; return m && m !== "month" ? m : null; };
  return (
    <>
      <WidgetMenu head={props.head}>
        <CalendarWidgetItems store={props.store} settings={settings()} set={set} onZone={() => setZoneOpen(true)} />
      </WidgetMenu>
      <Show when={zoneOpen()}>
        <Suspense><ZoneDialog store={props.store} open onOpenChange={setZoneOpen} value={settings().zone} onChange={(zone) => set({ zone })} /></Suspense>
      </Show>
      <Show when={timed()} fallback={<MonthCalendar {...props} />}>{(mode) => (
        <div class="widget-body screen">
          <OpenButton head={props.head} label="Open calendar" onOpen={() => props.nav.open("calendar")} />
          <Suspense fallback={<WidgetEmpty text="Loading" />}>
            <div class="page wide calendar-page">
              <CalendarView store={props.store} nav={props.nav} settings={{ get: () => ({ ...settings(), mode: mode() }), set }} />
            </div>
          </Suspense>
        </div>
      )}</Show>
    </>
  );
}

function MonthCalendar(props: WidgetProps) {
  const store = useStore(props.store);
  const today = () => todayOf(store());
  const [month, setMonth] = createSignal(today().slice(0, 7));
  const weekStart = () => (store().pref("week_start") === "sunday" ? 0 : 1);
  const first = () => { const [y, m] = month().split("-").map(Number); return new Date(y, m - 1, 1); };
  const { events } = useEvents(props.store, () => monthRange(month()));
  // Each day's events and open top-level tasks, as one-line items.
  const items = createMemo(() => {
    const byDay = new Map<string, DayItem[]>();
    const add = (d: string, item: DayItem) => byDay.set(d, [...(byDay.get(d) || []), item]);
    for (const [d, list] of events()) for (const e of list) add(d, { title: e.title || "Untitled", time: e.all_day ? "" : store().clock(e.starts_at), rank: eventRank(e) });
    for (const t of openTimes(store())) {
      const d = taskDay(t, store().pref("timezone"));
      if (d) add(d, { title: t.title, time: hasTime(t) ? store().clock(t.scheduled_at!) : "", rank: taskRank(t) });
    }
    for (const list of byDay.values()) list.sort(byRank);
    return byDay;
  });
  // The items from today on, in this month.
  const coming = createMemo(() => {
    const from = today() > monthRange(month())[0] ? today() : monthRange(month())[0];
    return [...items().entries()].filter(([d]) => d >= from && d.slice(0, 7) === month()).sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([d, list]) => list.map((item) => ({ day: d, ...item }))).slice(0, 30);
  });
  const dayName = (ymd: string) => { const [y, m, d] = ymd.split("-").map(Number); return `${fmtWeekday(new Date(y, m - 1, d))} ${d}`; };
  const openDay = (ymd: string) => props.nav.open("calendar", { filter: { date: ymd } });
  const cells = () => {
    const [y, m] = month().split("-").map(Number);
    const lead = (first().getDay() - weekStart() + 7) % 7;
    const days = new Date(y, m, 0).getDate();
    const out: (string | null)[] = Array.from({ length: lead }, () => null);
    for (let d = 1; d <= days; d++) out.push(`${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
    while (out.length % 7) out.push(null);
    return out;
  };
  const names = () => (weekStart() === 0 ? ["S", "M", "T", "W", "T", "F", "S"] : ["M", "T", "W", "T", "F", "S", "S"]);
  let roomEl: HTMLDivElement | undefined;
  const room = useBox(() => roomEl);
  const coarse = useMedia(COARSE);
  // E-ink text is larger (eink.ts).
  const lineHeight = () => (einkOn() ? 20 : 16);
  const [usual, setUsual] = createSignal(lineHeight());
  onCleanup(onDisplayChange(() => setUsual(lineHeight())));
  const line = () => usual() * textScale();
  const layout = createMemo(() => monthLayout({ ...room(), line: line(), weeks: cells().length / 7, items: coming().length, full: props.size() === "full", touch: coarse(), scale: textScale() }));
  const oneWeek = () => layout().shape !== "month";
  // The week holding today in this month, else the month's first week.
  const week = () => {
    const from = today().slice(0, 7) === month() ? today() : `${month()}-01`;
    const [y, m, d] = from.split("-").map(Number);
    const start = addDays(from, -((new Date(y, m - 1, d).getDay() - weekStart() + 7) % 7));
    return Array.from({ length: 7 }, (_, i) => addDays(start, i));
  };
  // How many of a day's `count` items its button names, before "+N".
  const named = (count: number) => (count > layout().lines ? Math.max(0, layout().lines - 1) : count);
  // A day's date and the items drawn in it, or how many there are.
  const dayLabel = (ymd: string) => {
    const list = items().get(ymd) ?? [];
    const names = list.slice(0, named(list.length)).map((item) => item.title);
    const rest = list.length - names.length;
    return [fmtFullDate(new Date(`${ymd}T00:00`)), ...names, rest && (names.length ? `${rest} more` : rest === 1 ? "1 item" : `${rest} items`)].filter(Boolean).join(", ");
  };
  // The days are one Tab stop: the one last focused, else today, else the first.
  const [focused, setFocused] = createSignal("");
  const drawn = createMemo(() => (oneWeek() ? week() : cells().filter((d) => d !== null)));
  const stop = () => [focused(), today()].find((d) => drawn().includes(d)) ?? drawn()[0];
  const dayKey = (e: KeyboardEvent & { currentTarget: HTMLElement }) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const row = layout().shape === "strip" ? 1 : 7;
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -row, ArrowDown: row }[e.key];
    const ymd = (e.target as Element).closest<HTMLElement>("[data-ref]")?.dataset.ref?.slice(4);
    if (!by || !ymd) return;
    e.preventDefault();
    e.currentTarget.querySelector<HTMLElement>(`[data-ref="day:${addDays(ymd, by)}"]`)?.focus();
  };
  const dayButton = (ymd: string, label?: () => string | false) => (
    <button
      class={[ymd === today() ? "today" : "", items().has(ymd) ? "busy" : ""].join(" ").trim()}
      aria-label={dayLabel(ymd)}
      tabIndex={stop() === ymd ? 0 : -1}
      onFocus={() => setFocused(ymd)}
      onClick={() => openDay(ymd)}
      {...draggable({ type: "route", route: "tasks/list", filter: { from: ymd, to: ymd } }, ymd)}
      data-ref={`day:${ymd}`}
    >
      <Show when={label?.()}>{(name) => <span class="dow">{name()}</span>}</Show>
      <span class="n">{Number(ymd.slice(8))}</span>
      <Show when={layout().lines > 0 && items().get(ymd)}>{(list) => (
        <span class="cal-items" aria-hidden="true">
          <For each={list().slice(0, named(list().length))}>{(item) => <span class="cal-item" title={item.title}>{item.title}</span>}</For>
          <Show when={list().length > named(list().length)}><span class="cal-more">+{list().length - named(list().length)}</span></Show>
        </span>
      )}</Show>
    </button>
  );
  return (
    <WidgetBody class="cal-widget">
      <OpenButton head={props.head} label="Open calendar" onOpen={() => props.nav.open("calendar")} />
      <div class="cal-head">
        <span class="cal-title">{fmtMonth(first())} {first().getFullYear()}</span>
        <Stepper unit="month" onStep={(d) => setMonth(shiftMonth(month(), d))}>
          {/* The column of days already shows today; the arrows need the room.
              Not for a layout picked by height, which this line changes. */}
          <Show when={layout().shape !== "strip" || month() !== today().slice(0, 7)}>
            <Button size="sm" variant="ghost" class="cal-today" onClick={() => setMonth(today().slice(0, 7))}>
              <CalendarCheck size={16} aria-hidden="true" /><span>Today</span>
            </Button>
          </Show>
        </Stepper>
      </div>
      <div class="cal-month" ref={roomEl} data-agenda={layout().agenda}
        classList={{ "cal-small": layout().small || layout().number < 20, "cal-dots": layout().dots, "cal-full": layout().lines > 0 }}
        style={{ "--cal-row": `${layout().row}px`, "--cal-number": `${layout().number}px`, "--cal-gap": `${layout().gap}px`, "--cal-line": `${line()}px` }}>
        <Show when={oneWeek()} fallback={
          <div class="cal-grid" onKeyDown={dayKey}>
            <Show when={layout().weekdays}><For each={names()}>{(n) => <span class="dow">{n}</span>}</For></Show>
            <For each={cells()}>{(ymd) => <Show when={ymd} fallback={<span />}>{(day) => dayButton(day())}</Show>}</For>
          </div>
        }>
          <div class={layout().shape === "strip" ? "cal-strip" : "cal-grid"} onKeyDown={dayKey}>
            <For each={week()}>{(ymd, i) => dayButton(ymd, () => layout().weekdays && names()[i()])}</For>
          </div>
        </Show>
        <Show when={layout().agenda !== "none"}>
          <ul class="cal-agenda">
            <For each={coming()}>{(item, i) => (
              <li><button type="button" aria-label={[dayName(item.day), item.title, item.time].filter(Boolean).join(" ")} onClick={() => openDay(item.day)}>
                <span class="day">{coming()[i() - 1]?.day === item.day ? "" : dayName(item.day)}</span><span class="title" title={item.title}>{item.title}</span><Show when={item.time}><span class="time">{item.time}</span></Show>
              </button></li>
            )}</For>
          </ul>
        </Show>
      </div>
    </WidgetBody>
  );
}

interface DayItem { title: string; time: string; rank: string }

// The order of a day's items: all-day events, then events and tasks by start
// time, then tasks with no time. A task scheduled by date alone has none.
const hasTime = (t: Task) => !!t.scheduled_at && t.scheduled_at.length > 10;
const eventRank = (e: CalendarEvent) => (e.all_day ? "" : new Date(e.starts_at).toISOString());
const taskRank = (t: Task) => (hasTime(t) ? new Date(t.scheduled_at!).toISOString() : "~");
const byRank = (a: { rank: string }, b: { rank: string }) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0);

// The open top-level tasks, once for each of their open times, or once
// without a time.
const openTimes = (s: Store) => ([...s.tasks.values()] as Task[]).filter((t) => !t.parent_id).flatMap((t) => (t.scheduled_at ? timesOf(t) : t)).filter((t) => !isClosed(t));

// Today and the six days after it: each day's events, then its open tasks.
// Tasks come from the store so edits show at once; events are fetched.
export function WeekWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const today = () => todayOf(store());
  const dates = () => Array.from({ length: 7 }, (_, i) => addDays(today(), i));
  const { events, loaded, reload } = useEvents(props.store, () => [today(), addDays(today(), 6)]);
  // As the calendar does: an extension's event opens its record.
  function openEvent(e: CalendarEvent) {
    if (e.extension_id && e.record_id) openRecord(props.store, props.nav, e.extension_id, e.record_id);
    else void import("./calendar").then((m) => m.eventEditor(props.store, { event: e })).then((changed) => { if (changed) reload(); });
  }
  const tasks = createMemo(() => {
    const byDay = new Map<string, Task[]>();
    for (const t of openTimes(store())) {
      const d = taskDay(t, store().pref("timezone"));
      if (d) byDay.set(d, [...(byDay.get(d) || []), t]);
    }
    return byDay;
  });
  const label = (ymd: string) => {
    const [y, m, d] = ymd.split("-").map(Number);
    return { dow: fmtWeekday(new Date(y, m - 1, d)), date: d };
  };
  const taskTime = (t: Task) => (hasTime(t) ? store().clock(t.scheduled_at!) : "");
  const empty = (ymd: string) => !(events().get(ymd) || []).length && !(tasks().get(ymd) || []).length;
  type Item = { rank: string } & ({ event: CalendarEvent; task?: never } | { task: Task; event?: never });
  const items = (ymd: string): Item[] =>
    [...(events().get(ymd) || []).map((event) => ({ event, rank: eventRank(event) })), ...(tasks().get(ymd) || []).map((task) => ({ task, rank: taskRank(task) }))]
      .sort(byRank);
  // A compact tile shows two all-day events a day; the rest count as one
  // "+N more" line in their place, above the timed items.
  const compact = () => props.size() === "compact";
  const ALL_DAY_SHOWN = 2;
  const shown = (ymd: string): (Item | { more: number })[] => {
    const all = items(ymd);
    const allDay = all.filter((item) => item.event?.all_day).length;
    if (!compact() || allDay <= ALL_DAY_SHOWN) return all;
    return [...all.slice(0, ALL_DAY_SHOWN), { more: allDay - ALL_DAY_SHOWN }, ...all.slice(allDay)];
  };
  const openDay = (ymd: string) => props.nav.open("tasks/list", { filter: { from: ymd, to: ymd } });
  return (
    <WidgetBody>
    <OpenButton head={props.head} label="Open calendar" onOpen={() => props.nav.open("calendar")} />
    <div class="this-week fill-rows" classList={{ compact: compact() }}>
      <For each={dates()}>{(ymd) => (
        <section class="wday" classList={{ today: ymd === today(), free: empty(ymd) }}>
          <button
            type="button"
            class="wday-head"
            aria-label={fmtFullDate(new Date(`${ymd}T00:00`))}
            onClick={() => openDay(ymd)}
            {...draggable({ type: "route", route: "tasks/list", filter: { from: ymd, to: ymd } }, ymd)}
            data-ref={`day:${ymd}`}
          >
            <span class="dow">{label(ymd).dow}</span>
            <span class="num">{label(ymd).date}</span>
          </button>
          <Show when={!empty(ymd)}>
          <ul class="witems">
            <For each={shown(ymd)}>{(entry) => "more" in entry ? (
              <li class="witem wmore"><button type="button" aria-label={`${entry.more} more events on ${fmtFullDate(new Date(`${ymd}T00:00`))}`} onClick={() => props.nav.open("calendar", { filter: { date: ymd } })}>+{entry.more} more</button></li>
            ) : ((item) => (
              <Show when={item.event} fallback={(() => { const t = item.task!; return (
                <li class="witem wtask">
                  <button type="button" onClick={() => props.nav.task(t.id)} title={store().draftError(t.id) ? `Not saved: ${store().draftError(t.id)}` : undefined} {...draggable({ type: "task", task_id: t.id, time_id: timeId(t) }, t.title)}>
                    <span class="time" classList={{ "not-saved": !!store().draftError(t.id) }}>{store().draftError(t.id) ? "Not saved" : taskTime(t)}</span>
                    <span class="title">{t.title}</span>
                  </button>
                </li>
              ); })()}>{(e) => (
                <li class="witem wevent">
                  <button type="button" onClick={() => openEvent(e())}>
                    <span class="time">{e().all_day ? "All day" : store().clock(e().starts_at)}</span>
                    <span class="title">{e().title || "Untitled"}</span>
                  </button>
                </li>
              )}</Show>
            ))(entry)}</For>
          </ul>
          </Show>
          <Show when={ymd === today() && loaded() && dates().every(empty)}><WidgetEmpty text="Nothing planned this week" /></Show>
        </section>
      )}</For>
    </div>
    </WidgetBody>
  );
}

export function WeekReportWidget(props: WidgetProps) {
  return (
    <WidgetBody class="week-report">
      <WeekCard store={props.store} detailed={props.size() === "full"} />
    </WidgetBody>
  );
}

const stepSeconds = (s: RoutineStep) => s.predicted_seconds ?? s.estimated_seconds ?? 0;

// Whether a routine started at `now`, before its "HH:MM" finish_by, and
// taking `seconds` ends after it. Once the time has passed for the day there
// is nothing left to warn about.
function finishesLate(finishBy: string | null | undefined, now: number, seconds: number, tz?: string) {
  const by = /^(\d{1,2}):(\d{2})$/.exec(finishBy || "");
  if (!by) return false;
  const limit = Number(by[1]) * 60 + Number(by[2]);
  const start = wallClock(new Date(now), tz);
  if (start.hour * 60 + start.minute >= limit) return false;
  const end = wallClock(new Date(now + seconds * 1000), tz);
  if (end.year !== start.year || end.month !== start.month || end.day !== start.day) return true;
  return end.hour * 60 + end.minute > limit;
}

// The steps as a timeline of the clock times they would start at if the
// routine started now. The list opens the routine; Start starts it.
export function RoutineWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const routine = () => store().routines.get(props.config.routine_id!) || null;
  const now = useNow();
  const starts = (steps: RoutineStep[]) => {
    let at = now();
    return steps.map((s) => { const start = at; at += stepSeconds(s) * 1000; return new Date(start).toISOString(); });
  };
  const total = (r: Routine) => r.predicted_seconds || (r.steps || []).reduce((sum, s) => sum + stepSeconds(s), 0);
  const open = (e: MouseEvent, r: Routine) => { e.preventDefault(); props.nav.routine(r.id); };
  return (
    <WidgetBody class="routine-widget">
      <Show when={routine()} fallback={<WidgetEmpty text="Routine deleted" />}>{(r) => (
        <>
        <OpenButton head={props.head} label="Open routine" onOpen={() => props.nav.routine(r().id)} />
        <Show when={(r().steps || []).length} fallback={
          <WidgetEmpty text="No steps yet" action={<a href={`#/routines/${r().id}`} onClick={(e) => open(e, r())}>Add a step</a>} />
        }>
          <a class="routine-open" href={`#/routines/${r().id}`} aria-label={`Open ${r().name}`} onClick={(e) => open(e, r())}>
            <ol class="tl routine-tl">
              <For each={r().steps || []}>{(s, i) => (
                <li class="tl-row">
                  <time>{store().clock(starts(r().steps || [])[i()])}</time>
                  <i aria-hidden="true" />
                  <span class="tl-title">{s.icon ? `${s.icon} ` : ""}{s.name}</span>
                  <Show when={stepSeconds(s) > 0}><small>{fmtSecondsShort(stepSeconds(s))}</small></Show>
                </li>
              )}</For>
            </ol>
          </a>
          <div class="routine-foot">
            <Show when={finishesLate(r().finish_by, now(), total(r()), store().timezone)} fallback={
              <span class="muted">Done around {store().clock(new Date(now() + total(r()) * 1000).toISOString())}</span>
            }>
              <span class="late">Finishes after {fmtTime(`1970-01-01T${r().finish_by}:00`, store().timeFormat)}</span>
            </Show>
            <Button size="sm" onClick={() => props.nav.routine(r().id, true)}>Start</Button>
          </div>
        </Show>
        </>
      )}</Show>
    </WidgetBody>
  );
}

export function CountsWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const today = () => todayOf(store());
  const open = () => ownedTasks(store(), store().openTasks);
  const dueToday = () => open().filter((t) => taskDay(t, store().pref("timezone")) === today()).length;
  const overdue = () => open().filter((t) => { const d = taskDay(t, store().pref("timezone")); return d && d < today(); }).length;
  const Count = (p: { n: number; label: string; route: string; filter?: Record<string, unknown> }) => (
    <button class="count" onClick={() => props.nav.open(p.route, p.filter ? { filter: p.filter } : {})} {...draggable({ type: "route", route: p.route, ...(p.filter ? { filter: p.filter } : {}) }, p.label)}><span>{p.label}</span><b>{p.n}</b></button>
  );
  return (
    <WidgetBody>
      <div class="counts fill-rows">
        <Count n={ownedTasks(store(), store().inbox).length} label="Unscheduled" route="tasks/list" filter={{ status: "inbox" }} />
        <Count n={dueToday()} label="Today" route="tasks/list" filter={{ from: today(), to: today() }} />
        <Count n={overdue()} label="Overdue" route="tasks/list" filter={{ to: addDays(today(), -1) }} />
        <Count n={open().length} label="Open" route="tasks/list" />
        <Count n={store().pageList.length} label="Notes" route="pages" />
      </div>
    </WidgetBody>
  );
}

// Active projects with their open tasks. A compact tile lists them; a wider
// one lays them out in columns.
export function ProjectsWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const add = () => import("./projects").then((m) => m.projectEditor(props.store)).then((id) => { if (id) props.nav.open("tasks/list", { filter: { project_id: id } }); });
  const [root, setRoot] = createSignal<HTMLDivElement>();
  const box = useBox(root);
  const coarse = useMedia(COARSE);
  const openOf = (id: string) => projectTasks(store(), id).open as Task[];
  // How many open tasks to list under each project, per row of projects: as
  // many as fill the tile without scrolling. A row that needs fewer leaves its
  // room to the others. The columns are .project-list's, at least 240 px wide.
  const layout = createMemo(() => {
    const columns = props.size() === "compact" ? 1 : Math.max(1, Math.floor((box().width - 24 + 20) / 260));
    const needs: number[] = [];
    store().projectList.forEach((p, i) => {
      const row = Math.floor(i / columns);
      needs[row] = Math.max(needs[row] ?? 0, openOf(p.id).length);
    });
    if (!box().height) return { columns, lines: needs.map(() => 3) };
    const lines = needs.map(() => 0);
    let left = Math.floor((box().height - BODY_PAD - needs.length * (coarse() ? 46 : ROW * textScale() + 2)) / (coarse() ? 44 : 23 * textScale()));
    while (left > 0 && lines.some((n, row) => n < needs[row])) {
      for (let row = 0; row < lines.length && left > 0; row++) {
        if (lines[row] < needs[row]) { lines[row]++; left--; }
      }
    }
    return { columns, lines };
  });
  return (
    <WidgetBody ref={setRoot}>
      <Show when={store().projectList.length} fallback={
        <WidgetEmpty text="No projects yet" action={<Button size="sm" variant="link" onClick={add}>New project</Button>} />
      }>
        <ul class="project-list">
          <For each={store().projectList}>{(p, i) => {
            const route = `project/${p.id}`;
            const open = () => openOf(p.id);
            const next = () => [...open()].sort(byDue).slice(0, layout().lines[Math.floor(i() / layout().columns)]);
            return (
              <li>
                <a class={`c-${p.color || "gray"}`} href={`#/${route}`} onClick={(e) => { e.preventDefault(); props.nav.openTab(route); }} {...draggable({ type: "route", route }, p.name)}>
                  <span class="dot" /><span class="name">{p.name}</span><Show when={open().length}><span class="count">{open().length} open</span></Show>
                </a>
                <Show when={next().length}>
                  <ul class="project-next">
                    <For each={next()}>{(t) => (
                      <li><button type="button" onClick={() => props.nav.task(t.id)} {...draggable({ type: "task", task_id: t.id }, t.title)}>{t.title}</button></li>
                    )}</For>
                  </ul>
                </Show>
              </li>
            );
          }}</For>
        </ul>
      </Show>
    </WidgetBody>
  );
}

// Vertical padding of .widget-body, and the height of one row.
const BODY_PAD = 16;
const ROW = 32;

// As many recently edited notes as fill the tile without scrolling: one
// column, or two in a full tile.
export function RecentWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const [root, setRoot] = createSignal<HTMLDivElement>();
  const box = useBox(root);
  const columns = () => (props.size() === "full" ? 2 : 1);
  const pages = () => (store().openableList as Page[]).slice(0, columns() * rowsThatFit(box().height - BODY_PAD, ROW * textScale(), 8));
  return (
    <WidgetBody class="recent-list" ref={setRoot}>
      <OpenButton head={props.head} label="Open notes" onOpen={() => props.nav.open("pages")} />
      <For each={pages()} fallback={<WidgetEmpty text="No notes yet" />}>{(p) => (
        <a class="recent" href="#" onClick={(e) => { e.preventDefault(); props.nav.page(p.id); }} {...draggable({ type: "page", page_id: p.id }, noteTitle(p))}><span>{noteTitle(p)}</span><span class="when">{fmtRelative(editedAt(p), "short")}</span></a>
      )}</For>
    </WidgetBody>
  );
}
