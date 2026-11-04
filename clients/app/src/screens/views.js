import { h, replace, attempt, debounce } from "../dom.js";
import { VIEWS, VIEW_IDS, renderTaskView, planMove } from "views/task_views";
import { normalizeFilter, filterTasks, filterBar, tagNames, redrawKeepingSearch } from "views/task_filters";

// Every task in one of the shared views. The chosen view is a workspace
// preference, so the web app opens the same one.
//
// The main Tasks tab filters with the workspace's global filter, saved as
// a preference. A screen opened with `scope: "local"` (a pane or another
// tab) keeps its own filter, reports it through `onFilter`, and leaves the
// global one alone. `compact` drops the heading and view switcher for panes.
export function viewsScreen(store, nav, initial, { scope = "global", title = "Tasks", filter: initialFilter, onFilter, onView, compact = false } = {}) {
  const el = h(compact ? "div.compact-views" : "div.page.wide");
  let view = VIEW_IDS.includes(initial) ? initial : store.pref("task_view");
  let anchor = null;
  let local = normalizeFilter(initialFilter);
  // The global filter as edited here until the preference catches up.
  let unsaved = null;
  const filter = () => (scope === "global" ? normalizeFilter(unsaved ?? store.preferences.task_filter) : local);
  const saveGlobal = debounce((next) => attempt(async () => {
    await store.updatePreferences({ task_filter: next });
    if (unsaved === next) unsaved = null;
  }), 400);

  function setFilter(next) {
    if (scope === "global") {
      unsaved = next;
      saveGlobal(next);
    } else {
      local = next;
      onFilter?.(next);
    }
    draw();
  }

  function draw() {
    const tasks = [...store.tasks.values()];
    const body = renderTaskView(view, filterTasks(tasks, filter(), store.pref("timezone")), {
      today: store.today?.date,
      timezone: store.pref("timezone"),
      anchor,
      projects: [...store.projects.values()],
      weekStart: store.pref("week_start"),
      timeFormat: store.timeFormat,
      onOpen: (task) => nav.task(task.id),
      onToggle: (task) => attempt(() => (task.status === "done" ? store.reopenTask(task.id) : store.completeTask(task.id))),
      onMove: (task, patch) => attempt(() => move(task, patch)),
      onAdd: (patch) => nav.newTask(patch),
      onNavigate: (to) => { anchor = to; draw(); }
    });
    redrawKeepingSearch(el, () => replace(el,
      compact ? null : h("header", [h("h1", title), h("div.actions", [
        h("button.btn.small", { onclick: () => nav.newTask({}) }, "New task"),
        h("button.btn.small", { onclick: () => nav.capture() }, "Capture")
      ])]),
      compact ? null : h("div.vswitch", VIEWS.map((v) => h("button", { type: "button", "aria-pressed": v.id === view ? "true" : "false", onclick: () => pick(v.id) }, v.name))),
      filterBar(filter(), { projects: [...store.projects.values()], tags: tagNames(tasks), onChange: setFilter }),
      body
    ));
  }

  function pick(id) {
    view = id;
    if (scope === "global") {
      nav.replace(`tasks/${id}`);
      if (store.pref("task_view") !== id) attempt(() => store.updatePreferences({ task_view: id }));
    } else {
      onView?.(id);
    }
    draw();
  }

  async function move(task, patch) {
    for (const [action, attrs] of planMove(task, patch)) {
      if (action === "complete") await store.completeTask(task.id);
      else if (action === "reopen") await store.reopenTask(task.id);
      else await store.updateTask(task.id, attrs);
    }
  }

  draw();
  return { el, update: draw, get filter() { return filter(); }, get view() { return view; } };
}
