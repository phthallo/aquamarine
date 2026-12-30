// Subscriptions: what you pay for, what it comes to, and when each renews.
// Paths: "" (list), "new", "<id>" and "<id>/edit".
//
// Every active subscription keeps one repeating all-day event, linked to its
// record, and while `remind_days` is above 0 one open "Cancel or keep?"
// task. `reconcile` brings both in line with the records, so a record added
// or changed over MCP gets them too.
const SUBS = "subscriptions";
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DEFAULT_REMIND = 3;
const REMIND_CHOICES = [0, 1, 3, 7, 14];
const NAMED = {
  weekly: { every: 1, unit: "week" },
  monthly: { every: 1, unit: "month" },
  quarterly: { every: 3, unit: "month" },
  yearly: { every: 1, unit: "year" }
};
// The cycle menu, with value "<every>:<unit>" for the ones without a name.
const CYCLE_CHOICES = [
  ["weekly", "Every week"], ["2:week", "Every 2 weeks"], ["4:week", "Every 4 weeks"], ["monthly", "Every month"],
  ["2:month", "Every 2 months"], ["quarterly", "Every 3 months"], ["6:month", "Every 6 months"], ["yearly", "Every year"], ["2:year", "Every 2 years"]
];
const UNIT_SHORT = { week: "week", month: "month", year: "year" };
const SETTLE_MS = 2000;
const CHANGE_GAP_MS = 60_000;
const LIST_LIMIT = 500;
// calendar.list without a record returns at most this many events.
const EVENT_LIST_LIMIT = 200;

const { html } = aquamarine.ui;

// Shown once: on the next list or record page drawn, until the person leaves
// that page or a pass goes through.
let notice = "";
let noticePath = null;
let calendarWarned = false;
// What was wrong with the last save: { field, text }, field null for the form.
let problem = null;
const drafts = new Map();

// ui.undo came after Aquamarine 0.1.2. On an app without it, a toast's Undo
// runs through the view's "undo_run" action. Drop this once minAppVersion
// is past 0.1.2.
const undoRuns = new Map();
let undoSeq = 0;
function undoToast(run) {
  if (aquamarine.ui.undo) return aquamarine.ui.undo(run);
  const key = String(++undoSeq);
  undoRuns.set(key, run);
  return { action: "undo_run", value: key };
}
function runUndo(key) {
  const run = undoRuns.get(key);
  undoRuns.delete(key);
  return run ? run() : undefined;
}
// ui.back and ui.empty, drawn by hand on an app older than them.
function backLink(label, go = "") {
  if (aquamarine.ui.back) return aquamarine.ui.back({ label, go });
  return aquamarine.ui.html`<button type="button" class="ext-back" data-go="${go}" data-key="Escape">${label}</button>`;
}
function emptyState(text, { label, go, action } = {}) {
  if (aquamarine.ui.empty) return aquamarine.ui.empty(text, { label, go, action });
  const { html } = aquamarine.ui;
  const button = label == null ? "" : go != null ? html`<button type="button" class="btn" data-go="${go}">${label}</button>` : html`<button type="button" class="btn" data-action="${action}">${label}</button>`;
  return html`<div class="ext-empty"><p>${text}</p>${button}</div>`;
}

// Dates -----------------------------------------------------------------------

function localDay(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

// Dates and renewal events go by the workspace's zone, so devices in other
// zones plan the same events and don't keep rewriting each other's.
function zoneParts(at, zone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric"
  }).formatToParts(at);
  return Object.fromEntries(parts.map((p) => [p.type, Number(p.value)]));
}

function dayIn(date, zone) {
  if (!zone) return localDay(date);
  const p = zoneParts(date, zone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

// The start of `ymd` in `zone`.
function midnightIn(ymd, zone) {
  const [y, m, d] = ymd.split("-").map(Number);
  if (!zone) return new Date(y, m - 1, d);
  const wall = Date.UTC(y, m - 1, d);
  const offset = (at) => {
    const p = zoneParts(new Date(at), zone);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - at;
  };
  return new Date(wall - offset(wall - offset(wall)));
}

async function workspaceZone() {
  const zone = (await aquamarine.workspace.info().catch(() => null))?.timezone;
  try {
    return zone && new Intl.DateTimeFormat("en-US", { timeZone: zone }) ? zone : null;
  } catch {
    return null;
  }
}

function addDays(ymd, by) {
  const [y, m, d] = ymd.split("-").map(Number);
  return localDay(new Date(y, m - 1, d + by));
}

// `ymd` plus whole months, on the last day of a shorter month, as the
// server's calendar steps a monthly event.
function addMonths(ymd, months) {
  const [y, m, d] = ymd.split("-").map(Number);
  const last = new Date(y, m - 1 + months + 1, 0);
  return localDay(new Date(last.getFullYear(), last.getMonth(), Math.min(d, last.getDate())));
}

// `{ every, unit }` for a stored cycle, or null when it is not one.
function cycleOf(cycle) {
  if (typeof cycle === "string") return NAMED[cycle] || null;
  if (!cycle || typeof cycle !== "object") return null;
  const every = Number(cycle.every);
  return Number.isInteger(every) && every >= 1 && every <= 99 && UNIT_SHORT[cycle.unit] ? { every, unit: cycle.unit } : null;
}

// The `times`-th renewal after `anchor`, always counted from the anchor so a
// renewal on the 31st comes back to the 31st after a short month.
function addCycle(anchor, cycle, times) {
  if (cycle.unit === "week") return addDays(anchor, 7 * cycle.every * times);
  return addMonths(anchor, (cycle.unit === "year" ? 12 : 1) * cycle.every * times);
}

// The first renewal of the series from `anchor` on or after `day`.
function renewalOnOrAfter(anchor, cycle, day) {
  if (anchor >= day) return anchor;
  const [ay, am, ad] = anchor.split("-").map(Number);
  const [dy, dm, dd] = day.split("-").map(Number);
  let times;
  if (cycle.unit === "week") {
    const days = Math.round((Date.UTC(dy, dm - 1, dd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
    times = Math.floor(days / (7 * cycle.every));
  } else {
    const step = (cycle.unit === "year" ? 12 : 1) * cycle.every;
    times = Math.floor(((dy - ay) * 12 + dm - am) / step);
  }
  times = Math.max(0, times - 1);
  while (addCycle(anchor, cycle, times) < day) times++;
  return addCycle(anchor, cycle, times);
}

// The rule the calendar repeats the renewal event by.
function cycleRule(cycle) {
  const freq = { week: "WEEKLY", month: "MONTHLY", year: "YEARLY" }[cycle.unit];
  return cycle.every === 1 ? `FREQ=${freq}` : `FREQ=${freq};INTERVAL=${cycle.every}`;
}

// Money -----------------------------------------------------------------------

// What one renewal comes to a month.
function monthlyAmount(amount, cycle) {
  const a = Number(amount) || 0;
  if (cycle.unit === "week") return (a * 52) / 12 / cycle.every;
  if (cycle.unit === "year") return a / 12 / cycle.every;
  return a / cycle.every;
}

const isActive = (data) => data.active !== false;

// Active subscriptions' cost a month by currency, the most common first.
// One in an unknown currency is left out: its amount means nothing summed.
function totals(records) {
  const sums = new Map();
  const counts = new Map();
  for (const r of records) {
    const cycle = cycleOf(r.data.cycle);
    if (!isActive(r.data) || !cycle || !isCode(r.data.currency)) continue;
    const code = r.data.currency;
    sums.set(code, (sums.get(code) || 0) + monthlyAmount(r.data.amount, cycle));
    counts.set(code, (counts.get(code) || 0) + 1);
  }
  return [...sums.entries()].sort((a, b) => counts.get(b[0]) - counts.get(a[0]) || b[1] - a[1])
    .map(([currency, month]) => ({ currency, month, year: month * 12 }));
}

function money(amount, currency, { whole = false, locale } = {}) {
  const digits = whole ? { maximumFractionDigits: 0 } : {};
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency, ...digits }).format(amount);
  } catch {
    return `${Number(amount).toFixed(whole ? 0 : 2)} ${currency}`;
  }
}

// Currencies ------------------------------------------------------------------

// ISO 4217 codes. Intl.NumberFormat formats any three letters, "DOL" too, so
// only this list says whether a code is real.
const FALLBACK_CODES = ["AED", "ARS", "AUD", "BRL", "CAD", "CHF", "CLP", "CNY", "COP", "CZK", "DKK", "EGP", "EUR", "GBP", "HKD", "HUF", "IDR", "ILS", "INR", "ISK", "JPY", "KRW", "MXN", "MYR", "NGN", "NOK", "NZD", "PHP", "PKR", "PLN", "RON", "SAR", "SEK", "SGD", "THB", "TRY", "TWD", "UAH", "USD", "VND", "ZAR"];
const CODES = (() => {
  try {
    const all = Intl.supportedValuesOf("currency");
    if (all.length) return new Set(all);
  } catch { /* older engines */ }
  return new Set(FALLBACK_CODES);
})();
const isCode = (code) => typeof code === "string" && CODES.has(code);
const DOLLARS = new Set(["AUD", "CAD", "NZD", "USD", "SGD", "HKD"]);
// Before 1.2.1 the currency was a text box that kept the first three
// letters of what was typed, so "dollars" was saved as "DOL". These are the
// cut-down words with one clear meaning; "DOL" is the workspace's dollar,
// and stays unknown in a workspace that doesn't use one. Others, such as
// "KRO" for kronor, stay as they are and show as unknown.
const CUT_WORDS = {
  DOL: "dollar", BUC: "dollar", AUS: "AUD", CAN: "CAD", POU: "GBP", STE: "GBP", QUI: "GBP",
  YEN: "JPY", YUA: "CNY", RMB: "CNY", RUP: "INR", WON: "KRW", REA: "BRL", SHE: "ILS", SWI: "CHF"
};

// The ISO code a stored currency stands for, or null when it is unknown or
// could be several. `home` is the workspace's own currency.
function repairedCurrency(stored, home) {
  const meant = CUT_WORDS[String(stored ?? "").toUpperCase()];
  if (!meant) return null;
  if (meant !== "dollar") return meant;
  return DOLLARS.has(home) ? home : null;
}

async function homeCurrency() {
  const code = (await aquamarine.workspace.info().catch(() => null))?.currency;
  return isCode(code) ? code : "USD";
}

// "AUD, Australian dollar", or the code alone where names are missing.
function currencyLabel(code) {
  try {
    const name = new Intl.DisplayNames(undefined, { type: "currency" }).of(code);
    return name && name !== code ? `${code}, ${name}` : code;
  } catch {
    return code;
  }
}

// The currency menu: those in use and the workspace's first, then the rest.
// A stored code that is not a currency stays chosen until it is changed, so
// a save never swaps it without the person seeing.
function currencyOptions(chosen, used, home) {
  const first = [...new Set([home, ...used].filter(isCode))].sort();
  const rest = [...CODES].filter((c) => !first.includes(c)).sort();
  const option = (code) => html`<option value="${code}"${code === chosen ? aquamarine.ui.raw(" selected") : ""}>${currencyLabel(code)}</option>`;
  const unknown = chosen && !isCode(chosen) ? html`<option value="${chosen}" selected>${chosen} (not a currency)</option>` : "";
  return html`${unknown}${first.map(option)}<optgroup label="All currencies">${rest.map(option)}</optgroup>`;
}

// The currency a new subscription starts with: the one most already use,
// else the workspace's.
async function defaultCurrency(records) {
  const counts = new Map();
  for (const r of records) if (isCode(r.data.currency)) counts.set(r.data.currency, (counts.get(r.data.currency) || 0) + 1);
  const used = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (used) return used[0];
  return homeCurrency();
}

function cycleText(cycle) {
  const c = cycleOf(cycle);
  if (!c) return "";
  return c.every === 1 ? `/ ${UNIT_SHORT[c.unit]}` : `every ${c.every} ${UNIT_SHORT[c.unit]}s`;
}

// "a month", "every 3 months": how a price reads beside its amount.
const perCycle = (cycle) => cycleText(cycle).replace("/ ", "a ");

function cycleValue(cycle) {
  if (typeof cycle === "string") return cycle;
  const c = cycleOf(cycle);
  if (!c) return "monthly";
  const named = Object.entries(NAMED).find(([, n]) => n.every === c.every && n.unit === c.unit);
  return named ? named[0] : `${c.every}:${c.unit}`;
}

function cycleFromValue(value) {
  if (NAMED[value]) return value;
  const [every, unit] = String(value || "").split(":");
  return cycleOf({ every: Number(every), unit });
}

// Calendar and tasks -------------------------------------------------------------

// What one record should have: its fields brought forward to today, the
// renewal event and the reminder task. Pure, so the same record gives the
// same plan on every device.
function planFor(data, today) {
  const cycle = cycleOf(data.cycle);
  if (!cycle || !DAY.test(data.next_renewal || "")) return null;
  // The anchor stays while next_renewal is one of its renewals; a date typed
  // elsewhere starts a new series.
  const kept = DAY.test(data.anchor || "") && data.anchor <= data.next_renewal && renewalOnOrAfter(data.anchor, cycle, data.next_renewal) === data.next_renewal;
  const anchor = kept ? data.anchor : data.next_renewal;
  const next = renewalOnOrAfter(anchor, cycle, today);
  // One fixed locale, so devices set to different ones write the same title
  // and don't keep rewriting each other's event.
  const price = money(Number(data.amount) || 0, data.currency, { locale: "en" });
  const active = isActive(data);
  const remind = Number.isInteger(data.remind_days) ? data.remind_days : DEFAULT_REMIND;
  const due = addDays(next, -remind);
  return {
    anchor,
    next,
    event: active ? { title: `${data.name} renews · ${price}`, day: anchor, recurrence: cycleRule(cycle) } : null,
    reminder: active && remind > 0
      ? { title: `Cancel or keep ${data.name}?`, due_on: due < today ? today : due, notes: `Renews ${dayWords(next)} for ${price}.`, for: next, planned: due }
      : null
  };
}

// "Sun 20 Dec 2026" for "2026-12-20", for text saved in a task. It is in
// one fixed language, as the price is, and not in the browser's words: some
// write "Sep" and others "Sept", and two devices would then keep rewriting
// each other's notes.
function dayWords(ymd) {
  const [y, m, d] = ymd.split("-").map(Number);
  const [weekday, day, month, year] = new Date(Date.UTC(y, m - 1, d)).toUTCString().split(" ");
  return `${weekday.slice(0, 3)} ${Number(day)} ${month} ${year}`;
}

function eventAttrs(wanted, zone) {
  return {
    title: wanted.title, all_day: true, recurrence: wanted.recurrence,
    starts_at: midnightIn(wanted.day, zone).toISOString(), ends_at: midnightIn(addDays(wanted.day, 1), zone).toISOString()
  };
}

const sameEvent = (event, attrs) => event.title === attrs.title && event.recurrence === attrs.recurrence && event.all_day === true && Date.parse(event.starts_at) === Date.parse(attrs.starts_at);

async function taskOrNull(id) {
  if (!id) return null;
  return aquamarine.tasks.get(id).catch(() => null);
}

// Deletes the reminder while it is open, as there is no question left to
// answer; a done one stays as a record of the answer. Returns whether it went.
async function removeReminder(id) {
  const task = await taskOrNull(id);
  if (!task || task.status === "done" || task.status === "wont_do") return false;
  await aquamarine.tasks.delete(id);
  return true;
}

// Keeps one event per record, as wanted.
async function syncEvent(record, wanted, events, zone) {
  const mine = events.filter((e) => e.record_id === record.id);
  const attrs = wanted && eventAttrs(wanted, zone);
  const keep = attrs ? mine[0] : null;
  for (const e of mine) if (e !== keep) await aquamarine.calendar.delete(e.id);
  if (attrs && !keep) await aquamarine.calendar.create({ ...attrs, record_id: record.id });
  else if (attrs && !sameEvent(keep, attrs)) await aquamarine.calendar.update(keep.id, attrs);
}

// The task's notes with the app's own sentence, "Renews Wed 20 May 2026 for
// $8.00.", replaced by `sentence`. The first versions wrote the date as
// 2026-05-20. A line that says more than that is a person's, and is kept.
function currentNotes(notes, sentence) {
  return notes?.replace(/^Renews (?:\w+ \d+ \w+ \d{4}|\d{4}-\d\d-\d\d) for [^ \d\n]*\d(?:[\d,.]*\d)?(?:\s?\p{Sc})?\.(?=\s|$)/mu, () => sentence);
}

// The reminder fields the record should hold once its task is in line.
// The task links the subscription, so it opens from the task.
async function syncReminder(record, wanted) {
  const data = record.data;
  const task = await taskOrNull(data.reminder_task_id);
  const open = task && task.status !== "done" && task.status !== "wont_do" ? task : null;
  if (!wanted) {
    if (open) await aquamarine.tasks.delete(open.id);
    return { reminder_task_id: null, reminder_for: null, reminder_due: null };
  }
  const url = /^https:\/\//i.test(data.website || "") ? data.website : undefined;
  const source = { date: wanted.for, date_kind: "renews", ...(url && { url }) };
  const attrs = { title: wanted.title, due_on: wanted.due_on, notes: wanted.notes, record_id: record.id, source };
  const fields = (id) => ({ reminder_task_id: id, reminder_for: wanted.for, reminder_due: wanted.planned });
  const sameRenewal = data.reminder_for === wanted.for;
  // The due date is set again only when the renewal or remind_days changes,
  // so one the person chose stays. Records saved by 1.9.1 or earlier have no
  // reminder_due. The title is left alone, so a retitled task stays so.
  if (open) {
    const planned = sameRenewal && (data.reminder_due ?? wanted.planned) === wanted.planned;
    const patch = changes(open, { ...(!planned && { due_on: attrs.due_on }), notes: currentNotes(open.notes, attrs.notes) });
    if (Object.keys(patch).length) await aquamarine.tasks.update(open.id, { ...patch, record_id: record.id, source });
    return fields(open.id);
  }
  // This renewal's reminder was done or deleted: it is answered. reminder_due
  // stays as it was, so a reopened task still gets a later change of date.
  if (data.reminder_task_id && sameRenewal) return { reminder_task_id: data.reminder_task_id, reminder_for: wanted.for };
  const made = await aquamarine.tasks.create(attrs);
  return fields(made.id);
}

// The fields of `patch` that differ from `data`, with null for removal.
function changes(data, patch) {
  const out = {};
  for (const [key, value] of Object.entries(patch)) if ((data[key] ?? null) !== (value ?? null)) out[key] = value;
  return out;
}

async function reconcileAll() {
  const zone = await workspaceZone();
  const today = dayIn(new Date(), zone);
  const records = await aquamarine.records.list(SUBS, { limit: LIST_LIMIT });
  const events = await aquamarine.calendar.list();
  // A full page may leave events out, so each record then asks for its own.
  const whole = events.length < EVENT_LIST_LIMIT;
  const home = await homeCurrency();
  let failed = false;
  for (const record of records) {
    const code = record.data && !isCode(record.data.currency) ? repairedCurrency(record.data.currency, home) : null;
    if (code) {
      const fixed = await aquamarine.records.update(SUBS, record.id, { currency: code }).then(() => true, () => false);
      if (fixed) record.data = { ...record.data, currency: code };
    }
    const plan = record.data && planFor(record.data, today);
    if (!plan) continue;
    const patch = { anchor: plan.anchor, next_renewal: plan.next };
    await (whole ? Promise.resolve(events) : aquamarine.calendar.list({ record_id: record.id }))
      .then((own) => syncEvent(record, plan.event, own, zone))
      .catch(() => { failed = true; });
    await syncReminder(record, plan.reminder).then((fields) => Object.assign(patch, fields), () => { failed = true; });
    const changed = changes(record.data, patch);
    if (Object.keys(changed).length) {
      await aquamarine.records.update(SUBS, record.id, changed);
      record.data = withoutNulls({ ...record.data, ...changed });
    }
  }
  // Events whose subscription was deleted elsewhere, when the list is whole.
  if (records.length < LIST_LIMIT && whole) {
    const ids = new Set(records.map((r) => r.id));
    for (const e of events) if (!ids.has(e.record_id)) await aquamarine.calendar.delete(e.id).catch(() => {});
  }
  if (!failed) notice = "";
  else if (!calendarWarned) {
    calendarWarned = true;
    notice = "Your subscriptions are saved, but their renewals couldn't go on your calendar or tasks. They'll be added once that works again.";
  }
  return records;
}

// One pass at a time, and at most one waiting, which reads the records anew.
let chain = Promise.resolve();
let waiting = null;
function reconcile() {
  if (waiting) return waiting;
  waiting = chain.then(() => {
    waiting = null;
    return reconcileAll();
  });
  chain = waiting.catch(() => null);
  return waiting;
}

// "change" fires on any synced change in the workspace, so a pass it
// starts waits for the burst to settle and runs at most once a minute.
let settleTimer = null;
let lastChangePass = 0;
aquamarine.events.on("change", () => {
  if (settleTimer) return;
  const wait = Math.max(SETTLE_MS, lastChangePass + CHANGE_GAP_MS - Date.now());
  settleTimer = setTimeout(() => {
    settleTimer = null;
    lastChangePass = Date.now();
    reconcile().catch(() => {});
  }, wait);
});

// View ----------------------------------------------------------------------

function byName(a, b) {
  return a.data.name.localeCompare(b.data.name);
}

function byRenewal(a, b) {
  return (a.data.next_renewal || "9999").localeCompare(b.data.next_renewal || "9999") || byName(a, b);
}

// The first currency's monthly total is the one large figure.
const unknownActive = (records) => records.filter((r) => isActive(r.data) && !isCode(r.data.currency));

function totalsBlock(records) {
  const sums = totals(records);
  const left = unknownActive(records).length;
  if (!sums.length && !left) return "";
  const year = (t) => `a month, about ${money(t.year, t.currency, { whole: true })} a year`;
  const [first, ...rest] = sums;
  const main = first ? html`<p><strong class="ext-figure">${money(first.month, first.currency)}</strong> <span class="muted">${year(first)}</span></p>` : "";
  const uncounted = left ? html`<p><button type="button" class="ext-link" data-go="unknown">${left.toLocaleString()} not counted: unknown currency</button></p>` : "";
  return html`<div class="ext-figures">${main}${rest.map((t) => html`<p class="muted">and ${money(t.month, t.currency)} ${year(t)}</p>`)}${uncounted}</div>`;
}

function unknownPage(records) {
  const rows = unknownActive(records).sort(byName);
  const body = rows.length ? html`<ul class="ext-rows">${rows.map((r) => row(r))}</ul>` : emptyState("Every subscription has a currency");
  return html`${backLink("Subscriptions")}<header><h1>Unknown currency</h1></header>${body}`;
}

function monthName(ymd, today) {
  const [y, m] = ymd.split("-").map(Number);
  const name = new Date(Date.UTC(y, m - 1, 1)).toLocaleString(undefined, { month: "long", timeZone: "UTC" });
  return String(y) === today.slice(0, 4) ? name : `${name} ${y}`;
}

// "Next 7 days", "Later in <this month>", next month, then "Later".
function dateGroups(active, today) {
  const weekEnd = addDays(today, 6);
  const nextMonth = addDays(`${today.slice(0, 7)}-01`, 31).slice(0, 7);
  const groups = new Map();
  for (const r of [...active].sort(byRenewal)) {
    const day = r.data.next_renewal || "";
    const key = !DAY.test(day) ? "No renewal date"
      : day <= weekEnd ? "Next 7 days"
        : day.slice(0, 7) === today.slice(0, 7) ? `Later in ${monthName(day, today)}`
          : day.slice(0, 7) === nextMonth ? monthName(day, today) : "Later";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return groups;
}

function categoryGroups(active) {
  const groups = new Map();
  for (const r of [...active].sort(byName)) {
    const category = (r.data.category || "").trim() || "Other";
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push(r);
  }
  const order = [...groups.keys()].sort((a, b) => (a === "Other") - (b === "Other") || a.localeCompare(b));
  return new Map(order.map((c) => [c, groups.get(c)]));
}

async function grouping() {
  const { group } = await aquamarine.settings.get().catch(() => ({}));
  return group === "category" ? "category" : "date";
}

const subscriptionList = aquamarine.ui.list({
  id: "subscriptions",
  placeholder: "Search subscriptions",
  text: ({ data: d }) => [d.name, d.category, d.notes, d.website]
});

// Paused rows sit under their own "Paused" heading, except in a search,
// where each says so itself.
function row(r, { found = false } = {}) {
  const d = r.data;
  const active = isActive(d);
  const renews = !active ? (found ? "Paused" : "") : DAY.test(d.next_renewal || "") ? html`Renews ${aquamarine.ui.date(d.next_renewal)}` : "No renewal date";
  const menu = aquamarine.ui.rowMenu([
    { label: "Edit", go: `${r.id}/edit` },
    { label: active ? "Pause" : "Resume", action: "active", value: r.id },
    { label: "Delete subscription", action: "delete", value: r.id, danger: true }
  ]);
  return html`<li data-record="${SUBS}/${r.id}"><button type="button" class="ext-item" data-go="${r.id}"><span class="ext-item-text"><strong>${d.name}</strong><span class="muted">${renews}${unknownCurrency(d)}</span></span><span class="ext-aside"><strong>${money(Number(d.amount) || 0, d.currency)}</strong><span>${perCycle(d.cycle)}</span></span></button>${menu}</li>`;
}

function unknownCurrency(d) {
  return isCode(d.currency) ? "" : html` <span class="chip">Unknown currency</span>`;
}

function noticeOn(path) {
  if (!notice) return "";
  noticePath = path;
  return html`<p class="ext-notice" role="status">${notice}</p>`;
}

async function listPage(records) {
  const shown = noticeOn("");
  const header = html`<header><h1>Subscriptions</h1><div class="actions">${aquamarine.ui.overflowMenu([{ label: "New subscription", icon: "plus", go: "new", key: "n", primary: true }])}</div></header>`;
  if (!records.length) return header + shown + emptyState("No subscriptions yet");
  const { items, active: searching, toolbar } = subscriptionList.apply([...records].sort(byName));
  if (searching) {
    return header + toolbar + shown + (items.length
      ? html`<ul class="ext-rows">${items.map((r) => row(r, { found: true }))}</ul>`
      : emptyState("Nothing matches", { label: "Clear", action: subscriptionList.clearAction }));
  }
  const by = await grouping();
  const active = records.filter((r) => isActive(r.data));
  const groups = by === "date" ? dateGroups(active, dayIn(new Date(), await workspaceZone())) : categoryGroups(active);
  const inactive = records.filter((r) => !isActive(r.data)).sort(byName);
  const pressed = (value) => (by === value ? "true" : "false");
  const option = (value, label) => html`<button type="button" data-action="group" data-value="${value}" aria-pressed="${pressed(value)}">${label}</button>`;
  const toggle = html`<div class="ext-toggle" role="group" aria-label="Group by">${option("date", "Date")}${option("category", "Category")}</div>`;
  return header + toolbar + shown + html`<div class="ext-summary">${aquamarine.ui.raw(totalsBlock(records))}${toggle}</div>` +
    [...groups, ...(inactive.length ? [["Paused", inactive]] : [])].map(([title, rows]) => aquamarine.ui.section(title, html`<ul class="ext-rows">${rows.map((r) => row(r))}</ul>`)).join("");
}

function detailPage(record) {
  const d = record.data;
  const remind = Number.isInteger(d.remind_days) ? d.remind_days : DEFAULT_REMIND;
  const fact = (label, value) => (value ? html`<dt>${label}</dt><dd>${value}</dd>` : "");
  const shown = noticeOn(record.id);
  const active = isActive(d);
  return aquamarine.ui.recordHeader({
    back: { label: "Subscriptions", go: "" },
    title: active ? d.name : html`${d.name} <span class="chip">Paused</span>`,
    record: `${SUBS}/${record.id}`,
    actions: [
      { label: "Edit", icon: "pencil", go: `${record.id}/edit`, key: "e", primary: true },
      active ? { label: "Pause", action: "active", value: record.id } : { label: "Resume", action: "active", value: record.id, collapse: "never" },
      { label: "Delete subscription", action: "delete", value: record.id, danger: true }
    ]
  }) +
    shown +
    html`<div class="ext-split"><div class="ext-main"><div class="ext-figures"><p><span class="ext-figure">${money(Number(d.amount) || 0, d.currency)}</span> ${perCycle(d.cycle)}${unknownCurrency(d)}</p>` +
    (active && DAY.test(d.next_renewal || "") ? html`<p>Renews ${aquamarine.ui.date(d.next_renewal)}, ${aquamarine.ui.date(d.next_renewal, { relative: true })}</p>` : "") +
    html`</div>` +
    (d.notes ? aquamarine.ui.section("Notes", html`<p class="ext-lede">${d.notes}</p>`) : "") +
    aquamarine.ui.section("Linked from", aquamarine.ui.mentions(record.id, { empty: "" })) +
    html`</div><aside class="ext-side" aria-label="Details"><dl class="ext-facts-list ext-facts-aligned">` +
    fact("Reminder", active ? (remind > 0 ? `${remind} ${remind === 1 ? "day" : "days"} before it renews` : "Off") : "") +
    fact("Category", (d.category || "").trim() || "Other") +
    fact("Website", /^https?:\/\//.test(d.website || "") ? html`<button type="button" class="ext-link" data-url="${d.website}">${d.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</button>` : d.website) +
    fact("Shared with", (d.shared_with || []).length ? aquamarine.ui.raw(d.shared_with.map((ref) => aquamarine.ui.recordLink(ref)).join(", ")) : "") +
    html`</dl></aside></div>`;
}

// A field with the save's error under it when the error is about this field.
function field(label, input, key) {
  const wrong = key && problem?.field === key;
  return html`<label class="ext-field${wrong ? " invalid" : ""}"><span>${label}</span>${input}${wrong ? html`<small class="ext-field-error" role="alert">${problem.text}</small>` : ""}</label>`;
}

function editPage(record, draft, { currency, used, home }) {
  const d = draft || record?.data || { currency, cycle: "monthly", remind_days: DEFAULT_REMIND };
  return aquamarine.ui.formPage({
    back: record ? { label: record.data.name, go: record.id } : { label: "Subscriptions", go: "" },
    title: record ? `Edit ${record.data.name}` : "New subscription",
    action: "save",
    error: problem && !problem.field ? problem.text : null,
    ready: !!draft,
    fields: aquamarine.ui.raw(editFields(d, { currency, used, home }))
  });
}

function editFields(d, { currency, used, home }) {
  const option = (value, label, on) => html`<option value="${value}"${on ? aquamarine.ui.raw(" selected") : ""}>${label}</option>`;
  const cycle = cycleValue(d.cycle);
  const choices = CYCLE_CHOICES.some(([v]) => v === cycle) ? CYCLE_CHOICES : [...CYCLE_CHOICES, [cycle, `Every ${cycleText(cycleFromValue(cycle)).replace(/^every /, "")}`]];
  // A reminder saved over MCP or before the menu keeps its own entry.
  const remind = Number.isInteger(d.remind_days) ? d.remind_days : DEFAULT_REMIND;
  const reminders = REMIND_CHOICES.includes(remind) ? REMIND_CHOICES : [...REMIND_CHOICES, remind].sort((a, b) => a - b);
  const remindLabel = (n) => (n === 0 ? "Off" : `${n} ${n === 1 ? "day" : "days"} before`);
  return field("Name", html`<input name="sub_name" value="${d.name ?? ""}" maxlength="120" required autofocus>`, "name") +
    html`<div class="ext-row">` +
    field("Price", html`<input type="number" name="amount" value="${d.amount ?? ""}" min="0" step="0.01" required>`, "amount") +
    field("Currency", html`<select name="currency" required>${currencyOptions(d.currency ?? currency, used, home)}</select>`, "currency") +
    field("Renews", html`<select name="cycle">${choices.map(([v, label]) => option(v, label, v === cycle))}</select>`, "cycle") +
    html`</div><div class="ext-row">` +
    field("Next renewal", html`<input type="date" name="next_renewal" value="${d.next_renewal ?? ""}" required>`, "next_renewal") +
    field("Reminder", html`<select name="remind_days">${reminders.map((n) => option(n, remindLabel(n), n === remind))}</select>`) +
    html`</div>` +
    field("Category", html`<input name="category" value="${d.category ?? ""}" maxlength="60" placeholder="e.g. Streaming">`) +
    field("Website", html`<input type="url" name="website" value="${d.website ?? ""}" maxlength="2000">`) +
    html`<div class="ext-field${problem?.field === "shared_with" ? " invalid" : ""}"><span>Shared with</span>${aquamarine.ui.recordPicker("shared_with", d.shared_with || [], { placeholder: "Add a person", kinds: ["people/people"] })}${problem?.field === "shared_with" ? html`<small class="ext-field-error" role="alert">${problem.text}</small>` : ""}</div>` +
    field("Notes", html`<textarea name="notes" rows="3" maxlength="5000">${d.notes ?? ""}</textarea>`) +
    html`<label class="ext-check"><input type="checkbox" name="active" value="1"${isActive(d) ? aquamarine.ui.raw(" checked") : ""}><span>Active</span></label>`;
}

const list = (value) => (Array.isArray(value) ? value : value == null || value === "" ? [] : [value]);

// The form's fields as a record, or the field that is wrong and why.
function formToData(fields) {
  const text = (key, max) => String(fields[key] ?? "").trim().slice(0, max);
  const amount = Math.round(parseFloat(fields.amount) * 100) / 100;
  const remind = parseInt(fields.remind_days, 10);
  const data = {
    name: text("sub_name", 120),
    amount,
    currency: text("currency", 3),
    cycle: cycleFromValue(fields.cycle),
    next_renewal: text("next_renewal", 10),
    remind_days: Number.isInteger(remind) ? Math.min(60, Math.max(0, remind)) : DEFAULT_REMIND,
    category: text("category", 60) || null,
    website: text("website", 2000) || null,
    notes: String(fields.notes ?? "").trim().slice(0, 5000) || null,
    shared_with: list(fields.shared_with).slice(0, 20),
    active: fields.active ? null : false
  };
  if (!data.shared_with.length) data.shared_with = null;
  const error = !data.name ? { field: "name", text: "Give it a name." }
    : !(amount >= 0) ? { field: "amount", text: "Write the price as a number, such as 15.99." }
      : !isCode(data.currency) ? { field: "currency", text: "Choose a currency from the list." }
        : !data.cycle ? { field: "cycle", text: "Choose how often it renews." }
          : !DAY.test(data.next_renewal) ? { field: "next_renewal", text: "Choose the date it next renews." }
            // An app older than the picker's `kinds` offers every record.
            : !list(data.shared_with).every((ref) => /^people\/[\w-]{1,64}$/.test(ref)) ? { field: "shared_with", text: "Only people can be chosen here." }
              : null;
  return { data, error };
}

const withoutNulls = (data) => Object.fromEntries(Object.entries(data).filter(([, v]) => v != null));

aquamarine.views.register({
  id: "subscriptions",
  name: "Subscriptions",
  icon: "credit-card",
  async render({ path }) {
    const [id, sub = ""] = path.split("/");
    if (noticePath !== null && noticePath !== path) notice = "";
    if (!notice) noticePath = null;
    if (id !== "new" && sub !== "edit") drafts.clear();
    try {
      if (!id) {
        const saved = () => aquamarine.records.list(SUBS, { limit: LIST_LIMIT });
        // A search draws on every pause in typing, so it leaves the calendar alone.
        return listPage(await (subscriptionList.search ? saved() : reconcile().catch(saved)));
      }
      if (id === "unknown") return unknownPage(await aquamarine.records.list(SUBS, { limit: LIST_LIMIT }));
      const currencies = async () => {
        const all = await aquamarine.records.list(SUBS, { limit: LIST_LIMIT });
        return { currency: await defaultCurrency(all), used: all.map((r) => r.data.currency), home: await homeCurrency() };
      };
      if (id === "new") return editPage(null, drafts.get(path), await currencies());
      const record = await aquamarine.records.get(SUBS, id).catch((e) => {
        if (e.message === "not found") return null;
        throw e;
      });
      if (!record) return html`${backLink("Subscriptions")}${emptyState("This subscription was deleted")}`;
      if (sub === "edit") return editPage(record, drafts.get(path), { ...(await currencies()), currency: record.data.currency });
      return detailPage(record);
    } finally {
      problem = null;
    }
  },
  async action(name, data, { path }) {
    if (name === "undo_run") return runUndo(String(data.value));
    const [id] = path.split("/");
    if (name === "save") {
      const { data: sub, error } = formToData(data);
      if (error) {
        drafts.set(path, sub);
        problem = error;
        return;
      }
      // Kept until saved, so a failed save still shows what was typed.
      drafts.set(path, { ...sub });
      // The typed date starts the series the next renewals count from.
      sub.anchor = sub.next_renewal;
      const saved = id === "new" ? (await aquamarine.records.create(SUBS, withoutNulls(sub))).id : id;
      if (id !== "new") await aquamarine.records.update(SUBS, id, sub);
      drafts.delete(path);
      // The record page shows the saved record at once; its renewals reach
      // the calendar and tasks while it is open.
      reconcile().catch(() => {});
      return { go: saved };
    }
    if (name === "group") {
      await aquamarine.settings.set({ ...(await aquamarine.settings.get().catch(() => ({}))), group: data.value === "category" ? "category" : "date" });
      return;
    }
    if (name === "active") {
      const record = await aquamarine.records.get(SUBS, String(data.value));
      await aquamarine.records.update(SUBS, record.id, { active: isActive(record.data) ? false : null });
      await reconcile().catch(() => {});
      return;
    }
    if (name === "delete") {
      const record = await aquamarine.records.get(SUBS, String(data.value));
      for (const e of await aquamarine.calendar.list({ record_id: record.id }).catch(() => [])) await aquamarine.calendar.delete(e.id).catch(() => {});
      const removed = await removeReminder(record.data.reminder_task_id).catch(() => false);
      await aquamarine.records.delete(SUBS, record.id);
      // A pass that read the record before it went may have put its event back.
      await reconcile().catch(() => {});
      const undo = undoToast(async () => {
        // Without the deleted reminder's id, reconcile makes it again.
        const back = removed ? withoutNulls({ ...record.data, reminder_task_id: null, reminder_for: null }) : record.data;
        await aquamarine.records.create(SUBS, back, { id: record.id, tags: record.tags || [] });
        await reconcile().catch(() => {});
        return { go: record.id };
      });
      return { go: "", toast: { text: `Deleted ${record.data.name}`, undo } };
    }
  }
});
