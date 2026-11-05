import { createSignal, createEffect, createMemo, on, onCleanup, For, Show, type Component } from "solid-js";
import { Dynamic } from "solid-js/web";
import { Sun, Inbox, ListChecks, CalendarDays, FolderKanban, Repeat, FileText, Search, Bell, Plus, Settings, Timer, ChartColumn, RefreshCw, CloudOff, NotebookPen, Puzzle, Rows3, FolderPlus, Check, type LucideProps } from "lucide-solid";
import { hostFor } from "../extensions/host";
import { viewRoute, VIEW_ICONS } from "../extensions/view";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { AiContext, Page, Routine, Task } from "../types";
import { AiBar, collectContext } from "./ai_bar";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { Logo } from "~/ui/logo";
import { fmtRelative } from "../format";
import { attempt, note } from "../notify";
import { pageScreen } from "./pages";
import { PageTree } from "./page_tree";
import { Notifications } from "./notifications";
import { Search as SearchScreen } from "./search";
import { Popover, PopoverTrigger, PopoverContent } from "~/ui/popover";
import { screenFor } from "./routes";
import { tagRoute } from "./tag";
import { captureDialog, taskSheet } from "./tasks";
import { taskEditor } from "./task_editor";
import { viewsScreen } from "./views";
import { NewWorkspaceDialog } from "./gate";
import { workspace } from "./workspace";
import { draggable } from "../dnd";
import { SidebarNav, SidebarResizer, sidebarWidth, type NavItem } from "./sidebar";

// What the shell builds into the active tab. Screens still ported from the
// old DOM code keep this contract; Solid screens mount under it.
export interface Screen {
  el: HTMLElement;
  update?: () => void;
  dispose?: () => void;
  shortcut?: (e: KeyboardEvent) => boolean;
}

export interface Nav {
  go(path: string): void;
  replace(path: string): void;
  task(id: string): void;
  newTask(patch?: Partial<Task>): void;
  routine(id: string): void;
  page(id: string): void;
  // A new page, made in `parentId` (a folder or section) once it is saved.
  newPage(title?: string, parentId?: string): void;
  // Opens today's daily note, making it when there is none yet.
  daily(): void;
  capture(): void;
  openTab(path: string, extra?: Record<string, unknown>): void;
}

type Icon = Component<LucideProps>;

interface PaletteItem {
  label: string;
  kind: string;
  // A page's own emoji, or an icon component.
  glyph: string | Icon;
  run: () => void;
}

function Glyph(props: { of: string | Icon }) {
  return (
    <span class="glyph">
      <Show when={typeof props.of === "string"} fallback={<Dynamic component={props.of as Icon} size={15} />}>{props.of as string}</Show>
    </span>
  );
}

// Below this many local matches the palette also asks the server.
const PALETTE_LOCAL_ENOUGH = 4;
const PALETTE_DEBOUNCE = 250;

const NAV: [string, string, Icon][] = [
  ["today", "Today", Sun],
  ["inbox", "Inbox", Inbox],
  ["tasks", "Tasks", ListChecks],
  ["calendar", "Calendar", CalendarDays],
  ["projects", "Projects", FolderKanban],
  ["routines", "Routines", Repeat],
  ["pages", "Pages", FileText]
];
// Reached from a task, the Today header or the palette. Search and
// notifications open over the app from the sidebar header instead.
const MORE: [string, string, Icon][] = [
  ["focus", "Focus", Timer],
  ["report", "Report", ChartColumn]
];

// The signed-in app: sidebar on the left and the workspace (tabs, panes and
// the active tab's screen) in the content column, routed by the URL hash so
// back and forward work. The hash is always the active tab's route.
export function Shell(props: { store: Store }) {
  const s = props.store;
  const store = useStore(s);
  const offline = createMemo(() => store().offline);
  createEffect(on(offline, (now, before) => {
    if (now) note("Can't reach the server. Changes are kept on this device and sync when it's back.", "warning");
    else if (before) note("Back online.");
  }));
  const [route, setRoute] = createSignal("");
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [newWorkspaceOpen, setNewWorkspaceOpen] = createSignal(false);
  const [paletteOpen, setPaletteOpen] = createSignal(false);
  const [searchOpen, setSearchOpen] = createSignal(false);
  const [aiContext, setAiContext] = createSignal<AiContext | null>(null);
  const [notifOpen, setNotifOpen] = createSignal(false);
  let screen: Screen | null = null;
  let pendingTitle: string | null = null;
  let pendingParent: string | null = null;

  const nav: Nav = {
    go: (path) => { location.hash = `#/${path}`; },
    // Changes the URL for the current screen without rebuilding it.
    replace: (path) => {
      history.replaceState(null, "", `#/${path}`);
      setRoute(path);
    },
    task: (id) => taskSheet(s, id),
    newTask: (patch) => taskEditor(s, { patch }),
    routine: (id) => nav.go(`routines/${id}`),
    page: (id) => nav.go(`page/${id}`),
    newPage: (title, parentId) => {
      pendingTitle = title || null;
      pendingParent = parentId || null;
      if (route() === "page/new") navigate(true);
      else nav.go("page/new");
    },
    daily: () => attempt(async () => nav.page((await s.dailyPage()).id)),
    capture: () => captureDialog(s),
    openTab: (path, extra) => ws.openTab(path, extra)
  };
  // Launched without a route: the saved active tab decides what opens.
  const ws = workspace(s, nav, { onTabChange, restoreTab: !location.hash });

  // The active tab moved: show its route, rebuilding when the hash already
  // matches (two tabs can share a route with different filters).
  function onTabChange() {
    const tab = ws.activeTab;
    if (tab.route === route()) navigate(true);
    else location.hash = `#/${tab.route}`;
    hostFor(s)?.viewChanged(ws.view());
  }
  const host = hostFor(s);
  if (host) {
    host.view = () => ws.view();
    host.open = (path) => nav.go(path);
  }

  function build(path: string, tab: any): Screen {
    const [head, id] = path.split("/");
    if (head === "tasks" && tab?.filter) {
      return viewsScreen(s, nav, id, {
        scope: "local",
        filter: tab.filter,
        onFilter: (filter) => ws.setTabFilter(filter),
        onView: (view) => { nav.replace(`tasks/${view}`); ws.setTabRoute(`tasks/${view}`); }
      });
    }
    if (head === "page" && id === "new") {
      const title = pendingTitle;
      const parent = pendingParent;
      pendingTitle = pendingParent = null;
      return pageScreen(s, nav, null, title || undefined, parent || undefined);
    }
    return screenFor(s, nav, path);
  }

  function routeFromHash() {
    const path = location.hash.replace(/^#\/?/, "");
    return path || s.pref("start_page") || "today";
  }

  function navigate(force = false) {
    const next = routeFromHash();
    if (next === route() && screen && !force) return;
    screen?.dispose?.();
    setRoute(next);
    ws.setRoute(next);
    screen = build(next, ws.activeTab);
    ws.main.replaceChildren(screen.el);
    ws.main.scrollTop = 0;
  }

  function keydown(e: KeyboardEvent) {
    // The page editor handles its own formatting keys, such as Mod-k.
    if (e.defaultPrevented) return;
    if (document.querySelector("dialog[open], [role=dialog]")) return;
    if (screen?.shortcut?.(e)) return;
    if (ws.shortcut(e)) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "j" && s.aiEnabled) {
      // Read before the dialog takes focus and clears the selection.
      e.preventDefault();
      setAiContext(collectContext(route(), e.shiftKey));
    } else if (mod && (e.key === "k" || e.key === "p")) {
      e.preventDefault();
      setPaletteOpen(true);
    } else if (mod && e.shiftKey && e.key.toLowerCase() === "f") {
      e.preventDefault();
      setSearchOpen(true);
    } else if (mod && e.key === "n") {
      e.preventDefault();
      captureDialog(s);
    } else if (mod && e.key === "r") {
      e.preventDefault();
      s.refresh();
    } else if (mod && e.key >= "1" && e.key <= String(NAV.length)) {
      e.preventDefault();
      nav.go(NAV[Number(e.key) - 1][0]);
    }
  }

  // Tag chips sit inside rows and cards that open on click, so the chip is
  // caught in the capture phase before the row's own handler runs.
  function tagClick(e: MouseEvent) {
    const chip = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-tag]");
    if (!chip?.dataset.tag) return;
    e.preventDefault();
    e.stopPropagation();
    nav.go(tagRoute(chip.dataset.tag));
  }

  const onHashChange = () => navigate();
  window.addEventListener("hashchange", onHashChange);
  document.addEventListener("keydown", keydown);
  document.addEventListener("click", tagClick, true);
  if (!location.hash) history.replaceState(null, "", `#/${routeFromHash()}`);
  navigate();

  createEffect(on(store, () => {
    screen?.update?.();
    ws.update();
  }, { defer: true }));

  onCleanup(() => {
    screen?.dispose?.();
    window.removeEventListener("hashchange", onHashChange);
    document.removeEventListener("keydown", keydown);
    document.removeEventListener("click", tagClick, true);
    history.replaceState(null, "", location.pathname);
  });

  const head = () => route().split("/")[0];
  const activePage = () => (head() === "page" ? route().split("/")[1] : null);
  let tree: { create(kind: "folder" | "section"): void } | undefined;
  const badge = (key: string) => (key === "inbox" ? store().inbox.length : 0);
  const sidebar = sidebarWidth(s);
  const builtinItems: NavItem[] = NAV.map(([route, label, icon]) => ({ route, label, icon }));
  // The same objects come back while nothing changed, so the list keeps its rows.
  const navItems = createMemo<NavItem[]>((prev) => {
    const views = (store(), hostFor(s)?.views() || []).map((v) => ({ route: viewRoute(v.extensionId, v.id), label: v.name, icon: VIEW_ICONS[v.icon] || Puzzle, extensionId: v.extensionId }));
    const reuse = views.map((v) => prev.find((p) => p.route === v.route && p.label === v.label && p.icon === v.icon) || v);
    const next = [...builtinItems, ...reuse];
    return next.length === prev.length && next.every((item, i) => item === prev[i]) ? prev : next;
  }, []);
  // Following a notification or a search result closes the popup it came from.
  const popNav: Nav = {
    ...nav,
    go: (p) => { closePopups(); nav.go(p); },
    task: (id) => { closePopups(); nav.task(id); },
    openTab: (p, extra) => { closePopups(); nav.openTab(p, extra); }
  };
  function closePopups() { setSearchOpen(false); setNotifOpen(false); }
  window.addEventListener("hashchange", closePopups);
  onCleanup(() => window.removeEventListener("hashchange", closePopups));
  const current = (key: string) => (head() === key ? "page" : undefined);
  const syncLabel = () => {
    const st = store();
    const waiting = st.pending ? ` · ${st.pending} waiting` : "";
    if (st.offline) return `Offline${waiting}`;
    if (st.error) return "Sync failed";
    if (st.syncing) return "Syncing";
    return st.syncedAt ? `Synced ${fmtRelative(st.syncedAt.toISOString())}${waiting}` : "";
  };

  return (
    <div class="app" style={{ "--sidebar": `${sidebar.width()}px` }}>
      <aside class="side">
        <SidebarResizer width={sidebar.width()} set={sidebar.set} />
        <div class="head">
          <button class="workspace" onClick={() => setMenuOpen(true)} title="Switch workspace">
            <Logo size={18} />
            <span class="name">{store().workspaceName || "Workspace"}</span>
            <span class="caret">▾</span>
          </button>
          <button class="tool" onClick={() => setSearchOpen(true)} title="Search (Ctrl Shift F)" aria-label="Search" {...draggable({ type: "route", route: "search" }, "Search")}><Search size={16} /></button>
          <Popover open={notifOpen()} onOpenChange={setNotifOpen} placement="bottom-start">
            <PopoverTrigger as="button" class="tool" title="Notifications" aria-label="Notifications">
              <Bell size={16} />
              <Show when={store().unreadCount}><span class="dot">{store().unreadCount}</span></Show>
            </PopoverTrigger>
            <PopoverContent class="notif-pop">
              <Notifications store={s} nav={popNav} compact />
            </PopoverContent>
          </Popover>
          <button class="tool" onClick={() => captureDialog(s)} title="Capture (Ctrl N)" aria-label="Capture"><Plus size={16} /></button>
        </div>
        <SidebarNav store={s} items={navItems()} route={route()} badge={badge} go={nav.go} openTab={(path) => nav.openTab(path)} />
        <div class="tree-head">
          Pages
          <button class="icon-btn" onClick={() => nav.daily()} title="Daily note" aria-label="Daily note"><NotebookPen size={13} /></button>
          <button class="icon-btn" onClick={() => tree?.create("section")} title="New section" aria-label="New section"><Rows3 size={13} /></button>
          <button class="icon-btn" onClick={() => tree?.create("folder")} title="New folder" aria-label="New folder"><FolderPlus size={13} /></button>
          <button class="icon-btn" onClick={() => nav.newPage()} title="New page" aria-label="New page"><Plus size={14} /></button>
        </div>
        <div class="tree">
          <PageTree store={s} nav={nav} active={activePage()} register={(h) => (tree = h)} />
        </div>
      </aside>
      <main class="content">{ws.el}</main>
      <footer class="status">
        <button class={store().offline ? "sync offline" : store().error ? "sync error" : "sync"} onClick={() => s.refresh()} title={store().error || "Sync now"}>
          <Show when={store().offline} fallback={<RefreshCw size={12} class={store().syncing ? "spin" : ""} />}><CloudOff size={12} /></Show>
          {syncLabel()}
        </button>
        <span class="spacer" />
        <Show when={store().runningFocus}>{(f) => (
          <a href="#/focus" aria-current={current("focus")} class="running" {...draggable({ type: "route", route: "focus" }, "Focus")}><Timer size={12} />{f().task_title || "Focus"}</a>
        )}</Show>
        <a href="#/settings" aria-current={current("settings")} title="Settings" aria-label="Settings" {...draggable({ type: "route", route: "settings" }, "Settings")}><Settings size={13} /></a>
      </footer>

      <Dialog open={menuOpen()} onOpenChange={setMenuOpen}>
        <DialogContent>
          <DialogTitle>Workspaces</DialogTitle>
          <div class="workspace-list">
            <For each={store().accounts}>{(a) => (
              <button aria-current={a.id === s.accountId ? "true" : undefined} onClick={() => { setMenuOpen(false); if (a.id !== s.accountId) s.switchWorkspace(a.id); }}>
                <span class="name">
                  {a.name}
                  <Show when={store().vault?.available}>
                    <Show when={store().vault.pathFor(a.id)} fallback={<span class="hint">No folder yet</span>}>
                      {(path) => <span class="folder-path" title={path()}>{store().vault.displayPath(path())}</span>}
                    </Show>
                  </Show>
                </span>
                <Show when={a.id === s.accountId}><Check size={14} /></Show>
              </button>
            )}</For>
          </div>
          <div class="row">
            <Button variant="outline" onClick={() => { setMenuOpen(false); setNewWorkspaceOpen(true); }}>New workspace</Button>
          </div>
        </DialogContent>
      </Dialog>
      <NewWorkspaceDialog store={s} open={newWorkspaceOpen()} onOpenChange={setNewWorkspaceOpen} />
      <Show when={paletteOpen()}>
        <Palette store={s} nav={nav} onClose={() => setPaletteOpen(false)} openSearch={() => setSearchOpen(true)} openNotifications={() => setNotifOpen(true)} />
      </Show>
      <Show when={aiContext()}>{(context) => (
        <AiBar store={s} context={context()} onClose={() => setAiContext(null)} />
      )}</Show>
      <Dialog open={searchOpen()} onOpenChange={setSearchOpen}>
        <DialogContent variant="launcher" class="search-pop">
          <DialogTitle class="sr-only">Search</DialogTitle>
          {/* A task row opens its sheet itself; the search closes under it. */}
          <div onClick={(e) => { if ((e.target as HTMLElement).closest(".task:not(.check-btn)") && !(e.target as HTMLElement).closest(".check-btn")) setSearchOpen(false); }}>
            <SearchScreen store={s} nav={popNav} compact />
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// Keyboard-first search over the places and records the app can open.
function Palette(props: { store: Store; nav: Nav; onClose: () => void; openSearch: () => void; openNotifications: () => void }) {
  const s = props.store;
  const [query, setQuery] = createSignal("");
  const [selected, setSelected] = createSignal(0);
  const all = (): PaletteItem[] => [
    ...[...NAV, ...MORE].map(([key, label, glyph]) => ({ label, kind: "Go", glyph, run: () => props.nav.go(key) })),
    { label: "Settings", kind: "Go", glyph: Settings, run: () => props.nav.go("settings") },
    { label: "Search", kind: "Go", glyph: Search, run: props.openSearch },
    { label: "Notifications", kind: "Go", glyph: Bell, run: props.openNotifications },
    { label: "Capture", kind: "Do", glyph: Plus, run: () => captureDialog(s) },
    { label: "New page", kind: "Do", glyph: Plus, run: () => props.nav.newPage() },
    { label: "Daily note", kind: "Do", glyph: Sun, run: () => props.nav.daily() },
    { label: "Sync now", kind: "Do", glyph: RefreshCw, run: () => s.refresh() },
    ...(hostFor(s)?.views() || []).map((v) => ({ label: v.name, kind: "Go", glyph: VIEW_ICONS[v.icon] || Puzzle, run: () => props.nav.go(viewRoute(v.extensionId, v.id)) })),
    ...(hostFor(s)?.commands() || []).map((c) => ({ label: `${c.extensionName}: ${c.name}`, kind: "Extension", glyph: Puzzle, run: () => attempt(() => hostFor(s)!.runCommand(c.extensionId, c.id)) })),
    ...(s.pageList as Page[]).map((p) => ({ label: p.title, kind: "Page", glyph: p.icon || FileText, run: () => props.nav.page(p.id) })),
    ...(s.routineList as Routine[]).map((r) => ({ label: r.name, kind: "Routine", glyph: r.icon || Repeat, run: () => props.nav.routine(r.id) })),
    ...(s.openTasks as Task[]).map((t) => ({ label: t.title, kind: "Task", glyph: "○", run: () => taskSheet(s, t.id) }))
  ];
  const local = () => {
    const q = query().trim().toLowerCase();
    return all().filter((i) => !q || i.label.toLowerCase().includes(q));
  };
  // The store only holds synced, open records; when few of them match, the
  // server's search fills the rest of the list (done tasks, page bodies).
  const [remote, setRemote] = createSignal<PaletteItem[]>([]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  createEffect(on(query, (raw) => {
    clearTimeout(timer);
    const mine = ++generation;
    setRemote([]);
    const q = raw.trim();
    if (q.length < 2 || local().length >= PALETTE_LOCAL_ENOUGH) return;
    timer = setTimeout(async () => {
      try {
        const r = await s.api.search(q);
        if (mine !== generation) return;
        setRemote([
          ...r.pages.map((p) => ({ label: p.title, kind: "Page", glyph: p.icon || FileText, run: () => props.nav.page(p.id) })),
          ...r.tasks.map((t) => ({ label: t.title, kind: t.status === "done" ? "Done" : "Task", glyph: t.status === "done" ? "●" : "○", run: () => taskSheet(s, t.id) })),
          ...r.routines.map((routine) => ({ label: routine.name, kind: "Routine", glyph: routine.icon || Repeat, run: () => props.nav.routine(routine.id) })),
          ...r.projects.map((p) => ({ label: p.name, kind: "Project", glyph: "◆", run: () => props.nav.openTab("tasks/list", { filter: { project_id: p.id } }) }))
        ]);
      } catch {
        // Local matches stand on their own when the server is unreachable.
      }
    }, PALETTE_DEBOUNCE);
  }, { defer: true }));
  onCleanup(() => { clearTimeout(timer); generation++; });
  const items = () => {
    const mine = local();
    const seen = new Set(mine.map((i) => `${i.kind}:${i.label}`));
    return [...mine, ...remote().filter((i) => !seen.has(`${i.kind}:${i.label}`))].slice(0, 12);
  };
  function pick(idx: number) {
    const item = items()[idx];
    if (!item) return;
    props.onClose();
    item.run();
  }
  function keydown(e: KeyboardEvent) {
    if (e.key === "ArrowDown") { setSelected(Math.min(items().length - 1, selected() + 1)); e.preventDefault(); }
    else if (e.key === "ArrowUp") { setSelected(Math.max(0, selected() - 1)); e.preventDefault(); }
    else if (e.key === "Enter") pick(selected());
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <DialogContent variant="launcher" class="palette">
        <DialogTitle class="sr-only">Go to</DialogTitle>
        <input
          type="search"
          placeholder="Go to a page, task or routine"
          aria-label="Go to a page, task or routine"
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-autocomplete="list"
          aria-activedescendant={items().length ? `palette-opt-${selected()}` : undefined}
          value={query()}
          onInput={(e) => { setQuery(e.currentTarget.value); setSelected(0); }}
          onKeyDown={keydown}
          ref={(el) => queueMicrotask(() => el.focus())}
        />
        <ul id="palette-list" role="listbox" aria-label="Results">
          <For each={items()} fallback={<li class="none" role="presentation">Nothing matches</li>}>{(item, idx) => (
            <li id={`palette-opt-${idx()}`} role="option" aria-selected={idx() === selected()} onClick={() => pick(idx())} onMouseMove={() => setSelected(idx())}>
              <Glyph of={item.glyph} />{item.label}<span class="kind">{item.kind}</span>
            </li>
          )}</For>
        </ul>
      </DialogContent>
    </Dialog>
  );
}
