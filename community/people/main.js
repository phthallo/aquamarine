// People: a tab for the people you know, the dates to remember about them,
// and when you last talked. Paths: "" (list), "<id>" and its tabs
// "<id>/timeline", "<id>/gifts", "<id>/money", then "<id>/edit" and "new".
// "<id>/notes" from older links shows the overview, which holds the notes.
aquamarine.ui.style(`
.people-star { color: var(--accent-text); vertical-align: -2px; }
.people-star svg { fill: currentColor; }
.people-row .ext-item-text > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.people-next { margin: 0 0 24px; }
.people-next-add > summary { display: inline-block; }
.people-next-add > summary::before { content: none; }
.people-next-add[open] > summary { display: none; }
.people-quicklog { display: flex; flex-direction: column; gap: 8px; margin: 0 0 12px; }
.people-quicklog > textarea { width: 100%; box-sizing: border-box; min-height: 0; field-sizing: content; resize: none; font: inherit; line-height: 1.5; }
.people-quicklog-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.people-quicklog-row > select { flex: 0 0 auto; width: auto; }
.people-quicklog-row > input[type="date"] { flex: 1 1 100px; width: auto; min-width: 0; max-width: 150px; }
/* On a touch screen the whole field opens the picker, and with its icon a
   narrow one cuts off the year. */
@container ext-view (width < 420px) { @media (pointer: coarse) { .people-quicklog-row > input[type="date"]::-webkit-calendar-picker-indicator { display: none; } } }
.people-quicklog-row > .ext-select { flex: 0 0 auto; width: auto; min-width: 0; }
.people-quicklog-more { display: contents; }
.people-quicklog-more > summary { list-style: none; cursor: pointer; }
.people-quicklog-more > summary::-webkit-details-marker { display: none; }
.people-quicklog-more > summary::before, .people-quicklog-more[open] > summary::before { content: none; }
.people-quicklog-more::details-content { display: contents; }
.people-quicklog-more:not([open]) > .people-quicklog-extra { display: none; }
.people-quicklog-more[open] > summary { color: var(--ink-3); }
.people-quicklog-extra { order: 10; flex: 1 1 100%; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.people-quicklog-extra > input[type="time"] { flex: 0 0 auto; width: 120px; }
.people-quicklog-extra > :not(input):not(label) { flex: 1 1 200px; }
.people-quicklog-row > .btn { flex: none; margin-left: auto; }
.people-remove { color: var(--ink-3); }
details.ext-more.people-add-menu { display: inline-block; align-self: flex-start; }
details.people-add-menu > summary { list-style: none; gap: 6px; }
details.people-add-menu > summary::before, details.people-add-menu[open] > summary::before { content: none; }
.people-add-menu > .ext-more-items { position: static; margin-top: 4px; width: max-content; }
/* The button reaches into the row's padding, so it adds no height to the line. */
.people-log-head > .people-remove { margin: -6px 0 -6px auto; align-self: center; }
@media (pointer: coarse) { .people-log-head > .people-remove { margin-block: -10px; } }
.people-settled > li { color: var(--ink-3); }
.people-amount { display: flex; align-items: center; gap: 8px; }
.people-log-list { list-style: none; margin: 0; padding: 0; }
.people-log-list > li { padding: 10px 0; font-size: var(--text-base); }
.people-log-list > li + li { border-top: 1px solid var(--line); }
.people-log-head { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.people-log-head strong { font-weight: 500; }
.people-log-head .muted { font-size: var(--text-sm); }
.people-log-list > li > p { margin: 4px 0 0; white-space: pre-wrap; color: var(--ink-2); }
.ext-repeat > .people-date-input { flex: 2 1 280px; }
.people-date-input { display: flex; gap: 12px; align-items: center; flex-wrap: wrap; max-width: 440px; }
.people-date-input input[type="date"] { flex: 0 1 180px; min-width: 0; }
`);
const PEOPLE = "people";
const INTERACTIONS = "interactions";
const GIFTS = "gifts";
const DEBTS = "debts";
const KINDS = { talked: "Talked", call: "Call", message: "Message", met: "Met up", meal: "Meal", trip: "Trip", email: "Email", gift: "Gift" };
const GIFT_STATUS = { idea: "Idea", given: "Given", received: "Received" };
const CONTACT_TYPES = { email: "Email", phone: "Phone", address: "Address" };
const NETWORKS = {
  instagram: "Instagram", x: "X", bluesky: "Bluesky", mastodon: "Mastodon", threads: "Threads", facebook: "Facebook",
  linkedin: "LinkedIn", tiktok: "TikTok", github: "GitHub", whatsapp: "WhatsApp", signal: "Signal", telegram: "Telegram",
  discord: "Discord", website: "Website", other: "Other"
};
// What the other person is to this one. A relationship saved on one person
// shows on the other's page as its inverse.
const RELATIONS = ["partner", "spouse", "parent", "child", "sibling", "friend", "coworker", "roommate", "neighbor", "ex"];
const INVERSE = {
  partner: "partner", spouse: "spouse", parent: "child", child: "parent", sibling: "sibling", friend: "friend",
  coworker: "coworker", roommate: "roommate", neighbor: "neighbor", ex: "ex",
  mother: "child", father: "child", son: "parent", daughter: "parent", sister: "sibling", brother: "sibling",
  husband: "spouse", wife: "spouse", boyfriend: "partner", girlfriend: "partner"
};
const TABS = [["", "Overview", "user"], ["timeline", "Timeline", "calendar"], ["gifts", "Gifts", "gift"], ["money", "Money", "credit-card"]];
const UPCOMING_DAYS = 30;
const MAX_OTHER_NAMES = 20;
const DAY = 86_400_000;
const HOUR = 3_600_000;
// "1990-04-12", or "--04-12" when the year is unknown.
const DATE = /^(?:(\d{4})-|--)(\d{2})-(\d{2})$/;
const FULL_DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;
// When someone close became close: "2021", "2021-04" or "2021-04-12".
const SINCE = /^\d{4}(-\d{2}(-\d{2})?)?$/;

// Shown once, on the next render after "Remind me" or a save with a
// calendar problem. It is markup: escape what goes in.
let notice = "";
let problem = "";
// Errors shown under their field on the edit form, by field name.
let fieldErrors = {};
// Actions a list row's ⋯ menu runs on the person named in its value.
const ROW_ACTIONS = new Set(["archive", "delete"]);
// The edit form while rows are added or removed, by path. Dropped when the
// person leaves the form.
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
// The Timeline's log form filled in from a note's "Log as hangout", by
// person id, until it is logged.
const logDrafts = new Map();
// A deleted person's photo stays stored until their Undo has left the screen.
const PHOTO_KEPT_MS = 2 * 60 * 1000;
// The add form open on the Gifts or Money tab, as "gift:<id>" or "debt:<id>".
let adding = "";
// How long before a birthday its task reminds.
const REMIND_DAYS = 2;

const { escape } = aquamarine.ui;

function today() {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function iso(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

// All-day events start at midnight in the workspace's zone, as the calendar
// draws them, so a device in another zone neither spreads them over two days
// nor keeps moving a birthday another device wrote.
function midnightIn(y, m, d, zone) {
  if (!zone) return new Date(y, m - 1, d);
  const offset = (at) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
      timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric"
    }).formatToParts(new Date(at)).map((part) => [part.type, Number(part.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - at;
  };
  const wall = Date.UTC(y, m - 1, d);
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

function dayOrToday(value) {
  return FULL_DATE.test(String(value || "")) ? String(value) : iso(today());
}

// "1990-04-12" or "--04-12": the next time it comes round, and the years
// since when the year is known.
function nextOccurrence(value, from = today()) {
  const m = DATE.exec(value || "");
  if (!m) return null;
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  let next = new Date(from.getFullYear(), month, day);
  if (next < from) next = new Date(from.getFullYear() + 1, month, day);
  const year = m[1] ? Number(m[1]) : null;
  return { date: next, days: Math.round((next - from) / DAY), years: year ? next.getFullYear() - year : null };
}

// A date in the workspace's date format, without a year for "--04-12".
function shownDate(value) {
  const m = DATE.exec(value || "");
  if (!m) return escape(value);
  // Aquamarine 0.1.2's ui.date reads "--MM-DD" as a day in 2001; its kit has no ui.undo.
  if (m[1] || aquamarine.ui.undo) return String(aquamarine.ui.date(value));
  return new Date(2000, Number(m[2]) - 1, Number(m[3])).toLocaleDateString(undefined, { day: "numeric", month: "long" });
}

function whenText(days) {
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return `In ${days} days`;
}

// "3 days ago", with the date on hover.
function ago(isoDate) {
  return String(aquamarine.ui.date(isoDate, { relative: true }));
}

// The workspace's currency, read on each render of a person; amounts owed
// are all in it.
let currency = null;

function money(amount) {
  const digits = { minimumFractionDigits: Number.isInteger(amount) ? 0 : 2, maximumFractionDigits: 2 };
  try {
    if (currency) return Number(amount).toLocaleString(undefined, { style: "currency", currency, ...digits });
  } catch { /* an unknown code: the number alone */ }
  return Number(amount).toLocaleString(undefined, digits);
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function avatar(p, size = "medium") {
  return aquamarine.ui.avatar({ image: p.photo, name: p.name }, { size });
}

// The dates that come round every year: the birthday and dates marked yearly.
function datesOf(p) {
  return [...(p.birthday ? [{ label: "Birthday", date: p.birthday }] : []), ...(p.dates || []).filter((d) => d.yearly)];
}

const contactsOf = (p) => p.contacts || [];

const socialsOf = (p) => p.socials || [];

function contactUrl(c) {
  if (c.type === "email") return `mailto:${c.value.trim()}`;
  if (c.type === "phone") return c.value.replace(/[^\d+]/g, "") ? `tel:${c.value.replace(/[^\d+]/g, "")}` : null;
  return `https://www.openstreetmap.org/search?query=${encodeURIComponent(c.value)}`;
}

function socialUrl(network, handle) {
  const h = String(handle || "").trim();
  if (/^https?:\/\//i.test(h)) return h;
  const user = encodeURIComponent(h.replace(/^@/, ""));
  switch (network) {
    case "instagram": return `https://www.instagram.com/${user}`;
    case "x": return `https://x.com/${user}`;
    case "bluesky": return `https://bsky.app/profile/${user}`;
    case "threads": return `https://www.threads.net/@${user}`;
    case "facebook": return `https://www.facebook.com/${user}`;
    case "linkedin": return `https://www.linkedin.com/in/${user}`;
    case "tiktok": return `https://www.tiktok.com/@${user}`;
    case "github": return `https://github.com/${user}`;
    case "telegram": return `https://t.me/${user}`;
    case "whatsapp": { const digits = h.replace(/\D/g, ""); return digits ? `https://wa.me/${digits}` : null; }
    case "mastodon": { const m = /^@?([^@\s]+)@([\w.-]+)$/.exec(h); return m ? `https://${m[2]}/@${encodeURIComponent(m[1])}` : null; }
    case "website": return /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(h) ? `https://${h}` : null;
    default: return null;
  }
}

function linked(text, url) {
  return url ? `<a data-url="${escape(url)}">${escape(text)}</a>` : escape(text);
}

// "Climbing partner, since March 2021".
function closeLine(close) {
  const kind = String(close.kind || "");
  const [year, month, day] = String(close.since || "").split("-").map(Number);
  const since = !SINCE.test(close.since || "") ? ""
    : day ? new Date(year, month - 1, day).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" })
      : month ? new Date(year, month - 1, 1).toLocaleDateString(undefined, { year: "numeric", month: "long" })
        : String(year);
  return escape(kind.charAt(0).toUpperCase() + kind.slice(1)) + (since ? `, since ${escape(since)}` : "");
}

// Paragraphs of Markdown with links, bold and italics. Links to records
// ("aquamarine:people/<id>") become pills the app names.
function prose(source) {
  const emphasis = (escaped) => escaped
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*\w])([*_])(?!\s)([^*_]+?)\2(?!\w)/g, "$1<em>$3</em>");
  const inline = (raw) => {
    let out = "";
    let last = 0;
    for (const m of raw.matchAll(/\[([^\]]+)\]\(([^)\s]+)\)/g)) {
      out += emphasis(escape(raw.slice(last, m.index)));
      const ref = m[2].startsWith("aquamarine:") ? m[2].slice("aquamarine:".length) : "";
      out += RECORD_REF.test(ref) ? aquamarine.ui.recordLink(ref) : /^https?:\/\//.test(m[2]) ? linked(m[1], m[2]) : escape(m[0]);
      last = m.index + m[0].length;
    }
    return out + emphasis(escape(raw.slice(last)));
  };
  return String(source || "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
    .map((p) => `<p>${p.split(/\r?\n/).map(inline).join("<br>")}</p>`).join("");
}

// Birthdays and other dates coming up for everyone, and planned hangouts,
// soonest first.
function upcoming(people, interactions) {
  const out = [];
  for (const person of people) {
    for (const d of datesOf(person.data)) {
      const next = nextOccurrence(d.date);
      if (next && next.days <= UPCOMING_DAYS) out.push({ person, label: d.label, ...next });
    }
  }
  const byId = new Map(people.map((p) => [p.id, p]));
  const now = today();
  for (const i of interactions) {
    if (!(i.data.date > iso(now))) continue;
    const days = Math.round((new Date(`${i.data.date}T00:00:00`) - now) / DAY);
    const person = byId.get((i.data.person_ids || [])[0]);
    if (person && days <= UPCOMING_DAYS) out.push({ person, label: `${KINDS[i.data.kind] || "Hangout"} planned`, days, years: null });
  }
  return out.sort((a, b) => a.days - b.days);
}

// The latest past interaction with each person; planned ones do not count.
function lastContact(interactions) {
  const now = iso(today());
  const last = new Map();
  for (const i of interactions) {
    const date = i.data.date;
    if (!date || date > now) continue;
    for (const id of i.data.person_ids || []) {
      if (!last.has(id) || last.get(id) < date) last.set(id, date);
    }
  }
  return last;
}

// Without empty names, repeats and the person's own name.
function otherNames(names, own) {
  const key = (name) => name.normalize("NFKC").toLowerCase();
  const seen = new Set(["", key(own)]);
  return names.map((name) => name.trim().replace(/\s+/g, " ")).filter((name) => !seen.has(key(name)) && seen.add(key(name)));
}

function work(p) {
  return p.job && p.company ? `${p.job} at ${p.company}` : p.job || p.company || "";
}

const byName = (a, b) => a.data.name.localeCompare(b.data.name);

// A person saved with only spaces for a name (from MCP or the API) still needs
// a name to show and to say in labels.
const nameOf = (data) => String(data.name || "").trim() || "No name";
const shown = (data) => ({ ...data, name: nameOf(data) });

function row(p, detail, aside = "") {
  const menu = aquamarine.ui.rowMenu([
    { label: "Edit", go: `${p.id}/edit` },
    { label: p.data.archived ? "Unarchive" : "Archive", action: "archive", value: p.id },
    { label: "Delete person", action: "delete", value: p.id, danger: true }
  ]);
  return `<li data-record="people/${escape(p.id)}"><button type="button" class="ext-item people-row" data-go="${escape(p.id)}">${avatar(p.data)}` +
    `<span class="ext-item-text"><strong>${escape(nameOf(p.data))}${p.data.favorite ? ' <span class="ext-icon people-star" data-icon="star"></span><span class="sr-only">Favorite</span>' : ""}</strong>${detail ? `<span class="muted">${detail}</span>` : ""}</span>` +
    `${aside ? `<span class="ext-aside">${aside}</span>` : ""}</button>${menu}</li>`;
}

// The day to show under a task about the person. A task is never encrypted, so
// it gets none while the interactions are.
async function lastSpoke(id) {
  const { encrypted } = await aquamarine.workspace.info();
  if (encrypted?.includes(INTERACTIONS)) return null;
  return lastContact(await aquamarine.records.list(INTERACTIONS, { filter: { person_ids: [id] } })).get(id) ?? null;
}

// When each person was last logged, kept from the latest list render for the
// list's sort and filter.
let lastSeen = new Map();

function isDue(p) {
  if (!p.data.stay_in_touch_days) return false;
  const seen = lastSeen.get(p.id);
  return !seen || (today() - new Date(`${seen}T00:00:00`)) / DAY >= p.data.stay_in_touch_days;
}

const SHOW = { favorites: (p) => p.data.favorite, close: (p) => !!p.data.close, due: isDue, archived: (p) => p.data.archived };
const list = aquamarine.ui.list({
  id: "people",
  placeholder: "Search people",
  text: (p) => {
    const d = p.data;
    return [d.name, d.nickname, ...(d.other_names || []), d.company, d.job, d.how_met, d.close?.kind, d.close?.summary, d.notes, d.food, ...(p.tags || []),
      ...(d.pets || []).map((x) => x.name), ...contactsOf(d).map((x) => x.value), ...socialsOf(d).map((x) => x.handle)];
  },
  pageSize: 50,
  sorts: [
    // Favorites come first by name, so they need no list of their own.
    { id: "name", label: "Name", key: (p) => `${p.data.favorite ? 0 : 1} ${p.data.name}` },
    { id: "birthday", label: "Next birthday", key: (p) => nextOccurrence(p.data.birthday)?.days },
    { id: "talked", label: "Last talked", key: (p) => lastSeen.get(p.id), desc: true },
    { id: "added", label: "Recently added", key: (p) => p.created_at, desc: true }
  ],
  filters: [
    {
      id: "show",
      label: "Show",
      all: "Everyone",
      options: [{ value: "favorites", label: "Favorites" }, { value: "close", label: "Close to you" }, { value: "due", label: "Due a catch-up" }, { value: "archived", label: "Archived" }],
      match: (p, value) => !!SHOW[value]?.(p)
    },
    {
      id: "tag",
      label: "Tag",
      options: (all) => [...new Set(all.flatMap((p) => p.tags || []))].sort((a, b) => a.localeCompare(b)),
      match: (p, value) => (p.tags || []).includes(value)
    }
  ]
});

// The two reminder lists show a few rows until opened, so everyone else stays
// near the top. A person's page shows as many of their latest entries.
const FEW = 3;
const opened = new Set();
const firstRows = (id, rows) => (opened.has(id) ? rows : rows.slice(0, FEW));
const allLink = (id, count) => (count > FEW && !opened.has(id) ? `<button type="button" class="ext-link" data-action="show_all" data-value="${id}">Show all ${count}</button>` : "");

const group = (title, body, options) => String(aquamarine.ui.section(title, aquamarine.ui.raw(body), options));

function listPage(everyone, interactions, ideas) {
  const last = lastSeen = lastContact(interactions);
  const unarchived = everyone.filter((p) => !p.data.archived);
  // Archived people show when they are looked for, or when there is nobody else.
  const all = list.search || list.filter("show") === "archived" || !unarchived.length;
  const { items: shown, total, active: filtering, toolbar, more } = list.apply(all ? everyone : unarchived, { count: everyone.length });
  const ideaCount = new Map();
  for (const g of ideas) for (const id of giftPeople(g)) ideaCount.set(id, (ideaCount.get(id) || 0) + 1);
  const soon = filtering ? [] : upcoming(unarchived, interactions);
  const due = filtering ? [] : unarchived.filter(isDue);
  // One row per person, at their soonest date; later ones join its line.
  const soonByPerson = new Map();
  for (const s of soon) soonByPerson.set(s.person.id, [...(soonByPerson.get(s.person.id) || []), s]);
  const soonHtml = soonByPerson.size
    ? group("Coming up", `<ul class="ext-rows">${firstRows("soon", [...soonByPerson.values()]).map(([first, ...later]) => {
      const n = ideaCount.get(first.person.id);
      const detail = [
        `${escape(first.label)}${first.years ? `, turns ${first.years}` : ""}`,
        ...later.map((s) => `${escape(s.label).toLowerCase()} ${whenText(s.days).toLowerCase()}`),
        later.length ? "" : n ? plural(n, "gift idea") : ""
      ].filter(Boolean).join(", ");
      return row(first.person, detail, whenText(first.days));
    }).join("")}</ul>${allLink("soon", soonByPerson.size)}`)
    : "";
  const dueHtml = due.length
    ? group("Get in touch", `<ul class="ext-rows">${firstRows("due", due).map((p) => row(p, escape(work(p.data)), last.get(p.id) ? `Talked ${ago(last.get(p.id))}` : "Never logged")).join("")}</ul>${allLink("due", due.length)}`)
    : "";
  const detail = list.filter("show") === "close" ? (p) => closeLine(p.data.close) : (p) => escape(work(p.data) || (p.data.close?.kind ?? ""));
  const rows = shown.length
    ? group(filtering ? "Matches" : "Everyone", `<ul class="ext-rows">${shown.map((p) => row(p, detail(p), p.data.archived ? "Archived" : last.get(p.id) ? `Talked ${ago(last.get(p.id))}` : "")).join("")}</ul>${more}`, filtering ? {} : { count: total })
    : String(everyone.length ? emptyState("Nothing matches", { label: "Clear", action: list.clearAction }) : emptyState("No people yet"));
  const actions = `<div class="actions">${aquamarine.ui.overflowMenu([{ label: "New person", icon: "plus", go: "new", key: "n", primary: true }])}</div>`;
  return `<header><h1>People</h1>${actions}</header>` +
    toolbar + (soonHtml && dueHtml ? `<div class="ext-split ext-split-even">${soonHtml}${dueHtml}</div>` : soonHtml + dueHtml) + rows;
}

function deleteLink(action, id, what) {
  return `<button type="button" class="btn-quiet small people-remove" data-action="${action}" data-value="${escape(id)}" aria-label="Delete ${what}" title="Delete ${what}"><span class="ext-icon" data-icon="x"></span></button>`;
}

// What a row's button sends for a life event or a date, which have no id.
// The page may be older than the record, so the row is found again by its
// label, its date and whether it's yearly. The position only makes the values
// of equal rows differ.
const rowValue = (row, i) => JSON.stringify([row.label, row.date, !!row.yearly, i]);
function findRow(rows, value) {
  let sent;
  try { sent = JSON.parse(value); } catch { return -1; }
  return Array.isArray(sent) ? rows.findIndex((row) => row.label === sent[0] && row.date === sent[1] && !!row.yearly === sent[2]) : -1;
}

// The people a person knows: those listed on their record, and those who
// list them, with the relationship turned round.
function relationsOf(record, everyone) {
  const byId = new Map(everyone.map((e) => [e.id, e]));
  const out = new Map();
  for (const r of record.data.relationships || []) {
    const other = byId.get(r.person_id);
    if (other) out.set(other.id, { person: other, kind: r.kind });
  }
  for (const other of everyone) {
    if (other.id === record.id || out.has(other.id)) continue;
    const r = (other.data.relationships || []).find((x) => x.person_id === record.id);
    if (r) out.set(other.id, { person: other, kind: INVERSE[String(r.kind).toLowerCase()] || "knows them" });
  }
  return [...out.values()].sort((a, b) => byName(a.person, b.person));
}

function profileHeader(record, tab, counts) {
  const p = shown(record.data);
  const subtitle = [p.pronouns || "", work(p)].filter(Boolean).join(", ");
  const tabs = TABS.map(([path, label, icon]) => ({ label, icon, go: path ? `${record.id}/${path}` : record.id, count: counts[path] || 0 }));
  const header = aquamarine.ui.recordHeader({
    back: { label: "People", go: "" },
    title: p.name,
    subtitle,
    media: { image: p.photo, name: p.name },
    record: `people/${record.id}`,
    toggles: [{ label: p.favorite ? "Unfavorite" : "Favorite", icon: "star", on: !!p.favorite, action: "favorite" }],
    actions: [
      { label: "Edit", icon: "pencil", go: `${record.id}/edit`, key: "e", primary: true },
      { label: "Ask about this", ask: true },
      { label: p.archived ? "Unarchive" : "Archive", action: "archive" },
      { label: `Delete ${p.name}`, action: "delete", danger: true }
    ]
  });
  return header +
    (p.archived ? `<p class="ext-notice ext-notice-quiet" role="status">${escape(p.name)} is archived, so they're left out of the list, reminders and your calendar. <button type="button" class="ext-link" data-action="archive">Unarchive</button></p>` : "") +
    aquamarine.ui.tabs(tabs, tab ? `${record.id}/${tab}` : record.id, { label: `About ${p.name}`, panel: "person-page" });
}

function overviewTab(record, everyone, interactions) {
  const p = shown(record.data);
  const byId = new Map(everyone.map((e) => [e.id, e]));
  const birthday = p.birthday && nextOccurrence(p.birthday);
  const introducer = p.introduced_by && byId.get(p.introduced_by);
  const remind = (value) => ` <button type="button" class="ext-link" data-action="remind" data-value="${escape(value)}">Add a task</button>`;
  // A countdown and a task button only for dates that repeat.
  const dateRow = (label, value, next, task) => [label,
    `<span>${shownDate(value)}</span>${next ? ` <span class="muted">${next.years && task === "birthday" ? `turns ${next.years} ` : ""}${whenText(next.days).toLowerCase()}</span>${remind(task)}` : ""}`];
  const dates = [
    ...(p.birthday ? [dateRow("Birthday", p.birthday, birthday, "birthday")] : []),
    ...(p.dates || []).map((d, i) => dateRow(escape(d.label), d.date, d.yearly ? nextOccurrence(d.date) : null, rowValue(d, i)))
  ];
  const details = [
    ["Goes by", p.nickname ? escape(p.nickname) : ""],
    ["Other names", (p.other_names || []).map(escape).join(", ")],
    ["Get in touch", p.stay_in_touch_days ? `Every ${p.stay_in_touch_days} days` : ""],
    ["Food", p.food ? escape(p.food) : ""],
    ["Pets", (p.pets || []).map((pet) => `${escape(pet.name)}${pet.kind ? ` <span class="muted">${escape(pet.kind)}</span>` : ""}`).join(", ")]
  ].filter(([, v]) => v);
  const about = [
    ["To you", p.close?.kind ? closeLine(p.close).replace(/, since (.+)$/, ' <span class="muted">since $1</span>') : ""],
    ["How you met", p.how_met ? escape(p.how_met) : ""],
    ["Introduced by", introducer ? `<button type="button" class="ext-link" data-go="${escape(introducer.id)}">${escape(introducer.data.name)}</button>` : ""]
  ].filter(([, v]) => v);
  const facts = (rows) => rows.length ? `<dl class="ext-facts-list ext-facts-aligned">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>` : "";
  const section = (title, body) => body ? group(title, body) : "";
  const contacts = contactsOf(p).map((c) => [c.label ? escape(c.label.charAt(0).toUpperCase() + c.label.slice(1)) : CONTACT_TYPES[c.type] || "Contact", linked(c.value, contactUrl(c))]);
  const socials = socialsOf(p).map((s) => [escape(s.label || NETWORKS[s.network] || "Other"), linked(s.handle, socialUrl(s.network, s.handle))]);
  const reach = [...contacts, ...socials];
  const rels = relationsOf(record, everyone).map(({ person, kind }) =>
    `<li data-record="people/${escape(person.id)}"><button type="button" class="ext-item people-row" data-go="${escape(person.id)}">${avatar(person.data, "small")}<span class="ext-item-text"><strong>${escape(person.data.name)}</strong><span class="muted">${escape(kind)}</span></span></button></li>`).join("");
  const tags = record.tags || [];
  const summary = p.close?.kind && p.close.summary ? prose(p.close.summary) : "";
  const empty = !about.length && !details.length && !reach.length && !rels && !dates.length && !tags.length;
  const known = [...about, ...dates, ...details];
  const now = iso(today());
  const latest = interactions.filter((i) => i.data.date && i.data.date <= now)
    .sort((a, b) => b.data.date.localeCompare(a.data.date)).slice(0, FEW);
  return `<div class="ext-split">` +
    (reach.length ? `<div class="ext-side ext-side-first">${section("Reach", facts(reach))}</div>` : "") +
    `<div class="ext-main">` + quickLog(record, everyone) +
      logSuggestions(record, section("Latest", latest.length ? `<ul class="people-log-list">${latest.map((i) => logItem(record, i, byId)).join("")}</ul>` : "")) +
      notesSection(record) +
    `</div><aside class="ext-side" aria-label="Details">` +
      section("About", (known.length ? facts(known) : "") + summary + (tags.length ? `<p class="ext-tag-chips">${tags.map((t) => aquamarine.ui.tag(t)).join("")}</p>` : "")) +
      section("People they know", rels ? `<ul class="ext-rows">${rels}</ul>` : "") +
      (empty ? `<p class="muted">No details yet</p>` : "") +
      // What notes say about them. An older app has no place for it.
      (aquamarine.ui.part ? aquamarine.ui.part("facts", record.id) : "") +
    `</aside></div>`;
}

function notesSection(record) {
  const p = shown(record.data);
  return `<section class="section">` +
      aquamarine.ui.writingField("notes", p.notes || "", { action: "notes", label: "Notes", placeholder: `Anything to remember about ${p.name}`, maxLength: 20000 }) +
    `</section>` +
    String(aquamarine.ui.section("Linked from", aquamarine.ui.mentions(record.id, { empty: "", noteAction: { action: "log_note", label: "Log as hangout" } })));
}

// Where the app shows the AI's waiting changes to this person's log. An
// older app has no place for them and lists them above the view.
function logSuggestions(record, entries = "", at) {
  const { ui } = aquamarine;
  if (!ui.suggestions) return entries;
  return String(ui.suggestions(ui.raw(entries), {
    collection: "interactions", record: record.id, owner: "person_ids", kind: "kind", date: "date", time: "time", text: "summary", refs: "refs", at
  }));
}

function logItem(record, i, byId) {
  const others = (i.data.person_ids || []).filter((id) => id !== record.id).map((id) => byId.get(id)).filter(Boolean);
  return `<li data-entry="${escape(i.id)}" data-entry-date="${escape(i.data.date || "")}"><div class="people-log-head"><strong>${escape(KINDS[i.data.kind] || "Note")}</strong>` +
    `<span class="muted">${i.data.date ? ago(i.data.date) : "Undated"}${i.data.time ? ` at ${escape(i.data.time)}` : ""}</span>` +
    `${others.length ? `<span class="muted">with ${others.map((o) => escape(o.data.name)).join(", ")}</span>` : ""}` +
    `${i.data.event_id ? `<span class="muted">On your calendar</span>` : ""}` +
    deleteLink("forget", i.id, "this log entry") + `</div>` +
    `${i.data.summary ? `<p>${escape(i.data.summary)}</p>` : ""}` +
    `${(i.data.refs || []).length ? `<p class="muted">Linked: ${i.data.refs.map((r) => aquamarine.ui.recordLink(r)).join(", ")}</p>` : ""}</li>`;
}

const RECORD_REF = /^[a-z0-9][a-z0-9-]{1,63}\/[\w-]{1,64}$/;
const refsOf = (value) => [...new Set([value].flat().map((v) => String(v ?? "")).filter((r) => RECORD_REF.test(r)))].slice(0, 20);

function simpleItem(title, date, detail, remove) {
  return `<li data-entry-date="${escape(date || "")}"><div class="people-log-head"><strong>${title}</strong><span class="muted">${ago(date)}</span>${detail ? `<span class="muted">${detail}</span>` : ""}${remove}</div></li>`;
}

// Everything that happened with and to a person, newest first, under the
// year it happened; planned hangouts first.
const LIFE_EVENT = "life_event";

// One box for anything that happened: a catch-up, a plan or a life event.
// The rarer fields wait under More so the box stays one line plus a row.
function quickLog(record, everyone) {
  const p = shown(record.data);
  const draft = logDrafts.get(record.id) || {};
  const kinds = [...Object.entries(KINDS), [LIFE_EVENT, "Life event"]];
  const kindOptions = kinds.map(([k, label]) => `<option value="${k}"${k === (draft.kind || "talked") ? " selected" : ""}>${label}</option>`).join("");
  const field = aquamarine.ui.writingField("next_time", p.next_time || "", { action: "next_time", label: "Next time", maxLength: 2000 });
  const next = p.next_time
    ? `<div class="people-next">${field}</div>`
    : `<details class="people-next people-next-add"><summary class="ext-link">Add a note for next time</summary>${field}</details>`;
  return `<form class="people-quicklog" data-action="log" data-guard>` +
      `<textarea name="summary" rows="1" maxlength="5000" placeholder="What did you talk about?" aria-label="What did you talk about?">${escape(draft.summary || "")}</textarea>` +
      `<div class="people-quicklog-row">` +
        `<select name="kind" aria-label="What happened">${kindOptions}</select>` +
        `<input type="date" name="date" value="${escape(draft.date || iso(today()))}" aria-label="When" required>` +
        `<details class="people-quicklog-more"><summary class="btn-quiet small">More</summary><div class="people-quicklog-extra">` +
          `<input type="time" name="time" aria-label="Time">` +
          aquamarine.ui.choicesPicker("with", choices(everyone, record.id), [], { label: "With" }) +
          aquamarine.ui.recordPicker("refs", [], { placeholder: "Link a record" }) +
          `<label class="ext-check"><input type="checkbox" name="calendar" value="1"> Add to calendar</label>` +
        `</div></details>` +
        `<button class="btn">Log</button>` +
      `</div>` +
    `</form>` + next;
}

function timelineTab(record, everyone, interactions, gifts, debts) {
  const p = shown(record.data);
  const byId = new Map(everyone.map((e) => [e.id, e]));
  const now = iso(today());
  const planned = interactions.filter((i) => i.data.date > now).sort((a, b) => a.data.date.localeCompare(b.data.date));
  const items = [
    ...interactions.filter((i) => !(i.data.date > now)).map((i) => ({ date: i.data.date || "", html: logItem(record, i, byId) })),
    ...(p.life_events || []).map((e, i) => ({
      date: e.date,
      html: simpleItem(escape(e.label), e.date, "Life event", deleteLink("event_remove", rowValue(e, i), "this life event"))
    })),
    ...gifts.filter((g) => g.data.status !== "idea" && g.data.date).map((g) => {
      const others = namesOf(giftPeople(g).filter((p) => p !== record.id), byId);
      return { date: g.data.date, html: simpleItem(escape(g.data.title), g.data.date, `${g.data.status === "given" ? "Gift given" : "Gift received"}${others ? `, with ${others}` : ""}`, "") };
    }),
    ...debts.filter((d) => d.data.date).map((d) => {
      const others = namesOf(d.data.with_ids, byId);
      return {
        date: d.data.date,
        html: simpleItem(`${d.data.direction === "they_owe" ? "They borrowed" : "You borrowed"} ${money(d.data.amount)}`, d.data.date, [escape(d.data.reason || ""), others ? `split with ${others}` : ""].filter(Boolean).join(", "), "")
      };
    }),
    // created_at is UTC; the day shown is the local one.
    ...(record.created_at ? [{ date: iso(new Date(record.created_at)), html: simpleItem("Added to People", iso(new Date(record.created_at)), "", "") }] : [])
  ].sort((a, b) => b.date.localeCompare(a.date));
  const years = new Map();
  for (const item of items) {
    const year = item.date.slice(0, 4) || "Undated";
    if (!years.has(year)) years.set(year, []);
    years.get(year).push(item.html);
  }
  const entries = (id, heading, rows) => `<div data-group="${escape(id)}">${group(heading, `<ul class="people-log-list">${rows.join("")}</ul>`)}</div>`;
  return quickLog(record, everyone) + logSuggestions(record,
    (planned.length ? entries("upcoming", "Coming up", planned.map((i) => logItem(record, i, byId))) : "") +
    [...years].map(([year, rows]) => entries(year.toLowerCase(), year, rows)).join(""));
}

function giftsTab(record, everyone, gifts) {
  const byId = new Map(everyone.map((e) => [e.id, e]));
  const ideas = gifts.filter((g) => g.data.status === "idea");
  const past = gifts.filter((g) => g.data.status !== "idea")
    .sort((a, b) => String(b.data.date || "").localeCompare(String(a.data.date || "")));
  const title = (g) => linked(g.data.title, /^https?:\/\//i.test(g.data.url || "") ? g.data.url : null);
  const occasion = (g) => {
    const others = namesOf(giftPeople(g).filter((p) => p !== record.id), byId);
    return (g.data.occasion ? `<span class="muted">${escape(g.data.occasion)}</span>` : "") + (others ? `<span class="muted">with ${others}</span>` : "");
  };
  const ideaRows = ideas.map((g) =>
    `<li><div class="people-log-head"><strong>${title(g)}</strong>${occasion(g)}` +
    `<span class="ext-row-end"><button type="button" class="btn-quiet small" data-action="gift_given" data-value="${escape(g.id)}">Given</button>` +
    deleteLink("gift_remove", g.id, "this gift") + `</span></div></li>`).join("");
  const pastRows = past.map((g) =>
    `<li><div class="people-log-head"><strong>${title(g)}</strong><span class="muted">${g.data.status === "given" ? "Given" : "Received"}${g.data.date ? ` ${ago(g.data.date)}` : ""}</span>${occasion(g)}` +
    `<span class="ext-row-end">${deleteLink("gift_remove", g.id, "this gift")}</span></div></li>`).join("");
  const { ui } = aquamarine;
  const statusOptions = Object.entries(GIFT_STATUS).map(([k, label]) => `<option value="${k}">${label}</option>`).join("");
  const form = adding === `gift:${record.id}` ? ui.inlineForm([{ html: ui.raw(
    ui.fieldRow(
      ui.field("Gift", ui.raw(`<input type="text" name="gift_title" maxlength="200" required>`), { required: true }),
      ui.field("Status", ui.raw(`<select name="gift_status">${statusOptions}</select>`))
    ) +
    ui.fieldRow(
      ui.field("Occasion", ui.raw(`<input type="text" name="gift_occasion" maxlength="60">`)),
      ui.field("Shared with", ui.raw(ui.choicesPicker("gift_with", choices(everyone, record.id), [], { label: "Shared with" })))
    )) }], { action: "gift", submit: "Add", cancel: { action: "close_add" } }) : "";
  const add = adding === `gift:${record.id}` ? undefined : { label: "Add", icon: "plus", action: "open_add", value: "gift" };
  return ui.section("Ideas", ui.raw(form + (ideaRows ? `<ul class="people-log-list">${ideaRows}</ul>` : form ? "" : String(emptyState("No gift ideas yet")))), { count: ideas.length || undefined, action: add }) +
    (pastRows ? ui.section("Given and received", ui.raw(`<ul class="people-log-list">${pastRows}</ul>`)) : "");
}

function moneyTab(record, everyone, debts) {
  const byId = new Map(everyone.map((e) => [e.id, e]));
  const open = debts.filter((d) => !d.data.settled);
  const settled = debts.filter((d) => d.data.settled);
  const net = open.reduce((sum, d) => sum + (d.data.direction === "they_owe" ? d.data.amount : -d.data.amount), 0);
  const balance = Math.round(net * 100) / 100;
  const summary = balance > 0 ? `They owe you ${money(balance)}` : balance < 0 ? `You owe them ${money(-balance)}` : open.length ? "You're even" : "";
  const others = (d) => namesOf(d.data.with_ids, byId);
  const line = (d) => {
    const who = d.data.direction === "they_owe" ? "They owe you" : "You owe them";
    return `<li><div class="people-log-head"><strong>${who} ${money(d.data.amount)}</strong>` +
      `${d.data.reason ? `<span class="muted">${escape(d.data.reason)}</span>` : ""}` +
      (others(d) ? `<span class="muted">split with ${others(d)}</span>` : "") +
      (d.data.total && d.data.total !== d.data.amount ? `<span class="muted">${money(d.data.total)} in all</span>` : "") +
      `${d.data.date ? `<span class="muted">${ago(d.data.date)}</span>` : ""}` +
      `<span class="ext-row-end">${d.data.settled ? "" : `<button type="button" class="btn-quiet small" data-action="settle" data-value="${escape(d.id)}">Paid back</button>`}` +
      deleteLink("debt_remove", d.id, "this debt") + `</span></div></li>`;
  };
  const { ui } = aquamarine;
  const addingDebt = adding === `debt:${record.id}`;
  const form = addingDebt ? ui.inlineForm([{ html: ui.raw(
    ui.fieldRow(
      ui.field("Who owes", ui.raw(`<select name="debt_direction"><option value="they_owe">They owe you</option><option value="you_owe">You owe them</option></select>`)),
      ui.field("Amount", ui.raw(`<span class="people-amount"><input type="number" name="debt_amount" min="0.01" step="0.01" required>${currency ? `<span class="muted">${escape(currency)}</span>` : ""}</span>`), { required: true })
    ) +
    ui.field("What for", ui.raw(`<input type="text" name="debt_reason" maxlength="200">`)) +
    ui.fieldRow(
      ui.field("Split with", ui.raw(ui.choicesPicker("debt_with", choices(everyone, record.id), [], { label: "Split with" }))),
      // Shown once someone else is picked (app.css .ext-needs-choice).
      ui.raw(`<label class="ext-field ext-needs-choice"><span>How to split</span><select name="debt_split">` +
        `<option value="equal">Split equally between them</option>` +
        `<option value="with_me">Split equally, you included</option>` +
        `<option value="each">Each owes the full amount</option>` +
      `</select></label>`)
    )) }], { action: "debt", submit: "Add", cancel: { action: "close_add" } }) : "";
  const add = addingDebt ? undefined : { label: "Add", icon: "plus", action: "open_add", value: "debt" };
  // One open debt already says the balance.
  return (open.length > 1 && summary ? `<p><strong>${summary}</strong></p>` : "") +
    ui.section("Owed", ui.raw(form + (open.length ? `<ul class="people-log-list">${open.map(line).join("")}</ul>` : form ? "" : String(emptyState("Nothing owed either way")))), { action: add }) +
    (settled.length ? ui.section("Paid back", ui.raw(`<ul class="people-log-list people-settled">${settled.map(line).join("")}</ul>`)) : "");
}

// A date picker with a box for an unknown year, so "--MM-DD" never has to
// be typed. Without a year the picker shows 2000, a leap year.
function dateInput(name, value, label, noYearName, noYearValue = "1") {
  const m = DATE.exec(value || "");
  const shown = m ? `${m[1] || "2000"}-${m[2]}-${m[3]}` : "";
  return `<span class="people-date-input">` +
    `<input type="date" name="${name}" value="${shown}" aria-label="${label}">` +
    `<label class="ext-check"><input type="checkbox" name="${noYearName}" value="${noYearValue}"${m && !m[1] ? " checked" : ""}> Year unknown</label>` +
    `</span>`;
}

function dateFrom(value, noYear) {
  const v = String(value || "");
  if (!FULL_DATE.test(v)) return "";
  return noYear ? `--${v.slice(5)}` : v;
}

function editPage(record, everyone, draft) {
  const p = draft || (record ? { ...record.data, tags: record.tags, contacts: contactsOf(record.data), socials: socialsOf(record.data) } : {});
  const photo = record?.data.photo;
  const others = everyone.filter((e) => !record || e.id !== record.id).sort(byName);
  const personOptions = (selected, empty = "Choose someone") => `<option value="">${empty}</option>` + others.map((o) => `<option value="${escape(o.id)}"${o.id === selected ? " selected" : ""}>${escape(o.data.name)}</option>`).join("");
  const options = (entries, selected) => entries.map(([value, label]) => `<option value="${escape(value)}"${value === selected ? " selected" : ""}>${escape(label)}</option>`).join("");
  const relationOptions = (kind) => {
    const known = RELATIONS.includes(kind) || !kind ? RELATIONS : [kind, ...RELATIONS];
    return options(known.map((k) => [k, k[0].toUpperCase() + k.slice(1)]), kind || "friend");
  };
  const contacts = p.contacts || [];
  const socials = p.socials || [];
  const rels = p.relationships || [];
  const dates = p.dates || [];
  const pets = p.pets || [];
  const names = p.other_names || [];
  const hadNames = draft ? draft.had_names : JSON.stringify(names);
  const { ui } = aquamarine;
  const errors = fieldErrors;
  const remove = (op, i, what) => `<button class="btn-quiet small" name="op" value="${op}:${i}" aria-label="Remove ${what}" title="Remove ${what}"><span class="ext-icon" data-icon="x"></span></button>`;
  const row = (html) => ui.repeatRow(ui.raw(html));
  // Every add button submits the form with its op, so the form comes back
  // with the new row and nothing typed is lost.
  const addMenu = (label, items) => `<details class="ext-more people-add-menu"><summary class="btn small"><span class="ext-icon" data-icon="plus"></span>${label}</summary>` +
    `<div class="ext-more-items" role="group" aria-label="${label}">${items.map(([op, text]) => `<button name="op" value="${op}" data-collapse="always">${text}</button>`).join("")}</div></details>`;
  const input = (name, value, extra = "") => ui.raw(`<input type="text" name="${name}" value="${escape(value ?? "")}"${extra}>`);
  const area = (name, value, rows, max) => ui.raw(`<textarea name="${name}" rows="${rows}" maxlength="${max}">${escape(value ?? "")}</textarea>`);
  const f = (label, html, opts) => String(ui.field(label, html, opts));
  // Optional parts stay folded until they hold something or are asked for.
  const shownParts = new Set(draft?.show || []);
  const has = (part, value) => shownParts.has(part) || (Array.isArray(value) ? value.length > 0 : value != null && value !== "");
  const photoField = `<div class="ext-photo-field">${avatar({ name: p.name || "", photo: draft?.remove_photo ? null : photo }, "large")}` +
    ui.imageInput("photo", { label: photo ? "Change photo" : "Add a photo" }) +
    (draft?.photo_pending ? `<input type="hidden" name="photo_pending" value="${escape(draft.photo_pending)}"><span class="muted">New photo chosen</span>` : "") +
    (photo ? `<label class="ext-check"><input type="checkbox" name="remove_photo" value="1"${draft?.remove_photo ? " checked" : ""}> Remove photo</label>` : "") +
    `</div>`;
  const basics = photoField +
    ui.fieldRow(
      ui.raw(f("Name", input("full_name", p.name, ' maxlength="120" autocomplete="off"'), { required: true, error: errors.full_name })),
      ui.raw(f("Goes by", input("nickname", p.nickname, ' maxlength="60"'))),
      ui.raw(f("Pronouns", input("pronouns", p.pronouns, ' maxlength="40"')))
    ) +
    `<div class="ext-field" role="group" aria-labelledby="birthday-label"><span id="birthday-label">Birthday</span>${dateInput("birthday", p.birthday, "Birthday", "birthday_no_year")}</div>` +
    ui.fieldRow(ui.raw(f("Job", input("job", p.job, ' maxlength="120"'))), ui.raw(f("Company", input("company", p.company, ' maxlength="120"')))) +
    f("Tags", ui.raw(ui.tagPicker("tags", p.tags || [], { placeholder: "" })));
  // Contacts and social accounts share one order: kind, value, label.
  const reach = contacts.map((c, i) => row(
    `<select name="contact_type[]" aria-label="Kind">${options(Object.entries(CONTACT_TYPES), c.type)}</select>` +
    `<input type="text" name="contact_value[]" value="${escape(c.value)}" maxlength="500" aria-label="${escape(CONTACT_TYPES[c.type] || "Contact")}">` +
    `<input type="text" name="contact_label[]" value="${escape(c.label || "")}" maxlength="40" placeholder="Label" aria-label="Label">` +
    remove("contact_remove", i, "this contact"))).join("") +
    socials.map((s, i) => row(
      `<select name="social_network[]" aria-label="Network">${options(Object.entries(NETWORKS), s.network)}</select>` +
      `<input type="text" name="social_handle[]" value="${escape(s.handle)}" maxlength="300" aria-label="Username or link">` +
      `<input type="text" name="social_label[]" value="${escape(s.label || "")}" maxlength="40" placeholder="Label" aria-label="Label">` +
      remove("social_remove", i, "this account"))).join("") +
    addMenu("Add", [["contact_add:email", "Email"], ["contact_add:phone", "Phone"], ["contact_add:address", "Address"], ["social_add", "Social account"]]);
  const toYou = ui.fieldRow(
    ui.raw(f("What they are to you", input("close_kind", p.close?.kind, ' maxlength="60"'), { error: errors.close_kind })),
    ui.raw(f("Since", input("close_since", p.close?.since, ' maxlength="10" inputmode="numeric"'), { error: errors.close_since }))
  ) +
    f("How you met", area("how_met", p.how_met, 2, 2000)) +
    f("About the two of you", area("close_summary", p.close?.summary, 4, 20000)) +
    (others.length && has("introduced_by", p.introduced_by) ? f("Introduced by", ui.raw(`<select name="introduced_by">${personOptions(p.introduced_by, "No one")}</select>`)) : "") +
    (has("touch", p.stay_in_touch_days) ? `<label class="ext-field ext-inline-field"><span>Get in touch every</span><input type="number" name="stay_in_touch_days" value="${escape(p.stay_in_touch_days ?? "")}" min="1" max="365" step="1" aria-label="Days between getting in touch"><span>days</span></label>` : "");
  const knows = rels.map((r, i) => row(
    `<select name="rel_person[]" aria-label="Person">${personOptions(r.person_id)}</select>` +
    `<select name="rel_kind[]" aria-label="Who they are to ${escape(p.name || "this person")}">${relationOptions(r.kind)}</select>` +
    remove("rel_remove", i, "this person"))).join("") +
    `<div><button class="btn small" name="op" value="rel_add"><span class="ext-icon" data-icon="plus"></span>Add someone</button></div>`;
  const nameRows = names.map((name, i) => row(
    `<input type="text" name="other_name[]" value="${escape(name)}" maxlength="120" aria-label="Other name">` +
    remove("name_remove", i, "this name"))).join("") +
    (names.length < MAX_OTHER_NAMES ? `<div><button class="btn small" name="op" value="name_add"><span class="ext-icon" data-icon="plus"></span>Add a name</button></div>` : "");
  const petRows = pets.map((pet, i) => row(
    `<input type="text" name="pet_name[]" value="${escape(pet.name)}" maxlength="60" placeholder="Name" aria-label="Pet's name">` +
    `<input type="text" name="pet_kind[]" value="${escape(pet.kind || "")}" maxlength="40" placeholder="Kind" aria-label="What kind of animal">` +
    remove("pet_remove", i, "this pet"))).join("") +
    `<div><button class="btn small" name="op" value="pet_add"><span class="ext-icon" data-icon="plus"></span>Add a pet</button></div>`;
  const dateRows = dates.map((d, i) => row(
    `<input type="text" name="date_label[]" value="${escape(d.label)}" maxlength="60" placeholder="What it is" aria-label="What the date is">` +
    `${dateInput("date_value[]", d.date, escape(d.label || "Date"), "date_no_year[]", String(i))}` +
    `<label class="ext-check"><input type="checkbox" name="date_yearly[]" value="${i}"${d.yearly ? " checked" : ""}> Every year</label>` +
    remove("date_remove", i, "this date"))).join("") +
    `<div><button class="btn small" name="op" value="date_add"><span class="ext-icon" data-icon="plus"></span>Add a date</button></div>`;
  // Shown parts carry over a round trip, even while still empty.
  const keep = `<input type="hidden" name="had_names" value="${escape(hadNames)}">` +
    [...shownParts].map((part) => `<input type="hidden" name="show[]" value="${escape(part)}">`).join("");
  const folded = [
    ...(!names.length ? [["name_add", "Other names"]] : []),
    ...(others.length && !has("introduced_by", p.introduced_by) ? [["show:introduced_by", "Introduced by"]] : []),
    ...(!has("touch", p.stay_in_touch_days) ? [["show:touch", "Get in touch every"]] : []),
    ...(!has("food", p.food) ? [["show:food", "Food"]] : []),
    ...(!pets.length ? [["pet_add", "Pets"]] : []),
    ...(!dates.length ? [["date_add", "Other dates"]] : []),
    ...(!has("notes", p.notes) ? [["show:notes", "Notes"]] : [])
  ];
  const groups = [
    { title: "Basics", html: ui.raw(basics) },
    ...(names.length ? [{ title: "Other names", html: ui.raw(nameRows) }] : []),
    { title: "Reach", html: ui.raw(reach) },
    { title: "Relationship to you", html: ui.raw(toYou) },
    ...(others.length ? [{ title: "People they know", html: ui.raw(knows) }] : []),
    ...(has("food", p.food) ? [{ title: "Food", html: ui.raw(`<label class="ext-field"><textarea name="food" aria-label="Food" rows="2" maxlength="1000">${escape(p.food || "")}</textarea></label>`) }] : []),
    ...(pets.length ? [{ title: "Pets", html: ui.raw(petRows) }] : []),
    ...(dates.length ? [{ title: "Other dates", html: ui.raw(dateRows) }] : []),
    ...(has("notes", p.notes) ? [{ title: "Notes", html: ui.raw(`<label class="ext-field"><textarea name="notes" aria-label="Notes" rows="6" maxlength="20000">${escape(p.notes || "")}</textarea></label>`) }] : []),
    { html: ui.raw(keep + (folded.length ? addMenu("Add details", folded) : "")) }
  ];
  const name = record ? nameOf(record.data) : "";
  return ui.formPage({
    back: record ? { label: name, go: record.id } : { label: "People", go: "" },
    title: record ? `Edit ${name}` : "New person",
    action: "save",
    fields: groups,
    error: problem,
    novalidate: true,
    // A form back from an add, a remove or an error is already changed.
    ready: !!draft
  });
}

// Undo for a deleted person: the person, their records as they were, and
// their calendar events.
async function restorePerson({ person, kept, removed, events, retargeted }) {
  await aquamarine.records.create(PEOPLE, person.data, { id: person.id, tags: person.tags || [] });
  // Restored events get new ids, so hangouts point at the new ones.
  const eventIds = new Map();
  for (const event of events) {
    const set = Object.fromEntries(Object.entries(event).filter(([, v]) => v != null));
    const made = await aquamarine.calendar.create({ ...set, record_id: person.id }).catch(() => null);
    if (made) eventIds.set(event.id, made.id);
  }
  for (const [collection, record] of removed) {
    const values = record.data.event_id && eventIds.has(record.data.event_id) ? { ...record.data, event_id: eventIds.get(record.data.event_id) } : record.data;
    await aquamarine.records.create(collection, values, { id: record.id, tags: record.tags || [] });
  }
  for (const [collection, record] of kept) {
    await aquamarine.records.update(collection, record.id, collection === GIFTS
      ? { person_id: record.data.person_id, person_ids: record.data.person_ids ?? null }
      : { person_ids: record.data.person_ids });
  }
  for (const eventId of retargeted) await aquamarine.calendar.update(eventId, { record_id: person.id }).catch(() => {});
  return { go: person.id };
}

// Where a note or calendar event still links to someone who was deleted.
function deletedPage() {
  return String(backLink("People")) + String(emptyState("This person was deleted"));
}

// The form as typed, blank rows included, for redrawing it.
function formToDraft(f) {
  const text = (v) => String(v || "").trim() || null;
  const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
  const at = (values, i) => String(list(values)[i] || "").trim();
  const noYear = list(f.date_no_year).map(String);
  const yearly = list(f.date_yearly).map(String);
  const every = parseInt(f.stay_in_touch_days, 10);
  const photo = String(list(f.photo)[0] || list(f.photo_pending)[0] || "");
  return {
    // The app strips a field called "name", since it would shadow form.name.
    name: text(f.full_name) || "",
    nickname: text(f.nickname), other_names: list(f.other_name).map((name) => String(name ?? "")), had_names: String(f.had_names ?? ""), pronouns: text(f.pronouns),
    birthday: dateFrom(list(f.birthday)[0], !!list(f.birthday_no_year).length) || null,
    job: text(f.job), company: text(f.company),
    how_met: text(f.how_met), notes: text(f.notes), food: text(f.food), introduced_by: text(f.introduced_by),
    close: { kind: text(f.close_kind), since: text(f.close_since), summary: text(f.close_summary) },
    tags: list(f.tags).map((t) => String(t).trim()).filter(Boolean),
    stay_in_touch_days: every >= 1 ? Math.min(every, 365) : null,
    contacts: list(f.contact_type).map((type, i) => ({ type: CONTACT_TYPES[type] ? type : "email", label: at(f.contact_label, i), value: at(f.contact_value, i) })),
    socials: list(f.social_network).map((network, i) => ({ network: NETWORKS[network] ? network : "other", handle: at(f.social_handle, i), label: at(f.social_label, i) })),
    relationships: list(f.rel_person).map((id, i) => ({ person_id: String(id || ""), kind: at(f.rel_kind, i) })),
    dates: list(f.date_label).map((label, i) => ({
      label: String(label || "").trim(), date: dateFrom(list(f.date_value)[i], noYear.includes(String(i))),
      ...(yearly.includes(String(i)) ? { yearly: true } : {})
    })),
    pets: list(f.pet_name).map((name, i) => ({ name: String(name || "").trim(), kind: at(f.pet_kind, i) })),
    photo_pending: photo.startsWith("data:image/") ? photo : null,
    remove_photo: !!list(f.remove_photo).length,
    show: list(f.show).map(String)
  };
}

// The record to save.
function draftToPerson(d) {
  const { photo_pending, remove_photo, tags, show, had_names, other_names, ...person } = d;
  const label = (s) => (s ? { label: s } : {});
  return {
    ...person,
    // Tags live on the record, not in data; null removes tags saved in data before 2.3.
    tags: null,
    // Saved whole, so names not changed here would undo what another device
    // saved since.
    ...(JSON.stringify(other_names) !== had_names && { other_names: otherNames(other_names, person.name) }),
    close: d.close.kind ? withoutNulls(d.close) : null,
    contacts: d.contacts.filter((c) => c.value).map((c) => ({ type: c.type, value: c.value, ...label(c.label) })),
    socials: d.socials.filter((s) => s.handle).map((s) => ({ network: s.network, handle: s.handle, ...label(s.label) })),
    relationships: d.relationships.filter((r) => r.person_id).map((r) => ({ person_id: r.person_id, kind: r.kind || "friend" })),
    dates: d.dates.filter((x) => x.label && x.date),
    pets: d.pets.filter((p) => p.name).map((p) => (p.kind ? p : { name: p.name }))
  };
}

const withoutNulls = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));

const forPerson = (collection, id) => aquamarine.records.list(collection, { filter: { person_id: id } });

// A shared gift keeps everyone in person_ids and the first of them in
// person_id, so gifts saved before sharing existed are still found.
async function giftsFor(id) {
  const [own, shared] = await Promise.all([forPerson(GIFTS, id), aquamarine.records.list(GIFTS, { filter: { person_ids: [id] } })]);
  return [...new Map([...own, ...shared].map((g) => [g.id, g])).values()];
}

const giftPeople = (g) => g.data.person_ids?.length ? g.data.person_ids : [g.data.person_id];

// Everyone else, for picking who else an entry is with.
function choices(everyone, id) {
  return everyone.filter((p) => p.id !== id && !p.data.archived).sort(byName).map((p) => ({ value: p.id, label: p.data.name }));
}

// The people a form picked, other than `id`, that still exist.
async function picked(value, id) {
  const wanted = (Array.isArray(value) ? value : []).map(String).filter((p) => p && p !== id);
  if (!wanted.length) return [];
  const known = new Set((await aquamarine.records.list(PEOPLE)).map((p) => p.id));
  return [...new Set(wanted)].filter((p) => known.has(p)).slice(0, 19);
}

function namesOf(ids, byId) {
  return (ids || []).map((id) => byId.get(id)).filter(Boolean).map((p) => escape(p.data.name)).join(", ");
}

// Splits `amount` between `parts` shares to the cent; the first people get
// any leftover cents, and a share for you (the last part) never does.
function shares(amount, people, parts) {
  const cents = Math.round(amount * 100);
  return people.map((_, i) => (Math.floor(cents / parts) + (i < cents % parts ? 1 : 0)) / 100);
}

// The birthday as an all-day event that repeats every year, from the year
// of birth when it is known.
function birthdayEvent(p, zone) {
  const m = DATE.exec(p.birthday || "");
  if (!m || p.archived) return null;
  const year = m[1] ? Number(m[1]) : 2000;
  const start = midnightIn(year, Number(m[2]), Number(m[3]), zone);
  const end = midnightIn(year, Number(m[2]), Number(m[3]) + 1, zone);
  return { title: `${p.name}'s birthday`, starts_at: start.toISOString(), ends_at: end.toISOString(), all_day: true, recurrence: "yearly" };
}

// Puts the birthday on the calendar, moves it, or takes it off. The
// person's only yearly event is their birthday.
async function syncBirthday(id, person) {
  try {
    const wanted = birthdayEvent(person, await workspaceZone());
    const current = (await aquamarine.calendar.list({ record_id: id })).find((e) => e.recurrence === "yearly");
    if (wanted && current) {
      const same = current.title === wanted.title && Date.parse(current.starts_at) === Date.parse(wanted.starts_at);
      if (!same) await aquamarine.calendar.update(current.id, wanted);
    } else if (wanted) {
      await aquamarine.calendar.create({ ...wanted, record_id: id });
    } else if (current) {
      await aquamarine.calendar.delete(current.id);
    }
  } catch {
    notice = "Saved, but your calendar could not be updated. Saving again tries once more.";
  }
}

async function hangoutEvent(id, names, entry) {
  const [y, mo, d] = entry.date.split("-").map(Number);
  const timed = TIME.test(entry.time || "");
  const zone = timed ? null : await workspaceZone();
  const start = timed ? new Date(y, mo - 1, d, ...entry.time.split(":").map(Number)) : midnightIn(y, mo, d, zone);
  const end = timed ? new Date(start.getTime() + HOUR) : midnightIn(y, mo, d + 1, zone);
  const event = await aquamarine.calendar.create({
    title: `${KINDS[entry.kind] || "Hangout"} with ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]}`, starts_at: start.toISOString(), ends_at: end.toISOString(), all_day: !timed, record_id: id
  });
  return event.id;
}

async function savePhoto(before, draft, person) {
  if (draft.photo_pending) person.photo = await aquamarine.files.put(draft.photo_pending);
  else if (draft.remove_photo && before?.photo) person.photo = null;
}

const TAB_PATHS = new Set(TABS.map(([path]) => path).filter(Boolean));

aquamarine.views.register({
  id: "people",
  name: "People",
  icon: "users",
  async render({ path }) {
    const [id, sub = ""] = path.split("/");
    const editing = id === "new" || sub === "edit";
    if (!editing) drafts.clear();
    try {
      if (!id) {
        const [everyone, interactions, ideas] = await Promise.all([
          aquamarine.records.list(PEOPLE), aquamarine.records.list(INTERACTIONS), aquamarine.records.list(GIFTS, { filter: { status: "idea" } })
        ]);
        return listPage(everyone.slice().sort(byName), interactions, ideas);
      }
      const everyone = await aquamarine.records.list(PEOPLE);
      if (id === "new") return editPage(null, everyone, drafts.get(path));
      const record = await aquamarine.records.get(PEOPLE, id).catch((e) => {
        if (e.message === "not found") return null;
        throw e;
      });
      if (!record) return deletedPage();
      if (sub === "edit") return editPage(record, everyone, drafts.get(path));
      const tab = TAB_PATHS.has(sub) ? sub : "";
      const [interactions, gifts, debts, info] = await Promise.all([
        aquamarine.records.list(INTERACTIONS, { filter: { person_ids: [id] } }), giftsFor(id), forPerson(DEBTS, id),
        aquamarine.workspace.info().catch(() => null)
      ]);
      currency = info?.currency ?? null;
      const counts = { gifts: gifts.filter((g) => g.data.status === "idea").length, money: debts.filter((d) => !d.data.settled).length };
      const shown = notice ? `<p class="ext-notice" role="status">${notice}</p>` : "";
      notice = "";
      const elsewhere = () => logSuggestions(record, "", `${record.id}/timeline`);
      const body = tab === "timeline" ? timelineTab(record, everyone, interactions, gifts, debts)
        : tab === "gifts" ? giftsTab(record, everyone, gifts) + elsewhere()
          : tab === "money" ? moneyTab(record, everyone, debts) + elsewhere()
            : overviewTab(record, everyone, interactions);
      return `${shown}${profileHeader(record, tab, counts)}<div id="person-page">${body}</div>`;
    } finally {
      problem = "";
      fieldErrors = {};
    }
  },
  async action(name, data, { path }) {
    if (name === "show_all") {
      opened.add(data.value);
      return;
    }
    if (name === "undo_run") return runUndo(String(data.value));
    // A list row's menu names its person in the value; a person's page is the path.
    const [pathId] = path.split("/");
    const id = ROW_ACTIONS.has(name) && typeof data.value === "string" && data.value ? data.value : pathId;
    if (name === "save") {
      const draft = formToDraft(data);
      const [op, arg] = String(data.op || "save").split(":");
      const at = Number(arg);
      if (op === "contact_add") draft.contacts.push({ type: CONTACT_TYPES[arg] ? arg : "email", label: "", value: "" });
      if (op === "contact_remove") draft.contacts.splice(at, 1);
      if (op === "social_add") draft.socials.push({ network: "instagram", handle: "", label: "" });
      if (op === "social_remove") draft.socials.splice(at, 1);
      if (op === "rel_add") draft.relationships.push({ person_id: "", kind: "" });
      if (op === "rel_remove") draft.relationships.splice(at, 1);
      if (op === "date_add") draft.dates.push({ label: "", date: "" });
      if (op === "date_remove") draft.dates.splice(at, 1);
      if (op === "name_add" && draft.other_names.length < MAX_OTHER_NAMES) draft.other_names.push("");
      if (op === "name_remove") draft.other_names.splice(at, 1);
      if (op === "pet_add") draft.pets.push({ name: "", kind: "" });
      if (op === "pet_remove") draft.pets.splice(at, 1);
      if (op === "show" && arg) draft.show = [...new Set([...draft.show, arg])];
      if (op !== "save") { drafts.set(path, draft); return; }
      const close = draft.close;
      const errors = {
        full_name: draft.name ? "" : "Give them a name.",
        close_kind: !close.kind && (close.since || close.summary) ? "Say what they are to you, such as climbing partner." : "",
        close_since: close.since && !SINCE.test(close.since) ? "Write a year, such as 2021, or 2021-04 or 2021-04-12." : ""
      };
      if (Object.values(errors).some(Boolean)) { drafts.set(path, draft); fieldErrors = errors; return; }
      // Kept until saved, so a failed save still shows what was typed.
      drafts.set(path, draft);
      const before = id === "new" ? null : (await aquamarine.records.get(PEOPLE, id)).data;
      const person = draftToPerson(draft);
      try {
        await savePhoto(before, draft, person);
      } catch {
        drafts.set(path, { ...draft, photo_pending: null });
        problem = "That photo could not be saved. Try a smaller one, or save without it.";
        return;
      }
      const tags = { tags: draft.tags };
      const saved = id === "new" ? (await aquamarine.records.create(PEOPLE, withoutNulls(person), tags)).id : id;
      if (id !== "new") await aquamarine.records.update(PEOPLE, id, person, tags);
      drafts.delete(path);
      // Only once the person no longer points at it.
      if (before?.photo && person.photo !== undefined) await aquamarine.files.delete(before.photo).catch(() => {});
      await syncBirthday(saved, { ...before, ...person });
      return { go: saved };
    }
    if (name === "delete") {
      const person = await aquamarine.records.get(PEOPLE, id);
      // Records left with others, as they were, and records deleted.
      const kept = [];
      const removed = [];
      const events = await aquamarine.calendar.list({ record_id: id }).catch(() => []);
      const retargeted = new Set();
      for (const entry of await aquamarine.records.list(INTERACTIONS, { filter: { person_ids: [id] } })) {
        const rest = entry.data.person_ids.filter((p) => p !== id);
        if (rest.length) {
          await aquamarine.records.update(INTERACTIONS, entry.id, { person_ids: rest });
          kept.push([INTERACTIONS, entry]);
          // A hangout others were at stays on the calendar, opening one of them.
          if (entry.data.event_id) {
            await aquamarine.calendar.update(entry.data.event_id, { record_id: rest[0] }).catch(() => {});
            if (events.some((e) => e.id === entry.data.event_id)) retargeted.add(entry.data.event_id);
          }
        } else {
          await aquamarine.records.delete(INTERACTIONS, entry.id);
          removed.push([INTERACTIONS, entry]);
        }
      }
      // A shared gift stays with the others it was for.
      for (const gift of await giftsFor(id)) {
        const rest = giftPeople(gift).filter((p) => p !== id);
        if (rest.length) {
          await aquamarine.records.update(GIFTS, gift.id, { person_id: rest[0], person_ids: rest.length > 1 ? rest : null });
          kept.push([GIFTS, gift]);
        } else {
          await aquamarine.records.delete(GIFTS, gift.id);
          removed.push([GIFTS, gift]);
        }
      }
      for (const entry of await forPerson(DEBTS, id)) {
        await aquamarine.records.delete(DEBTS, entry.id);
        removed.push([DEBTS, entry]);
      }
      const gone = events.filter((e) => !retargeted.has(e.id));
      for (const event of gone) await aquamarine.calendar.delete(event.id).catch(() => {});
      await aquamarine.records.delete(PEOPLE, id);
      let restored = false;
      if (person.data.photo) {
        setTimeout(() => {
          if (!restored) aquamarine.files.delete(person.data.photo).catch(() => {});
        }, PHOTO_KEPT_MS);
      }
      const undo = undoToast(() => {
        restored = true;
        return restorePerson({ person, kept, removed, events: gone, retargeted: [...retargeted] });
      });
      return { go: "", toast: { text: `Deleted ${person.data.name}`, undo } };
    }
    if (name === "favorite" || name === "archive") {
      const field = name === "favorite" ? "favorite" : "archived";
      const person = (await aquamarine.records.get(PEOPLE, id)).data;
      const value = person[field] ? null : true;
      await aquamarine.records.update(PEOPLE, id, { [field]: value });
      if (field === "archived") await syncBirthday(id, { ...person, archived: value });
      if (field !== "archived" || !value) return;
      const undo = undoToast(async () => {
        const now = (await aquamarine.records.get(PEOPLE, id)).data;
        await aquamarine.records.update(PEOPLE, id, { archived: null });
        await syncBirthday(id, { ...now, archived: null });
      });
      return { toast: { text: `Archived ${nameOf(person)}`, undo } };
    }
    if (name === "log" && data.kind === LIFE_EVENT) {
      const label = String(data.summary || "").trim().slice(0, 200);
      if (!label) { logDrafts.set(id, { kind: LIFE_EVENT, date: data.date }); return; }
      const person = (await aquamarine.records.get(PEOPLE, id)).data;
      await aquamarine.records.update(PEOPLE, id, { life_events: [...(person.life_events || []), { label, date: dayOrToday(data.date) }] });
      logDrafts.delete(id);
      return;
    }
    if (name === "log") {
      const person = (await aquamarine.records.get(PEOPLE, id)).data;
      const others = await picked(data.with, id);
      const entry = { person_ids: [id, ...others], kind: KINDS[data.kind] ? data.kind : "talked", date: dayOrToday(data.date) };
      if (TIME.test(String(data.time || ""))) entry.time = String(data.time);
      if (String(data.summary || "").trim()) entry.summary = String(data.summary).trim().slice(0, 5000);
      const refs = refsOf(data.refs);
      if (refs.length) entry.refs = refs;
      if (data.calendar) {
        try {
          const names = [person.name, ...await Promise.all(others.map(async (p) => (await aquamarine.records.get(PEOPLE, p)).data.name))];
          entry.event_id = await hangoutEvent(id, names, entry);
        } catch {
          notice = "Logged, but it could not be added to your calendar.";
        }
      }
      await aquamarine.records.create(INTERACTIONS, entry);
      logDrafts.delete(id);
      return;
    }
    if (name === "log_note") {
      let note = {};
      try { note = JSON.parse(String(data.value)); } catch { /* left empty */ }
      logDrafts.set(id, { kind: "met", date: dayOrToday(note.date), summary: String(note.title || "").slice(0, 5000) });
      return { go: `${id}/timeline` };
    }
    if (name === "forget" || name === "gift_remove" || name === "debt_remove") {
      const collection = name === "forget" ? INTERACTIONS : name === "gift_remove" ? GIFTS : DEBTS;
      const entry = await aquamarine.records.get(collection, String(data.value));
      let event = null;
      if (entry.data.event_id) {
        event = (await aquamarine.calendar.list({ record_id: id }).catch(() => [])).find((e) => e.id === entry.data.event_id) || null;
        await aquamarine.calendar.delete(entry.data.event_id).catch(() => {});
      }
      await aquamarine.records.delete(collection, entry.id);
      const what = name === "forget" ? "log entry" : name === "gift_remove" ? "gift" : "debt";
      const undo = undoToast(async () => {
        const values = { ...entry.data };
        if (event) {
          const set = Object.fromEntries(Object.entries(event).filter(([key, v]) => v != null && key !== "id"));
          const made = await aquamarine.calendar.create(set).catch(() => null);
          if (made) values.event_id = made.id; else delete values.event_id;
        } else delete values.event_id;
        await aquamarine.records.create(collection, values, { id: entry.id, tags: entry.tags || [] });
      });
      return { toast: { text: `Deleted ${what}`, undo } };
    }
    if (name === "event_remove") {
      const person = (await aquamarine.records.get(PEOPLE, id)).data;
      const events = (person.life_events || []).slice();
      const at = findRow(events, data.value);
      if (at < 0) return { toast: "This life event was changed or deleted." };
      const [gone] = events.splice(at, 1);
      await aquamarine.records.update(PEOPLE, id, { life_events: events });
      const undo = undoToast(async () => {
        const now = (await aquamarine.records.get(PEOPLE, id)).data;
        await aquamarine.records.update(PEOPLE, id, { life_events: [...(now.life_events || []), gone] });
      });
      return { toast: { text: "Deleted life event", undo } };
    }
    if (name === "gift") {
      const title = String(data.gift_title || "").trim().slice(0, 200);
      if (!title) return;
      const status = GIFT_STATUS[data.gift_status] ? data.gift_status : "idea";
      const gift = { person_id: id, title, status };
      const occasion = String(data.gift_occasion || "").trim().slice(0, 60);
      if (occasion) gift.occasion = occasion;
      if (status !== "idea") gift.date = iso(today());
      const others = await picked(data.gift_with, id);
      if (others.length) gift.person_ids = [id, ...others];
      await aquamarine.records.create(GIFTS, gift);
      adding = "";
      return;
    }
    if (name === "open_add") { adding = `${data.value === "debt" ? "debt" : "gift"}:${id}`; return; }
    if (name === "close_add") { adding = ""; return; }
    if (name === "gift_given") { await aquamarine.records.update(GIFTS, String(data.value), { status: "given", date: iso(today()) }); return; }
    if (name === "debt") {
      const amount = Math.round(parseFloat(data.debt_amount) * 100) / 100;
      if (!(amount > 0)) return;
      const people = [id, ...await picked(data.debt_with, id)];
      const split = ["each", "with_me"].includes(data.debt_split) ? data.debt_split : "equal";
      const parts = people.length + (split === "with_me" ? 1 : 0);
      const amounts = split === "each" ? people.map(() => amount) : shares(amount, people, parts);
      const reason = String(data.debt_reason || "").trim().slice(0, 200);
      const direction = data.debt_direction === "you_owe" ? "you_owe" : "they_owe";
      for (const [i, person] of people.entries()) {
        if (!(amounts[i] > 0)) continue;
        const debt = { person_id: person, direction, amount: amounts[i], date: iso(today()) };
        if (reason) debt.reason = reason;
        if (parts > 1) {
          const others = people.filter((p) => p !== person);
          if (others.length) debt.with_ids = others;
          debt.total = amount;
        }
        await aquamarine.records.create(DEBTS, debt);
      }
      adding = "";
      return;
    }
    if (name === "notes" || name === "next_time") {
      const text = String(data[name] ?? data.value ?? "").slice(0, name === "notes" ? 20000 : 2000);
      await aquamarine.records.update(PEOPLE, id, { [name]: text.trim() ? text : null });
      return;
    }
    if (name === "settle") { await aquamarine.records.update(DEBTS, String(data.value), { settled: true }); return; }
    if (name === "remind") {
      const person = (await aquamarine.records.get(PEOPLE, id)).data;
      const birthday = data.value === "birthday";
      const dates = person.dates || [];
      const d = birthday ? { date: person.birthday, yearly: true } : dates[findRow(dates, data.value)];
      const next = d?.yearly && nextOccurrence(d.date);
      if (!next) return { toast: "This date was changed or deleted." };
      const title = birthday ? `${person.name}'s birthday` : `${person.name}: ${d.label}`;
      const spoke = await lastSpoke(id);
      const source = { place: person.name, ...(spoke && { date: spoke, date_kind: "last_spoke" }) };
      const task = { title, due_on: iso(next.date), ...(next.years ? { notes: `Turns ${next.years}` } : {}), record_id: id, source };
      // In time to buy something. Closer to the day it would come at once.
      const soon = !birthday || next.days <= REMIND_DAYS;
      const made = await aquamarine.tasks.create(soon ? task : { ...task, reminder_minutes: REMIND_DAYS * 24 * 60 });
      // An app that doesn't know the field leaves it out.
      const reminded = !soon && made?.reminder_minutes != null;
      const day = next.date.toLocaleDateString(undefined, { day: "numeric", month: "long" });
      return { toast: `Added the task “${title}” for ${day}${reminded ? `, with a reminder ${REMIND_DAYS} days before` : ""}` };
    }
  }
});
