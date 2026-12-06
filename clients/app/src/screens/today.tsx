import { createMemo, createSignal, For, Show, onCleanup, onMount, type Component, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { ArrowLeft, ArrowRight, CalendarClock, ChartColumn, Check, GripVertical, LayoutGrid, ListOrdered, Maximize2, Minimize2, Pencil, Plus, RotateCcw, X } from "lucide-solid";
import { mountScreen, useNow, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { CalendarEvent, Task, Today as Day } from "../types";
import { fmtDate, fmtDoneAround, fmtMinutes, fmtSecondsShort, isoDate, parseTime } from "../format";
import { PendingTasks, pendingTasks } from "./ai_inline";
import { TaskRow } from "./tasks";
import { autoplanSheet } from "./autoplan";
import { eventEditor } from "./calendar";
import { openRecord } from "./open_reference";
import { draggable, dropTarget, type Payload } from "../dnd";
import { WIDGETS, widgetByKind, widgetTitle, pickRecord, type WidgetProps } from "./widgets";
import { taskDay } from "../views/task_views";
import { dayOf } from "../zone";
import { observeTile, type TileSize } from "~/ui/responsive";
import { OverflowMenu, type Action } from "~/ui/overflow-menu";
import { Progress } from "~/ui/progress";
import { IconButton } from "~/ui/icon-button";
import { Button } from "~/ui/button";
import { EmptyState } from "~/ui/empty-state";
import { RoutineIcon } from "./routines";
import {
  TODAY_CARDS, EXCLUDED_WIDGETS, addCard, defaultDashboard, moveCard, normalizeDashboard, removeCard, toggleWide, withWeekCard,
  type Card, type Dashboard
} from "../today_dashboard";
import { attempt, undoNote } from "../notify";
import { glideTo } from "~/lib/glide";
import { confirm } from "./confirm";
import { LoadState } from "./load_state";
import { TimelineScreen } from "./today_timeline";
import { ZoneNotice } from "./zone_notice";

const VIEW_KEY = "today:view";

export function Section(props: { title: string; count?: number; children: JSX.Element }) {
  return (
    <div class="section">
      <h2>{props.title}<Show when={props.count}><span class="count">{props.count}</span></Show></h2>
      {props.children}
    </div>
  );
}

interface CardProps {
  store: Store;
  nav: Nav;
  day: Day;
}

const ADDABLE: { kind: string; name: string; needs?: "page" | "task" | "routine" }[] = [
  ...TODAY_CARDS.map((c) => ({ kind: c.kind, name: c.name })),
  ...WIDGETS.filter((w) => !EXCLUDED_WIDGETS.has(w.kind) && !TODAY_CARDS.some((c) => c.kind === w.kind)).map((w) => ({ kind: w.kind, name: w.name, needs: w.needs }))
];

function cardName(store: Store, card: Card) {
  return TODAY_CARDS.find((c) => c.kind === card.kind)?.name || widgetTitle(store, card);
}

export function Today(props: { store: Store; nav: Nav }) {
  const store = useStore(props.store);
  const day = () => store().today;
  const date = () => { const d = day()?.date; return d ? new Date(`${d}T00:00:00`) : new Date(); };
  // Compared by content: the store changes on every write, and a new list
  // would remount every card.
  const dashboard = createMemo(() => normalizeDashboard(store().preferences.today_dashboard), undefined, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const [editing, setEditing] = createSignal(false);
  const [adding, setAdding] = createSignal(false);
  // The preview takes a moment to arrive; a second click would ask twice.
  const [planning, setPlanning] = createSignal(false);
  async function plan() {
    setPlanning(true);
    try { await autoplanSheet(props.store, day()?.date); } finally { setPlanning(false); }
  }

  const update = (f: (d: Dashboard) => Dashboard) => attempt(() => props.store.updatePreferences({ today_dashboard: f(dashboard()) }));
  async function reset() {
    if (await confirm("Reset Today to the default cards?", { action: "Reset", danger: true })) update(defaultDashboard);
  }

  let board: HTMLDivElement | undefined;
  async function showWeek() {
    if (!dashboard().cards.some((c) => c.kind === "week")) await attempt(() => update(withWeekCard));
    queueMicrotask(() => { const card = board?.querySelector(".card.kind-week"); if (card) glideTo(card); });
  }

  async function add(kind: string, needs?: "page" | "task" | "routine") {
    const picked = needs ? await pickRecord(props.store, needs) : {};
    if (!picked) return;
    update((d) => addCard(d, { kind, ...picked }));
    setAdding(false);
  }

  // Kept per device: the server accepts only known preference keys.
  const [view, setView] = createSignal<"cards" | "timeline">(localStorage.getItem(VIEW_KEY) === "cards" ? "cards" : "timeline");
  const switchView = (to: "cards" | "timeline") => { localStorage.setItem(VIEW_KEY, to); setView(to); setEditing(false); setAdding(false); };

  // Switched rarely, so it waits in the "More" menu instead of beside the heading.
  const viewAction = (): Action => view() === "cards"
    ? { label: "Show as timeline", icon: ListOrdered, collapse: "full", run: () => switchView("timeline") }
    : { label: "Show as cards", icon: LayoutGrid, collapse: "full", run: () => switchView("cards") };

  return (
    <Show when={view() === "cards"} fallback={
      <TimelineScreen store={props.store} nav={props.nav} actions={(_, isToday) => [
        // Autoplan fills today's free time; other days have none to fill from here.
        ...(isToday ? [{ label: "Autoplan", icon: CalendarClock, collapse: "medium" as const, title: store().offline ? "Autoplan needs the server" : "Schedule unscheduled tasks into today's free time", disabled: store().offline || planning(), run: plan }] : []),
        viewAction()
      ]} />
    }>
      <header>
        <h1>Today</h1><span class="sub">{fmtDate(date())}</span>
        <div class="actions">
          <OverflowMenu actions={editing() ? [
            { label: "Reset", icon: RotateCcw, run: reset },
            { label: "Add card", icon: Plus, collapse: "never", expanded: adding(), run: () => setAdding(!adding()) },
            { label: "Done", icon: Check, primary: true, run: () => { setEditing(false); setAdding(false); } }
          ] : [
            viewAction(),
            { label: "This week", icon: ChartColumn, run: showWeek },
            { label: "Autoplan", icon: CalendarClock, collapse: "medium", title: store().offline ? "Autoplan needs the server" : "Schedule unscheduled tasks into today's free time", disabled: store().offline || planning(), run: plan },
            { label: "Edit", icon: Pencil, collapse: "never", title: "Add, remove, move and resize cards", disabled: !store().me, run: () => setEditing(true) }
          ]} />
        </div>
      </header>
      <ZoneNotice store={props.store} />
      <Show when={adding()}>
        <div class="card-picker" role="group" aria-label="Add card">
          <For each={ADDABLE}>{(k) => <Button size="sm" variant="outline" onClick={() => add(k.kind, k.needs)}>{k.name}</Button>}</For>
        </div>
      </Show>
      <Show when={day()} fallback={<LoadState error={store().error} retry={() => props.store.refresh()} />}>
        {(d) => (
          <div class="dashboard" ref={board} classList={{ editing: editing() }}>
            <For each={dashboard().cards} fallback={
              <EmptyState title="No cards" action={<Button size="sm" disabled={!store().me} onClick={() => { setEditing(true); setAdding(true); }}>Add card</Button>} />
            }>{(card, i) => (
              <DashboardCard
                store={props.store} nav={props.nav} day={d()} card={card} index={i()} count={dashboard().cards.length} editing={editing()}
                onMove={(from, to) => update((x) => moveCard(x, from, to))}
                onRemove={() => {
                  const at = i();
                  // Undo puts back only this card, so edits made since are kept.
                  update((x) => removeCard(x, at)).then((ok) => { if (ok) undoNote("Card removed", () => update((x) => ({ cards: [...x.cards.slice(0, at), card, ...x.cards.slice(at)] }))); });
                }}
                onWide={() => update((x) => toggleWide(x, i()))}
                onSave={() => update((x) => x)}
              />
            )}</For>
          </div>
        )}
      </Show>
    </Show>
  );
}

function DashboardCard(props: CardProps & {
  card: Card; index: number; count: number; editing: boolean;
  onMove(from: number, to: number): void; onRemove(): void; onWide(): void; onSave(): void;
}) {
  const store = useStore(props.store);
  const [drop, setDrop] = createSignal<"before" | "after" | null>(null);
  const own = () => OWN[props.card.kind];
  const def = () => widgetByKind(props.card.kind);
  let el!: HTMLElement;
  // Before or after this card, split on its middle along the row for a
  // half-width card and down the card for a full-width one.
  const side = (e: MouseEvent) => {
    const r = el.getBoundingClientRect();
    return (props.card.wide ? e.clientY < r.top + r.height / 2 : e.clientX < r.left + r.width / 2) ? "before" : "after";
  };
  const [size, setSize] = createSignal<TileSize>("full");
  const [head, setHead] = createSignal<HTMLElement>();
  onMount(() => {
    onCleanup(observeTile(el, setSize));
    onCleanup(dropTarget(el, {
      accepts: (p: Payload) => props.editing && p.type === "card" && p.index !== props.index,
      over: (_p, e) => setDrop(side(e)),
      leave: () => setDrop(null),
      drop: (p, e) => { if (p.type === "card") props.onMove(p.index, side(e) === "before" ? props.index : props.index + 1); }
    }));
  });

  const widgetProps = (): WidgetProps => ({
    store: props.store, nav: props.nav, config: props.card,
    view: () => ({ route: "today", pageId: null }),
    tools: { save: props.onSave },
    size,
    head
  });

  return (
    <section ref={el} class={`card kind-${props.card.kind}`} classList={{ wide: !!props.card.wide, "drop-before": drop() === "before", "drop-after": drop() === "after" }}>
      <header>
        <Show when={props.editing}>
          <IconButton class="handle" label="Drag to move" {...draggable(() => ({ type: "card", index: props.index }), () => cardName(store(), props.card))}><GripVertical size={14} /></IconButton>
        </Show>
        <h2>{cardName(store(), props.card)}</h2>
        <div class="leaf-tools" ref={setHead} />
        <Show when={props.editing}>
          <div class="card-tools">
            <IconButton label="Move earlier" disabled={props.index === 0} onClick={() => props.onMove(props.index, props.index - 1)}><ArrowLeft size={14} /></IconButton>
            <IconButton label="Move later" disabled={props.index === props.count - 1} onClick={() => props.onMove(props.index, props.index + 2)}><ArrowRight size={14} /></IconButton>
            <IconButton label={props.card.wide ? "Half width" : "Full width"} onClick={() => props.onWide()}>{props.card.wide ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</IconButton>
            <IconButton label="Remove card" onClick={() => props.onRemove()}><X size={14} /></IconButton>
          </div>
        </Show>
      </header>
      <div class="card-body">
        <Show when={own()} fallback={
          <Show when={def()} fallback={<EmptyState size="line" title="Unknown card" />}>{(w) => <Dynamic component={w().component} {...widgetProps()} />}</Show>
        }>{(c) => <Dynamic component={c()} store={props.store} nav={props.nav} day={props.day} />}</Show>
      </div>
    </section>
  );
}

// Counts read from the store's tasks so a completed task moves the summary
// at once, without waiting for the next day fetch.
function SummaryCard(props: CardProps) {
  const store = useStore(props.store);
  const stats = createMemo(() => {
    const s = store();
    const tz = s.pref("timezone") || undefined;
    const today = props.day.date;
    let done = 0, left = 0, overdue = 0, planned = 0;
    for (const t of s.tasks.values() as Iterable<Task>) {
      if (t.parent_id) continue;
      const on = taskDay(t, tz);
      if (t.status === "done") {
        if (t.completed_at && dayOf(new Date(t.completed_at), tz) === today) done++;
        continue;
      }
      if (on === today) {
        left++;
        if (t.scheduled_at) planned += t.duration_minutes || Number(s.pref("default_task_minutes")) || 30;
      } else if (on && on < today) overdue++;
    }
    return { done, left, overdue, planned, inbox: s.inbox.length };
  });
  const total = () => stats().done + stats().left;
  const percent = () => (total() ? Math.round((stats().done / total()) * 100) : 0);
  return (
    <div class="summary">
      <div class="progress-line">
        <span class="big">{stats().done}<span class="of"> of {total()} done</span></span>
        <span class="muted">{total() ? `${percent()}%` : "Nothing due today"}</span>
      </div>
      <Progress label="Tasks done today" value={stats().done} max={total()} />
      <div class="counts">
        <Stat n={stats().left} label="Left today" onClick={() => props.nav.open("tasks/list", { filter: { from: props.day.date, to: props.day.date } })} />
        <Stat n={stats().overdue} label="Overdue" warn onClick={() => props.nav.open("tasks/list", { filter: { to: dayBefore(props.day.date) } })} />
        <Stat n={stats().inbox} label="Unscheduled" onClick={() => props.nav.open("tasks/list", { filter: { status: "inbox" } })} />
        <Stat n={fmtMinutes(stats().planned) || "0 min"} label="Planned" />
      </div>
    </div>
  );
}

function Stat(props: { n: number | string; label: string; warn?: boolean; onClick?: () => void }) {
  return (
    <button class="count" classList={{ warn: props.warn && props.n !== 0 }} disabled={!props.onClick} onClick={() => props.onClick?.()}>
      <b>{props.n}</b>{props.label}
    </button>
  );
}

function dayBefore(ymd: string) {
  const d = new Date(`${ymd}T00:00:00`);
  d.setDate(d.getDate() - 1);
  return isoDate(d);
}

function NextCard(props: CardProps) {
  const store = useStore(props.store);
  return (
    <Show when={props.day.next_task} fallback={<EmptyState size="line" title="Nothing left for today" />}>
      {(next) => (
        <div class="next-up" tabIndex={-1} data-task-id={next().id} onClick={() => props.nav.task(next().id)} {...draggable(() => ({ type: "task", task_id: next().id }), () => next().title)}>
          <button type="button" class="title open-task">{next().title}</button>
          <Show when={next().scheduled_at}><span class="muted" style={{ "margin-left": "auto" }}>{store().clock(next().scheduled_at)}</span></Show>
        </div>
      )}
    </Show>
  );
}

function ScheduleCard(props: CardProps) {
  const store = useStore(props.store);
  // As the calendar does: an extension's event opens its record.
  function openEvent(e: CalendarEvent) {
    if (e.extension_id && e.record_id) openRecord(props.store, props.nav, e.extension_id, e.record_id);
    else eventEditor(props.store, { event: e }).then((changed) => { if (changed) props.store.refresh(); });
  }
  // Events and scheduled tasks in one list, in time order.
  const timeline = () => {
    const d = props.day;
    const items: { at: string; row: JSX.Element }[] = [
      ...(d.events || []).map((e) => ({ at: e.starts_at || "", row: <EventRow event={e} clock={(at) => store().clock(at)} onOpen={() => openEvent(e)} /> })),
      ...(d.scheduled || []).map((t: Task) => ({ at: t.scheduled_at || "", row: <TaskRow store={props.store} task={t} showTime /> }))
    ];
    return items.sort((a, b) => a.at.localeCompare(b.at));
  };
  const scheduledToday = (t: Task) => { const at = parseTime(t.scheduled_at); return !!at && isoDate(at) === props.day.date && !t.parent_id; };
  return (
    <>
      <PendingTasks store={props.store} bulkKey="today:schedule" where={scheduledToday} showTime />
      <For each={timeline()} fallback={<Show when={!pendingTasks(store(), scheduledToday).length}><EmptyState size="line" title="Nothing scheduled" /></Show>}>{(x) => x.row}</For>
    </>
  );
}

function DueCard(props: CardProps) {
  const store = useStore(props.store);
  const dueToday = (t: Task) => t.due_on === props.day.date && !t.scheduled_at && !t.parent_id;
  return (
    <>
      <PendingTasks store={props.store} bulkKey="today:due" where={dueToday} />
      <For each={props.day.due} fallback={<Show when={!pendingTasks(store(), dueToday).length}><EmptyState size="line" title="Nothing due" /></Show>}>{(t) => <TaskRow store={props.store} task={t} />}</For>
    </>
  );
}

function OverdueCard(props: CardProps) {
  return <For each={props.day.overdue} fallback={<EmptyState size="line" title="Nothing overdue" />}>{(t) => <TaskRow store={props.store} task={t} showDue />}</For>;
}

function RoutinesCard(props: CardProps) {
  const store = useStore(props.store);
  const now = useNow();
  // A finish time from now only makes sense on today's date.
  const when = (seconds?: number) => {
    if (!seconds) return "";
    const length = fmtSecondsShort(seconds);
    return props.day.date === isoDate(new Date(now())) ? `${length} · ${fmtDoneAround(seconds, now(), store().timeFormat, store().timezone)}` : length;
  };
  return (
    <For each={props.day.routines} fallback={<EmptyState size="line" title="No routines today" />}>{(r) => (
      <button class="routine-pill" onClick={() => props.nav.routine(r.id)} {...draggable({ type: "routine", routine_id: r.id }, r.name)}>
        <span class="icon"><RoutineIcon icon={r.icon} /></span>
        <span>{r.name}</span>
        <span class="when">{when(r.predicted_seconds)}</span>
      </button>
    )}</For>
  );
}

const OWN: Record<string, Component<CardProps>> = {
  summary: SummaryCard, next: NextCard, schedule: ScheduleCard, due: DueCard, overdue: OverdueCard, routines: RoutinesCard
};

function EventRow(props: { event: CalendarEvent; clock: (at: string) => string; onOpen: () => void }) {
  return (
    <button type="button" class="event" onClick={props.onOpen}>
      <span class="time">{props.event.all_day ? "All day" : props.clock(props.event.starts_at)}</span>
      <span class="bar" />
      <span>{props.event.title || "Untitled"}</span>
      <Show when={props.event.location}><span class="muted"> · {props.event.location}</span></Show>
    </button>
  );
}

export function todayScreen(store: Store, nav: Nav) {
  return mountScreen(() => <Today store={store} nav={nav} />);
}
