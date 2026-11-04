import { h, replace, attempt, dialog } from "../dom.js";
import { fmtRelative, isoDate } from "../format.js";
import { render, outline, linkTargets } from "../markdown.js";
import { taskRow } from "./tasks.js";
import { viewsScreen } from "./views.js";
import { taskDay } from "views/task_views";

// Widgets for the panes around the main view. Each takes the store, the
// shell's nav, the widget's saved config and `view`, a function returning
// what the active tab shows (its route and page id), and returns an element
// with an update function.
//
// `needs` names a record the person picks when adding the widget. `icon`
// is the widget's Lucide icon as SVG path data (ISC licence).
export const WIDGETS = [
  { kind: "toc", name: "Table of contents", icon: "M3 12h.01M3 18h.01M3 6h.01M8 12h13M8 18h13M8 6h13", build: tocWidget },
  { kind: "links", name: "Links", icon: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71", build: linksWidget },
  { kind: "tags", name: "Tags", icon: "M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42zM7.5 7.5h.01", build: tagsWidget },
  { kind: "calendar", name: "Calendar", icon: "M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z", build: calendarWidget },
  { kind: "tasks", name: "Task list", icon: "M3 17l2 2 4-4M3 7l2 2 4-4M13 6h8M13 12h8M13 18h8", build: tasksWidget },
  { kind: "note", name: "Note", icon: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7zM14 2v4a2 2 0 0 0 2 2h4M10 9H8M16 13H8M16 17H8", needs: "page", build: noteWidget },
  { kind: "task", name: "Task", icon: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0zM9 12l2 2 4-4", needs: "task", build: taskWidget },
  { kind: "routine", name: "Routine", icon: "M17 2l4 4-4 4M3 11v-1a4 4 0 0 1 4-4h14M7 22l-4-4 4-4M21 13v1a4 4 0 0 1-4 4H3", needs: "routine", build: routineWidget },
  { kind: "counts", name: "Counts", icon: "M4 9h16M4 15h16M10 3L8 21M16 3l-2 18", build: countsWidget },
  { kind: "recent", name: "Recent pages", icon: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5M12 7v5l4 2", build: recentWidget }
];

export function widgetByKind(kind) {
  return WIDGETS.find((w) => w.kind === kind) || null;
}

export function widgetIcon(def) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", def.icon);
  svg.append(path);
  return svg;
}

// The title shown in a widget's header: the record's name where one is picked.
export function widgetTitle(store, widget) {
  const def = widgetByKind(widget.kind);
  if (!def) return widget.kind;
  if (def.needs === "page") return store.pages.get(widget.page_id)?.title || def.name;
  if (def.needs === "task") return store.tasks.get(widget.task_id)?.title || def.name;
  if (def.needs === "routine") return store.routines.get(widget.routine_id)?.name || def.name;
  return def.name;
}

// Asks which page, task or routine a widget shows. Resolves with the
// config fields to save, or null.
export function pickRecord(store, needs) {
  const items = needs === "page" ? store.pageList.map((p) => ({ id: p.id, label: p.title, field: "page_id" }))
    : needs === "task" ? store.openTasks.map((t) => ({ id: t.id, label: t.title, field: "task_id" }))
    : store.routineList.map((r) => ({ id: r.id, label: r.name, field: "routine_id" }));
  return dialog((close) => {
    const input = h("input", { type: "search", placeholder: "Search", autofocus: true, "aria-label": "Search" });
    const list = h("ul");
    const draw = () => {
      const q = input.value.trim().toLowerCase();
      const shown = items.filter((i) => !q || i.label.toLowerCase().includes(q)).slice(0, 12);
      replace(list, shown.length
        ? shown.map((i) => h("li", { onclick: () => close({ [i.field]: i.id }) }, i.label))
        : h("li.none", items.length ? "Nothing matches" : `No ${needs}s yet`));
    };
    input.addEventListener("input", draw);
    draw();
    return [input, list];
  }, { className: "palette" });
}

const empty = (text) => h("div.empty", text);

function activePage(store, view) {
  const id = view().pageId;
  return id ? store.pages.get(id) || null : null;
}

// Loads the page body once so the outline and links can read it.
function ensureBody(store, page, update) {
  if (!page || page.body != null || page.loading) return;
  page.loading = true;
  attempt(() => store.loadPage(page.id)).then(update);
}

function tocWidget(store, nav, config, view) {
  const el = h("div.widget-body");
  function update() {
    const page = activePage(store, view);
    if (!page) return replace(el, empty("No note open."));
    ensureBody(store, page, update);
    const heads = page.body == null ? [] : outline(page.body);
    replace(el, heads.length
      ? h("nav.toc", heads.map((hd, i) => h("a", { href: "#", class: `l${hd.level}`, onclick: (e) => {
        e.preventDefault();
        document.querySelectorAll(".workspace .main .doc .prose h1, .workspace .main .doc .prose h2, .workspace .main .doc .prose h3")[i]?.scrollIntoView({ block: "start", behavior: "smooth" });
      } }, hd.text)))
      : empty(page.body == null ? "Loading" : "No headings yet."));
  }
  update();
  return { el, update };
}

function linksWidget(store, nav, config, view) {
  const el = h("div.widget-body");
  function update() {
    const page = activePage(store, view);
    if (!page) return replace(el, empty("No note open."));
    ensureBody(store, page, update);
    const out = page.body != null ? [...linkTargets(page.body)] : (page.links || []).map((t) => t.toLowerCase());
    const title = page.title.trim().toLowerCase();
    const targets = (p) => (p.body != null ? linkTargets(p.body) : new Set((p.links || []).map((t) => t.toLowerCase())));
    const back = [...store.pages.values()].filter((p) => p.id !== page.id && targets(p).has(title)).sort((a, b) => a.title.localeCompare(b.title));
    const link = (label, target) => h("a", { href: "#", class: target ? "" : "missing", onclick: (e) => { e.preventDefault(); target ? nav.page(target.id) : nav.newPage(label); } }, target?.title || label);
    replace(el,
      h("h3", `Links out ${out.length}`),
      out.length ? out.map((t) => link(t, store.pageByTitle(t))) : empty("None"),
      h("h3", `Linked from ${back.length}`),
      back.length ? back.map((p) => link(p.title, p)) : empty("None")
    );
  }
  update();
  return { el, update };
}

function tagsWidget(store, nav, config, view, { openTab }) {
  const el = h("div.widget-body");
  function update() {
    const counts = new Map();
    for (const t of store.tasks.values()) for (const name of t.tags || []) counts.set(name, (counts.get(name) || 0) + 1);
    for (const p of store.pages.values()) for (const name of p.tags || []) counts.set(name, (counts.get(name) || 0) + 1);
    const names = [...counts.keys()].sort();
    replace(el, names.length
      ? h("div.tag-cloud", names.map((name) => h("button.tag", { onclick: () => openTab("tasks/list", { filter: { tag: name } }) }, [`#${name}`, h("span.count", String(counts.get(name)))])))
      : empty("No tags yet."));
  }
  update();
  return { el, update };
}

function calendarWidget(store, nav, config, view, { openTab }) {
  const el = h("div.widget-body");
  let month = (store.today?.date || isoDate(new Date())).slice(0, 7);
  function update() {
    const today = store.today?.date || isoDate(new Date());
    const [y, m] = month.split("-").map(Number);
    const first = new Date(y, m - 1, 1);
    const weekStart = store.pref("week_start") === "sunday" ? 0 : 1;
    const lead = (first.getDay() - weekStart + 7) % 7;
    const days = new Date(y, m, 0).getDate();
    const busy = new Set();
    for (const t of store.tasks.values()) if (t.status !== "done") { const d = taskDay(t, store.pref("timezone")); if (d) busy.add(d); }
    const cells = [];
    for (let i = 0; i < lead; i++) cells.push(h("span"));
    for (let d = 1; d <= days; d++) {
      const ymd = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      cells.push(h("button", { class: [ymd === today ? "today" : "", busy.has(ymd) ? "busy" : ""].join(" ").trim(), onclick: () => openTab("tasks/list", { filter: { from: ymd, to: ymd } }) }, String(d)));
    }
    const names = weekStart === 0 ? ["S", "M", "T", "W", "T", "F", "S"] : ["M", "T", "W", "T", "F", "S", "S"];
    replace(el,
      h("div.cal-head", [
        h("button.icon-btn", { "aria-label": "Back", onclick: () => { month = shiftMonth(month, -1); update(); } }, "‹"),
        h("span", first.toLocaleDateString(undefined, { month: "long", year: "numeric" })),
        h("button.icon-btn", { "aria-label": "Forward", onclick: () => { month = shiftMonth(month, 1); update(); } }, "›")
      ]),
      h("div.cal-grid", [names.map((n) => h("span.dow", n)), cells])
    );
  }
  update();
  return { el, update };
}

function shiftMonth(month, by) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(y, m - 1 + by, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function tasksWidget(store, nav, config, view, { save }) {
  const screen = viewsScreen(store, nav, config.view || "list", {
    scope: "local",
    compact: true,
    filter: config.filter,
    onFilter: (filter) => { config.filter = filter; save(); },
    onView: (view) => { config.view = view; save(); }
  });
  return { el: h("div.widget-body.tasks", screen.el), update: screen.update };
}

function noteWidget(store, nav, config) {
  const el = h("div.widget-body");
  function update() {
    const page = store.pages.get(config.page_id);
    if (!page) return replace(el, empty("This note was deleted."));
    ensureBody(store, page, update);
    const prose = h("div.prose");
    if (page.body != null) prose.innerHTML = render(page.body, { exists: (t) => store.pageByTitle(t) != null });
    prose.addEventListener("click", (e) => {
      const link = e.target.closest("a");
      if (!link || link.dataset.wiki == null) return;
      e.preventDefault();
      const target = store.pageByTitle(link.dataset.wiki);
      target ? nav.page(target.id) : nav.newPage(link.dataset.wiki);
    });
    replace(el, page.body == null ? empty("Loading") : page.body.trim() ? prose : empty("Empty note."),
      h("a.open", { href: "#", onclick: (e) => { e.preventDefault(); nav.page(page.id); } }, "Open"));
  }
  update();
  return { el, update };
}

function taskWidget(store, nav, config) {
  const el = h("div.widget-body");
  function update() {
    const task = store.tasks.get(config.task_id);
    replace(el, task ? taskRow(store, task, { showDue: true }) : empty("This task is done or was deleted."));
  }
  update();
  return { el, update };
}

function routineWidget(store, nav, config) {
  const el = h("div.widget-body");
  function update() {
    const routine = store.routines.get(config.routine_id);
    if (!routine) return replace(el, empty("This routine was deleted."));
    replace(el,
      h("ol.steps", (routine.steps || []).map((s) => h("li", [s.icon ? `${s.icon} ` : "", s.name]))),
      h("button.btn.small", { onclick: () => nav.routine(routine.id) }, "Start")
    );
  }
  update();
  return { el, update };
}

function countsWidget(store, nav, config, view, { openTab }) {
  const el = h("div.widget-body");
  function update() {
    const today = store.today?.date || isoDate(new Date());
    const tz = store.pref("timezone");
    const open = store.openTasks;
    const dueToday = open.filter((t) => taskDay(t, tz) === today).length;
    const overdue = open.filter((t) => { const d = taskDay(t, tz); return d && d < today; }).length;
    const count = (n, label, route, filter) => h("button.count", { onclick: () => openTab(route, filter ? { filter } : {}) }, [h("b", String(n)), label]);
    replace(el, h("div.counts", [
      count(store.inbox.length, "Inbox", "inbox"),
      count(dueToday, "Today", "tasks/list", { from: today, to: today }),
      count(overdue, "Overdue", "tasks/list", { to: fmtPrev(today) }),
      count(open.length, "Open", "tasks/list"),
      count(store.pageList.length, "Pages", "pages")
    ]));
  }
  update();
  return { el, update };
}

function fmtPrev(ymd) {
  const d = new Date(`${ymd}T00:00:00`);
  d.setDate(d.getDate() - 1);
  return isoDate(d);
}

function recentWidget(store, nav) {
  const el = h("div.widget-body");
  function update() {
    const pages = store.pageList.slice(0, 8);
    replace(el, pages.length
      ? pages.map((p) => h("a.recent", { href: "#", onclick: (e) => { e.preventDefault(); nav.page(p.id); } }, [h("span", p.title), h("span.when", fmtRelative(p.updated_at))]))
      : empty("No pages yet."));
  }
  update();
  return { el, update };
}
