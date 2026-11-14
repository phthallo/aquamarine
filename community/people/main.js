// People: a tab for the people you know, the dates to remember about them,
// and when you last talked. Paths: "" (list), "<id>" and its tabs
// "<id>/timeline", "<id>/gifts", "<id>/money", "<id>/notes", then
// "<id>/edit", "<id>/delete" and "new". Renders are kit trees built with
// aquamarine.ui; every button runs an action, and "go" opens a path.
const PEOPLE = "people";
const INTERACTIONS = "interactions";
const GIFTS = "gifts";
const DEBTS = "debts";
const ui = aquamarine.ui;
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
const TABS = [["", "Overview"], ["timeline", "Timeline"], ["gifts", "Gifts"], ["money", "Money"], ["notes", "Notes"]];
const SORTS = [["name", "Name"], ["birthday", "Next birthday"], ["talked", "Last talked"], ["added", "Recently added"]];
const SHOWS = [["", "Everyone"], ["favorites", "Favorites"], ["due", "Due a catch-up"], ["archived", "Archived"]];
const SPLITS = [["equal", "Split equally between them"], ["with_me", "Split equally, you included"], ["each", "Each owes the full amount"]];
const UPCOMING_DAYS = 30;
// The timeline shows this many entries a year, newest first.
const PER_YEAR = 40;
const DAY = 86_400_000;
const HOUR = 3_600_000;
// "1990-04-12", or "--04-12" when the year is unknown.
const DATE = /^(?:(\d{4})-|--)(\d{2})-(\d{2})$/;
const FULL_DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;

// Shown once, on the next render after "Add a task" or a save with a
// calendar problem.
let notice = "";
let problem = "";
// The edit form as typed, by path. Every input runs "draft:<name>" as it
// changes, so adding or removing a row keeps what was typed elsewhere.
// Dropped when the person leaves the form.
const drafts = new Map();
// The list's search, filters and sort. They reset when the app restarts.
let search = "";
let show = "";
let tag = "";
let sort = "name";

const choicesOf = (entries) => entries.map(([value, label]) => ({ value: String(value), label }));

function today() {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function iso(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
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

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function dateText(value, withYear = true) {
  const m = DATE.exec(value || "");
  if (!m) return String(value || "");
  const day = `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}`;
  return m[1] && withYear ? `${day}, ${m[1]}` : day;
}

function whenText(days) {
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return `In ${days} days`;
}

function ago(isoDate) {
  const days = Math.round((today() - new Date(`${isoDate}T00:00:00`)) / DAY);
  if (days < 0) return days === -1 ? "tomorrow" : `in ${-days} days`;
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 60) return `${days} days ago`;
  if (days < 730) return `${Math.round(days / 30)} months ago`;
  return `${Math.round(days / 365)} years ago`;
}

function money(amount) {
  const fixed = Number.isInteger(amount) ? String(amount) : Number(amount).toFixed(2);
  const [whole, cents] = fixed.split(".");
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${cents ? `.${cents}` : ""}`;
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function initials(name) {
  const words = String(name || "").trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return letters.map((w) => [...w][0] || "").join("").toUpperCase();
}

function datesOf(p) {
  return [...(p.birthday ? [{ label: "Birthday", date: p.birthday }] : []), ...(p.dates || [])];
}

// Contacts and socials, with the fields they replaced read as entries.
function contactsOf(p) {
  return [
    ...(p.contacts || []),
    ...["email", "phone", "address"].filter((type) => p[type]).map((type) => ({ type, value: p[type] }))
  ];
}

function socialsOf(p) {
  return [
    ...(p.socials || []),
    ...(p.links || []).map((l) => ({ network: /^https?:\/\//i.test(l.value) ? "website" : "other", handle: l.value, label: l.label }))
  ];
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

function work(p) {
  return p.job && p.company ? `${p.job} at ${p.company}` : p.job || p.company || "";
}

const byName = (a, b) => a.data.name.localeCompare(b.data.name);

function item(p, subtitle, trailing = "") {
  return { title: p.data.name, subtitle, trailing, initials: initials(p.data.name), value: p.id };
}

const tagsText = (p) => (p.data.tags || []).slice(0, 3).join(", ");

function isDue(p, last) {
  if (!p.data.stay_in_touch_days) return false;
  const seen = last.get(p.id);
  return !seen || (today() - new Date(`${seen}T00:00:00`)) / DAY >= p.data.stay_in_touch_days;
}

function searchText(p) {
  const d = p.data;
  return [d.name, d.nickname, d.company, d.job, d.how_met, d.notes, d.food, ...(d.tags || []),
    ...(d.pets || []).map((x) => x.name), ...contactsOf(d).map((x) => x.value), ...socialsOf(d).map((x) => x.handle)]
    .filter(Boolean).join(" ").toLowerCase();
}

// Unknown keys sort last, whichever way the sort runs.
function arrange(people, last) {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = people.filter((p) => {
    if (show === "favorites" && !p.data.favorite) return false;
    if (show === "due" && !isDue(p, last)) return false;
    if (show === "archived" && !p.data.archived) return false;
    if (tag && !(p.data.tags || []).includes(tag)) return false;
    const text = words.length ? searchText(p) : "";
    return words.every((w) => text.includes(w));
  });
  const key = {
    name: (p) => p.data.name.toLowerCase(),
    birthday: (p) => nextOccurrence(p.data.birthday)?.days,
    talked: (p) => last.get(p.id),
    added: (p) => p.created_at
  }[sort];
  const desc = sort === "talked" || sort === "added";
  return shown.sort((a, b) => {
    const x = key(a);
    const y = key(b);
    if (x == null || y == null) return (x == null) - (y == null) || byName(a, b);
    return (x < y ? -1 : x > y ? 1 : 0) * (desc ? -1 : 1) || byName(a, b);
  });
}

function filterBar(everyone, size) {
  const tags = [...new Set(everyone.flatMap((p) => p.data.tags || []))].sort((a, b) => a.localeCompare(b));
  if (tag && !tags.includes(tag)) tags.unshift(tag);
  const filtering = search || show || tag;
  const fields = [
    ui.select({ label: "Show", value: show, options: choicesOf(SHOWS), action: "show" }),
    ...(tags.length ? [ui.select({ label: "Tag", value: tag, options: choicesOf([["", "Any tag"], ...tags.map((t) => [t, t])]), action: "tag" })] : []),
    ui.select({ label: "Sort", value: sort, options: choicesOf(SORTS), action: "sort" })
  ];
  return ui.section([
    ui.textField({ label: "Search people", value: search, placeholder: "Search people", action: "search" }),
    // A narrow pane stacks the menus.
    ...(size === "compact" ? fields : [ui.columns(fields)]),
    ...(filtering ? [ui.row([ui.button({ label: "Clear", variant: "quiet", size: "small", action: "clear" })])] : [])
  ], { title: "Filters" });
}

function giftPeople(g) {
  return g.data.person_ids?.length ? g.data.person_ids : [g.data.person_id];
}

function listPage(everyone, interactions, ideas, size) {
  const last = lastContact(interactions);
  const unarchived = everyone.filter((p) => !p.data.archived);
  const filtering = !!(search || show || tag);
  const shown = arrange(show === "archived" ? everyone : unarchived, last);
  const ideaCount = new Map();
  for (const g of ideas) for (const id of giftPeople(g)) ideaCount.set(id, (ideaCount.get(id) || 0) + 1);
  const soon = filtering ? [] : upcoming(unarchived, interactions);
  const due = filtering ? [] : unarchived.filter((p) => isDue(p, last));
  const favorites = filtering ? [] : unarchived.filter((p) => p.data.favorite);
  const sections = [];
  if (soon.length) {
    sections.push(ui.section([ui.list({ label: "Coming up", action: "go", items: soon.map((s) => {
      const n = ideaCount.get(s.person.id);
      return item(s.person, [`${s.label}${s.years ? `, turns ${s.years}` : ""}`, n ? plural(n, "gift idea") : ""].filter(Boolean).join(" · "), whenText(s.days));
    }) })], { title: "Coming up" }));
  }
  if (due.length) {
    sections.push(ui.section([ui.list({ label: "Get in touch", action: "go", items: due.map((p) =>
      item(p, work(p.data), last.get(p.id) ? `Talked ${ago(last.get(p.id))}` : "Never logged")) })], { title: "Get in touch" }));
  }
  if (favorites.length) {
    sections.push(ui.section([ui.list({ label: "Favorites", action: "go", items: favorites.map((p) => item(p, work(p.data), tagsText(p))) })], { title: "Favorites" }));
  }
  if (shown.length) {
    const title = filtering ? "Matches" : "Everyone";
    sections.push(ui.section([ui.list({ label: title, action: "go", items: shown.map((p) =>
      item(p, size === "compact" ? "" : work(p.data), p.data.archived ? "Archived" : tagsText(p))) })], { title, count: String(shown.length) }));
  } else if (filtering) {
    sections.push(ui.empty({ text: "No one matches.", button: "Show everyone", action: "clear" }));
  } else if (everyone.length) {
    sections.push(ui.empty({ text: "Everyone is archived.", button: "Add person", action: "go", value: "new" }));
  } else {
    sections.push(ui.empty({ text: "Keep birthdays, how you met and when you last talked, for everyone you know.", button: "Add your first person", action: "go", value: "new" }));
  }
  return ui.stack([
    ui.heading("People"),
    ui.actionBar({ label: "People actions", actions: [{ label: "Add person", icon: "plus", primary: true, collapse: "never", action: "go", value: "new" }] }),
    ...(everyone.length ? [filterBar(everyone, size)] : []),
    ...sections
  ]);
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
  const p = record.data;
  const subtitle = [p.nickname ? `Goes by ${p.nickname}` : "", p.pronouns || "", work(p)].filter(Boolean).join(", ");
  const tabs = TABS.map(([sub, label]) => ({ label, value: sub ? `${record.id}/${sub}` : record.id, ...(counts[sub] ? { count: String(counts[sub]) } : {}) }));
  return [
    ui.backButton({ label: "People", action: "go", value: "" }),
    ...(notice ? [ui.notice({ text: notice, kind: "ok" })] : []),
    ...(p.archived ? [ui.notice({ text: `${p.name} is archived, so they're left out of the list, reminders and your calendar.`, kind: "warning" })] : []),
    ui.heading(p.name),
    ...(subtitle ? [ui.text(subtitle, { tone: "muted" })] : []),
    ui.actionBar({ label: `${p.name} actions`, actions: [
      { label: p.favorite ? "Favorite" : "Add to favorites", icon: p.favorite ? "check" : "plus", action: "favorite" },
      { label: "Edit", action: "go", value: `${record.id}/edit` }
    ] }),
    ui.tabs({ label: `About ${p.name}`, items: tabs, selected: tab ? `${record.id}/${tab}` : record.id, action: "go" })
  ];
}

function overviewTab(record, everyone, interactions) {
  const p = record.data;
  const byId = new Map(everyone.map((e) => [e.id, e]));
  const birthday = p.birthday && nextOccurrence(p.birthday);
  const introducer = p.introduced_by && byId.get(p.introduced_by);
  const lastTalked = lastContact(interactions).get(record.id);
  const about = [
    ["Birthday", p.birthday ? `${dateText(p.birthday)}${birthday?.years ? `, turns ${birthday.years} ${whenText(birthday.days).toLowerCase()}` : ""}` : ""],
    ["Last talked", lastTalked ? ago(lastTalked) : ""],
    ["How you met", p.how_met || ""],
    ["Introduced by", introducer ? introducer.data.name : ""],
    ["Get in touch", p.stay_in_touch_days ? `Every ${p.stay_in_touch_days} days` : ""],
    ["Food", p.food || ""],
    ["Pets", (p.pets || []).map((pet) => `${pet.name}${pet.kind ? ` (${pet.kind})` : ""}`).join(", ")]
  ].filter(([, v]) => v).map(([term, value]) => ({ term, value }));
  const reach = [
    ...contactsOf(p).map((c) => ({ term: `${CONTACT_TYPES[c.type] || "Contact"}${c.label ? `, ${c.label}` : ""}`, value: c.value })),
    ...socialsOf(p).map((s) => ({ term: s.label || NETWORKS[s.network] || "Other", value: s.handle }))
  ];
  const rels = relationsOf(record, everyone);
  const dates = datesOf(p);
  const out = [];
  if ((p.tags || []).length) out.push(ui.row(p.tags.map((t) => ui.chip({ label: t, kind: "tag" })), { wraps: true }));
  if (about.length) out.push(ui.facts({ label: `About ${p.name}`, items: about }));
  if (introducer) out.push(ui.row([ui.link({ label: `Open ${introducer.data.name}`, kind: "record", action: "go", value: introducer.id })]));
  if (reach.length) out.push(ui.section([ui.facts({ label: "Reach them", items: reach })], { title: "Reach them" }));
  if (rels.length) {
    out.push(ui.section([ui.list({ label: "People they know", action: "go", items: rels.map(({ person, kind }) => item(person, kind)) })], { title: "People they know" }));
  }
  if (dates.length) {
    out.push(ui.section(dates.map((d, i) => {
      const next = nextOccurrence(d.date);
      return ui.card([
        ui.text(`${dateText(d.date)}${next ? ` · ${whenText(next.days)}` : ""}`),
        ...(next ? [ui.row([ui.button({ label: "Add a task", size: "small", action: "remind", value: String(i) })])] : [])
      ], { title: d.label, soft: true });
    }), { title: "Dates" }));
  }
  if (!out.length) out.push(ui.empty({ text: "Add how you met, their birthday and how to reach them.", button: `Edit ${p.name}`, action: "go", value: `${record.id}/edit` }));
  out.push(ui.row([
    ui.button({ label: `${p.archived ? "Unarchive" : "Archive"} ${p.name}`, variant: "link", size: "small", action: "archive" }),
    ui.button({ label: `Delete ${p.name}`, variant: "link", size: "small", action: "go", value: `${record.id}/delete` })
  ], { wraps: true }));
  return out;
}

function namesOf(ids, byId) {
  return (ids || []).map((id) => byId.get(id)).filter(Boolean).map((p) => p.data.name).join(", ");
}

// One timeline entry: what, when, a detail line and a Delete button.
function entry(title, date, detail, remove) {
  return ui.card([
    ui.text([date ? ago(date) : "Undated", detail].filter(Boolean).join(" · "), { tone: "muted", style: "hint" }),
    ...(remove ? [ui.row([ui.button({ label: "Delete", variant: "link", size: "small", ...remove })])] : [])
  ], { title, soft: true });
}

function logEntry(record, i, byId) {
  const others = namesOf((i.data.person_ids || []).filter((id) => id !== record.id), byId);
  const detail = [
    i.data.time ? `at ${i.data.time}` : "",
    others ? `with ${others}` : "",
    i.data.event_id ? "On your calendar" : "",
    i.data.summary || "",
    (i.data.refs || []).length ? `Links ${plural(i.data.refs.length, "record")}` : ""
  ].filter(Boolean).join(" · ");
  return entry(KINDS[i.data.kind] || "Note", i.data.date, detail, { action: "forget", value: i.id });
}

// Everyone else, for picking who else an entry is with.
function choices(everyone, id) {
  return everyone.filter((p) => p.id !== id && !p.data.archived).sort(byName).map((p) => ({ value: p.id, label: p.data.name }));
}

// Everything that happened with and to a person, newest first, under the
// year it happened; planned hangouts first.
function timelineTab(record, everyone, interactions, gifts, debts, size) {
  const p = record.data;
  const byId = new Map(everyone.map((e) => [e.id, e]));
  const now = iso(today());
  const planned = interactions.filter((i) => i.data.date > now).sort((a, b) => a.data.date.localeCompare(b.data.date));
  const items = [
    ...interactions.filter((i) => !(i.data.date > now)).map((i) => ({ date: i.data.date || "", node: () => logEntry(record, i, byId) })),
    ...(p.life_events || []).map((e, i) => ({ date: e.date, node: () => entry(e.label, e.date, "Life event", { action: "event-remove", value: String(i) }) })),
    ...gifts.filter((g) => g.data.status !== "idea" && g.data.date).map((g) => {
      const others = namesOf(giftPeople(g).filter((x) => x !== record.id), byId);
      return { date: g.data.date, node: () => entry(g.data.title, g.data.date, `${g.data.status === "given" ? "Gift given" : "Gift received"}${others ? `, with ${others}` : ""}`) };
    }),
    ...debts.filter((d) => d.data.date).map((d) => {
      const others = namesOf(d.data.with_ids, byId);
      const title = `${d.data.direction === "they_owe" ? "They borrowed" : "You borrowed"} ${money(d.data.amount)}`;
      return { date: d.data.date, node: () => entry(title, d.data.date, [d.data.reason || "", others ? `split with ${others}` : ""].filter(Boolean).join(", ")) };
    }),
    ...(record.created_at ? [{ date: record.created_at.slice(0, 10), node: () => entry("Added to People", record.created_at.slice(0, 10), "") }] : [])
  ].sort((a, b) => b.date.localeCompare(a.date));
  const years = new Map();
  for (const it of items) {
    const year = it.date.slice(0, 4) || "Undated";
    if (!years.has(year)) years.set(year, []);
    years.get(year).push(it);
  }
  const others = choices(everyone, record.id);
  const pair = (a, b) => (size === "compact" ? [a, b] : [ui.columns([a, b])]);
  return [
    ui.form([
      ...pair(
        ui.select({ name: "kind", label: "What happened", value: "talked", options: choicesOf(Object.entries(KINDS)) }),
        ui.dateField({ name: "date", label: "When", value: now, required: true })
      ),
      ui.textField({ name: "time", label: "At", placeholder: "HH:MM", hint: "Optional, such as 19:30" }),
      ui.textField({ name: "summary", label: "Summary", placeholder: "What you talked about or plan to do" }),
      ...(others.length ? [ui.checklist({ name: "with", label: "With anyone else?", options: others })] : []),
      ui.checkbox({ name: "calendar", label: "Add to calendar" })
    ], { label: "Log a catch-up", action: "log", submit: "Log" }),
    ui.form([
      ui.dateField({ name: "event_date", label: "When", value: now, required: true }),
      ui.textField({ name: "event_label", label: "Life event", placeholder: "Started a new job, moved to Lisbon", required: true })
    ], { label: "Add a life event", action: "event", submit: "Add life event" }),
    ...(planned.length ? [ui.section(planned.map((i) => logEntry(record, i, byId)), { title: "Coming up", count: String(planned.length) })] : []),
    ...[...years].map(([year, rows]) => ui.section([
      ...rows.slice(0, PER_YEAR).map((r) => r.node()),
      ...(rows.length > PER_YEAR ? [ui.text(`And ${plural(rows.length - PER_YEAR, "older entry")} this year.`, { tone: "muted", style: "hint" })] : [])
    ], { title: year, count: String(rows.length) }))
  ];
}

function giftsTab(record, everyone, gifts) {
  const byId = new Map(everyone.map((e) => [e.id, e]));
  const ideas = gifts.filter((g) => g.data.status === "idea");
  const past = gifts.filter((g) => g.data.status !== "idea")
    .sort((a, b) => String(b.data.date || "").localeCompare(String(a.data.date || "")));
  const detail = (g) => {
    const others = namesOf(giftPeople(g).filter((x) => x !== record.id), byId);
    return [g.data.occasion || "", others ? `with ${others}` : "", g.data.url || ""].filter(Boolean).join(" · ");
  };
  const card = (g, status, buttons) => ui.card([
    ...(status || detail(g) ? [ui.text([status, detail(g)].filter(Boolean).join(" · "), { tone: "muted", style: "hint" })] : []),
    ui.row([...buttons, ui.button({ label: "Delete", variant: "link", size: "small", action: "gift-remove", value: g.id })])
  ], { title: g.data.title, soft: true });
  const others = choices(everyone, record.id);
  return [
    ui.form([
      ui.select({ name: "gift_status", label: "Idea, given or received", value: "idea", options: choicesOf(Object.entries(GIFT_STATUS)) }),
      ui.textField({ name: "gift_title", label: "Gift", placeholder: "Climbing shoes", required: true }),
      ui.textField({ name: "gift_occasion", label: "Occasion", placeholder: "Birthday" }),
      ...(others.length ? [ui.checklist({ name: "gift_with", label: "Shared with anyone?", options: others })] : [])
    ], { label: "Add a gift", action: "gift", submit: "Add" }),
    ...(ideas.length ? [ui.section(ideas.map((g) => card(g, "", [ui.button({ label: "Mark given", size: "small", action: "gift-given", value: g.id })])), { title: "Ideas", count: String(ideas.length) })] : []),
    ...(past.length ? [ui.section(past.map((g) => card(g, `${g.data.status === "given" ? "Given" : "Received"}${g.data.date ? ` ${ago(g.data.date)}` : ""}`, [])), { title: "Given and received" })] : []),
    ...(!ideas.length && !past.length ? [ui.text("No gift ideas yet.", { tone: "muted" })] : [])
  ];
}

function moneyTab(record, everyone, debts) {
  const byId = new Map(everyone.map((e) => [e.id, e]));
  const open = debts.filter((d) => !d.data.settled);
  const settled = debts.filter((d) => d.data.settled);
  const net = open.reduce((sum, d) => sum + (d.data.direction === "they_owe" ? d.data.amount : -d.data.amount), 0);
  const balance = Math.round(net * 100) / 100;
  const summary = balance > 0 ? `They owe you ${money(balance)}` : balance < 0 ? `You owe them ${money(-balance)}` : open.length ? "You're even" : "";
  const line = (d) => {
    const who = d.data.direction === "they_owe" ? "They owe you" : "You owe them";
    const others = namesOf(d.data.with_ids, byId);
    const detail = [
      d.data.reason || "",
      others ? `split with ${others}` : "",
      d.data.total && d.data.total !== d.data.amount ? `${money(d.data.total)} in all` : "",
      d.data.date ? ago(d.data.date) : "",
      d.data.settled ? "Paid back" : ""
    ].filter(Boolean).join(" · ");
    return ui.card([
      ...(detail ? [ui.text(detail, { tone: "muted", style: "hint" })] : []),
      ui.row([
        ...(d.data.settled ? [] : [ui.button({ label: "Paid back", size: "small", action: "settle", value: d.id })]),
        ui.button({ label: "Delete", variant: "link", size: "small", action: "debt-remove", value: d.id })
      ])
    ], { title: `${who} ${money(d.data.amount)}`, soft: true });
  };
  const others = choices(everyone, record.id);
  return [
    ...(summary ? [ui.stat({ label: "Balance", value: summary })] : []),
    ui.form([
      ui.segmented({ name: "debt_direction", label: "Who owes whom", value: "they_owe", options: choicesOf([["they_owe", "They owe you"], ["you_owe", "You owe them"]]) }),
      ui.textField({ name: "debt_amount", label: "Amount", kind: "number", required: true }),
      ui.textField({ name: "debt_reason", label: "What for", placeholder: "Concert tickets" }),
      ...(others.length ? [
        ui.checklist({ name: "debt_with", label: "Split with anyone else?", options: others }),
        ui.select({ name: "debt_split", label: "How to split it", value: "equal", options: choicesOf(SPLITS) })
      ] : [])
    ], { label: "Add money owed", action: "debt", submit: "Add" }),
    ...(debts.length ? [ui.section([...open, ...settled].map(line), { title: "Owed", count: String(open.length) })] : [ui.text("Nothing owed either way.", { tone: "muted" })])
  ];
}

function notesTab(record) {
  const p = record.data;
  return [
    ui.section([
      ui.textArea({ label: "Notes", value: p.notes || "", placeholder: `Anything to remember about ${p.name}`, action: "notes", hint: "Saves as you type." })
    ], { title: "Notes" })
  ];
}

const pad = (n) => String(n).padStart(2, "0");

// "--MM-DD" is shown as that day in 2000, a leap year, with "Year unknown"
// ticked.
function shownDate(value) {
  const m = DATE.exec(value || "");
  return m ? `${m[1] || "2000"}-${m[2]}-${m[3]}` : null;
}

function dateFrom(value, noYear) {
  const v = String(value || "");
  if (!FULL_DATE.test(v)) return "";
  return noYear ? `--${v.slice(5)}` : v;
}

// The form's fields keyed by input name, from a person. Rows are counted
// in `rows` so the form knows how many of each to draw.
function fieldsOf(p) {
  const f = {
    full_name: p.name || "", nickname: p.nickname || "", pronouns: p.pronouns || "",
    birthday: shownDate(p.birthday), birthday_no_year: !!(p.birthday && p.birthday.startsWith("--")),
    how_met: p.how_met || "", introduced_by: p.introduced_by || "", job: p.job || "", company: p.company || "",
    tags: (p.tags || []).join(", "), food: p.food || "", stay_in_touch_days: p.stay_in_touch_days == null ? "" : String(p.stay_in_touch_days),
    notes: p.notes || "",
    rows: { contact: 0, social: 0, rel: 0, pet: 0, date: 0 }
  };
  contactsOf(p).forEach((c) => addRow(f, "contact", { type: c.type, label: c.label || "", value: c.value || "" }));
  socialsOf(p).forEach((s) => addRow(f, "social", { network: s.network, handle: s.handle || "", label: s.label || "" }));
  (p.relationships || []).forEach((r) => addRow(f, "rel", { person: r.person_id, kind: r.kind || "friend" }));
  (p.pets || []).forEach((pet) => addRow(f, "pet", { name: pet.name || "", kind: pet.kind || "" }));
  (p.dates || []).forEach((d) => addRow(f, "date", { label: d.label || "", value: shownDate(d.date), no_year: !!(d.date && d.date.startsWith("--")) }));
  return f;
}

function addRow(f, kind, values) {
  const i = f.rows[kind]++;
  for (const [key, value] of Object.entries(values)) f[`${kind}_${i}_${key}`] = value;
}

// Takes out row `at`, moving the rows after it up one.
function removeRow(f, kind, at) {
  const n = f.rows[kind];
  if (!(at >= 0 && at < n)) return;
  const keys = Object.keys(f).filter((k) => k.startsWith(`${kind}_`));
  const fields = (i) => keys.filter((k) => k.startsWith(`${kind}_${i}_`)).map((k) => k.slice(`${kind}_${i}_`.length));
  for (let i = at; i < n - 1; i++) {
    for (const key of fields(i + 1)) f[`${kind}_${i}_${key}`] = f[`${kind}_${i + 1}_${key}`];
  }
  for (const key of fields(n - 1)) delete f[`${kind}_${n - 1}_${key}`];
  f.rows[kind] = n - 1;
}

const ROWS = {
  contact: (f, i) => ({ type: CONTACT_TYPES[f[`contact_${i}_type`]] ? f[`contact_${i}_type`] : "email", label: str(f[`contact_${i}_label`]), value: str(f[`contact_${i}_value`]) }),
  social: (f, i) => ({ network: NETWORKS[f[`social_${i}_network`]] ? f[`social_${i}_network`] : "other", handle: str(f[`social_${i}_handle`]), label: str(f[`social_${i}_label`]) }),
  rel: (f, i) => ({ person_id: str(f[`rel_${i}_person`]), kind: str(f[`rel_${i}_kind`]) }),
  pet: (f, i) => ({ name: str(f[`pet_${i}_name`]), kind: str(f[`pet_${i}_kind`]) }),
  date: (f, i) => ({ label: str(f[`date_${i}_label`]), date: dateFrom(f[`date_${i}_value`], truthy(f[`date_${i}_no_year`])) })
};

const str = (v) => String(v ?? "").trim();
const truthy = (v) => v === true || v === "true";
const rowsOf = (f, kind) => Array.from({ length: f.rows[kind] }, (_, i) => ROWS[kind](f, i));

// The record to save. The fields contacts and socials replaced are cleared,
// since the form showed them as contacts and socials. The photo is not on
// the form, so an update keeps it.
function fieldsToPerson(f) {
  const text = (v) => str(v) || null;
  const every = parseInt(f.stay_in_touch_days, 10);
  const label = (s) => (s ? { label: s } : {});
  return {
    name: str(f.full_name),
    nickname: text(f.nickname), pronouns: text(f.pronouns),
    birthday: dateFrom(f.birthday, truthy(f.birthday_no_year)) || null,
    job: text(f.job), company: text(f.company),
    how_met: text(f.how_met), notes: text(f.notes), food: text(f.food), introduced_by: text(f.introduced_by),
    tags: String(f.tags || "").split(",").map((t) => t.trim()).filter(Boolean),
    stay_in_touch_days: every >= 1 ? Math.min(every, 365) : null,
    email: null, phone: null, address: null, links: null,
    contacts: rowsOf(f, "contact").filter((c) => c.value).map((c) => ({ type: c.type, value: c.value, ...label(c.label) })),
    socials: rowsOf(f, "social").filter((s) => s.handle).map((s) => ({ network: s.network, handle: s.handle, ...label(s.label) })),
    relationships: rowsOf(f, "rel").filter((r) => r.person_id).map((r) => ({ person_id: r.person_id, kind: r.kind || "friend" })),
    dates: rowsOf(f, "date").filter((x) => x.label && x.date),
    pets: rowsOf(f, "pet").filter((p) => p.name).map((p) => (p.kind ? p : { name: p.name }))
  };
}

function editPage(record, everyone, f, size) {
  const others = everyone.filter((e) => !record || e.id !== record.id).sort(byName);
  const people = (empty) => choicesOf([["", empty], ...others.map((o) => [o.id, o.data.name])]);
  const text = (name, label, more = {}) => ui.textField({ name, label, value: f[name] || "", action: `draft:${name}`, ...more });
  const area = (name, label, more = {}) => ui.textArea({ name, label, value: f[name] || "", action: `draft:${name}`, ...more });
  const pick = (name, label, options) => ui.select({ name, label, value: options.some((o) => o.value === f[name]) ? f[name] : options[0].value, options, action: `draft:${name}` });
  const tick = (name, label) => ui.checkbox({ name, label, checked: truthy(f[name]), action: `draft:${name}` });
  const date = (name, label) => ui.dateField({ name, label, ...(FULL_DATE.test(f[name] || "") ? { value: f[name] } : {}), action: `draft:${name}` });
  const group = (fields) => (size === "compact" ? fields : [ui.columns(fields)]);
  const remove = (kind, i, what) => ui.row([ui.button({ label: `Remove ${what}`, variant: "link", size: "small", action: "row-remove", value: `${kind}:${i}` })]);
  const add = (buttons) => ui.row(buttons.map(([label, value]) => ui.button({ label, icon: "plus", size: "small", action: "row-add", value })), { wraps: true });
  const range = (kind) => Array.from({ length: f.rows[kind] }, (_, i) => i);
  const relationOptions = (kind) => {
    const known = RELATIONS.includes(kind) || !kind ? RELATIONS : [kind, ...RELATIONS];
    return choicesOf(known.map((k) => [k, k[0].toUpperCase() + k.slice(1)]));
  };
  const name = record ? record.data.name : "this person";
  return ui.form([
    ...group([
      text("full_name", "Name", { required: true }),
      text("nickname", "Nickname"),
      text("pronouns", "Pronouns", { placeholder: "she/her" })
    ]),
    ...group([date("birthday", "Birthday"), tick("birthday_no_year", "Year unknown")]),
    ui.section([
      ...range("contact").map((i) => ui.card([
        ...group([
          pick(`contact_${i}_type`, "Kind", choicesOf(Object.entries(CONTACT_TYPES))),
          text(`contact_${i}_label`, "Label", { placeholder: "Home, work" }),
          text(`contact_${i}_value`, "Email, number or address")
        ]),
        remove("contact", i, "contact")
      ], { title: CONTACT_TYPES[f[`contact_${i}_type`]] || "Contact", soft: true })),
      add([["Add email", "contact:email"], ["Add phone", "contact:phone"], ["Add address", "contact:address"]]),
      ...range("social").map((i) => ui.card([
        ...group([
          pick(`social_${i}_network`, "Network", choicesOf(Object.entries(NETWORKS))),
          text(`social_${i}_handle`, "Username or link", { placeholder: "@handle or link" }),
          text(`social_${i}_label`, "Name shown", { placeholder: "Optional" })
        ]),
        remove("social", i, "account")
      ], { title: NETWORKS[f[`social_${i}_network`]] || "Account", soft: true })),
      add([["Add a social account", "social"]])
    ], { title: "Reach them" }),
    ui.section([
      area("how_met", "How you met", { placeholder: "Climbing gym, spring 2021" }),
      ...(others.length ? [pick("introduced_by", "Introduced by", people("No one"))] : []),
      ...group([text("job", "Job"), text("company", "Company")]),
      text("tags", "Tags", { placeholder: "family", hint: "Separated by commas" }),
      area("food", "Food", { placeholder: "Vegetarian, allergic to peanuts, loves dumplings" }),
      text("stay_in_touch_days", "Get in touch every", { kind: "number", unit: "days" })
    ], { title: "About" }),
    ui.section(others.length
      ? [
          ...range("rel").map((i) => ui.card([
            ...group([
              pick(`rel_${i}_person`, "Person", people("Choose someone")),
              pick(`rel_${i}_kind`, `Who they are to ${name}`, relationOptions(f[`rel_${i}_kind`]))
            ]),
            remove("rel", i, "person")
          ], { title: `Person ${i + 1}`, soft: true })),
          add([["Add someone they know", "rel"]])
        ]
      : [ui.text("Add more people to link them here.", { tone: "muted" })], { title: "People they know" }),
    ui.section([
      ...range("pet").map((i) => ui.card([
        ...group([text(`pet_${i}_name`, "Pet's name", { placeholder: "Biscuit" }), text(`pet_${i}_kind`, "What kind of animal", { placeholder: "dog" })]),
        remove("pet", i, "pet")
      ], { title: `Pet ${i + 1}`, soft: true })),
      add([["Add a pet", "pet"]])
    ], { title: "Pets" }),
    ui.section([
      ...range("date").map((i) => ui.card([
        text(`date_${i}_label`, "What the date is", { placeholder: "Anniversary" }),
        ...group([date(`date_${i}_value`, "Date"), tick(`date_${i}_no_year`, "Year unknown")]),
        remove("date", i, "date")
      ], { title: `Date ${i + 1}`, soft: true })),
      add([["Add a date", "date"]])
    ], { title: "Other dates" }),
    area("notes", "Notes")
  ], { label: record ? `Edit ${record.data.name}` : "Add person", action: "save", submit: "Save", cancel: "cancel", error: problem || null });
}

// Where a note or calendar event still links to someone who was deleted.
function deletedPage() {
  return ui.stack([
    ui.backButton({ label: "People", action: "go", value: "" }),
    ui.heading("This person was deleted"),
    ui.text("Notes and calendar events that linked to them still show their name.", { tone: "muted" })
  ]);
}

function deletePage(record) {
  const name = record.data.name;
  return ui.stack([
    ui.backButton({ label: name, action: "go", value: record.id }),
    ui.heading(`Delete ${name}?`),
    ui.text("Their details, photo, log, gifts, money owed and their birthday and hangouts on your calendar are removed from every device. Log entries that mention other people stay with them. To hide them without losing anything, archive them instead."),
    ui.row([
      ui.button({ label: `Delete ${name}`, variant: "danger", action: "delete" }),
      ui.button({ label: "Keep them", action: "go", value: record.id })
    ])
  ]);
}

const withoutNulls = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));

const forPerson = (collection, id) => aquamarine.records.list(collection, { filter: { person_id: id } });

// A shared gift keeps everyone in person_ids and the first of them in
// person_id, so gifts saved before sharing existed are still found.
async function giftsFor(id) {
  const [own, shared] = await Promise.all([forPerson(GIFTS, id), aquamarine.records.list(GIFTS, { filter: { person_ids: [id] } })]);
  return [...new Map([...own, ...shared].map((g) => [g.id, g])).values()];
}

// The people a form picked, other than `id`, that still exist.
async function picked(value, id) {
  const wanted = (Array.isArray(value) ? value : []).map(String).filter((p) => p && p !== id);
  if (!wanted.length) return [];
  const known = new Set((await aquamarine.records.list(PEOPLE)).map((p) => p.id));
  return [...new Set(wanted)].filter((p) => known.has(p)).slice(0, 19);
}

// Splits `amount` between `parts` shares to the cent; the first people get
// any leftover cents, and a share for you (the last part) never does.
function shares(amount, people, parts) {
  const cents = Math.round(amount * 100);
  return people.map((_, i) => (Math.floor(cents / parts) + (i < cents % parts ? 1 : 0)) / 100);
}

// The birthday as an all-day event that repeats every year, from the year
// of birth when it is known.
function birthdayEvent(p) {
  const m = DATE.exec(p.birthday || "");
  if (!m || p.archived) return null;
  const year = m[1] ? Number(m[1]) : 2000;
  const start = new Date(year, Number(m[2]) - 1, Number(m[3]));
  const end = new Date(year, Number(m[2]) - 1, Number(m[3]) + 1);
  return { title: `${p.name}'s birthday`, starts_at: start.toISOString(), ends_at: end.toISOString(), all_day: true, recurrence: "yearly" };
}

// Puts the birthday on the calendar, moves it, or takes it off. The
// person's only yearly event is their birthday.
async function syncBirthday(id, person) {
  try {
    const wanted = birthdayEvent(person);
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
  const start = timed ? new Date(y, mo - 1, d, ...entry.time.split(":").map(Number)) : new Date(y, mo - 1, d);
  const end = timed ? new Date(start.getTime() + HOUR) : new Date(y, mo - 1, d + 1);
  const event = await aquamarine.calendar.create({
    title: `${KINDS[entry.kind] || "Hangout"} with ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]}`, starts_at: start.toISOString(), ends_at: end.toISOString(), all_day: !timed, record_id: id
  });
  return event.id;
}

const TAB_PATHS = new Set(TABS.map(([path]) => path).filter(Boolean));

async function profile(record, sub, everyone, size) {
  const id = record.id;
  const tab = TAB_PATHS.has(sub) ? sub : "";
  const [interactions, gifts, debts] = await Promise.all([
    aquamarine.records.list(INTERACTIONS, { filter: { person_ids: [id] } }), giftsFor(id), forPerson(DEBTS, id)
  ]);
  const counts = { gifts: gifts.filter((g) => g.data.status === "idea").length, money: debts.filter((d) => !d.data.settled).length };
  const header = profileHeader(record, tab, counts);
  notice = "";
  const body = tab === "timeline" ? timelineTab(record, everyone, interactions, gifts, debts, size)
    : tab === "gifts" ? giftsTab(record, everyone, gifts)
      : tab === "money" ? moneyTab(record, everyone, debts)
        : tab === "notes" ? notesTab(record)
          : overviewTab(record, everyone, interactions);
  return ui.stack([...header, ...body]);
}

async function save(path, id, fields) {
  const person = fieldsToPerson(fields);
  if (!person.name) { problem = "Give them a name."; return; }
  const before = id === "new" ? null : (await aquamarine.records.get(PEOPLE, id)).data;
  drafts.delete(path);
  const saved = id === "new" ? (await aquamarine.records.create(PEOPLE, withoutNulls(person))).id : id;
  if (id !== "new") await aquamarine.records.update(PEOPLE, id, person);
  await syncBirthday(saved, { ...before, ...person });
  return { go: saved };
}

async function remove(id) {
  const person = (await aquamarine.records.get(PEOPLE, id)).data;
  for (const entry of await aquamarine.records.list(INTERACTIONS, { filter: { person_ids: [id] } })) {
    const rest = entry.data.person_ids.filter((p) => p !== id);
    await (rest.length ? aquamarine.records.update(INTERACTIONS, entry.id, { person_ids: rest }) : aquamarine.records.delete(INTERACTIONS, entry.id));
    // A hangout others were at stays on the calendar, opening one of them.
    if (rest.length && entry.data.event_id) await aquamarine.calendar.update(entry.data.event_id, { record_id: rest[0] }).catch(() => {});
  }
  // A shared gift stays with the others it was for.
  for (const gift of await giftsFor(id)) {
    const rest = giftPeople(gift).filter((p) => p !== id);
    await (rest.length ? aquamarine.records.update(GIFTS, gift.id, { person_id: rest[0], person_ids: rest.length > 1 ? rest : null }) : aquamarine.records.delete(GIFTS, gift.id));
  }
  for (const entry of await forPerson(DEBTS, id)) await aquamarine.records.delete(DEBTS, entry.id);
  for (const event of await aquamarine.calendar.list({ record_id: id }).catch(() => [])) await aquamarine.calendar.delete(event.id).catch(() => {});
  if (person.photo) await aquamarine.files.delete(person.photo).catch(() => {});
  await aquamarine.records.delete(PEOPLE, id);
  return { go: "" };
}

async function log(id, data) {
  const person = (await aquamarine.records.get(PEOPLE, id)).data;
  const others = await picked(data.with, id);
  const entry = { person_ids: [id, ...others], kind: KINDS[data.kind] ? data.kind : "talked", date: dayOrToday(data.date) };
  if (TIME.test(String(data.time || ""))) entry.time = String(data.time);
  if (String(data.summary || "").trim()) entry.summary = String(data.summary).trim().slice(0, 5000);
  if (data.calendar === true) {
    try {
      const names = [person.name, ...await Promise.all(others.map(async (p) => (await aquamarine.records.get(PEOPLE, p)).data.name))];
      entry.event_id = await hangoutEvent(id, names, entry);
    } catch {
      notice = "Logged, but it could not be added to your calendar.";
    }
  }
  await aquamarine.records.create(INTERACTIONS, entry);
}

async function addGift(id, data) {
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
}

async function addDebt(id, data) {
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
}

async function remind(id, index) {
  const person = (await aquamarine.records.get(PEOPLE, id)).data;
  const d = datesOf(person)[index];
  const next = d && nextOccurrence(d.date);
  if (!next) return;
  const title = d.label === "Birthday" ? `${person.name}'s birthday` : `${person.name}: ${d.label}`;
  await aquamarine.tasks.create({ title, due_on: iso(next.date), ...(next.years ? { notes: `Turns ${next.years}` } : {}) });
  notice = `Added the task “${title}” for ${dateText(iso(next.date), false)}.`;
}

aquamarine.views.register({
  id: "people",
  name: "People",
  icon: "users",
  async render({ path, size }) {
    const [id, sub = ""] = path.split("/");
    const editing = id === "new" || sub === "edit";
    if (!editing) drafts.clear();
    try {
      if (!id) {
        const [everyone, interactions, ideas] = await Promise.all([
          aquamarine.records.list(PEOPLE), aquamarine.records.list(INTERACTIONS), aquamarine.records.list(GIFTS, { filter: { status: "idea" } })
        ]);
        return listPage(everyone.slice().sort(byName), interactions, ideas, size);
      }
      const everyone = await aquamarine.records.list(PEOPLE);
      if (id === "new") {
        if (!drafts.has(path)) drafts.set(path, fieldsOf({}));
        return editPage(null, everyone, drafts.get(path), size);
      }
      const record = await aquamarine.records.get(PEOPLE, id).catch((e) => {
        if (e.message === "not found") return null;
        throw e;
      });
      if (!record) return deletedPage();
      if (sub === "edit") {
        if (!drafts.has(path)) drafts.set(path, fieldsOf(record.data));
        return editPage(record, everyone, drafts.get(path), size);
      }
      if (sub === "delete") return deletePage(record);
      return profile(record, sub, everyone, size);
    } finally {
      problem = "";
    }
  },
  async action(name, data, { path }) {
    const [id] = path.split("/");
    const value = String(data.value ?? "");
    switch (name) {
      case "go": return { go: value };
      case "search": search = value.trim(); return;
      case "show": show = SHOWS.some(([v]) => v === value) ? value : ""; return;
      case "tag": tag = value; return;
      case "sort": sort = SORTS.some(([v]) => v === value) ? value : "name"; return;
      case "clear": search = ""; show = ""; tag = ""; return;
      case "cancel": drafts.delete(path); return { go: id === "new" ? "" : id };
      case "delete": return remove(id);
      case "favorite":
      case "archive": {
        const field = name === "favorite" ? "favorite" : "archived";
        const person = (await aquamarine.records.get(PEOPLE, id)).data;
        const next = person[field] ? null : true;
        await aquamarine.records.update(PEOPLE, id, { [field]: next });
        if (field === "archived") await syncBirthday(id, { ...person, archived: next });
        return;
      }
      case "log": return log(id, data);
      case "forget": {
        const entry = await aquamarine.records.get(INTERACTIONS, value);
        if (entry.data.event_id) await aquamarine.calendar.delete(entry.data.event_id).catch(() => {});
        await aquamarine.records.delete(INTERACTIONS, entry.id);
        return;
      }
      case "event":
      case "event-remove": {
        const person = (await aquamarine.records.get(PEOPLE, id)).data;
        const events = (person.life_events || []).slice();
        if (name === "event") {
          const label = String(data.event_label || "").trim().slice(0, 200);
          if (!label) return;
          events.push({ label, date: dayOrToday(data.event_date) });
        } else {
          events.splice(Number(value), 1);
        }
        await aquamarine.records.update(PEOPLE, id, { life_events: events });
        return;
      }
      case "gift": return addGift(id, data);
      case "gift-given": await aquamarine.records.update(GIFTS, value, { status: "given", date: iso(today()) }); return;
      case "gift-remove": await aquamarine.records.delete(GIFTS, value); return;
      case "debt": return addDebt(id, data);
      case "settle": await aquamarine.records.update(DEBTS, value, { settled: true }); return;
      case "debt-remove": await aquamarine.records.delete(DEBTS, value); return;
      case "notes": {
        const text = value.slice(0, 20000);
        await aquamarine.records.update(PEOPLE, id, { notes: text.trim() ? text : null });
        return;
      }
      case "remind": return remind(id, Number(value));
    }
    const fields = drafts.get(path);
    if (!fields) return;
    if (name.startsWith("draft:")) { fields[name.slice("draft:".length)] = value; return; }
    if (name === "row-add") {
      const [kind, type] = value.split(":");
      const blank = {
        contact: { type: CONTACT_TYPES[type] ? type : "email", label: "", value: "" },
        social: { network: "instagram", handle: "", label: "" },
        rel: { person: "", kind: "friend" },
        pet: { name: "", kind: "" },
        date: { label: "", value: null, no_year: false }
      }[kind];
      if (blank) addRow(fields, kind, blank);
      return;
    }
    if (name === "row-remove") {
      const [kind, at] = value.split(":");
      if (kind in fields.rows) removeRow(fields, kind, Number(at));
      return;
    }
    if (name === "save") {
      // The submit carries every field; it wins over what the draft kept.
      Object.assign(fields, data);
      return save(path, id, fields);
    }
  }
});
