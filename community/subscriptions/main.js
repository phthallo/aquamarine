// Subscriptions: what you pay for, what it comes to, and when each renews.
// Paths: "" (list), "new", "<id>" and "<id>/edit".
//
// Every active subscription keeps one repeating all-day event, linked to its
// record, and while `remind_days` is above 0 one open "Cancel or keep?"
// task. `reconcile` brings both in line with the records, so a record added
// or changed over MCP gets them too.
const SUBS = "subscriptions";
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY = /^[A-Z]{3}$/;
const DEFAULT_REMIND = 3;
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
const REGION_CURRENCY = {
  US: "USD", AU: "AUD", GB: "GBP", CA: "CAD", NZ: "NZD", IN: "INR", JP: "JPY", CN: "CNY", KR: "KRW", CH: "CHF",
  SE: "SEK", NO: "NOK", DK: "DKK", PL: "PLN", CZ: "CZK", HU: "HUF", BR: "BRL", MX: "MXN", ZA: "ZAR", SG: "SGD", HK: "HKD",
  IL: "ILS", TR: "TRY", ID: "IDR", PH: "PHP", TH: "THB", MY: "MYR", AR: "ARS", CL: "CLP", CO: "COP"
};
const EURO = new Set(["AT", "BE", "CY", "DE", "EE", "ES", "FI", "FR", "GR", "HR", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PT", "SI", "SK"]);
// The region of a time zone, for the regions above. Every Australia/ zone is AU.
const ZONE_REGION = {
  "America/New_York": "US", "America/Chicago": "US", "America/Denver": "US", "America/Los_Angeles": "US", "America/Phoenix": "US",
  "America/Anchorage": "US", "Pacific/Honolulu": "US", "America/Toronto": "CA", "America/Vancouver": "CA", "America/Edmonton": "CA",
  "America/Winnipeg": "CA", "America/Halifax": "CA", "America/St_Johns": "CA", "America/Regina": "CA", "Pacific/Auckland": "NZ",
  "Pacific/Chatham": "NZ", "Europe/London": "GB", "Europe/Dublin": "IE", "Europe/Berlin": "DE", "Europe/Paris": "FR",
  "Europe/Madrid": "ES", "Europe/Rome": "IT", "Europe/Amsterdam": "NL", "Europe/Brussels": "BE", "Europe/Vienna": "AT",
  "Europe/Lisbon": "PT", "Europe/Helsinki": "FI", "Europe/Athens": "GR", "Europe/Zurich": "CH", "Europe/Stockholm": "SE",
  "Europe/Oslo": "NO", "Europe/Copenhagen": "DK", "Europe/Warsaw": "PL", "Europe/Prague": "CZ", "Europe/Budapest": "HU",
  "Europe/Istanbul": "TR", "Asia/Tokyo": "JP", "Asia/Shanghai": "CN", "Asia/Seoul": "KR", "Asia/Singapore": "SG",
  "Asia/Hong_Kong": "HK", "Asia/Kolkata": "IN", "Asia/Calcutta": "IN", "Asia/Jerusalem": "IL", "Asia/Jakarta": "ID",
  "Asia/Manila": "PH", "Asia/Bangkok": "TH", "Asia/Kuala_Lumpur": "MY", "America/Sao_Paulo": "BR", "America/Mexico_City": "MX",
  "America/Argentina/Buenos_Aires": "AR", "America/Santiago": "CL", "America/Bogota": "CO", "Africa/Johannesburg": "ZA"
};
const SETTLE_MS = 2000;
const CHANGE_GAP_MS = 60_000;
const LIST_LIMIT = 500;
// calendar.list without a record returns at most this many events.
const EVENT_LIST_LIMIT = 200;

const { html } = aquamarine.ui;

// Shown once, on the next render.
let notice = "";
let calendarWarned = false;
let problem = "";
const drafts = new Map();
// Deleted records by id, for Undo.
const deleted = new Map();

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
function totals(records) {
  const sums = new Map();
  const counts = new Map();
  for (const r of records) {
    const cycle = cycleOf(r.data.cycle);
    if (!isActive(r.data) || !cycle) continue;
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

const regionCurrency = (region) => (EURO.has(region) ? "EUR" : REGION_CURRENCY[region]);

// The currency a new subscription starts with: the one most already use,
// else the one of the workspace time zone's region, else the device's.
function defaultCurrency(records, zone) {
  const counts = new Map();
  for (const r of records) counts.set(r.data.currency, (counts.get(r.data.currency) || 0) + 1);
  const used = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (used) return used[0];
  const fromZone = regionCurrency(zone?.startsWith("Australia/") ? "AU" : ZONE_REGION[zone]);
  if (fromZone) return fromZone;
  try {
    return regionCurrency(new Intl.Locale(new Intl.NumberFormat().resolvedOptions().locale).maximize().region) || "USD";
  } catch {
    return "USD";
  }
}

function cycleText(cycle) {
  const c = cycleOf(cycle);
  if (!c) return "";
  return c.every === 1 ? `/ ${UNIT_SHORT[c.unit]}` : `every ${c.every} ${UNIT_SHORT[c.unit]}s`;
}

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
      ? { title: `Cancel or keep ${data.name}?`, due_on: due < today ? today : due, notes: `Renews ${next} for ${price}.`, for: next }
      : null
  };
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
  if (!task || task.status === "done") return false;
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

// The reminder fields the record should hold once its task is in line.
async function syncReminder(data, wanted) {
  const task = await taskOrNull(data.reminder_task_id);
  const open = task && task.status !== "done" ? task : null;
  if (!wanted) {
    if (open) await aquamarine.tasks.delete(open.id);
    return { reminder_task_id: null, reminder_for: null };
  }
  const attrs = { title: wanted.title, due_on: wanted.due_on, notes: wanted.notes };
  // The title is left alone, so a task the person retitled stays so.
  if (open) {
    if (open.due_on !== attrs.due_on) await aquamarine.tasks.update(open.id, { due_on: attrs.due_on, notes: attrs.notes });
    return { reminder_task_id: open.id, reminder_for: wanted.for };
  }
  // This renewal's reminder was done or deleted: it is answered.
  if (data.reminder_task_id && data.reminder_for === wanted.for) return { reminder_task_id: data.reminder_task_id, reminder_for: wanted.for };
  const made = await aquamarine.tasks.create(attrs);
  return { reminder_task_id: made.id, reminder_for: wanted.for };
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
  let failed = false;
  for (const record of records) {
    const plan = record.data && planFor(record.data, today);
    if (!plan) continue;
    const patch = { anchor: plan.anchor, next_renewal: plan.next };
    await (whole ? Promise.resolve(events) : aquamarine.calendar.list({ record_id: record.id }))
      .then((own) => syncEvent(record, plan.event, own, zone))
      .catch(() => { failed = true; });
    await syncReminder(record.data, plan.reminder).then((fields) => Object.assign(patch, fields), () => { failed = true; });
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
  if (failed && !calendarWarned) {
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

function totalsBlock(records) {
  const sums = totals(records);
  if (!sums.length) return "";
  const line = (t) => `≈ ${money(t.month, t.currency)} / month · ${money(t.year, t.currency, { whole: true })} / year`;
  return html`<p class="ext-lede"><strong>${line(sums[0])}</strong>${sums.slice(1).map((t) => html`<br><span class="muted">${line(t)}</span>`)}</p>`;
}

function row(r, size) {
  const d = r.data;
  const active = isActive(d);
  const price = `${money(Number(d.amount) || 0, d.currency)} ${cycleText(d.cycle)}`;
  // One template: joining html values with + makes a plain string, which the
  // list's own template would then escape.
  const renews = active && DAY.test(d.next_renewal || "") ? html`<span class="ext-aside">${size === "compact" ? "" : "Renews "}${aquamarine.ui.date(d.next_renewal)}</span>` : "";
  return html`<li><button type="button" class="ext-item" data-go="${r.id}"><span class="ext-item-text"><strong>${d.name}</strong><span class="muted">${price}</span></span>${renews}</button><label class="ext-check"><input type="checkbox" data-action="active" data-value="${r.id}"${active ? aquamarine.ui.raw(" checked") : ""}><span class="ext-sr">Active</span></label></li>`;
}

function listPage(records, size) {
  const shown = notice ? html`<p class="ext-notice" role="status">${notice}</p>` : "";
  notice = "";
  const header = html`<header><h1>Subscriptions</h1><div class="actions">${aquamarine.ui.overflowMenu([{ label: "New subscription", icon: "plus", go: "new", key: "n", primary: true }])}</div></header>`;
  if (!records.length) {
    return header + shown + html`<div class="ext-empty"><p>No subscriptions yet. Add what you pay for, or press Ctrl+J and ask the AI to add them.</p><button type="button" class="btn" data-go="new">Add a subscription</button></div>`;
  }
  const active = records.filter((r) => isActive(r.data));
  const groups = new Map();
  for (const r of active.sort(byName)) {
    const category = (r.data.category || "").trim() || "Other";
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push(r);
  }
  const order = [...groups.keys()].sort((a, b) => (a === "Other") - (b === "Other") || a.localeCompare(b));
  const inactive = records.filter((r) => !isActive(r.data)).sort(byName);
  return header + shown + totalsBlock(records) +
    order.map((c) => html`<section class="section"><h2>${c}</h2><ul class="ext-rows">${groups.get(c).map((r) => row(r, size))}</ul></section>`).join("") +
    (inactive.length ? html`<section class="section"><h2>Inactive</h2><ul class="ext-rows">${inactive.map((r) => row(r, size))}</ul></section>` : "");
}

function detailPage(record) {
  const d = record.data;
  const remind = Number.isInteger(d.remind_days) ? d.remind_days : DEFAULT_REMIND;
  const fact = (label, value) => (value ? html`<dt>${label}</dt><dd>${value}</dd>` : "");
  const shown = notice ? html`<p class="ext-notice" role="status">${notice}</p>` : "";
  notice = "";
  return html`<button type="button" class="ext-back" data-go="">Subscriptions</button>` +
    html`<header><h1>${d.name}</h1><div class="actions">${aquamarine.ui.overflowMenu([
      { label: "Delete subscription", action: "delete", value: record.id, confirm: `Delete ${d.name}?`, body: "Its renewals leave your calendar.", danger: true, collapse: "always" },
      { label: "Edit", icon: "pencil", go: `${record.id}/edit`, key: "e", primary: true }
    ])}</div></header>` +
    shown +
    html`<dl class="ext-facts-list">` +
    fact("Price", `${money(Number(d.amount) || 0, d.currency)} ${cycleText(d.cycle)}`) +
    fact("Next renewal", isActive(d) && DAY.test(d.next_renewal || "") ? aquamarine.ui.date(d.next_renewal) : "") +
    fact("Status", isActive(d) ? "Active" : "Paused or cancelled") +
    fact("Reminder", isActive(d) ? (remind > 0 ? `${remind} ${remind === 1 ? "day" : "days"} before it renews` : "Off") : "") +
    fact("Category", (d.category || "").trim() || "Other") +
    fact("Website", /^https?:\/\//.test(d.website || "") ? html`<button type="button" class="ext-link" data-url="${d.website}">${d.website}</button>` : d.website) +
    fact("Shared with", (d.shared_with || []).length ? aquamarine.ui.raw(d.shared_with.map((ref) => aquamarine.ui.recordLink(ref)).join(", ")) : "") +
    html`</dl>` +
    (d.notes ? html`<p class="ext-lede">${d.notes}</p>` : "");
}

function field(label, input) {
  return html`<label class="ext-field"><span>${label}</span>${input}</label>`;
}

function editPage(record, draft, currency) {
  const d = draft || record?.data || { currency, cycle: "monthly", remind_days: DEFAULT_REMIND };
  const cycle = cycleValue(d.cycle);
  const choices = CYCLE_CHOICES.some(([v]) => v === cycle) ? CYCLE_CHOICES : [...CYCLE_CHOICES, [cycle, `Every ${cycleText(cycleFromValue(cycle)).replace(/^every /, "")}`]];
  const error = problem ? html`<p class="ext-error" role="alert">${problem}</p>` : "";
  const back = record ? record.id : "";
  return html`<button type="button" class="ext-back" data-go="${back}">${record ? record.data.name : "Subscriptions"}</button>` +
    html`<header><h1>${record ? "Edit subscription" : "New subscription"}</h1></header>` + error +
    html`<form class="ext-form" data-action="save">` +
    field("Name", html`<input name="sub_name" value="${d.name ?? ""}" maxlength="120" required>`) +
    html`<div class="ext-row">` +
    field("Price", html`<input type="number" name="amount" value="${d.amount ?? ""}" min="0" step="0.01" required>`) +
    field("Currency", html`<input name="currency" value="${d.currency ?? currency}" maxlength="3" required>`) +
    field("Renews", html`<select name="cycle">${choices.map(([v, label]) => html`<option value="${v}"${v === cycle ? aquamarine.ui.raw(" selected") : ""}>${label}</option>`)}</select>`) +
    html`</div><div class="ext-row">` +
    field("Next renewal", html`<input type="date" name="next_renewal" value="${d.next_renewal ?? ""}" required>`) +
    field("Remind me, days before", html`<input type="number" name="remind_days" value="${d.remind_days ?? DEFAULT_REMIND}" min="0" max="60" step="1">`) +
    html`</div>` +
    field("Category", html`<input name="category" value="${d.category ?? ""}" maxlength="60" placeholder="e.g. Streaming">`) +
    field("Website", html`<input type="url" name="website" value="${d.website ?? ""}" maxlength="2000">`) +
    html`<div class="ext-field"><span>Shared with</span>${aquamarine.ui.recordPicker("shared_with", d.shared_with || [], { placeholder: "Add a person" })}</div>` +
    field("Notes", html`<textarea name="notes" rows="3" maxlength="5000">${d.notes ?? ""}</textarea>`) +
    html`<label class="ext-check"><input type="checkbox" name="active" value="1"${isActive(d) ? aquamarine.ui.raw(" checked") : ""}><span>Active</span></label>` +
    html`<div class="ext-row-actions"><button type="submit" class="btn-primary">Save</button><button type="button" class="btn" data-go="${back}">Cancel</button></div>` +
    html`</form>`;
}

const list = (value) => (Array.isArray(value) ? value : value == null || value === "" ? [] : [value]);

// The form's fields as a record, or a message saying what is wrong.
function formToData(fields) {
  const text = (key, max) => String(fields[key] ?? "").trim().slice(0, max);
  const amount = Math.round(parseFloat(fields.amount) * 100) / 100;
  const remind = parseInt(fields.remind_days, 10);
  const data = {
    name: text("sub_name", 120),
    amount,
    currency: text("currency", 3).toUpperCase(),
    cycle: cycleFromValue(fields.cycle),
    next_renewal: text("next_renewal", 10),
    remind_days: Number.isInteger(remind) ? Math.min(60, Math.max(0, remind)) : DEFAULT_REMIND,
    category: text("category", 60) || null,
    website: text("website", 2000) || null,
    notes: String(fields.notes ?? "").trim().slice(0, 5000) || null,
    shared_with: list(fields.shared_with).filter((ref) => /^people\/[\w-]{1,64}$/.test(ref)).slice(0, 20),
    active: fields.active ? null : false
  };
  if (!data.shared_with.length) data.shared_with = null;
  const error = !data.name ? "Give it a name."
    : !(amount >= 0) ? "Write the price as a number, such as 15.99."
      : !CURRENCY.test(data.currency) ? "Write the currency as a three-letter code, such as USD or EUR."
        : !data.cycle ? "Choose how often it renews."
          : !DAY.test(data.next_renewal) ? "Choose the date it next renews."
            : "";
  return { data, error };
}

const withoutNulls = (data) => Object.fromEntries(Object.entries(data).filter(([, v]) => v != null));

aquamarine.views.register({
  id: "subscriptions",
  name: "Subscriptions",
  icon: "star",
  async render({ path, size }) {
    const [id, sub = ""] = path.split("/");
    if (id !== "new" && sub !== "edit") drafts.clear();
    try {
      if (!id) return listPage(await reconcile().catch(() => aquamarine.records.list(SUBS, { limit: LIST_LIMIT })), size);
      if (id === "new") return editPage(null, drafts.get(path), defaultCurrency(await aquamarine.records.list(SUBS, { limit: LIST_LIMIT }), await workspaceZone()));
      const record = await aquamarine.records.get(SUBS, id).catch((e) => {
        if (e.message === "not found") return null;
        throw e;
      });
      if (!record) return html`<button type="button" class="ext-back" data-go="">Subscriptions</button><div class="ext-empty"><p>This subscription was deleted.</p></div>`;
      if (sub === "edit") return editPage(record, drafts.get(path), record.data.currency);
      return detailPage(record);
    } finally {
      problem = "";
    }
  },
  async action(name, data, { path }) {
    const [id] = path.split("/");
    if (name === "save") {
      const { data: sub, error } = formToData(data);
      if (error) {
        drafts.set(path, sub);
        problem = error;
        return;
      }
      drafts.delete(path);
      // The typed date starts the series the next renewals count from.
      sub.anchor = sub.next_renewal;
      const saved = id === "new" ? (await aquamarine.records.create(SUBS, withoutNulls(sub))).id : id;
      if (id !== "new") await aquamarine.records.update(SUBS, id, sub);
      // The record page shows the saved record at once; its renewals reach
      // the calendar and tasks while it is open.
      reconcile().catch(() => {});
      return { go: saved };
    }
    if (name === "active") {
      await aquamarine.records.update(SUBS, String(data.item), { active: data.value ? null : false });
      await reconcile().catch(() => {});
      return;
    }
    if (name === "delete") {
      const record = await aquamarine.records.get(SUBS, String(data.value));
      for (const e of await aquamarine.calendar.list({ record_id: record.id }).catch(() => [])) await aquamarine.calendar.delete(e.id).catch(() => {});
      const removed = await removeReminder(record.data.reminder_task_id).catch(() => false);
      await aquamarine.records.delete(SUBS, record.id);
      deleted.set(record.id, { record, removed });
      // A pass that read the record before it went may have put its event back.
      await reconcile().catch(() => {});
      return { go: "", toast: { text: `Deleted ${record.data.name}`, undo: { action: "restore", value: record.id, label: "Undo" } } };
    }
    if (name === "restore") {
      const gone = deleted.get(String(data.value));
      if (!gone) return;
      deleted.delete(gone.record.id);
      // Without the deleted reminder's id, reconcile makes it again.
      const back = gone.removed ? withoutNulls({ ...gone.record.data, reminder_task_id: null, reminder_for: null }) : gone.record.data;
      await aquamarine.records.create(SUBS, back, { id: gone.record.id, tags: gone.record.tags || [] });
      await reconcile().catch(() => {});
      return { go: gone.record.id };
    }
  }
});
