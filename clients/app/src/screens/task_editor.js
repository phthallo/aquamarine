import { h, replace, attempt, dialog, confirm, debounce } from "../dom.js";
import { sharedFields } from "./fields.js";

const PRIORITIES = [["0", "None"], ["1", "Low"], ["2", "Medium"], ["3", "High"]];
const REPEATS = [["", "Never"], ["daily", "Daily"], ["weekdays", "Weekdays"], ["weekly", "Weekly"], ["monthly", "Monthly"]];

// Edits one task, or makes one from `patch` (the fields a view gave it
// from where the click was). While the title is typed the server parses
// it with the capture rules and fills the fields the person has not set by
// hand; the title is saved without the parsed fragments.
export function taskEditor(store, { id = null, patch = {} } = {}) {
  const existing = id ? store.tasks.get(id) : null;
  if (id && !existing) return dialog(() => h("p.muted", "This task was deleted."), { className: "task-editor" });

  const task = existing
    ? { ...existing, tags: [...(existing.tags || [])] }
    : { title: "", notes: "", priority: 0, tags: [], due_on: null, scheduled_at: null, duration_minutes: null, project_id: null, recurrence: null, location: "", category: "", ...patch };
  const touched = new Set(Object.keys(patch));
  let parsed = null;
  let subtasks = [];
  let pendingSubtasks = [];

  return dialog((close) => {
    const form = h("form.stack", { novalidate: true });
    const fields = {};

    const field = (key, label, input, extra) => {
      fields[key] = input;
      input.id = `task-${key}`;
      input.addEventListener("input", () => touched.add(key));
      return h("div.field", [h("label", { for: input.id }, label), input, extra]);
    };
    const text = (key, attrs = {}) => h("input", { type: "text", value: task[key] ?? "", ...attrs });
    const select = (key, options) => h("select", options.map(([v, name]) => h("option", { value: v, selected: String(task[key] ?? "") === v }, name)));

    const title = h("input", { type: "text", value: task.title, placeholder: "Call mum tomorrow at 5pm #family", autofocus: true, maxlength: 300, autocomplete: "off" });
    const saveAs = h("div.save-as");
    const project = select("project_id", [["", "No project"], ...[...store.projects.values()].map((p) => [p.id, p.name])]);
    const scheduled = h("input", { type: "datetime-local", value: toLocalInput(task.scheduled_at) });
    const duration = h("input", { type: "number", min: 1, max: 1440, value: task.duration_minutes ?? "" });
    const priority = select("priority", PRIORITIES);
    const repeat = select("recurrence", REPEATS);
    // The same tags, category and date fields notes have; the date is the due date.
    const shared = sharedFields(store, { tags: task.tags, category: task.category, date: task.due_on }, {
      prefix: "task",
      date: "Due",
      onChange: (key) => touched.add({ tags: "tags", category: "category", date: "due_on" }[key])
    });
    const { tags, category, date: due } = shared.inputs;
    const location = text("location", { autocomplete: "off" });
    const notes = h("textarea", { rows: 2 }, task.notes || "");
    const subtaskList = h("ul.subtasks");
    const subtaskInput = h("input", { type: "text", placeholder: "Add a subtask", autocomplete: "off" });
    const status = h("span.muted");

    async function parseNow() {
      const raw = title.value.trim();
      if (!raw || parsed?.raw === raw) return;
      let result;
      try {
        result = await store.api.parse(raw);
      } catch {
        return; // the fields stay editable by hand
      }
      if (title.value.trim() !== raw) return;
      parsed = { raw, ...result };
      applyParsed();
    }
    const parse = debounce(parseNow, 300);
    title.addEventListener("input", () => { parsed = null; saveAs.textContent = ""; parse(); });

    function applyParsed() {
      saveAs.textContent = parsed.title !== parsed.raw ? `Saved as “${parsed.title}”` : "";
      const set = (key, input, value) => { if (!touched.has(key)) input.value = value; };
      if (parsed.due_on) set("due_on", due, parsed.due_on);
      if (parsed.scheduled_at) set("scheduled_at", scheduled, toLocalInput(parsed.scheduled_at));
      if (parsed.duration_minutes) set("duration_minutes", duration, parsed.duration_minutes);
      if (parsed.priority) set("priority", priority, String(parsed.priority));
      if (parsed.project_id) set("project_id", project, parsed.project_id);
      if (parsed.recurrence) set("recurrence", repeat, parsed.recurrence);
      if (parsed.location) set("location", location, parsed.location);
      if (parsed.tags.length && !touched.has("tags")) tags.value = [...new Set([...task.tags, ...parsed.tags])].join(", ");
    }

    function attrs() {
      const raw = title.value.trim();
      const { tags, category } = shared.values();
      return {
        title: parsed && parsed.raw === raw ? parsed.title : raw,
        notes: notes.value,
        due_on: due.value || null,
        scheduled_at: scheduled.value ? new Date(scheduled.value).toISOString() : null,
        duration_minutes: duration.value ? Number(duration.value) : null,
        priority: Number(priority.value),
        project_id: project.value || null,
        recurrence: repeat.value || null,
        tags,
        category,
        location: location.value.trim()
      };
    }

    async function save() {
      if (!title.value.trim()) {
        title.focus();
        return;
      }
      parse.cancel();
      status.textContent = "Saving";
      // Enter inside the debounce window: parse first so fragments still get their fields.
      await parseNow();
      const ok = await attempt(async () => {
        // A view's placement (board column, matrix cell) has no control here.
        const saved = id ? await store.updateTask(id, attrs()) : await store.createTask({ ...patch, ...attrs() });
        for (const line of pendingSubtasks) await store.createTask({ title: line, parent_id: saved.id });
      });
      status.textContent = "";
      if (ok) close(true);
    }

    function drawSubtasks() {
      const rows = [
        ...subtasks.map((s) => h("li", { class: s.status === "done" ? "done" : "" }, [
          h("input", { type: "checkbox", checked: s.status === "done", "aria-label": s.title, onchange: () => attempt(async () => {
            const next = s.status === "done" ? await store.reopenTask(s.id) : await store.completeTask(s.id);
            subtasks = subtasks.map((x) => (x.id === s.id ? next : x));
            drawSubtasks();
          }) }),
          h("span", s.title),
          h("button.btn-quiet.small", { type: "button", "aria-label": `Remove ${s.title}`, onclick: () => attempt(async () => {
            await store.deleteTask(s.id);
            subtasks = subtasks.filter((x) => x.id !== s.id);
            drawSubtasks();
          }) }, "×")
        ])),
        ...pendingSubtasks.map((line, i) => h("li", [
          h("input", { type: "checkbox", disabled: true }),
          h("span", line),
          h("button.btn-quiet.small", { type: "button", "aria-label": `Remove ${line}`, onclick: () => { pendingSubtasks.splice(i, 1); drawSubtasks(); } }, "×")
        ]))
      ];
      replace(subtaskList, rows);
    }

    async function addSubtask() {
      const line = subtaskInput.value.trim();
      if (!line) return;
      subtaskInput.value = "";
      if (id) {
        let made;
        if (await attempt(async () => { made = await store.createTask({ title: line, parent_id: id }); })) subtasks.push(made);
      } else {
        pendingSubtasks.push(line);
      }
      drawSubtasks();
    }
    subtaskInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        addSubtask();
      }
    });

    if (id) {
      store.api.task(id).then((full) => {
        subtasks = full.subtasks || [];
        drawSubtasks();
      }).catch(() => {});
    }

    form.addEventListener("submit", (e) => { e.preventDefault(); save(); });
    form.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        save();
      }
    });

    const done = existing?.status === "done";
    replace(form,
      h("h2", id ? "Task" : "New task"),
      field("title", "Title", title, saveAs),
      h("div.form-grid", [
        shared.fields[2],
        field("scheduled_at", "Scheduled", scheduled),
        field("duration_minutes", "Minutes", duration),
        field("priority", "Priority", priority),
        field("project_id", "Project", project),
        field("recurrence", "Repeat", repeat),
        shared.fields[0],
        shared.fields[1],
        field("location", "Location", location)
      ]),
      field("notes", "Notes", notes),
      h("div.field", [
        h("label", { for: "task-subtask" }, "Subtasks"),
        subtaskList,
        Object.assign(subtaskInput, { id: "task-subtask" })
      ]),
      shared.lists,
      h("div.form-actions", [
        h("button.btn-primary", { type: "submit" }, "Save"),
        existing ? h("button.btn", { type: "button", onclick: () => attempt(() => (done ? store.reopenTask(id) : store.completeTask(id))).then((ok) => ok && close(true)) }, done ? "Reopen" : "Done") : null,
        existing ? h("button.btn-quiet", { type: "button", onclick: async () => {
          if (await confirm(`Delete “${existing.title}”?`, { body: "Its subtasks are deleted too.", action: "Delete", danger: true })) {
            if (await attempt(() => store.deleteTask(id))) close(true);
          }
        } }, "Delete") : null,
        h("button.btn-quiet", { type: "button", onclick: () => close(null) }, "Cancel"),
        status
      ])
    );
    drawSubtasks();
    return form;
  }, { className: "task-editor" });
}

// A datetime-local value in the device's clock, or blank.
function toLocalInput(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const two = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
}
