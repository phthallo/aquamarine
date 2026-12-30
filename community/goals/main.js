// Goals: what the person is working towards, with progress from tasks and
// time, and a Time view of where the hours went.
// Goals view paths: "" (active goals and the weekly review), "new", "<id>"
// and "<id>/edit". Time view paths: "" (this week), "last-week", "30-days"
// and "year".
//
// A goal counts the tasks in its project, or with no project the tasks with
// its tag. Its time is the project's minutes in the time report, or the
// tag's. Days and weeks are this device's, weeks starting on Monday.
const GOALS = "goals";
const REVIEWS = "reviews";
const PAGE = 500;
const PROJECT_REF = /^aquamarine\/project-([0-9a-f-]{36})$/;
const CHART_WEEKS = 8;
const OPEN_TASKS = 50;
const WORKFLOW = "weekly_review";

const { html } = aquamarine.ui;

// Field errors of the last save of a form, by path; shown once.
const problems = new Map();
// What was typed in a form whose save was refused, by path. Leaving the
// form drops it.
const drafts = new Map();

// Records ------------------------------------------------------------------

async function listAll(collection) {
  const out = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await aquamarine.records.list(collection, { limit: PAGE, offset });
    out.push(...page);
    if (page.length < PAGE) return out;
  }
}

async function getOrNull(collection, id) {
  return aquamarine.records.get(collection, id).catch((e) => {
    if (e.message === "not found") return null;
    throw e;
  });
}

const byPosition = (a, b) => (a.data.position ?? 1e9) - (b.data.position ?? 1e9) || a.data.title.localeCompare(b.data.title);

// Dates --------------------------------------------------------------------

function ymd(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

const today = () => ymd(new Date());

function asDate(day) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function addDays(day, n) {
  const date = asDate(day);
  date.setDate(date.getDate() + n);
  return ymd(date);
}

const weekStart = (day) => addDays(day, -((asDate(day).getDay() + 6) % 7));
const daysBetween = (a, b) => Math.round((asDate(b) - asDate(a)) / 86400000);
// Dates follow the workspace's date format (workspace.dateFormat), never the
// device locale; each view and widget loads it before drawing.
let dateFormat = "day_month";
async function loadDateFormat() {
  dateFormat = await Promise.resolve().then(() => aquamarine.workspace.dateFormat()).catch(() => "day_month");
}
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const two = (n) => String(n).padStart(2, "0");
// "8 Mar" or "Mar 8"; the numeric formats give the whole date.
function formatDay(day, { long = false, year = false } = {}) {
  const [y, m, d] = day.split("-").map(Number);
  if (dateFormat === "dmy") return `${two(d)}/${two(m)}/${y}`;
  if (dateFormat === "mdy") return `${two(m)}/${two(d)}/${y}`;
  if (dateFormat === "iso") return day;
  const month = long ? MONTHS[m - 1] : MONTHS[m - 1].slice(0, 3);
  if (dateFormat === "month_day") return year ? `${month} ${d}, ${y}` : `${month} ${d}`;
  return year ? `${d} ${month} ${y}` : `${d} ${month}`;
}
const shortDay = (day) => formatDay(day);
const longDay = (day) => formatDay(day, { long: true, year: true });

// Progress -----------------------------------------------------------------

function hours(minutes) {
  const m = Math.round(minutes);
  if (m < 60) return `${m}m`;
  return m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`;
}

const projectId = (g) => PROJECT_REF.exec(g.data.project || "")?.[1] ?? null;

// A task marked won't do counts toward neither number of a goal's progress.
function tasksOf(g, tasks) {
  const project = projectId(g);
  const counted = tasks.filter((t) => t.status !== "wont_do");
  if (project) return counted.filter((t) => t.project_id === project);
  if (g.data.tag) return counted.filter((t) => (t.tags || []).some((name) => name.toLowerCase() === g.data.tag.toLowerCase()));
  return [];
}

function minutesOf(g, report) {
  if (!report) return 0;
  const project = projectId(g);
  if (project) return report.by_project.find((p) => p.project_id === project)?.minutes ?? 0;
  if (g.data.tag) return report.by_tag.find((t) => t.tag.toLowerCase() === g.data.tag.toLowerCase())?.minutes ?? 0;
  return 0;
}

function dueText(due, now) {
  const left = daysBetween(now, due);
  if (left < 0) return `${-left} ${left === -1 ? "day" : "days"} overdue`;
  if (left === 0) return "Due today";
  if (left < 14) return `Due in ${left} ${left === 1 ? "day" : "days"}`;
  return `Due ${shortDay(due)}`;
}

// "4 of 9 tasks", "2h of 5h this week", "Due in 3 days"
function progress(g, tasks, report, now) {
  const mine = tasksOf(g, tasks);
  const parts = [];
  if (mine.length) parts.push(`${mine.filter((t) => t.status === "done").length} of ${mine.length} tasks`);
  const counted = projectId(g) || g.data.tag;
  if (report && counted && g.data.hours) parts.push(`${hours(minutesOf(g, report))} of ${hours(g.data.hours * 60)} this week`);
  else if (report && counted) {
    const m = minutesOf(g, report);
    if (m) parts.push(`${hours(m)} this week`);
  }
  if (g.data.due_on && !g.data.status) parts.push(dueText(g.data.due_on, now));
  return parts;
}

// Two facts at most in a line.
const factLines = (facts) => facts.flatMap((_, i) => (i % 2 ? [] : [html`<span class="muted">${facts.slice(i, i + 2).join(", ")}</span>`]));

// The report needs the server; offline, goals show their tasks alone.
const thisWeek = (now) => aquamarine.reports.time({ from: weekStart(now), to: now }).catch(() => null);

// Goals view ---------------------------------------------------------------

function goalRow(g, tasks, report, now) {
  const status = g.data.status === "done" ? "Done" : g.data.status === "dropped" ? "Dropped" : "";
  const facts = [status, ...progress(g, tasks, report, now)].filter(Boolean);
  return html`<li data-record="${GOALS}/${g.id}"><button type="button" class="ext-item" data-go="${g.id}"><span class="ext-item-text"><strong>${g.data.title}</strong>${factLines(facts.length ? facts : ["Nothing to count yet"])}</span></button></li>`;
}

async function goalsPage() {
  const now = today();
  const [goals, tasks, report, reviews, workflow] = await Promise.all([listAll(GOALS), aquamarine.tasks.list(), thisWeek(now), listAll(REVIEWS), aquamarine.workflows.status(WORKFLOW).catch(() => null)]);
  const actions = aquamarine.ui.overflowMenu([{ label: "New goal", icon: "plus", go: "new", key: "n", primary: true }]);
  if (!goals.length) return html`<header><h1>Goals</h1><div class="actions">${actions}</div></header>${aquamarine.ui.empty("No goals yet")}`;
  const active = goals.filter((g) => !g.data.status).sort(byPosition);
  const finished = goals.filter((g) => g.data.status).sort(byPosition);
  const rows = (list) => html`<ul class="ext-rows">${list.map((g) => goalRow(g, tasks, report, now))}</ul>`;
  const week = weekStart(now);
  const review = reviews.find((r) => r.data.week === week);
  const last = reviews.filter((r) => r.data.week !== week).sort((a, b) => b.data.week.localeCompare(a.data.week))[0];
  const weekly = workflow?.set_up && workflow.enabled;
  const reviewBody = html`<p class="muted">${review ? aquamarine.ui.raw(aquamarine.ui.note(review.data.page_id, `Week of ${longDay(week)}`)) : "Not written for this week yet"}${!review && last ? html` Last: ${aquamarine.ui.raw(aquamarine.ui.note(last.data.page_id, `week of ${longDay(last.data.week)}`))}` : ""}</p>${workflow && !workflow.ai_off ? html`<label class="ext-check"><input type="checkbox" data-action="weekly"${weekly ? aquamarine.ui.raw(" checked") : ""}> Add a "Next week" section with AI on Sundays</label>` : ""}`;
  return html`<header><h1>Goals</h1><div class="actions">${actions}</div></header>` +
    (active.length ? rows(active) : aquamarine.ui.empty("Every goal is finished")) +
    aquamarine.ui.section("Weekly review", reviewBody, review ? {} : { action: { label: "Write", icon: "pencil", action: "review" } }) +
    (finished.length ? aquamarine.ui.section("Finished", rows(finished), { count: finished.length }) : "");
}

async function goalPage(g) {
  const now = today();
  const starts = Array.from({ length: CHART_WEEKS }, (_, i) => addDays(weekStart(now), (i - CHART_WEEKS + 1) * 7));
  const counted = projectId(g) || g.data.tag;
  const [tasks, weeks] = await Promise.all([
    aquamarine.tasks.list(),
    counted ? Promise.all(starts.map((s) => aquamarine.reports.time({ from: s, to: s === starts.at(-1) ? now : addDays(s, 6) }))).catch(() => null) : null
  ]);
  const mine = tasksOf(g, tasks);
  const done = mine.filter((t) => t.status === "done").length;
  const open = mine.filter((t) => t.status !== "done");
  const status = g.data.status;
  const { ui } = aquamarine;
  const due = g.data.due_on ? (status ? `Due ${shortDay(g.data.due_on)}` : dueText(g.data.due_on, now)) : "";
  const spent = weeks ? weeks.map((w) => minutesOf(g, w)) : [];
  const spentNow = hours(spent.at(-1) ?? 0);
  // An older app draws no parts: it gets the page without the Goal keeper,
  // and its tasks as links.
  const keeper = ui.part && counted && !status;
  const where = g.data.project ? ui.recordLink(g.data.project) : g.data.tag ? ui.tag(g.data.tag) : "";
  const facts = (left, right) => html`<div class="goal-facts">${left}${right ? html`<span>${right}</span>` : ""}</div>`;
  const side = [
    mine.length || due ? html`<div class="goal-progress">${facts(mine.length ? html`<strong>${done} of ${mine.length} tasks</strong>` : "", due)}${mine.length ? html`<progress value="${done}" max="${mine.length}" aria-label="Tasks done"></progress>` : ""}</div>` : "",
    g.data.hours && spent.length || spent.some(Boolean) ? html`<section class="goal-time">${facts(html`<h2 class="ext-subhead">Time</h2>`, g.data.hours ? `${spentNow} of ${hours(g.data.hours * 60)} this week` : `${spentNow} this week`)}${ui.chart({ type: "bar", data: spent.map((value, i) => ({ label: shortDay(starts[i]), value })), format: hours })}</section>` : "",
    keeper ? ui.part("goal-keeper", g.id) : "",
    g.data.why || where ? html`<div class="goal-why">${g.data.why ? html`<p>${g.data.why}</p>` : ""}${where}</div>` : ""
  ].filter(Boolean);
  return html`<div class="goal-page"><div class="goal-main">${ui.recordHeader({
    back: { label: "Goals", go: "" },
    title: g.data.title,
    subtitle: status === "done" ? "Done" : status === "dropped" ? "Dropped" : "",
    record: `${GOALS}/${g.id}`,
    actions: [
      { label: status ? "Make active" : "Mark done", action: "status", value: status ? "" : "done", primary: !status },
      { label: "Edit", icon: "pencil", go: `${g.id}/edit`, key: "e" },
      ...(status ? [] : [{ label: "Drop goal", action: "status", value: "dropped" }]),
      { label: "Delete goal", action: "delete", value: g.id, danger: true }
    ]
  })}${keeper ? ui.part("goal-step", g.id) : ""}${open.length ? html`<section class="goal-tasks"><h2 class="ext-subhead">Open tasks${open.length > OPEN_TASKS ? html` <span class="count">${open.length}</span>` : ""}</h2>${ui.part ? ui.part("tasks", open.slice(0, OPEN_TASKS).map((t) => t.id)) : html`<ul>${open.slice(0, OPEN_TASKS).map((t) => html`<li>${ui.recordLink(`aquamarine/task-${t.id}`)}</li>`)}</ul>`}</section>` : ""}${counted ? "" : html`<section class="section goal-tasks">${ui.empty("Link a project or a tag to count its tasks and time", { label: "Edit", go: `${g.id}/edit` })}</section>`}</div>${side.length ? html`<aside class="goal-side">${side}</aside>` : ""}</div>`;
}

function goalForm(g, path) {
  const draft = drafts.get(path);
  const d = draft || g?.data || {};
  const problem = problems.get(path) || {};
  problems.delete(path);
  return aquamarine.ui.formPage({
    back: g ? { label: g.data.title, go: g.id } : { label: "Goals", go: "" },
    title: g ? "Edit goal" : "New goal",
    action: "save",
    ready: !!draft,
    fields: [
      { html: aquamarine.ui.field("Goal", html`<input name="f.title" required maxlength="200" value="${d.title || ""}" autofocus placeholder="Finish the thesis draft">`, { error: problem.title }) },
      { html: html`<div class="ext-field${problem.project ? " invalid" : ""}"><span>Project</span>${aquamarine.ui.recordPicker("f.project", [d.project ?? []].flat(), { placeholder: "Count a project's tasks and time", kinds: ["project"] })}${problem.project ? html`<small class="ext-field-error" role="alert">${problem.project}</small>` : ""}</div>` },
      { html: aquamarine.ui.field("Tag", aquamarine.ui.tagPicker("f.tag", [d.tag ?? []].flat(), { placeholder: "Or a tag's" }), { hint: "Used when there is no project" }) },
      { html: aquamarine.ui.fieldRow(
        aquamarine.ui.field("Hours a week", html`<input name="f.hours" type="number" min="0" max="168" step="0.25" value="${d.hours ?? ""}">`, { error: problem.hours }),
        aquamarine.ui.field("Due", html`<input name="f.due_on" type="date" value="${d.due_on || ""}">`)
      ) },
      { html: aquamarine.ui.field("Why it matters", html`<textarea name="f.why" rows="3" maxlength="2000">${d.why || ""}</textarea>`) }
    ]
  });
}

async function renderGoals({ path }) {
  await loadDateFormat();
  const [first, second] = (path || "").split("/");
  if (first !== "new" && second !== "edit") drafts.clear();
  if (!first) return goalsPage();
  if (first === "new") return goalForm(null, path);
  const g = await getOrNull(GOALS, first);
  if (!g) return html`${aquamarine.ui.back({ label: "Goals", go: "" })}${aquamarine.ui.empty("This goal was deleted")}`;
  if (second === "edit") return goalForm(g, path);
  return goalPage(g);
}

// The week's review as Markdown, from what the app can count.
async function reviewText(now) {
  const week = weekStart(now);
  const [goals, tasks, report] = await Promise.all([listAll(GOALS), aquamarine.tasks.list(), thisWeek(now)]);
  const doneThisWeek = (t) => t.status === "done" && t.completed_at && ymd(new Date(t.completed_at)) >= week;
  const lines = report ? [`Week of ${longDay(week)}, ${hours(report.minutes)} logged.`, ""] : [];
  for (const g of goals.filter((x) => !x.data.status).sort(byPosition)) {
    const mine = tasksOf(g, tasks);
    lines.push(`## ${g.data.title}`, "");
    const line = progress(g, tasks, report, now).join(", ");
    if (line) lines.push(line, "");
    const done = mine.filter(doneThisWeek);
    for (const t of done) lines.push(`- [x] ${t.title}`);
    if (done.length) lines.push("");
  }
  if (report?.by_project.length) {
    lines.push("## Time by project", "");
    for (const p of report.by_project) lines.push(`- ${p.name}${p.archived ? " (archived)" : ""}: ${hours(p.minutes)}`);
    lines.push("");
  }
  return lines.join("\n").trimEnd() + "\n";
}

// Written once a week: the extension can't read notes, so it never writes
// over what the person or the workflow added to the note since.
async function writeReview() {
  await loadDateFormat();
  const now = today();
  const week = weekStart(now);
  if ((await listAll(REVIEWS)).some((r) => r.data.week === week)) return { toast: "This week's review is already written" };
  const body = await reviewText(now);
  // The workflow's instructions name the note in this English format.
  const [y, m, d] = week.split("-").map(Number);
  const title = `Weekly review, week of ${d} ${MONTHS[m - 1]} ${y}`;
  const page = await aquamarine.notes.create({ title, body });
  await aquamarine.records.create(REVIEWS, { week, page_id: page.id });
  return { toast: "Wrote this week's review" };
}

async function actGoals(name, data, { path }) {
  const [first] = (path || "").split("/");
  if (name === "save") {
    const { data: fields, errors } = aquamarine.ui.readForm(GOALS, data, { fields: ["title", "hours", "due_on", "why"] });
    const title = String(fields.title ?? "").trim();
    if (!title) errors.title = "Write the goal.";
    if (fields.hours != null && !(fields.hours > 0)) errors.hours = "More than 0, or leave it empty";
    // The pickers post their values joined with commas; the first project and tag count.
    const picked = (key) => String(data[key] ?? "").split(",").map((v) => v.trim()).filter(Boolean);
    const [projects, tags] = [picked("f.project"), picked("f.tag")];
    // An app older than the picker's `kinds` offers every record.
    if (!projects.every((ref) => PROJECT_REF.test(ref))) errors.project = "Only a project can be chosen here.";
    if (Object.keys(errors).length) {
      problems.set(path, errors);
      drafts.set(path, { title: data["f.title"], project: projects, tag: tags, hours: data["f.hours"], due_on: data["f.due_on"], why: data["f.why"] });
      return { go: path };
    }
    const project = projects[0] ?? null;
    const tag = tags[0]?.replace(/^#/, "").slice(0, 60) || null;
    const goal = { title, project, tag, hours: fields.hours ?? null, due_on: fields.due_on || null, why: String(fields.why ?? "").trim() || null };
    if (first === "new") {
      const made = await aquamarine.records.create(GOALS, Object.fromEntries(Object.entries({ ...goal, position: (await listAll(GOALS)).length }).filter(([, v]) => v != null)));
      return { go: made.id, toast: `Added ${title}` };
    }
    await aquamarine.records.update(GOALS, first, goal);
    return { go: first, toast: "Saved" };
  }
  if (name === "status") {
    const g = await aquamarine.records.get(GOALS, first);
    const before = g.data.status ?? null;
    const next = data.value || null;
    await aquamarine.records.update(GOALS, g.id, { status: next });
    const undo = aquamarine.ui.undo(() => aquamarine.records.update(GOALS, g.id, { status: before }));
    const text = next === "done" ? `Done: ${g.data.title}` : next === "dropped" ? `Dropped ${g.data.title}` : `${g.data.title} is active again`;
    return { toast: { text, undo } };
  }
  if (name === "delete") {
    const g = await aquamarine.records.get(GOALS, data.value);
    await aquamarine.records.delete(GOALS, g.id);
    const undo = aquamarine.ui.undo(() => aquamarine.records.create(GOALS, g.data, { id: g.id, tags: g.tags || [] }));
    return { go: "", toast: { text: `Deleted ${g.data.title}`, undo } };
  }
  if (name === "review") return writeReview();
  if (name === "weekly") {
    if (data.value) await aquamarine.workflows.ensure(WORKFLOW);
    else await aquamarine.workflows.pause(WORKFLOW);
    return { toast: data.value ? "The weekly review gets a Next week section on Sundays" : "Paused the Sunday Next week section" };
  }
  return null;
}

// Time view ----------------------------------------------------------------

const RANGES = [
  { go: "", label: "This week", range: (now) => [weekStart(now), now] },
  { go: "last-week", label: "Last week", range: (now) => [addDays(weekStart(now), -7), addDays(weekStart(now), -1)] },
  { go: "30-days", label: "30 days", range: (now) => [addDays(now, -29), now] },
  { go: "year", label: "12 months", range: (now) => [addDays(now, -364), now] }
];

// A year's days drawn as weeks.
function points(byDay) {
  if (byDay.length <= 31) return byDay.map((d) => ({ label: shortDay(d.date), value: d.minutes }));
  const weeks = new Map();
  for (const d of byDay) {
    const start = weekStart(d.date);
    weeks.set(start, (weeks.get(start) ?? 0) + d.minutes);
  }
  return [...weeks].map(([start, minutes]) => ({ label: shortDay(start), value: minutes }));
}

// Two projects may share a name; the keyword is unique, and archived marks an
// old one.
function projectMarks(p) {
  return [p.keyword ? `#${p.keyword}` : "", p.archived ? "Archived" : ""].filter(Boolean);
}

function minutesRows(items, label, aside) {
  return html`<ul class="ext-rows">${items.map((item) => html`<li><span class="ext-item-text"><strong>${label(item)}</strong>${factLines(aside(item))}</span><span class="ext-aside">${hours(item.minutes)}</span></li>`)}</ul>`;
}

async function renderTime({ path }) {
  await loadDateFormat();
  const current = RANGES.find((r) => r.go === (path || "")) || RANGES[0];
  const now = today();
  const [from, to] = current.range(now);
  const report = await aquamarine.reports.time({ from, to }).catch(() => null);
  const days = daysBetween(from, to) + 1;
  const header = html`<header><h1>Time</h1><div class="actions"><select data-action="range" aria-label="Range">${RANGES.map((r) => html`<option value="${r.go}"${r === current ? html` selected` : ""}>${r.label}</option>`)}</select></div></header>`;
  if (!report) return header + aquamarine.ui.empty("Time needs a connection to your server");
  if (!report.minutes) return header + aquamarine.ui.empty(`No focus sessions or done tasks ${current.go === "" ? "this week" : "in this range"}`);
  return header +
    aquamarine.ui.stats([
      { label: "Total", value: hours(report.minutes) },
      { label: "A day on average", value: hours(report.minutes / days) },
      { label: "Tasks", value: String(report.by_project.reduce((n, p) => n + p.tasks, 0)) }
    ]) +
    aquamarine.ui.chart({ type: "bar", data: points(report.by_day), label: `${current.label}, ${report.by_day.length > 31 ? "by week" : "by day"}`, format: hours }) +
    aquamarine.ui.section("By project", minutesRows(report.by_project, (p) => p.name, (p) => [...projectMarks(p), `${p.tasks} ${p.tasks === 1 ? "task" : "tasks"}`]), { count: report.by_project.length }) +
    (report.by_tag.length ? aquamarine.ui.section("By tag", minutesRows(report.by_tag, (t) => `#${t.tag}`, () => []), { count: report.by_tag.length }) : "");
}

// Widgets ------------------------------------------------------------------

async function goalsWidget() {
  await loadDateFormat();
  const now = today();
  const [goals, tasks, report] = await Promise.all([listAll(GOALS), aquamarine.tasks.list(), thisWeek(now)]);
  const active = goals.filter((g) => !g.data.status).sort(byPosition).slice(0, 6);
  if (!active.length) return html`<p class="muted">No goals yet</p>`;
  return html`<ul class="ext-rows">${active.map((g) => html`<li><span class="ext-item-text"><strong>${g.data.title}</strong>${factLines(progress(g, tasks, report, now).length ? progress(g, tasks, report, now) : ["Nothing to count yet"])}</span></li>`)}</ul>`;
}

async function timeWidget() {
  await loadDateFormat();
  const now = today();
  const report = await thisWeek(now);
  if (!report) return html`<p class="muted">Time needs a connection to your server</p>`;
  if (!report.minutes) return html`<p class="muted">No time logged this week</p>`;
  const top = report.by_project.slice(0, 3);
  return html`<p class="goal-total"><strong>${hours(report.minutes)}</strong> <span class="muted">this week</span></p>` +
    aquamarine.ui.chart({ type: "spark", data: points(report.by_day), label: "This week by day", format: hours }) +
    minutesRows(top, (p) => p.name, projectMarks);
}

aquamarine.ui.style(`
.goal-page { display: grid; grid-template-columns: minmax(0, 1fr) 260px; gap: 48px; }
.goal-facts > h2 { margin: 0; }
.goal-page h1 { font-size: var(--text-page-title); line-height: 1.25; }
.goal-main { min-width: 0; }
.goal-main:only-child { grid-column: 1 / -1; }
.goal-main > .ext-record-head { position: static; display: flex; flex-wrap: nowrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; }
.goal-page .goal-main > .ext-back + .ext-record-head > .actions { position: static; flex: none; margin-inline-start: auto; }
.goal-tasks { margin-top: 24px; }
.goal-side { display: grid; grid-template-columns: minmax(0, 1fr); align-content: start; gap: 24px; min-width: 0; padding-top: 34px; overflow-wrap: anywhere; }
.goal-facts { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; font-size: var(--text-sm); color: var(--ink-2); }
.goal-facts > strong { font-size: var(--text-base); font-weight: 600; color: var(--ink); }
.goal-facts > span { margin-inline-start: auto; }
.goal-facts > span:only-child { margin-inline-start: 0; }
.goal-progress > progress { display: block; appearance: none; width: 100%; height: 6px; margin-top: 8px; border: 0; border-radius: var(--radius-sm); overflow: hidden; background: var(--line); }
.goal-progress > progress::-webkit-progress-bar { background: var(--line); }
.goal-progress > progress::-webkit-progress-value { border-radius: 0; background: var(--ink-2); }
.goal-progress > progress::-moz-progress-bar { border-radius: 0; background: var(--ink-2); }
.goal-time > .ext-chart { margin: 4px 0 0; }
.goal-time .ext-chart-svg .mark { fill: var(--line-strong); }
.goal-why > p { margin: 0 0 10px; font-size: var(--text-base); color: var(--ink-2); white-space: pre-line; }
@container ext-view (width < 720px) {
  .goal-page { grid-template-columns: minmax(0, 1fr); gap: 24px; }
  .goal-side { padding-top: 0; }
}
.goal-total { margin: 0 0 var(--space-2, 8px); }
.goal-total strong { font-size: var(--text-lg); }
`);

aquamarine.views.register({ id: "goals", name: "Goals", icon: "target", render: renderGoals, action: actGoals });
aquamarine.views.register({ id: "time", name: "Time", icon: "hourglass", render: renderTime, action: (name, data) => (name === "range" ? { go: String(data.value) } : null) });
aquamarine.widgets.register({ kind: "goals", name: "Goals", render: goalsWidget });
aquamarine.widgets.register({ kind: "time", name: "Time this week", render: timeWidget });
