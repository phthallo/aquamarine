// Task views shared by the web app and the desktop app. Every view turns the
// same task records (the API's JSON shape) into a DOM tree; the client
// supplies the callbacks that open a task, toggle it done, move it, or move
// the date range. No framework, no client-specific imports.
//
// Days and clock times follow the workspace timezone when one is given, as
// the Rails pages do, so a task scheduled at 18:00 reads 18:00 everywhere.

export const VIEWS = [
  ["list", "List"], ["kanban", "Kanban"], ["grid", "Grid"], ["planner", "Planner"], ["skyline", "Skyline"],
  ["stream", "Stream"], ["workload", "Workload"], ["matrix", "Matrix"], ["calendar", "Calendar"]
].map(([id, name]) => ({ id, name }));

export const VIEW_IDS = VIEWS.map((v) => v.id);

const COLUMNS = ["Backlog", "Next", "Doing", "Done"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WORKLOAD = [["XS", 15], ["S", 30], ["M", 60], ["L", 120], ["XL", Infinity]];
const RENDER = { list, kanban, grid, planner, skyline, stream, workload, matrix, calendar };

export function renderTaskView(view, tasks, options = {}) {
  const id = RENDER[view] ? view : "list";
  const ctx = {
    tz: validTimezone(options.timezone),
    projects: options.projects || [],
    weekStart: options.weekStart === "sunday" ? "sunday" : "monday",
    timeFormat: options.timeFormat || "24h",
    onOpen: options.onOpen,
    onToggle: options.onToggle,
    onMove: options.onMove,
    onAdd: options.onAdd,
    onNavigate: options.onNavigate
  };
  ctx.today = options.today || dayOf(new Date(), ctx.tz);
  ctx.anchor = options.anchor || ctx.today;
  return el(`div.view.view-${id}`, RENDER[id](tasks.filter((t) => t.parent_id == null), ctx));
}

// Views -------------------------------------------------------------------

function list(tasks, ctx) {
  const open = sortByDay(tasks.filter(notDone), ctx.tz);
  const weekEnd = endOfWeek(ctx.today, ctx.weekStart);
  const tomorrow = addDays(ctx.today, 1);
  const groups = [
    ["Overdue", (d) => d && d < ctx.today, null],
    ["Today", (d) => d === ctx.today, () => ({ due_on: ctx.today })],
    ["This week", (d) => d && d <= weekEnd, () => ({ due_on: tomorrow <= weekEnd ? tomorrow : ctx.today })],
    ["Later", (d) => d != null, () => ({ due_on: addDays(weekEnd, 1) })],
    ["No date", () => true, () => ({})]
  ];
  const sections = [];
  let rest = open;
  for (const [name, test, add] of groups) {
    const hit = rest.filter((t) => test(taskDay(t, ctx.tz)));
    rest = rest.filter((t) => !hit.includes(t));
    if (hit.length) sections.push(group(name, hit, ctx, add));
  }
  // With nothing open there is still one place to add a task.
  if (!sections.length) sections.push(group("No date", [], ctx, groups[4][2]));
  const done = recentlyDone(tasks, 20);
  if (done.length) sections.push(group("Done", done, ctx));
  return el("div.vlist", sections);
}

function kanban(tasks, ctx) {
  return board(COLUMNS.map((name, n) => {
    const cards = byPosition(tasks.filter((t) => (t.board_column ?? 0) === n));
    return column(name, cards, ctx, () => ({ board_column: n }));
  }));
}

// Columns share the width equally; the count is a CSS variable so the
// stylesheet can give each the same fraction and switch to a scrolling
// strip on narrow screens.
function board(columns, className = "") {
  return el("div.vboard", { class: className, style: `--cols: ${columns.length}` }, columns);
}

function grid(tasks, ctx) {
  const open = sortByDay(tasks.filter(notDone), ctx.tz);
  const groups = ctx.projects.map((p) => [p.name, open.filter((t) => t.project_id === p.id), () => ({ project_id: p.id })]);
  groups.push(["No project", open.filter((t) => !ctx.projects.some((p) => p.id === t.project_id)), () => ({ project_id: null })]);
  return el("div.vgrid", groups.map(([name, cards, patch]) => column(name, cards, ctx, patch)));
}

function planner(tasks, ctx) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(ctx.anchor, i));
  const range = `${dayLabel(days[0], ctx.today)} to ${dayLabel(days[6], ctx.today)}`;
  return [
    nav(ctx, range, addDays(ctx.anchor, -7), addDays(ctx.anchor, 7)),
    board(days.map((day) => {
      const cards = sortByDay(tasks.filter((t) => taskDay(t, ctx.tz) === day), ctx.tz);
      const head = el("span", { class: day === ctx.today ? "today" : "" }, [DAYS[parseYmd(day).getDay()], " ", el("b", String(parseYmd(day).getDate()))]);
      return column(head, cards, ctx, (t) => moveToDay(t, day, ctx.tz), { showDay: false });
    }), "days")
  ];
}

function skyline(tasks, ctx) {
  const open = sortByDay(tasks.filter(notDone), ctx.tz);
  const names = ["Today", "This week", "This month", "This year", "Someday"];
  // Where a task made in each column starts: today, tomorrow, after this
  // week, next month (unless that is next year), and no date.
  const december = parseYmd(ctx.today).getMonth() === 11;
  const days = [ctx.today, addDays(ctx.today, 1), addDays(endOfWeek(ctx.today, ctx.weekStart), 1), december ? null : nextMonth(ctx.today), null];
  return board(names.map((name, i) =>
    column(name, open.filter((t) => skylineBucket(t, ctx.today, ctx.weekStart, ctx.tz) === i), ctx, null, { showDay: i > 0 }, () => (days[i] ? { due_on: days[i] } : {}))));
}

function stream(tasks, ctx) {
  const open = sortByDay(tasks.filter(notDone), ctx.tz);
  const missed = open.filter((t) => { const d = taskDay(t, ctx.tz); return d && d < ctx.today; });
  const upcoming = open.filter((t) => { const d = taskDay(t, ctx.tz); return d && d >= ctx.today; });
  return board([
    column("Missed", missed, ctx),
    column("Upcoming", upcoming, ctx, null, {}, () => ({ due_on: ctx.today })),
    column("Completed", recentlyDone(tasks, 30), ctx, null, { showDay: false })
  ]);
}

function workload(tasks, ctx) {
  const open = sortByDay(tasks.filter(notDone), ctx.tz);
  const buckets = [...WORKLOAD.map(([size]) => size), "Unsized"];
  return board(buckets.map((size, i) => {
    const cards = open.filter((t) => workloadBucket(t) === i);
    const total = cards.reduce((sum, t) => sum + (t.duration_minutes || 0), 0);
    const head = el("span", [size, total ? el("small", minutes(total)) : null]);
    const sized = WORKLOAD[i] && (WORKLOAD[i][1] === Infinity ? 240 : WORKLOAD[i][1]);
    return column(head, cards, ctx, null, {}, () => (sized ? { duration_minutes: sized } : {}));
  }));
}

function matrix(tasks, ctx) {
  const open = sortByDay(tasks.filter(notDone), ctx.tz);
  const cells = [
    ["Urgent and important", true, true], ["Important", true, false],
    ["Urgent", false, true], ["Neither", false, false]
  ];
  return el("div.vmatrix", cells.map(([name, important, urgent]) => {
    const cards = open.filter((t) => isImportant(t) === important && isUrgent(t, ctx.today, ctx.tz) === urgent);
    return column(name, cards, ctx, (t) => matrixPatch(t, important, urgent, ctx));
  }));
}

function calendar(tasks, ctx) {
  const first = ctx.anchor.slice(0, 8) + "01";
  const d = parseYmd(first);
  const prev = ymd(new Date(d.getFullYear(), d.getMonth() - 1, 1));
  const next = ymd(new Date(d.getFullYear(), d.getMonth() + 1, 1));
  const startDow = ctx.weekStart === "sunday" ? 0 : 1;
  const lead = (d.getDay() - startDow + 7) % 7;
  const start = addDays(first, -lead);
  const cells = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  const byDay = new Map();
  for (const t of sortByDay(tasks, ctx.tz)) {
    const day = taskDay(t, ctx.tz);
    if (day) byDay.set(day, [...(byDay.get(day) || []), t]);
  }
  const heads = Array.from({ length: 7 }, (_, i) => el("div.vcal-head", DAYS[(startDow + i) % 7]));
  return [
    nav(ctx, `${MONTHS_LONG[d.getMonth()]} ${d.getFullYear()}`, prev, next),
    el("div.vcal", [
      heads,
      cells.map((day) => {
        const cell = el("div.vcal-day", {
          class: [day.slice(0, 7) !== first.slice(0, 7) ? "outside" : "", day === ctx.today ? "today" : ""].join(" "),
          onclick: ctx.onAdd ? (e) => { if (!e.target.closest(".vcard")) ctx.onAdd({ due_on: day }); } : null
        }, [
          el("div.n", String(parseYmd(day).getDate())),
          (byDay.get(day) || []).map((t) => card(t, ctx, { showDay: false, compact: true }))
        ]);
        dropZone(cell, ctx, (t) => moveToDay(t, day, ctx.tz));
        return cell;
      })
    ])
  ];
}

// Pieces ------------------------------------------------------------------

// `patch` moves a dropped task into the column; `add` gives the fields a
// task made here starts with. A column that takes drops takes new tasks
// the same way unless told otherwise.
function column(head, cards, ctx, patch, cardOptions, add = patch && (() => patch({}))) {
  const body = el("div.vcards", cards.length ? cards.map((t) => card(t, ctx, cardOptions)) : el("div.vnone"));
  const node = el("section.vcol", [
    el("h2", [typeof head === "string" ? el("span", head) : head, el("span.count", String(cards.length)), addButton(ctx, add)]),
    body
  ]);
  if (patch) dropZone(node, ctx, patch);
  addOnEmptySpace(body, ctx, add);
  return node;
}

function group(name, cards, ctx, add) {
  const node = el("section.vgroup", [
    el("h2", [name, el("span.count", String(cards.length)), addButton(ctx, add)]),
    cards.length ? cards.map((t) => card(t, ctx)) : el("div.vnone")
  ]);
  addOnEmptySpace(node, ctx, add);
  return node;
}

function addButton(ctx, add) {
  if (!ctx.onAdd || !add) return null;
  return el("button.vadd", { type: "button", "aria-label": "Add task", onclick: () => ctx.onAdd(add()) }, "+");
}

// Clicking the empty part of a column, not a card, also adds a task there.
function addOnEmptySpace(node, ctx, add) {
  if (!ctx.onAdd || !add) return;
  node.classList.add("addable");
  node.addEventListener("click", (e) => {
    if (e.target === node || e.target.classList.contains("vnone")) ctx.onAdd(add());
  });
}

function nav(ctx, label, back, forward) {
  const go = (to) => ctx.onNavigate?.(to);
  return el("div.vnav", [
    el("button.btn-quiet", { type: "button", "aria-label": "Back", onclick: () => go(back) }, "‹"),
    el("button.btn-quiet", { type: "button", onclick: () => go(ctx.today) }, "Today"),
    el("button.btn-quiet", { type: "button", "aria-label": "Forward", onclick: () => go(forward) }, "›"),
    el("span.range", label)
  ]);
}

function card(task, ctx, { showDay = true, compact = false } = {}) {
  const done = isDone(task);
  const day = taskDay(task, ctx.tz);
  const project = ctx.projects.find((p) => p.id === task.project_id);
  const meta = [];
  if (showDay && day) {
    const late = !done && day < ctx.today;
    meta.push(el("span", { class: late ? "late" : "" }, [dayLabel(day, ctx.today), task.scheduled_at ? ` ${time(task.scheduled_at, ctx.timeFormat, ctx.tz)}` : ""]));
  }
  if (task.duration_minutes) meta.push(el("span", minutes(task.duration_minutes)));
  if (project && !compact) meta.push(el("span.chip.proj", { class: project.color ? `c-${project.color}` : "" }, project.name));
  if (!compact) for (const tag of task.tags || []) meta.push(el("span.chip.tag", tag));

  const check = el("button.check-btn", {
    type: "button", class: done ? "on" : "", "aria-label": done ? "Reopen" : "Done",
    onclick: (e) => { e.stopPropagation(); ctx.onToggle?.(task); }
  }, "✓");
  const node = el("div.vcard", {
    class: [done ? "done" : "", compact ? "compact" : ""].join(" "),
    draggable: ctx.onMove ? "true" : null,
    "data-id": task.id,
    onclick: () => ctx.onOpen?.(task)
  }, [
    check,
    el("div.vbody", [
      el("div.vtitle", [task.title, (task.priority || 0) >= 2 ? el("span.prio", { class: task.priority === 3 ? "p3" : "" }, "!".repeat(task.priority - 1)) : null]),
      meta.length ? el("div.vmeta", meta) : null
    ])
  ]);
  if (ctx.onMove) {
    node.addEventListener("dragstart", (e) => {
      dragged = task;
      node.classList.add("dragging");
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", task.id);
      // Lets the app's panes take the card as a task widget.
      e.dataTransfer.setData("application/x-aquamarine-task", task.id);
    });
    node.addEventListener("dragend", () => { dragged = null; node.classList.remove("dragging"); });
  }
  return node;
}

let dragged = null;

function dropZone(node, ctx, patchFor) {
  if (!ctx.onMove) return;
  node.addEventListener("dragover", (e) => {
    if (!dragged) return;
    e.preventDefault();
    node.classList.add("over");
  });
  node.addEventListener("dragleave", (e) => {
    if (!node.contains(e.relatedTarget)) node.classList.remove("over");
  });
  node.addEventListener("drop", (e) => {
    e.preventDefault();
    node.classList.remove("over");
    const task = dragged;
    dragged = null;
    const patch = task && patchFor(task);
    if (patch) ctx.onMove(task, patch);
  });
}

// Buckets and patches -----------------------------------------------------

// The day a task belongs to: its due date, else the day it is scheduled on.
export function taskDay(task, tz) {
  if (task.due_on) return task.due_on;
  if (task.scheduled_at) {
    const d = new Date(task.scheduled_at);
    if (!Number.isNaN(d.getTime())) return dayOf(d, tz);
  }
  return null;
}

export function isUrgent(task, today, tz) {
  const day = taskDay(task, tz);
  return day != null && day <= addDays(today, 2);
}

export function isImportant(task) {
  return (task.priority || 0) >= 2;
}

// 0 today or overdue, 1 this week, 2 this month, 3 this year, 4 later or no date.
export function skylineBucket(task, today, weekStart = "monday", tz) {
  const day = taskDay(task, tz);
  if (day == null) return 4;
  if (day <= today) return 0;
  if (day <= endOfWeek(today, weekStart)) return 1;
  if (day.slice(0, 7) === today.slice(0, 7)) return 2;
  if (day.slice(0, 4) === today.slice(0, 4)) return 3;
  return 4;
}

// 0 XS (15 min or less), 1 S, 2 M, 3 L, 4 XL, 5 unsized.
export function workloadBucket(task) {
  const m = task.duration_minutes;
  if (!m) return 5;
  return WORKLOAD.findIndex(([, max]) => m <= max);
}

// Moves a task to a day, keeping its clock time when it is scheduled.
export function moveToDay(task, day, tz) {
  if (task.scheduled_at) {
    const at = new Date(task.scheduled_at);
    const { hour, minute } = wallClock(at, tz);
    return { scheduled_at: instant(day, hour, minute, tz).toISOString(), due_on: task.due_on ? day : null };
  }
  return { due_on: day };
}

function matrixPatch(task, important, urgent, ctx) {
  const patch = { priority: important ? Math.max(task.priority || 0, 2) : Math.min(task.priority || 0, 1) };
  const urgentNow = isUrgent(task, ctx.today, ctx.tz);
  if (urgent && !urgentNow) Object.assign(patch, moveToDay(task, ctx.today, ctx.tz));
  if (!urgent && urgentNow) Object.assign(patch, moveToDay(task, addDays(ctx.today, 7), ctx.tz));
  return patch;
}

// The API calls a move needs: the Done column completes, leaving it reopens.
export function planMove(task, patch) {
  if (patch.board_column === 3 && !isDone(task)) return [["complete"]];
  if (isDone(task) && patch.board_column != null && patch.board_column < 3) return [["reopen"], ["update", patch]];
  return [["update", patch]];
}

// Dates and text ----------------------------------------------------------

export function ymd(d) {
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

export function parseYmd(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function nextMonth(s) {
  const d = parseYmd(s);
  return ymd(new Date(d.getFullYear(), d.getMonth() + 1, 1));
}

export function addDays(s, n) {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
}

export function endOfWeek(today, weekStart) {
  const dow = parseYmd(today).getDay();
  const last = weekStart === "sunday" ? 6 : 0;
  return addDays(today, (last - dow + 7) % 7);
}

export function dayLabel(day, today) {
  if (day === today) return "Today";
  if (day === addDays(today, 1)) return "Tomorrow";
  if (day === addDays(today, -1)) return "Yesterday";
  const d = parseYmd(day);
  const base = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return day.slice(0, 4) === today.slice(0, 4) ? base : `${base} ${d.getFullYear()}`;
}

function validTimezone(tz) {
  if (!tz) return undefined;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return undefined;
  }
}

// Wall clock of an instant in a timezone (the browser's when tz is unset).
function wallClock(d, tz) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const o = {};
  for (const p of f.formatToParts(d)) o[p.type] = Number(p.value);
  return { year: o.year, month: o.month, day: o.day, hour: o.hour % 24, minute: o.minute };
}

function dayOf(d, tz) {
  const w = wallClock(d, tz);
  return `${w.year}-${two(w.month)}-${two(w.day)}`;
}

// The instant whose wall clock in tz is the given day and time.
function instant(day, hour, minute, tz) {
  const [y, m, d] = day.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, hour, minute);
  const w = wallClock(new Date(guess), tz);
  const seen = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
  return new Date(guess - (seen - guess));
}

function time(iso, timeFormat, tz) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const { hour, minute } = wallClock(d, tz);
  if (timeFormat === "12h") return `${hour % 12 || 12}:${two(minute)} ${hour < 12 ? "am" : "pm"}`;
  return `${two(hour)}:${two(minute)}`;
}

function minutes(m) {
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

function two(n) {
  return String(n).padStart(2, "0");
}

function isDone(t) { return t.status === "done"; }
function notDone(t) { return t.status !== "done"; }

function recentlyDone(tasks, limit) {
  return tasks.filter(isDone).sort((a, b) => (b.completed_at || "").localeCompare(a.completed_at || "")).slice(0, limit);
}

function byPosition(tasks) {
  return [...tasks].sort((a, b) => (a.position || 0) - (b.position || 0) || (a.created_at || "").localeCompare(b.created_at || ""));
}

function sortByDay(tasks, tz) {
  return [...tasks].sort((a, b) => {
    const da = taskDay(a, tz) || "9999";
    const db = taskDay(b, tz) || "9999";
    return da.localeCompare(db) || (a.scheduled_at || "").localeCompare(b.scheduled_at || "") || (a.position || 0) - (b.position || 0);
  });
}

// Builds an element: el("div.vcard", { onclick }, children). Children may
// be strings, nodes, arrays or null.
export function el(tag, attrs = {}, ...children) {
  if (typeof attrs === "string" || attrs instanceof Node || Array.isArray(attrs)) {
    children.unshift(attrs);
    attrs = {};
  }
  const [name, ...classes] = tag.split(".");
  const node = document.createElement(name || "div");
  if (classes.length) node.className = classes.join(" ");
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false || value === "") continue;
    if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2), value);
    else if (key === "class") node.className = [node.className, value].filter(Boolean).join(" ").trim();
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}
