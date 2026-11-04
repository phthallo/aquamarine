// Task filters shared by the web app and the desktop app. A filter is a
// plain object, so the global one can be saved as a workspace preference
// and a local one can live in the pane or tab it was set on.
// A bare specifier: the importmap pins it on the web, the Vite alias on desktop.
import { el, taskDay } from "views/task_views";

export const EMPTY_FILTER = Object.freeze({ status: "open", tag: "", project_id: "", from: "", to: "", priority: "", text: "" });

const STATUSES = [["open", "Open"], ["all", "All"], ["inbox", "Inbox"], ["planned", "Planned"], ["done", "Done"]];
const PRIORITIES = [["", "Any priority"], ["1", "Low and up"], ["2", "Medium and up"], ["3", "High"]];

export function normalizeFilter(filter) {
  const out = { ...EMPTY_FILTER };
  for (const key of Object.keys(EMPTY_FILTER)) if (filter && filter[key] != null) out[key] = String(filter[key]);
  if (!STATUSES.some(([id]) => id === out.status)) out.status = "open";
  return out;
}

export function filterActive(filter) {
  const f = normalizeFilter(filter);
  return Object.keys(EMPTY_FILTER).some((key) => f[key] !== EMPTY_FILTER[key]);
}

export function filterTasks(tasks, filter, tz) {
  const f = normalizeFilter(filter);
  const text = f.text.trim().toLowerCase();
  const priority = Number(f.priority) || 0;
  return tasks.filter((t) => {
    if (f.status === "open" ? t.status === "done" : f.status !== "all" && t.status !== f.status) return false;
    if (f.tag && !(t.tags || []).includes(f.tag)) return false;
    if (f.project_id && t.project_id !== f.project_id) return false;
    if (priority && (t.priority || 0) < priority) return false;
    if (f.from || f.to) {
      const day = taskDay(t, tz);
      if (!day || (f.from && day < f.from) || (f.to && day > f.to)) return false;
    }
    if (text && !haystack(t).includes(text)) return false;
    return true;
  });
}

function haystack(t) {
  return [t.title, t.notes, t.location, t.category, ...(t.tags || [])].filter(Boolean).join("\n").toLowerCase();
}

// The bar of controls. `onChange` gets the whole filter after every edit.
export function filterBar(filter, { projects = [], tags = [], onChange }) {
  const f = normalizeFilter(filter);
  const change = (key) => (e) => onChange({ ...f, [key]: e.target.value });
  const select = (key, options, label) => el("select", { "aria-label": label, onchange: change(key) },
    options.map(([v, name]) => el("option", { value: v, selected: f[key] === v }, name)));
  const node = el("div.vfilter", { class: filterActive(f) ? "active" : "" }, [
    el("input", { type: "search", placeholder: "Search", "aria-label": "Search tasks", value: f.text, oninput: change("text") }),
    select("status", STATUSES, "Status"),
    select("tag", [["", "Any tag"], ...tags.map((t) => [t, `#${t}`])], "Tag"),
    select("project_id", [["", "Any project"], ...projects.map((p) => [p.id, p.name])], "Project"),
    select("priority", PRIORITIES, "Priority"),
    el("input", { type: "date", "aria-label": "From", value: f.from, onchange: change("from") }),
    el("input", { type: "date", "aria-label": "To", value: f.to, onchange: change("to") }),
    filterActive(f) ? el("button.btn-quiet.small", { type: "button", onclick: () => onChange({ ...EMPTY_FILTER }) }, "Clear") : null
  ]);
  return node;
}

// Redraws keep the caret in the search box so typing is not interrupted.
export function redrawKeepingSearch(root, redraw) {
  const search = root.querySelector(".vfilter input[type=search]");
  const caret = search && document.activeElement === search ? search.selectionStart : null;
  redraw();
  if (caret == null) return;
  const next = root.querySelector(".vfilter input[type=search]");
  if (!next) return;
  next.focus();
  next.setSelectionRange(caret, caret);
}

export function tagNames(tasks) {
  const names = new Set();
  for (const t of tasks) for (const name of t.tags || []) names.add(name);
  return [...names].sort();
}
