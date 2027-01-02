import { batch, createEffect, createMemo, createResource, createSignal, createUniqueId, For, Index, type JSX, Match, on, onCleanup, onMount, Show, Suspense, Switch } from "solid-js";
import { lazy } from "../lazy";
import { Dynamic } from "solid-js/web";
import { MOVED_MS, moveToDay, SETTLE_MS, taskDay } from "../views/task_day";
import { blockedMeta, isSnoozed, openBlockers, workingMeta } from "../views/task_meta";
import { isClosed } from "../task_status";
import { dayAt, doneLabel, laterTime, timeEdits, timeId, timesOf } from "../task_times";
import { ArrowRight, Bell, CalendarPlus, ChevronRight, Flag, Sun } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { AiAction, CalendarEvent, Routine, Task } from "../types";
import { movedEvent, pendingEvent, pendingTask } from "../ai_session";
import { eventTimes, workspaceTime } from "../event_times";
import { marks } from "./ai_marks";
import { Decide, TimePassed } from "../ui/proposal-row";
import { fmtDate, fmtDay, fmtMinutes, fmtSecondsShort, fmtTime, fmtTimeOfDay, fmtTimeSpan, fmtWeekday, localDay, workspaceToday } from "../format";
import { addDays } from "../calendar";
import { allDayDays, dayOf, instant, validTimezone, wallClock } from "../zone";
import { draggable } from "../dnd";
import { desktopKeys } from "../platform";
import { attempt, deleteNote, EditedSince, finishTask, type Step, undoable, undoNote, updateWithUndo } from "../notify";
import { LoadState } from "./load_state";
import { ZoneNotice } from "./zone_notice";
import { DayTray } from "./today_tray";
import { TodayTray } from "./tray_questions";
import { keptDraft } from "../tray_draft";
import { countLabel, cardToShow, needsCount, refreshNeeds, setTodayTab, todayTab } from "../needs";
import { needsWords } from "../needs_words";
import { talkCards } from "../one_place";
import { tip } from "../ui/tip";
import { Button } from "../ui/button";
import { CheckButton } from "../ui/check-button";
import { EmptyState } from "../ui/empty-state";
import { RoutineIcon } from "./routine_icon";
import { DraftNotice } from "./tasks";
import { BackButton } from "../ui/back-button";
import { IconButton } from "../ui/icon-button";
import { OverflowMenu, type Action } from "../ui/overflow-menu";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { PanePageBar } from "../ui/pane_page_bar";
import { Progress } from "../ui/progress";
import { Stepper } from "../ui/stepper";
import { Tabs } from "../ui/tabs";
import { RelatedStrip } from "./related_strip";
import { allDayRows, buildTimeline, endOfWeek, eventDone, minutesOf as lengthOf, questions, roomIn, startIn, tookTasks, tooLateForLater, type Gap, type Question, type Row } from "../today_timeline";
import { nearestDuration } from "../task_choices";
import { isTyping, overlayOpen } from "../keys";
import { fetchBestHours, type BestHours } from "../best_hours";
import { countTasks, lateCount, overdueNow, overdueText, slippedTasks } from "../views/slipped";
import { SourceLine, WithReply } from "~/ui/source-line";

export const HOUR = 3_600_000;

// Loaded once something waits beside the timeline or the full list opens. A
// file that can't be loaded (chunks.ts tells) leaves the rest of Today, and is
// asked for again, which `lazy` can't do.
const [needsYou, setNeedsYou] = createSignal<typeof import("./needs_you").default>();
const loadNeedsYou = () => import("./needs_you").then((m) => { setNeedsYou(() => m.default); }, () => {});

const OtherDay = lazy(() => import("./other_day"));

// Desktop app only; shows nothing while the activity log is off.
const TodayActivity = lazy(() => import("../activity_log_view").then((m) => ({ default: m.TodayActivity })));

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
// An open row shows this many before "Show more".
const SHOWN = 5;

// A day's work window as instants, or nulls when it isn't a work day.
export function workWindow(store: Store, date: string, tz: string | undefined) {
  const days = store.preferences.work_days;
  const weekday = WEEKDAYS[localDay(date).getDay()].toLowerCase();
  if (Array.isArray(days) && !days.includes(weekday)) return { start: null, end: null };
  const at = (value: string) => {
    const [h, m] = value.split(":").map(Number);
    return Number.isFinite(h) ? instant(date, h, m || 0, tz).getTime() : null;
  };
  return { start: at(store.pref("work_start")), end: at(store.pref("work_end")) };
}

export const clock = (ms: number, format: string, tz: string | undefined) => fmtTime(new Date(ms).toISOString(), format, tz);

type LaterState = { date: string; ids: string[]; last: string | null };
type Later = ReturnType<typeof laterToday>;
// Tasks put off with "Later today", kept in storage until the day ends.
// `last` is the one the tray offers to undo.
function laterToday(store: Store, today: () => string | undefined) {
  const key = `later_today:${store.accountId}`;
  const load = (): LaterState | null => { try { return JSON.parse(store.read(key) || "null"); } catch { return null; } };
  const [state, setState] = createSignal(load());
  const current = (): LaterState => {
    const s = state();
    return s && s.date === today() ? s : { date: today() || "", ids: [], last: null };
  };
  const save = (next: LaterState) => { setState(next); store.write(key, JSON.stringify(next)); };
  return {
    ids: createMemo((): ReadonlySet<string> => new Set(current().ids)),
    last: () => current().last,
    skip: (id: string) => { const c = current(); save({ ...c, ids: [...c.ids.filter((x) => x !== id), id], last: id }); },
    undo: (id: string) => { const c = current(); save({ ...c, ids: c.ids.filter((x) => x !== id), last: null }); }
  };
}

// The key of the "Without a time" row; a stretch of free time has its end.
export const LEFT = 0;

// Which of those rows is open, one at a time. `shape` lists what the timeline
// shows while `open` is, so a press that comes right after it changed, meant
// for what was under the pointer before, is ignored. Keys have no pointer.
type OpenRow = ReturnType<typeof createOpenRow>;
export function createOpenRow(day: () => string, shape: (open: number | null) => (string | number)[]) {
  const [open, setOpen] = createSignal<number | null>(null);
  const [all, setAll] = createSignal(false);
  const show = (key: number | null) => batch(() => { setAll(false); setOpen(key); });
  createEffect(on(createMemo(day), () => show(null), { defer: true }));
  let changed = 0;
  createEffect(on(createMemo(() => [open(), all(), ...shape(open())].join()), () => { changed = Date.now(); }, { defer: true }));
  return {
    open, all,
    showAll: () => setAll(true),
    toggle: (key: number) => show(open() === key ? null : key),
    settle: (ol: HTMLElement) => ol.addEventListener("click", (e) => {
      if (!e.detail || Math.abs(Date.now() - changed) >= MOVED_MS) return;
      e.preventDefault();
      e.stopPropagation();
    }, true)
  };
}

// The rows with the same object for each one that did not change, and for a
// stretch while its end stays. <For> then leaves their elements in place: a
// moved one loses the focus and a menu open in it.
interface FreeRow { kind: "free"; at: number; until: number }
export function keepRows<T extends { kind: string; at: number }>(rows: () => (T | Gap)[]) {
  let kept = new Map<string, Exclude<T, Gap> | FreeRow>();
  return createMemo(() => {
    const next: typeof kept = new Map();
    for (const row of rows()) {
      const gap = row.kind === "gap" ? row as Gap : null;
      // The Now card reads its row where it is drawn: a reply being typed in it
      // stays through a change of its task.
      const key = gap ? `gap ${gap.until}` : row.kind === "now" ? `now ${(row as unknown as Row & { kind: "now" }).task.id}` : JSON.stringify(row);
      const same = kept.get(key) ?? (gap ? { kind: "free" as const, at: gap.at, until: gap.until } : row as Exclude<T, Gap>);
      same.at = row.at;
      next.set(key, same);
    }
    kept = next;
    return [...next.values()];
  });
}

type PendingRow = { kind: "ai"; at: number; title: string; action: AiAction };

// The height of Today's two columns, or 0 while CSS (styles/app/today.css) has
// one: the breakpoint is read from it, so that the two can't disagree. One
// column in a short tile is marked `data-low`, and two in a higher one `data-columns`. A phone on its side is short
// and wide, and keeps one.
function useColumns(el: () => HTMLElement | undefined) {
  const [height, setHeight] = createSignal(0);
  createEffect(() => {
    const node = el();
    if (!node) return;
    const read = () => {
      const short = !!node.closest("[data-tile-short]");
      node.toggleAttribute("data-low", short && document.documentElement.dataset.phone === "on");
      const grid = getComputedStyle(node).display === "grid";
      if (short && !grid) node.toggleAttribute("data-low", true);
      node.toggleAttribute("data-columns", grid && !short);
      setHeight(grid ? node.clientHeight || Infinity : 0);
    };
    read();
    // The tile's height decides too (observeTile).
    document.addEventListener("tilechange", read);
    onCleanup(() => document.removeEventListener("tilechange", read));
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(read);
    observer.observe(node);
    onCleanup(() => observer.disconnect());
  });
  return height;
}
// Columns lower than this have room for one card above the note.
const TWO_CARDS = 500;

// Today's timeline beside the day's note, with arrows to other days. A
// past day shows what happened; a later day shows what is planned.
// `at` and `best` draw a fixed day, as the home page does.
export function TimelineScreen(props: { store: Store; nav: Nav; actions: (date: string, isToday: boolean) => Action[]; at?: number; best?: BestHours | undefined }) {
  const store = useStore(props.store);
  const [offset, setOffset] = createSignal(0);
  const today = () => store().today?.date;
  const date = () => (today() ? addDays(today()!, offset()) : workspaceToday());
  const isToday = () => offset() === 0;
  const draft = keptDraft(props.store, () => props.store.keptKey(isToday() ? "draft" : `draft ${date()}`));
  const title = () => offset() === 0 ? "Today" : offset() === -1 ? "Yesterday" : offset() === 1 ? "Tomorrow" : WEEKDAYS[localDay(date()).getDay()];
  // Session only: questions answered or put off, shared by the header link
  // and the timeline, which keeps the asked task out of the free time.
  const [dismissed, setDismissed] = createSignal<ReadonlySet<string>>(new Set());
  const later = laterToday(props.store, today);
  const needs = () => needsWords(store(), count());
  onMount(() => void refreshNeeds(props.store));
  // Needs you shows on today only, so choosing it on another day goes there.
  const tab = () => (isToday() && props.at == null ? todayTab() : "timeline");
  const full = () => tab() === "needs";
  const count = createMemo(() => needsCount(store()) - talkCards()(store()).length);
  const [columns, setColumns] = createSignal<HTMLElement>();
  const height = useColumns(columns);
  const wide = createMemo(() => height() > 0);
  const room = createMemo(() => (height() < TWO_CARDS ? 1 : 2));
  const [undoing, setUndoing] = createSignal(false);
  const beside = () => wide() && !full();
  const loaded = createMemo((was: boolean) => was || full() || (beside() && isToday() && count() > 0), false);
  const load = () => { if (loaded() && !needsYou()) void loadNeedsYou(); };
  createEffect(on([loaded, full], load));
  window.addEventListener("online", load);
  onCleanup(() => window.removeEventListener("online", load));
  // Today's box shows under the open card only where it answers its question.
  const [asking, setAsking] = createSignal(false);
  const openList = () => { setTodayTab("needs"); setOffset(0); };
  let title1!: HTMLHeadingElement;
  let arrow: HTMLButtonElement | undefined;
  let backArrow: HTMLButtonElement | undefined;
  const back = () => {
    setTodayTab("timeline");
    (arrow?.isConnected ? arrow : title1).focus();
  };
  // The link goes with the other day, so the focus moves to the next day's arrow.
  const toToday = (e: MouseEvent & { currentTarget: HTMLElement }) => {
    const next = e.currentTarget.parentElement!.querySelector<HTMLElement>(".day-nav > :last-child");
    setOffset(0);
    next?.focus();
  };
  createEffect(() => { if (cardToShow()) setOffset(0); });
  // The page has its own Escape once it has loaded (needs_you.tsx).
  createEffect(() => {
    if (!full() || !wide() || needsYou()) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.shiftKey || e.defaultPrevented || isTyping(e.target) || overlayOpen()) return;
      if (e.target !== document.body && !columns()?.closest(".page")?.contains(e.target as Node)) return;
      e.preventDefault();
      back();
    };
    document.addEventListener("keydown", onKey);
    onCleanup(() => document.removeEventListener("keydown", onKey));
  });
  return (
    <>
      <header class="tl-head">
        <h1 ref={title1} tabindex="-1" classList={{ "repeats-bar": isToday() }}>{title()}</h1><span class="sub">{fmtDate(localDay(date()))}</span>
        <Show when={isToday() && store().today}><QuestionLink store={props.store} dismissed={dismissed()} dismiss={(id) => setDismissed(new Set([...dismissed(), id]))} restore={(id) => setDismissed(new Set([...dismissed()].filter((d) => d !== id)))} /></Show>
        <div class="actions tl-head-menu">
          <OverflowMenu actions={props.actions(date(), isToday())} />
          <Show when={!isToday()}><Button variant="link" size="sm" class="back-today h-auto p-0" aria-label="Back to today" onClick={toToday}>Today</Button></Show>
          {/* Last: the actions differ between today and other days. */}
          <Stepper class="day-nav" unit="day" onStep={(d) => { setTodayTab("timeline"); setOffset(offset() + d); }} />
        </div>
      </header>
      <ZoneNotice store={props.store} />
      <Show when={store().today} fallback={<LoadState error={store().error} retry={() => props.store.refresh()} />}>
        <Show when={!wide()}>
          <Tabs id="today-tab" label="Today" panel={(id) => (id === "needs" ? "today-needs" : "today-panel")} value={tab()} onChange={(id) => (id === "needs" ? openList() : setTodayTab(id))}
            items={[{ id: "timeline", label: "Timeline", icon: Sun }, { id: "needs", label: "Needs you", icon: Bell, count: countLabel(count()), dot: needs() }]} />
        </Show>
        <div class="today-timeline" ref={setColumns} data-other={isToday() ? undefined : ""} data-needs={full() ? "" : undefined}>
          <section class="tl-main" id="today-panel" hidden={full()} {...(wide() ? { "aria-label": "Timeline" } : { role: "tabpanel", "aria-labelledby": "today-tab-timeline" })}>
            <Switch>
              <Match when={isToday()}>
                <TodayTimeline store={props.store} nav={props.nav} dismissed={dismissed()} later={later} at={props.at} best={props.best} hidden={full()} />
              </Match>
              <Match when={offset() < 0}><Suspense><OtherDay store={props.store} nav={props.nav} date={date()} past /></Suspense></Match>
              <Match when={offset() > 0}><Suspense><OtherDay store={props.store} nav={props.nav} date={date()} past={false} /></Suspense></Match>
            </Switch>
          </section>
          <section class="tl-needs" id="today-needs" hidden={!full() && !(wide() && (count() || (isToday() && undoing())))} {...(wide() ? { "aria-labelledby": "today-needs-title" } : { role: "tabpanel", "aria-labelledby": "today-tab-needs" })}>
            <Show when={wide()}>
              <div class="tl-needs-head">
                <Show when={full()}><BackButton title="Back to the timeline" ref={(el) => { backArrow = el; }} onClick={back} /></Show>
                <h2 id="today-needs-title">Needs you<Show when={!full() && count()}>{" "}<span class="count">{countLabel(count())}</span></Show></h2>
                <Show when={!full()}><IconButton label="Open Needs you" size="sm" ref={(el) => { arrow = el; }} onClick={() => { openList(); backArrow?.focus(); }}><ArrowRight size={16} aria-hidden="true" /></IconButton></Show>
              </div>
            </Show>
            <Show when={loaded() && needsYou()}>{(NeedsYou) => (
              <div class="tl-needs-list" hidden={!full() && !(wide() && isToday())}>
                <Suspense><Dynamic component={NeedsYou()} store={props.store} nav={props.nav} compact={beside() ? room() : undefined} hidden={!full() && !(wide() && isToday())} back={back} undoing={setUndoing} asking={setAsking} /></Suspense>
              </div>
            )}</Show>
          </section>
          <Show when={date()} keyed>{(d) => (
            <Show when={isToday()} fallback={<DayTray store={props.store} nav={props.nav} date={d} offset={offset()} draft={draft()} />}>
              <TodayTray store={props.store} nav={props.nav} date={d} hidden={full() && !asking()} bare={full()}><LaterLine store={props.store} later={later} /></TodayTray>
            </Show>
          )}</Show>
          {/* In one column the note stays over the end of the pane. */}
          <Show when={!full() && props.at == null}>
            <PanePageBar from={columns} pane=".main" scroller={wide() ? columns()?.querySelector<HTMLElement>(".tl-main") : null} foot={() => (wide() ? null : columns()?.querySelector<HTMLElement>(":scope > .today-tray"))} />
          </Show>
        </div>
      </Show>
    </>
  );
}

// The "How long did it take?" answers, as fractions of the planned length.
const TOOK_FACTORS: [string, number][] = [["½×", 0.5], ["1×", 1], ["2×", 2], ["3×", 3]];

// Tasks asked "How long did it take?" today, answered or skipped, kept in
// storage until the day ends like `laterToday`.
function tookAsked(store: Store, today: () => string) {
  const key = `took_asked:${store.accountId}`;
  const load = (): { date: string; ids: string[] } | null => { try { return JSON.parse(store.read(key) || "null"); } catch { return null; } };
  const [state, setState] = createSignal(load());
  const ids = () => { const s = state(); return s && s.date === today() ? s.ids : []; };
  return {
    ids,
    add: (id: string) => {
      const next = { date: today(), ids: [...ids(), id] };
      setState(next);
      store.write(key, JSON.stringify(next));
    }
  };
}

// After Done the next task takes its place under the pointer; its Done waits
// until the pointer leaves or SETTLE_MS pass.
function createFinish<T>(finish: (of: T) => void) {
  const [settling, setSettling] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const settled = () => { clearTimeout(timer); setSettling(false); };
  // A keyboard Done has no pointer to guard, and a disabled Done could not
  // take the focus the finished row had.
  const finishNow = (of: T, byPointer: boolean) => {
    if (byPointer) {
      setSettling(true);
      clearTimeout(timer);
      timer = setTimeout(settled, SETTLE_MS);
    }
    finish(of);
  };
  return { settling, settled, finishNow };
}

// The questions as a link beside the date: overdue tasks, finished tasks
// to ask the time taken of, then one task with no date that has waited too
// long, paged one at a time.
function QuestionLink(props: { store: Store; dismissed: ReadonlySet<string>; dismiss: (id: string) => void; restore: (id: string) => void }) {
  const store = useStore(props.store);
  const [open, setOpen] = createSignal(false);
  // The question shown, and its place, which the next one takes when it goes.
  const [shown, setShown] = createSignal({ id: "", place: 0 });
  const today = () => store().today!.date;
  const asked = tookAsked(props.store, today);
  const took = createMemo(() => {
    if (store().preferences.ask_task_actuals === false) return [];
    const focus = new Map<string, number>();
    for (const s of store().focusSessions.values()) {
      if (s.task_id && s.ended_at) focus.set(s.task_id, (focus.get(s.task_id) || 0) + (Date.parse(s.ended_at) - Date.parse(s.started_at)) / 60_000);
    }
    const tz = store().pref("timezone") || undefined;
    return tookTasks(dayTasks(store()), focus, instant(today(), 0, 0, tz).getTime(), asked.ids());
  });
  const zone = () => validTimezone(store().pref("timezone"));
  const overdue = createMemo(() => overdueNow(store()));
  const list = createMemo(() => questions(overdue(), unscheduledTasks(store(), today()), Date.now(), props.dismissed, took()));
  // The tasks that Replan plans again. Two or more are offered it as one,
  // above the questions.
  const slipped = createMemo(() => (store(), new Set(slippedTasks(props.store).map((t) => t.id))));
  const replan = () => slipped().size >= 2;
  const at = () => {
    const place = list().findIndex((q) => q.task.id === shown().id);
    return place < 0 ? Math.min(shown().place, list().length - 1) : place;
  };
  const current = () => list()[at()];
  const show = (place: number) => setShown({ id: list()[place]?.task.id ?? "", place });
  createEffect(on(list, () => show(Math.max(at(), 0))));
  createEffect(() => { if (!list().length && !replan()) setOpen(false); });
  const tomorrow = () => addDays(today(), 1);
  const { settling, settled, finishNow } = createFinish((task: Task) => void finishTask(props.store, task.id));

  // The answered question leaves the list, so the next one takes its place. It
  // comes back when the change fails or is undone.
  async function answer(label: string, change: (t: Task) => Promise<Step>) {
    const task = current()!.task;
    props.dismiss(task.id);
    const saved = await attempt(async () => {
      const { undo, redo } = await change(task);
      props.dismiss(task.id);
      undoNote(label, async () => { await undo(); props.restore(task.id); }, async () => { await redo(); props.dismiss(task.id); });
    });
    if (!saved) props.restore(task.id);
  }
  async function someday(task: Task): Promise<Step> {
    const redo = () => props.store.pauseTask(props.store.serverId(task.id));
    await redo();
    return { undo: () => props.store.resumeTask(props.store.serverId(task.id)), redo };
  }
  // An old time goes too, because a task sits on the day of its time before
  // the day it is due. A repeating task keeps its clock time, which the
  // server gives to the next occurrence.
  function due(day: string, label: string) {
    const time = (t: Task) => {
      if (!t.scheduled_at) return {};
      if (!t.recurrence) return { scheduled_at: null };
      const { hour, minute } = wallClock(new Date(t.scheduled_at), zone());
      return { scheduled_at: instant(day, hour, minute, zone()).toISOString() };
    };
    void answer(label, (t) => undoable(props.store, t, { due_on: day, ...time(t) }, (fields) => props.store.updateTask(props.store.serverId(t.id), fields)));
  }
  function remove() {
    const task = current()!.task;
    props.dismiss(task.id);
    const held = props.store.holdDelete("task", task.id);
    deleteNote(`Deleted ${task.title || "task"}`, { undo: () => { held.undo(); props.restore(task.id); }, settled: held.settled });
  }
  // A time-taken answer or Skip is kept for the day and counts toward its
  // limit; Undo of a saved time does not ask again.
  function tookAnswer(minutes: number | null) {
    const task = current()!.task;
    asked.add(task.id);
    if (minutes != null) void updateWithUndo(props.store, task, { actual_minutes: minutes }, `Took ${fmtMinutes(minutes)}`);
  }
  const meta = (q: Question) => q.kind === "overdue" ? `was due ${fmtDay(q.task.due_on!, today())}`
    : q.kind === "took" ? `How long did it take? You planned ${fmtMinutes(q.planned)}.` : `has had no date for ${q.weeks} weeks`;
  const others = () => list().filter((q) => q.kind !== "overdue").length;
  // Replan leaves out tasks that wait on another one, and the questions leave
  // out blocks missed earlier today, which count only while Replan is offered.
  const late = () => lateCount(slipped(), list().flatMap((q) => (q.kind === "overdue" ? q.task : [])));
  const onlyTook = () => list().length > 0 && list().every((q) => q.kind === "took");
  const words = () => {
    if (late()) return `${overdueText(late())}${others() ? ` and ${others()} to decide` : ""}`;
    return `${onlyTook() ? "How long" : "To decide"}, ${countTasks(others())}`;
  };
  function startReplan() {
    setOpen(false);
    void import("./autoplan").then((m) => m.resetMyDay(props.store));
  }

  return (
    <Show when={list().length || replan()}>
      <Popover open={open()} onOpenChange={(o) => { if (o) show(0); setOpen(o); }} placement="bottom-start">
        <PopoverTrigger as={Button} variant="link" size="sm" tone={onlyTook() && !late() ? "quiet" : "warn"} class="q-link" aria-label={words()} ref={(el: HTMLElement) => tip(el, words, "bottom-start")}>
          <Show when={!onlyTook() || late()}><span class="presence-dot" aria-hidden="true" /></Show>
          {late() ? "Overdue" : onlyTook() ? "How long?" : "To decide"}
        </PopoverTrigger>
        <PopoverContent class="q-pop w-[340px]" trapFocus onPointerLeave={settled}>
          <Show when={replan()}>
            <div class="q-replan">
              <span>Overdue tasks</span>
              <Button size="sm" disabled={store().offline} title={store().offline ? "Needs a connection" : undefined} onClick={startReplan}>Replan</Button>
            </div>
          </Show>
          <Show when={current()}>{(q) => (
            <>
              <Show when={list().length > 1}>
                <Stepper class="q-pager" unit="question" atStart={at() === 0} atEnd={at() === list().length - 1} onStep={(d) => show(at() + d)}>
                  <span>{at() + 1} of {list().length}</span>
                </Stepper>
              </Show>
              <b class="q-title">{q().task.title}</b>
              <span class="tl-meta">{meta(q())}</span>
              <Show when={q().kind === "took" ? q() as Extract<Question, { kind: "took" }> : null} fallback={<span class="tl-actions">
                <Show when={q().kind === "overdue"} fallback={<>
                  <Button variant="outline" size="sm" onClick={() => due(endOfWeek(today()), "Due this week")}>This week</Button>
                  <Button variant="outline" size="sm" onClick={() => void answer("Moved to Someday", someday)}>Someday</Button>
                  <Button variant="danger-quiet" size="sm" onClick={remove}>Delete</Button>
                </>}>
                  <Button variant="outline" size="sm" data-check disabled={settling()} onClick={(e) => finishNow(q().task, e.detail > 0)}>Done</Button>
                  <Button variant="outline" size="sm" onClick={() => due(today(), "Due today")}>Do today</Button>
                  <Button variant="outline" size="sm" onClick={() => due(tomorrow(), "Due tomorrow")}>Tomorrow</Button>
                  <OverflowMenu actions={[{ label: "Delete", collapse: "full", run: remove }]} />
                </Show>
              </span>}>{(t) => (
                <span class="tl-actions">
                  <For each={TOOK_FACTORS}>{([label, factor]) => {
                    const minutes = () => nearestDuration(t().planned * factor);
                    return <Button variant="outline" size="sm" ref={(el: HTMLElement) => tip(el, () => fmtMinutes(minutes()), "bottom")} onClick={() => tookAnswer(minutes())}>{label}</Button>;
                  }}</For>
                  <Button variant="ghost" size="sm" onClick={() => tookAnswer(null)}>Skip</Button>
                </span>
              )}</Show>
            </>
          )}</Show>
        </PopoverContent>
      </Popover>
    </Show>
  );
}

// Free time on Today also offers tasks due this soon, the earliest first.
const DUE_AHEAD_DAYS = 3;

// Open top-level tasks with no time and no pause, due from `date` to
// `ahead` days after it, or undated. With `undated` false, only dated ones.
export function unscheduledTasks(s: Store, date: string, undated = true, ahead = 0, now = Date.now()) {
  const last = ahead ? addDays(date, ahead) : date;
  return dayTasks(s, now).filter((t) => !isClosed(t) && !t.scheduled_at && !t.paused_at && (t.due_on ? t.due_on >= date && t.due_on <= last : undated));
}

// The top-level tasks a day shows: the member's own and those assigned to
// nobody, less the open ones snoozed at `now`.
export function dayTasks(s: Store, now = Date.now()) {
  return ([...s.tasks.values()] as Task[]).filter((t) => !t.parent_id && s.mine(t) && (isClosed(t) || !isSnoozed(t, now)));
}

function TodayTimeline(props: { store: Store; nav: Nav; dismissed: ReadonlySet<string>; later: Later; at?: number | undefined; best?: BestHours | undefined; hidden?: boolean }) {
  const store = useStore(props.store);
  const [now, setNow] = createSignal(props.at ?? Date.now());
  // While a reply is typed the clock waits, so the next task doesn't take its
  // card.
  let typing = false;
  if (props.at == null) {
    const timer = setInterval(() => { if (!typing) setNow(Date.now()); }, 60_000);
    onCleanup(() => clearInterval(timer));
    // Keeps "<writer> is on it" fresh. Loaded apart from the startup scripts.
    let stop: (() => void) | undefined;
    let left = false;
    import("../working").then((m) => { if (!left) stop = m.watchWorking(props.store); }).catch(() => {});
    onCleanup(() => { left = true; stop?.(); });
  } else createEffect(() => setNow(props.at!));
  // Session only: a task picked from the free time, and whether the rows
  // before Now are open.
  const [picked, setPicked] = createSignal<string | null>(null);
  const [earlierOpen, setEarlierOpen] = createSignal(false);
  const { settling, settled, finishNow } = createFinish((of: Task | CalendarEvent) => "starts_at" in of ? finishEvent(props.store, of) : done(props.store, of));

  const day = () => store().today!;
  const tz = () => store().pref("timezone") || undefined;
  const today = () => day().date;
  const dayEnd = () => instant(addDays(today(), 1), 0, 0, tz()).getTime();
  const sorted = createMemo(() => {
    const s = store();
    const onToday = (iso: string | null | undefined) => !!iso && dayOf(new Date(iso), tz()) === today();
    const scheduled: Task[] = [], doneToday: Task[] = [], late: Task[] = [];
    // Read every minute, so a snoozed task comes back when it wakes.
    const at = now();
    for (const t of dayTasks(s, at)) {
      const on = timesOf(t, tz()).filter((time) => onToday(time.scheduled_at));
      if (on.length) scheduled.push(...on);
      else if (t.status === "done" && onToday(t.completed_at)) doneToday.push(t);
      else if (!isClosed(t) && !t.paused_at && !laterTime(t, at) && (t.scheduled_at ? Date.parse(t.scheduled_at) < at : t.due_on && t.due_on < today())) late.push(t);
    }
    return { scheduled, doneToday, late, unscheduled: unscheduledTasks(s, today(), true, DUE_AHEAD_DAYS, at) };
  });
  // The stale task being asked about stays out of the free time until answered.
  const asking = createMemo(() => questions([], sorted().unscheduled, now(), props.dismissed).map((q) => q.task.id));
  const timeline = createMemo(() => {
    const s = store();
    const window = workWindow(s, today(), tz());
    const { scheduled, doneToday, unscheduled, late } = sorted();
    // As in autoplan, a task waiting for an open task is not suggested.
    const ready = (t: Task) => !openBlockers(t, (id) => s.tasks.get(id)).length;
    return buildTimeline({
      now: now(), workStart: window.start, workEnd: window.end, dayStart: instant(today(), 0, 0, tz()).getTime(), dayEnd: dayEnd(),
      events: day().events || [], scheduled, doneToday,
      unscheduled: unscheduled.filter((t) => !asking().includes(t.id) && ready(t)),
      late: late.filter((t) => !props.dismissed.has(t.id) && ready(t)),
      // One answered with a later day in the header's questions doesn't lead today.
      skipped: new Set([...props.later.ids(), ...[...props.dismissed].filter((id) => (s.tasks.get(id)?.due_on ?? "") > today())]), picked: picked(),
      defaultMinutes: defaultMinutes(s)
    });
  });
  const progress = createMemo(() => {
    const { scheduled, doneToday, unscheduled } = sorted();
    const done = doneToday.length + scheduled.filter((t) => t.status === "done").length;
    const left = scheduled.filter((t) => !isClosed(t)).length + unscheduled.filter((t) => t.due_on === today()).length;
    return { done, total: done + left };
  });
  // Rows whose time has passed fold into one line: tasks and events once they
  // end, done rows at once. A done row not finished today sits at its
  // scheduled time, which can still be ahead, so it waits for that time.
  // `now` ticks once a minute, so a task just finished is not compared to it.
  const split = createMemo(() => {
    const finishedAt = (r: Extract<Row, { kind: "done" }>) => r.at === Date.parse(r.task.completed_at || "");
    const over = (r: Row) => (r.kind === "done" && (finishedAt(r) || r.at <= now())) || ((r.kind === "task" || r.kind === "event") && rowEnd(r) <= now());
    const rows = timeline().rows;
    return { earlier: rows.filter(over), rest: rows.filter((r) => !over(r)) };
  });
  const gaps = createMemo(() => timeline().rows.filter((r) => r.kind === "gap"));
  const tick = () => props.at ?? setNow(Date.now());
  // A routine with a finish-by time has a row where it must start to make it.
  // It takes no free time.
  const routineRows = createMemo(() => (day().routines || []).flatMap((routine) => {
    if (!routine.finish_by) return [];
    const [h = 0, m = 0] = routine.finish_by.split(":").map(Number);
    const until = instant(today(), h, m, tz()).getTime();
    return [{ kind: "routine" as const, at: Math.max(instant(today(), 0, 0, tz()).getTime(), until - (routine.predicted_seconds || 0) * 1000), until, routine }];
  }));
  const routinesIn = (gap?: Gap) => {
    const fits = (r: Routine, g: Gap) => (r.predicted_seconds || 0) / 60 <= roomIn(g, now());
    return (day().routines || []).filter((r) => !r.finish_by && (gap ? fits(r, gap) : !gaps().some((g) => fits(r, g))));
  };
  // Events and timed tasks the AI proposes for today, dashed among the
  // rows until accepted or skipped. They take no free time yet.
  const pending = createMemo(() => store().ai.proposals.flatMap((action): PendingRow[] => {
    const row = (title: string, at: Date | null) =>
      at && dayOf(at, tz()) === today() ? [{ kind: "ai" as const, at: at.getTime(), title, action }] : [];
    if (action.tool === "events_create") return row(pendingEvent(action).title, eventTimes(props.store, action).start);
    if (action.tool === "tasks_create") return row(pendingTask(action).title, workspaceTime(props.store, action.arguments.scheduled_at));
    if (action.tool === "events_update" && action.arguments.starts_at) {
      const before = (day().events || []).find((e) => e.id === action.arguments.id);
      return before ? row(movedEvent(action, before).title, eventTimes(props.store, action).start) : [];
    }
    return [];
  }));
  // The Earlier line sorts at its first row's time, so a missed task in the
  // Now row stays above it; on a tie it comes first. One object per time, so
  // <For> keeps the line (and its focus) across ticks.
  const foldAt = createMemo(() => split().earlier[0]?.at);
  const fold = createMemo(() => { const at = foldAt(); return at == null ? [] : [{ kind: "earlier" as const, at }]; });
  // Best hours (G26): a line at their start, and the spine of the rows in
  // them turns green, while they are still ahead or running.
  const [fetchedBest] = createResource(() => props.at == null && store().accountId, () => fetchBestHours(props.store));
  const band = createMemo(() => {
    const best = props.best ?? fetchedBest();
    if (!best) return null;
    const at = (hm: string) => {
      const [h = 0, m = 0] = hm.split(":").map(Number);
      return h >= 24 ? dayEnd() : instant(today(), h, m, tz()).getTime();
    };
    const start = at(best.start), end = at(best.end);
    return end > now() && start < end ? { start, end } : null;
  });
  const bandHead = createMemo(() => { const b = band(); return b ? [{ kind: "band" as const, at: b.start }] : []; });
  const rest = keepRows(() => [...bandHead(), ...fold(), ...split().rest, ...routineRows(), ...pending()].sort((a, b) => a.at - b.at));
  // The hours left after the last row, which spread over the spare height
  // when the note sits under the timeline.
  const restHours = createMemo(() => {
    const rows = rest();
    if (!rows.length) return [];
    const last = Math.max(now(), ...rows.map((r) => r.kind === "event" ? rowEnd(r) : "until" in r ? r.until : "minutes" in r ? r.at + r.minutes * 60_000 : r.at));
    const step = 2 * HOUR, start = instant(today(), 0, 0, tz()).getTime();
    const hours: number[] = [];
    for (let at = start + (Math.floor((last - start) / step) + 1) * step; at < dayEnd(); at += step) hours.push(at);
    return hours;
  });
  const nowRow = createMemo(() => timeline().rows.find((r) => r.kind === "now"));
  const bandOf = createMemo(() => {
    const b = band();
    const marks = new Map<object, "only" | "first" | "mid" | "last">();
    if (!b) return marks;
    const inside = rest().filter((r) => r.kind !== "earlier" && r.at >= b.start && r.at < b.end);
    inside.forEach((r, i) => marks.set(r, inside.length === 1 ? "only" : i === 0 ? "first" : i === inside.length - 1 ? "last" : "mid"));
    return marks;
  });

  const skip = (id: string) => { props.later.skip(id); if (picked() === id) setPicked(null); };
  // To the Now row's end. A missed task's is over, so it runs for the row's length.
  async function focus(row: { task: Task; at: number; minutes: number }) {
    const left = Math.ceil((row.at - Date.now()) / 60_000 + row.minutes);
    if (await attempt(() => props.store.startFocus(row.task.id, left > 0 ? left : row.minutes))) props.nav.go("focus");
  }
  const tf = () => store().timeFormat;
  const left = () => timeline().left;
  const free = createOpenRow(() => `${store().accountId} ${today()}`, (open) => {
    const gap = gaps().find((g) => g.until === open);
    const items = open === LEFT ? [...left(), ...routinesIn()] : gap ? [...gap.tasks, ...routinesIn(gap)] : [];
    const past = earlierOpen() ? split().earlier.map((r) => "task" in r ? r.kind + r.task.id : "") : [];
    return [String(earlierOpen()), ...past, ...rest().map((r) => "task" in r ? r.kind + r.task.id : r.kind === "event" ? r.event.id : r.kind === "routine" ? r.routine.id : r.kind === "free" ? r.until : r.kind), ...items.map((i) => i.id)];
  });

  return (
    <>
      <Show when={progress().total}>
        <div class="tl-progress tl-progress-today">
          <Progress label="Tasks done today" value={progress().done} max={progress().total} tone="ok" />
          <span>{progress().done} of {progress().total}<span class="tl-done-word"> done</span></span>
        </div>
      </Show>
      <ol class="tl" data-clock={tf()} ref={free.settle} onPointerLeave={settled}>
        <Show when={desktopKeys()}>
          <Suspense><TodayActivity store={props.store} from={instant(today(), 0, 0, tz()).getTime()} to={now()} clock={(ms) => clock(ms, tf(), tz())} /></Suspense>
        </Show>
        <AllDayRows store={props.store} nav={props.nav} date={today()} events={day().events || []} />
        <For each={rest()} fallback={<Show when={!left().length && !routinesIn().length && !day().events?.some((e) => e.all_day)}><li class="tl-empty">
          <EmptyState size="line" title="Nothing planned" action={<Button variant="link" tone="quiet" size="sm" onClick={() => props.nav.newTask({ due_on: store().today?.date ?? null })}>Add a task</Button>} />
        </li></Show>}>{(row) => row.kind === "earlier" ? (
          <>
            <li class="tl-row tl-earlier"><time>{clock(row.at, tf(), tz())}</time><i />
              <button type="button" class="tl-fold" aria-expanded={earlierOpen()} onClick={() => setEarlierOpen(!earlierOpen())}>{earlierLabel(split().earlier, progress())}</button></li>
            <Show when={earlierOpen()}><For each={split().earlier}>{(r) => <PlainRow store={props.store} nav={props.nav} row={r} check />}</For></Show>
          </>
        ) : row.kind === "band" ? (
          <li class="tl-row tl-band" data-band={bandOf().get(row)}><time>{clock(row.at, tf(), tz())}</time><i />
            <span class="tl-meta">Best hours, until {clock(band()?.end ?? row.at, tf(), tz())}</span></li>
        ) : row.kind === "free" ? (
          <Show when={gaps().find((g) => g.until === row.until)}>{(g) => (
            <QuietRow store={props.store} nav={props.nav} date={today()} at={g().at} band={bandOf().get(row)} label={`${fmtMinutes(g().minutes)} free`}
              id={row.until} free={free} tasks={g().tasks} routines={routinesIn(g())} gaps={gaps()} now={now()} tick={tick} doNow={setPicked} />
          )}</Show>
        ) : row.kind === "routine" ? (
          <QuietRow store={props.store} nav={props.nav} date={today()} at={row.at} band={bandOf().get(row)} routines={[row.routine]} />
        ) : row.kind === "ai" ? (
          <ProposedRow store={props.store} row={row} band={bandOf().get(row)} time={clock(row.at, tf(), tz())} />
        ) : (
          <Switch fallback={<PlainRow store={props.store} nav={props.nav} row={row as Row} band={bandOf().get(row)} running={row.at <= now() && rowEnd(row as Row) > now()} settling={settling()} finish={finishNow} />}>
            <Match when={row.kind === "now" && nowRow()}>{(r) => {
              const end = () => r().at + r().minutes * 60_000;
              // The newest missed task takes the Now row when nothing runs.
              const missed = () => end() <= now();
              const label = () => missed() ? `Missed, ${fmtTimeSpan(new Date(r().at).toISOString(), new Date(end()).toISOString(), tf(), tz())}` : `Now, until ${clock(end(), tf(), tz())}`;
              const then = () => { const at = whenLater(store(), r().task); return at && `, then ${at}`; };
              const [moving, setMoving] = createSignal(false);
              const about = () => <>
                <div class="tl-meta">
                  <Show when={r().task.due_on}>{(due) => <span class="tl-due"><Flag size={16} aria-hidden="true" />due {fmtDay(due(), today())}</span>}</Show>
                  <Show when={blockedMeta(r().task, (id) => store().tasks.get(id))}>{(text) => <span>{text()}</span>}</Show>
                  <Show when={workingMeta(r().task.id)}>{(text) => <span>{text()}</span>}</Show>
                </div>
                <RelatedStrip store={props.store} kind="task" id={r().task.id} open={(id) => props.nav.page(id)} />
                <DraftNotice store={props.store} id={r().task.id} />
              </>;
              const reschedule = () => (
                <ScheduleMenu store={props.store} task={r().task} date={today()} gaps={gaps()} now={now()} tick={tick} open={moving()} setOpen={setMoving} done="Rescheduled"
                  first={[
                    ...(tooLateForLater(now(), dayEnd()) ? [] : [{ label: "Later today", run: () => skip(r().task.id) }]),
                    { label: "Tomorrow", at: r().at, run: () => void updateWithUndo(props.store, r().task, moveToDay(r().task, addDays(today(), 1), tz()), "Moved to tomorrow") }
                  ]}
                  trigger={<PopoverTrigger as={Button} variant="ghost" size="sm">Reschedule</PopoverTrigger>} />
              );
              return (
              <li class="tl-row now" data-band={bandOf().get(row)} data-row data-focus-key="now" data-task-id={r().task.id} data-ref={`task:${r().task.id}`}><time>{clock(r().at, tf(), tz())}<small>to {clock(end(), tf(), tz())}</small></time><i />
                <div class="tl-now" role="group" aria-label={label()}>
                  <button type="button" class="tl-now-title" onClick={() => props.nav.task(r().task.id)} {...draggable(() => ({ type: "task", task_id: r().task.id, time_id: timeId(r().task) }), () => r().task.title)}>{r().task.title}</button>
                  <Show when={r().task.project_id ? store().project(r().task.project_id) : null}>{(p) => <span class="tl-project">{p().name}</span>}</Show>
                  <span class="tl-ends" data-wide={missed() || then() ? "" : undefined}>{missed() ? label() : `Until ${clock(end(), tf(), tz())}`}{then()}</span>
                  <WithReply store={props.store} task={props.hidden || props.at != null ? undefined : r().task} before={about()} typing={(on) => { typing = on; if (!on) setNow(Date.now()); }} after={<>
                    <Button variant="ghost" size="sm" data-check disabled={settling()} onClick={(e) => finishNow(r().task, e.detail > 0)}>{doneLabel(r().task, tz())}</Button>
                    <Show when={missed()}>{reschedule()}</Show>
                    <OverflowMenu actions={[{ label: "Start focus", run: () => void focus(r()) }, ...(missed() || tooLateForLater(now(), dayEnd()) ? [] : [{ label: "Later today", run: () => skip(r().task.id) }])].map((a) => ({ ...a, collapse: "full" }))} />
                  </>}>
                    <SourceLine store={props.store} source={r().task.source} open whole />
                    {about()}
                    <div class="tl-actions">
                      <Button size="sm" onClick={() => focus(r())}>Start focus</Button>
                      <Button variant="outline" size="sm" data-check disabled={settling()} onClick={(e) => finishNow(r().task, e.detail > 0)}>{doneLabel(r().task, tz())}</Button>
                      {/* Missed, "Later today" leads the Reschedule menu so the actions keep one row. */}
                      <Show when={missed()} fallback={
                        <Show when={!tooLateForLater(now(), dayEnd())}><Button variant="ghost" size="sm" onClick={() => skip(r().task.id)}>Later today</Button></Show>
                      }>
                        {reschedule()}
                      </Show>
                    </div>
                  </WithReply>
                </div></li>
              );
            }}</Match>
          </Switch>
        )}</For>
        <For each={restHours()}>{(at) => <li class="tl-row tl-tick" aria-hidden="true"><time>{clock(at, tf(), tz())}</time><i /></li>}</For>
        <Show when={left().length || routinesIn().length}>
          <QuietRow store={props.store} nav={props.nav} date={today()} label="Without a time" count
            id={LEFT} free={free} tasks={left()} routines={routinesIn()} gaps={gaps()} now={now()} tick={tick} doNow={setPicked} />
        </Show>
      </ol>
    </>
  );
}

const done = (store: Store, task: Task) => void timeEdits().then((m) => m.finishTime(store, task));

// Ends the event for Today alone: its times, which Google and the calendar
// have, stay.
function finishEvent(store: Store, event: CalendarEvent) {
  const mark = (to: string | null, was?: string) => {
    const id = store.serverId(event.id);
    if (was && Date.parse(store.eventNow(id)?.done_start ?? "") !== Date.parse(was)) throw new EditedSince("undo");
    store.updateEvent(id, { done_start: to });
  };
  mark(event.starts_at);
  undoNote(`Finished ${event.title || "event"}`, () => mark(null, event.starts_at), () => mark(event.starts_at));
}

// The first of a task's other times still ahead: "Sun 14:00", or "19:00" on
// `today`.
function whenLater(store: Store, task: Task) {
  const at = laterTime(task)?.starts_at;
  if (!at) return "";
  const today = store.today!.date, day = dayAt(at, store.timezone);
  return `${day === today ? "" : day < addDays(today, 7) ? fmtWeekday(localDay(day)) : fmtDay(day, today)} ${store.clock(at)}`.trim();
}

export const defaultMinutes = (s: Store) => Number(s.pref("default_task_minutes")) || 30;
export const minutesOf = (t: Task, s: Store) => lengthOf(t, defaultMinutes(s));
function rowEnd(r: Row) {
  if (r.kind === "event" && !eventDone(r.event)) return Date.parse(r.event.ends_at || r.event.starts_at || "") || r.at;
  if (r.kind === "task") return r.at + r.minutes * 60_000;
  return r.at;
}
function earlierLabel(rows: Row[], progress: { done: number; total: number }) {
  const n = (k: Row["kind"]) => rows.filter((r) => r.kind === k).length;
  const finished = rows.filter((r) => r.kind === "event" && eventDone(r.event)).length;
  const events = (count: number, after: string) => count && `${count} ${count === 1 ? "event" : "events"}${after}`;
  const parts = [
    n("done") && `${progress.done} of ${progress.total} done`,
    events(finished, " done"),
    events(n("event") - finished, ""),
    n("task") && `${n("task")} not done`
  ].filter(Boolean);
  return `Earlier, ${parts.join(", ")}`;
}

// The row's length, with "Blocked by X" after it while an open task blocks
// it, and "AI is on it" while a run works on it.
export function lengthAndBlockers(store: Store, task: Task, minutes: number) {
  return [fmtMinutes(minutes), blockedMeta(task, (id) => store.tasks.get(id)), workingMeta(task.id)].filter(Boolean).join(", ");
}

// Imported on click: the home page draws this screen, and must not load the
// calendar and extension code with it.
export function openEvent(store: Store, nav: Nav, e: CalendarEvent) {
  const { extension_id, record_id } = e;
  if (extension_id && record_id) {
    void import("./open_reference").then((m) => { m.openRecord(store, nav, extension_id, record_id); });
    return;
  }
  void import("./calendar").then((m) => m.eventEditor(store, { event: e })).then((changed) => { if (changed) store.refresh(); });
}

// A done, planned or event row of today or a later day. `running`: an event that
// goes on now has the size of the Now row, and Done where `finish` is given.
// `check`: a planned task has its tick.
export function PlainRow(props: { store: Store; nav: Nav; row: Row; band?: string | undefined; running?: boolean; check?: boolean; settling?: boolean; finish?: (event: CalendarEvent, byPointer: boolean) => void }) {
  const store = useStore(props.store);
  const tz = () => store().pref("timezone") || undefined;
  const time = () => clock(props.row.at, store().timeFormat, tz());
  return (
    <Switch>
      <Match when={props.row.kind === "done" && props.row}>{(r) => (
        <li class="tl-row done" data-band={props.band} data-ref={`task:${r().task.id}`}><time>{time()}</time><i />
          <button type="button" class="tl-title" onClick={() => props.nav.task(r().task.id)}>{r().task.title}</button>
          <span class="sr-only">done</span>
          <Show when={whenLater(store(), r().task)}>{(at) => <small>next {at()}</small>}</Show>
          <SourceLine store={props.store} source={r().task.source} open /></li>
      )}</Match>
      <Match when={props.row.kind === "task" && props.row}>{(r) => (
        <li class="tl-row planned" data-band={props.band} data-ref={`task:${r().task.id}`}><time>{time()}</time>
          <Show when={props.check} fallback={<i />}><CheckButton done={false} label={r().task.title} onCheck={() => done(props.store, r().task)} /></Show>
          <button type="button" class="tl-title" onClick={() => props.nav.task(r().task.id)} {...draggable(() => ({ type: "task", task_id: r().task.id, time_id: timeId(r().task) }), () => r().task.title)}>{r().task.title}</button>
          <small>{lengthAndBlockers(store(), r().task, r().minutes)}</small>
          <SourceLine store={props.store} source={r().task.source} open />
          <DraftNotice store={props.store} id={r().task.id} /></li>
      )}</Match>
      <Match when={props.row.kind === "event" && props.row}>{(r) => {
        const title = () => <button type="button" class={props.running ? "tl-now-title" : "tl-title"} onClick={() => openEvent(props.store, props.nav, r().event)}>{r().event.title || "Untitled"}</button>;
        const note = () => <EventNote store={props.store} event={r().event} note={r().event.feed?.name ?? eventLength(r().event)} />;
        const related = () => <Show when={!r().event.feed}>
          <RelatedStrip store={props.store} kind="event" id={r().event.id} open={(id) => props.nav.page(id)}
            starts={Date.parse(r().event.starts_at)} ends={Date.parse(r().event.ends_at)} />
        </Show>;
        const until = () => `Until ${clock(rowEnd(r()), store().timeFormat, tz())}`;
        return (
        <li class={`tl-row ${props.running ? "now tl-running" : "tl-event"}${eventDone(r().event) ? " done" : ""}${r().event.feed ? ` from-feed c-${r().event.feed!.colour}` : ""}`} data-band={props.band} data-ref={`event:${r().event.id}`}><time>{time()}</time><i />
          <Show when={props.running} fallback={<>{title()}<Show when={eventDone(r().event)}><span class="sr-only">done</span></Show>{note()}<Place event={r().event} />{related()}</>}>
            <div class="tl-now" role="group" aria-label={`Event now, ${until().toLowerCase()}`}>
              <span class="tl-now-when">Now, {until().toLowerCase()}</span>
              {title()}
              <Place event={r().event} />
              <div class="tl-meta"><span class="tl-until">{until()}</span>{note()}</div>
              {related()}
              {/* A feed's event can't be changed here. */}
              <Show when={!r().event.read_only && props.finish}>{(finish) => (
                <div class="tl-actions"><Button variant="outline" size="sm" data-check disabled={props.settling} onClick={(e) => finish()(r().event, e.detail > 0)}>Done</Button></div>
              )}</Show>
            </div>
          </Show></li>
        );
      }}</Match>
    </Switch>
  );
}

// The day's all-day events, before its other rows. They hold no time: free
// time and the Now row don't know of them.
export function AllDayRows(props: { store: Store; nav: Nav; date: string; events: CalendarEvent[] }) {
  const store = useStore(props.store);
  const [open, setOpen] = createSignal(false);
  createEffect(on(() => props.date, () => setOpen(false), { defer: true }));
  const split = createMemo(() => allDayRows(props.events));
  // The same row for an event that didn't change, so a refresh keeps the focus.
  const rows = (events: () => CalendarEvent[]) => keepRows(() => events().map((event) => ({ kind: "event" as const, at: 0, event })));
  const shown = rows(() => split().shown), more = rows(() => split().more);
  const note = (e: CalendarEvent) => {
    const { last } = allDayDays(e.starts_at, e.ends_at, validTimezone(e.timezone) ?? store().timezone);
    return last > props.date ? `to ${fmtDate(localDay(last))}` : e.feed?.name ?? null;
  };
  const row = (event: CalendarEvent, first: () => boolean) => (
    <li class={`tl-row tl-event tl-all-day${event.feed ? ` from-feed c-${event.feed.colour}` : ""}`} data-ref={`event:${event.id}`}><time><span classList={{ "sr-only": !first() }}>All day</span></time><i />
      <button type="button" class="tl-title" onClick={() => openEvent(props.store, props.nav, event)}>{event.title || "Untitled"}</button>
      <EventNote store={props.store} event={event} note={note(event)} />
      <Place event={event} /></li>
  );
  return (
    <>
      <For each={shown()}>{(r, i) => row((r as { event: CalendarEvent }).event, () => i() === 0)}</For>
      <Show when={more().length}>
        <li class="tl-row tl-earlier"><time /><i />
          <button type="button" class="tl-fold" aria-expanded={open()} onClick={() => setOpen(!open())}>{more().length} more all day</button></li>
        <Show when={open()}><For each={more()}>{(r) => row((r as { event: CalendarEvent }).event, () => false)}</For></Show>
      </Show>
    </>
  );
}

const [mapLink, setMapLink] = createSignal<typeof import("../ui/map-link").MapLink>();

// Where an event is, under its title. A web address is no place to go to.
export function Place(props: { event: CalendarEvent }) {
  const place = () => { const text = props.event.location?.trim(); return text && !/^(\w+:\/\/|www\.)\S+$/i.test(text) ? text : ""; };
  createEffect(() => { if (place() && !mapLink()) import("../ui/map-link").then((m) => setMapLink(() => m.MapLink), () => {}); });
  const text = () => <span class="block truncate">{place()}</span>;
  return <Show when={place()}><div class="tl-place"><Show when={mapLink()} fallback={text()}>{(Link) => <Dynamic component={Link()} place={place()} plain={text()} />}</Show></div></Show>;
}

// What an event's row says after its title, or that it isn't saved yet.
function EventNote(props: { store: Store; event: CalendarEvent; note: string | null }) {
  const store = useStore(props.store);
  return (
    <Show when={store().eventNotSent(props.event.id)} fallback={<small>{props.note}</small>}>
      {(why) => <small class="tl-not-sent" title={`Not saved yet: ${why()}`}>Not saved yet</small>}
    </Show>
  );
}

// "1 h", or nothing for an event without a length.
function eventLength(e: CalendarEvent) {
  const minutes = e.starts_at && e.ends_at ? Math.round((Date.parse(e.ends_at) - Date.parse(e.starts_at)) / 60_000) : 0;
  return minutes > 0 ? fmtMinutes(minutes) : null;
}

// A proposed task or event at its time.
function ProposedRow(props: { store: Store; row: PendingRow; band: string | undefined; time: string }) {
  const time = createUniqueId();
  return (
    <li class="tl-row ai-pending" data-band={props.band} {...marks(props.row.action)}><time id={time}>{props.time}</time><i />
      <span class="tl-title">{props.row.title}</span>
      <TimePassed store={props.store} action={props.row.action} />
      <Decide store={props.store} action={props.row.action} describedBy={time} icons />
      <SourceLine store={props.store} source={props.row.action.source} open />
    </li>
  );
}

// A stretch of free time or "Without a time", closed until it is pressed; or,
// without a label, a routine that has its own time.
export function QuietRow(props: {
  store: Store; nav: Nav; date: string; at?: number; band?: string | undefined; label?: string; count?: boolean; id?: number; free?: OpenRow;
  tasks?: Task[]; routines?: Routine[]; gaps?: Gap[]; now?: number; tick?: () => number; doNow?: (id: string) => void;
}) {
  const store = useStore(props.store);
  let row!: HTMLLIElement;
  let button: HTMLButtonElement | undefined;
  const tasks = () => props.tasks ?? [];
  const routines = () => props.routines ?? [];
  const count = () => tasks().length + routines().length;
  const open = () => !props.label || props.free?.open() === props.id;
  const shown = () => (!props.label || props.free?.all() ? Infinity : SHOWN);
  // The row's own stretch leads the menu, so placing a task here is its first choice.
  const gaps = () => [...(props.gaps ?? [])].sort((a, b) => Number(b.until === props.id) - Number(a.until === props.id));
  const toggle = () => {
    props.free?.toggle(props.id!);
    if (open()) show();
  };
  const show = () => {
    // The note's tray sticks over the bottom of a narrow pane.
    const tray = row.closest(".today-timeline")?.querySelector<HTMLElement>(".today-tray");
    row.style.scrollMarginBottom = tray && getComputedStyle(tray).position === "sticky" ? `${tray.offsetHeight}px` : "";
    row.scrollIntoView?.({ block: "nearest" });
  };
  return (
    <li ref={row} class="tl-row tl-quiet" classList={{ "tl-free": !!props.label }} data-band={props.band} on:keydown={(e) => {
      if (e.key !== "Escape" || e.defaultPrevented || !props.label || !open()) return;
      e.preventDefault();
      toggle();
      button?.focus();
    }}>
      <time>{props.at == null ? "" : clock(props.at, store().timeFormat, store().pref("timezone") || undefined)}</time><i />
      <Show when={props.label}>
        <Show when={count()} fallback={<span class="tl-fold">{props.label}</span>}>
          <button type="button" class="tl-fold" ref={button} aria-expanded={open()} data-focus-key={`free:${props.id}`} onClick={toggle}
            // Not for a press, which would miss a row that moved.
            onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) show(); }}>
            {props.label}<Show when={props.count}>{" "}<span class="count">{count()}</span></Show><ChevronRight size={12} aria-hidden="true" />
          </button>
        </Show>
      </Show>
      <Show when={open() && count()}>
        <div class="tl-gap">
          <For each={tasks().slice(0, shown())}>{(t) => (
            <FreeTask store={props.store} nav={props.nav} task={t} date={props.date} gaps={gaps()} now={props.now!} tick={props.tick!} doNow={props.doNow} />
          )}</For>
          <For each={routines().slice(0, Math.max(shown() - tasks().length, 0))}>{(r) => (
            <div class="tl-item" data-focus-key={`routine:${r.id}`}>
              <button type="button" class="tl-pick" onClick={() => props.nav.routine(r.id)} {...draggable({ type: "routine", routine_id: r.id }, r.name)}>
                <span><RoutineIcon icon={r.icon} /> {r.name}</span>
                <small>{[r.predicted_seconds && fmtSecondsShort(r.predicted_seconds), r.finish_by && `by ${fmtTimeOfDay(r.finish_by, store().timeFormat)}`].filter(Boolean).join(", ")}</small>
              </button>
            </div>
          )}</For>
          <Show when={count() > shown()}>
            <Button variant="link" size="sm" tone="quiet" class="h-auto p-0" onClick={() => props.free?.showAll()}>Show {count() - shown()} more</Button>
          </Show>
        </div>
      </Show>
    </li>
  );
}

// A task with no time, with a menu that starts it now or puts it on the
// timeline: a free slot it fits, or a time typed in. A right click or a finger
// held on the row opens the menu too.
function FreeTask(props: { store: Store; nav: Nav; task: Task; date: string; gaps: Gap[]; now: number; tick: () => number; doNow?: ((id: string) => void) | undefined }) {
  const store = useStore(props.store);
  const [open, setOpen] = createSignal(false);
  const doNow = () => props.doNow?.(props.task.id);
  return (
    <div class="tl-item" data-task-id={props.task.id} onContextMenu={(e) => { e.preventDefault(); setOpen(true); }}>
      <button type="button" class="tl-pick" onClick={() => props.nav.task(props.task.id)} {...draggable(() => ({ type: "task", task_id: props.task.id }), () => props.task.title)}>
        <span>{props.task.title}</span><small>{lengthAndBlockers(store(), props.task, minutesOf(props.task, store()))}</small>
      </button>
      <Show when={props.doNow}><Button variant="ghost" size="sm" class="tl-do-now" aria-label={`Do now: ${props.task.title}`} onClick={doNow}>Do now</Button></Show>
      <ScheduleMenu store={props.store} task={props.task} date={props.date} gaps={props.gaps} now={props.now} tick={props.tick} open={open()} setOpen={setOpen} done="Added to the timeline"
        first={props.doNow ? [{ label: "Do now", run: doNow }] : []}
        trigger={<PopoverTrigger as={IconButton} class="tl-add" label={`Add ${props.task.title} to the timeline`} title="Add to timeline"><CalendarPlus size={16} /></PopoverTrigger>} />
      <SourceLine store={props.store} source={props.task.source} open />
      <DraftNotice store={props.store} id={props.task.id} />
    </div>
  );
}

// The free slots `task` fits and an "At" field; choosing one sets its time,
// with Undo back to the time it had.
function ScheduleMenu(props: { store: Store; task: Task; date: string; gaps: Gap[]; now: number; tick: () => number; open: boolean; setOpen: (open: boolean) => void; done: string; trigger: JSX.Element; first?: { label: string; at?: number; run: () => void }[] }) {
  const store = useStore(props.store);
  const [time, setTime] = createSignal("");
  const tz = () => store().pref("timezone") || undefined;
  const fits = () => props.gaps.filter((g) => minutesOf(props.task, store()) <= roomIn(g, props.now));
  // `now` is up to a minute old. A slot the task has outgrown since leaves the menu.
  function placeIn({ until }: Gap) {
    const now = props.tick();
    const g = fits().find((f) => f.until === until);
    if (g) void schedule(new Date(startIn(g, now)));
  }
  async function schedule(at: Date) {
    props.setOpen(false);
    await updateWithUndo(props.store, props.task, { scheduled_at: at.toISOString() }, props.done);
  }
  function scheduleAt() {
    const [h, m] = time().split(":").map(Number);
    if (Number.isFinite(h)) void schedule(instant(props.date, h, m || 0, tz()));
  }
  return (
    <Popover open={props.open} onOpenChange={props.setOpen} placement="bottom-end">
      {props.trigger}
      <PopoverContent class="tl-slots w-60 p-1.5" arrowKeys>
        <Index each={props.first}>{(item, i) => (
          <button type="button" class="tl-slot" classList={{ "tl-slot-first": props.gaps.length > 0 && i === props.first!.length - 1 }} onClick={() => { props.setOpen(false); item().run(); }}>
            <span>{item().label}</span><Show when={item().at}>{(at) => <small>{clock(at(), store().timeFormat, tz())}</small>}</Show>
          </button>
        )}</Index>
        <For each={fits()} fallback={<Show when={props.gaps.length}><span class="tl-meta">No free time is long enough</span></Show>}>{(g) => (
          <button type="button" class="tl-slot" onClick={() => placeIn(g)}>
            <span>{clock(startIn(g, props.now), store().timeFormat, tz())}</span><small>{fmtMinutes(Math.floor(roomIn(g, props.now)))} free</small>
          </button>
        )}</For>
        <form class="tl-slot-at" onSubmit={(e) => { e.preventDefault(); scheduleAt(); }}>
          <label>At <input type="time" value={time()} onInput={(e) => setTime(e.currentTarget.value)} /></label>
          <Button type="submit" variant="outline" size="sm" disabled={!time()}>{props.task.scheduled_at ? "Move" : "Add"}</Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

// The tray's line for the last task put off with "Later today".
function LaterLine(props: { store: Store; later: Later }) {
  const store = useStore(props.store);
  return (
    <Show when={props.later.last()}>{(id) => (
      <Show when={[store().tasks.get(id()) as Task | undefined].find((t) => t && !isClosed(t))}>{(task) => (
        <p class="tray-undo">Moved “{task().title}” to later today
          <Button variant="link" size="sm" class="h-auto p-0" onClick={() => props.later.undo(id())}>Undo</Button></p>
      )}</Show>
    )}</Show>
  );
}