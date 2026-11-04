import { h, replace, dialog } from "../dom.js";
import { fmtRelative } from "../format.js";
import { todayScreen } from "./today.js";
import { inboxScreen } from "./inbox.js";
import { routinesScreen, routineRunScreen } from "./routines.js";
import { pagesScreen, pageScreen } from "./pages.js";
import { settingsScreen } from "./settings.js";
import { captureDialog, taskSheet } from "./tasks.js";
import { taskEditor } from "./task_editor.js";
import { viewsScreen } from "./views.js";
import { newWorkspace } from "./gate.js";
import { workspace } from "./workspace.js";
import { startDrag, endDrag } from "../dnd.js";

const NAV = [
  ["today", "Today", "◐"],
  ["inbox", "Inbox", "▤"],
  ["tasks", "Tasks", "▦"],
  ["routines", "Routines", "◷"],
  ["pages", "Pages", "▭"]
];

// The signed-in app: sidebar on the left and the workspace (tabs, panes and
// the active tab's screen) in the content column, routed by the URL hash so
// back and forward work. The hash is always the active tab's route.
export function shell(store) {
  const side = h("aside.side");
  const content = h("main.content");
  const el = h("div.app", [side, content]);
  let screen = null;
  let route = "";

  const nav = {
    go: (path) => { location.hash = `#/${path}`; },
    // Changes the URL for the current screen without rebuilding it.
    replace: (path) => {
      history.replaceState(null, "", `#/${path}`);
      route = path;
      drawSide();
    },
    task: (id) => taskSheet(store, id),
    newTask: (patch) => taskEditor(store, { patch }),
    routine: (id) => nav.go(`routines/${id}`),
    page: (id) => nav.go(`page/${id}`),
    newPage: (title) => {
      pendingTitle = title || null;
      if (route === "page/new") navigate(true);
      else nav.go("page/new");
    },
    capture: () => captureDialog(store),
    openTab: (path, extra) => ws.openTab(path, extra)
  };
  let pendingTitle = null;
  // Launched without a route: the saved active tab decides what opens.
  const ws = workspace(store, nav, { onTabChange, restoreTab: !location.hash });
  content.append(ws.el);

  // The active tab moved: show its route, rebuilding when the hash already
  // matches (two tabs can share a route with different filters).
  function onTabChange() {
    const tab = ws.activeTab;
    if (tab.route === route) navigate(true);
    else location.hash = `#/${tab.route}`;
  }

  function build(path, tab) {
    const [head, id] = path.split("/");
    if (head === "routines" && id) return routineRunScreen(store, nav, id);
    if (head === "tasks" && tab?.filter) {
      return viewsScreen(store, nav, id, {
        scope: "local",
        filter: tab.filter,
        onFilter: (filter) => ws.setTabFilter(filter),
        onView: (view) => { nav.replace(`tasks/${view}`); ws.setTabRoute(`tasks/${view}`); }
      });
    }
    if (head === "tasks") return viewsScreen(store, nav, id);
    if (head === "page" && id === "new") {
      const title = pendingTitle;
      pendingTitle = null;
      const s = pageScreen(store, nav, null);
      if (title) {
        const input = s.el.querySelector(".title-input");
        input.value = title;
        input.dispatchEvent(new Event("input"));
      }
      return s;
    }
    if (head === "page" && id) return pageScreen(store, nav, id);
    const builders = { today: todayScreen, inbox: inboxScreen, routines: routinesScreen, pages: pagesScreen, settings: settingsScreen };
    return (builders[head] || todayScreen)(store, nav);
  }

  function routeFromHash() {
    const path = location.hash.replace(/^#\/?/, "");
    return path || store.pref("start_page") || "today";
  }

  function navigate(force = false) {
    const next = routeFromHash();
    if (next === route && screen && !force) return;
    screen?.dispose?.();
    route = next;
    ws.setRoute(route);
    screen = build(route, ws.activeTab);
    replace(ws.main, screen.el);
    ws.main.scrollTop = 0;
    drawSide();
  }

  function drawSide() {
    const head = route.split("/")[0];
    const pages = store.pageList.slice(0, 40);
    const activePage = head === "page" ? route.split("/")[1] : null;
    const sync = store.error
      ? h("div.sync.error", { title: store.error }, "Sync failed")
      : h("div.sync", store.syncing ? "Syncing" : store.syncedAt ? `Synced ${fmtRelative(store.syncedAt.toISOString())}` : "");
    replace(side,
      h("button.workspace", { onclick: workspaceMenu, title: "Switch workspace" }, [h("span.name", store.workspaceName || "Workspace"), h("span.caret", "▾")]),
      h("nav", [
        ...NAV.map(([key, label, glyph]) => h("a", {
          href: `#/${key}`,
          "aria-current": head === key ? "page" : null
        }, [h("span.glyph", glyph), label, key === "inbox" && store.inbox.length ? h("span.count", String(store.inbox.length)) : null])),
        h("button.nav", { onclick: () => captureDialog(store) }, [h("span.glyph", "+"), "Capture", h("span.count", h("span.kbd", "Ctrl N"))])
      ]),
      h("div.tree-head", ["Pages", h("button.icon-btn", { onclick: () => nav.newPage(), title: "New page", "aria-label": "New page" }, "+")]),
      h("div.tree", h("nav", pages.length
        ? pages.map((p) => h("a", {
          href: `#/page/${p.id}`,
          "aria-current": activePage === p.id ? "page" : null,
          class: p.parent_id ? "depth-1" : "",
          draggable: true,
          ondragstart: (e) => startDrag(e, { type: "page", page_id: p.id }, p.title),
          ondragend: endDrag
        }, [h("span.glyph", p.icon || "▭"), p.title]))
        : h("div.empty", "No pages yet"))),
      h("div.foot", [
        h("nav", h("a", { href: "#/settings", "aria-current": head === "settings" ? "page" : null }, [h("span.glyph", "⚙"), "Settings"])),
        sync
      ])
    );
  }

  function workspaceMenu() {
    dialog((close) => h("div.stack", [
      h("h2", "Workspaces"),
      h("div.list", store.accounts.map((a) => h("button", {
        onclick: () => { close(); if (a.id !== store.accountId) store.switchWorkspace(a.id); }
      }, [a.name, a.id === store.accountId ? " ✓" : ""]))),
      h("div.row", [h("button.btn", { onclick: () => { close(); newWorkspace(store); } }, "New workspace")])
    ]), { className: "gate-list" });
  }

  function palette() {
    dialog((close) => {
      const input = h("input", { type: "search", placeholder: "Go to a page, task or routine", autofocus: true });
      const list = h("ul");
      let items = [];
      let selected = 0;
      const all = () => [
        ...NAV.map(([key, label, glyph]) => ({ label, kind: "Go", glyph, run: () => nav.go(key) })),
        { label: "Settings", kind: "Go", glyph: "⚙", run: () => nav.go("settings") },
        { label: "Capture", kind: "Do", glyph: "+", run: () => captureDialog(store) },
        { label: "New page", kind: "Do", glyph: "+", run: () => nav.newPage() },
        { label: "Sync now", kind: "Do", glyph: "↻", run: () => store.refresh() },
        ...store.pageList.map((p) => ({ label: p.title, kind: "Page", glyph: p.icon || "▭", run: () => nav.page(p.id) })),
        ...store.routineList.map((r) => ({ label: r.name, kind: "Routine", glyph: r.icon || "◷", run: () => nav.routine(r.id) })),
        ...store.openTasks.map((t) => ({ label: t.title, kind: "Task", glyph: "○", run: () => taskSheet(store, t.id) }))
      ];
      function filter() {
        const q = input.value.trim().toLowerCase();
        items = all().filter((i) => !q || i.label.toLowerCase().includes(q)).slice(0, 12);
        selected = 0;
        drawList();
      }
      function drawList() {
        replace(list, items.length
          ? items.map((i, idx) => h("li", { "aria-selected": idx === selected, onclick: () => pick(idx), onmousemove: () => { selected = idx; drawList(); } },
            [h("span.glyph", i.glyph), i.label, h("span.kind", i.kind)]))
          : h("li.none", "Nothing matches"));
      }
      function pick(idx) {
        const item = items[idx];
        if (!item) return;
        close();
        item.run();
      }
      input.addEventListener("input", filter);
      input.addEventListener("keydown", (e) => {
        if (e.key === "ArrowDown") { selected = Math.min(items.length - 1, selected + 1); drawList(); e.preventDefault(); }
        else if (e.key === "ArrowUp") { selected = Math.max(0, selected - 1); drawList(); e.preventDefault(); }
        else if (e.key === "Enter") pick(selected);
      });
      filter();
      return [input, list];
    }, { className: "palette" });
  }

  function keydown(e) {
    if (document.querySelector("dialog[open]")) return;
    if (screen?.shortcut?.(e)) return;
    if (ws.shortcut(e)) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === "k" || e.key === "p")) {
      e.preventDefault();
      palette();
    } else if (mod && e.key === "n") {
      e.preventDefault();
      captureDialog(store);
    } else if (mod && e.key === "r") {
      e.preventDefault();
      store.refresh();
    } else if (mod && e.key >= "1" && e.key <= "4") {
      e.preventDefault();
      nav.go(NAV[Number(e.key) - 1][0]);
    }
  }

  window.addEventListener("hashchange", navigate);
  document.addEventListener("keydown", keydown);
  if (!location.hash) history.replaceState(null, "", `#/${routeFromHash()}`);
  navigate();

  return {
    el,
    update() {
      screen?.update?.();
      ws.update();
      drawSide();
    },
    dispose() {
      screen?.dispose?.();
      window.removeEventListener("hashchange", navigate);
      document.removeEventListener("keydown", keydown);
      history.replaceState(null, "", location.pathname);
    }
  };
}
