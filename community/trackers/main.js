// Trackers: things counted or rated each day, their values and goals.
// Paths: "" (every tracker with today's value), "new", "<tracker>",
// "<tracker>/edit" and "<tracker>/<YYYY-MM-DD>" (that day's value).
//
// A tracker's values live in `months` records, one per tracker and month,
// with `values` keyed by the day of the month, so years of daily values
// stay under a collection's record limit. Days are this device's days. A
// tracker with `ask` is asked for in Today until today is logged, one
// tracker at a time.
const TRACKERS = "trackers";
const MONTHS = "months";
const PAGE = 500;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const KINDS = { count: "Count", number: "Number", check: "Done or not", scale: "1 to 5" };
const CHART_DAYS = 30;
const CHART_WEEKS = 12;
const SPARK_DAYS = 14;

const { html } = aquamarine.ui;

// Field errors of the last save of a form, by path; shown once.
const problems = new Map();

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

const byPosition = (a, b) => (a.data.position ?? 1e9) - (b.data.position ?? 1e9) || a.data.name.localeCompare(b.data.name);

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

// Monday of the week holding `day`.
function weekStart(day) {
  return addDays(day, -((asDate(day).getDay() + 6) % 7));
}

// Dates follow the workspace's date format (workspace.dateFormat), never the
// device locale; the view and widget load it before drawing.
let dateFormat = "day_month";
async function loadDateFormat() {
  dateFormat = await Promise.resolve().then(() => aquamarine.workspace.dateFormat()).catch(() => "day_month");
}
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const two = (n) => String(n).padStart(2, "0");
// "8 Mar" or "Mar 8"; the numeric formats give the whole date.
function formatDay(day, long = false) {
  const [y, m, d] = day.split("-").map(Number);
  if (dateFormat === "dmy") return `${two(d)}/${two(m)}/${y}`;
  if (dateFormat === "mdy") return `${two(m)}/${two(d)}/${y}`;
  if (dateFormat === "iso") return day;
  const month = long ? MONTH_NAMES[m - 1] : MONTH_NAMES[m - 1].slice(0, 3);
  return dateFormat === "month_day" ? `${month} ${d}` : `${d} ${month}`;
}
const shortDay = (day) => formatDay(day);
const longDay = (day) => `${WEEKDAYS[asDate(day).getDay()]} ${formatDay(day, true)}`;

// Values -------------------------------------------------------------------

// Every logged value: Map tracker id -> Map day -> value.
async function loadValues() {
  const values = new Map();
  for (const r of await listAll(MONTHS)) {
    const { tracker_id: tracker, month } = r.data;
    if (!tracker || !month) continue;
    if (!values.has(tracker)) values.set(tracker, new Map());
    for (const [d, v] of Object.entries(r.data.values || {})) values.get(tracker).set(`${month}-${d}`, v);
  }
  return values;
}

// Sets one day's value, or clears it with null. Answers the value it had.
async function setValue(trackerId, day, value) {
  const month = day.slice(0, 7);
  const key = day.slice(8);
  const record = (await listAll(MONTHS)).find((r) => r.data.tracker_id === trackerId && r.data.month === month);
  const before = record?.data.values?.[key] ?? null;
  if (record) {
    const values = { ...(record.data.values || {}) };
    if (value == null) delete values[key];
    else values[key] = value;
    if (Object.keys(values).length) await aquamarine.records.update(MONTHS, record.id, { values });
    else await aquamarine.records.delete(MONTHS, record.id);
  } else if (value != null) {
    await aquamarine.records.create(MONTHS, { tracker_id: trackerId, month, values: { [key]: value } });
  }
  return before;
}

function format(t, v) {
  if (v == null) return "";
  if (t.data.kind === "check") return v ? "Done" : "Not done";
  const n = String(Math.round(v * 100) / 100);
  return t.data.unit ? `${n} ${t.data.unit}` : n;
}

// The total of the logged days, or their mean for a scale.
function combine(t, list) {
  if (!list.length) return null;
  const sum = list.reduce((a, b) => a + b, 0);
  return t.data.kind === "scale" ? Math.round((sum / list.length) * 10) / 10 : sum;
}

function periodValue(t, days, start, end) {
  const list = [];
  for (let d = start; d <= end; d = addDays(d, 1)) if (days.has(d)) list.push(days.get(d));
  return combine(t, list);
}

function met(t, v) {
  if (t.data.goal == null || v == null) return false;
  return t.data.goal_is === "at_most" ? v <= t.data.goal : v >= t.data.goal;
}

// Periods in a row that met the goal, ending with the current period, or
// with the one before while the current one has not met it yet.
function streak(t, days, now) {
  if (t.data.goal == null) return 0;
  const step = t.data.period === "week" ? 7 : 1;
  let start = step === 7 ? weekStart(now) : now;
  const value = (s) => periodValue(t, days, s, addDays(s, step - 1));
  if (!met(t, value(start))) start = addDays(start, -step);
  let n = 0;
  while (met(t, value(start)) && n < 3660) {
    n++;
    start = addDays(start, -step);
  }
  return n;
}

// "4 of 8 glasses a day", or "" with no goal.
function goalLine(t, days, now) {
  if (t.data.goal == null) return "";
  const week = t.data.period === "week";
  const v = week ? periodValue(t, days, weekStart(now), now) : days.get(now) ?? null;
  const most = t.data.goal_is === "at_most" ? "at most " : "";
  if (t.data.kind === "check") return `${v ?? 0} of ${most}${t.data.goal} ${week ? "a week" : "a day"}`;
  return `${format(t, v ?? 0)} of ${most}${format(t, t.data.goal)} ${week ? "a week" : "a day"}`;
}

// Reads an answer typed in Today: a check takes yes or no, the rest the
// first number in the text. Null when there is none.
function parseAnswer(kind, text) {
  const s = String(text).trim().toLowerCase();
  if (kind === "check") {
    if (/^(y|yes|yep|yeah|done|did|1|true)\b/.test(s)) return 1;
    if (/^(n|no|nope|not|didn't|did not|0|false)\b/.test(s)) return 0;
    return null;
  }
  if (/^(none|nothing|zero)\b/.test(s)) return 0;
  const m = s.match(/-?\d+(?:[.,]\d+)?/);
  if (!m) return null;
  const n = Number(m[0].replace(",", "."));
  if (kind === "scale") return n >= 1 && n <= 5 ? Math.round(n) : null;
  if (kind === "count" && n < 0) return null;
  return n;
}

// Today's check-in ---------------------------------------------------------

async function offerNext() {
  const [trackers, values] = await Promise.all([listAll(TRACKERS), loadValues()]);
  const now = today();
  const next = trackers
    .filter((t) => t.data.ask && !t.data.archived && !values.get(t.id)?.has(now))
    .sort(byPosition)[0];
  if (next) offer(next, now, false);
  else if (offered) {
    offered = null;
    aquamarine.tray.withdraw();
  }
}

// The id of the question in Today, so a sync that changes nothing asks
// nothing again.
let offered = null;

function offer(t, day, again) {
  // A row id is at most 40 lowercase letters, digits and dashes.
  const base = `${t.id.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12)}-${day.replaceAll("-", "")}`;
  const id = again ? `${base}-again` : base;
  if (!again && offered?.startsWith(base)) return;
  offered = id;
  const kind = t.data.kind;
  const unit = t.data.unit && kind !== "check" ? ` (${t.data.unit})` : "";
  const text = t.data.question || `${t.data.name} today${unit}?`;
  const wanted = kind === "check" ? "Yes or no" : kind === "scale" ? "1 to 5" : "A number";
  aquamarine.tray.offer({
    id,
    text: again ? `${text} ${wanted}, please.` : text,
    placeholder: wanted,
    solo: true,
    answer: async (answer) => {
      const value = parseAnswer(kind, answer);
      if (value == null) return offer(t, day, true);
      await setValue(t.id, day, value);
      await offerNext();
    }
  });
}

// Views --------------------------------------------------------------------

function quickControl(t, v, day) {
  const value = `${t.id}|${day}`;
  if (t.data.kind === "check") {
    return html`<input type="checkbox" class="tracker-check" data-action="toggle" data-value="${value}" aria-label="${t.data.name} done today"${v ? aquamarine.ui.raw(" checked") : ""}>`;
  }
  if (t.data.kind === "count") return html`<button type="button" class="btn" data-action="add_one" data-value="${value}" aria-label="Add 1 to ${t.data.name}">+1</button>`;
  return html`<button type="button" class="btn" data-go="${t.id}/${day}" aria-label="${v == null ? "Log" : "Change"} ${t.data.name} today">${v == null ? "Log" : "Change"}</button>`;
}

function summary(t, days, now) {
  const v = days.get(now) ?? null;
  return goalLine(t, days, now) || (v == null ? "Not logged today" : format(t, v));
}

function row(t, days, now) {
  const recent = Array.from({ length: SPARK_DAYS }, (_, i) => addDays(now, i - SPARK_DAYS + 1)).map((d) => ({ label: shortDay(d), value: days.get(d) ?? 0 }));
  return html`<li data-record="${TRACKERS}/${t.id}" class="tracker-row"><button type="button" class="ext-item" data-go="${t.id}"><span class="ext-item-text"><strong>${t.data.name}</strong><span class="muted">${summary(t, days, now)}</span></span><span class="tracker-spark">${aquamarine.ui.chart({ type: "spark", data: recent, label: `${t.data.name}, last ${SPARK_DAYS} days`, format: (v) => format(t, v) })}</span></button>${t.data.archived ? "" : html`<span class="tracker-quick">${quickControl(t, days.get(now) ?? null, now)}</span>`}</li>`;
}

async function listPage() {
  const [trackers, values] = await Promise.all([listAll(TRACKERS), loadValues()]);
  if (!trackers.length) return html`<header><h1>Trackers</h1></header>${aquamarine.ui.empty("No trackers yet", { label: "New tracker", go: "new" })}`;
  const now = today();
  const active = trackers.filter((t) => !t.data.archived).sort(byPosition);
  const archived = trackers.filter((t) => t.data.archived).sort(byPosition);
  const rows = (list) => html`<ul class="ext-rows">${list.map((t) => row(t, values.get(t.id) || new Map(), now))}</ul>`;
  return html`<header><h1>Trackers</h1><div class="actions">${aquamarine.ui.overflowMenu([{ label: "New tracker", go: "new", key: "n", collapse: "never" }])}</div></header>` +
    (active.length ? rows(active) : aquamarine.ui.empty("Every tracker is archived")) +
    (archived.length ? aquamarine.ui.section("Archived", rows(archived), { count: archived.length }) : "");
}

async function trackerPage(t) {
  const days = (await loadValues()).get(t.id) || new Map();
  const now = today();
  const week = t.data.period === "week";
  const points = week
    ? Array.from({ length: CHART_WEEKS }, (_, i) => addDays(weekStart(now), (i - CHART_WEEKS + 1) * 7)).map((s) => ({ label: shortDay(s), value: periodValue(t, days, s, addDays(s, 6)) ?? 0 }))
    : Array.from({ length: CHART_DAYS }, (_, i) => addDays(now, i - CHART_DAYS + 1)).map((d) => ({ label: shortDay(d), value: days.get(d) ?? 0 }));
  const logged = [...days.entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 14);
  const last30 = Array.from({ length: 30 }, (_, i) => addDays(now, -i)).filter((d) => days.has(d)).map((d) => days.get(d));
  const stats = [
    { label: week ? "This week" : "Today", value: format(t, week ? periodValue(t, days, weekStart(now), now) : days.get(now) ?? null) || "None yet" },
    { label: t.data.kind === "scale" ? "30-day mean" : "30-day total", value: format(t, combine(t, last30)) || "None yet" }
  ];
  if (t.data.goal != null) {
    const n = streak(t, days, now);
    stats.push({ label: "Streak", value: `${n} ${week ? (n === 1 ? "week" : "weeks") : n === 1 ? "day" : "days"}` });
  }
  return aquamarine.ui.recordHeader({
    back: { label: "Trackers", go: "" },
    title: t.data.name,
    subtitle: [KINDS[t.data.kind], goalLine(t, days, now)].filter(Boolean).join(" · "),
    record: `${TRACKERS}/${t.id}`,
    actions: [
      { label: days.has(now) ? "Change today" : "Log today", go: `${t.id}/${now}`, key: "l", primary: true },
      { label: "Edit", icon: "pencil", go: `${t.id}/edit`, key: "e" },
      { label: t.data.archived ? "Restore" : "Archive", action: "archive", value: t.id },
      { label: "Delete tracker", action: "delete", value: t.id, danger: true }
    ]
  }) +
    aquamarine.ui.stats(stats) +
    aquamarine.ui.chart({ type: t.data.kind === "count" || t.data.kind === "check" ? "bar" : "line", data: points, label: week ? `Last ${CHART_WEEKS} weeks` : `Last ${CHART_DAYS} days`, format: (v) => format(t, v) }) +
    aquamarine.ui.section("Logged", logged.length
      ? html`<ul class="ext-rows">${logged.map(([d, v]) => html`<li><button type="button" class="ext-item" data-go="${t.id}/${d}"><span class="ext-item-text"><strong>${longDay(d)}</strong></span><span class="ext-aside">${format(t, v)}</span></button></li>`)}</ul>`
      : aquamarine.ui.empty("Nothing logged yet"));
}

function trackerForm(t, path) {
  const d = t?.data || { kind: "count", period: "day", goal_is: "at_least" };
  const problem = problems.get(path) || {};
  problems.delete(path);
  const option = (value, label, current) => html`<option value="${value}"${value === current ? aquamarine.ui.raw(" selected") : ""}>${label}</option>`;
  return aquamarine.ui.formPage({
    back: t ? { label: t.data.name, go: t.id } : { label: "Trackers", go: "" },
    title: t ? "Edit tracker" : "New tracker",
    action: "save",
    fields: [
      { html: aquamarine.ui.field("Name", html`<input name="f.name" required maxlength="80" value="${d.name || ""}" autofocus>`, { error: problem.name }) },
      { html: aquamarine.ui.field("Kind", html`<select name="f.kind">${Object.entries(KINDS).map(([k, l]) => option(k, l, d.kind))}</select>`) },
      { html: aquamarine.ui.field("Unit", html`<input name="f.unit" maxlength="20" value="${d.unit || ""}" placeholder="glasses, hours, pages">`) },
      { html: aquamarine.ui.field("Goal", html`<input name="f.goal" type="number" min="0" step="any" value="${d.goal ?? ""}">`, { error: problem.goal }) },
      { html: aquamarine.ui.field("Goal is", html`<select name="f.goal_is">${option("at_least", "At least", d.goal_is)}${option("at_most", "At most", d.goal_is)}</select>`) },
      { html: aquamarine.ui.field("Goal per", html`<select name="f.period">${option("day", "Day", d.period)}${option("week", "Week", d.period)}</select>`) },
      { html: html`<label class="ext-check"><input type="checkbox" name="f.ask"${d.ask ? aquamarine.ui.raw(" checked") : ""}> Ask in Today until it is logged</label>` },
      { html: aquamarine.ui.field("Question", html`<input name="f.question" maxlength="160" value="${d.question || ""}" placeholder="${d.name ? `${d.name} today?` : "Glasses of water today?"}">`) }
    ]
  });
}

function dayForm(t, day, current) {
  const kind = t.data.kind;
  const selected = (v) => (current === v ? aquamarine.ui.raw(" selected") : "");
  const input = kind === "check"
    ? html`<select name="value"><option value="">Not logged</option><option value="1"${selected(1)}>Done</option><option value="0"${selected(0)}>Not done</option></select>`
    : html`<input name="value" type="number" step="${kind === "number" ? "any" : "1"}"${aquamarine.ui.raw(kind === "scale" ? ' min="1" max="5"' : kind === "count" ? ' min="0"' : "")} value="${current ?? ""}" autofocus>`;
  return aquamarine.ui.formPage({
    back: { label: t.data.name, go: t.id },
    title: longDay(day),
    action: "log",
    fields: [{ html: aquamarine.ui.field(t.data.unit && kind !== "check" ? `${t.data.name} (${t.data.unit})` : t.data.name, input) }]
  });
}

async function render({ path }) {
  await loadDateFormat();
  const [first, second] = (path || "").split("/");
  if (!first) return listPage();
  if (first === "new") return trackerForm(null, path);
  const t = await getOrNull(TRACKERS, first);
  if (!t) return html`${aquamarine.ui.back({ label: "Trackers", go: "" })}${aquamarine.ui.empty("This tracker was deleted")}`;
  if (second === "edit") return trackerForm(t, path);
  if (DAY.test(second || "")) return dayForm(t, second, (await loadValues()).get(t.id)?.get(second) ?? null);
  return trackerPage(t);
}

// Actions ------------------------------------------------------------------

const undoValue = (trackerId, day, before) => aquamarine.ui.undo(async () => {
  await setValue(trackerId, day, before);
  await offerNext();
});

async function save(path, first, form) {
  const { data, errors } = aquamarine.ui.readForm(TRACKERS, form);
  if (!data.name?.trim()) errors.name = "Give the tracker a name.";
  if (Object.keys(errors).length) {
    problems.set(path, errors);
    return { go: path };
  }
  const fields = { ...data, name: data.name.trim(), ask: data.ask || null };
  if (first === "new") {
    const made = await aquamarine.records.create(TRACKERS, Object.fromEntries(Object.entries({ ...fields, position: (await listAll(TRACKERS)).length }).filter(([, v]) => v != null && v !== "")));
    await offerNext();
    return { go: made.id, toast: `Added ${fields.name}` };
  }
  await aquamarine.records.update(TRACKERS, first, fields);
  await offerNext();
  return { go: first, toast: "Saved" };
}

async function action(name, data, { path }) {
  await loadDateFormat();
  const [first, second] = (path || "").split("/");
  if (name === "save") return save(path, first, data);
  if (name === "log") {
    const t = await aquamarine.records.get(TRACKERS, first);
    const raw = String(data.value ?? "").trim();
    const value = raw === "" ? null : Number(raw);
    if (value != null && !Number.isFinite(value)) return { go: path, toast: { text: "Enter a number", kind: "failed" } };
    if (value != null && t.data.kind === "scale" && !(Number.isInteger(value) && value >= 1 && value <= 5)) return { go: path, toast: { text: "Enter a whole number from 1 to 5", kind: "failed" } };
    if (value != null && t.data.kind === "count" && !(Number.isInteger(value) && value >= 0)) return { go: path, toast: { text: "Enter a whole number, 0 or more", kind: "failed" } };
    if (value != null && t.data.kind === "check" && value !== 0 && value !== 1) return { go: path, toast: { text: "Choose Done or Not done", kind: "failed" } };
    const before = await setValue(first, second, value);
    await offerNext();
    const text = value == null ? `Cleared ${shortDay(second)}` : `${t.data.name}: ${format(t, value)}`;
    return { go: first, toast: { text, undo: undoValue(first, second, before) } };
  }
  if (name === "toggle" || name === "add_one") {
    const [id, day] = String(name === "toggle" ? data.item : data.value).split("|");
    const t = await aquamarine.records.get(TRACKERS, id);
    const current = (await loadValues()).get(id)?.get(day) ?? null;
    const next = name === "toggle" ? (data.value ? 1 : 0) : (current ?? 0) + 1;
    const before = await setValue(id, day, next);
    await offerNext();
    return { toast: { text: `${t.data.name}: ${format(t, next)}`, undo: undoValue(id, day, before) } };
  }
  if (name === "archive") {
    const t = await aquamarine.records.get(TRACKERS, data.value);
    const archived = !t.data.archived;
    await aquamarine.records.update(TRACKERS, t.id, { archived: archived || null });
    await offerNext();
    const undo = aquamarine.ui.undo(async () => {
      await aquamarine.records.update(TRACKERS, t.id, { archived: archived ? null : true });
      await offerNext();
    });
    return { toast: { text: `${archived ? "Archived" : "Restored"} ${t.data.name}`, undo } };
  }
  if (name === "delete") {
    const t = await aquamarine.records.get(TRACKERS, data.value);
    const months = (await listAll(MONTHS)).filter((r) => r.data.tracker_id === t.id);
    for (const m of months) await aquamarine.records.delete(MONTHS, m.id);
    await aquamarine.records.delete(TRACKERS, t.id);
    await offerNext();
    const undo = aquamarine.ui.undo(async () => {
      await aquamarine.records.create(TRACKERS, t.data, { id: t.id, tags: t.tags || [] });
      for (const m of months) await aquamarine.records.create(MONTHS, m.data, { id: m.id });
      await offerNext();
    });
    return { go: "", toast: { text: `Deleted ${t.data.name}`, undo } };
  }
  return null;
}

// Widget -------------------------------------------------------------------

async function widget() {
  await loadDateFormat();
  const [trackers, values] = await Promise.all([listAll(TRACKERS), loadValues()]);
  const active = trackers.filter((t) => !t.data.archived).sort(byPosition).slice(0, 6);
  if (!active.length) return html`<p class="muted">No trackers yet</p>`;
  const now = today();
  return html`<ul class="ext-rows">${active.map((t) => html`<li><span class="ext-item-text"><strong>${t.data.name}</strong><span class="muted">${summary(t, values.get(t.id) || new Map(), now)}</span></span></li>`)}</ul>`;
}

aquamarine.ui.style(`
.tracker-row { display: flex; align-items: center; gap: var(--space-2, 8px); }
.tracker-row > .ext-item { flex: 1; min-width: 0; }
.tracker-spark { width: 120px; flex: none; }
.tracker-quick { flex: none; }
.tracker-check { width: 22px; height: 22px; margin-inline: 11px; }
@container (max-width: 360px) { .tracker-spark { display: none; } }
`);

aquamarine.views.register({ id: "trackers", name: "Trackers", icon: "heart", render, action });
aquamarine.widgets.register({ kind: "trackers", name: "Trackers", render: widget });
aquamarine.events.on("change", () => offerNext().catch(() => {}));
offerNext().catch(() => {});
