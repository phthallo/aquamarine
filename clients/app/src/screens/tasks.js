import { h, attempt, dialog } from "../dom.js";
import { fmtTime, fmtMinutes, fmtDay } from "../format.js";
import { taskEditor } from "./task_editor.js";
import { startDrag, endDrag } from "../dnd.js";

// One task row with a check button. Clicking the row opens the task sheet.
export function taskRow(store, task, { showTime = false, showDue = false } = {}) {
  const live = store.tasks.get(task.id) || task;
  const done = live.status === "done";
  const project = store.project(live.project_id);
  const meta = [];
  if (showDue && live.due_on) meta.push(`due ${fmtDay(live.due_on, store.today?.date)}`);
  if (live.duration_minutes) meta.push(fmtMinutes(live.duration_minutes));
  if (project) meta.push(h("span", [h("span.dot", { style: project.color ? { background: project.color } : null }), " ", project.name]));
  for (const t of live.tags || []) meta.push(`#${t}`);

  const check = h("button.check-btn", {
    class: done ? "on" : "",
    "aria-label": done ? "Reopen" : "Done",
    onclick: (e) => {
      e.stopPropagation();
      attempt(() => (done ? store.reopenTask(live.id) : store.completeTask(live.id)));
    }
  }, done ? "✓" : "");

  return h("div.task", {
    class: done ? "done" : "",
    draggable: true,
    onclick: () => taskSheet(store, live.id),
    ondragstart: (e) => startDrag(e, { type: "task", task_id: live.id }, live.title),
    ondragend: endDrag
  }, [
    showTime ? h("span.time", fmtTime(live.scheduled_at, store.timeFormat)) : null,
    check,
    h("div.body", [
      h("div.title", live.title),
      meta.length ? h("div.meta", meta.flatMap((m, i) => (i ? [" · ", m] : [m]))) : null
    ]),
    (live.priority || 0) >= 2 ? h("span.flag", "!") : null
  ]);
}

export function taskSheet(store, id) {
  return taskEditor(store, { id });
}

// Quick capture. The server parses durations, dates and project keywords
// out of the text, the same as the web capture box.
export function captureDialog(store, initialText = "") {
  return dialog((close) => {
    const input = h("textarea", { value: initialText, autofocus: true, placeholder: "Call the dentist tomorrow 15m #home" });
    const button = h("button.btn-primary", { onclick: save }, "Add to inbox");
    async function save() {
      const text = input.value.trim();
      if (!text) return;
      button.disabled = true;
      if (await attempt(() => store.capture(text))) close(true);
      button.disabled = false;
    }
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        save();
      }
    });
    return h("div", [
      h("div.field", [h("label", "Capture"), input]),
      h("div.row", [button, h("span.hint", ["Enter to add, ", h("span.kbd", "Shift+Enter"), " for a new line"])])
    ]);
  }, { className: "capture" });
}
