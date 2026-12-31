import { kept } from "../kept";
import { createEffect, createMemo, createSignal, createUniqueId, lazy, onCleanup, onMount, For, Show, untrack, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { einkOn, onDisplayChange } from "../eink";
import { Button } from "~/ui/button";
import { mountScreen, useNow, useStore } from "../solid";
import { searchKey } from "../keys";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { AiAction, Task } from "../types";
import { attempt, finishTask, saveWithUndo } from "../notify";
import { claimOf, givenOf, silentSince, watchClaims } from "../claims";
import { plainText } from "../markdown";
import { waitsOnTask } from "../needs";
import { WhoPicture } from "~/ui/who";
import { openJournalEntry } from "../journal_link";
import { pendingTask } from "../ai_session";
import { PendingTaskRow, PendingTasks, pendingTasks, TaskChanges } from "./ai_inline";
import { autoplanSheet, resetMyDay } from "./autoplan";
import { createListSelection, SelectionSlot } from "../views/selection";
import { archivedProjects, projectTabs } from "./projects";
import { savedView, savedViews } from "../views/generic/saved";
import { OpenView, openFromTab, stayHere, viewPanel, ViewTabs, type Pick, type RowSlot } from "../views/generic/view_tabs";
import { DraftNotice } from "./tasks";
import { BOX_VIEWS, VIEWS, SHOWS_DONE, isViewId, applyMove, recentlyDone, TaskView, type ViewId, type Patch } from "../views/task_views";
import { EMPTY_FILTER, normalizeFilter, filterActive, filterClock, filterCount, filterTasks, onlyProject, ownedTasks, tagNames, taskOwner, typedText, keepTypedText, FilterBar, inProject, withUnread, type TaskFilter, type TaskOwner } from "../views/task_filters";
import { isClosed } from "../task_status";
import { Segmented } from "~/ui/segmented";
import { Archive, CalendarClock, ChevronDown, Download, FolderPlus, LayoutGrid, List, ListFilter, MessageSquare, Plus, Repeat, RotateCcw, SlidersHorizontal, UserRound, Users } from "lucide-solid";
import { DropdownMenuCheckboxItem, DropdownMenuGroup, DropdownMenuGroupLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator } from "~/ui/dropdown-menu";
import { OverflowMenu } from "~/ui/overflow-menu";
import { ViewPicker } from "~/ui/view-picker";
import { FilterButton } from "~/ui/filter-button";
import { EmptyState, NothingMatches } from "~/ui/empty-state";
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
  // The view a pane's settings menu picked, in place of the screen's own.
  view?: string;
  compact?: boolean;
  // A pane's own Mine / Everyone, in place of the member preference.
  owner?: TaskOwner | undefined;
  onOwner?: (owner: TaskOwner) => void;
  // The saved view that is open, by id. A pane keeps its own and hears of
  // each change through `onSaved`; elsewhere the address holds it.
  saved?: string | undefined;
  onSaved?: (id: string | null) => void;
  // The board in a project's channel: the project is the screen's own, not a
  // filter to clear.
  own?: boolean;
  opened?: string | undefined;
  // Given by a pane whose settings menu opens the filters: the bar shows
  // while true, and the compact Filters toggle is left out.
  showFilter?: boolean;
}

export interface TaskViewsApi {
  readonly filter: TaskFilter;
  readonly view: ViewId;
  // Whether this screen can go to `route` as it stands.
  show(route: string): boolean;
  // The search field, with the filter bar opened to show it.
  search(): HTMLInputElement | undefined;
}

// A move between columns completes or reopens the task as its column says,
// and so does undoing it.
export const moveWithUndo = (store: Store, task: Task, patch: Patch) =>
  saveWithUndo(store, task, patch, (fields) => applyMove(store, store.tasks.get(store.serverId(task.id)) ?? task, fields), `Moved ${task.title}`);

// The agent that has a task, under what it waits for the member to do or else what
// it last reported, or whom the task was given to.
function ClaimLine(props: { store: Store; task: Task }) {
  const now = useNow();
  const store = useStore(props.store);
  return (
    <Show when={waitsOnTask(store(), props.task.id)} fallback={<Show when={claimOf(props.task.id)} fallback={<GivenLine store={props.store} task={props.task.id} />}>{(claim) => {
      const said = () => silentSince(claim(), props.store, now()) ?? (claim().report ?? "").split("\n").filter((l) => !/^\s*(\||```)/.test(l)).map(plainText).filter(Boolean).join(" ");
      return (
        <div class="claim">
          <Show when={said()}>{(text) => <p>{text()}</p>}</Show>
          <span class="claim-agent"><WhoPicture name={claim().agent} agent size="sm" /><span>{claim().agent}</span></span>
        </div>
      );
    }}</Show>}>{(waits) => (
      <div class="claim">
        <p class="claim-waits">{waits().text}</p>
        <span class="claim-agent"><WhoPicture name={waits().agent} agent size="sm" /><span>{waits().agent}</span></span>
      </div>
    )}</Show>
  );
}

export function GivenLine(props: { store: Store; task: string }) {
  const store = useStore(props.store);
  return (
    <Show when={givenOf(props.task, store())}>{(given) => (
      <div class="claim"><span class="claim-agent"><WhoPicture name={given().agent} agent size="sm" /><span>{given().text}</span></span></div>
    )}</Show>
  );
}

const SAVE_DELAY = 400;
const OWNERS = [["mine", "Mine"], ["everyone", "Everyone"]] as const;

export function TaskViews(props: { store: Store; nav: Nav; initial?: string | undefined; ref?: (api: TaskViewsApi) => void } & TaskViewsOptions) {
  const store = useStore(props.store);
  const scope = () => props.scope || "global";
  const [picked, setView] = createSignal<ViewId>(isViewId(props.initial) ? props.initial : (isViewId(props.store.pref("task_view")) ? props.store.pref("task_view") as ViewId : "list"));
  // A pane's settings menu picks the view from outside.
  const view = () => (isViewId(props.view) ? props.view : picked());
  const [anchor, setAnchor] = createSignal<string | null>(null);
  const [local, setLocal] = createSignal(props.filter);
  // The global filter as edited here until the preference catches up.
  const [unsaved, setUnsaved] = createSignal<TaskFilter | null>(null);
  const [text, setText] = createSignal(typedText(props.store));
  const saved = () => ({ ...normalizeFilter(unsaved() ?? store().preferences.task_filter), text: "" });
  const chosen = createMemo(() => (scope() === "global" ? { ...saved(), text: text() } : normalizeFilter(local())));
  // A project made on this device gets another id once the server has it.
  const adopted = createMemo(() => { const f = chosen(), project_id = store().serverId(f.project_id); return project_id === f.project_id ? f : { ...f, project_id }; });
  createEffect(() => { if (adopted() !== chosen()) untrack(() => setFilter(adopted())); });
  // Another project may have been merged into: the filter then shows that one and keeps its own.
  const filter = createMemo(() => {
    const own = adopted(), project_id = (store(), kept(own.project_id));
    return project_id === own.project_id ? own : { ...own, project_id };
  });
  // The filter bar stays collapsed until asked for, unless text is applied;
  // the toggle shows when another filter is.
  const [filterToggled, setShowFilter] = createSignal(!!filter().text);
  const showFilter = () => props.showFilter ?? filterToggled();
  // Closing the bar clears its text, which nothing else on the screen names.
  function toggleFilter() {
    if (showFilter() && filter().text) setFilter({ ...filter(), text: "" });
    setShowFilter(!showFilter());
  }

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
      setText(next.text);
      keepTypedText(props.store, next.text);
      if (JSON.stringify({ ...next, text: "" }) === JSON.stringify(saved())) return;
      const kept = { ...withUnread(unsaved() ?? store().preferences.task_filter, next), text: "" };
      setUnsaved(kept);
      saveGlobal(kept);
    } else {
      const kept = withUnread(local(), next);
      setLocal(kept);
      props.onFilter?.(kept);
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

  const move = (task: Task, patch: Patch) => moveWithUndo(props.store, task, patch);

  // `tasks/view/<id>` is Lists with that saved view open.
  const [savedId, setSavedId] = createSignal<string | null>(props.saved ?? null);
  const openSaved = createMemo(() => (savedId() ? (store(), savedView(props.store, savedId()!)) : null));
  const listViews = createMemo(() => (store(), savedViews(props.store).filter((v) => v.source.kind === "tasks")));
  const [slot, setSlot] = createSignal<RowSlot>();
  const [displayOpen, setDisplayOpen] = createSignal(false);
  const tabsId = scope() === "global" ? "lists" : `lists-${createUniqueId()}`;
  const toSaved = (id: string | null, how: Pick) => {
    if (props.onSaved) {
      setSavedId(id);
      props.onSaved(id);
      return;
    }
    // Leaving the tab's address drops its filter, so the history entry keeps
    // it for Back (shell.tsx navigate). Typed words are never stored.
    if (scope() === "local" && !savedId()) history.replaceState({ ...history.state, tabFilter: { ...withUnread(local(), filter()), text: "" } }, "");
    openFromTab(props.nav, id ? `tasks/view/${id}` : `tasks/${view()}`, how);
  };
  const projectRow = projectTabs({
    store: props.store, nav: props.nav, filter,
    onFilter: (next) => { setFilter(next); if (savedId()) toSaved(null, { replace: false }); }
  });
  function pickTab(id: string, how: Pick) {
    if (listViews().some((v) => v.id === id)) return toSaved(id, how);
    stayHere();
    if (!savedId()) return projectRow.pick(id);
    // The filter shown last is the one this tab stood for.
    if (id !== projectRow.value()) setFilter(projectRow.filterOf(id));
    // A double click on a project edits it, so its tab opens without waiting for one.
    toSaved(null, props.store.projects.has(id) && !how.replace ? { ...how, now: true } : how);
  }

  let searchField: HTMLInputElement | undefined;
  props.ref?.({
    show(route) {
      const [head, id, savedTo] = route.split("/");
      if (scope() !== "global" || head !== "tasks") return false;
      if (id === "view" && savedTo) setSavedId(savedTo);
      else {
        if (isViewId(id)) setView(id);
        setSavedId(null);
      }
      return true;
    },
    get filter() { return filter(); },
    get view() { return view(); },
    search() {
      if (savedId()) return undefined;
      setShowFilter(true);
      return searchField;
    }
  });

  const allTasks = createMemo(() => [...store().tasks.values()]);
  const owner = () => props.owner ?? taskOwner(store());
  const tasks = createMemo(() => ownedTasks(store(), allTasks(), owner()));
  const setOwner = (next: TaskOwner) => (props.onOwner ? props.onOwner(next) : attempt(() => props.store.updatePreferences({ task_owner: next })));
  // The preview takes a moment to arrive; a second click would ask twice.
  const [planning, setPlanning] = createSignal(false);
  async function plan(run = () => autoplanSheet(props.store, undefined, undefined, filterActive(inForce()) ? shown().map((t) => t.id) : undefined)) {
    setPlanning(true);
    try { await run(); } finally { setPlanning(false); }
  }
  const selection = createListSelection();
  watchClaims(props.store, store);
  // Snoozed tasks wake and the days of the filter move while it is open.
  const [now, setNow] = createSignal(Date.now());
  const ticker = setInterval(() => setNow(Date.now()), 60_000);
  onCleanup(() => clearInterval(ticker));
  const inForce = () => (savedId() ? normalizeFilter(openSaved()?.filter) : filter());
  const newTask = (patch: Partial<Task>) => props.nav.newTask({ ...inProject(props.store, inForce().project_id), ...patch });
  const clock = () => filterClock(store(), now());
  const shown = createMemo(() => filterTasks(tasks(), inForce(), clock()));
  // The Open filter hides finished tasks, but a view with a Done group or
  // column still gets the latest ones, so a task finished there stays in sight.
  const drawn = createMemo(() => {
    if (filter().status !== "open" || !SHOWS_DONE.includes(view())) return shown();
    return [...shown(), ...recentlyDone(filterTasks(tasks(), { ...filter(), status: "done" }, clock()), 30)];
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
  const proposedHere = (t: Task) => !t.parent_id && filterTasks([t], filter(), clock()).length > 0;
  // A view made of boxes draws each proposed task in its box.
  const boxed = () => BOX_VIEWS.includes(shownView());
  const proposals = createMemo(() => (boxed() ? pendingTasks(store(), proposedHere) : []));
  const drawProposed = (id: string) => {
    const action = createMemo((last: AiAction) => proposals().find((a) => pendingTask(a).id === id) ?? last, proposals().find((a) => pendingTask(a).id === id)!);
    return <PendingTaskRow store={props.store} action={action()} />;
  };
  // In a tile the view is a child of the tile's own box, whose height it fills.
  const Panel = (p: { children: JSX.Element }) => <Show when={!props.compact} fallback={p.children}><div {...viewPanel(tabsId, savedId() ?? projectRow.value())}>{p.children}</div></Show>;
  // In a compact tile Mine / Everyone moves into the More menu, so the
  // heading keeps its room.
  const headSize = useTileSize(() => head);
  const ownerInMenu = () => store().shared && atMost(headSize(), "compact");
  return (
    <>
      <Show when={!props.compact}>
        <header ref={head}>
          {/* A project's list is titled as its tab is (workspace.tsx tabName). */}
          <h1 class="repeats-bar">{props.title || (savedId() ? openSaved()?.name : "") || (!savedId() && filter().project_id ? store().projects.get(String(filter().project_id))?.name : "") || "Lists"}</h1>
          <div class="actions">
            <Show when={store().shared && !ownerInMenu()}>
              <Segmented label="Whose tasks" class="task-owner" options={OWNERS} value={owner()} onChange={setOwner} />
            </Show>
            <OverflowMenu actions={[
              { label: "Autoplan", icon: CalendarClock, collapse: "medium", title: store().offline ? "Needs a connection" : "Schedule unscheduled tasks into today's free time", disabled: store().offline || planning(), run: () => plan() },
              { label: "Replan", icon: RotateCcw, collapse: "full", ...(store().offline && { title: "Needs a connection" }), disabled: store().offline || planning(), run: () => plan(() => resetMyDay(props.store)) },
              ...(filter().project_id && !savedId() && !store().pagesSealed && store().projects.has(String(filter().project_id)) ? [{ label: "Open channel", icon: MessageSquare, collapse: "never" as const, run: () => props.nav.go(`channels/${filter().project_id}`) }] : []),
              { label: "Routines", icon: Repeat, collapse: "full", run: () => props.nav.open("routines") },
              { label: "Saved views", icon: LayoutGrid, collapse: "full", run: () => props.nav.open("view") },
              ...(store().archivedProjects.length ? [{ label: "Archived projects", icon: Archive, collapse: "full" as const, run: () => archivedProjects(props.store) }] : []),
              { label: "Export", icon: Download, collapse: "full", disabled: !shown().length, run: () => void attempt(async () => (await import("../export_dialog")).exportTaskList(props.store, shown(), props.title || "Tasks")) },
              ...(ownerInMenu() ? [owner() === "mine"
                ? { label: "Show everyone's tasks", icon: Users, collapse: "full" as const, run: () => setOwner("everyone") }
                : { label: "Show only mine", icon: UserRound, collapse: "full" as const, run: () => setOwner("mine") }] : []),
              { label: "New task", icon: Plus, primary: true, run: () => newTask({}) }
            ]} />
          </div>
        </header>
        <div ref={(el) => onMount(() => onCleanup(projectRow.reorderIn(el)))}>
          <ViewTabs store={props.store} nav={props.nav} id={tabsId} label="Lists" own={projectRow.own()} views={listViews()} value={savedId() ?? projectRow.value()} onPick={pickTab}
            onNewTab={(id) => (listViews().some((v) => v.id === id) ? props.nav.openTab(`tasks/view/${id}`) : projectRow.newTab(id))}
            sources={[{ kind: "tasks" }]} preset={() => ({ source: { kind: "tasks" }, ...(!savedId() && { kind: view() === "kanban" ? "board" : view() === "calendar" ? "calendar" : "table", filter: { ...filter() } }) })}
            add={[{ label: "New project", glyph: FolderPlus, run: () => void projectRow.add() }]} drop={projectRow.drop} attach={projectRow.attach} controls={setSlot}
            tools={[{ label: "Filter", icon: ListFilter, count: filterCount(filter()), run: toggleFilter }, ...(narrow() ? [] : [{ label: "Display", icon: SlidersHorizontal, run: () => setDisplayOpen(true) }])]}>
            <FilterButton count={filterCount(filter())} expanded={showFilter()} onClick={toggleFilter} />
            <Show when={!narrow()}><ViewPicker label="Display" options={VIEWS} value={view()} onChange={pick} panel={{ open: displayOpen, setOpen: setDisplayOpen, closed: () => slot()?.closed() }} /></Show>
          </ViewTabs>
        </div>
      </Show>
      <Panel>
      <Show when={!savedId()} fallback={<OpenView store={props.store} nav={props.nav} id={savedId()!} slot={slot()} />}>
      <Show when={props.compact && props.showFilter === undefined}>
        <button class={filterActive(filter()) ? "vfilter-toggle on" : "vfilter-toggle"} type="button" aria-expanded={showFilter() ? "true" : "false"} onClick={toggleFilter}>
          <ListFilter size={16} />
          <span>{filterCount(filter()) ? `Filters ${filterCount(filter())}` : "Filters"}</span>
          <ChevronDown size={12} class="chev" />
        </button>
      </Show>
      <Show when={showFilter()}>
        <FilterBar filter={filter()} projects={projects()} tags={tagNames(tasks()).filter((name) => !store().heldTags.has(name))} onChange={setFilter} field={(el) => { searchField = el; }} />
      </Show>
      <Show when={!boxed()}><PendingTasks store={props.store} bulkKey="tasks" where={proposedHere} /></Show>
      <Show when={!props.own && filterActive(filter()) && tasks().length > 0 && drawn().length === 0}>
        <Show when={onlyProject(filter()) && !filterTasks(allTasks(), filter(), clock()).length} fallback={
          <NothingMatches words={filter().text} filters={filterActive({ ...filter(), text: "" })} onClear={!(showFilter() && filter().text.trim()) && (() => setFilter({ ...EMPTY_FILTER }))} />
        }>
          <EmptyState size="line" title="No open tasks" />
        </Show>
      </Show>
      <Show when={owner() === "mine" && !filterActive(filter()) && tasks().length === 0 && allTasks().length > 0}>
        <EmptyState size="line" title="No tasks are yours or unassigned" action={<Button variant="link" size="sm" onClick={() => setOwner("everyone")}>Show everyone's</Button>} />
      </Show>
      <Show when={props.own || allTasks().length > 0 || proposals().length > 0} fallback={
        <EmptyState title="No tasks yet" action={<Button size="sm" variant="outline" onClick={() => newTask({})}>New task</Button>}>
          Tasks you add here, or write as <code>- [ ]</code> in a note, show up in this list.
        </EmptyState>
      }>
      <TaskView
        ref={selection.attach}
        view={shownView()}
        tasks={drawn()}
        proposed={proposals().map(pendingTask)}
        drawProposed={drawProposed}
        filtered={filterActive(filter())}
        project={filter().project_id ? String(filter().project_id) : undefined}
        store={props.store}
        today={store().today?.date}
        timezone={store().pref("timezone")}
        anchor={anchor()}
        projects={projects()}
        weekStart={store().pref("week_start")}
        timeFormat={store().timeFormat}
        tagColors={store().tagColors}
        onOpen={(task) => props.nav.task(task.id)}
        onToggle={(task) => (isClosed(task) ? attempt(() => props.store.reopenTask(task.id)) : finishTask(props.store, task.id))}
        onMove={(task, patch) => attempt(() => move(task, patch))}
        onReorder={(_task, ids) => attempt(() => props.store.reorderTasks(ids))}
        onAdd={newTask}
        onNavigate={setAnchor}
        cardExtra={(task) => <><Show when={shownView() === "kanban"}><ClaimLine store={props.store} task={task} /></Show><TaskChanges store={props.store} task={task} /></>}
        agentOf={(task) => claimOf(task.id)?.agent ?? givenOf(task.id, store())?.text}
        opened={props.opened}
        cardNotice={(task) => <DraftNotice store={props.store} id={task.id} />}
        pageTitle={(id) => store().pages.get(id)?.title}
        onSource={(task) => openJournalEntry((route) => props.nav.go(route), task.page_id!, task.source_anchor)}
      />
      <SelectionSlot list={selection} store={props.store} />
      </Show>
      </Show>
      </Panel>
    </>
  );
}

// The Lists screen's view settings as menu items, for a pane's settings
// menu: the views the screen's picker offers, its filters and, in a shared
// workspace, Mine / Everyone. `extra` goes first, for a format of the
// pane's own.
export function TaskViewsMenuItems(props: {
  view: string; onView: (view: string) => void; extra?: readonly (readonly [string, string])[];
  // The view drawn, when the tile is too small for `view`: it is the one
  // marked, and `view` is named as needing more room.
  shown?: string | undefined;
  filterOpen: boolean; onFilterOpen: (open: boolean) => void; filterCount: number;
  shared: boolean; owner: TaskOwner; onOwner: (owner: TaskOwner) => void;
}) {
  const shown = () => props.shown ?? props.view;
  const fallback = () => shown() !== props.view;
  const cramped = (id: string) => id === props.view && fallback();
  return (
    <>
      <DropdownMenuGroup>
        <DropdownMenuGroupLabel>View</DropdownMenuGroupLabel>
        <DropdownMenuRadioGroup value={shown()} onChange={props.onView}>
          <For each={props.extra ?? []}>{([id, name]) => <DropdownMenuRadioItem value={id} closeOnSelect><List size={16} aria-hidden="true" />{name}</DropdownMenuRadioItem>}</For>
          {/* The marked item fires no change, so picking the drawn view to keep it is an onSelect. */}
          <For each={VIEWS}>{(o) => (
            <DropdownMenuRadioItem value={o.id} closeOnSelect onSelect={() => { if (o.id === shown() && fallback()) props.onView(o.id); }}>
              <o.icon size={16} aria-hidden="true" />{cramped(o.id) ? `${o.name} (needs more room)` : o.name}
            </DropdownMenuRadioItem>
          )}</For>
        </DropdownMenuRadioGroup>
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <DropdownMenuCheckboxItem checked={props.filterOpen} onChange={props.onFilterOpen}>
        {props.filterCount ? `Filters ${props.filterCount}` : "Filters"}
      </DropdownMenuCheckboxItem>
      <Show when={props.shared}>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuGroupLabel>Whose tasks</DropdownMenuGroupLabel>
          <DropdownMenuRadioGroup value={props.owner} onChange={(v: string) => props.onOwner(v as TaskOwner)}>
            <For each={OWNERS}>{([id, name]) => <DropdownMenuRadioItem value={id}>{name}</DropdownMenuRadioItem>}</For>
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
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
  let api: TaskViewsApi = { filter: normalizeFilter(options.filter), view: "list", show: () => false, search: () => undefined };
  const screen = mountScreen(() => (
    <>
      <TaskViews store={store} nav={nav} initial={initial} ref={(a) => { api = a; }} {...options} />
      <Show when={!options.compact}><ListPageBar /></Show>
    </>
  ), options.compact ? "compact-views" : "page wide lists-page");
  return { ...screen, show: (route: string) => api.show(route), shortcut: (e: KeyboardEvent) => searchKey(e, () => api.search()), get filter() { return api.filter; }, get view() { return api.view; } };
}
