import { batch, createEffect, createMemo, createResource, createSignal, For, type JSX, lazy, Match, on, onCleanup, onMount, Show, Suspense, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import { MOVED_MS, SETTLE_MS, taskDay } from "../views/task_day";
import { blockedMeta, isSnoozed, openBlockers, workingMeta } from "../views/task_meta";
import { isClosed } from "../task_status";
import { ArrowLeft, ArrowRight, Bell, CalendarPlus, ChevronRight, Flag, Sun, ZoomIn, ZoomOut } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { AiAction, CalendarEvent, Routine, Task } from "../types";
import { movedEvent, pendingEvent, pendingTask } from "../ai_session";
import { eventTimes, workspaceTime } from "../event_times";
import { marks } from "./ai_marks";
import { Decide, TimePassed } from "../ui/proposal-row";
import { fmtDate, fmtDay, fmtMinutes, fmtSecondsShort, fmtTime, fmtTimeOfDay, isoDate, localDay } from "../format";
import { addDays } from "../calendar";
import { dayOf, instant, validTimezone, wallClock } from "../zone";
import { draggable } from "../dnd";
import { desktopKeys } from "../platform";
import { attempt, deleteNote, finishTask, type Step, undoable, undoNote, updateWithUndo } from "../notify";
import { LoadState } from "./load_state";
import { ZoneNotice } from "./zone_notice";
import { DayTray } from "./today_tray";
import { boxAnswers, TodayTray } from "./tray_questions";
import { keptDraft } from "../tray_draft";
import { countLabel, needsCount, questionToShow, refreshNeeds, setTodayTab, todayTab } from "../needs";
import { needsWords } from "../needs_words";
import { tip } from "../ui/tip";
import { Button } from "../ui/button";
import { EmptyState } from "../ui/empty-state";
import { RoutineIcon } from "./routine_icon";
import { DraftNotice } from "./tasks";
import { IconButton } from "../ui/icon-button";
import { OverflowMenu, type Action } from "../ui/overflow-menu";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { Progress } from "../ui/progress";
import { Stepper } from "../ui/stepper";
import { Tabs } from "../ui/tabs";
import { RelatedStrip } from "./related_strip";
import { buildTimeline, endOfWeek, minutesOf as lengthOf, pastDay, questions, roomIn, startIn, tookTasks, tooLateForLater, type Gap, type PastRow, type Question, type Row } from "../today_timeline";
import { nearestDuration } from "../task_choices";
import { isTyping, overlayOpen } from "../keys";
import { fetchBestHours, type BestHours } from "../best_hours";
import { slippedTasks } from "../views/slipped";

const HOUR = 3_600_000;
// Hours between the times of an empty day, by how far it is zoomed in.
const EMPTY_STEPS = [2, 1, 0.5];

// Loaded once something waits beside the timeline or the full list opens. A
// file that can't be loaded (chunks.ts tells) leaves the rest of Today, and is
// asked for again, which `lazy` can't do.
const [needsYou, setNeedsYou] = createSignal<typeof import("./needs_you").default>();
const loadNeedsYou = () => import("./needs_you").then((m) => { setNeedsYou(() => m.default); }, () => {});

// Desktop app only; shows nothing while the activity log is off.
const TodayActivity = lazy(() => import("../activity_log_view").then((m) => ({ default: m.TodayActivity })));

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
// An open row shows this many before "Show more".
const SHOWN = 5;

// A day's work window as instants, or nulls when it isn't a work day.
function workWindow(store: Store, date: string, tz: string | undefined) {
  const days = store.preferences.work_days;
  const weekday = WEEKDAYS[localDay(date).getDay()].toLowerCase();
  if (Array.isArray(days) && !days.includes(weekday)) return { start: null, end: null };
  const at = (value: string) => {
    const [h, m] = value.split(":").map(Number);
    return Number.isFinite(h) ? instant(date, h, m || 0, tz).getTime() : null;
  };
  return { start: at(store.pref("work_start")), end: at(store.pref("work_end")) };
}

const clock = (ms: number, format: string, tz: string | undefined) => fmtTime(new Date(ms).toISOString(), format, tz);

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
const LEFT = 0;

// Which of those rows is open, one at a time. `shape` lists what the timeline
// shows while `open` is, so a press that comes right after it changed, meant
// for what was under the pointer before, is ignored. Keys have no pointer.
type OpenRow = ReturnType<typeof createOpenRow>;
function createOpenRow(day: () => string, shape: (open: number | null) => (string | number)[]) {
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
function keepRows<T extends { kind: string; at: number }>(rows: () => (T | Gap)[]) {
  let kept = new Map<string, Exclude<T, Gap> | FreeRow>();
  return createMemo(() => {
    const next: typeof kept = new Map();
    for (const row of rows()) {
      const gap = row.kind === "gap" ? row as Gap : null;
      const key = gap ? `gap ${gap.until}` : JSON.stringify(row);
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
// column in a short tile is marked `data-low`. A phone on its side is short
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
// past day shows what happened; a later day shows what is planned and the
// free time left. `at` fixes the clock, for the app preview.
// `at` and `best` draw a fixed day, as the home page does.
export function TimelineScreen(props: { store: Store; nav: Nav; actions: (date: string, isToday: boolean) => Action[]; at?: number; best?: BestHours | undefined }) {
  const store = useStore(props.store);
  const [offset, setOffset] = createSignal(0);
  const today = () => store().today?.date;
  const date = () => (today() ? addDays(today()!, offset()) : isoDate(new Date()));
  const isToday = () => offset() === 0;
  const draft = keptDraft(props.store, () => props.store.keptKey(isToday() ? "draft" : `draft ${date()}`));
  const title = () => offset() === 0 ? "Today" : offset() === -1 ? "Yesterday" : offset() === 1 ? "Tomorrow" : WEEKDAYS[localDay(date()).getDay()];
  // Session only: questions answered or put off, shared by the header link
  // and the timeline, which keeps the asked task out of the free time.
  const [dismissed, setDismissed] = createSignal<ReadonlySet<string>>(new Set());
  const later = laterToday(props.store, today);
  const needs = () => (store(), needsWords(props.store));
  onMount(() => void refreshNeeds(props.store));
  // Needs you shows on today only, so choosing it on another day goes there.
  const tab = () => (isToday() && props.at == null ? todayTab() : "timeline");
  const full = () => tab() === "needs";
  const count = createMemo(() => needsCount(store()));
  const [columns, setColumns] = createSignal<HTMLElement>();
  const height = useColumns(columns);
  const wide = createMemo(() => height() > 0);
  const room = createMemo(() => (height() < TWO_CARDS ? 1 : 2));
  const [undoing, setUndoing] = createSignal(false);
  // The questions whose cards Needs you shows on this page.
  const [asked, setAsked] = createSignal<readonly string[]>([], { equals: (a, b) => a.join() === b.join() });
  const beside = () => wide() && !full();
  const loaded = createMemo((was: boolean) => was || full() || (beside() && isToday() && count() > 0), false);
  const load = () => { if (loaded() && !needsYou()) void loadNeedsYou(); };
  createEffect(on([loaded, full], load));
  window.addEventListener("online", load);
  onCleanup(() => window.removeEventListener("online", load));
  const answering = createMemo(() => boxAnswers(store()));
  const openList = () => { setTodayTab("needs"); setOffset(0); };
  let title1!: HTMLHeadingElement;
  let arrow: HTMLButtonElement | undefined;
  let backArrow: HTMLButtonElement | undefined;
  const back = () => {
    setTodayTab("timeline");
    (arrow?.isConnected ? arrow : title1).focus();
  };
  createEffect(() => { if (questionToShow()) setOffset(0); });
  // The list has its own Escape once it has loaded (needs_you.tsx).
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
        <Show when={isToday() && store().today}>{(d) => <QuestionLink store={props.store} overdue={d().overdue || []} dismissed={dismissed()} dismiss={(id) => setDismissed(new Set([...dismissed(), id]))} restore={(id) => setDismissed(new Set([...dismissed()].filter((d) => d !== id)))} />}</Show>
        <div class="actions tl-head-menu">
          <OverflowMenu actions={props.actions(date(), isToday())} />
          <Show when={!isToday()}><Button variant="link" size="sm" class="back-today h-auto p-0" aria-label="Back to today" onClick={() => setOffset(0)}>Today</Button></Show>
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
        <div class="today-timeline" ref={setColumns} data-past={offset() < 0 ? "" : undefined} data-needs={full() ? "" : undefined}>
          <section class="tl-main" id="today-panel" hidden={full()} {...(wide() ? { "aria-label": "Timeline" } : { role: "tabpanel", "aria-labelledby": "today-tab-timeline" })}>
            <Switch>
              <Match when={isToday()}>
                <TodayTimeline store={props.store} nav={props.nav} dismissed={dismissed()} later={later} at={props.at} best={props.best} />
              </Match>
              <Match when={offset() < 0}><OtherDay store={props.store} nav={props.nav} date={date()} past /></Match>
              <Match when={offset() > 0}><OtherDay store={props.store} nav={props.nav} date={date()} past={false} /></Match>
            </Switch>
          </section>
          <section class="tl-needs" id="today-needs" hidden={!full() && !(wide() && (count() || (isToday() && undoing())))} {...(wide() ? { "aria-labelledby": "today-needs-title" } : { role: "tabpanel", "aria-labelledby": "today-tab-needs" })}>
            <Show when={wide()}>
              <div class="tl-needs-head">
                <Show when={full()}><IconButton label="Back to the timeline" ref={(el) => { backArrow = el; }} onClick={back}><ArrowLeft size={16} aria-hidden="true" /></IconButton></Show>
                <h2 id="today-needs-title">Needs you<Show when={!full() && count()}>{" "}<span class="count">{countLabel(count())}</span></Show></h2>
                <Show when={!full()}><IconButton label="Open Needs you" size="sm" ref={(el) => { arrow = el; }} onClick={() => { openList(); backArrow?.focus(); }}><ArrowRight size={16} aria-hidden="true" /></IconButton></Show>
              </div>
            </Show>
            <Show when={loaded() && needsYou()}>{(NeedsYou) => (
              <div class="tl-needs-list" hidden={!full() && !(wide() && isToday())}>
                <Suspense><Dynamic component={NeedsYou()} store={props.store} nav={props.nav} compact={beside() ? room() : undefined} hidden={!full() && !(wide() && isToday())} back={wide() ? back : undefined} undoing={setUndoing} asking={setAsked} /></Suspense>
              </div>
            )}</Show>
          </section>
          <Show when={date()} keyed>{(d) => (
            <Show when={isToday()} fallback={<DayTray store={props.store} nav={props.nav} date={d} offset={offset()} draft={draft()} />}>
              <TodayTray store={props.store} nav={props.nav} date={d} hidden={full() && !answering()} asked={asked()}><LaterLine store={props.store} later={later} /></TodayTray>
            </Show>
          )}</Show>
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

// The questions as a link beside the date: overdue tasks, finished tasks
// to ask the time taken of, then one task with no date that has waited too
// long, paged one at a time.
function QuestionLink(props: { store: Store; overdue: Task[]; dismissed: ReadonlySet<string>; dismiss: (id: string) => void; restore: (id: string) => void }) {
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
  // The server's list, less the tasks finished, moved, deleted, snoozed or
  // given to someone else on this device since.
  const overdue = createMemo(() => props.overdue.flatMap((t) => store().tasks.get(t.id) ?? [])
    .filter((t) => !isClosed(t) && store().mine(t) && !isSnoozed(t) && t.due_on != null && t.due_on < today() && taskDay(t, zone())! < today()));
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
  const late = () => new Set([...(replan() ? slipped() : []), ...list().filter((q) => q.kind === "overdue").map((q) => q.task.id)]).size;
  const onlyTook = () => list().length > 0 && list().every((q) => q.kind === "took");
  const tasks = (n: number) => `${n} ${n === 1 ? "task" : "tasks"}`;
  const words = () => {
    if (late()) return `Overdue, ${tasks(late())}${others() ? ` and ${others()} to decide` : ""}`;
    return `${onlyTook() ? "How long" : "To decide"}, ${tasks(others())}`;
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
        <PopoverContent class="q-pop w-[340px]" trapFocus>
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
                </>}>
                  <Button variant="outline" size="sm" onClick={() => due(today(), "Due today")}>Do today</Button>
                  <Button variant="outline" size="sm" onClick={() => due(tomorrow(), "Due tomorrow")}>Tomorrow</Button>
                </Show>
                <Button variant="danger-quiet" size="sm" onClick={remove}>Delete</Button>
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
function unscheduledTasks(s: Store, date: string, undated = true, ahead = 0, now = Date.now()) {
  const last = ahead ? addDays(date, ahead) : date;
  return dayTasks(s, now).filter((t) => !isClosed(t) && !t.scheduled_at && !t.paused_at && (t.due_on ? t.due_on >= date && t.due_on <= last : undated));
}

// The top-level tasks a day shows: the member's own and those assigned to
// nobody, less the open ones snoozed at `now`.
function dayTasks(s: Store, now = Date.now()) {
  return ([...s.tasks.values()] as Task[]).filter((t) => !t.parent_id && s.mine(t) && (isClosed(t) || !isSnoozed(t, now)));
}

function TodayTimeline(props: { store: Store; nav: Nav; dismissed: ReadonlySet<string>; later: Later; at?: number | undefined; best?: BestHours | undefined }) {
  const store = useStore(props.store);
  const [now, setNow] = createSignal(props.at ?? Date.now());
  if (props.at == null) {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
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
  // After Done the next task takes the Now card under the pointer; its Done
  // waits until the pointer leaves the timeline or SETTLE_MS pass.
  const [settling, setSettling] = createSignal(false);
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(settleTimer));
  // A keyboard Done has no pointer to guard, and a disabled Done could not
  // take the focus the finished row had.
  const finishNow = (id: string, byPointer: boolean) => {
    if (byPointer) {
      setSettling(true);
      clearTimeout(settleTimer);
      settleTimer = setTimeout(() => setSettling(false), SETTLE_MS);
    }
    void finishTask(props.store, id);
  };

  const day = () => store().today!;
  const tz = () => store().pref("timezone") || undefined;
  const today = () => day().date;
  const dayEnd = () => instant(addDays(today(), 1), 0, 0, tz()).getTime();
  const sorted = createMemo(() => {
    const s = store();
    const onToday = (iso: string | null | undefined) => !!iso && dayOf(new Date(iso), tz()) === today();
    const scheduled: Task[] = [], doneToday: Task[] = [];
    // Read every minute, so a snoozed task comes back when it wakes.
    const at = now();
    for (const t of dayTasks(s, at)) {
      if (onToday(t.scheduled_at)) scheduled.push(t);
      else if (t.status === "done" && onToday(t.completed_at)) doneToday.push(t);
    }
    return { scheduled, doneToday, unscheduled: unscheduledTasks(s, today(), true, DUE_AHEAD_DAYS, at) };
  });
  // The stale task being asked about stays out of the free time until answered.
  const asking = createMemo(() => questions([], sorted().unscheduled, now(), props.dismissed).map((q) => q.task.id));
  const timeline = createMemo(() => {
    const s = store();
    const window = workWindow(s, today(), tz());
    const { scheduled, doneToday, unscheduled } = sorted();
    return buildTimeline({
      now: now(), workStart: window.start, workEnd: window.end, dayStart: instant(today(), 0, 0, tz()).getTime(), dayEnd: dayEnd(),
      events: day().events || [], scheduled, doneToday,
      // As in autoplan, a task waiting for an open task is not suggested.
      unscheduled: unscheduled.filter((t) => !asking().includes(t.id) && !openBlockers(t, (id) => s.tasks.get(id)).length),
      skipped: props.later.ids(), picked: picked(),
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
  const bandOf = createMemo(() => {
    const b = band();
    const marks = new Map<object, "only" | "first" | "mid" | "last">();
    if (!b) return marks;
    const inside = rest().filter((r) => r.kind !== "earlier" && r.at >= b.start && r.at < b.end);
    inside.forEach((r, i) => marks.set(r, inside.length === 1 ? "only" : i === 0 ? "first" : i === inside.length - 1 ? "last" : "mid"));
    return marks;
  });

  const skip = (id: string) => { props.later.skip(id); if (picked() === id) setPicked(null); };
  // startFocus runs it to the Now row's end, as from every entry point.
  async function focus(row: { task: Task }) {
    if (await attempt(() => props.store.startFocus(row.task.id))) props.nav.go("focus");
  }
  const tf = () => store().timeFormat;
  const left = () => timeline().left;
  const free = createOpenRow(() => `${store().accountId} ${today()}`, (open) => {
    const gap = gaps().find((g) => g.until === open);
    const items = open === LEFT ? [...left(), ...routinesIn()] : gap ? [...gap.tasks, ...routinesIn(gap)] : [];
    return [String(earlierOpen()), ...rest().map((r) => "task" in r ? r.kind + r.task.id : r.kind === "event" ? r.event.id : r.kind === "routine" ? r.routine.id : r.kind === "free" ? r.until : r.kind), ...items.map((i) => i.id)];
  });

  return (
    <>
      <Show when={progress().total}>
        <div class="tl-progress tl-progress-today">
          <Progress label="Tasks done today" value={progress().done} max={progress().total} tone="ok" />
          <span>{progress().done} of {progress().total}<span class="tl-done-word"> done</span></span>
        </div>
      </Show>
      <ol class="tl" data-clock={tf()} ref={free.settle} onPointerLeave={() => { clearTimeout(settleTimer); setSettling(false); }}>
        <Show when={desktopKeys()}>
          <Suspense><TodayActivity store={props.store} from={instant(today(), 0, 0, tz()).getTime()} to={now()} clock={(ms) => clock(ms, tf(), tz())} /></Suspense>
        </Show>
        <For each={rest()} fallback={<Show when={!left().length && !routinesIn().length}><li class="tl-empty">
          <EmptyState title="Nothing planned" action={<Button size="sm" onClick={() => props.nav.newTask({ due_on: store().today?.date ?? null })}>Add a task</Button>} />
        </li></Show>}>{(row) => row.kind === "earlier" ? (
          <>
            <li class="tl-row tl-earlier"><time>{clock(row.at, tf(), tz())}</time><i />
              <button type="button" class="tl-fold" aria-expanded={earlierOpen()} onClick={() => setEarlierOpen(!earlierOpen())}>{earlierLabel(split().earlier, progress())}</button></li>
            <Show when={earlierOpen()}><For each={split().earlier}>{(r) => <PlainRow store={props.store} nav={props.nav} row={r} />}</For></Show>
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
          <li class="tl-row ai-pending" data-band={bandOf().get(row)} {...marks(row.action)}><time>{clock(row.at, tf(), tz())}</time><i />
            <span class="tl-title">{row.title}</span>
            <TimePassed store={props.store} action={row.action} />
            <Decide store={props.store} action={row.action} icons />
          </li>
        ) : (
          <Switch fallback={<PlainRow store={props.store} nav={props.nav} row={row as Row} band={bandOf().get(row)} />}>
            <Match when={row.kind === "now" && row}>{(r) => {
              const end = () => r().at + r().minutes * 60_000;
              // The earliest missed task takes the Now row when nothing runs.
              const missed = () => end() <= now();
              const span = () => `${clock(r().at, tf(), tz())} to ${clock(end(), tf(), tz())}`;
              const label = () => missed() ? `Missed, ${span()}` : `Now, until ${clock(end(), tf(), tz())}`;
              const [moving, setMoving] = createSignal(false);
              return (
              <li class="tl-row now" data-band={bandOf().get(row)} data-row data-focus-key="now" data-task-id={r().task.id} data-ref={`task:${r().task.id}`}><time>{clock(r().at, tf(), tz())}</time><i />
                <div class="tl-now" role="group" aria-label={label()}>
                  <span class="tl-now-when">{label()}</span>
                  <button type="button" class="tl-now-title" onClick={() => props.nav.task(r().task.id)} {...draggable(() => ({ type: "task", task_id: r().task.id }), () => r().task.title)}>{r().task.title}</button>
                  <div class="tl-meta">
                    <span class="tl-until">{missed() ? label() : `Until ${clock(end(), tf(), tz())}`}</span>
                    <Show when={r().task.due_on}>{(due) => <span class="tl-due"><Flag size={12} aria-hidden="true" />Due {fmtDay(due(), today())}</span>}</Show>
                    <Show when={blockedMeta(r().task, (id) => store().tasks.get(id))}>{(text) => <span>{text()}</span>}</Show>
                    <Show when={workingMeta(r().task.id)}>{(text) => <span>{text()}</span>}</Show>
                  </div>
                  <RelatedStrip store={props.store} kind="task" id={r().task.id} open={(id) => props.nav.page(id)} />
                  <DraftNotice store={props.store} id={r().task.id} />
                  <div class="tl-actions">
                    <Button size="sm" onClick={() => focus(r())}>Start focus</Button>
                    <Button variant="outline" size="sm" data-check disabled={settling()} onClick={(e) => finishNow(r().task.id, e.detail > 0)}>Done</Button>
                    {/* Missed, "Later today" leads the Reschedule menu so the actions keep one row. */}
                    <Show when={missed()} fallback={
                      <Show when={!tooLateForLater(now(), dayEnd())}><Button variant="ghost" size="sm" onClick={() => skip(r().task.id)}>Later today</Button></Show>
                    }>
                      <ScheduleMenu store={props.store} task={r().task} date={today()} gaps={gaps()} now={now()} tick={tick} open={moving()} setOpen={setMoving} done="Rescheduled"
                        first={tooLateForLater(now(), dayEnd()) ? undefined : { label: "Later today", run: () => skip(r().task.id) }}
                        trigger={<PopoverTrigger as={Button} variant="ghost" size="sm">Reschedule</PopoverTrigger>} />
                    </Show>
                  </div>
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

const defaultMinutes = (s: Store) => Number(s.pref("default_task_minutes")) || 30;
const minutesOf = (t: Task, s: Store) => lengthOf(t, defaultMinutes(s));
function rowEnd(r: Row) {
  if (r.kind === "event") return Date.parse(r.event.ends_at || r.event.starts_at || "") || r.at;
  if (r.kind === "task") return r.at + r.minutes * 60_000;
  return r.at;
}
function earlierLabel(rows: Row[], progress: { done: number; total: number }) {
  const n = (k: Row["kind"]) => rows.filter((r) => r.kind === k).length;
  const parts = [
    n("done") && `${progress.done} of ${progress.total} done`,
    n("event") && `${n("event")} ${n("event") === 1 ? "event" : "events"}`,
    n("task") && `${n("task")} ${n("task") === 1 ? "task" : "tasks"}`
  ].filter(Boolean);
  return `Earlier, ${parts.join(", ")}`;
}

// The row's length, with "Blocked by X" after it while an open task blocks
// it, and "AI is on it" while a run works on it.
function lengthAndBlockers(store: Store, task: Task, minutes: number) {
  return [fmtMinutes(minutes), blockedMeta(task, (id) => store.tasks.get(id)), workingMeta(task.id)].filter(Boolean).join(", ");
}

// A done, planned or event row, the same on every day.
function PlainRow(props: { store: Store; nav: Nav; row: Row | { kind: "missed"; at: number; task: Task }; band?: string | undefined }) {
  const store = useStore(props.store);
  const tz = () => store().pref("timezone") || undefined;
  const time = () => clock(props.row.at, store().timeFormat, tz());
  // Imported on click: the home page draws this screen, and must not load
  // the calendar and extension code with it.
  function openEvent(e: CalendarEvent) {
    const { extension_id, record_id } = e;
    if (extension_id && record_id) {
      void import("./open_reference").then((m) => { m.openRecord(props.store, props.nav, extension_id, record_id); });
      return;
    }
    void import("./calendar").then((m) => m.eventEditor(props.store, { event: e })).then((changed) => { if (changed) props.store.refresh(); });
  }
  return (
    <Switch>
      <Match when={props.row.kind === "done" && props.row}>{(r) => (
        <li class="tl-row done" data-band={props.band} data-ref={`task:${r().task.id}`}><time>{time()}</time><i />
          <button type="button" class="tl-title" onClick={() => props.nav.task(r().task.id)}>{r().task.title}</button>
          <span class="sr-only">done</span></li>
      )}</Match>
      <Match when={props.row.kind === "missed" && props.row}>{(r) => (
        <li class="tl-row missed" data-band={props.band} data-ref={`task:${r().task.id}`}><time>{time()}</time><i />
          <button type="button" class="tl-title" onClick={() => props.nav.task(r().task.id)}>{r().task.title}</button>
          <small>not done</small></li>
      )}</Match>
      <Match when={props.row.kind === "task" && props.row}>{(r) => (
        <li class="tl-row planned" data-band={props.band} data-ref={`task:${r().task.id}`}><time>{time()}</time><i />
          <button type="button" class="tl-title" onClick={() => props.nav.task(r().task.id)} {...draggable(() => ({ type: "task", task_id: r().task.id }), () => r().task.title)}>{r().task.title}</button>
          <small>{lengthAndBlockers(store(), r().task, r().minutes)}</small>
          <DraftNotice store={props.store} id={r().task.id} /></li>
      )}</Match>
      <Match when={props.row.kind === "event" && props.row}>{(r) => (
        <li class={r().event.feed ? `tl-row tl-event from-feed c-${r().event.feed!.colour}` : "tl-row tl-event"} data-band={props.band} data-ref={`event:${r().event.id}`}><time>{time()}</time><i />
          <button type="button" class="tl-title" onClick={() => openEvent(r().event)}>{r().event.title || "Untitled"}</button>
          <Show when={store().eventNotSent(r().event.id)} fallback={<small>{r().event.feed?.name ?? eventLength(r().event)}</small>}>
            {(why) => <small class="tl-not-sent" title={`Not saved yet: ${why()}`}>Not saved yet</small>}
          </Show>
          <Show when={!r().event.feed}>
            <RelatedStrip store={props.store} kind="event" id={r().event.id} open={(id) => props.nav.page(id)}
              starts={Date.parse(r().event.starts_at)} ends={Date.parse(r().event.ends_at)} />
          </Show></li>
      )}</Match>
    </Switch>
  );
}

// "1 h", or nothing for an event without a length.
function eventLength(e: CalendarEvent) {
  const minutes = e.starts_at && e.ends_at ? Math.round((Date.parse(e.ends_at) - Date.parse(e.starts_at)) / 60_000) : 0;
  return minutes > 0 ? fmtMinutes(minutes) : null;
}

// A stretch of free time or "Without a time", closed until it is pressed; or,
// without a label, a routine that has its own time.
function QuietRow(props: {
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
    if (!open()) return;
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
          <button type="button" class="tl-fold" ref={button} aria-expanded={open()} data-focus-key={`free:${props.id}`} onClick={toggle}>
            {props.label}<Show when={props.count}>{" "}<span class="count">{count()}</span></Show><ChevronRight size={14} aria-hidden="true" />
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
        first={props.doNow && { label: "Do now", run: doNow }}
        trigger={<PopoverTrigger as={IconButton} class="tl-add" label={`Add ${props.task.title} to the timeline`} title="Add to timeline"><CalendarPlus size={15} /></PopoverTrigger>} />
      <DraftNotice store={props.store} id={props.task.id} />
    </div>
  );
}

// The free slots `task` fits and an "At" field; choosing one sets its time,
// with Undo back to the time it had.
function ScheduleMenu(props: { store: Store; task: Task; date: string; gaps: Gap[]; now: number; tick: () => number; open: boolean; setOpen: (open: boolean) => void; done: string; trigger: JSX.Element; first?: { label: string; run: () => void } | undefined }) {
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
        <Show when={props.first}>{(item) => (
          <button type="button" class="tl-slot tl-slot-first" onClick={() => { props.setOpen(false); item().run(); }}>{item().label}</button>
        )}</Show>
        <For each={fits()} fallback={<Show when={props.gaps.length}><span class="tl-meta">No free time is long enough</span></Show>}>{(g) => (
          <button type="button" class="tl-slot" onClick={() => placeIn(g)}>
            <span>{clock(startIn(g, props.now), store().timeFormat, tz())}</span><small>{fmtMinutes(Math.floor(roomIn(g, props.now)))} free</small>
          </button>
        )}</For>
        <form class="tl-slot-at" onSubmit={(e) => { e.preventDefault(); scheduleAt(); }}>
          <label>At <input type="time" value={time()} onInput={(e) => setTime(e.currentTarget.value)} /></label>
          <Button type="submit" variant="outline" size="sm" disabled={!time()}>Add</Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}

// Another day: what happened on a past one, what is planned on a later one.
function OtherDay(props: { store: Store; nav: Nav; date: string; past: boolean }) {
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