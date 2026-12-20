import { createMemo, createSignal, lazy, onCleanup, onMount, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { einkOn, onDisplayChange } from "../eink";
import { Button } from "~/ui/button";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { Task } from "../types";
import { attempt, finishTask, undoNote } from "../notify";
import { openJournalEntry } from "../journal_link";
import { PendingTasks, TaskChanges } from "./ai_inline";
import { autoplanSheet, resetMyDay } from "./autoplan";
import { createListSelection, SelectionSlot } from "../views/selection";
import { ProjectBar } from "./projects";
import { DraftNotice } from "./tasks";
import { VIEWS, SHOWS_DONE, isViewId, planMove, recentlyDone, TaskView, type ViewId, type Patch } from "../views/task_views";
import { EMPTY_FILTER, normalizeFilter, filterActive, filterCount, filterTasks, ownedTasks, tagNames, taskOwner, FilterBar, type TaskFilter, type TaskOwner } from "../views/task_filters";
import { isSnoozed } from "../views/task_meta";
import { Segmented } from "~/ui/segmented";
import { CalendarClock, ChevronDown, LayoutGrid, ListFilter, Plus, Repeat, RotateCcw, UserRound, Users } from "lucide-solid";
import { OverflowMenu } from "~/ui/overflow-menu";
import { ViewPicker } from "~/ui/view-picker";
import { EmptyState } from "~/ui/empty-state";
import { COMPACT_SCREEN_WIDTH, NARROW, atMost, useBox, useMedia, useTileSize } from "~/ui/responsive";

// Every task in one of the views. The chosen view is a workspace
// preference, so the web app opens the same one.
//
// The main Tasks tab filters with the workspace's global filter, saved as
// a preference. A screen with `scope: "local"` (a pane or another tab)
// keeps its own filter, reports it through `onFilter`, and leaves the
// global one alone. `compact` drops the heading and view switcher for panes.
export interface TaskViewsOptions {
  scope?: "global" | "local";
  title?: string;
  filter?: unknown;
  onFilter?: (filter: TaskFilter) => void;
  onView?: (view: ViewId) => void;
  compact?: boolean;
}

export interface TaskViewsApi {
  readonly filter: TaskFilter;
  readonly view: ViewId;
}

const SAVE_DELAY = 400;
const OWNERS = [["mine", "Mine"], ["everyone", "Everyone"]] as const;

export function TaskViews(props: { store: Store; nav: Nav; initial?: string | undefined; ref?: (api: TaskViewsApi) => void } & TaskViewsOptions) {
  const store = useStore(props.store);
  const scope = () => props.scope || "global";
  const [view, setView] = createSignal<ViewId>(isViewId(props.initial) ? props.initial : (isViewId(props.store.pref("task_view")) ? props.store.pref("task_view") as ViewId : "list"));
  const [anchor, setAnchor] = createSignal<string | null>(null);
  const [local, setLocal] = createSignal(normalizeFilter(props.filter));
  // The filter bar stays collapsed until asked for, even while a filter is
  // set; the toggle shows when one is.
  const [showFilter, setShowFilter] = createSignal(false);
  // The global filter as edited here until the preference catches up.
  const [unsaved, setUnsaved] = createSignal<TaskFilter | null>(null);
  const filter = createMemo(() => normalizeFilter(scope() === "global" ? unsaved() ?? store().preferences.task_filter : local()));

  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let waiting: TaskFilter | null = null;
  // The workspace and session the change was made in; a switch or sign-out
  // closes the screen after the store has moved on, and the change goes.
  let madeIn = props.store.generation;
  function sendGlobal() {
    clearTimeout(saveTimer);
    const next = waiting;
    waiting = null;
    if (next && madeIn === props.store.generation) attempt(async () => {
      await props.store.updatePreferences({ task_filter: next });
      if (unsaved() === next) setUnsaved(null);
    });
  }
  function saveGlobal(next: TaskFilter) {
    waiting = next;
    madeIn = props.store.generation;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(sendGlobal, SAVE_DELAY);
  }
  // Leaving the screen sends a change still waiting for its delay.
  onCleanup(sendGlobal);

  function setFilter(next: TaskFilter) {
    if (scope() === "global") {
      setUnsaved(next);
      saveGlobal(next);
    } else {
      setLocal(next);
      props.onFilter?.(next);
    }
  }

  function pick(id: ViewId) {
    setView(id);
    if (scope() === "global") {
      props.nav.replace(`tasks/${id}`);
      if (props.store.pref("task_view") !== id) attempt(() => props.store.updatePreferences({ task_view: id }));
    } else {
      props.onView?.(id);
    }
  }

  async function apply(task: Task, patch: Patch) {
    for (const step of planMove(task, patch)) {
      if (step[0] === "complete") await props.store.completeTask(task.id);
      else if (step[0] === "reopen") await props.store.reopenTask(task.id);
      else await props.store.updateTask(task.id, step[1]);
    }
  }

  // A drag between columns goes on the undo list: undo puts back the fields
  // the move changed, completing or reopening the task as its column says.
  async function move(task: Task, patch: Patch) {
    await apply(task, patch);
    const before = Object.fromEntries(Object.keys(patch).map((k) => [k, task[k as keyof Task] ?? null])) as Patch;
    const live = () => props.store.tasks.get(task.id) ?? task;
    undoNote(`Moved ${task.title}`, () => apply(live(), before), () => apply(live(), patch));
  }

  props.ref?.({ get filter() { return filter(); }, get view() { return view(); } });

  const allTasks = createMemo(() => [...store().tasks.values()]);
  const owner = () => taskOwner(store());
  const tasks = createMemo(() => ownedTasks(store(), allTasks()));
  const setOwner = (next: TaskOwner) => attempt(() => props.store.updatePreferences({ task_owner: next }));
  // The preview takes a moment to arrive; a second click would ask twice.
  const [planning, setPlanning] = createSignal(false);
  async function plan(run = () => autoplanSheet(props.store, undefined, undefined, filterActive(filter()) ? shown().map((t) => t.id) : undefined)) {
    setPlanning(true);
    try { await run(); } finally { setPlanning(false); }
  }
  const selection = createListSelection();
  // Snoozed tasks show only under the All filter until they wake.
  const [now, setNow] = createSignal(Date.now());
  const ticker = setInterval(() => setNow(Date.now()), 60_000);
  onCleanup(() => clearInterval(ticker));
  const awake = createMemo(() => (filter().status === "all" ? tasks() : tasks().filter((t) => t.status === "done" || !isSnoozed(t, now()))));
  const shown = createMemo(() => filterTasks(awake(), filter(), store().pref("timezone")));
  // The Open filter hides finished tasks, but a view with a Done group or
  // column still gets the latest ones, so a task finished there stays in sight.
  const drawn = createMemo(() => {
    if (filter().status !== "open" || !SHOWS_DONE.includes(view())) return shown();
    return [...shown(), ...recentlyDone(filterTasks(tasks(), { ...filter(), status: "done" }, store().pref("timezone")), 30)];
  });
  const projects = () => store().projectList;
  // The width of the pane holding the page, read again whenever the page
  // resizes; app.css keys the same narrow pane off the `pane` container.
  // A pane that narrow shows the list, except in the phone layout, where
  // the pane is the whole screen.
  let head: HTMLElement | undefined;
  const page = useBox(() => head?.parentElement ?? undefined);
  const phone = useMedia(NARROW);
  const narrow = createMemo(() => {
    if (phone() || !page().width) return false;
    const pane = Math.floor(head?.closest(".leaf-body")?.getBoundingClientRect().width ?? 0);
    return pane > 0 && pane <= COMPACT_SCREEN_WIDTH;
  });
  const shownView = () => (narrow() ? "list" : view());
  // In a compact tile Mine / Everyone moves into the More menu, so the
  // heading keeps its room.
  const headSize = useTileSize(() => head);
  const ownerInMenu = () => store().shared && atMost(headSize(), "compact");
  return (
    <>
      <Show when={!props.compact}>
        <header ref={head}>
          {/* A project's list is titled as its tab is (workspace.tsx tabName). */}
          <h1 class="repeats-bar">{props.title || (filter().project_id ? store().projects.get(String(filter().project_id))?.name : "") || "Lists"}</h1>
          <div class="actions">
            <Show when={store().shared && !ownerInMenu()}>
              <Segmented label="Whose tasks" class="task-owner" options={OWNERS} value={owner()} onChange={setOwner} />
            </Show>
            <Show when={!narrow()}><ViewPicker label="View" options={VIEWS} value={view()} onChange={pick} /></Show>
            <Button size="sm" variant="outline" class={filterActive(filter()) ? "filter-btn on" : "filter-btn"} aria-expanded={showFilter() ? "true" : "false"} title="Filters" aria-label={filterCount(filter()) ? `Filters, ${filterCount(filter())} set` : "Filters"} onClick={() => setShowFilter(!showFilter())}>
              <ListFilter size={14} aria-hidden="true" />
              <span class="label">Filter</span>
              <Show when={filterCount(filter())}><span class="badge" aria-hidden="true">{filterCount(filter())}</span></Show>
            </Button>
            <OverflowMenu actions={[
              { label: "Autoplan", icon: CalendarClock, collapse: "medium", title: store().offline ? "Needs a connection" : "Schedule unscheduled tasks into today's free time", disabled: store().offline || planning(), run: () => plan() },
              { label: "Reset my day", icon: RotateCcw, collapse: "full", ...(store().offline && { title: "Needs a connection" }), disabled: store().offline || planning(), run: () => plan(() => resetMyDay(props.store)) },
              { label: "Routines", icon: Repeat, collapse: "full", run: () => props.nav.open("routines") },
              { label: "Save as view", icon: LayoutGrid, collapse: "full", run: () => void import("../views/generic/screen").then((m) => m.newSavedView(props.store, props.nav, { source: { kind: "tasks" }, kind: view() === "kanban" ? "board" : view() === "calendar" ? "calendar" : "table", filter: { ...filter() } })) },
              { label: "Saved views", icon: LayoutGrid, collapse: "full", run: () => props.nav.open("view") },
              ...(ownerInMenu() ? [owner() === "mine"
                ? { label: "Show everyone's tasks", icon: Users, collapse: "full" as const, run: () => setOwner("everyone") }
                : { label: "Show only mine", icon: UserRound, collapse: "full" as const, run: () => setOwner("mine") }] : []),
              { label: "New task", icon: Plus, primary: true, run: () => props.nav.newTask({}) }
            ]} />
          </div>
        </header>
        <ProjectBar store={props.store} filter={filter()} onFilter={setFilter} openPage={props.nav.page} />
      </Show>
      <Show when={props.compact}>
        <button class={filterActive(filter()) ? "vfilter-toggle on" : "vfilter-toggle"} type="button" aria-expanded={showFilter() ? "true" : "false"} onClick={() => setShowFilter(!showFilter())}>
          <ListFilter size={13} />
          <span>{filterCount(filter()) ? `Filters · ${filterCount(filter())}` : "Filters"}</span>
          <ChevronDown size={13} class="chev" />
        </button>
      </Show>
      <Show when={showFilter()}>
        <FilterBar filter={filter()} projects={projects()} tags={tagNames(tasks()).filter((name) => !store().heldTags.has(name))} onChange={setFilter} />
      </Show>
      <PendingTasks store={props.store} bulkKey="tasks" where={(t) => !t.parent_id && filterTasks([t], filter(), store().pref("timezone")).length > 0} />
      <Show when={filterActive(filter()) && tasks().length > 0 && shown().length === 0}>
        <p class="empty no-match" role="status">
          Nothing matches these filters
          <Button variant="link" size="sm" class="h-auto p-0" onClick={() => setFilter({ ...EMPTY_FILTER })}>Clear filters</Button>
        </p>
      </Show>
      <Show when={owner() === "mine" && !filterActive(filter()) && tasks().length === 0 && allTasks().length > 0}>
        <p class="empty no-match" role="status">
          No tasks are yours or unassigned
          <Button variant="link" size="sm" class="h-auto p-0" onClick={() => setOwner("everyone")}>Show everyone's</Button>
        </p>
      </Show>
      <Show when={allTasks().length > 0} fallback={
        <EmptyState title="No tasks yet" action={<Button size="sm" variant="outline" onClick={() => props.nav.newTask({})}>New task</Button>}>
          Tasks you add here, or write as <code>- [ ]</code> in a note, show up in this list.
        </EmptyState>
      }>
      <TaskView
        ref={selection.attach}
        view={shownView()}
        tasks={drawn()}
        filtered={filterActive(filter())}
        project={filter().project_id ? String(filter().project_id) : undefined}
        today={store().today?.date}
        timezone={store().pref("timezone")}
        anchor={anchor()}
        projects={projects()}
        weekStart={store().pref("week_start")}
        timeFormat={store().timeFormat}
        tagColors={store().tagColors}
        onOpen={(task) => props.nav.task(task.id)}
        onToggle={(task) => (task.status === "done" ? attempt(() => props.store.reopenTask(task.id)) : finishTask(props.store, task.id))}
        onMove={(task, patch) => attempt(() => move(task, patch))}
        onReorder={(_task, ids) => attempt(() => props.store.reorderTasks(ids))}
        onAdd={(patch) => props.nav.newTask(patch)}
        onNavigate={setAnchor}
        cardExtra={(task) => <TaskChanges store={props.store} task={task} />}
        cardNotice={(task) => <DraftNotice store={props.store} id={task.id} />}
        pageTitle={(id) => store().pages.get(id)?.title}
        onSource={(task) => openJournalEntry((route) => props.nav.go(route), task.page_id!, task.source_anchor)}
      />
      <SelectionSlot list={selection} store={props.store} />
      </Show>
    </>
  );
}

const ScrollPageBar = lazy(() => import("./note_gallery").then((m) => ({ default: m.ScrollPageBar })));

// On an e-ink display the Lists screen turns a page at a time. The bar sits
// below the scrolling pane, not in it, so it stays in place.
function ListPageBar() {
  let marker!: HTMLSpanElement;
  const [eink, setEink] = createSignal(einkOn());
  onCleanup(onDisplayChange(() => setEink(einkOn())));
  const [pane, setPane] = createSignal<HTMLElement | null>(null);
  // The screen is drawn before the shell puts it in the pane.
  onMount(() => { const frame = requestAnimationFrame(() => setPane(marker.closest<HTMLElement>(".main"))); onCleanup(() => cancelAnimationFrame(frame)); });
  return (
    <>
      <span ref={marker} hidden />
      <Show when={eink() && pane()?.parentElement}>{(body) => <Portal mount={body()}><ScrollPageBar scroller={pane()!} /></Portal>}</Show>
    </>
  );
}

// For the shell and the panes still built from the old screen contract.
export function viewsScreen(store: Store, nav: Nav, initial?: string, options: TaskViewsOptions = {}) {
  let api: TaskViewsApi = { filter: normalizeFilter(options.filter), view: "list" };
  const screen = mountScreen(() => (
    <>
      <TaskViews store={store} nav={nav} initial={initial} ref={(a) => { api = a; }} {...options} />
      <Show when={!options.compact}><ListPageBar /></Show>
    </>
  ), options.compact ? "compact-views" : "page wide lists-page");
  return { ...screen, get filter() { return api.filter; }, get view() { return api.view; } };
}
