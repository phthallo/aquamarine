import { NothingMatches } from "~/ui/empty-state";
import { createMemo, createSignal, For, Show, type JSX } from "solid-js";
import { lazy } from "../lazy";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { Task } from "../types";
import { addDays } from "../calendar";
import { finishTask } from "../notify";
import { draggable } from "../dnd";
import { fmtDayMonth, fmtWeekday } from "../format";
import { todayOf } from "../needs";
import { DraftNotice } from "./tasks";
import { byDue } from "./task_row";
import { filterActive, filterClock, filterCount, filterTasks, normalizeFilter, onlyProject, ownedTasks, tagNames, taskOwner, withUnread, type TaskFilter, type TaskOwner } from "../views/task_filters";
import { FilterBar } from "../views/filter_bar";
import { taskDay } from "../views/task_day";
import { isViewId } from "../views/task_views";
import { WidgetBody, WidgetEmpty, WidgetHeading } from "~/ui/widget";
import { Chip } from "~/ui/chip";
import { CheckButton } from "~/ui/check-button";
import { isClosed } from "../task_status";
import { atLeast, useBox, type TileSize } from "~/ui/responsive";
import { fitsMonthOfCards } from "./month_fit";
import { OpenButton, WidgetMenu, type WidgetProps } from "./widgets";
import "../styles/task_list_widget.css";
import { SourceLine, SourceOpen } from "~/ui/source-line";

const TaskViews = lazy(() => import("./views").then((m) => ({ default: m.TaskViews })));
const TaskViewsMenuItems = lazy(() => import("./views").then((m) => ({ default: m.TaskViewsMenuItems })));

// The least tile a Lists view fits: Planner's eight columns need a full one,
// the other boards with more than four and the month a medium one. The rest
// fit any tile (styles/application.css, `board`).
const LEAST_TILE: Record<string, TileSize> = { planner: "full", grid: "medium", skyline: "medium", workload: "medium", calendar: "medium" };

// The widget's settings: the format, its filter and, in a shared workspace,
// whose tasks. Kept in the widget's config, so each Task list keeps its own
// and the Lists screen's stay as they are.
export function TasksWidget(props: WidgetProps) {
  const store = useStore(props.store);
  const config = props.config;
  // Simple is the widget's own format: open top-level tasks by day, each a
  // check button, its title and its date. The rest are the Lists views.
  const [format, setFormat] = createSignal<string>(config.detailed ? (isViewId(config.view) ? config.view : "list") : "simple");
  const [filter, setFilter] = createSignal<unknown>(config.filter);
  const [owner, setOwner] = createSignal<TaskOwner | undefined>(config.owner);
  const [filterOpen, setFilterOpen] = createSignal(false);
  // A tile too small for the format picked shows the list; the format stays
  // saved for when the tile grows.
  const [root, setRoot] = createSignal<HTMLDivElement>();
  const box = useBox(root);
  const shownFormat = () => {
    const least = LEAST_TILE[format()];
    const fits = (!least || atLeast(props.size(), least)) && (format() !== "calendar" || fitsMonthOfCards(box()));
    return fits ? format() : "list";
  };
  const pickFormat = (next: string) => {
    setFormat(next);
    if (next === "simple") delete config.detailed;
    else { config.detailed = true; config.view = next; }
    props.tools.save();
  };
  const changeFilter = (next: TaskFilter) => { config.filter = withUnread(config.filter, next); setFilter(config.filter); props.tools.save(); };
  const text = () => normalizeFilter(filter()).text.trim();
  const pickOwner = (next: TaskOwner) => { setOwner(next); config.owner = next; props.tools.save(); };
  return (
    <WidgetBody ref={setRoot} class="tasks">
      <WidgetMenu head={props.head}>
        <TaskViewsMenuItems view={format()} shown={shownFormat()} onView={pickFormat} extra={[["simple", "Simple"]]}
          filterOpen={filterOpen()} onFilterOpen={setFilterOpen} filterCount={filterCount(filter())}
          shared={store().shared} owner={owner() ?? taskOwner(store())} onOwner={pickOwner} />
      </WidgetMenu>
      <OpenButton head={props.head} label="Open list" onOpen={() => props.nav.open("tasks/list", filter() ? { filter: filter() } : {})} />
      <Show when={text()}>
        <div class="filter-text">
          <Chip size="md" pressed={filterOpen()} title={text()} aria-label={`Filters, ${text()}`} aria-expanded={filterOpen() ? "true" : "false"} onClick={() => setFilterOpen(!filterOpen())}><span class="name">{text()}</span></Chip>
        </div>
      </Show>
      <Show when={format() !== "simple"} fallback={
        <>
          <Show when={filterOpen()}>
            <FilterBar store={props.store} filter={filter()} tags={tagNames(store().openTasks as Task[]).filter((name) => !store().heldTags.has(name))} onChange={changeFilter} />
          </Show>
          <SimpleTasks store={props.store} nav={props.nav} filter={filter()} owner={owner()} grouped={props.size() === "full"} />
        </>
      }>
        <div class="compact-views">
          <TaskViews
            store={props.store}
            nav={props.nav}
            view={shownFormat()}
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
  const today = () => todayOf(store());
  const rows = createMemo(() => {
    const tz = store().pref("timezone");
    const open = (store().tasks.values() as unknown as Task[]);
    return filterTasks(ownedTasks(store(), [...open].filter((t) => !isClosed(t) && !t.parent_id), props.owner), props.filter, filterClock(store()))
      .map((t) => ({ task: t, day: taskDay(t, tz) }))
      .sort((a, b) => (a.day || "9999").localeCompare(b.day || "9999") || byDue(a.task, b.task));
  });
  const parts = (ymd: string) => {
    const [y, m, d] = ymd.split("-").map(Number);
    const date = new Date(y, m - 1, d);
    const sameMonth = ymd.slice(0, 7) === today().slice(0, 7);
    return { weekday: fmtWeekday(date), day: sameMonth ? `${d}` : fmtDayMonth(date) };
  };
  const label = (ymd: string | null) => {
    if (!ymd) return "";
    const p = parts(ymd);
    return `${p.weekday} ${p.day}`;
  };
  // A narrow pane hides the weekday (widgets.css), so the title keeps the room.
  const dateCell = (ymd: string | null) => {
    if (!ymd) return "";
    const p = parts(ymd);
    return <><span class="weekday">{p.weekday} </span>{p.day}</>;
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
  const Row = (p: { row: ReturnType<typeof rows>[number]; when: JSX.Element }) => (
    <div class="task" tabIndex={-1} data-task-id={p.row.task.id} onClick={() => props.nav.task(p.row.task.id)} {...draggable({ type: "task", task_id: p.row.task.id }, p.row.task.title)}>
      <CheckButton done={false} label={p.row.task.title} onCheck={(e) => toggle(e, p.row.task)} />
      <div class="body"><button type="button" class="title open-task">{p.row.task.title}</button><SourceLine store={props.store} source={p.row.task.source} /><DraftNotice store={props.store} id={p.row.task.id} /></div>
      <div class="row-end"><span class="when" classList={{ overdue: !!p.row.day && p.row.day < today() }}>{p.when}</span><SourceOpen store={props.store} source={p.row.task.source} /></div>
    </div>
  );
  const time = (t: Task) => (t.scheduled_at && t.scheduled_at.length > 10 ? store().clock(t.scheduled_at) : "");
  return (
    <Show when={rows().length} fallback={<Show when={filterActive(props.filter) && !onlyProject(props.filter)} fallback={<WidgetEmpty text="No open tasks" />}><NothingMatches words={normalizeFilter(props.filter).text} filters={filterActive({ ...normalizeFilter(props.filter), text: "" })} /></Show>}>
      <div class="simple-tasks" classList={{ grouped: props.grouped }}>
        <Show when={props.grouped} fallback={<><WidgetHeading>Tasks <span class="count">{rows().length}</span></WidgetHeading><For each={rows()}>{(r) => <Row row={r} when={dateCell(r.day)} />}</For></>}>
          <For each={groups()}>{(g) => (
            <section>
              <WidgetHeading>{g.name} <span class="count">{g.rows.length}</span></WidgetHeading>
              <For each={g.rows}>{(r) => <Row row={r} when={g.name === "Overdue" ? dateCell(r.day) : time(r.task)} />}</For>
            </section>
          )}</For>
        </Show>
      </div>
    </Show>
  );
}
