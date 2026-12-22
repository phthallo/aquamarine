import { createEffect, createMemo, createResource, createSignal, For, type JSX, lazy, Match, onCleanup, onMount, Show, Suspense, Switch } from "solid-js";
import { SETTLE_MS } from "../views/task_views";
import { blockedMeta, isSnoozed, openBlockers, workingMeta } from "../views/task_meta";
import { isClosed } from "../task_status";
import { CalendarPlus, ChevronDown, Flag } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { AiAction, CalendarEvent, Task } from "../types";
import { movedEvent, pendingEvent, pendingTask } from "../ai_session";
import { marks } from "./ai_marks";
import { Decide } from "../ui/proposal-row";
import { fmtDate, fmtDay, fmtMinutes, fmtSecondsShort, fmtTime, isoDate } from "../format";
import { dayOf, instant } from "../zone";
import { draggable } from "../dnd";
import { desktopKeys } from "../platform";
import { attempt, deleteNote, finishTask, undoNote } from "../notify";
import { LoadState } from "./load_state";
import { ZoneNotice } from "./zone_notice";
import { DayTray } from "./today_tray";
import { TodayTray } from "./tray_questions";
import { refreshNeeds, setTodayTab, todayTab } from "../needs";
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
import { RelatedStrip } from "./related_strip";
import { buildTimeline, endOfWeek, minutesOf as lengthOf, pastDay, questions, tookTasks, tooLateForLater, type Question, type Row } from "../today_timeline";
import { nearestDuration } from "../task_choices";
import { fetchBestHours, type BestHours } from "../best_hours";
import { slippedTasks } from "../views/slipped";
import { askEarly } from "../today_early";

// Loaded when the Needs you tab first shows.
const NeedsYou = lazy(() => import("./needs_you"));
// Loaded with Today's timeline tab; shows nothing while nothing runs.
const WorkingNow = lazy(() => import("./working_now").then((m) => ({ default: m.WorkingNow })));
// Loaded with Today's timeline tab; shows nothing until the member was away.
const WelcomeBack = lazy(() => import("./welcome_back"));
// Called as the app starts on Today: asks for what the cards above the
// timeline show and loads their code, so that they can be drawn with it.
export function startCards(store: Store) {
  askEarly(store, { "/presence/away": {}, "/activity": { away: "1", limit: "200" }, "/working": { limit: "50" } });
  // A failure is left for the cards.
  void WelcomeBack.preload().then(() => import("./welcome_back")).then((m) => m.readAway(store)).catch(() => {});
  void WorkingNow.preload().then(() => import("../working")).then((m) => m.readWorking(store)).catch(() => {});
}

// Desktop app only; shows nothing while the activity log is off.
const TodayActivity = lazy(() => import("../activity_log_view").then((m) => ({ default: m.TodayActivity })));

const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
// "Without a time" shows this many before "Show more".
const SHOWN_LEFT = 5;

const noon = (date: string) => new Date(`${date}T12:00:00`);
function addDays(date: string, n: number) {
  const d = noon(date);
  d.setDate(d.getDate() + n);
  return isoDate(d);
}

// A day's work window as instants, or nulls when it isn't a work day.
function workWindow(store: Store, date: string, tz: string | undefined) {
  const days = store.preferences.work_days;
  const weekday = DAY_NAMES[noon(date).getDay()];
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

type PendingRow = { kind: "ai"; at: number; title: string; action: AiAction };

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
  const title = () => offset() === 0 ? "Today" : offset() === -1 ? "Yesterday" : offset() === 1 ? "Tomorrow" : WEEKDAYS[noon(date()).getDay()];
  // Session only: questions answered or put off, shared by the header link
  // and the timeline, which keeps the asked task out of the free time.
  const [dismissed, setDismissed] = createSignal<ReadonlySet<string>>(new Set());
  const later = laterToday(props.store, today);
  const needs = () => (store(), needsWords(props.store));
  onMount(() => void refreshNeeds(props.store));
  const late = lateCards();
  let panel: HTMLElement | undefined;
  // The line goes with the press, so the focus moves to the card it opened.
  const openLate = () => {
    const card = panel?.querySelector<HTMLElement>(late.open());
    if (!card) return;
    card.tabIndex = -1;
    card.focus();
  };
  return (
    <>
      <header class="tl-head">
        <h1 classList={{ "repeats-bar": isToday() }}>{title()}</h1><span class="sub">{fmtDate(noon(date()))}</span>
        <Show when={!isToday()}><Button variant="link" size="sm" class="back-today h-auto p-0" onClick={() => setOffset(0)}>Back to today</Button></Show>
        <Show when={isToday() && store().today}>{(d) => <QuestionLink store={props.store} overdue={d().overdue || []} dismissed={dismissed()} dismiss={(id) => setDismissed(new Set([...dismissed(), id]))} />}</Show>
        <div class="actions tl-head-menu">
          <OverflowMenu actions={props.actions(date(), isToday())} />
          {/* Last: the actions differ between today and other days. */}
          <Stepper class="day-nav" unit="day" onStep={(d) => setOffset(offset() + d)} />
        </div>
      </header>
      <ZoneNotice store={props.store} />
      <Show when={isToday()}>
        <div class="today-tabs-row">
          <div class="today-tabs" role="tablist" aria-label="Today" onKeyDown={(e) => {
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
            e.preventDefault();
            const next = todayTab() === "timeline" ? "needs" : "timeline";
            setTodayTab(next);
            document.getElementById(`today-tab-${next}`)?.focus();
          }}>
            <button type="button" role="tab" id="today-tab-timeline" aria-controls="today-panel" aria-selected={todayTab() === "timeline"} tabindex={todayTab() === "timeline" ? 0 : -1} onClick={() => setTodayTab("timeline")}>Timeline</button>
            <button type="button" role="tab" id="today-tab-needs" aria-controls="today-panel" aria-selected={todayTab() === "needs"} tabindex={todayTab() === "needs" ? 0 : -1} onClick={() => setTodayTab("needs")}
              aria-label={needs() ? `Needs you, ${needs()}` : undefined} ref={(el) => tip(el, needs, "top")}>
              Needs you<Show when={needs()}><span class="presence-dot" aria-hidden="true" /></Show>
            </button>
          </div>
          <LateLine words={late.words()} open={openLate} />
        </div>
      </Show>
      <Show when={store().today} fallback={<LoadState error={store().error} retry={() => props.store.refresh()} />}>
        <div class="today-timeline">
          <section class="tl-main" ref={panel} id="today-panel" role={isToday() ? "tabpanel" : undefined} aria-labelledby={isToday() ? `today-tab-${todayTab()}` : undefined}>
            <Switch>
              <Match when={isToday() && todayTab() === "needs"}><Suspense><NeedsYou store={props.store} nav={props.nav} /></Suspense></Match>
              <Match when={isToday()}>
                <Cards store={props.store} nav={props.nav} preview={props.at != null} late={late} />
                <TodayTimeline store={props.store} nav={props.nav} dismissed={dismissed()} later={later} at={props.at} best={props.best} />
              </Match>
              <Match when={offset() < 0}><OtherDay store={props.store} nav={props.nav} date={date()} past /></Match>
              <Match when={offset() > 0}><OtherDay store={props.store} nav={props.nav} date={date()} past={false} /></Match>
            </Switch>
          </section>
          <Show when={date()} keyed>{(d) => (
            <Show when={isToday()} fallback={<DayTray store={props.store} nav={props.nav} date={d} offset={offset()} />}>
              <TodayTray store={props.store} nav={props.nav} date={d}><LaterLine store={props.store} later={later} /></TodayTray>
            </Show>
          )}</Show>
        </div>
      </Show>
    </>
  );
}

// What the cards above the timeline got after it was drawn. They would push
// it down, so one line beside the tabs names them, and a press opens them.
function lateCards() {
  const [since, setSince] = createSignal<string | null>(null);
  const [work, setWork] = createSignal(0);
  const [opened, setOpened] = createSignal({ since: false, work: false });
  return {
    opened, setSince, setWork,
    words: () => (since() ? `${since()}${work() ? ", AI working" : ""}` : work() ? "Working now" : null),
    // Returns the selector of the first card it opened.
    open: () => {
      const card = since() ? ".welcome-back" : ".working-now";
      setOpened((o) => ({ since: o.since || !!since(), work: o.work || work() > 0 }));
      return card;
    },
    reset: () => setOpened({ since: false, work: false })
  };
}

// Both answers come close together, so the words are announced once they
// have settled, then taken out again, as the button says them too.
const SETTLED_MS = 500;
const ANNOUNCED_MS = 2000;

function LateLine(props: { words: string | null; open: () => void }) {
  const words = createMemo(() => props.words);
  const [said, setSaid] = createSignal("");
  createEffect(() => {
    const now = words();
    setSaid("");
    if (!now) return;
    const timers = [setTimeout(() => setSaid(now), SETTLED_MS), setTimeout(() => setSaid(""), ANNOUNCED_MS)];
    onCleanup(() => timers.forEach(clearTimeout));
  });
  let text!: HTMLSpanElement;
  let pressed = false;
  const attach = (el: HTMLButtonElement) => {
    // Only where the words don't fit.
    tip(el, () => (text.scrollWidth > text.clientWidth || !text.offsetWidth ? words() ?? "" : ""));
    // Still in the document here, so it can be asked for the focus.
    onCleanup(() => { if (!pressed && document.activeElement === el) document.getElementById("today-tab-timeline")?.focus(); });
  };
  const press = () => {
    pressed = true;
    props.open();
    pressed = false;
  };
  return (
    <div class="tl-late">
      <div class="sr-only" role="status">{said()}</div>
      <Show when={words()}>{(now) => (
        <Button variant="link" size="sm" tone="quiet" aria-label={now()} ref={attach} onClick={press}>
          <span ref={text}>{now()}</span><ChevronDown size={16} aria-hidden="true" />
        </Button>
      )}</Show>
    </div>
  );
}

// The welcome-back card and the work in progress, above the timeline.
function Cards(props: { store: Store; nav: Nav; preview: boolean; late: ReturnType<typeof lateCards> }) {
  const [drawn, setDrawn] = createSignal(false);
  props.late.reset();
  onMount(() => setDrawn(true));
  return (
    <>
      {/* The app preview has no server to ask. */}
      <Show when={!props.preview}><Suspense><WelcomeBack store={props.store} nav={props.nav} drawn={drawn()} opened={props.late.opened().since} onLate={props.late.setSince} /></Suspense></Show>
      <Suspense><WorkingNow store={props.store} nav={props.nav} drawn={drawn()} opened={props.late.opened().work} onLate={props.late.setWork} /></Suspense>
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
function QuestionLink(props: { store: Store; overdue: Task[]; dismissed: ReadonlySet<string>; dismiss: (id: string) => void }) {
  const store = useStore(props.store);
  const [open, setOpen] = createSignal(false);
  const [index, setIndex] = createSignal(0);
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
  const list = createMemo(() => questions(props.overdue, unscheduledTasks(store(), today()), Date.now(), props.dismissed, took()));
  // Two or more slipped tasks are offered Replan as one, above the questions.
  const slipped = createMemo(() => (store(), slippedTasks(props.store).length));
  const replan = () => slipped() >= 2;
  const at = () => Math.min(index(), list().length - 1);
  const current = () => list()[at()];
  const tomorrow = () => addDays(today(), 1);

  // Each answer changes one field, so Undo puts back that field.
  async function setDue(task: Task, due: string, label: string) {
    const before = task.due_on ?? null;
    if (await attempt(() => props.store.updateTask(task.id, { due_on: due }))) undoNote(label, () => props.store.updateTask(task.id, { due_on: before }), () => props.store.updateTask(task.id, { due_on: due }));
  }
  async function someday(task: Task) {
    if (await attempt(() => props.store.pauseTask(task.id))) undoNote("Moved to Someday", () => props.store.resumeTask(task.id), () => props.store.pauseTask(task.id));
  }
  // The answered question leaves the list, so the next one takes its place;
  // the last answer closes the popover.
  function answer(act: (t: Task) => Promise<void>) {
    const task = current()!.task;
    props.dismiss(task.id);
    if (list().length === 0) setOpen(false);
    void act(task);
  }
  function remove() {
    const task = current()!.task;
    props.dismiss(task.id);
    if (list().length === 0) setOpen(false);
    deleteNote(`Deleted ${task.title || "task"}`, props.store.holdDelete("task", task.id));
  }
  // A time-taken answer or Skip is kept for the day and counts toward its
  // limit; Undo of a saved time does not ask again.
  function tookAnswer(minutes: number | null) {
    const task = current()!.task;
    asked.add(task.id);
    if (list().length === 0) setOpen(false);
    if (minutes == null) return;
    void (async () => {
      if (await attempt(() => props.store.updateTask(task.id, { actual_minutes: minutes }))) {
        undoNote(`Took ${fmtMinutes(minutes)}`, () => props.store.updateTask(task.id, { actual_minutes: null }), () => props.store.updateTask(task.id, { actual_minutes: minutes }));
      }
    })();
  }
  const meta = (q: Question) => q.kind === "overdue" ? `was due ${fmtDay(q.task.due_on!, today())}`
    : q.kind === "took" ? `How long did it take? You planned ${fmtMinutes(q.planned)}.` : `has had no date for ${q.weeks} weeks`;
  const late = () => list().filter((q) => q.kind === "overdue").length;
  const onlyTook = () => list().length > 0 && list().every((q) => q.kind === "took");
  const tasks = (n: number) => `${n} ${n === 1 ? "task" : "tasks"}`;
  // The number shows in the tooltip, the name and the popover's pager.
  const words = () => {
    const n = late();
    if (!list().length) return `Overdue, ${slipped()} tasks slipped`;
    if (onlyTook()) return `How long, ${tasks(list().length)}`;
    if (!n) return `To decide, ${tasks(list().length)}`;
    return `Overdue, ${tasks(n)}${list().length > n ? ` and ${list().length - n} to decide` : ""}`;
  };
  function startReplan() {
    setOpen(false);
    void import("./autoplan").then((m) => m.resetMyDay(props.store));
  }

  return (
    <Show when={list().length || replan()}>
      <Popover open={open()} onOpenChange={setOpen} placement="bottom-start">
        <PopoverTrigger as={Button} variant="link" size="sm" tone={onlyTook() && !replan() ? "quiet" : "warn"} class="q-link" aria-label={words()} ref={(el: HTMLElement) => tip(el, words, "bottom-start")}>
          <Show when={!onlyTook() || replan()}><span class="presence-dot" aria-hidden="true" /></Show>
          {late() || !list().length || replan() ? "Overdue" : onlyTook() ? "How long?" : "To decide"}
        </PopoverTrigger>
        <PopoverContent class="q-pop w-[340px]" trapFocus>
          <Show when={replan()}>
            <div class="q-replan">
              <span>{slipped()} tasks slipped</span>
              <Button size="sm" disabled={store().offline} title={store().offline ? "Needs a connection" : undefined} onClick={startReplan}>Replan</Button>
            </div>
          </Show>
          <Show when={current()}>{(q) => (
            <>
              <Show when={list().length > 1}>
                <Stepper class="q-pager" unit="question" atStart={at() === 0} atEnd={at() === list().length - 1} onStep={(d) => setIndex(at() + d)}>
                  <span>{at() + 1} of {list().length}</span>
                </Stepper>
              </Show>
              <b class="q-title">{q().task.title}</b>
              <span class="tl-meta">{meta(q())}</span>
              <Show when={q().kind === "took" ? q() as Extract<Question, { kind: "took" }> : null} fallback={<span class="tl-actions">
                <Show when={q().kind === "overdue"} fallback={<>
                  <Button variant="outline" size="sm" onClick={() => answer((t) => setDue(t, endOfWeek(today()), "Due this week"))}>This week</Button>
                  <Button variant="outline" size="sm" onClick={() => answer(someday)}>Someday</Button>
                </>}>
                  <Button variant="outline" size="sm" onClick={() => answer((t) => setDue(t, today(), "Due today"))}>Do today</Button>
                  <Button variant="outline" size="sm" onClick={() => answer((t) => setDue(t, tomorrow(), "Due tomorrow"))}>Tomorrow</Button>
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
  } else createEffect(() => setNow(props.at!));
  // Session only: a task picked from the free time, and whether the rows
  // before Now are open.
  const [picked, setPicked] = createSignal<string | null>(null);
  // The free-time row whose menu is open: a right click, or a finger held on it.
  const [gapMenu, setGapMenu] = createSignal<GapMenuAt | null>(null);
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
  const [allLeft, setAllLeft] = createSignal(false);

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
  const gaps = () => timeline().rows.filter((r): r is Extract<Row, { kind: "gap" }> => r.kind === "gap" && r.minutes > 0);
  // Events and timed tasks the AI proposes for today, dashed among the
  // rows until accepted or skipped. They take no free time yet.
  const pending = createMemo(() => store().ai.proposals.flatMap((action): PendingRow[] => {
    const row = (title: string, iso: string | null | undefined) => {
      const at = iso ? Date.parse(iso) : NaN;
      return Number.isFinite(at) && dayOf(new Date(at), tz()) === today() ? [{ kind: "ai" as const, at, title, action }] : [];
    };
    if (action.tool === "events_create") return row(pendingEvent(action).title, pendingEvent(action).starts_at);
    if (action.tool === "tasks_create") return row(pendingTask(action).title, pendingTask(action).scheduled_at);
    if (action.tool === "events_update" && action.arguments.starts_at) {
      const before = (day().events || []).find((e) => e.id === action.arguments.id);
      return before ? row(movedEvent(action, before).title, movedEvent(action, before).starts_at) : [];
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
  const rest = () => [...bandHead(), ...fold(), ...split().rest, ...pending()].sort((a, b) => a.at - b.at);
  // The hours left after the last row, which spread over the spare height
  // when the note sits under the timeline.
  const restHours = createMemo(() => {
    const rows = rest();
    if (!rows.length) return [];
    const last = Math.max(now(), ...rows.map((r) => r.kind === "event" ? rowEnd(r) : "minutes" in r ? r.at + r.minutes * 60_000 : r.at));
    const hour = 3_600_000, start = instant(today(), 0, 0, tz()).getTime();
    const hours: number[] = [];
    for (let at = start + (Math.floor((last - start) / hour) + 1) * hour; at < dayEnd(); at += hour) hours.push(at);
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

  return (
    <>
      <Show when={progress().total}>
        <div class="tl-progress tl-progress-today">
          <Progress label="Tasks done today" value={progress().done} max={progress().total} tone="ok" />
          <span>{progress().done} of {progress().total}<span class="tl-done-word"> done</span></span>
        </div>
      </Show>
      <ol class="tl" data-clock={tf()} onPointerLeave={() => { clearTimeout(settleTimer); setSettling(false); }}>
        <Show when={desktopKeys()}>
          <Suspense><TodayActivity store={props.store} from={instant(today(), 0, 0, tz()).getTime()} to={now()} clock={(ms) => clock(ms, tf(), tz())} /></Suspense>
        </Show>
        <For each={rest()} fallback={<li class="tl-empty">
          <EmptyState title="Nothing planned today" action={<Button size="sm" onClick={() => props.nav.newTask({ due_on: store().today?.date ?? null })}>Add a task</Button>}>
            Write a plan in today's note.
          </EmptyState>
        </li>}>{(row) => row.kind === "earlier" ? (
          <>
            <li class="tl-row tl-earlier"><time>{clock(row.at, tf(), tz())}</time><i />
              <button type="button" class="tl-fold" aria-expanded={earlierOpen()} onClick={() => setEarlierOpen(!earlierOpen())}>{earlierLabel(split().earlier, progress())}</button></li>
            <Show when={earlierOpen()}><For each={split().earlier}>{(r) => <PlainRow store={props.store} nav={props.nav} row={r} />}</For></Show>
          </>
        ) : row.kind === "band" ? (
          <li class="tl-row tl-band" data-band={bandOf().get(row)}><time>{clock(row.at, tf(), tz())}</time><i />
            <span class="tl-meta">Best hours · until {clock(band()?.end ?? row.at, tf(), tz())}</span></li>
        ) : row.kind === "ai" ? (
          <li class="tl-row ai-pending" data-band={bandOf().get(row)} {...marks(row.action)}><time>{clock(row.at, tf(), tz())}</time><i />
            <span class="tl-title">{row.title}</span>
            <Decide store={props.store} action={row.action} icons />
          </li>
        ) : (
          <Switch fallback={<PlainRow store={props.store} nav={props.nav} row={row} band={bandOf().get(row)} />}>
            <Match when={row.kind === "now" && row}>{(r) => {
              const end = () => r().at + r().minutes * 60_000;
              // The earliest missed task takes the Now row when nothing runs.
              const missed = () => end() <= now();
              const span = () => `${clock(r().at, tf(), tz())} to ${clock(end(), tf(), tz())}`;
              const when = () => missed() ? `Missed · was ${span()}` : `Until ${clock(end(), tf(), tz())}`;
              const [moving, setMoving] = createSignal(false);
              return (
              <li class="tl-row now" data-band={bandOf().get(row)} data-row data-focus-key="now" data-task-id={r().task.id} data-ref={`task:${r().task.id}`}><time>{clock(r().at, tf(), tz())}</time><i />
                <div class="tl-now" role="group" aria-label={missed() ? `Missed, was ${span()}` : `Now, until ${clock(end(), tf(), tz())}`}>
                  <span class="tl-now-when">{missed() ? when() : `Now · until ${clock(end(), tf(), tz())}`}</span>
                  <button type="button" class="tl-now-title" onClick={() => props.nav.task(r().task.id)} {...draggable(() => ({ type: "task", task_id: r().task.id }), () => r().task.title)}>{r().task.title}</button>
                  <div class="tl-meta">
                    <span class="tl-until">{when()}</span>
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
                      <ScheduleMenu store={props.store} task={r().task} date={today()} gaps={gaps()} open={moving()} setOpen={setMoving} done="Rescheduled"
                        first={tooLateForLater(now(), dayEnd()) ? undefined : { label: "Later today", run: () => skip(r().task.id) }}
                        trigger={<PopoverTrigger as={Button} variant="ghost" size="sm">Reschedule</PopoverTrigger>} />
                    </Show>
                  </div>
                </div></li>
              );
            }}</Match>
            <Match when={row.kind === "gap" && row}>{(r) => (
              <li class="tl-row gap" data-band={bandOf().get(row)}><time>{clock(r().at, tf(), tz())}</time><i />
                <div class="tl-gap">
                  <div class="tl-meta">{!r().minutes ? "Outside work hours" : r().last ? `Free for the rest of the day · ${fmtMinutes(r().minutes)}` : `${fmtMinutes(r().minutes)} free`}</div>
                  <For each={r().tasks}>{(t) => (
                    <div class="tl-gap-task" data-task-id={t.id} onContextMenu={(e) => { e.preventDefault(); setGapMenu({ id: t.id, row: e.currentTarget }); }}>
                      <button type="button" class="tl-pick" onClick={() => props.nav.task(t.id)} {...draggable(() => ({ type: "task", task_id: t.id }), () => t.title)}>
                        <span>{t.title}</span><small>{lengthAndBlockers(store(), t, minutesOf(t, store()))}</small>
                      </button>
                      <Button variant="ghost" size="sm" class="tl-do-now" aria-label={`Do now: ${t.title}`} onClick={() => setPicked(t.id)}>Do now</Button>
                      <DraftNotice store={props.store} id={t.id} />
                    </div>
                  )}</For>
                </div></li>
            )}</Match>
          </Switch>
        )}</For>
        <For each={restHours()}>{(at) => <li class="tl-row tl-tick" aria-hidden="true"><time>{clock(at, tf(), tz())}</time><i /></li>}</For>
      </ol>
      <GapMenu at={gapMenu()} close={() => setGapMenu(null)} doNow={setPicked} />
      <Show when={left().length || day().routines?.length}>
        <div class="tl-extras">
          <Show when={left().length}>
            <div class="tl-left">
              <h3>Without a time</h3>
              <For each={allLeft() ? left() : left().slice(0, SHOWN_LEFT)}>{(t) => (
                <LeftTask store={props.store} nav={props.nav} task={t} date={today()} gaps={gaps()} />
              )}</For>
              <Show when={!allLeft() && left().length > SHOWN_LEFT}>
                <Button variant="link" size="sm" class="h-auto p-0" onClick={() => setAllLeft(true)}>Show {left().length - SHOWN_LEFT} more</Button>
              </Show>
            </div>
          </Show>
          <Show when={day().routines?.length}>
            <div class="tl-routines">
              <h3>Routines</h3>
              <div class="routine-pills">
                <For each={day().routines}>{(r) => (
                  <button class="routine-pill" onClick={() => props.nav.routine(r.id)} {...draggable({ type: "routine", routine_id: r.id }, r.name)}>
                    <span class="icon"><RoutineIcon icon={r.icon} /></span>
                    <span>{r.name}</span>
                    <span class="when">{r.predicted_seconds ? fmtSecondsShort(r.predicted_seconds) : ""}</span>
                  </button>
                )}</For>
              </div>
            </div>
          </Show>
        </div>
      </Show>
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
  return `Earlier · ${parts.join(", ")}`;
}

// The row's length, with "Blocked by X" after it while an open task blocks
// it, and "AI is on it" while a run works on it.
function lengthAndBlockers(store: Store, task: Task, minutes: number) {
  return [fmtMinutes(minutes), blockedMeta(task, (id) => store.tasks.get(id)), workingMeta(task.id)].filter(Boolean).join(" · ");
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

// A free-time row's Do now shows only under the pointer or focus
// (app.css), so a finger held on the row, or a right click, opens a menu
// with it, under the row.
interface GapMenuAt { id: string; row: HTMLElement }

function GapMenu(props: { at: GapMenuAt | null; close: () => void; doNow: (id: string) => void }) {
  // The timeline redraws its rows when the day changes, so the row is found
  // again by its task id; the one pressed may have left the page.
  const row = (at: GapMenuAt) => (at.row.isConnected ? at.row : at.row.ownerDocument.querySelector<HTMLElement>(`.tl-gap-task[data-task-id="${CSS.escape(at.id)}"]`) ?? at.row);
  return (
    <Show when={props.at}>{(at) => (
      <Popover open onOpenChange={(open) => { if (!open) props.close(); }} anchorRef={() => row(at())} placement="bottom-start">
        <PopoverContent class="tl-slots w-60 p-1.5" arrowKeys>
          <button type="button" class="tl-slot" onClick={() => { const id = at().id; props.close(); props.doNow(id); }}>Do now</button>
        </PopoverContent>
      </Popover>
    )}</Show>
  );
}

// A task with no time, with a menu that puts it on the timeline: a free
// slot it fits, or a time typed in. Right-clicking the row opens it too.
function LeftTask(props: { store: Store; nav: Nav; task: Task; date: string; gaps: { at: number; minutes: number }[] }) {
  const store = useStore(props.store);
  const [open, setOpen] = createSignal(false);
  const minutes = () => minutesOf(props.task, store());
  return (
    <div class="tl-left-row" data-task-id={props.task.id} onContextMenu={(e) => { e.preventDefault(); setOpen(true); }}>
      <button type="button" class="tl-pick" onClick={() => props.nav.task(props.task.id)} {...draggable(() => ({ type: "task", task_id: props.task.id }), () => props.task.title)}>
        <span>{props.task.title}</span><small>{lengthAndBlockers(store(), props.task, minutes())}</small>
      </button>
      <ScheduleMenu store={props.store} task={props.task} date={props.date} gaps={props.gaps} open={open()} setOpen={setOpen} done="Added to the timeline"
        trigger={<PopoverTrigger as={IconButton} class="tl-add" label={`Add ${props.task.title} to the timeline`} title="Add to timeline"><CalendarPlus size={15} /></PopoverTrigger>} />
      <DraftNotice store={props.store} id={props.task.id} />
    </div>
  );
}

// The free slots `task` fits and an "At" field; choosing one sets its time,
// with Undo back to the time it had.
function ScheduleMenu(props: { store: Store; task: Task; date: string; gaps: { at: number; minutes: number }[]; open: boolean; setOpen: (open: boolean) => void; done: string; trigger: JSX.Element; first?: { label: string; run: () => void } | undefined }) {
  const store = useStore(props.store);
  const [time, setTime] = createSignal("");
  const tz = () => store().pref("timezone") || undefined;
  const fits = () => props.gaps.filter((g) => g.minutes >= minutesOf(props.task, store()));
  async function schedule(at: Date) {
    props.setOpen(false);
    const id = props.task.id, before = props.task.scheduled_at ?? null;
    if (await attempt(() => props.store.updateTask(id, { scheduled_at: at.toISOString() }))) undoNote(props.done, () => props.store.updateTask(id, { scheduled_at: before }), () => props.store.updateTask(id, { scheduled_at: at.toISOString() }));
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
          <button type="button" class="tl-slot" onClick={() => void schedule(new Date(g.at))}>
            <span>{clock(g.at, store().timeFormat, tz())}</span><small>{fmtMinutes(g.minutes)} free</small>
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
    // only planned here. A task due that day with no time is only suggested.
    const built = buildTimeline({
      now: instant(props.date, 0, 0, tz()).getTime(), workStart: window.start, workEnd: window.end,
      events: events() || [], scheduled, doneToday: [], unscheduled: due, skipped: new Set(), defaultMinutes: defaultMinutes(store())
    });
    return {
      rows: built.rows.map((r): Row => r.kind !== "now" ? r
        : r.task.scheduled_at ? { kind: "task", at: r.at, task: r.task, minutes: r.minutes }
        : { kind: "gap", at: r.at, minutes: 0, tasks: [r.task], last: true }),
      left: built.left
    };
  });
  const rows = () => plan().rows;
  const gaps = () => rows().filter((r): r is Extract<Row, { kind: "gap" }> => r.kind === "gap" && r.minutes > 0);
  const done = () => rows().filter((r) => r.kind === "done").length;
  const total = () => rows().filter((r) => r.kind === "done" || r.kind === "missed").length;
  // A past day with nothing on it draws its work hours, empty; a day off
  // draws 9 to 5.
  const emptyHours = () => {
    const window = workWindow(store(), props.date, tz());
    const hour = 3_600_000;
    let start = window.start, end = window.end;
    if (start == null || end == null || end <= start) { start = instant(props.date, 9, 0, tz()).getTime(); end = start + 8 * hour; }
    // On the hour in the day's own time, which may be offset by a half hour.
    const first = start + (hour - ((start - instant(props.date, 0, 0, tz()).getTime()) % hour)) % hour;
    return Array.from({ length: Math.floor((end - first) / hour) + 1 }, (_, i) => first + i * hour);
  };
  return (
    <>
      <Show when={props.past && total()}>
        <div class="tl-progress">
          <Progress label="Tasks done that day" value={done()} max={total()} tone="ok" />
          {done()} of {total()} done
        </div>
      </Show>
      <ol class="tl" data-clock={store().timeFormat}>
        <For each={rows()} fallback={events.loading ? <li class="tl-empty" /> : props.past ? (<>
          <li class="sr-only">Nothing was planned this day.</li>
          <For each={emptyHours()}>{(at) => <li class="tl-row tl-hour" aria-hidden="true"><time>{clock(at, store().timeFormat, tz())}</time></li>}</For>
        </>) : (
          <li class="tl-empty">
            <EmptyState title="Nothing planned yet" action={<Button size="sm" onClick={() => props.nav.newTask({ due_on: props.date })}>Add a task</Button>}>
              Write a plan in this day's note.
            </EmptyState>
          </li>
        )}>{(row) => (
          <Show when={row.kind === "gap" && row} fallback={<PlainRow store={props.store} nav={props.nav} row={row as Row} />}>{(r) => (
            <li class="tl-row gap"><time>{clock(r().at, store().timeFormat, tz())}</time><i />
              <div class="tl-gap">
                <div class="tl-meta">{!r().minutes ? "Outside work hours" : r().last ? `Free from ${clock(r().at, store().timeFormat, tz())} · ${fmtMinutes(r().minutes)}` : `${fmtMinutes(r().minutes)} free`}</div>
                <For each={r().tasks}>{(t) => (
                  <button type="button" class="tl-pick" onClick={() => props.nav.task(t.id)} {...draggable(() => ({ type: "task", task_id: t.id }), () => t.title)}>
                    <span>{t.title}</span><small>{lengthAndBlockers(store(), t, minutesOf(t, store()))}</small>
                  </button>
                )}</For>
              </div></li>
          )}</Show>
        )}</For>
      </ol>
      <Show when={plan().left.length}>
        <div class="tl-extras">
          <div class="tl-left">
            <h3>Without a time</h3>
            <For each={plan().left}>{(t) => <LeftTask store={props.store} nav={props.nav} task={t} date={props.date} gaps={gaps()} />}</For>
          </div>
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