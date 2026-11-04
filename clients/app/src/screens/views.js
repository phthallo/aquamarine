import { h, replace, attempt } from "../dom.js";
import { VIEWS, VIEW_IDS, renderTaskView, planMove } from "views/task_views";

// Every task in one of the shared views. The chosen view is a workspace
// preference, so the web app opens the same one.
export function viewsScreen(store, nav, initial) {
  const el = h("div.page.wide");
  let view = VIEW_IDS.includes(initial) ? initial : store.pref("task_view");
  let anchor = null;

  function draw() {
    const body = renderTaskView(view, [...store.tasks.values()], {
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
    replace(el,
      h("header", [h("h1", "Tasks"), h("div.actions", [
        h("button.btn.small", { onclick: () => nav.newTask({}) }, "New task"),
        h("button.btn.small", { onclick: () => nav.capture() }, "Capture")
      ])]),
      h("div.vswitch", VIEWS.map((v) => h("button", { type: "button", "aria-pressed": v.id === view ? "true" : "false", onclick: () => pick(v.id) }, v.name))),
      body
    );
  }

  function pick(id) {
    view = id;
    nav.replace(`tasks/${id}`);
    draw();
    if (store.pref("task_view") !== id) attempt(() => store.updatePreferences({ task_view: id }));
  }

  async function move(task, patch) {
    for (const [action, attrs] of planMove(task, patch)) {
      if (action === "complete") await store.completeTask(task.id);
      else if (action === "reopen") await store.reopenTask(task.id);
      else await store.updateTask(task.id, attrs);
    }
  }

  draw();
  return { el, update: draw };
}
