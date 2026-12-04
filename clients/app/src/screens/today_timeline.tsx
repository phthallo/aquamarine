import { createEffect, createMemo, createResource, createSignal, For, Index, type JSX, Match, on, onCleanup, Show, Switch } from "solid-js";
import { CalendarPlus, Check, ChevronLeft, ChevronRight } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { AiAction, AiBlock, AiRun, CalendarEvent, Task } from "../types";
import { movedEvent, pendingEvent, pendingTask } from "../ai_session";
import { marks } from "./ai_inline";
import { Decide } from "../ui/proposal-row";
import type { CaptureMessage } from "../capture";
import { fmtDate, fmtDay, fmtMinutes, fmtSecondsShort, fmtTime, isoDate } from "../format";
import { dayOf, instant } from "../zone";
import { draggable } from "../dnd";
import { attempt, finishTask, undoNote } from "../notify";
import { confirm } from "./confirm";
import { eventEditor } from "./calendar";
import { openRecord } from "./open_reference";
import { Answer } from "./ai_bar";
import { LoadState } from "./load_state";
import { ZoneNotice } from "./zone_notice";
import { CaptureConsent } from "./capture_consent";
import { Button } from "../ui/button";
import { Composer } from "../ui/composer";
import { EmptyState } from "../ui/empty-state";
import { OverflowMenu, type Action } from "../ui/overflow-menu";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { Progress } from "../ui/progress";
import { Stepper } from "../ui/stepper";
import { journalEntries, journalEntry, entryAnchor, withJournalEntry } from "../journal";
import { buildTimeline, endOfWeek, pastDay, questions, type Question, type Row } from "../today_timeline";

const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
// "Without a time" shows this many before "Show more".
const SHOWN_LEFT = 5;

const noon = (date: string) => new Date(`${date}T12:00:00`);
const pad = (n: number) => String(n).padStart(2, "0");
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
export function TimelineScreen(props: { store: Store; nav: Nav; actions: (date: string, isToday: boolean) => Action[]; view?: JSX.Element; at?: number }) {
  const store = useStore(props.store);
  const [offset, setOffset] = createSignal(0);
  const today = () => store().today?.date;
  const date = () => (today() ? addDays(today()!, offset()) : isoDate(new Date()));
  const isToday = () => offset() === 0;
  const title = () => offset() === 0 ? "Today" : offset() === -1 ? "Yesterday" : offset() === 1 ? "Tomorrow" : WEEKDAYS[noon(date()).getDay()];
  // Session only: questions answered or put off, shared by the header chip
  // and the timeline, which keeps the asked task out of the free time.
  const [dismissed, setDismissed] = createSignal<ReadonlySet<string>>(new Set());
  const later = laterToday(props.store, today);
  return (
    <>
      <header class="tl-head">
        <h1>{title()}</h1><span class="sub">{fmtDate(noon(date()))}</span>
        <Stepper class="day-nav" unit="day" onStep={(d) => setOffset(offset() + d)} />
        <Show when={!isToday()}><Button variant="link" size="sm" class="h-auto p-0" onClick={() => setOffset(0)}>Back to today</Button></Show>
        <Show when={isToday() && store().today}>{(d) => <QuestionChip store={props.store} overdue={d().overdue || []} dismissed={dismissed()} dismiss={(id) => setDismissed(new Set([...dismissed(), id]))} />}</Show>
        <div class="actions tl-head-menu">
          {props.view}
          <OverflowMenu actions={props.actions(date(), isToday())} />
        </div>
      </header>
      <ZoneNotice store={props.store} />
      <Show when={store().today} fallback={<LoadState error={store().error} retry={() => props.store.refresh()} />}>
        <div class="today-timeline">
          <section class="tl-main">
            <Switch>
              <Match when={isToday()}><TodayTimeline store={props.store} nav={props.nav} dismissed={dismissed()} later={later} at={props.at} /></Match>
              <Match when={offset() < 0}><OtherDay store={props.store} nav={props.nav} date={date()} past /></Match>
              <Match when={offset() > 0}><OtherDay store={props.store} nav={props.nav} date={date()} past={false} /></Match>
            </Switch>
          </section>
          <Show when={date()} keyed>{(d) => <NoteColumn store={props.store} nav={props.nav} date={d} offset={offset()} later={later} />}</Show>
        </div>
      </Show>
    </>
  );
}

// The questions as a chip beside the date: overdue tasks, then one task
// with no date that has waited too long, paged one at a time.
function QuestionChip(props: { store: Store; overdue: Task[]; dismissed: ReadonlySet<string>; dismiss: (id: string) => void }) {
  const store = useStore(props.store);
  const [open, setOpen] = createSignal(false);
  const [index, setIndex] = createSignal(0);
  const today = () => store().today!.date;
  const list = createMemo(() => questions(props.overdue, unscheduledTasks(store(), today()), Date.now(), props.dismissed));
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
  // the last answer closes the chip.
  function answer(act: (t: Task) => Promise<void>) {
    const task = current()!.task;
    props.dismiss(task.id);
    if (list().length === 0) setOpen(false);
    void act(task);
  }
  async function drop() {
    const task = current()!.task;
    if (!(await confirm(`Delete “${task.title}”?`, { body: "Its subtasks are deleted too.", action: "Delete", danger: true }))) return;
    if (await attempt(() => props.store.deleteTask(task.id))) props.dismiss(task.id);
  }
  const asked = (q: Question) => q.kind === "overdue" ? `was due ${fmtDay(q.task.due_on!, today()).toLowerCase()}` : `has had no date for ${q.weeks} weeks`;
  const label = () => {
    const late = list().filter((q) => q.kind === "overdue").length;
    return late ? `${late} overdue${list().length > late ? " +1" : ""}` : "1 to decide";
  };

  return (
    <Show when={list().length}>
      <Popover open={open()} onOpenChange={setOpen} placement="bottom-start">
        <PopoverTrigger as="button" type="button" class="q-chip">{label()}</PopoverTrigger>
        <PopoverContent class="q-pop w-[340px]">
          <Show when={current()}>{(q) => (
            <>
              <Show when={list().length > 1}>
                <div class="q-pager">
                  <button type="button" aria-label="Previous" disabled={at() === 0} onClick={() => setIndex(at() - 1)}><ChevronLeft size={16} /></button>
                  <span>{at() + 1} of {list().length}</span>
                  <button type="button" aria-label="Next" disabled={at() === list().length - 1} onClick={() => setIndex(at() + 1)}><ChevronRight size={16} /></button>
                </div>
              </Show>
              <b class="q-title">{q().task.title}</b>
              <span class="tl-meta">{asked(q())}</span>
              <span class="tl-actions">
                <Show when={q().kind === "overdue"} fallback={<>
                  <Button variant="outline" size="sm" onClick={() => answer((t) => setDue(t, endOfWeek(today()), "Due this week"))}>This week</Button>
                  <Button variant="outline" size="sm" onClick={() => answer(someday)}>Someday</Button>
                </>}>
                  <Button variant="outline" size="sm" onClick={() => answer((t) => setDue(t, today(), "Due today"))}>Do today</Button>
                  <Button variant="outline" size="sm" onClick={() => answer((t) => setDue(t, tomorrow(), "Due tomorrow"))}>Tomorrow</Button>
                </Show>
                <Button variant="ghost" size="sm" onClick={() => void drop()}>Drop</Button>
              </span>
            </>
          )}</Show>
        </PopoverContent>
      </Popover>
    </Show>
  );
}

// Open top-level tasks with no time and no pause, due on `date` or undated.
// With `undated` false, only the ones due on `date`.
function unscheduledTasks(s: Store, date: string, undated = true) {
  return ([...s.tasks.values()] as Task[]).filter((t) => !t.parent_id && t.status !== "done" && !t.scheduled_at && !t.paused_at && (t.due_on ? t.due_on === date : undated));
}

function TodayTimeline(props: { store: Store; nav: Nav; dismissed: ReadonlySet<string>; later: Later; at?: number }) {
  const store = useStore(props.store);
  const [now, setNow] = createSignal(props.at ?? Date.now());
  if (props.at == null) {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    onCleanup(() => clearInterval(timer));
  } else createEffect(() => setNow(props.at!));
  // Session only: a task picked from the free time, and whether the rows
  // before Now are open.
  const [picked, setPicked] = createSignal<string | null>(null);
  const [earlierOpen, setEarlierOpen] = createSignal(false);
  const [allLeft, setAllLeft] = createSignal(false);

  const day = () => store().today!;
  const tz = () => store().pref("timezone") || undefined;
  const today = () => day().date;
  const sorted = createMemo(() => {
    const s = store();
    const onToday = (iso: string | null | undefined) => !!iso && dayOf(new Date(iso), tz()) === today();
    const scheduled: Task[] = [], doneToday: Task[] = [];
    for (const t of s.tasks.values() as Iterable<Task>) {
      if (t.parent_id) continue;
      if (onToday(t.scheduled_at)) scheduled.push(t);
      else if (t.status === "done" && onToday(t.completed_at)) doneToday.push(t);
    }
    return { scheduled, doneToday, unscheduled: unscheduledTasks(s, today()) };
  });
  // The stale task being asked about stays out of the free time until answered.
  const asking = createMemo(() => questions([], sorted().unscheduled, now(), props.dismissed).map((q) => q.task.id));
  const timeline = createMemo(() => {
    const s = store();
    const window = workWindow(s, today(), tz());
    const { scheduled, doneToday, unscheduled } = sorted();
    return buildTimeline({
      now: now(), workStart: window.start, workEnd: window.end,
      events: day().events || [], scheduled, doneToday,
      unscheduled: unscheduled.filter((t) => !asking().includes(t.id)),
      skipped: props.later.ids(), picked: picked(),
      defaultMinutes: defaultMinutes(s)
    });
  });
  const progress = createMemo(() => {
    const { scheduled, doneToday, unscheduled } = sorted();
    const done = doneToday.length + scheduled.filter((t) => t.status === "done").length;
    const left = scheduled.filter((t) => t.status !== "done").length + unscheduled.filter((t) => t.due_on === today()).length;
    return { done, total: done + left };
  });
  // Done rows and rows already over fold into one line. A task finished
  // early can sort after Now, so done rows fold wherever they are; a task or
  // event still running stays in view.
  const split = createMemo(() => {
    const over = (r: Row) => r.kind === "done" || ((r.kind === "task" || r.kind === "event") && rowEnd(r) <= now());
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
  const rest = () => [...split().rest, ...pending()].sort((a, b) => a.at - b.at);

  const skip = (id: string) => { props.later.skip(id); if (picked() === id) setPicked(null); };
  async function focus(id: string) {
    if (await attempt(() => props.store.startFocus(id))) props.nav.go("focus");
  }
  const tf = () => store().timeFormat;
  const left = () => timeline().left;

  return (
    <>
      <Show when={progress().total}>
        <div class="tl-progress">
          <Progress label="Tasks done today" value={progress().done} max={progress().total} tone="ok" />
          {progress().done} of {progress().total} done
        </div>
      </Show>
      <ol class="tl" data-clock={tf()}>
        <Show when={split().earlier.length}>
          <li class="tl-row tl-earlier"><time>{clock(split().earlier[0].at, tf(), tz())}</time><i />
            <button type="button" class="tl-fold" aria-expanded={earlierOpen()} onClick={() => setEarlierOpen(!earlierOpen())}>{earlierLabel(split().earlier)}</button></li>
          <Show when={earlierOpen()}><For each={split().earlier}>{(row) => <PlainRow store={props.store} nav={props.nav} row={row} />}</For></Show>
        </Show>
        <For each={rest()} fallback={<Show when={!split().earlier.length}><li class="tl-empty">
          <EmptyState title="Nothing planned today" action={<Button size="sm" onClick={() => props.nav.newTask({ due_on: store().today?.date })}>Add a task</Button>}>
            Write a plan in today's note, or add a task for today.
          </EmptyState>
        </li></Show>}>{(row) => row.kind === "ai" ? (
          <li class="tl-row ai-pending" {...marks(row.action)}><time>{clock(row.at, tf(), tz())}</time><i />
            <span class="tl-title">{row.title}</span>
            <Decide store={props.store} action={row.action} icons />
          </li>
        ) : (
          <Switch fallback={<PlainRow store={props.store} nav={props.nav} row={row} />}>
            <Match when={row.kind === "now" && row}>{(r) => (
              <li class="tl-row now" data-row data-task-id={r().task.id}><time>{clock(r().at, tf(), tz())}</time><i />
                <div class="tl-now">
                  <div class="tl-meta">Now · {fmtMinutes(r().minutes)} · done by {clock(r().at + r().minutes * 60_000, tf(), tz())}<Show when={r().task.due_on}>{(due) => <> · due {fmtDay(due(), today()).toLowerCase()}</>}</Show></div>
                  <button type="button" class="tl-now-title" onClick={() => props.nav.task(r().task.id)} {...draggable(() => ({ type: "task", task_id: r().task.id }), () => r().task.title)}>{r().task.title}</button>
                  <div class="tl-actions">
                    <Button size="sm" onClick={() => focus(r().task.id)}>Start focus</Button>
                    <Button variant="outline" size="sm" data-check onClick={() => finishTask(props.store, r().task.id)}>Done</Button>
                    <Button variant="ghost" size="sm" onClick={() => skip(r().task.id)}>Later today</Button>
                  </div>
                </div></li>
            )}</Match>
            <Match when={row.kind === "gap" && row}>{(r) => (
              <li class="tl-row gap"><time>{clock(r().at, tf(), tz())}</time><i />
                <div class="tl-gap">
                  <div class="tl-meta">{!r().minutes ? "No time set" : r().last ? `Free for the rest of the day · ${fmtMinutes(r().minutes)}` : `${fmtMinutes(r().minutes)} free`}</div>
                  <For each={r().tasks}>{(t) => (
                    <div class="tl-gap-task">
                      <button type="button" class="tl-pick" onClick={() => props.nav.task(t.id)} {...draggable(() => ({ type: "task", task_id: t.id }), () => t.title)}>
                        <span>{t.title}</span><small>{fmtMinutes(minutesOf(t, store()))}</small>
                      </button>
                      <Button variant="outline" size="sm" onClick={() => setPicked(t.id)}>Do now</Button>
                    </div>
                  )}</For>
                </div></li>
            )}</Match>
          </Switch>
        )}</For>
      </ol>
      <Show when={left().length || day().routines?.length}>
        <div class="tl-extras">
          <Show when={left().length}>
            <div class="tl-left">
              <h3>Without a time<span class="count">{left().length}</span></h3>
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
                    <span class="icon">{r.icon || "◷"}</span>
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
const minutesOf = (t: Task, s: Store) => t.duration_minutes || defaultMinutes(s);
function rowEnd(r: Row) {
  if (r.kind === "event") return Date.parse(r.event.ends_at || r.event.starts_at || "") || r.at;
  if (r.kind === "task") return r.at + r.minutes * 60_000;
  return r.at;
}
function earlierLabel(rows: Row[]) {
  const n = (k: Row["kind"]) => rows.filter((r) => r.kind === k).length;
  const parts = [
    n("done") && `${n("done")} done`,
    n("event") && `${n("event")} ${n("event") === 1 ? "event" : "events"}`,
    n("task") && `${n("task")} ${n("task") === 1 ? "task" : "tasks"}`
  ].filter(Boolean);
  return `Earlier · ${parts.join(", ")}`;
}

// A done, planned or event row, the same on every day.
function PlainRow(props: { store: Store; nav: Nav; row: Row | { kind: "missed"; at: number; task: Task } }) {
  const store = useStore(props.store);
  const tz = () => store().pref("timezone") || undefined;
  const time = () => clock(props.row.at, store().timeFormat, tz());
  function openEvent(e: CalendarEvent) {
    if (e.extension_id && e.record_id) openRecord(props.store, props.nav, e.extension_id, e.record_id);
    else eventEditor(props.store, { event: e }).then((changed) => { if (changed) props.store.refresh(); });
  }
  return (
    <Switch>
      <Match when={props.row.kind === "done" && props.row}>{(r) => (
        <li class="tl-row done"><time>{time()}</time><i />
          <button type="button" class="tl-title" onClick={() => props.nav.task(r().task.id)}>{r().task.title}</button></li>
      )}</Match>
      <Match when={props.row.kind === "missed" && props.row}>{(r) => (
        <li class="tl-row missed"><time>{time()}</time><i />
          <button type="button" class="tl-title" onClick={() => props.nav.task(r().task.id)}>{r().task.title}</button>
          <small>not done</small></li>
      )}</Match>
      <Match when={props.row.kind === "task" && props.row}>{(r) => (
        <li class="tl-row planned"><time>{time()}</time><i />
          <button type="button" class="tl-title" onClick={() => props.nav.task(r().task.id)} {...draggable(() => ({ type: "task", task_id: r().task.id }), () => r().task.title)}>{r().task.title}</button>
          <small>{fmtMinutes(r().minutes)}</small></li>
      )}</Match>
      <Match when={props.row.kind === "event" && props.row}>{(r) => (
        <li class="tl-row tl-event"><time>{time()}</time><i />
          <button type="button" class="tl-title" onClick={() => openEvent(r().event)}>{r().event.title || "Untitled"}</button>
          <small>event</small></li>
      )}</Match>
    </Switch>
  );
}

// A task with no time, with a menu that puts it on the timeline: a free
// slot it fits, or a time typed in. Right-clicking the row opens it too.
function LeftTask(props: { store: Store; nav: Nav; task: Task; date: string; gaps: { at: number; minutes: number }[] }) {
  const store = useStore(props.store);
  const [open, setOpen] = createSignal(false);
  const [time, setTime] = createSignal("");
  const tz = () => store().pref("timezone") || undefined;
  const minutes = () => minutesOf(props.task, store());
  const fits = () => props.gaps.filter((g) => g.minutes >= minutes());
  async function schedule(at: Date) {
    setOpen(false);
    const id = props.task.id;
    if (await attempt(() => props.store.updateTask(id, { scheduled_at: at.toISOString() }))) undoNote("Added to the timeline", () => props.store.updateTask(id, { scheduled_at: null }), () => props.store.updateTask(id, { scheduled_at: at.toISOString() }));
  }
  function scheduleAt() {
    const [h, m] = time().split(":").map(Number);
    if (Number.isFinite(h)) void schedule(instant(props.date, h, m || 0, tz()));
  }
  return (
    <div class="tl-left-row" onContextMenu={(e) => { e.preventDefault(); setOpen(true); }}>
      <button type="button" class="tl-pick" onClick={() => props.nav.task(props.task.id)} {...draggable(() => ({ type: "task", task_id: props.task.id }), () => props.task.title)}>
        <span>{props.task.title}</span><small>{fmtMinutes(minutes())}</small>
      </button>
      <Popover open={open()} onOpenChange={setOpen} placement="bottom-end">
        <PopoverTrigger as="button" type="button" class="icon-btn tl-add" aria-label="Add to timeline" title="Add to timeline"><CalendarPlus size={15} /></PopoverTrigger>
        <PopoverContent class="tl-slots w-60 p-1.5">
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
    </div>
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
    for (const t of store().tasks.values() as Iterable<Task>) {
      if (t.parent_id) continue;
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
  return (
    <>
      <Show when={props.past && total()}>
        <div class="tl-progress">
          <Progress label="Tasks done that day" value={done()} max={total()} tone="ok" />
          {done()} of {total()} done
        </div>
      </Show>
      <ol class="tl" data-clock={store().timeFormat}>
        <For each={rows()} fallback={<li class="tl-empty">{events.loading ? "" : props.past ? "Nothing was planned this day." : "Nothing planned yet. Write a plan in the note, or add tasks in Lists."}</li>}>{(row) => (
          <Show when={row.kind === "gap" && row} fallback={<PlainRow store={props.store} nav={props.nav} row={row as Row} />}>{(r) => (
            <li class="tl-row gap"><time>{clock(r().at, store().timeFormat, tz())}</time><i />
              <div class="tl-gap">
                <div class="tl-meta">{!r().minutes ? "No time set" : r().last ? `Free from ${clock(r().at, store().timeFormat, tz())} · ${fmtMinutes(r().minutes)}` : `${fmtMinutes(r().minutes)} free`}</div>
                <For each={r().tasks}>{(t) => (
                  <button type="button" class="tl-pick" onClick={() => props.nav.task(t.id)} {...draggable(() => ({ type: "task", task_id: t.id }), () => t.title)}>
                    <span>{t.title}</span><small>{fmtMinutes(minutesOf(t, store()))}</small>
                  </button>
                )}</For>
              </div></li>
          )}</Show>
        )}</For>
      </ol>
      <Show when={plan().left.length}>
        <div class="tl-extras">
          <div class="tl-left">
            <h3>Without a time<span class="count">{plan().left.length}</span></h3>
            <For each={plan().left}>{(t) => <LeftTask store={props.store} nav={props.nav} task={t} date={props.date} gaps={gaps()} />}</For>
          </div>
        </div>
      </Show>
    </>
  );
}

// The day's note: its journal entries, newest at the bottom, and the write
// box. Today's box goes to the capture chat; on another day a message is
// added to that day's note as written.
function NoteColumn(props: { store: Store; nav: Nav; date: string; offset: number; later: Later }) {
  const store = useStore(props.store);
  const page = () => { const p = store().pageByTitle(props.date); return p && !p.template ? p : null; };
  // The list leaves bodies out and keeps an old body when the note changes
  // elsewhere, so the note is fetched when shown and after each change.
  const fetched = new Set<string>();
  createEffect(() => {
    const p = page();
    const key = p && `${p.id} ${p.updated_at}`;
    if (p && key && !fetched.has(key)) { fetched.add(key); void props.store.loadPage(p.id).catch(() => {}); }
  });
  const isToday = () => props.offset === 0;
  const chat = () => (store(), props.store.captureChat);
  const live = () => (isToday() ? chat().messages : []);
  const byAnchor = createMemo(() => new Map(live().filter((m) => m.written).map((m) => [entryAnchor(m.written!), m] as const)));
  // Messages that never reached the note or left it, such as a failed write
  // or a message that was only tasks.
  const unwritten = () => live().filter((m) => !m.written && !m.chip);
  // Note entries and unwritten messages in time order. Stamps are local
  // HH:MM or HH:MM:SS, as journalEntry writes them.
  const entries = createMemo(() => [
    ...journalEntries(page()?.body || "").map((e) => ({ ...e, message: byAnchor().get(e.anchor) })),
    ...unwritten().map((m) => ({ anchor: `${pad(m.sent.getHours())}:${pad(m.sent.getMinutes())}:${pad(m.sent.getSeconds())}`, text: m.text, message: m as CaptureMessage | undefined }))
  ].sort((a, b) => a.anchor.localeCompare(b.anchor)));
  const last = () => live()[live().length - 1];
  // The newest run answers its own message; one with nothing to show takes no room.
  const reply = () => {
    const run = last()?.run;
    if (!run) return null;
    const visible = (b: AiBlock) => b.type !== "not_journal" && !(b.type === "text" && !b.text.trim());
    const shown = run.status !== "done" || !!run.reply?.trim() || !!run.blocks?.some(visible) || run.actions.length > 0 || !!run.question;
    return shown ? run : null;
  };
  const replyFor = (run: () => AiRun) => (
    <div class="tray-reply">
      <Show when={run().status === "running"}><span aria-label="Working">…</span></Show>
      <Show when={run().status === "failed"}><span class="error">{run().error || "The AI couldn't finish. Your words are in today's note."}</span></Show>
      <Answer store={props.store} nav={props.nav} route={() => "today"} run={run()} latest={run().status !== "running"}
        send={(value) => void props.store.captureChat.send(value, { chip: true })} other={() => input.focus()} brief />
    </div>
  );
  const heading = () => props.offset === 0 ? "Today's note" : props.offset === -1 ? "Yesterday's note" : props.offset === 1 ? "Tomorrow's note" : `${fmtDate(noon(props.date))} note`;
  const placeholder = () => props.offset === 0 ? "Write anything: tasks, plans, how the day went"
    : props.offset < 0 ? `Add to ${props.offset === -1 ? "yesterday's" : "this day's"} note`
    : `Add to ${props.offset === 1 ? "tomorrow's" : "this day's"} note`;
  let input!: HTMLTextAreaElement;
  let log!: HTMLDivElement;
  // The newest entry is at the bottom.
  createEffect(on(() => [props.date, entries().length, reply()?.status, reply()?.reply?.length], () => queueMicrotask(() => { if (log) log.scrollTop = log.scrollHeight; })));

  async function writeTo(text: string) {
    const date = props.date;
    const ok = await attempt(async () => {
      const known = props.store.dailyPageFor(date);
      const current = known.body == null ? await props.store.loadPage(known.id) : known;
      const body = current.body || "";
      await props.store.updatePage(current.id, { body: withJournalEntry(body, journalEntry(new Date(), text, body)) }, { base: body });
    });
    // The box was cleared on send; a failed write puts the words back.
    if (!ok && input && !input.value) {
      input.value = text;
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }
  }
  function send(text: string) {
    if (isToday()) void props.store.captureChat.send(text);
    else void writeTo(text);
  }
  const openNote = () => attempt(async () => props.nav.page((isToday() ? await props.store.dailyPage() : props.store.dailyPageFor(props.date)).id));

  return (
    <aside class="today-tray" aria-label={heading()}>
      <h2 class="tray-head">{heading()}<Show when={page() || isToday()}><Button variant="link" size="sm" class="h-auto p-0" onClick={() => void openNote()}>Open</Button></Show></h2>
      <div class="tray-log" ref={log} aria-live="polite">
        {/* Index keeps an opened entry open while the note changes around it. */}
        <Index each={entries()} fallback={<p class="tray-empty">{isToday() ? "Nothing written yet today." : props.offset < 0 ? "Nothing was written this day." : "Nothing written yet."}</p>}>{(e) => (
          <Entry store={props.store} anchor={e().anchor} text={e().text} message={e().message}>
            <Show when={e().message && e().message === last() && reply()}>{(run) => replyFor(run)}</Show>
          </Entry>
        )}</Index>
        {/* A reply to a button press has no entry of its own. */}
        <Show when={last()?.chip && reply()}>{(run) => replyFor(run)}</Show>
      </div>
      <Show when={isToday() && props.later.last()}>{(id) => (
        <Show when={[store().tasks.get(id()) as Task | undefined].find((t) => t && t.status !== "done")}>{(task) => (
          <p class="tray-undo">Moved “{task().title}” to later today
            <Button variant="link" size="sm" class="h-auto p-0" onClick={() => props.later.undo(id())}>Undo</Button></p>
        )}</Show>
      )}</Show>
      <Show when={isToday()}><CaptureConsent store={props.store} /></Show>
      <Composer placeholder={placeholder()} label={isToday() ? "Write to today's note" : `Write to ${heading().toLowerCase()}`} ref={(el) => (input = el)} onSend={send} />
    </aside>
  );
}

// One journal entry, on one line until opened. A message sent this session
// also shows what became of it, with Undo.
function Entry(props: { store: Store; anchor: string; text: string; message?: CaptureMessage; children?: JSX.Element }) {
  const [open, setOpen] = createSignal(false);
  const m = () => props.message;
  return (
    <div class="tray-entry" classList={{ open: open() }}>
      <time>{props.anchor.slice(0, 5)}</time>
      <button type="button" class="tray-said" aria-expanded={open()} onClick={() => setOpen(!open())}>{props.text}</button>
      <span class="tray-meta">
        <Show when={m()?.tasks}>{(n) => <span>{n() === 1 ? "Task added" : `${n()} tasks added`}</span>}</Show>
        <Show when={m()?.plain && !m()!.chip && !m()!.tasks}>
          <Button variant="link" size="sm" class="h-auto p-0" onClick={() => props.store.captureChat.toTask(m()!.id)}>Make it a task</Button>
        </Show>
        <Show when={m()?.error}>{(error) => <span class="error">{error()}</span>}</Show>
        <Show when={m()?.leftOut}>
          <span>Not in today's note</span>
          <Button variant="link" size="sm" class="h-auto p-0" onClick={() => props.store.captureChat.keep(m()!.id)}>Keep it there</Button>
        </Show>
        <Show when={m()?.written}>
          {/* The tip shows on hover and on focus-within, so Tab and a tap reach Undo too. */}
          <span class="tray-saved">
            <button type="button" class="tray-check" aria-label="In today's note">
              <Check size={16} aria-hidden="true" />
            </button>
            <span class="tray-tip">
              In today's note
              <Button variant="link" size="sm" class="h-auto p-0" onClick={() => props.store.captureChat.unjournal(m()!.id)}>Undo</Button>
            </span>
          </span>
        </Show>
      </span>
      {props.children}
    </div>
  );
}
