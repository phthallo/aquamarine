import { batch, createSignal, createEffect, createMemo, createUniqueId, on, onCleanup, For, Show, Suspense } from "solid-js";
import { lazy } from "../lazy";
import { Dynamic } from "solid-js/web";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import { noteOpened } from "../recent";
import type { Nav, Screen } from "./shell";
import type { AiAction, AiContext, Autoplan, AutoplanPlacement, Calendar, CalendarDay, CalendarEvent, Page, Parsed, Project, Task } from "../types";
import { movedEvent, pendingEvent, summaryText } from "../ai_session";
import { eventWhen } from "../change_detail";
import { TIME_PASSED, changeTime, eventTimes, timePassed } from "../event_times";
import { TimePassed } from "~/ui/proposal-row";
import { Decide, ProposalBar, marks } from "./ai_inline";
import { createPlace, holderOf, LAST, PlaceProvider, ROW } from "../one_place";
import "../styles/later/calendar_screen.css";
import "../styles/calendar_proposals.css";
import { KIND_NAMES, pointSource } from "../point_context";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { Stepper } from "~/ui/stepper";
import { einkOn, onDisplayChange } from "../eink";
import { textScale } from "../text_size";
import { Segmented } from "~/ui/segmented";
import { draggable, dropTarget, type Payload } from "../dnd";
import { blockTouchScroll, edgeScroll, edgeStep, holdScroll, press } from "~/ui/press";
import { nextTask } from "../next_task";
import { blockMinutes, isLocal, SWITCHED } from "../store";
import { attempt, EditedSince, eventEditedSince, finishTask, notice, Refused, sameValue, undoNote, type Step } from "../notify";
import { CheckButton } from "~/ui/check-button";
import { isClosed, isWontDo } from "../task_status";
import { draggedTask, moveTask } from "../task_drop";
import { finishTime, placeIn, reopenTime } from "../task_time_edits";
import { timeId } from "../task_times";
import { confirm, unsavedGuard } from "./confirm";
import { choose } from "./choose";
import { RepeatField } from "./repeat_field";
import { firstMeeting, formatRule, occurrenceDate, occurrencesIn, parseRule, seriesChange, seriesDelete, shiftDay, startingOn, weekdayOf, withRule, type Rule, type SeriesWrites } from "../recurrence";
import { EditorRow, Field, LocationField, ReminderField, TagsField, splitTags } from "./shared_fields";
import { grow, RecordForm } from "./record_form";
import { focusOnOpen, taskEditor } from "./task_editor";
import { openRecord } from "./open_reference";
import { LoadState } from "./load_state";
import { calendarKeys } from "./calendar_keys";
import { PAST, UnplacedList, addLabel, applyPlan, placementEnd, previewPlan, sharedReason } from "./autoplan";
import { CalendarSources } from "./settings/connections";
import { CalendarFeeds } from "./settings/calendar_feeds";
import { Bell, CalendarClock, CalendarCog, CalendarRange, ChevronDown, ChevronRight, Clock, Download, Eraser, FileText, Globe, Link2, MapPin, MessageSquare, NotebookPen, PenTool, Plus, Repeat, SlidersHorizontal, Tag, Timer, Trash2, Undo2, Video } from "lucide-solid";
import { IconButton } from "~/ui/icon-button";
import { handwritingOn } from "../ink/setting";
import type { MouseTool } from "../ink/surface";
import type { InkGroup, Scope, Target } from "../ink/cache";
import type { Rect } from "../ink/box";
import { OverflowMenu } from "~/ui/overflow-menu";
import { Popover, PopoverContent, PopoverTrigger } from "~/ui/popover";
import { LinkedFrom, RecordLinksField, saveThenOpen } from "./record_links_field";
import { coreRef } from "../link_search";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { MapLink } from "~/ui/map-link";
import { COARSE, atMost, inHiddenTab, useMedia, useTileSize } from "~/ui/responsive";
import { dayLabel, fmtDate, fmtDay, fmtFullDate, fmtRange, fmtShortRange, fmtTime, fmtTimeSpan, fmtWeekday, localDay, parseTime } from "../format";
import { addDays, weekStart, weekTitle, type More, type Placed, type Timed } from "../calendar";
import { HOUR_HEIGHT, MIN_BLOCK_HEIGHT, MORE_STRIP, blockStyle, eventClass, fitLanes, hourName, hourRows, isShort, lanesThatFit, offsetOf, parsedEventTimes, reuse, slotAt, slotRange, taskClass, visibleHours } from "../calendar_grid";
import { allDayDays, allDayRange, dayOf as dayIn, fromInput, instant, showCalendarZone, spanFrom, toInput, validTimezone } from "../zone";
import { TimezonePicker } from "./timezone_picker";
import { waitingForKeys as waitingFor } from "../sealing";
import { WhenRange } from "./when_field";
import { convertRecord, convertible, eventCopy, type ConvertMode, type RecordKind } from "../convert";
import { ConvertItems } from "./convert_menu";
import { ALL, FOLLOWING, ONE, changedOccurrences, deleteEvent } from "./event_series";
import { applySeries, movableEvent, retimed, sentToGoogle } from "../event_moves";
import { wasmLoaded, wasmReady } from "../wasm";
import { parseLine } from "../quick_parse";
import type { MeetingNote } from "../meeting_notes";

// Only an e-ink display pages the hours.
const PageBar = lazy(() => import("./note_gallery").then((m) => ({ default: m.PageBar })));
const InkBoxes = lazy(() => import("../ink/boxes"));
const MeetingRow = lazy(() => import("./meeting_row"));
const InkSurface = lazy(() => import("../ink/surface"));

// An event's change with its times as instants, for code that reads them
// without the zone they are in.
function withInstants(store: Store, action: AiAction): AiAction {
  const args = { ...action.arguments };
  for (const key of ["starts_at", "ends_at"]) {
    if (args[key]) args[key] = changeTime(store, action, args[key])?.toISOString();
  }
  if (action.tool === "events_update" && args.starts_at && !args.ends_at) args.ends_at = eventTimes(store, action).end?.toISOString();
  return { ...action, arguments: args };
}

// Handwriting on the calendar (ink/boxes.tsx): on an event's block, and on
// a day's column. A repeating event's ink is on one occurrence, kept on the
// series with that day's date, so it stays when the occurrence is changed
// on its own.
const INK_SCOPES: Scope[] = [{ kind: "event" }, { kind: "day" }];
function eventInkKey(event: CalendarEvent, home?: string) {
  if (event.series_id && event.original_date) return `event:${event.series_id}:block@${event.original_date}`;
  if (event.recurrence) return `event:${event.id}:block@${occurrenceDate(event, home)}`;
  return `event:${event.id}:block`;
}
const inkKeyOf = (g: InkGroup) => (g.target_kind === "event" ? `event:${g.target_id}:${g.field ?? "block"}` : g.target_kind === "day" ? `day:${g.field}` : null);

type Mode = "day" | "three" | "week";
const DAYS: Record<Mode, number> = { day: 1, three: 3, week: 7 };
const MODE_LABEL: Record<Mode, string> = { day: "Day", three: "3 days", week: "Week" };
const STEP_LABEL: Record<Mode, string> = { day: "day", three: "3 days", week: "week" };
// "proposed" is a block an Autoplan preview would add; an event with an
// `action` is one the AI proposes.
type Item = { kind: "event"; event: CalendarEvent; action?: AiAction | undefined } | { kind: "task"; task: Task } | { kind: "proposed"; placement: AutoplanPlacement };

const blockTags = (item: Item) => (item.kind === "event" ? item.event.tags : item.kind === "task" ? item.task.tags : undefined);
const feedTitle = (event: CalendarEvent) => (event.feed ? ` (from ${event.feed.name})` : "");
// Right-clicking a block opens its first coloured tag's menu, or the first
// tag's when none is coloured.
function menuTag(tags: string[] | undefined, colors: Record<string, string>) {
  return (tags || []).find((t) => colors[t]) || tags?.[0];
}

// The view mode survives leaving and reopening the screen within a session.
// Until one is picked, an upright e-ink panel shows 3 days, whose columns
// hold a title at its larger text; everything else shows the week.
let lastMode: Mode | null = null;
const firstMode = (): Mode => lastMode ?? (einkOn() && typeof matchMedia === "function" && matchMedia("(orientation: portrait)").matches ? "three" : "week");
// On an e-ink panel an hour is never shorter than this, so a block holds its
// title at the panel's text size; Fit day then pages the hours instead.
const EINK_HOUR = 56;
// A line of a block's text there, with half of the block's padding.
const EINK_LINE = 23;
// On its side the panel has the height for few hours and the width for names:
// Week gives each day at least this width, and pages through the others.
const EINK_COLUMN = 140;
// A day column narrower than this cannot show a block's title and time, so
// a narrow calendar shows fewer days than the mode picked.
const MIN_COLUMN = 80;
const gutter = () => 48 * textScale();
// The least height of a block on a touch screen, a finger's target.
const TOUCH_BLOCK = 44;
const EINK_BLOCK = 48;
// A line of text in a block there.
const TOUCH_LINE = 16;
// All-day items shown per day before "+N more".
const ALLDAY_SHOWN = 3;
function fittingMode(mode: Mode, width: number): Mode {
  const fits = (m: Mode) => width === 0 || gutter() + DAYS[m] * MIN_COLUMN * textScale() <= width;
  if (mode === "week" && fits("week")) return "week";
  if (mode !== "day" && fits("three")) return "three";
  return "day";
}

// "Fit day" shares the pane's height between the hours instead of scrolling.
// It is kept per device, as what fits depends on the screen. Below
// MIN_FIT_HOUR the hours scroll again.
const FIT_KEY = "calendar_fit_day";
const MIN_FIT_HOUR = 8;
function storedFit() {
  try { return localStorage.getItem(FIT_KEY) !== "0"; } catch { return true; }
}
// Week view as the seven days from the day shown, instead of the calendar week.
const ROLLING_KEY = "calendar_rolling_week";
function storedRolling() {
  try { return localStorage.getItem(ROLLING_KEY) === "1"; } catch { return false; }
}

// A timezone picked for the calendar alone, kept per device, as it follows
// where the device is (when travelling, say). Unset follows the workspace's.
const ZONE_KEY = "calendar_zone";
function storedZone() {
  try { return validTimezone(localStorage.getItem(ZONE_KEY)); } catch { return undefined; }
}

// A pane's own calendar settings, in place of the device's and the
// session's: the Calendar widget keeps them in its config.
const CALENDAR_MODES = (Object.keys(MODE_LABEL) as Mode[]).map((m) => [m, MODE_LABEL[m]] as const);
// Undefined in a change clears the setting.
export interface CalendarSettings { mode?: Mode | undefined; fit?: boolean | undefined; rolling?: boolean | undefined; zone?: string | undefined }
export interface CalendarSettingsSource { get: () => CalendarSettings; set: (patch: CalendarSettings) => void }

const workspaceZoneOf = (store: Store) => validTimezone(store.pref("timezone")) || deviceZone();

// The calendar's view settings as menu items, for its View menu and a
// pane's settings menu. `modes` is left empty where the header shows them.
export function CalendarSettingsItems(props: {
  modes: readonly (readonly [string, string])[]; mode: string; onMode: (mode: string) => void;
  timed: boolean; fit: boolean; onFit: () => void; rolling: boolean; onRolling: () => void; zone: string; onZone: () => void;
}) {
  return (
    <>
      <Show when={props.modes.length > 1}>
        <DropdownMenuRadioGroup value={props.mode} onChange={props.onMode}>
          <For each={props.modes}>{([m, label]) => <DropdownMenuRadioItem value={m} closeOnSelect>{label}</DropdownMenuRadioItem>}</For>
        </DropdownMenuRadioGroup>
        <Show when={props.timed}><DropdownMenuSeparator /></Show>
      </Show>
      <Show when={props.timed}>
        <DropdownMenuCheckboxItem checked={props.fit} onChange={props.onFit}>Fit day in pane</DropdownMenuCheckboxItem>
        <Show when={props.mode === "week"}>
          <DropdownMenuCheckboxItem checked={props.rolling} onChange={props.onRolling}>Week starts on the day shown</DropdownMenuCheckboxItem>
        </Show>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={props.onZone}><Globe size={16} aria-hidden="true" />Timezone: {props.zone}</DropdownMenuItem>
      </Show>
    </>
  );
}

// The Calendar widget's settings menu: its own Month, then the calendar's
// views and their settings.
export type CalendarWidgetSettings = Omit<CalendarSettings, "mode"> & { mode?: Mode | "month" | undefined };
export function CalendarWidgetItems(props: { store: Store; settings: CalendarWidgetSettings; set: (patch: CalendarWidgetSettings) => void; onZone: () => void }) {
  const store = useStore(props.store);
  const mode = () => props.settings.mode ?? "month";
  return (
    <CalendarSettingsItems modes={[["month", "Month"], ...CALENDAR_MODES]} mode={mode()} onMode={(m) => props.set({ mode: m as Mode | "month" })}
      timed={mode() !== "month"} fit={props.settings.fit ?? true} onFit={() => props.set({ fit: !(props.settings.fit ?? true) })}
      rolling={!!props.settings.rolling} onRolling={() => props.set({ rolling: !props.settings.rolling })}
      zone={props.settings.zone || (store(), workspaceZoneOf(props.store))} onZone={props.onZone} />
  );
}

// Picks the timezone the calendar is shown in; undefined follows the workspace's.
export function ZoneDialog(props: { store: Store; open: boolean; onOpenChange: (open: boolean) => void; value: string | undefined; onChange: (zone: string | undefined) => void }) {
  const store = useStore(props.store);
  const workspaceZone = () => (store(), workspaceZoneOf(props.store));
  const pick = (next: string) => props.onChange(next === workspaceZone() ? undefined : next);
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent class="zone-dialog">
        <DialogTitle>Timezone</DialogTitle>
        <TimezonePicker class="vselect zone" label="Timezone" value={props.value || workspaceZone()} onChange={pick} />
        <Show when={props.value}>
          <Button variant="link" size="sm" class="h-auto self-start p-0" onClick={() => props.onChange(undefined)}>Use the workspace timezone ({workspaceZone()})</Button>
        </Show>
      </DialogContent>
    </Dialog>
  );
}
const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
// True for a pointer event from another finger than the one that began the drag `down`.
const otherPointer = (down: PointerEvent, e: Event) => e instanceof MouseEvent && (e as PointerEvent).pointerId !== down.pointerId;

// `date`: the day to open on. `onDate` hears each day shown after it, or
// null back on today, so the tab that opened it keeps the day it shows.
// `settings`: a pane's own settings, which leave the screen's alone; the
// pane's settings menu then holds the View menu's items.
export function CalendarView(props: { store: Store; nav: Nav; date?: string | undefined; onDate?: ((date: string | null) => void) | undefined; settings?: CalendarSettingsSource | undefined }) {
  const store = useStore(props.store);
  const startsOnSunday = () => store().pref("week_start") === "sunday";
  const own = () => props.settings?.get();
  const [screenMode, setScreenMode] = createSignal<Mode>(firstMode());
  // A pane's unset settings take the defaults, not the screen's choices.
  const picked = () => (props.settings ? own()?.mode ?? "week" : screenMode());
  const [width, setWidth] = createSignal(0);
  const [eink, setEink] = createSignal(einkOn());
  onCleanup(onDisplayChange(() => setEink(einkOn())));
  const sideways = useMedia("(orientation: landscape)");
  // How many named columns fit; 0 where Week is not paged.
  const columnsThatFit = () => (eink() && sideways() && width() ? Math.floor((width() - gutter()) / (EINK_COLUMN * textScale())) : 0);
  const modeFor = (m: Mode) => (m === "week" && columnsThatFit() > 1 ? m : fittingMode(m, width()));
  const mode = () => modeFor(picked());
  const fittingModes = () => (["day", "three", "week"] as Mode[]).filter((m) => modeFor(m) === m);
  // In a compact or medium pane the view modes and Today move into the View
  // menu so the header stays on one row.
  let head: HTMLElement | undefined;
  const size = useTileSize(() => head);
  const compact = () => atMost(size(), "medium");
  // Wider than compact but too narrow for the title group's basis beside the
  // actions, the title drops its year and the basis halves (app.css), so the
  // header stays on one row. Per mode, the widest width that wrapped.
  const [wrappedAt, setWrappedAt] = createSignal<Partial<Record<Mode, number>>>({});
  const tight = () => !compact() && width() <= (wrappedAt()[mode()] ?? 0);
  const workspaceZone = () => (store(), workspaceZoneOf(props.store));
  const [screenZone, setScreenZone] = createSignal(storedZone());
  const pickedZone = () => (props.settings ? validTimezone(own()?.zone) : screenZone());
  const zone = () => pickedZone() || workspaceZone();
  // The status bar names the screen's zone, not a pane's.
  if (!props.settings) {
    createEffect(() => showCalendarZone(zone()));
    onCleanup(() => showCalendarZone(undefined));
  }
  const pickZone = (kept: string | undefined) => {
    if (props.settings) return props.settings.set({ zone: kept });
    setScreenZone(kept);
    try {
      if (kept) localStorage.setItem(ZONE_KEY, kept);
      else localStorage.removeItem(ZONE_KEY);
    } catch { /* storage unavailable */ }
  };
  const [anchor, setAnchor] = createSignal(props.date || dayIn(new Date(), zone()));
  const [screenRolling, setScreenRolling] = createSignal(storedRolling());
  const rolling = () => (props.settings ? !!own()?.rolling : screenRolling());
  const toggleRolling = () => {
    const next = !rolling();
    if (props.settings) return props.settings.set({ rolling: next });
    setScreenRolling(next);
    try { localStorage.setItem(ROLLING_KEY, next ? "1" : "0"); } catch { /* storage unavailable */ }
  };
  const [data, setData] = createSignal<Calendar | null>(null);
  const [error, setError] = createSignal("");
  const [version, setVersion] = createSignal(0);
  const [sourcesOpen, setSourcesOpen] = createSignal(false);
  const [zoneOpen, setZoneOpen] = createSignal(false);
  const measure = (el: HTMLElement) => {
    head = el;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  };

  const range = createMemo(() => {
    if (mode() !== "week") return { from: anchor(), to: addDays(anchor(), DAYS[mode()] - 1) };
    const from = rolling() ? anchor() : weekStart(anchor(), startsOnSunday());
    return { from, to: addDays(from, 6) };
  });
  const today = () => dayIn(now(), zone());

  // Daily notes on this device by title, for the mark on each day's head.
  const notes = createMemo(() => {
    const byTitle = new Map<string, Page>();
    for (const p of store().pageList) if (!p.template && p.title) byTitle.set(p.title, p);
    return byTitle;
  });
  const shownWeek = () => weekStart(range().from, startsOnSunday());
  const openWeekly = () => attempt(async () => props.nav.page((await props.store.weeklyPageFor(shownWeek())).id));

  // A memo, so other store changes (such as going offline) don't refetch.
  const syncedAt = createMemo(() => store().syncedAt?.getTime());
  // The days and times of the tasks, as one value: a drop, its undo, or a
  // sync of many tasks asks for the days once.
  const taskTimes = createMemo(() => [...store().tasks.values()].flatMap((t) => [t.scheduled_at ? Date.parse(t.scheduled_at) : "", t.due_on ?? "", ...(t.other_times ?? []).map((x) => x.starts_at + x.minutes + x.done)]).join());
  // Each sync asks again. An answer shows unless a later one for the same
  // days already has, so syncs landing one after another do not hold the
  // days back.
  let generation = 0;
  let answered = 0;
  let asked = "";
  let disposed = false;
  const rangeKey = () => `${range().from}:${range().to}:${zone()}`;
  createEffect(on([range, version, syncedAt, taskTimes, zone], async () => {
    const mine = ++generation;
    const { from, to } = range();
    const key = rangeKey();
    if (key !== asked) {
      answered = 0;
      asked = key;
      // This device's copy of these days shows until the server answers.
      const kept = props.store.keptCalendar(from, to, zone());
      if (kept) setData(kept);
    }
    try {
      const next = await props.store.calendar(from, to, zone());
      if (!disposed && rangeKey() === key && mine > answered) { answered = mine; setData(next); setError(""); }
    } catch (e) {
      if (!disposed && mine === generation) setError((e as Error).message);
    }
  }));
  onCleanup(() => { disposed = true; });

  createEffect(on(anchor, (day) => props.onDate?.(day === today() ? null : day), { defer: true }));

  // Writes still in the outbox show at once; the refetch waits for them to send.
  const reload = () => {
    const shown = data();
    if (shown) setData(props.store.withPendingEvents(shown));
    setVersion((v) => v + 1);
  };
  // The page of days picked; until then the one with the day gone to.
  const [dayPage, setDayPage] = createSignal<number | null>(null);
  const goTo = (day: string) => { setDayPage(null); setAnchor(day); };
  const step = (by: number) => goTo(addDays(range().from, by * DAYS[mode()]));

  // An Autoplan preview of the days shown: its blocks are drawn dashed over
  // the calendar until it is added or cancelled. Showing other days drops it.
  const [plan, setPlan] = createSignal<Autoplan | null>(null);
  const [dropped, setDropped] = createSignal<ReadonlySet<string>>(new Set());
  const [planning, setPlanning] = createSignal(false);
  const [showUnplaced, setShowUnplaced] = createSignal(false);
  // With nothing placed, the reason every unplaced task shares heads the
  // strip and is left off their rows.
  const nothingShared = () => {
    const p = plan();
    return p && !p.placements.length ? sharedReason(p.unplaced) : null;
  };
  const planCount = (kept: number, all: number) =>
    !all ? nothingShared()?.replace(/\.$/, "") ?? "No task fits the free time" : kept === all ? `${all} ${all === 1 ? "block" : "blocks"}` : `${kept} of ${all} blocks`;
  const kept = () => (plan()?.placements || []).filter((p) => !dropped().has(p.id));
  const toggleDrop = (id: string) => {
    const next = new Set(dropped());
    if (!next.delete(id)) next.add(id);
    setDropped(next);
  };
  // Other days, and not each change in the store, such as an AI card that closes.
  const days = createMemo(() => `${range().from}:${range().to}`);
  createEffect(on(days, () => setPlan(null), { defer: true }));
  const exportShown = () => {
    const { from, to } = range();
    const events = data()?.days.flatMap((d) => d.events) ?? [];
    void attempt(async () => (await import("../exports")).exportEvents(props.store, events, from === to ? `Calendar ${from}` : `Calendar ${from} to ${to}`));
  };
  const planRange = async () => {
    setPlanning(true);
    const { from, to } = range();
    const next = await previewPlan(props.store, from, to);
    setPlanning(false);
    if (range().from !== from || range().to !== to) return;
    setDropped(new Set<string>());
    setShowUnplaced(false);
    setPlan(next);
  };
  const addPlan = async () => {
    const p = plan();
    if (!p) return;
    setPlanning(true);
    const ok = await applyPlan(props.store, p.from, p.to, kept());
    setPlanning(false);
    if (ok) { setPlan(null); reload(); }
  };
  const onPlanKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !plan() || inHiddenTab(head) || e.defaultPrevented || document.querySelector("[role=dialog]")) return;
    e.preventDefault();
    setPlan(null);
  };
  window.addEventListener("keydown", onPlanKey);
  onCleanup(() => window.removeEventListener("keydown", onPlanKey));
  const switchMode = (next: Mode) => {
    if (props.settings) return props.settings.set({ mode: next });
    lastMode = next;
    setScreenMode(next);
  };

  // Events the AI proposes, drawn dashed where they would go. Compared by
  // id, so other store changes keep the blocks.
  // A proposed move is drawn at its new time too, and the event it moves or
  // deletes is struck through where it is now.
  const proposed = createMemo(
    () => store().ai.proposals.filter((a) => a.tool === "events_create" || a.tool === "events_update" || a.tool === "events_delete"),
    [],
    { equals: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]) }
  );
  const struck = (event: CalendarEvent) => proposed().some((a) => a.moves
    ? a.moves.series === event.id && a.moves.on === occurrenceDate(event, store().timezone)
    : a.arguments.id === event.id && (a.tool === "events_delete" || (a.tool === "events_update" && !!(a.arguments.starts_at || a.arguments.ends_at))));
  const eventById = (id: unknown) => data()?.days.flatMap((d) => d.events).find((e) => e.id === id);
  // Repeats can be drawn once the WebAssembly has loaded.
  const repeatsReady = createMemo(() => { store(); return wasmLoaded(); });
  // The server reads a new event's repeat rule in the event's timezone, which
  // is the workspace's when the change names none.
  const savedZone = createMemo(workspaceZone);
  // A proposed event that repeats is drawn on each day it falls on.
  const proposedBlocks = createMemo(() => proposed().flatMap((action): { action: AiAction; event: CalendarEvent }[] => {
    if (action.tool === "events_create") {
      const { recurrence, excluded_dates: skipped } = action.arguments;
      const pending = pendingEvent(withInstants(props.store, action));
      const event: CalendarEvent = {
        ...pending,
        timezone: validTimezone(pending.timezone) ?? savedZone(),
        recurrence: typeof recurrence === "string" ? recurrence : null,
        excluded_dates: Array.isArray(skipped) ? skipped.map(String) : []
      };
      const shown = event.recurrence && !repeatsReady() ? [event] : occurrencesIn(event, range().from, range().to);
      return shown.map((one) => ({ action, event: one }));
    }
    const moved = action.tool === "events_update" && (action.arguments.starts_at || action.arguments.ends_at);
    const before = moved ? eventById(action.arguments.id) : undefined;
    return before ? [{ action, event: movedEvent(withInstants(props.store, action), before) }] : [];
  }));
  const proposedOn = (ymd: string) => proposedBlocks()
    .filter(({ event }) => { const at = parseTime(event.starts_at); return !!at && dayIn(at, event.all_day ? event.timezone || savedZone() : zone()) === ymd; });
  // The bar decides the changes of one answer, the newest first, and names
  // the others beside it. While it decides them, or some failed, it stays
  // on that answer.
  const deciding = () => { const bulk = store().ai.bulks.get("calendar"); return !!bulk && (bulk.running || !!bulk.failed.length); };
  const answer = createMemo<{ key: string; actions: AiAction[]; others: AiAction[] }>((last) => {
    const keyOf = (a: AiAction) => a.run_id ?? a.client ?? "";
    const newest = proposed().reduce<AiAction | null>((n, a) => (!n || a.created_at > n.created_at ? a : n), null);
    const key = (deciding() && last.key) || (newest ? keyOf(newest) : "");
    return { key, actions: proposed().filter((a) => keyOf(a) === key), others: proposed().filter((a) => keyOf(a) !== key) };
  }, { key: "", actions: [], others: [] });
  const timed = (day: CalendarDay): Timed<Item>[] => {
    const out: Timed<Item>[] = [];
    const all = [...day.events.map((event) => ({ event, action: undefined as AiAction | undefined })), ...proposedOn(day.date)];
    for (const { event, action } of all) {
      if (event.all_day) continue;
      const start = parseTime(event.starts_at);
      const end = parseTime(event.ends_at);
      if (start && end) out.push({ item: { kind: "event", event, action }, start, end });
    }
    for (const task of day.scheduled) {
      const start = parseTime(task.scheduled_at);
      const end = parseTime(task.scheduled_end) || (start && new Date(start.getTime() + Number(task.duration_minutes || 30) * 60000));
      if (start && end) out.push({ item: { kind: "task", task }, start, end });
    }
    for (const placement of plan()?.placements || []) {
      const start = parseTime(placement.scheduled_at);
      const end = parseTime(placementEnd(placement));
      if (start && end && dayIn(start, zone()) === day.date) out.push({ item: { kind: "proposed", placement }, start, end });
    }
    return out;
  };
  const [screenFit, setScreenFit] = createSignal(storedFit());
  const fit = () => (props.settings ? own()?.fit ?? true : screenFit());
  const toggleFit = () => {
    const next = !fit();
    if (props.settings) return props.settings.set({ fit: next });
    setScreenFit(next);
    try { localStorage.setItem(FIT_KEY, next ? "1" : "0"); } catch { /* storage unavailable */ }
  };
  // With Fit day the grid fills the scroll area and the hours row takes what
  // the day names and all-day row leave; the gutter stretches to that row.
  const [hoursSpace, setHoursSpace] = createSignal(0);
  // How far the rows above the hours run past a grid too short for them.
  const [aboveOver, setAboveOver] = createSignal(0);
  let hoursGutter!: HTMLElement;
  const rowSizes = new ResizeObserver(() => {
    setHoursSpace(hoursGutter.clientHeight);
    setAboveOver(Math.max(0, Math.round(hoursGutter.getBoundingClientRect().bottom - hoursGutter.parentElement!.getBoundingClientRect().bottom)));
  });
  onCleanup(() => rowSizes.disconnect());
  type DayItems = { day: CalendarDay; timed: Timed<Item>[] };
  const items = createMemo<DayItems[]>((last) => (data()?.days || []).map((next) => {
    const before = last.find((c) => c.day.date === next.date)?.day;
    const day = { ...next, events: reuse(before?.events, next.events), due: reuse(before?.due, next.due) };
    return { day, timed: timed(day) };
  }), []);
  const [now, setNow] = createSignal(new Date());
  const clock = setInterval(() => setNow(new Date()), 30000);
  onCleanup(() => clearInterval(clock));
  // A new list only when the hours change, so the rows aren't redrawn as the clock moves.
  const hours = createMemo(() => {
    const today = dayIn(now(), zone());
    const shown = items().some(({ day }) => day.date === today);
    return visibleHours(data()?.hours || [], items().flatMap((c) => c.timed), zone(), shown ? now() : undefined);
  }, [], { equals: (a, b) => a.length === b.length && a.every((h, i) => h === b[i]) });
  // E-ink with Fit day: as many hours as fit at EINK_HOUR, a page at a time.
  const hoursPerPage = () => (eink() && fit() && hoursSpace() > 0 ? Math.max(1, Math.floor(hoursSpace() / (EINK_HOUR * textScale()))) : Infinity);
  const hourPages = () => (hoursPerPage() === Infinity ? 1 : Math.ceil(hours().length / hoursPerPage()));
  const [hourPage, setHourPage] = createSignal<number | null>(null);
  // Until a page is picked, the one with the current hour, or the first.
  const shownHourPage = () => {
    const pages = hourPages();
    if (pages <= 1) return 0;
    const picked = hourPage();
    if (picked !== null) return Math.min(picked, pages - 1);
    const minutes = dates().includes(dayIn(now(), zone())) ? offsetOf(now(), hours(), 60, zone()) : null;
    return minutes === null ? 0 : Math.floor(Math.floor(minutes / 60) / hoursPerPage());
  };
  const shownHours = createMemo(() => {
    const per = hoursPerPage();
    if (per === Infinity) return hours();
    return hours().slice(shownHourPage() * per, (shownHourPage() + 1) * per);
  }, [], { equals: (a, b) => a.length === b.length && a.every((h, i) => h === b[i]) });
  const hourHeight = createMemo(() => {
    const n = shownHours().length;
    const least = eink() ? EINK_HOUR * textScale() : MIN_FIT_HOUR;
    if (!fit() || !n || hoursSpace() <= 0) return (eink() ? Math.max(EINK_HOUR, HOUR_HEIGHT) : HOUR_HEIGHT) * textScale();
    // Rounded down to a quarter pixel so the rows never outgrow the space
    // they were measured from.
    // Paged, every page keeps the first page's hour height.
    return Math.max(least, Math.floor((hoursSpace() / (hourPages() > 1 ? hoursPerPage() : n)) * 4) / 4);
  });
  // How far the hours run past the grid when even the least height is too
  // much for a short pane. The bar of proposed events goes below them.
  const hoursOver = () => aboveOver() + Math.max(0, Math.ceil(shownHours().length * hourHeight() - hoursSpace()));
  const rows = createMemo(() => hourRows(shownHours(), hourHeight()));
  // The columns are keyed by date, so a reload or a new hour height (Fit
  // day) keeps their elements: a drag in progress holds on to one.
  const dates = createMemo(() => items().map(({ day }) => day.date));
  const byDate = createMemo(() => new Map(items().map((c) => [c.day.date, c])));
  const dayOf = (ymd: string) => byDate().get(ymd)?.day;
  // Evened out, so that no page holds a day or two beside a full one.
  const dayPages = () => (mode() === "week" && columnsThatFit() > 1 ? Math.ceil(dates().length / columnsThatFit()) || 1 : 1);
  const daysPerPage = () => Math.ceil(dates().length / dayPages());
  const shownDayPage = () => Math.min(dayPage() ?? Math.floor(Math.max(0, dates().indexOf(anchor())) / (daysPerPage() || 1)), dayPages() - 1);
  const shownDates = createMemo(() => dates().slice(shownDayPage() * daysPerPage(), (shownDayPage() + 1) * daysPerPage()), [], { equals: (a, b) => a.join() === b.join() });
  // Lanes a day column has room for; before the first measure, the most.
  const maxLanes = () => (width() ? lanesThatFit((width() - gutter()) / Math.max(1, shownDates().length)) : Infinity);
  const touch = useMedia(COARSE);
  const coarse = () => touch() || eink();
  const touchBlock = () => (eink() ? EINK_BLOCK : TOUCH_BLOCK);
  const least = () => (coarse() ? touchBlock() : MIN_BLOCK_HEIGHT * textScale());
  // The rows that each page of hours ends at: without pages, only the last.
  const pageEnds = () => Array.from({ length: hourPages() }, (_, page) => Math.min((page + 1) * hoursPerPage(), hours().length));
  type Fitted = ReturnType<typeof fitLanes<Item>>;
  const fitted = createMemo<Map<string, Fitted>>((last) => new Map(items().map((c) => {
    const ends = pageEnds().map((row) => slotAt(c.day.date, row, hours()[0] ?? 0, 1, zone()));
    const { placed, more } = fitLanes(c.timed, maxLanes(), hourHeight(), least(), coarse() ? ends.at(-1) : undefined, ends, (eink() ? EINK_LINE : TOUCH_LINE) * textScale());
    const before = last.get(c.day.date);
    const hidden = before?.more.flatMap((m) => m.hidden);
    return [c.day.date, { placed: reuse(before?.placed, placed), more: more.map((m) => ({ ...m, hidden: reuse(hidden, m.hidden) })) }];
  })), new Map());
  const blocksOf = (ymd: string) => fitted().get(ymd)?.placed ?? [];
  const moreOf = (ymd: string) => fitted().get(ymd)?.more ?? [];
  const moreAt = (ymd: string, start: number) => moreOf(ymd).find((m) => m.start.getTime() === start);
  const firstHour = () => shownHours()[0] ?? 8;
  // Another page of hours on e-ink can cut off the block that Tab reaches.
  let rove: (() => void) | undefined;
  createEffect(on(shownHours, () => queueMicrotask(() => rove?.()), { defer: true }));
  const hasAllDay = createMemo(() => items().some(({ day }) => day.due.length > 0 || day.events.some((e) => e.all_day) || proposedOn(day.date).some((p) => p.event.all_day)));

  const nowOffset = (ymd: string) => (ymd === dayIn(now(), zone()) ? offsetOf(now(), shownHours(), hourHeight(), zone()) : null);
  const timeOf = (at: Date) => fmtTime(at.toISOString(), store().timeFormat, zone());
  const spanOf = (from: Date, to: Date) => fmtTimeSpan(from.toISOString(), to.toISOString(), store().timeFormat, zone());
  const style = (block: Parameters<typeof blockStyle>[0]) => blockStyle(block, firstHour(), hourHeight(), zone());
  // A record's block, at least a finger's height on a touch screen.
  const blockBox = (block: Parameters<typeof blockStyle>[0]) => {
    const box = blockStyle(block, firstHour(), hourHeight(), zone(), least());
    const cut = cutOf(block);
    return cut ? { ...box, "padding-top": `${cut.above + 2}px`, "padding-bottom": `${cut.below + 2}px` } : box;
  };
  // How much of a block is on the pages of hours before and after the one
  // shown. Its name goes in the part that is on the page, where a line fits.
  const cutOf = (block: Timed<unknown>) => {
    if (hourPages() <= 1) return null;
    const top = (offsetOf(block.start, Array.from({ length: 24 }, (_, h) => h), hourHeight(), zone()) ?? 0) - firstHour() * hourHeight();
    const height = ((block.end.getTime() - block.start.getTime()) / 3600000) * hourHeight();
    const above = Math.max(0, -top), below = Math.max(0, top + height - shownHours().length * hourHeight());
    const shown = height - above - below;
    return (above || below) && shown >= EINK_LINE * textScale() ? { above, below, shown } : null;
  };
  const short = (block: Timed<unknown>) => (cutOf(block)?.shown ?? Infinity) < 2 * EINK_LINE * textScale() || isShort(block, hourHeight() / textScale(), coarse() ? touchBlock() / textScale() : undefined);

  const title = () => {
    const a = localDay(range().from);
    const b = localDay(range().to);
    const short = compact() || tight();
    if (mode() === "day") return short ? fmtDate(a) : fmtFullDate(a);
    return short ? fmtShortRange(a, b) : fmtRange(a, b);
  };
  createEffect(() => {
    const at = width(), m = mode();
    if (!head || compact() || tight()) return;
    requestAnimationFrame(() => {
      const group = head?.querySelector(".title-group"), actions = head?.querySelector(".actions");
      if (!group || !actions || width() !== at || mode() !== m) return;
      const title = group.getBoundingClientRect();
      if (title.height > 0 && actions.getBoundingClientRect().top >= title.bottom - 1) setWrappedAt({ ...wrappedAt(), [m]: at });
    });
  });

  const editEvent = (options: EventEditorOptions) => {
    const locations = (data()?.days || []).flatMap((d) => d.events.map((e) => e.location || ""));
    let saved: Partial<CalendarEvent> | undefined;
    void eventEditor(props.store, { ...options, locations, zone: zone(), onSaved: (a) => { saved = a; } }).then((changed) => {
      if (!changed) return;
      reload();
      if (saved) showSavedDay(saved, !options.event);
    });
  };
  // An event saved to a day out of view would seem to vanish.
  const showSavedDay = (a: Partial<CalendarEvent>, made: boolean) => {
    const start = parseTime(a.starts_at);
    if (!start) return;
    const day = dayIn(start, a.all_day ? a.timezone || zone() : zone());
    if (day >= range().from && day <= range().to && (shownDates().includes(day) || !dates().includes(day))) return;
    notice({ text: `${made ? "Added to" : "Moved to"} ${fmtDate(localDay(day))}`, action: { label: "Show", run: () => goTo(day) } });
  };
  const open = (item: Item) => {
    if (item.kind === "proposed") toggleDrop(item.placement.id);
    else if (item.kind === "task") props.nav.task(item.task.id);
    else if (item.event.extension_id && item.event.record_id) openRecord(props.store, props.nav, item.event.extension_id, item.event.record_id);
    else editEvent({ event: item.event });
  };
  const titleOf = (item: Item) => (item.kind === "task" ? item.task.title : item.kind === "proposed" ? item.placement.title : item.event.title) || "Untitled";
  // Added to a proposed event's name where its block has no room to show it.
  const passedText = (action: AiAction) => (timePassed(store(), action, now().getTime()) ? `. ${TIME_PASSED}` : "");
  // The blocks of a cluster with more overlaps than lanes, behind a "+N"
  // button at the first hidden block's start that opens them in the list the
  // all-day row uses. With no lane to show, it takes the column's width.
  const MoreBlocks = (p: { more: More<Item>; date: string; top: string }) => {
    const [opened, setOpened] = createSignal(false);
    return (
      <Popover open={opened()} onOpenChange={setOpened} placement="bottom-end">
        <PopoverTrigger as="button" type="button" class="block-more" style={{ top: p.top, width: maxLanes() ? `${MORE_STRIP - 4}px` : "calc(100% - 4px)" }} aria-label={`${p.more.hidden.length} more at ${timeOf(p.more.start)} on ${fmtDate(localDay(p.date))}`}>+{p.more.hidden.length}</PopoverTrigger>
        <PopoverContent class="allday-list" arrowKeys aria-label={`More at ${timeOf(p.more.start)} on ${fmtDate(localDay(p.date))}`}>
          <h3>{fmtDate(localDay(p.date))}</h3>
          <For each={p.more.hidden}>{(block) => block.item.kind === "event" && block.item.action ? (
            <div class="block proposed ai-pending" title={`Proposed: ${titleOf(block.item)}${passedText(block.item.action)}`} {...marks(block.item.action)}>
              <span class="n">{titleOf(block.item)}</span>
              <span class="t">{timeOf(block.start)}</span>
              <Decide store={props.store} action={block.item.action} icons />
            </div>
          ) : (
            <button type="button" class={`block ${block.item.kind === "task" ? "task" : "event"}`} onClick={() => { setOpened(false); open(block.item); }}>
              <span class="n">{titleOf(block.item)}</span>
              <span class="t">{timeOf(block.start)}</span>
            </button>
          )}</For>
        </PopoverContent>
      </Popover>
    );
  };
  // A proposed event: Add and Dismiss show on it where it has room, and a
  // press on it opens them at full size with the whole title.
  // The open one is kept by id and start, so it survives its block being drawn
  // again: a repeating event has one block a day.
  const [openBlock, setOpenBlock] = createSignal<string | null>(null);
  const ProposedEvent = (p: { block: Placed<Item>; event: CalendarEvent; action: AiAction }) => {
    const title = () => p.event.title || "Untitled";
    const key = () => `${p.action.id} ${p.event.starts_at}`;
    const name = () => `Proposed: ${title()}, ${timeOf(p.block.start)}${passedText(p.action)}`;
    const notice = createUniqueId();
    // Once the time has passed, Enter pressed twice must not add the event.
    const focusDismiss = (e: Event) => {
      const dismiss = passedText(p.action) && (e.currentTarget as HTMLElement).querySelector<HTMLElement>(".ai-decide > :not(.accept)");
      if (!dismiss) return;
      e.preventDefault();
      dismiss.focus({ preventScroll: true });
    };
    return (
      <div class={`block proposed ai-pending${short(p.block) ? " short" : ""}`} style={blockBox(p.block)} title={name()} {...marks(p.action)}>
        <Popover open={openBlock() === key()} onOpenChange={(on) => setOpenBlock(on ? key() : null)} placement="bottom-start">
          <PopoverTrigger as="button" type="button" class="open" aria-label={name()}>
            <span class="n">{title()}</span>
            <span class="t">{timeOf(p.block.start)}</span>
          </PopoverTrigger>
          <PopoverContent class="proposed-event" arrowKeys aria-label={title()} aria-describedby={passedText(p.action) ? notice : undefined} onOpenAutoFocus={focusDismiss}>
            <p class="n">{p.action.moves ? summaryText(p.action) : title()}</p>
            <p class="t">{spanOf(p.block.start, p.block.end)}</p>
            <TimePassed id={notice} store={props.store} action={p.action} />
            <Decide store={props.store} action={p.action} />
          </PopoverContent>
        </Popover>
        <Decide store={props.store} action={p.action} icons />
      </div>
    );
  };
  // Pressing on a column's empty space and dragging selects the quarter hours
  // to make an event over; a press without a drag makes an hour-long one.
  // The ends are kept in hours below the first row, as Fit day can change the
  // hour height while the drag is under way.
  type Selection = { date: string; from: number; to: number };
  // The event tapped last. On a touch screen only its end can be dragged,
  // so a swipe over the others scrolls.
  const [chosen, setChosen] = createSignal<string | null>(null);

  // Handwriting writes only while Pen is pressed: a pen drag on the
  // calendar otherwise makes, moves and resizes events.
  const inkOn = () => handwritingOn() && !!props.store.accountId;
  const [inkTool, setInkTool] = createSignal<MouseTool>(null);
  const [inkControls, setInkControls] = createSignal<{ undo: () => void; canUndo: () => boolean } | null>(null);
  createEffect(() => { if (!inkOn()) setInkTool(null); });
  const inkTarget = (key: string): { target: Target; scope: Scope } | null => {
    const [kind, id, field] = key.split(":");
    if (kind === "event" && id && field) return { target: { kind: "event", id, field }, scope: INK_SCOPES[0] };
    if (kind === "day" && id && props.store.accountId) return { target: { kind: "day", id: props.store.accountId, field: id }, scope: INK_SCOPES[1] };
    return null;
  };
  // A day's ink is placed on the whole day, so it stays at its hour when
  // the hours shown change.
  const inkRect = (el: HTMLElement, rect: Rect): Rect => {
    if (!el.dataset.inkKey?.startsWith("day:")) return rect;
    const first = shownHours()[0] ?? 0;
    return { ...rect, top: rect.top - first * hourHeight(), height: 24 * hourHeight() };
  };
  const [selection, setSelection] = createSignal<Selection | null>(null);
  const selectedRange = (sel: Selection) => slotRange(sel.date, sel.from * hourHeight(), sel.to * hourHeight(), firstHour(), hourHeight(), zone());
  const selectionStyle = (sel: Selection) => style({ ...selectedRange(sel), item: null, lane: 0, lanes: 1 });
  const selectionLabel = (sel: Selection) => {
    const { start, end } = selectedRange(sel);
    return spanOf(start, end);
  };
  const newHour = (ymd: string, from: number) => {
    const start = slotAt(ymd, from * hourHeight(), firstHour(), hourHeight(), zone());
    editEvent({ start, end: new Date(start.getTime() + 3600000) });
  };
  // A tap on a column's empty space by a finger or pen, taken by the
  // column's click, which a swipe that scrolled never sends. It starts at a
  // full or half hour: a finger can't pick a quarter.
  let tap: { ymd: string; from: number } | null = null;
  const onColumnDown = (e: PointerEvent, ymd: string) => {
    tap = null;
    // Shift+click picks records for the AI; it never starts a new event.
    if (e.button !== 0 || e.shiftKey || (e.target as HTMLElement).closest(".block, .block-more")) return;
    setChosen(null);
    const col = e.currentTarget as HTMLElement;
    const offset = (ev: PointerEvent) =>
      Math.min(Math.max(ev.clientY - col.getBoundingClientRect().top, 0), col.clientHeight - 1) / hourHeight();
    const from = offset(e);
    // A finger scrolls the day; holding it still first selects from there,
    // and a hold let go without moving makes an hour-long event.
    if (e.pointerType === "touch" || e.pointerType === "pen") {
      tap = { ymd, from };
      press(e, col, {
        onHold: (held) => {
          tap = null;
          setSelection(held ? { date: ymd, from, to: from } : null);
        },
        onDragStart: (ev) => {
          holdScroll(true);
          setSelection({ date: ymd, from, to: offset(ev) });
          follow(e, ymd, from, offset, ev);
        },
        onMenu: () => newHour(ymd, from)
      });
      return;
    }
    e.preventDefault();
    setSelection({ date: ymd, from, to: from });
    follow(e, ymd, from, offset);
  };
  const follow = (e: PointerEvent, ymd: string, from: number, offset: (ev: PointerEvent) => number, now = e) => {
    // Near the top or bottom of the hours, they scroll every frame (a page
    // at a time on e-ink), and a still pointer keeps the range growing.
    let last = now;
    let frame: (() => void) | undefined;
    const scroll = () => {
      frame = undefined;
      if (!edgeScroll(document, last.clientX, last.clientY)) return;
      setSelection({ date: ymd, from, to: offset(last) });
      frame = edgeStep(document, scroll);
    };
    if (now !== e) frame = edgeStep(document, scroll);
    const move = (ev: PointerEvent) => {
      if (otherPointer(e, ev)) return;
      last = ev;
      setSelection({ date: ymd, from, to: offset(ev) });
      frame ??= edgeStep(document, scroll);
    };
    const finish = (ev: Event) => {
      if (otherPointer(e, ev)) return;
      frame?.();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("keydown", escape, true);
      holdScroll(false);
      const sel = selection();
      setSelection(null);
      if (!sel || ev.type !== "pointerup") return;
      if (Math.abs(sel.to - sel.from) * hourHeight() < 4) newHour(ymd, sel.from);
      else editEvent(selectedRange(sel));
    };
    const escape = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(ev);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("keydown", escape, true);
  };
  // A task dropped on a column is scheduled at the quarter hour under the
  // pointer, keeping its length. Blocks dragged within the calendar move the
  // same way.
  const [dropAt, setDropAt] = createSignal<{ date: string; start: Date; minutes: number } | null>(null);
  const dropMinutes = (p: Payload) => {
    if (p.type === "event") return p.minutes;
    const task = draggedTask(props.store, p);
    return task ? blockMinutes(task) : 30;
  };
  // A task the server refused to make; its editor offers Try again and Discard.
  const notSaved = (item: Item) => (item.kind === "task" ? store().draftError(item.task.id) : null);
  // An event made here that the server doesn't have yet.
  const notSent = (event: CalendarEvent) => store().eventNotSent(event.id);
  const eventDrag = (event: CalendarEvent) => {
    const length = (parseTime(event.ends_at)?.getTime() ?? 0) - (parseTime(event.starts_at)?.getTime() ?? 0);
    return draggable({ type: "event", event_id: event.id, starts_at: event.starts_at, minutes: Math.max(15, Math.round(length / 60000)) }, event.title);
  };
  // Gives an event new times. For a repeating one it asks whether this
  // occurrence or every one moves; without its text (a locked event) a
  // single occurrence cannot be made, so every one moves.
  const retime = (event: CalendarEvent | undefined, id: string, times: Partial<CalendarEvent>, refused: string) => attempt(async () => {
    if (event && (Object.keys(times) as (keyof CalendarEvent)[]).every((k) => sameValue(props.store, k, times[k], event[k]))) return;
    // A missing key doesn't stop a move: an event's times are not sealed.
    const problem = await props.store.writeBlocked("calendar_events");
    if (problem === SWITCHED) throw new Error(`${refused}. ${problem}`);
    if (!wasmLoaded()) await wasmReady;
    let writes: SeriesWrites = { update: times };
    if (event && parseRule(event.recurrence)) {
      const scope = event.locked ? "all" : await choose("Change repeating event", [["one", "This event"], ["all", "All events"]] as const, { action: "Change" });
      if (!scope) return;
      writes = seriesChange(event, times, scope, props.store.timezone);
    }
    const step = retimed(props.store, id, writes);
    reload();
    if (!step) return;
    const and = (run: () => unknown) => () => { run(); reload(); };
    undoNote(`${"starts_at" in times ? "Moved" : "Changed"} ${event?.title || "event"}`, and(step.undo), and(step.redo));
  });
  const columnTarget = (col: HTMLElement, ymd: string) => {
    const startAt = (e: { clientY: number }) => slotAt(ymd, Math.max(0, e.clientY - col.getBoundingClientRect().top), firstHour(), hourHeight(), zone());
    // Ctrl+J over empty hours asks about that day and time.
    let over: { clientY: number } | null = null;
    col.addEventListener("pointermove", (e) => { over = { clientY: e.clientY }; }, { passive: true });
    onCleanup(pointSource(col, (el) => {
      if (!over || el.closest(".block, .block-more")) return null;
      const time = toInput(startAt(over), zone()).slice(11, 16);
      const context: AiContext = { screen: "calendar", ...(zone() && { timezone: zone() }), days: [ymd], selection: `The time ${ymd} ${time}` };
      return [{ context, label: `${dayLabel(ymd)}, ${timeOf(startAt(over))}`, kind: KIND_NAMES.day, el: el.closest(".hour") ?? col, route: "calendar" }];
    }));
    onCleanup(dropTarget(col, {
      accepts: (p) => p.type === "task" || p.type === "event",
      over: (p, e) => setDropAt({ date: ymd, start: startAt(e), minutes: dropMinutes(p) }),
      leave: () => setDropAt(null),
      drop: (p, e) => {
        const at = startAt(e);
        if (p.type === "event") {
          const dragged = data()?.days.flatMap((d) => d.events).find((e) => e.id === p.event_id && (!p.starts_at || e.starts_at === p.starts_at));
          retime(dragged, p.event_id, { starts_at: at.toISOString(), ends_at: new Date(at.getTime() + p.minutes * 60000).toISOString() }, "Not moved");
          return;
        }
        if (p.type !== "task" || !p.task_id) return;
        attempt(() => moveTask(props.store, p.task_id!, { kind: "slot", at }, draggedTask(props.store, p)));
      },
      // The keyboard lands on the hours, each at its start.
      spots: () => {
        const box = col.getBoundingClientRect();
        return [...col.querySelectorAll<HTMLElement>(":scope > .hour")].map((hour) => {
          const top = hour.getBoundingClientRect().top + 1;
          return { x: box.left + box.width / 2, y: top, label: `${dayLabel(ymd)} ${timeOf(slotAt(ymd, top - box.top, firstHour(), hourHeight(), zone()))}`, el: hour };
        });
      }
    }));
  };
  const dropStyle = (d: { start: Date; minutes: number }) =>
    style({ start: d.start, end: new Date(d.start.getTime() + d.minutes * 60000), item: null, lane: 0, lanes: 1 });
  const dropLabel = (d: { start: Date; minutes: number }) =>
    spanOf(d.start, new Date(d.start.getTime() + d.minutes * 60000));

  // Dragging an event's bottom edge moves its end to the end of the quarter
  // hour under the pointer, at least 15 minutes after its start. The drop
  // preview shows the new range while the drag is under way.
  const onResizeDown = (e: PointerEvent, event: CalendarEvent, ymd: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const col = (e.currentTarget as HTMLElement).closest<HTMLElement>(".col")!;
    const block = (e.currentTarget as HTMLElement).closest<HTMLElement>(".block")!;
    const start = parseTime(event.starts_at)!;
    const minutesAt = (ev: PointerEvent) => {
      const quarter = slotAt(ymd, Math.max(0, ev.clientY - col.getBoundingClientRect().top), firstHour(), hourHeight(), zone());
      return Math.max(15, Math.round((quarter.getTime() + 15 * 60000 - start.getTime()) / 60000));
    };
    const move = (ev: PointerEvent) => { if (!otherPointer(e, ev)) setDropAt({ date: ymd, start, minutes: minutesAt(ev) }); };
    // A release over the event makes the browser click it, which must not
    // open the event.
    const swallow = (c: MouseEvent) => {
      if (block.contains(c.target as Node)) { c.stopPropagation(); c.preventDefault(); }
    };
    const finish = (ev: Event) => {
      if (otherPointer(e, ev)) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("keydown", escape, true);
      window.addEventListener("click", swallow, { capture: true, once: true });
      nextTask(() => window.removeEventListener("click", swallow, true));
      const d = dropAt();
      setDropAt(null);
      if (!d || ev.type !== "pointerup") return;
      retime(event, event.id, { ends_at: new Date(start.getTime() + d.minutes * 60000).toISOString() }, "Not changed");
    };
    const escape = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(ev);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("keydown", escape, true);
  };

  // Starts on the block under way, else opens Focus to pick a task.
  const focusNow = () => attempt(async () => {
    const task = props.store.currentBlockTask;
    if (task && !props.store.runningFocus) await props.store.startFocus(task.id);
    props.nav.go("focus");
  });

  const newEvent = () => {
    const [hh, mm] = store().pref("work_start").split(":").map(Number);
    const { from, to } = range();
    const day = today() >= from && today() <= to ? today() : from;
    const start = instant(day, hh || 9, mm || 0, zone());
    editEvent({ start, end: new Date(start.getTime() + 3600000) });
  };

  const hoursBar = (within = "") => (
    <Show when={hourPages() > 1}>
      <PageBar class={within} page={shownHourPage()} pages={hourPages()} onPage={setHourPage} label="Hours"
        previous="Earlier" next="Later" count={`${hourLabel(shownHours()[0] ?? 0)} to ${hourLabel(((shownHours().at(-1) ?? 0) + 1) % 24)}`} />
    </Show>
  );
  const hourLabel = (h: number) => hourName(h, store().timeFormat);

  // The changes with buttons on a block, in an open list or on the bar are
  // decided here unless another place on the screen has them (one_place.ts).
  const barShown = () => proposed().length > 1 || deciding();
  // The only change of its answer has its buttons on its block or its row.
  const set = () => answer().actions.length > 1 || deciding();
  const [week, setWeek] = createSignal<HTMLElement>();
  const place = createPlace(ROW, week);
  // One on the days shown that no place has buttons for, such as one on a
  // block too small for them, gets a row on the bar.
  const last = createPlace(LAST, week, () => {
    const drawn = new Set(dates().flatMap((date) => proposedOn(date).map((p) => p.action.id)));
    return proposed().filter((a) => drawn.has(a.id) || (a.tool !== "events_create" && eventById(a.arguments.id))).map((a) => a.id);
  });
  const left = createMemo(() => {
    const actions = proposed().filter((a) => { const holder = holderOf(a.id); return holder?.rank === LAST && holder.el === week(); });
    return actions.length ? { actions, place: last } : undefined;
  });
  return (
    <PlaceProvider value={place}>
      <header ref={measure} classList={{ compact: compact(), tight: tight() }}>
        <div class="title-group">
          <h1>{title()}</h1>
          <Show when={pickedZone()}>{(z) => (
            <button type="button" class="zone-status" aria-label={`Shown in ${z()}`} title="Change the timezone the calendar is shown in" onClick={() => setZoneOpen(true)}>
              <Globe size={16} aria-hidden="true" /><span>Shown in {z()}</span>
            </button>
          )}</Show>
        </div>
        <div class="actions">
          {/* In a pane the pane's settings menu holds the view and its settings. */}
          <Show when={!props.settings}>
            <Show when={!compact() && fittingModes().length > 1}>
              <Segmented label="View" options={fittingModes().map((m) => [m, MODE_LABEL[m]] as const)} value={mode()} onChange={switchMode} />
            </Show>
            <DropdownMenu>
              {/* Compact, the button gives its room to the dates; the grid shows the view. */}
              <DropdownMenuTrigger as={Button} size="sm" variant="outline" class="view-picker" title="View options" aria-label={compact() ? `View: ${MODE_LABEL[mode()]}` : undefined}>
                <SlidersHorizontal size={16} aria-hidden="true" />
                <Show when={!compact()}><span>View</span></Show>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <Show when={compact()}>
                  <DropdownMenuItem onSelect={() => goTo(today())}>Go to today</DropdownMenuItem>
                  <DropdownMenuSeparator />
                </Show>
                <CalendarSettingsItems modes={compact() ? fittingModes().map((m) => [m, MODE_LABEL[m]] as const) : []} mode={mode()} onMode={(m) => switchMode(m as Mode)}
                  timed fit={fit()} onFit={toggleFit} rolling={rolling()} onRolling={toggleRolling} zone={zone()} onZone={() => setZoneOpen(true)} />
              </DropdownMenuContent>
            </DropdownMenu>
          </Show>
          <Show when={inkOn()}>
            <IconButton size="sm" class="ink-toggle" label="Pen" pressed={!!inkTool()} onClick={() => setInkTool(inkTool() ? null : "pen")}><PenTool size={16} /></IconButton>
          </Show>
          <Stepper unit={STEP_LABEL[mode()]} onStep={step}>
            <Show when={!compact()}>
              <Button size="sm" variant="outline" class="today-btn" onClick={() => goTo(today())}>Today</Button>
            </Show>
          </Stepper>
          <OverflowMenu actions={[
            { label: "Autoplan", icon: CalendarClock, collapse: "full", title: store().offline ? "Needs a connection" : "Schedule unscheduled tasks into the free time of the days shown", disabled: store().offline || planning(), run: planRange },
            { label: "Focus", icon: Timer, collapse: "full", title: "Focus on the task scheduled now", run: focusNow },
            { label: "Weekly note", icon: CalendarRange, collapse: "full", title: `Open the note for ${weekTitle(shownWeek())}`, run: openWeekly },
            { label: "Calendars", icon: CalendarCog, collapse: "full", title: "Connected calendars", run: () => setSourcesOpen(true) },
            { label: "Export as .ics", icon: Download, collapse: "full", title: "The events of the days shown", disabled: !data(), run: exportShown },
            { label: "New event", icon: Plus, primary: true, run: newEvent }
          ]} />
        </div>
      </header>
      <ZoneDialog store={props.store} open={zoneOpen()} onOpenChange={setZoneOpen} value={pickedZone()} onChange={pickZone} />
      <Dialog open={sourcesOpen()} onOpenChange={setSourcesOpen}>
        <DialogContent>
          <DialogTitle>Calendars</DialogTitle>
          <CalendarSources store={props.store} onSynced={reload} onLeave={() => setSourcesOpen(false)} />
          <Show when={store().manager}><CalendarFeeds store={props.store} onChange={reload} /></Show>
        </DialogContent>
      </Dialog>
      <Show when={plan()}>{(p) => (
        <section class="plan-bar" aria-label="Autoplan preview">
          <div class="plan-actions">
            <span class="plan-count" aria-live="polite">
              <Show when={!p().past} fallback={PAST}>
                {planCount(kept().length, p().placements.length)}
                <Show when={p().unplaced.length}>
                  {" "}
                  <button type="button" class="link" aria-expanded={showUnplaced()} aria-controls="plan-unplaced" onClick={() => setShowUnplaced(!showUnplaced())}>
                    {p().unplaced.length} left for later {showUnplaced() ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                  </button>
                </Show>
              </Show>
            </span>
            <Button size="sm" variant="outline" onClick={() => setPlan(null)}>Cancel</Button>
            <Button size="sm" disabled={planning() || !kept().length} onClick={addPlan}>{addLabel(kept().length)}</Button>
          </div>
          <Show when={showUnplaced() && p().unplaced.length}>
            <div class="left-for-later"><UnplacedList id="plan-unplaced" unplaced={p().unplaced} shared={!!nothingShared()} /></div>
          </Show>
        </section>
      )}</Show>
      <Show when={data()} fallback={<LoadState error={error()} retry={reload} />}>
        <Show when={error()}><LoadState error={error()} retry={reload} /></Show>
        <div class="week-wrap" ref={setWeek} style={fit() ? { "--hours-over": `${hoursOver()}px` } : undefined}>
          <div
            ref={(el) => { rove = calendarKeys(el); }}
            class="week"
            classList={{ fit: fit() }}
            style={{
              "grid-template-columns": `${gutter()}px repeat(${shownDates().length}, minmax(0, 1fr))`,
              // A zero minimum so the hours row is sized by the space left,
              // not by its own rows, which are sized from it.
              "grid-template-rows": fit() ? `auto ${hasAllDay() ? "auto " : ""}minmax(0, 1fr)` : undefined
            }}
          >
            <div class="head" />
            <For each={shownDates()}>{(date) => (
              <div class={`head${date === today() ? " today" : ""}`} data-ref={`day:${date}`}>
                {fmtWeekday(localDay(date))}<small>{Number(date.slice(8))}</small>
                <Show when={notes().get(date)}>{(p) => (
                  <button type="button" class="day-note" aria-label={`Daily note for ${fmtFullDate(localDay(date))}`} title="Open the daily note" onClick={() => props.nav.page(p().id)}>
                    <NotebookPen size={16} aria-hidden="true" />
                  </button>
                )}</Show>
              </div>
            )}</For>
            <Show when={hasAllDay()}>
            <div class="gutter" ref={(el) => rowSizes.observe(el)} />
            <For each={shownDates()}>{(date) => {
              const events = () => dayOf(date)?.events.filter((e) => e.all_day) ?? [];
              const proposals = createMemo<ReturnType<typeof proposedOn>>((last) => reuse(last, proposedOn(date).filter((p) => p.event.all_day)), []);
              const due = () => dayOf(date)?.due ?? [];
              const total = () => events().length + proposals().length + due().length;
              // Events, then proposals, then due tasks take the shown slots.
              const room = () => (total() > ALLDAY_SHOWN ? ALLDAY_SHOWN : total());
              const shownEvents = () => events().slice(0, room());
              const shownProposals = () => proposals().slice(0, Math.max(0, room() - events().length));
              const shownDue = () => due().slice(0, Math.max(0, room() - events().length - proposals().length));
              const [moreOpen, setMoreOpen] = createSignal(false);
              const items = (list: { events: CalendarEvent[]; proposals: ReturnType<typeof proposals>; due: Task[] }) => (<>
                <For each={list.events}>{(event) => (
                  <button type="button" class={`block event${eventClass(event, store().tagColors)}${struck(event) ? " ai-struck" : ""}${notSent(event) ? " not-sent" : ""}`} data-tag-menu={menuTag(event.tags, store().tagColors)} data-ref={`event:${event.id}`} data-ink-key={inkOn() ? eventInkKey(event, store().timezone) : undefined} data-starts={event.starts_at} title={event.title + feedTitle(event) + (notSent(event) ? `, not saved yet: ${notSent(event)}` : "")} onClick={() => { setMoreOpen(false); open({ kind: "event", event }); }}>
                    <Show when={event.feed}><Link2 class="feed-mark" size={12} aria-hidden="true" /></Show>{event.title}
                  </button>
                )}</For>
                <For each={list.proposals}>{(p) => (
                  <div class="block proposed ai-pending" title={`Proposed: ${p.event.title}${passedText(p.action)}`} {...marks(p.action)}>
                    <span class="n">{p.event.title}</span>
                    <Decide store={props.store} action={p.action} icons />
                  </div>
                )}</For>
                <For each={list.due}>{(task) => (
                  <div class={`block task${isClosed(task) ? " done" : ""}${taskClass(task, store().tagColors, store().projects)}`} data-tag-menu={menuTag(task.tags, store().tagColors)} title={`Due: ${task.title}`} {...draggable({ type: "task", task_id: task.id }, task.title)}>
                    <CheckButton done={isClosed(task)} wontDo={isWontDo(task)} label={task.title} onCheck={(e) => { e.stopPropagation(); void (isClosed(task) ? attempt(() => props.store.reopenTask(task.id)) : finishTask(props.store, task.id)); }} />
                    <button type="button" class="open" onClick={() => { setMoreOpen(false); props.nav.task(task.id); }}><span class="n">{task.title}</span></button>
                  </div>
                )}</For>
              </>);
              return (
                <div class="allday">
                  {items({ get events() { return shownEvents(); }, get proposals() { return shownProposals(); }, get due() { return shownDue(); } })}
                  <Show when={total() > room()}>
                    <Popover open={moreOpen()} onOpenChange={setMoreOpen} placement="bottom-start">
                      <PopoverTrigger as="button" type="button" class="allday-more" aria-label={`${total() - room()} more all-day items on ${fmtDate(localDay(date))}`}>+{total() - room()} more</PopoverTrigger>
                      <PopoverContent class="allday-list" arrowKeys aria-label={`All-day items on ${fmtDate(localDay(date))}`}>
                        <h3>{fmtDate(localDay(date))}</h3>
                        {items({ get events() { return events(); }, get proposals() { return proposals(); }, get due() { return due(); } })}
                      </PopoverContent>
                    </Popover>
                  </Show>
                </div>
              );
            }}</For>
            </Show>
            {/* The grid too: in a short pane this gutter's height stays zero. */}
            <div class="gutter" ref={(el) => { hoursGutter = el; rowSizes.observe(el); rowSizes.observe(el.parentElement!); }}>
              <For each={rows()}>{(row) => <div class="hour" style={{ height: `${row.height}px`, border: "0" }}>{hourLabel(row.hour)}</div>}</For>
            </div>
            <For each={shownDates()}>{(date) => (
              <div
                class="col"
                data-date={date}
                data-ink-key={inkOn() ? `day:${date}` : undefined}
                classList={{ paged: hourPages() > 1 }}
                style={{ height: `${shownHours().length * hourHeight()}px` }}
                onPointerDown={(e) => onColumnDown(e, date)}
                onTouchStart={blockTouchScroll}
                onClick={() => { if (tap) newHour(tap.ymd, Math.floor(tap.from * 2) / 2); tap = null; }}
                ref={(el) => columnTarget(el, date)}
              >
                <For each={rows()}>{(row) => <div class="hour" style={{ height: `${row.height}px` }} />}</For>
                <Show when={dropAt()?.date === date && dropAt()}>{(d) => (
                  <div class="block selecting" style={dropStyle(d())} aria-hidden="true">
                    <span class="t">{dropLabel(d())}</span>
                  </div>
                )}</Show>
                <Show when={selection()?.date === date && selection()}>{(sel) => (
                  <div class="block event selecting" style={selectionStyle(sel())} aria-hidden="true">
                    <span class="t">{selectionLabel(sel())}</span>
                  </div>
                )}</Show>
                <Show when={nowOffset(date) !== null}>
                  <div class="now" style={{ top: `${nowOffset(date)}px` }} aria-hidden="true" />
                </Show>
                <For each={blocksOf(date)}>{(block) => block.item.kind === "event" && block.item.action ? (
                  <ProposedEvent block={block} event={block.item.event} action={block.item.action} />
                ) : block.item.kind === "proposed" ? (() => {
                  const p = block.item.placement;
                  const off = () => dropped().has(p.id);
                  return (
                    <button
                      type="button"
                      class="block proposed"
                      classList={{ dropped: off(), short: short(block) }}
                      style={blockBox(block)}
                      aria-pressed={!off()}
                      aria-label={`${p.title || "Untitled"}, ${timeOf(block.start)}`}
                      title={`${p.title || "Untitled"}, ${timeOf(block.start)}`}
                      onClick={() => open(block.item)}
                    >
                      <span class="n">{p.title || "Untitled"}</span>
                      <span class="t">{timeOf(block.start)}</span>
                    </button>
                  );
                })() : block.item.kind === "task" ? (() => {
                  // A div, so the tick is not a button inside a button.
                  const task = block.item.task;
                  const done = isClosed(task);
                  const when = () => timeOf(block.start) + placeIn(task);
                  return (
                    <div
                      class={`block task${done ? " done" : ""}${taskClass(task, store().tagColors, store().projects)}${short(block) ? " short" : ""}${notSaved(block.item) ? " not-saved" : ""}`}
                      data-tag-menu={menuTag(blockTags(block.item), store().tagColors)}
                      style={blockBox(block)}
                      title={`${task.title}, ${notSaved(block.item) ? `not saved: ${notSaved(block.item)}` : when()}`}
                      {...draggable({ type: "task", task_id: task.id, ...(task.other_times?.length && { time_id: timeId(task) }) }, task.title)}
                    >
                      <CheckButton done={done} wontDo={isWontDo(task)} label={task.other_times?.length ? `${task.title}, ${when()}` : task.title} onCheck={(e) => { e.stopPropagation(); void (done ? reopenTime : finishTime)(props.store, task); }} />
                      <button type="button" class="open" onClick={() => open(block.item)}>
                        <span class="n">{task.title}</span>
                        <span class="t">{notSaved(block.item) ? "Not saved" : when()}</span>
                      </button>
                    </div>
                  );
                })() : (() => {
                  const event = block.item.event;
                  return (
                    <button
                      type="button"
                      class={`block event${eventClass(event, store().tagColors)}${short(block) ? " short" : ""}${struck(event) ? " ai-struck" : ""}${notSent(event) ? " not-sent" : ""}`}
                      data-tag-menu={menuTag(blockTags(block.item), store().tagColors)}
                      style={blockBox(block)}
                      title={`${event.title}${feedTitle(event)}, ${timeOf(block.start)}${notSent(event) ? `, not saved yet: ${notSent(event)}` : ""}`}
                      data-ref={`event:${event.id}`}
                      data-ink-key={inkOn() ? eventInkKey(event, store().timezone) : undefined}
                      data-starts={event.starts_at}
                      data-chosen={chosen() === event.id ? "" : undefined}
                      onClick={() => { setChosen(event.id); open(block.item); }}
                      {...(movableEvent(event) ? eventDrag(event) : {})}
                    >
                      <span class="n">
                        <Show when={event.feed}><Link2 class="feed-mark" size={12} aria-hidden="true" /></Show>
                        {event.title}
                      </span>
                      <span class="t">{notSent(event) ? `${timeOf(block.start)}, Not saved yet` : timeOf(block.start)}</span>
                      <Show when={movableEvent(event)}>
                        <span class="resize" aria-hidden="true" onpointerdown={(e) => onResizeDown(e, event, date)} onclick={(e) => e.stopPropagation()} />
                      </Show>
                    </button>
                  );
                })()}</For>
                {/* Keyed by start time, so an open list stays open when its entries change. */}
                <For each={moreOf(date).map((m) => m.start.getTime())}>{(start) => (
                  <Show when={moreAt(date, start)}>{(more) => <MoreBlocks more={more()} date={date} top={style({ ...more().hidden[0], start: more().start, lane: 0, lanes: 1 }).top} />}</Show>
                )}</For>
              </div>
            )}</For>
            <Show when={inkOn()}>
              <InkBoxes store={props.store} scopes={INK_SCOPES} tool={inkTool} keyOf={inkKeyOf} targetOf={inkTarget} rectOf={inkRect}
                version={() => [shownDates(), shownHours(), hourHeight()]} controls={setInkControls} />
            </Show>
          </div>
          {/* The pen's tools stay at the corner of the grid while it scrolls. */}
          <Show when={inkOn() && inkTool()}>
            <div class="calendar-ink-corner">
              <div class="ink-tools" role="toolbar" aria-label="Handwriting">
                <IconButton size="sm" label="Eraser" pressed={inkTool() === "eraser"} onClick={() => setInkTool(inkTool() === "eraser" ? "pen" : "eraser")}><Eraser size={16} /></IconButton>
                <IconButton size="sm" label="Undo" disabled={!inkControls()?.canUndo()} onClick={() => inkControls()?.undo()}><Undo2 size={16} /></IconButton>
              </div>
            </div>
          </Show>
        </div>
        {/* Outside the scroll area, which would cut the open list in a short pane. */}
        <Show when={barShown() || left()}>
          <div class="calendar-proposals">
            <ProposalBar store={props.store} bulkKey="calendar" actions={set() ? answer().actions : []} earlier={answer().others} left={left()} among={store().ai.proposals} list />
          </div>
        </Show>
        <Show when={dayPages() > 1} fallback={hoursBar()}>
          <div class="week-pages">
            <PageBar class="scroll-page-bar" page={shownDayPage()} pages={dayPages()} onPage={setDayPage} label="Days"
              previous="Earlier days" next="Later days" count={[...new Set([shownDates()[0], shownDates().at(-1)])].map((d) => (d ? fmtWeekday(localDay(d)) : "")).join(" to ")} />
            {hoursBar("scroll-page-bar")}
          </div>
        </Show>
      </Show>
    </PlaceProvider>
  );
}

export interface EventEditorOptions {
  event?: CalendarEvent;
  start?: Date | undefined;
  end?: Date | undefined;
  // A new event's title and linked records.
  title?: string;
  recordRefs?: string[];
  // False when `title`'s day and time were already read on the device: it
  // is not sent to the server to be parsed unless it is retyped.
  parseTitle?: boolean;
  // Called with the new event's id, or the task's when it was made a task.
  onCreated?: ((kind: "task" | "event", id: string) => void) | undefined;
  // Called with what a Save wrote, before the sheet closes.
  onSaved?: ((attrs: Partial<CalendarEvent>) => void) | undefined;
  // Locations of the events on screen, offered as suggestions.
  locations?: string[];
  // The zone the calendar is shown in: a new event's zone.
  zone?: string;
  // Aborted when the event is gone, as on Undo of the convert that made it:
  // the sheet closes and a Save from it writes nothing.
  signal?: AbortSignal;
}

const NOTE_REF = coreRef("note", "");
type EventExtra = "reminder" | "location" | "meeting" | "record_refs" | "meeting_url" | "tags";
const EVENT_EXTRAS: { key: EventExtra; label: string; icon: typeof Tag; focus: string }[] = [
  { key: "reminder", label: "Reminder", icon: Bell, focus: "event-reminder" },
  { key: "location", label: "Location", icon: MapPin, focus: "event-location" },
  { key: "meeting_url", label: "Meeting link", icon: Video, focus: "event-meeting_url" },
  { key: "tags", label: "Tags", icon: Tag, focus: "event-tags" },
  { key: "record_refs", label: "Links", icon: Link2, focus: "event-record_refs" },
  { key: "meeting", label: "Meeting notes", icon: FileText, focus: "event-meeting" }
];

// What of an event Google Calendar doesn't have, or null when there is
// nothing to say. An ended event that was never sent stays here.
function notInGoogle(event: CalendarEvent): string | null {
  switch (event.google_sync) {
    case "pending": return "Waiting to be sent to Google";
    case "refused": return "Google refused the last change, which is saved only here";
    case "repeating": return "Repeating events aren't sent to Google";
    case "encrypted": return "Encrypted text isn't sent to Google";
    case "not_sent": return (parseTime(event.ends_at)?.getTime() ?? 0) > Date.now() ? "Not sent to Google" : null;
    default: return null;
  }
}

// Edits one event, or makes one at `start`..`end`. Resolves true once the
// event was saved or deleted, false when the dialog was dismissed.
export async function eventEditor(store: Store, options: EventEditorOptions): Promise<boolean> {
  // Its repeat rule is read and written by the WebAssembly.
  if (!wasmLoaded()) await wasmReady;
  if (options.event?.id) noteOpened(store, "event", options.event.id);
  const result = await openDialog<boolean | { patch: Partial<Task>; parseTitle: boolean }>((close) => {
    options.signal?.addEventListener("abort", () => close(false), { once: true });
    const guard = unsavedGuard(() => close(false));
    return (
      <Dialog open onOpenChange={(next) => { if (!next) guard.dismiss(); }}>
        <DialogContent class="task-editor event-editor sheet overflow-visible" sheet closeButton={false} sheetAction={options.event?.read_only ? undefined : "Save"} onInput={guard.touched} onChange={guard.touched} onOpenAutoFocus={(e: Event) => focusOnOpen(e, options.event ? null : "#event-title")}>
          <EventEditor store={store} options={options} onClose={close} onTask={(patch, parseTitle) => close({ patch, parseTitle })} />
        </DialogContent>
      </Dialog>
    );
  });
  if (typeof result === "boolean") return result;
  const saved = await taskEditor(store, { ...result, onCreated: options.onCreated });
  return saved === true;
}

function EventEditor(props: { store: Store; options: EventEditorOptions; onClose: (result: boolean) => void; onTask: (patch: Partial<Task>, parseTitle: boolean) => void }) {
  const existing = props.options.event;
  // An event from a connected calendar, whose text is never sealed.
  const plain = existing != null && props.store.plainEvent(existing);
  // A push to Google changes this without a change to the event, so the
  // copy at hand may be behind.
  const [googleSync, setGoogleSync] = createSignal(existing?.google_sync);
  if (existing?.google_sync) props.store.api.event(existing.id).then((e) => setGoogleSync(e.google_sync), () => {});
  const current = (): CalendarEvent => ({ ...existing!, google_sync: googleSync() });
  // It keeps that calendar's details, unless changes here are sent to it:
  // only its tags and linked records, which live here, can change.
  const external = () => plain && !sentToGoogle(current());
  // A calendar feed's event can't be changed at all, tags and links included:
  // the next fetch would put it back.
  const readOnly = existing?.read_only === true;
  const generation = props.store.generation;
  const moved = () => props.store.generation !== generation;
  const [title, setTitle] = createSignal(existing?.title || props.options.title || "");
  // The start and end fields are the wall clock in the event's zone;
  // picking another zone keeps the clock times and moves the event.
  const [eventZone, setEventZone] = createSignal(validTimezone(existing?.timezone) || (existing?.all_day && props.store.timezone) || validTimezone(props.options.zone) || deviceZone());
  const [starts, setStarts] = createSignal(toInput(existing ? parseTime(existing.starts_at) : props.options.start, eventZone()));
  // An all-day event's end shows as its last day, not the midnight after.
  const endInput = toInput(existing ? parseTime(existing.ends_at) : props.options.end, eventZone());
  const [ends, setEnds] = createSignal(existing?.all_day && existing.starts_at
    ? `${allDayDays(existing.starts_at, existing.ends_at, eventZone()).last}T${endInput.slice(11) || "00:00"}`
    : endInput);
  const at = (value: string) => fromInput(value, eventZone());
  const span = () => spanFrom(starts(), ends(), eventZone());
  const [allDay, setAllDay] = createSignal(existing?.all_day === true);
  const allDayTimes = () => allDayRange(starts().slice(0, 10), ends().slice(0, 10), eventZone());
  // The member's own. Until it is changed here the event goes on following
  // their setting, which is what shows.
  const reminded = existing?.reminder ?? props.store.pref("event_reminder");
  const openedReminder = reminded === "off" ? "" : reminded;
  const [reminder, setReminder] = createSignal(openedReminder);
  const chosen = (): Partial<CalendarEvent> => (reminder() === openedReminder ? {} : { reminder: reminder() || "off" });
  const [location, setLocation] = createSignal(existing?.location || "");
  const [meetingUrl, setMeetingUrl] = createSignal(existing?.meeting_url || "");
  const [description, setDescription] = createSignal(existing?.description || "");
  // Handwriting over a saved event's description; a repeating event's is
  // kept per occurrence, as on its block.
  const [descriptionField, setDescriptionField] = createSignal<HTMLTextAreaElement>();
  const descriptionInk = (): Target | null => {
    if (!handwritingOn() || !existing || readOnly || plain || isLocal(existing.id)) return null;
    const [, id, field] = eventInkKey(existing, props.store.timezone).split(":");
    return { kind: "event", id, field: field.replace("block", "description") };
  };
  const descriptionInput = () => (
    <textarea
      id="event-description"
      rows="2"
      placeholder="Description"
      data-ink-field
      value={description()}
      ref={(el) => { setDescriptionField(el); queueMicrotask(() => grow(el)); }}
      onInput={(e) => { grow(e.currentTarget); setDescription(e.currentTarget.value); }}
    />
  );
  const [refs, setRefs] = createSignal<string[]>(existing?.record_refs || props.options.recordRefs || []);
  // The meeting notes are the one note the event links, or the one that Save
  // makes. Of several linked notes none is.
  const [toMake, setToMake] = createSignal<MeetingNote | null>(null);
  const linkedNote = (ref: string) => {
    const id = ref.startsWith(NOTE_REF) ? props.store.serverId(ref.slice(NOTE_REF.length)) : "";
    const page = id && props.store.pages.get(id);
    return id !== "" && (id === toMake()?.id || (page ? !page.archived_at : !props.store.syncedAt));
  };
  const notes = createMemo(() => refs().filter(linkedNote));
  const meetingRef = () => (notes().length === 1 ? notes()[0] : undefined);
  const otherRefs = () => refs().filter((ref) => ref !== meetingRef());
  const [tags, setTags] = createSignal((existing?.tags || []).join(", "));
  const [status, setStatus] = createSignal("");
  const [blocked, setBlocked] = createSignal("");
  const waitingForKeys = () => waitingFor(blocked());
  const showBlocked = (problem: string | null) => setBlocked(!problem || waitingFor(problem) ? problem ?? "" : `Not saved. ${problem}`);
  // Said before anything is typed, as Save would refuse it, and checked
  // again once the network or a sync is back.
  let open = true;
  const check = () => {
    // Nothing was saved yet, so the problem shows without "Not saved.".
    if (!plain) props.store.writeBlocked("calendar_events").then((problem) => { if (open && (problem || waitingForKeys())) setBlocked(problem ?? ""); }, () => {});
  };
  check();
  const online = () => { if (waitingForKeys()) check(); };
  window.addEventListener("online", online);
  let synced = props.store.syncedAt?.getTime();
  const stopSync = props.store.subscribe(() => {
    const now = props.store.syncedAt?.getTime();
    if (now === synced) return;
    synced = now;
    online();
  });
  onCleanup(() => { open = false; window.removeEventListener("online", online); stopSync(); });
  const [parsed, setParsed] = createSignal<(Parsed & { raw: string }) | null>(null);
  // An event that repeated when it was opened is one occurrence of it: a
  // save or delete asks which occurrences it applies to.
  const wasRepeating = !plain && !!parseRule(existing?.recurrence);
  const [repeat, setRepeat] = createSignal<Rule | null>(plain ? null : parseRule(existing?.recurrence));
  const ruleText = () => (repeat() ? formatRule(repeat()!) : null);
  const startDay = () => starts().slice(0, 10);
  // Moving the start to another weekday moves the weekday a weekly rule
  // meets on with it. An event that already repeats keeps its rule here,
  // because the move may be for this occurrence alone; the save moves the
  // rule once it is known to be for more.
  const moveStart = (value: string) => {
    const rule = repeat();
    const [from, to] = [startDay(), value.slice(0, 10)];
    setStarts(value);
    if (from !== to) setSkipped(null);
    if (wasRepeating || !rule?.days.length || !from || !to) return;
    const [was, now] = [weekdayOf(from), weekdayOf(to)];
    if (was !== now && rule.days.includes(was) && !rule.days.includes(now)) {
      setRepeat({ ...rule, days: rule.days.map((d) => (d === was ? now : d)).sort((a, b) => a - b) });
    }
  };
  // The day the person picked, while a clock change has the event start on
  // `to` instead.
  const [skipped, setSkipped] = createSignal<{ day: string; to: string } | null>(null);
  const pickedDay = () => skipped()?.day ?? startDay();
  const movedNote = () => (skipped() ? `Moved to ${fmtDay(skipped()!.to, props.store.today?.date)} because of a clock change` : "");
  let movedNoteEl!: HTMLSpanElement;
  // The date moved since the last key or press, so the person may not have
  // seen it: leaving a field by pressing Save moves it just before the save.
  let unseen = false;
  const seen = () => { unseen = false; };
  for (const name of ["keydown", "pointerdown"]) window.addEventListener(name, seen, true);
  onCleanup(() => { for (const name of ["keydown", "pointerdown"]) window.removeEventListener(name, seen, true); });
  function showMove() {
    if (!unseen || !skipped()) return false;
    unseen = false;
    setStatus("");
    movedNoteEl.scrollIntoView?.({ block: "nearest" });
    return true;
  }
  // A new repeat whose clock times are skipped on its first day moves to the
  // first day that has them, so the form shows the day it starts on. Run once
  // a field is left, since a time half typed ("2" of "2pm") is a time too.
  function settleStart() {
    if (!starts() || !ends()) return;
    const day = pickedDay();
    const rule = allDay() || wasRepeating ? null : repeat();
    const picked = startingOn(day, starts(), ends());
    const [from, to] = rule ? firstMeeting(rule, ...picked, eventZone()) : picked;
    const now = from.slice(0, 10);
    if (now !== day && now !== skipped()?.to) unseen = true;
    batch(() => {
      setStarts(from);
      setEnds(to);
      setSkipped(now === day ? null : { day, to: now });
    });
  }
  let titleInput!: HTMLInputElement;

  // As in the task sheet: the typed title is parsed for a date, time,
  // length, place and tags, which fill the fields not set by hand, and the
  // event is saved under the title without those fragments.
  const touched = new Set<string>();
  const typed = (key: string, set: (value: string) => void) => (value: string) => { touched.add(key); set(value); };
  let parseTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(parseTimer));

  const unparsed = (raw: string) => props.options.parseTitle === false && raw === props.options.title?.trim();

  async function parseNow() {
    const raw = title().trim();
    if (plain || !raw || parsed()?.raw === raw || unparsed(raw)) return;
    // A saved title is not read again: "Weekly review" would lose its first
    // word and start repeating on a save that changed something else.
    if (existing && raw === (existing.title || "").trim()) return;
    let p: Awaited<ReturnType<typeof parseLine>>;
    try { p = await parseLine(props.store, raw, "event"); } catch { return; }
    if (title().trim() !== raw) return;
    setParsed({ raw, ...p });
    const named = parseRule(p.repeat);
    batch(() => {
      if (named && !touched.has("repeat") && !existing?.series_id) { setRepeat(named); settleStart(); }
      if (touched.has("time") || !starts() || !ends()) return;
      const moved = parsedEventTimes(p, at(starts()), at(ends()), eventZone());
      if (!moved) return;
      const [from, to] = [toInput(moved.start, eventZone()), toInput(moved.end, eventZone())];
      const day = p.skipped_day ?? (p.due_on ? from.slice(0, 10) : pickedDay());
      const [start, end] = startingOn(day, from, to);
      setSkipped((was) => (was?.day === day ? was : null));
      setStarts(start);
      setEnds(end);
      settleStart();
    });
    if (p.location && !touched.has("location")) setLocation(p.location);
    if (p.tags.length && !touched.has("tags")) setTags([...new Set([...(existing?.tags || []), ...p.tags])].join(", "));
  }

  function onTitle(value: string) {
    setTitle(value);
    setParsed(null);
    clearTimeout(parseTimer);
    parseTimer = setTimeout(parseNow, 300);
  }

  const savedTitle = () => {
    const raw = title().trim();
    const p = parsed();
    return p && p.raw === raw ? p.title : raw;
  };
  const saveAs = () => (savedTitle() !== title().trim() ? `Saved as “${savedTitle()}”` : "");

  function attrs(): Partial<CalendarEvent> {
    if (external()) return { record_refs: refs(), tags: splitTags(tags()), ...chosen() };
    const [start, end] = span();
    return {
      title: savedTitle(),
      ...(allDay() ? allDayTimes() : { starts_at: start.toISOString(), ends_at: end.toISOString() }),
      timezone: eventZone(),
      all_day: allDay(),
      location: location().trim() || null,
      meeting_url: meetingUrl().trim() || null,
      description: description().trim() || null,
      record_refs: refs(),
      tags: splitTags(tags()),
      ...chosen()
    };
  }

  // A Google event sends only what was changed: the server passes on each
  // field it gets, and a sync then no longer reads Google's value of it. The
  // parts of a time go together.
  const before = existing ? attrs() : {};
  function changes(): Partial<CalendarEvent> {
    const now = attrs();
    const same = (key: string) => JSON.stringify(now[key as keyof CalendarEvent]) === JSON.stringify(before[key as keyof CalendarEvent]);
    const time = ["starts_at", "ends_at", "all_day", "timezone"];
    const sameTime = time.every(same);
    return Object.fromEntries(Object.entries(now).filter(([key]) => !(time.includes(key) ? sameTime : same(key))));
  }

  // Saves first so edits made in the sheet are not lost on the way out.
  const openRef = (ref: string) => saveThenOpen(props.store, ref, save);

  async function save() {
    if (readOnly) return false;
    if (props.options.signal?.aborted) return false;
    if (!external()) {
      if (!title().trim()) { titleInput.focus(); return false; }
      if (!starts() || !ends()) { setStatus("Set a start and an end"); return false; }
      settleStart();
      // Checked here because the write may be queued offline.
      const [start, end] = span();
      if (allDay() ? ends().slice(0, 10) < starts().slice(0, 10) : end <= start) { setStatus("Set the end after the start"); return false; }
      if (showMove()) return false;
    }
    clearTimeout(parseTimer);
    setStatus("Saving");
    // Text of events from connected calendars is never sealed.
    const problem = plain ? null : await props.store.writeBlocked("calendar_events");
    showBlocked(problem);
    // Otherwise the write is queued: kept sealed to this device's key and
    // sent once it can be encrypted.
    if (problem === SWITCHED) { setStatus(""); return false; }
    await parseNow();
    if (moved()) { setStatus(""); return false; }
    if (showMove()) return false;
    const a = plain && !external() ? changes() : attrs();
    const note = toMake() && refs().includes(coreRef("note", toMake()!.id)) ? toMake()! : null;
    const others = note ? { ...a, record_refs: refs().filter((ref) => ref !== coreRef("note", note.id)) } : a;
    const makeNote = (on: string, day = startDay()) => note?.make(savedTitle(), day, on);
    // The notes are for one occurrence of the repeating event `id`: the one on
    // the form's day, or else the next that its rule has.
    const noteOnOne = (id: string, event: Partial<CalendarEvent>) => {
      const series = { ...event, id, series_starts_at: event.starts_at, series_ends_at: event.ends_at } as CalendarEvent;
      const day = (one: CalendarEvent) => occurrenceDate(one, props.store.timezone);
      const next = (days: number) => occurrencesIn(series, startDay(), shiftDay(startDay(), days), props.store.timezone).find((one) => day(one) >= startDay());
      const one = next(14) ?? next(400);
      if (one) applySeries(props.store, id, seriesChange(one, { record_refs: refs() }, "one", props.store.timezone), note!.event);
      else props.store.updateEvent(id, { record_refs: refs() });
      makeNote(one ? note!.event : id, one && day(one));
    };
    if (existing && wasRepeating) {
      // A changed rule cannot apply to one occurrence.
      const changedRule = ruleText() !== formatRule(parseRule(existing.recurrence)!);
      // New meeting notes are for this occurrence, so they alone ask nothing.
      const scope = note && JSON.stringify([others, ruleText()]) === openedAs ? "one" : await choose("Save repeating event", [...(changedRule ? [] : [ONE]), FOLLOWING, ALL], { action: "Save" });
      if (!scope) { setStatus(""); return false; }
      // The events changed on their own from this day on go with the event
      // that takes over from here.
      const later = scope === "following"
        ? (await changedOccurrences(props.store, existing.id)).filter((e) => (e.original_date || "") >= occurrenceDate(existing, props.store.timezone))
        : [];
      if (moved()) { setStatus(""); return false; }
      const whole = note && (scope === "one" || !ruleText()) ? a : others;
      const writes = seriesChange(existing, changedRule ? { ...whole, recurrence: ruleText() } : whole, scope, props.store.timezone);
      const made = applySeries(props.store, existing.id, writes, scope === "one" ? note?.event : undefined);
      if (made) for (const one of later) props.store.updateEvent(one.id, { series_id: made });
      if (whole === a) makeNote(made ?? existing.id);
      else noteOnOne(made ?? existing.id, { ...existing, ...(writes.create ?? writes.update) });
    } else if (plain) {
      if (Object.keys(a).length) props.store.updateEvent(existing!.id, a, existing);
      makeNote(existing!.id);
    } else {
      const whole = withRule(note && repeat() ? others : a, repeat());
      if (existing) props.store.updateEvent(existing.id, whole);
      const id = existing?.id ?? props.store.createEvent(whole);
      if (note && repeat()) noteOnOne(id, { ...existing, ...whole });
      else makeNote(id);
      if (!existing) props.options.onCreated?.("event", id);
    }
    props.options.onSaved?.(a);
    props.onClose(true);
    return true;
  }

  async function remove() {
    if (await deleteEvent(props.store, current(), moved)) props.onClose(true);
  }

  // Saves edits made in the sheet first so they carry over, except on a
  // repeating event, whose save asks which events it is for. A convert of
  // all of a repeating event takes the events changed on their own with
  // it, so Undo can make them again as Delete's does.
  const shown = () => JSON.stringify([attrs(), ruleText()]);
  const openedAs = existing ? shown() : "";
  async function convertTo(to: RecordKind, mode: ConvertMode) {
    const event = existing!;
    const edited = shown() !== openedAs;
    if (wasRepeating || !edited) props.onClose(true);
    else if (!(await save())) return;
    const saved = wasRepeating || !edited ? event : { ...event, ...(plain ? attrs() : withRule(attrs(), repeat())) };
    const changed = wasRepeating && mode === "convert" ? await changedOccurrences(props.store, event.id) : [];
    await convertRecord(props.store, { kind: "event", event: saved, changed }, to, mode);
  }

  // The same title and time, as a scheduled task instead.
  function asTask() {
    // The raw title, so the task sheet parses it again for its own fields.
    const patch: Partial<Task> = { title: title().trim() };
    if (starts()) {
      const [start, end] = span();
      patch.scheduled_at = start.toISOString();
      const minutes = Math.round((end.getTime() - start.getTime()) / 60000);
      if (minutes > 0) patch.duration_minutes = minutes;
      if (chosen().reminder && reminder()) patch.reminder_minutes = Number(reminder());
    }
    props.onTask(patch, !unparsed(patch.title!));
  }

  // As in the task sheet: a rarely used field stays behind the Add row until
  // it holds a value or is picked there, and then stays for the life of the
  // sheet. A connected calendar's event offers only the fields that can
  // change; its meeting link is always that calendar's.
  const has: Record<EventExtra, () => boolean> = {
    reminder: () => !!reminder(),
    location: () => !!location().trim(),
    meeting: () => !!meetingRef(),
    record_refs: () => otherRefs().length > 0,
    meeting_url: () => !!meetingUrl().trim(),
    tags: () => splitTags(tags()).length > 0
  };
  const [opened, setOpened] = createSignal<EventExtra[]>([]);
  createEffect(() => {
    const set = EVENT_EXTRAS.filter((x) => x.key !== "meeting" && has[x.key]() && !opened().includes(x.key)).map((x) => x.key);
    if (set.length) setOpened((list) => [...list, ...set]);
  });
  // An all-day event sends no reminder, and a feed's keeps none.
  const shows = (key: EventExtra) => (key !== "reminder" || (!allDay() && !readOnly)) && (opened().includes(key) || has[key]());
  const offered = () => (readOnly ? [] : EVENT_EXTRAS.filter((x) => (x.key === "reminder" ? !allDay() : x.key === "meeting" ? !existing?.locked && notes().length < 2
    : external() ? x.key === "record_refs" || x.key === "tags" : !plain || x.key !== "meeting_url")));
  async function addMeeting(chip: HTMLElement) {
    if (toMake()) setToMake(null);
    // The one just taken out comes back.
    const was = (existing?.record_refs ?? []).filter(linkedNote);
    if (was.length === 1 && !refs().includes(was[0]!)) return setRefs([...refs(), was[0]!]);
    await attempt(async () => {
      const note = await (await import("../meeting_notes")).meetingNote(props.store, existing, refs());
      if (!open || moved() || notes().length) return;
      // The form has a change to ask about.
      chip.dispatchEvent(new Event("change", { bubbles: true }));
      setToMake(note);
      setRefs([...refs(), coreRef("note", note.id)]);
    });
  }
  function reveal(extra: (typeof EVENT_EXTRAS)[number], chip: HTMLElement) {
    if (extra.key === "meeting") return void addMeeting(chip);
    setOpened((list) => [...list, extra.key]);
    document.getElementById(extra.focus)?.focus();
  }

  return (
    <RecordForm
      title={existing ? (existing.title ? `Event: ${existing.title}` : "Event") : "New event"}
      status={status()}
      readOnly={readOnly}
      onSave={save}
      onFocusOut={settleStart}
      text={<>
        <Show when={plain}>
          <Show when={external()} fallback={<p class="muted">From Google Calendar</p>}>
            <Show when={readOnly} fallback={<p class="muted">From {existing!.source}. Change its details in that calendar. Tags and linked records are kept here.</p>}>
              <p class="muted">From {existing!.feed?.name || "a calendar feed"}. Read-only: it changes only in that calendar.</p>
            </Show>
          </Show>
        </Show>
        <fieldset class="plain" disabled={external()}>
        <Field id="event-title" label="Title" class="title" after={<div class="save-as">{title().trim() ? saveAs() : plain ? "" : "Try “lunch friday 1pm 90m @ Café Lune #social”"}</div>}>
          <input ref={titleInput} id="event-title" type="text" value={title()} placeholder="Add title" onInput={(e) => onTitle(e.currentTarget.value)} enterkeyhint="done" maxlength="300" autocomplete="off" />
        </Field>
        <Show when={!existing}>
          <button type="button" class="link make-task" onClick={asTask}>Make it a task</button>
        </Show>
        <Show when={!external() || description()}>
          <Field id="event-description" label="Description" class="notes">
            <Show when={descriptionInk()} fallback={descriptionInput()}>
              {(target) => (
                <Suspense fallback={descriptionInput()}>
                  <InkSurface store={props.store} target={target()} field={descriptionField} version={description}>{descriptionInput()}</InkSurface>
                </Suspense>
              )}
            </Show>
          </Field>
        </Show>
        </fieldset>
        <Show when={meetingRef()}>{(ref) => (
          <Suspense>
            <MeetingRow store={props.store} id={props.store.serverId(ref().slice(NOTE_REF.length))} pending={toMake() && ref() === coreRef("note", toMake()!.id) ? toMake()!.title(savedTitle(), startDay()) : undefined}
              onOpen={openRef} onRemove={readOnly ? undefined : () => setRefs(otherRefs())} />
          </Suspense>
        )}</Show>
      </>}
      rows={<>
        <fieldset class="plain" disabled={external()}>
        <EditorRow icon={<Clock />}>
          <WhenRange starts={starts()} ends={ends()} allDay={allDay()} timeFormat={props.store.timeFormat} onStarts={typed("time", moveStart)} onEnds={typed("time", setEnds)} />
          <label class="check"><input type="checkbox" checked={allDay()} onChange={(e) => setAllDay(e.currentTarget.checked)} /> All day</label>
          <TimezonePicker class="vselect zone" label="Event timezone" value={eventZone()} onChange={setEventZone} />
          <span ref={movedNoteEl} class="muted basis-full px-[11px] text-sm empty:absolute" role="status">{movedNote()}</span>
        </EditorRow>
        <Show when={!plain && !existing?.series_id}>
          <EditorRow icon={<Repeat />}>
            <RepeatField value={repeat()} start={pickedDay()} onChange={(rule) => { touched.add("repeat"); setRepeat(rule); settleStart(); }} />
          </EditorRow>
        </Show>
        </fieldset>
        <Show when={shows("reminder")}>
          <EditorRow icon={<Bell />}>
            <ReminderField store={props.store} prefix="event" value={reminder()} onInput={setReminder} at={starts()} />
          </EditorRow>
        </Show>
        <fieldset class="plain" disabled={external()}>
        <Show when={shows("location")}>
          <EditorRow icon={<MapPin />}>
            <LocationField store={props.store} prefix="event" placeholder="Location" value={location()} onInput={typed("location", setLocation)} seen={props.options.locations} />
            <MapLink place={location()} label="Map" />
          </EditorRow>
        </Show>
        <Show when={shows("meeting_url")}>
          <EditorRow icon={<Video />}>
            <Field id="event-meeting_url" label="Meeting link">
              <input id="event-meeting_url" type="url" disabled={plain} value={meetingUrl()} placeholder="Meeting link" onInput={(e) => setMeetingUrl(e.currentTarget.value)} />
            </Field>
          </EditorRow>
        </Show>
        </fieldset>
        <Show when={shows("tags")}>
          <EditorRow icon={<Tag />}>
            <TagsField store={props.store} prefix="event" placeholder="Tags" value={tags()} onInput={typed("tags", setTags)} />
          </EditorRow>
        </Show>
        <Show when={shows("record_refs")}>
          <EditorRow icon={<Link2 />}>
            <Field id="event-record_refs" label="Links">
              <RecordLinksField store={props.store} id="event-record_refs" self={existing && coreRef("event", existing.id)} value={otherRefs()} onChange={(next) => setRefs([...new Set([...(meetingRef() ? [meetingRef()!] : []), ...next])])} onOpen={openRef} />
            </Field>
          </EditorRow>
        </Show>
        <Show when={offered().some((x) => !shows(x.key))}>
          <div class="te-add" role="group" aria-label="Add">
            <For each={offered()}>{(x) => (
              <Show when={!shows(x.key)}>
                <button type="button" onClick={(e) => reveal(x, e.currentTarget)}><Dynamic component={x.icon} aria-hidden="true" />{x.label}</button>
              </Show>
            )}</For>
          </div>
        </Show>
        <Show when={existing}>
          <LinkedFrom store={props.store} self={coreRef("event", existing!.id)} onOpen={openRef} />
        </Show>
      </>}
      notes={<>
        <Show when={blocked()}>
          <p class="form-error" role="alert">
            {blocked()}
            <Show when={!waitingForKeys()}>{" "}<a href="#/settings/encryption" onClick={() => props.onClose(false)}>Open settings</a></Show>
          </p>
        </Show>
        <Show when={existing && !props.store.eventNotSent(existing.id) && notInGoogle(current())}>{(why) => (
          <p class="muted">
            {why()}
            {/* Only the owner and admins can send the earlier ones. */}
            <Show when={googleSync() === "not_sent" && !plain && props.store.manager}>{". "}<a href="#/settings/integrations/google_calendar" onClick={() => props.onClose(false)}>Send earlier events</a></Show>
          </p>
        )}</Show>
        <Show when={existing && props.store.eventNotSent(existing.id)}>
          {(why) => (
            <div class="draft-notice" role="status">
              <span>Not saved yet: {why()}</span>
              <Show when={props.store.keyLost(existing!.id)}>
                <Button size="sm" variant="outline" onClick={() => { props.store.discardKeyLost(existing!.id); props.onClose(true); }}>Discard edit</Button>
              </Show>
            </div>
          )}
        </Show>
      </>}
      menu={existing && (!existing.locked || !external()) ? () => <>
        <Show when={!existing.locked}>
          <Show when={props.store.aiEnabled}>
            <DropdownMenuItem onSelect={() => { props.onClose(false); nextTask(() => props.store.ai.askAbout(`event:${existing!.id}`, existing!.title)); }}><MessageSquare size={16} /> Ask about this</DropdownMenuItem>
          </Show>
          <ConvertItems from="event" convert={convertible(props.store, existing!)} onPick={convertTo} />
        </Show>
        <Show when={!external()}>
          <Show when={!existing.locked}><DropdownMenuSeparator /></Show>
          <DropdownMenuItem danger onSelect={remove}><Trash2 /> Delete</DropdownMenuItem>
        </Show>
      </> : undefined}
    />
  );
}


export function calendarScreen(store: Store, nav: Nav, date?: string, onDate?: (date: string | null) => void): Screen {
  return mountScreen(() => <CalendarView store={store} nav={nav} date={date} onDate={onDate} />, "page wide calendar-page");
}
