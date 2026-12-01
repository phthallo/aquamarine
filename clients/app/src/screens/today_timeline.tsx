import { createMemo, createSignal, For, Match, onCleanup, Show, Switch } from "solid-js";
import { ArrowUp } from "lucide-solid";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { CalendarEvent, Task, Today as Day } from "../types";
import { fmtDay, fmtMinutes, fmtTime, isoDate } from "../format";
import { dayOf, instant } from "../zone";
import { draggable } from "../dnd";
import { attempt, finishTask, undoNote } from "../notify";
import { confirm } from "./confirm";
import { eventEditor } from "./calendar";
import { openRecord } from "./open_reference";
import { Answer } from "./ai_bar";
import { buildTimeline, endOfWeek, nextQuestion, type Question } from "../today_timeline";

const DAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

// Today's work window as instants, or nulls when today isn't a work day.
function workWindow(store: Store, today: string, tz: string | undefined) {
  const days = store.preferences.work_days;
  const weekday = DAY_NAMES[new Date(`${today}T00:00:00`).getDay()];
  if (Array.isArray(days) && !days.includes(weekday)) return { start: null, end: null };
  const at = (value: string) => {
    const [h, m] = value.split(":").map(Number);
    return Number.isFinite(h) ? instant(today, h, m || 0, tz).getTime() : null;
  };
  return { start: at(store.pref("work_start")), end: at(store.pref("work_end")) };
}

const clock = (ms: number, format: string, tz: string | undefined) => fmtTime(new Date(ms).toISOString(), format, tz);

export function TimelineView(props: { store: Store; nav: Nav; day: Day }) {
  const store = useStore(props.store);
  const [now, setNow] = createSignal(Date.now());
  const timer = setInterval(() => setNow(Date.now()), 60_000);
  onCleanup(() => clearInterval(timer));
  // Session only: "Later today", a task picked from the free time, and
  // questions answered or put off.
  const [skipped, setSkipped] = createSignal<ReadonlySet<string>>(new Set());
  const [picked, setPicked] = createSignal<string | null>(null);
  const [dismissed, setDismissed] = createSignal<ReadonlySet<string>>(new Set());

  const tz = () => store().pref("timezone") || undefined;
  const today = () => props.day.date;
  const sorted = createMemo(() => {
    const s = store();
    const onToday = (iso: string | null | undefined) => !!iso && dayOf(new Date(iso), tz()) === today();
    const scheduled: Task[] = [], doneToday: Task[] = [], unscheduled: Task[] = [];
    for (const t of s.tasks.values() as Iterable<Task>) {
      if (t.parent_id) continue;
      if (onToday(t.scheduled_at)) scheduled.push(t);
      else if (t.status === "done") { if (onToday(t.completed_at)) doneToday.push(t); }
      else if (!t.scheduled_at && !t.paused_at && !(t.due_on && t.due_on < today())) unscheduled.push(t);
    }
    return { scheduled, doneToday, unscheduled };
  });
  const question = createMemo(() => nextQuestion(props.day.overdue || [], sorted().unscheduled, now(), dismissed()));
  const timeline = createMemo(() => {
    const s = store();
    const window = workWindow(s, today(), tz());
    // The task being asked about stays out of the free time until answered.
    const asking = question()?.task.id;
    const { scheduled, doneToday, unscheduled } = sorted();
    return buildTimeline({
      now: now(), workStart: window.start, workEnd: window.end,
      events: props.day.events || [], scheduled, doneToday,
      unscheduled: asking ? unscheduled.filter((t) => t.id !== asking) : unscheduled,
      skipped: skipped(), picked: picked(),
      defaultMinutes: Number(s.pref("default_task_minutes")) || 30
    });
  });
  const progress = createMemo(() => {
    const { scheduled, doneToday, unscheduled } = sorted();
    const done = doneToday.length + scheduled.filter((t) => t.status === "done").length;
    const left = scheduled.filter((t) => t.status !== "done").length + unscheduled.filter((t) => t.due_on === today()).length;
    return { done, total: done + left };
  });

  const skip = (id: string) => { setSkipped(new Set([...skipped(), id])); if (picked() === id) setPicked(null); };
  const dismiss = (id: string) => setDismissed(new Set([...dismissed(), id]));
  async function focus(id: string) {
    if (await attempt(() => props.store.startFocus(id))) props.nav.go("focus");
  }
  function openEvent(e: CalendarEvent) {
    if (e.extension_id && e.record_id) openRecord(props.store, props.nav, e.extension_id, e.record_id);
    else eventEditor(props.store, { event: e }).then((changed) => { if (changed) props.store.refresh(); });
  }

  // Each answer changes one field, so Undo puts back that field.
  async function setDue(task: Task, due: string, label: string) {
    const before = task.due_on ?? null;
    if (await attempt(() => props.store.updateTask(task.id, { due_on: due }))) undoNote(label, () => props.store.updateTask(task.id, { due_on: before }));
  }
  async function someday(task: Task) {
    if (await attempt(() => props.store.pauseTask(task.id))) undoNote("Moved to Someday", () => props.store.resumeTask(task.id));
  }
  // Hiding the question first unmounts the buttons, so the task is read before.
  function answer(task: Task, act: (t: Task) => Promise<void>) {
    dismiss(task.id);
    void act(task);
  }
  async function drop(task: Task) {
    if (!(await confirm(`Delete “${task.title}”?`, { body: "Its subtasks are deleted too.", action: "Delete", danger: true }))) return;
    if (await attempt(() => props.store.deleteTask(task.id))) dismiss(task.id);
  }
  const asked = (q: Question) => q.kind === "overdue" ? `was due ${fmtDay(q.task.due_on!, today()).toLowerCase()}` : `has had no date for ${q.weeks} weeks`;
  const tomorrow = () => { const d = new Date(`${today()}T00:00:00`); d.setDate(d.getDate() + 1); return isoDate(d); };

  const tf = () => store().timeFormat;
  const percent = () => (progress().total ? Math.round((progress().done / progress().total) * 100) : 0);

  return (
    <div class="today-timeline">
      <Show when={progress().total}>
        <div class="tl-progress" role="progressbar" aria-label="Tasks done today" aria-valuemin={0} aria-valuemax={progress().total} aria-valuenow={progress().done}>
          <span class="track"><span style={{ width: `${percent()}%` }} /></span>
          {progress().done} of {progress().total} done
        </div>
      </Show>
      <ol class="tl">
        <For each={timeline().rows} fallback={<li class="tl-empty">Nothing planned today. Write something below, or add tasks in Lists.</li>}>{(row) => (
          <Switch>
            <Match when={row.kind === "done" && row}>{(r) => (
              <li class="tl-row done"><time>{clock(r().at, tf(), tz())}</time><i />
                <button type="button" class="tl-title" onClick={() => props.nav.task(r().task.id)}>{r().task.title}</button></li>
            )}</Match>
            <Match when={row.kind === "now" && row}>{(r) => (
              <li class="tl-row now" data-row data-task-id={r().task.id}><time>{clock(r().at, tf(), tz())}</time><i />
                <div class="tl-now">
                  <div class="tl-meta">Now · {fmtMinutes(r().minutes)}<Show when={r().task.due_on}>{(due) => <> · due {fmtDay(due(), today()).toLowerCase()}</>}</Show></div>
                  <button type="button" class="tl-now-title" onClick={() => props.nav.task(r().task.id)} {...draggable(() => ({ type: "task", task_id: r().task.id }), () => r().task.title)}>{r().task.title}</button>
                  <div class="tl-actions">
                    <button type="button" class="btn-primary" onClick={() => focus(r().task.id)}>Start focus</button>
                    <button type="button" class="btn check-btn" onClick={() => finishTask(props.store, r().task.id)}>Done</button>
                    <button type="button" class="btn-quiet" onClick={() => skip(r().task.id)}>Later today</button>
                  </div>
                </div></li>
            )}</Match>
            <Match when={row.kind === "task" && row}>{(r) => (
              <li class="tl-row planned"><time>{clock(r().at, tf(), tz())}</time><i />
                <button type="button" class="tl-title" onClick={() => props.nav.task(r().task.id)} {...draggable(() => ({ type: "task", task_id: r().task.id }), () => r().task.title)}>{r().task.title}</button>
                <small>{fmtMinutes(r().minutes)}</small></li>
            )}</Match>
            <Match when={row.kind === "event" && row}>{(r) => (
              <li class="tl-row tl-event"><time>{clock(r().at, tf(), tz())}</time><i />
                <button type="button" class="tl-title" onClick={() => openEvent(r().event)}>{r().event.title || "Untitled"}</button>
                <small>event</small></li>
            )}</Match>
            <Match when={row.kind === "gap" && row}>{(r) => (
              <li class="tl-row gap"><time>{clock(r().at, tf(), tz())}</time><i />
                <div class="tl-gap">
                  <div class="tl-meta">{!r().minutes ? "No time set" : r().last ? "Free for the rest of the day" : `${fmtMinutes(r().minutes)} free`}</div>
                  <For each={r().tasks}>{(t) => (
                    <button type="button" class="tl-pick" title="Do this now" onClick={() => setPicked(t.id)} {...draggable(() => ({ type: "task", task_id: t.id }), () => t.title)}>
                      <span>{t.title}</span><small>{fmtMinutes(t.duration_minutes || Number(store().pref("default_task_minutes")) || 30)}</small>
                    </button>
                  )}</For>
                  <Show when={r().last && timeline().more}>
                    <button type="button" class="link" onClick={() => props.nav.open("tasks/list")}>{timeline().more === 1 ? "1 more task without a time" : `${timeline().more} more tasks without a time`}</button>
                  </Show>
                </div></li>
            )}</Match>
          </Switch>
        )}</For>
      </ol>
      <Tray store={props.store} nav={props.nav}>
        <Show when={question()}>{(q) => (
          <div class="tray-row ask">
            <span><b>{q().task.title}</b> {asked(q())}</span>
            <span class="tl-actions">
              <Show when={q().kind === "overdue"} fallback={<>
                <button type="button" class="btn small" onClick={() => answer(q().task, (t) => setDue(t, endOfWeek(today()), "Due this week"))}>This week</button>
                <button type="button" class="btn small" onClick={() => answer(q().task, someday)}>Someday</button>
              </>}>
                <button type="button" class="btn small" onClick={() => answer(q().task, (t) => setDue(t, today(), "Due today"))}>Do today</button>
                <button type="button" class="btn small" onClick={() => answer(q().task, (t) => setDue(t, tomorrow(), "Due tomorrow"))}>Tomorrow</button>
              </Show>
              <button type="button" class="btn-quiet small" onClick={() => drop(q().task)}>Drop</button>
            </span>
          </div>
        )}</Show>
      </Tray>
    </div>
  );
}

// The bottom of Today: a question, what the last message turned into, and
// the write box. Messages go to the capture chat, so they land in today's
// note and the AI, when on, files them.
function Tray(props: { store: Store; nav: Nav; children: unknown }) {
  const store = useStore(props.store);
  const [text, setText] = createSignal("");
  const chat = () => (store(), props.store.captureChat);
  const last = () => chat().messages[chat().messages.length - 1];
  let input!: HTMLTextAreaElement;
  function send() {
    const value = text();
    if (!value.trim()) return;
    setText("");
    void props.store.captureChat.send(value);
    input.focus();
  }
  return (
    <div class="today-tray">
      {props.children as never}
      <Show when={last()}>{(m) => (
        <div class="tray-row filed" aria-live="polite">
          <span class="tray-said">“{m().text}”</span>
          <span class="tray-meta">
            <Show when={m().written}>
              <span>In today's note</span>
              <button type="button" class="link" onClick={() => props.store.captureChat.unjournal(m().id)}>Undo</button>
            </Show>
            <Show when={m().tasks}>{(n) => <span>{n() === 1 ? "Task added" : `${n()} tasks added`}</span>}</Show>
            <Show when={!m().run && !m().chip && !m().tasks && (!store().aiEnabled || store().offline)}>
              <button type="button" class="link" onClick={() => props.store.captureChat.toTask(m().id)}>Make it a task</button>
            </Show>
            <Show when={m().error}>{(error) => <span class="error">{error()}</span>}</Show>
          </span>
          <Show when={m().run}>{(run) => (
            <div class="tray-reply">
              <Show when={run().status === "running"}><span aria-label="Working">…</span></Show>
              <Show when={run().status === "failed"}><span class="error">{run().error || "The AI couldn't finish. Your words are in today's note."}</span></Show>
              <Answer store={props.store} nav={props.nav} route={() => "today"} run={run()} latest
                send={(value) => void props.store.captureChat.send(value, { chip: true })} other={() => input.focus()} brief />
            </div>
          )}</Show>
        </div>
      )}</Show>
      <form class="tray-write" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <textarea ref={input} rows={1} value={text()} placeholder="Write anything: tasks, plans, how the day went" aria-label="Write to today's note"
          onInput={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } }} />
        <button type="submit" class="icon-btn" aria-label="Send" disabled={!text().trim()}><ArrowUp size={16} /></button>
      </form>
    </div>
  );
}
