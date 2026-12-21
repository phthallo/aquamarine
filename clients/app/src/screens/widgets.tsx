import { createSignal, createEffect, createMemo, For, Show, Suspense, lazy, on, onCleanup, type Component, type JSX } from "solid-js";
import { Portal, render as mount } from "solid-js/web";
import { useNow, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { Calendar, CalendarEvent, Page, Routine, RoutineStep, Task } from "../types";
import { addDays } from "../calendar";
import type { Widget } from "../layout";
import type { CalendarWidgetSettings } from "./calendar";
import { attempt, finishTask } from "../notify";
import { draggable } from "../dnd";
import { editedAt, fmtFullDate, fmtMonth, fmtRelative, fmtSecondsShort, fmtTime, fmtWeekday, isoDate, noteTitle } from "../format";
import { dayOf, wallClock } from "../zone";
import { outline } from "../markdown";
import { byDue, DraftNotice } from "./tasks";
import { FilterBar, filterActive, filterCount, filterTasks, ownedTasks, tagNames, taskOwner, type TaskFilter, type TaskOwner } from "../views/task_filters";
import { ArrowUpRight, CalendarCheck, Ellipsis } from "lucide-solid";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { projectTasks } from "../project_tasks";
import { WeekCard } from "./week_card";
import { openRecord } from "./open_reference";
import { tagRoute } from "./routes";
import { isViewId, tagChipClass, taskDay } from "../views/task_views";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { WidgetBody, WidgetEmpty, WidgetHeading } from "~/ui/widget";
import { IconButton } from "~/ui/icon-button";
import { glideTo } from "~/lib/glide";
import { Stepper } from "~/ui/stepper";
import { CheckButton } from "~/ui/check-button";
import { isClosed } from "../task_status";
import { atLeast, rowsThatFit, useBox, type TileSize } from "~/ui/responsive";

// The Lists screen's views, loaded with that screen.
const TaskViews = lazy(() => import("./views").then((m) => ({ default: m.TaskViews })));
const CalendarView = lazy(() => import("./calendar").then((m) => ({ default: m.CalendarView })));
const CalendarWidgetItems = lazy(() => import("./calendar").then((m) => ({ default: m.CalendarWidgetItems })));
const ZoneDialog = lazy(() => import("./calendar").then((m) => ({ default: m.ZoneDialog })));
const TaskViewsMenuItems = lazy(() => import("./views").then((m) => ({ default: m.TaskViewsMenuItems })));
const LinkGraphWidget = lazy(() => import("./link_graph_widget").then((m) => ({ default: m.LinkGraphWidget })));
const SavedViewWidget = lazy(() => import("../views/generic/screen").then((m) => ({ default: m.SavedViewWidget })));
const ActivityWidget = lazy(() => import("./activity_widgets").then((m) => ({ default: m.ActivityWidget })));
const NeedsWidget = lazy(() => import("./activity_widgets").then((m) => ({ default: m.NeedsWidget })));
const WorkingWidget = lazy(() => import("./working_now").then((m) => ({ default: m.WorkingWidget })));
const NoteWidget = lazy(() => import("./screen_widget").then((m) => ({ default: m.NoteWidget })));
// Markdown rendering (DOMPurify) stays out of the startup scripts.
const TaskWidget = lazy(() => import("./record_widgets").then((m) => ({ default: m.TaskWidget })));

// What the active tab shows, for widgets that follow the open note.
export interface View {
  route: string;
  pageId: string | null;
}

export interface WidgetTools {
  save(): void;
}

export interface WidgetProps {
  store: Store;
  nav: Nav;
  config: Widget;
  view: () => View;
  tools: WidgetTools;
  // The size class of the pane the widget sits in.
  size: () => TileSize;
  // The pane's header, for the widget's own controls.
  head: () => HTMLElement | undefined;
}

export interface WidgetDef {
  kind: string;
  name: string;
  // The widget's Lucide icon as SVG path data (ISC licence).
  icon: string;
  // A record the person picks when adding the widget.
  needs?: "page" | "task" | "routine";
  component: Component<WidgetProps>;
}

// Widgets for the panes around the main view. Each takes the store, the
// shell's nav, the widget's saved config and `view`, a function returning
// what the active tab shows.
export const WIDGETS: WidgetDef[] = [
  { kind: "toc", name: "Table of contents", icon: "M3 12h.01M3 18h.01M3 6h.01M8 12h13M8 18h13M8 6h13", component: TocWidget },
  { kind: "links", name: "Links", icon: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71", component: LinksWidget },
  { kind: "tags", name: "Tags", icon: "M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42zM7.5 7.5h.01", component: TagsWidget },
  { kind: "calendar", name: "Calendar", icon: "M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z", component: CalendarWidget },
  { kind: "week", name: "This week", icon: "M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01", component: WeekWidget },
  { kind: "week-report", name: "Week report", icon: "M3 3v16a2 2 0 0 0 2 2h16M18 17V9M13 17V5M8 17v-3", component: WeekReportWidget },
  { kind: "tasks", name: "Task list", icon: "M3 17l2 2 4-4M3 7l2 2 4-4M13 6h8M13 12h8M13 18h8", component: TasksWidget },
  { kind: "note", name: "Note", icon: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7zM14 2v4a2 2 0 0 0 2 2h4M10 9H8M16 13H8M16 17H8", needs: "page", component: NoteWidget },
  { kind: "task", name: "Task", icon: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0zM9 12l2 2 4-4", needs: "task", component: TaskWidget },
  { kind: "routine", name: "Routine", icon: "M17 2l4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3", needs: "routine", component: RoutineWidget },
  { kind: "counts", name: "Counts", icon: "M4 9h16M4 15h16M10 3L8 21M16 3l-2 18", component: CountsWidget },
  { kind: "recent", name: "Recent notes", icon: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5M12 7v5l4 2", component: RecentWidget },
  { kind: "projects", name: "Projects", icon: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z", component: ProjectsWidget },
  { kind: "saved-view", name: "Saved view", icon: "M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z", component: SavedViewWidget },
  { kind: "activity", name: "Activity", icon: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5M12 7v5l4 2", component: ActivityWidget },
  { kind: "needs", name: "Needs you", icon: "M22 12h-6l-2 3h-4l-2-3H2M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z", component: NeedsWidget },
  { kind: "working", name: "Working now", icon: "M21 12a9 9 0 1 1-6.22-8.56", component: WorkingWidget }
];

export function widgetByKind(kind: string) {
  return WIDGETS.find((w) => w.kind === kind) || null;
}

export function WidgetIcon(props: { def: WidgetDef }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={props.def.icon} /></svg>;
}

// The title shown in a widget's header: the record's name where one is picked.
export function widgetTitle(store: Store, widget: Widget) {
  const def = widgetByKind(widget.kind);
  if (!def) return widget.kind;
  if (def.needs === "page") { const page = store.pages.get(store.serverId(widget.page_id!)); return page?.title ? noteTitle(page) : def.name; }
  if (def.needs === "routine") return store.routines.get(widget.routine_id!)?.name || def.name;
  if (widget.kind === "saved-view" && widget.view_id) return (store.preferences.saved_views as Record<string, { name?: string }> | undefined)?.[widget.view_id]?.name || "Saved view";
  return def.name;
}

// Asks which page, task or routine a widget shows. Resolves with the
// config fields to save, or null.
export function pickRecord(store: Store, needs: "page" | "task" | "routine"): Promise<Partial<Widget> | null> {
  const noun = needs === "page" ? "note" : needs;
  // A daily note's title is its ISO date; it reads as "Sun 13 Dec" and still matches the date typed.
  const items = needs === "page" ? (store.pageList as Page[]).map((p) => ({ id: p.id, label: noteTitle(p), match: p.title, field: "page_id" as const }))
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
            <DialogTitle class="sr-only">Pin a {noun}</DialogTitle>
            <input
              type="search" enterkeyhint="search" placeholder={`Pin a ${noun}`} aria-label={`Pin a ${noun}`} role="combobox" aria-expanded="true" aria-controls="record-picker-list"
              aria-activedescendant={shown().length ? `record-picker-opt-${selected()}` : undefined}
              value={query()} onInput={(e) => { setQuery(e.currentTarget.value); setSelected(0); }} onKeyDown={onKey}
              ref={(el) => queueMicrotask(() => el.focus())}
            />
            <ul id="record-picker-list" role="listbox" aria-label="Results">
              <For each={shown()} fallback={<li class="none" role="presentation">{items.length ? "Nothing matches" : `No ${noun}s yet`}</li>}>{(i, at) => (
                <li id={`record-picker-opt-${at()}`} role="option" aria-selected={at() === selected()} onClick={() => pick(at())} onMouseMove={() => setSelected(at())}>{i.label}</li>
              )}</For>
            </ul>
          </DialogContent>
        </Dialog>
      );
    }, document.createElement("div"));
  });
}

// The one way out of a widget to the screen it summarises: an icon in the
// pane's header.
export function OpenButton(props: { head: () => HTMLElement | undefined; label: string; onOpen: () => void }) {
  return (
    <Show when={props.head()}>{(el) => (
      <Portal mount={el()}>
        <IconButton label={props.label} title={props.label} onClick={props.onOpen}><ArrowUpRight size={14} /></IconButton>
      </Portal>
    )}</Show>
  );
}

// A widget's view settings: one ⋯ button in the pane's header, with the
// settings of the screen the widget comes from. The items draw only while
// the menu is open, so they can come from the screen's lazy chunk.
export function WidgetMenu(props: { head: () => HTMLElement | undefined; children: JSX.Element }) {
  return (
    <Show when={props.head()}>{(el) => (
      <Portal mount={el()}>
        <DropdownMenu>
          <DropdownMenuTrigger as={IconButton} class="widget-settings" label="View settings"><Ellipsis size={14} aria-hidden="true" /></DropdownMenuTrigger>
          <DropdownMenuContent class="widget-settings-menu"><Suspense>{props.children}</Suspense></DropdownMenuContent>
        </DropdownMenu>
      </Portal>
    )}</Show>
  );
}

// Loads the page body once so the outline and links can read it. The
// store's change event re-runs whatever reads the page.
function ensureBody(store: Store, page: Page | null) {
  if (!page || page.body != null || page.loading) return;
  page.loading = true;
  attempt(() => store.loadPage(page.id));
}

function useActivePage(props: WidgetProps) {
  const store = useStore(props.store);
  const page = () => {
    const id = props.view().pageId;
    return id ? (store().pages.get(id) as Page | undefined) || null : null;
  };
  createEffect(() => ensureBody(props.store, page()));
  return { store, page };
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

function TocWidget(props: WidgetProps) {
  const { page } = useActivePage(props);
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
    const heading = document.querySelectorAll(MAIN_HEADINGS)[index];
    if (heading) glideTo(heading);
  }
  return (
    <WidgetBody>
      <Show when={page()} fallback={<WidgetEmpty text="No note open" />}>{(p) => (
        <Show when={heads().length} fallback={<WidgetEmpty text={p().body == null ? "Loading" : "No headings yet"} />}>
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

function LinksWidget(props: WidgetProps) {
  const { page } = useActivePage(props);
  return <LinkGraphWidget store={props.store} nav={props.nav} page={page} config={props.config} tools={props.tools} head={props.head} />;
}

function TagsWidget(props: WidgetProps) {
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
function CalendarWidget(props: WidgetProps) {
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
  const today = () => store().today?.date || isoDate(new Date());
  const [month, setMonth] = createSignal(today().slice(0, 7));
  const weekStart = () => (store().pref("week_start") === "sunday" ? 0 : 1);
  const first = () => { const [y, m] = month().split("-").map(Number); return new Date(y, m - 1, 1); };
  const { events } = useEvents(props.store, () => monthRange(month()));
  // Each day's events, then its open top-level tasks, as one-line items.
  const items = createMemo(() => {
    const byDay = new Map<string, DayItem[]>();
    const add = (d: string, item: DayItem) => byDay.set(d, [...(byDay.get(d) || []), item]);
    for (const [d, list] of events()) for (const e of list) add(d, { title: e.title || "Untitled", time: e.all_day ? "" : store().clock(e.starts_at) });
    for (const t of store().tasks.values() as Iterable<Task>) {
      if (isClosed(t) || t.parent_id) continue;
      const d = taskDay(t, store().pref("timezone"));
      if (d) add(d, { title: t.title, time: t.scheduled_at && t.scheduled_at.length > 10 ? store().clock(t.scheduled_at) : "" });
    }
    return byDay;
  });
  const wide = () => props.size() === "full";
  // Beside the grid in a medium tile: the items from today on, in this month.
  const coming = () => {
    const from = today() > monthRange(month())[0] ? today() : monthRange(month())[0];
    return [...items().entries()].filter(([d]) => d >= from && d.slice(0, 7) === month()).sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([d, list]) => list.map((item) => ({ day: d, ...item }))).slice(0, 8);
  };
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
  // Two digits need about 24 px a column at the usual size and 18 px at the
  // smallest; narrower, the month becomes one week as a column of days.
  let monthEl: HTMLDivElement | undefined;
  const box = useBox(() => monthEl);
  const column = () => box().width / 7;
  const small = () => box().width > 0 && column() < 24;
  const strip = () => box().width > 0 && column() < 18;
  // The week holding today in this month, else the month's first week.
  const week = () => {
    const from = today().slice(0, 7) === month() ? today() : `${month()}-01`;
    const [y, m, d] = from.split("-").map(Number);
    const start = addDays(from, -((new Date(y, m - 1, d).getDay() - weekStart() + 7) % 7));
    return Array.from({ length: 7 }, (_, i) => addDays(start, i));
  };
  const dayButton = (ymd: string, label?: string) => (
    <button
      class={[ymd === today() ? "today" : "", items().has(ymd) ? "busy" : ""].join(" ").trim()}
      aria-label={fmtFullDate(new Date(`${ymd}T00:00`))}
      onClick={() => openDay(ymd)}
      {...draggable({ type: "route", route: "tasks/list", filter: { from: ymd, to: ymd } }, ymd)}
      data-ref={`day:${ymd}`}
    >
      <Show when={label}><span class="dow">{label}</span></Show>
      <span class="n">{Number(ymd.slice(8))}</span>
      <Show when={wide() && items().get(ymd)}>{(list) => (
        <span class="cal-items" aria-hidden="true">
          <For each={list().slice(0, 3)}>{(item) => <span class="cal-item">{item.title}</span>}</For>
          <Show when={list().length > 3}><span class="cal-more">+{list().length - 3}</span></Show>
        </span>
      )}</Show>
    </button>
  );
  return (
    <WidgetBody class="cal-widget">
      <OpenButton head={props.head} label="Open calendar" onOpen={() => props.nav.open("calendar")} />
      <div class="cal-month" ref={monthEl} classList={{ "cal-small": small() }}>
        <div class="cal-head">
          <span class="cal-title">{fmtMonth(first())} {first().getFullYear()}</span>
          <Stepper unit="month" onStep={(d) => setMonth(shiftMonth(month(), d))}>
            {/* The strip already shows today's week; the arrows need the room. */}
            <Show when={!strip() || month() !== today().slice(0, 7)}>
              <Button size="sm" variant="ghost" class="cal-today" onClick={() => setMonth(today().slice(0, 7))}>
                <CalendarCheck size={14} aria-hidden="true" /><span>Today</span>
              </Button>
            </Show>
          </Stepper>
        </div>
        <Show when={strip()} fallback={
          <div class="cal-grid">
            <For each={names()}>{(n) => <span class="dow">{n}</span>}</For>
            <For each={cells()}>{(ymd) => <Show when={ymd} fallback={<span />}>{(day) => dayButton(day())}</Show>}</For>
          </div>
        }>
          <div class="cal-strip">
            <For each={week()}>{(ymd, i) => dayButton(ymd, names()[i()])}</For>
          </div>
        </Show>
      </div>
      <Show when={props.size() === "medium" && coming().length}>
        <ul class="cal-agenda">
          <For each={coming()}>{(item) => (
            <li><button type="button" onClick={() => openDay(item.day)}>
              <span class="day">{dayName(item.day)}</span><span class="title">{item.title}</span><Show when={item.time}><span class="time">{item.time}</span></Show>
            </button></li>
          )}</For>
        </ul>
      </Show>
    </WidgetBody>
  );
}

interface DayItem { title: string; time: string }

// Today and the six days after it: each day's events, then its open tasks.
// Tasks come from the store so edits show at once; events are fetched.
function WeekWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const today = () => store().today?.date || isoDate(new Date());
  const dates = () => Array.from({ length: 7 }, (_, i) => addDays(today(), i));
  const { events, loaded, reload } = useEvents(props.store, () => [today(), addDays(today(), 6)]);
  // As the calendar does: an extension's event opens its record.
  function openEvent(e: CalendarEvent) {
    if (e.extension_id && e.record_id) openRecord(props.store, props.nav, e.extension_id, e.record_id);
    else void import("./calendar").then((m) => m.eventEditor(props.store, { event: e })).then((changed) => { if (changed) reload(); });
  }
  const tasks = createMemo(() => {
    const byDay = new Map<string, Task[]>();
    for (const t of store().tasks.values() as Iterable<Task>) {
      if (isClosed(t) || t.parent_id) continue;
      const d = taskDay(t, store().pref("timezone"));
      if (d) byDay.set(d, [...(byDay.get(d) || []), t]);
    }
    return byDay;
  });
  const label = (ymd: string) => {
    const [y, m, d] = ymd.split("-").map(Number);
    return { dow: fmtWeekday(new Date(y, m - 1, d)), date: d };
  };
  // A task sits on its scheduled day; one scheduled by date alone has no time.
  const timedOn = (t: Task, ymd: string) =>
    !!t.scheduled_at && t.scheduled_at.length > 10 && dayOf(new Date(t.scheduled_at), store().pref("timezone")) === ymd;
  const taskTime = (t: Task, ymd: string) => (timedOn(t, ymd) ? store().clock(t.scheduled_at!) : "");
  const empty = (ymd: string) => !(events().get(ymd) || []).length && !(tasks().get(ymd) || []).length;
  // All-day events, then events and tasks by start time, then tasks with no time.
  type Item = { event: CalendarEvent; task?: never } | { task: Task; event?: never };
  const rank = (item: Item, ymd: string) => {
    if (item.event) return item.event.all_day ? "" : new Date(item.event.starts_at).toISOString();
    return timedOn(item.task, ymd) ? new Date(item.task.scheduled_at!).toISOString() : "~";
  };
  const items = (ymd: string): Item[] =>
    [...(events().get(ymd) || []).map((event) => ({ event })), ...(tasks().get(ymd) || []).map((task) => ({ task }))]
      .sort((a, b) => (rank(a, ymd) < rank(b, ymd) ? -1 : rank(a, ymd) > rank(b, ymd) ? 1 : 0));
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
                  <button type="button" onClick={() => props.nav.task(t.id)} title={store().draftError(t.id) ? `Not saved: ${store().draftError(t.id)}` : undefined} {...draggable({ type: "task", task_id: t.id }, t.title)}>
                    <span class="time" classList={{ "not-saved": !!store().draftError(t.id) }}>{store().draftError(t.id) ? "Not saved" : taskTime(t, ymd)}</span>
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

function WeekReportWidget(props: WidgetProps) {
  return (
    <WidgetBody class="week-report">
      <WeekCard store={props.store} detailed={props.size() === "full"} />
    </WidgetBody>
  );
}

// The widget's settings: the format, its filter and, in a shared workspace,
// whose tasks. Kept in the widget's config, so each Task list keeps its own
// and the Lists screen's stay as they are.
function TasksWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const config = props.config;
  // Simple is the widget's own format: open top-level tasks by day, each a
  // check button, its title and its date. The rest are the Lists views.
  const [format, setFormat] = createSignal<string>(config.detailed ? (isViewId(config.view) ? config.view : "list") : "simple");
  const [filter, setFilter] = createSignal<unknown>(config.filter);
  const [owner, setOwner] = createSignal<TaskOwner | undefined>(config.owner);
  const [filterOpen, setFilterOpen] = createSignal(false);
  const pickFormat = (next: string) => {
    setFormat(next);
    if (next === "simple") delete config.detailed;
    else { config.detailed = true; config.view = next; }
    props.tools.save();
  };
  const changeFilter = (next: TaskFilter) => { setFilter(next); config.filter = next; props.tools.save(); };
  const pickOwner = (next: TaskOwner) => { setOwner(next); config.owner = next; props.tools.save(); };
  return (
    <WidgetBody class="tasks">
      <WidgetMenu head={props.head}>
        <TaskViewsMenuItems view={format()} onView={pickFormat} extra={[["simple", "Simple"]]}
          filterOpen={filterOpen()} onFilterOpen={setFilterOpen} filterCount={filterCount(filter())}
          shared={store().shared} owner={owner() ?? taskOwner(store())} onOwner={pickOwner} />
      </WidgetMenu>
      <OpenButton head={props.head} label="Open list" onOpen={() => props.nav.open("tasks/list", filter() ? { filter: filter() } : {})} />
      <Show when={format() !== "simple"} fallback={
        <>
          <Show when={filterOpen()}>
            <FilterBar filter={filter()} projects={store().projectList} tags={tagNames(store().openTasks as Task[]).filter((name) => !store().heldTags.has(name))} onChange={changeFilter} />
          </Show>
          <SimpleTasks store={props.store} nav={props.nav} filter={filter()} owner={owner()} grouped={props.size() === "full"} />
        </>
      }>
        <div class="compact-views">
          <TaskViews
            store={props.store}
            nav={props.nav}
            view={format()}
            scope="local"
            compact
            filter={filter()}
            owner={owner() ?? taskOwner(store())}
            onOwner={pickOwner}
            showFilter={filterOpen()}
            onFilter={changeFilter}
          />
        </div>
      </Show>
    </WidgetBody>
  );
}

// `grouped`, for a full tile: the rows under a heading per day, without the
// date on each row.
function SimpleTasks(props: { store: Store; nav: Nav; filter?: unknown; owner?: TaskOwner | undefined; grouped?: boolean }) {
  const store = useStore(props.store);
  const today = () => store().today?.date || isoDate(new Date());
  const rows = createMemo(() => {
    const tz = store().pref("timezone");
    const open = (store().tasks.values() as unknown as Task[]);
    return filterTasks(ownedTasks(store(), [...open].filter((t) => !isClosed(t) && !t.parent_id), props.owner), props.filter, tz)
      .map((t) => ({ task: t, day: taskDay(t, tz) }))
      .sort((a, b) => (a.day || "9999").localeCompare(b.day || "9999") || byDue(a.task, b.task));
  });
  const label = (ymd: string | null) => {
    if (!ymd) return "";
    const [y, m, d] = ymd.split("-").map(Number);
    const date = new Date(y, m - 1, d);
    const sameMonth = ymd.slice(0, 7) === today().slice(0, 7);
    return `${fmtWeekday(date)} ${d}${sameMonth ? "" : ` ${fmtMonth(date)}`}`;
  };
  const toggle = (e: MouseEvent, t: Task) => {
    e.stopPropagation();
    finishTask(props.store, t.id);
  };
  const heading = (day: string | null) => {
    if (!day) return "No date";
    if (day < today()) return "Overdue";
    if (day === today()) return "Today";
    if (day === addDays(today(), 1)) return "Tomorrow";
    return label(day);
  };
  const groups = createMemo(() => {
    const out: { name: string; rows: ReturnType<typeof rows> }[] = [];
    for (const r of rows()) {
      const name = heading(r.day);
      if (out[out.length - 1]?.name === name) out[out.length - 1].rows.push(r);
      else out.push({ name, rows: [r] });
    }
    return out;
  });
  const Row = (p: { row: ReturnType<typeof rows>[number]; when: string }) => (
    <div class="task" tabIndex={-1} data-task-id={p.row.task.id} onClick={() => props.nav.task(p.row.task.id)} {...draggable({ type: "task", task_id: p.row.task.id }, p.row.task.title)}>
      <CheckButton done={false} label={p.row.task.title} onCheck={(e) => toggle(e, p.row.task)} />
      <div class="body"><button type="button" class="title open-task">{p.row.task.title}</button><DraftNotice store={props.store} id={p.row.task.id} /></div>
      <span class="when" classList={{ overdue: !!p.row.day && p.row.day < today() }}>{p.when}</span>
    </div>
  );
  const time = (t: Task) => (t.scheduled_at && t.scheduled_at.length > 10 ? store().clock(t.scheduled_at) : "");
  return (
    <Show when={rows().length} fallback={<WidgetEmpty text={filterActive(props.filter) ? "Nothing matches these filters" : "No open tasks"} />}>
      <div class="simple-tasks" classList={{ grouped: props.grouped }}>
        <Show when={props.grouped} fallback={<For each={rows()}>{(r) => <Row row={r} when={label(r.day)} />}</For>}>
          <For each={groups()}>{(g) => (
            <section>
              <WidgetHeading>{g.name}</WidgetHeading>
              <For each={g.rows}>{(r) => <Row row={r} when={g.name === "Overdue" ? label(r.day) : time(r.task)} />}</For>
            </section>
          )}</For>
        </Show>
      </div>
    </Show>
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
function RoutineWidget(props: WidgetProps) {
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

function CountsWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const today = () => store().today?.date || isoDate(new Date());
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
function ProjectsWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const add = () => import("./projects").then((m) => m.projectEditor(props.store)).then((id) => { if (id) props.nav.open("tasks/list", { filter: { project_id: id } }); });
  return (
    <WidgetBody>
      <Show when={store().projectList.length} fallback={
        <WidgetEmpty text="No projects yet" action={<Button size="sm" variant="outline" onClick={add}>New project</Button>} />
      }>
        <ul class="project-list">
          <For each={store().projectList}>{(p) => {
            const route = `project/${p.id}`;
            const open = () => projectTasks(store(), p.id).open as Task[];
            // A medium or full tile lists the first open tasks under each project.
            const next = () => (atLeast(props.size(), "medium") ? [...open()].sort(byDue).slice(0, 3) : []);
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
function RecentWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const [root, setRoot] = createSignal<HTMLDivElement>();
  const box = useBox(root);
  const columns = () => (props.size() === "full" ? 2 : 1);
  const pages = () => (store().openableList as Page[]).slice(0, columns() * rowsThatFit(box().height - BODY_PAD, ROW, 8));
  return (
    <WidgetBody class="recent-list" ref={setRoot}>
      <OpenButton head={props.head} label="Open notes" onOpen={() => props.nav.open("pages")} />
      <For each={pages()} fallback={<WidgetEmpty text="No notes yet" />}>{(p) => (
        <a class="recent" href="#" onClick={(e) => { e.preventDefault(); props.nav.page(p.id); }} {...draggable({ type: "page", page_id: p.id }, noteTitle(p))}><span>{noteTitle(p)}</span><span class="when">{fmtRelative(editedAt(p), "short")}</span></a>
      )}</For>
    </WidgetBody>
  );
}
