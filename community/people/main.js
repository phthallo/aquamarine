// People: a tab for the people you know, the dates to remember about them,
// and when you last talked. Paths: "" (list), "<id>", "<id>/edit",
// "<id>/delete", "new".
const PEOPLE = "people";
const INTERACTIONS = "interactions";
const KINDS = { talked: "Talked", call: "Call", message: "Message", met: "Met up", email: "Email", gift: "Gift" };
const UPCOMING_DAYS = 30;
const DAY = 86_400_000;
// "1990-04-12", or "--04-12" when the year is unknown.
const DATE = /^(?:(\d{4})-|--)(\d{2})-(\d{2})$/;
const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(2000, i, 1).toLocaleDateString(undefined, { month: "long" }));

let search = "";
// Shown once, on the next render after "Remind me" or a failed save.
let notice = "";
let problem = "";
// The edit form while rows are added or removed, by path. Dropped when the
// person leaves the form.
const drafts = new Map();

function escape(text) {
  return String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function today() {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function iso(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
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

function dateText(value, withYear = true) {
  const m = DATE.exec(value || "");
  if (!m) return escape(value);
  const date = new Date(2000, Number(m[2]) - 1, Number(m[3]));
  const day = date.toLocaleDateString(undefined, { month: "long", day: "numeric" });
  return m[1] && withYear ? `${day}, ${m[1]}` : day;
}

function whenText(days) {
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return `In ${days} days`;
}

function ago(isoDate) {
  const days = Math.round((today() - new Date(`${isoDate}T00:00:00`)) / DAY);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 60) return `${days} days ago`;
  if (days < 730) return `${Math.round(days / 30)} months ago`;
  return `${Math.round(days / 365)} years ago`;
}

function initials(name) {
  const words = String(name || "").trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return letters.map((w) => [...w][0] || "").join("").toUpperCase();
}

function avatar(p, size = "") {
  return `<span class="ext-avatar${size ? ` ${size}` : ""}" aria-hidden="true">${escape(initials(p.name))}</span>`;
}

function datesOf(p) {
  return [...(p.birthday ? [{ label: "Birthday", date: p.birthday }] : []), ...(p.dates || [])];
}

// Birthdays and other dates coming up for everyone, soonest first.
function upcoming(people) {
  const out = [];
  for (const person of people) {
    for (const d of datesOf(person.data)) {
      const next = nextOccurrence(d.date);
      if (next && next.days <= UPCOMING_DAYS) out.push({ person, label: d.label, ...next });
    }
  }
  return out.sort((a, b) => a.days - b.days);
}

function lastContact(interactions) {
  const last = new Map();
  for (const i of interactions) {
    for (const id of i.data.person_ids || []) {
      if (i.data.date && (!last.has(id) || last.get(id) < i.data.date)) last.set(id, i.data.date);
    }
  }
  return last;
}

function work(p) {
  return p.job && p.company ? `${p.job} at ${p.company}` : p.job || p.company || "";
}

function row(p, detail, aside = "") {
  return `<li><button type="button" class="ext-person" data-go="${escape(p.id)}">${avatar(p.data)}` +
    `<span class="ext-person-text"><strong>${escape(p.data.name)}</strong>${detail ? `<span class="muted">${detail}</span>` : ""}</span>` +
    `${aside ? `<span class="ext-aside">${aside}</span>` : ""}</button></li>`;
}

function listPage(people, everyone, interactions) {
  const last = lastContact(interactions);
  const soon = search ? [] : upcoming(everyone);
  const due = search ? [] : everyone.filter((p) => {
    if (!p.data.stay_in_touch_days) return false;
    const seen = last.get(p.id);
    return !seen || (today() - new Date(`${seen}T00:00:00`)) / DAY >= p.data.stay_in_touch_days;
  });
  const soonHtml = soon.length
    ? `<section class="section"><h2>Coming up</h2><ul class="ext-rows">${soon.map((s) => row(s.person, `${escape(s.label)}${s.years ? `, turns ${s.years}` : ""}`, whenText(s.days))).join("")}</ul></section>`
    : "";
  const dueHtml = due.length
    ? `<section class="section"><h2>Get in touch</h2><ul class="ext-rows">${due.map((p) => row(p, escape(work(p.data)), last.get(p.id) ? `Talked ${ago(last.get(p.id))}` : "Never logged")).join("")}</ul></section>`
    : "";
  const tags = (p) => (p.data.tags || []).length ? `<span class="ext-tags">${p.data.tags.slice(0, 3).map((t) => `<span>${escape(t)}</span>`).join("")}</span>` : "";
  const all = people.length
    ? `<section class="section"><h2>${search ? "Matches" : "Everyone"} <span class="count">${people.length}</span></h2><ul class="ext-rows">${people.map((p) => row(p, escape(work(p.data)), tags(p))).join("")}</ul></section>`
    : search
      ? `<div class="ext-empty"><p>No one matches “${escape(search)}”.</p><button type="button" class="btn" data-action="search" data-value="">Show everyone</button></div>`
      : `<div class="ext-empty"><p>Keep birthdays, how you met and when you last talked, for everyone you know.</p><button type="button" class="btn-primary" data-go="new">Add your first person</button></div>`;
  const searchForm = everyone.length
    ? `<form class="ext-search" data-action="search" role="search"><input type="search" name="query" value="${escape(search)}" placeholder="Search people" aria-label="Search people">${search ? `<button type="button" class="btn" data-action="search" data-value="">Clear</button>` : ""}</form>`
    : "";
  return `<header><h1>People</h1><div class="actions"><button class="btn-primary small" data-go="new">Add person</button></div></header>` +
    searchForm + soonHtml + dueHtml + all;
}

function personPage(record, everyone, interactions) {
  const p = record.data;
  const byId = new Map(everyone.map((e) => [e.id, e]));
  const birthday = p.birthday && nextOccurrence(p.birthday);
  const contact = [
    ["Email", p.email], ["Phone", p.phone], ["Address", p.address]
  ].filter(([, v]) => v);
  const about = [
    ["Birthday", p.birthday ? `${dateText(p.birthday)}${birthday?.years ? ` <span class="muted">turns ${birthday.years} ${whenText(birthday.days).toLowerCase()}</span>` : ""}` : ""],
    ["How you met", p.how_met ? escape(p.how_met) : ""],
    ["Get in touch", p.stay_in_touch_days ? `Every ${p.stay_in_touch_days} days` : ""]
  ].filter(([, v]) => v);
  const facts = [...about, ...contact.map(([k, v]) => [k, escape(v)])];
  const factHtml = facts.length ? `<dl class="ext-facts-list">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>` : "";
  const rels = (p.relationships || []).map((r) => {
    const other = byId.get(r.person_id);
    return other
      ? `<li><button type="button" class="ext-person" data-go="${escape(other.id)}">${avatar(other.data, "small")}<span class="ext-person-text"><strong>${escape(other.data.name)}</strong><span class="muted">${escape(r.kind)}</span></span></button></li>`
      : "";
  }).join("");
  const dates = datesOf(p);
  const dateHtml = dates.length
    ? `<section class="section"><h2>Dates</h2><ul class="ext-rows static">${dates.map((d, i) => {
      const next = nextOccurrence(d.date);
      return `<li><span class="ext-date"><strong>${escape(d.label)}</strong><span>${dateText(d.date)}</span>${next ? `<span class="muted">${whenText(next.days)}</span>` : ""}</span>` +
        (next ? `<button type="button" class="btn small" data-action="remind" data-value="${i}">Add a task</button>` : "") + `</li>`;
    }).join("")}</ul></section>`
    : "";
  const log = interactions
    .slice().sort((a, b) => String(b.data.date || "").localeCompare(String(a.data.date || "")))
    .map((i) => {
      const others = (i.data.person_ids || []).filter((id) => id !== record.id).map((id) => byId.get(id)).filter(Boolean);
      return `<li><div class="ext-log-head"><strong>${escape(KINDS[i.data.kind] || "Note")}</strong><span class="muted">${i.data.date ? `<time title="${escape(dateText(i.data.date))}">${escape(ago(i.data.date))}</time>` : "Undated"}</span>` +
        `${others.length ? `<span class="muted">with ${others.map((o) => escape(o.data.name)).join(", ")}</span>` : ""}` +
        `<button type="button" class="ext-link danger" data-action="forget" data-value="${escape(i.id)}" aria-label="Delete this log entry">Delete</button></div>` +
        `${i.data.summary ? `<p>${escape(i.data.summary)}</p>` : ""}</li>`;
    }).join("");
  const kindOptions = Object.entries(KINDS).map(([k, label]) => `<option value="${k}">${label}</option>`).join("");
  const subtitle = [p.nickname ? `Goes by ${escape(p.nickname)}` : "", escape(p.pronouns || ""), escape(work(p))].filter(Boolean);
  return `<button type="button" class="ext-back" data-go="">People</button>` +
    `<header class="ext-profile">${avatar(p, "large")}<div><h1>${escape(p.name)}</h1>${subtitle.length ? `<p class="muted">${subtitle.join(", ")}</p>` : ""}</div>` +
      `<div class="actions"><button class="btn small" data-go="${escape(record.id)}/edit">Edit</button></div></header>` +
    ((p.tags || []).length ? `<ul class="ext-chips">${p.tags.map((t) => `<li>${escape(t)}</li>`).join("")}</ul>` : "") +
    factHtml +
    `<section class="section"><h2>Log</h2>` +
      `<form class="ext-log" data-action="log">` +
        `<select name="kind" aria-label="What happened">${kindOptions}</select>` +
        `<input type="date" name="date" value="${iso(today())}" aria-label="When" required>` +
        `<input type="text" name="summary" maxlength="5000" placeholder="What you talked about" aria-label="Summary">` +
        `<button class="btn-primary">Log</button>` +
      `</form>` +
      (log ? `<ul class="ext-log-list">${log}</ul>` : "") +
    `</section>` +
    (rels ? `<section class="section"><h2>People they know</h2><ul class="ext-rows">${rels}</ul></section>` : "") +
    dateHtml +
    (p.notes ? `<section class="section"><h2>Notes</h2><p class="ext-pre">${escape(p.notes)}</p></section>` : "") +
    `<p class="ext-foot"><button type="button" class="ext-link danger" data-go="${escape(record.id)}/delete">Delete ${escape(p.name)}</button></p>`;
}

// A date as month, day and an optional year, so "--MM-DD" never has to be typed.
function dateInputs(prefix, value, labelled) {
  const m = DATE.exec(value || "");
  const month = m ? Number(m[2]) : 0;
  const options = `<option value="">Month</option>` + MONTHS.map((name, i) => `<option value="${i + 1}"${i + 1 === month ? " selected" : ""}>${escape(name)}</option>`).join("");
  return `<span class="ext-date-input">` +
    `<select name="${prefix}_month[]" aria-label="${labelled} month">${options}</select>` +
    `<input type="number" name="${prefix}_day[]" value="${m ? Number(m[3]) : ""}" min="1" max="31" placeholder="Day" aria-label="${labelled} day">` +
    `<input type="number" name="${prefix}_year[]" value="${m && m[1] ? m[1] : ""}" min="1900" max="2100" placeholder="Year" aria-label="${labelled} year (optional)">` +
    `</span>`;
}

function dateFrom(month, day, year) {
  const mm = parseInt(month, 10);
  const dd = parseInt(day, 10);
  if (!(mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31)) return "";
  const yy = parseInt(year, 10);
  const tail = `${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
  return yy >= 1000 && yy <= 9999 ? `${yy}-${tail}` : `--${tail}`;
}

function editPage(record, everyone, draft) {
  const p = draft || (record ? record.data : {});
  const field = (name, label, value, type = "text", extra = "") =>
    `<label class="ext-field"><span>${label}</span><input type="${type}" name="${name}" value="${escape(value ?? "")}"${extra}></label>`;
  const others = everyone.filter((e) => !record || e.id !== record.id).sort((a, b) => a.data.name.localeCompare(b.data.name));
  const personOptions = (selected) => `<option value="">Choose someone</option>` + others.map((o) => `<option value="${escape(o.id)}"${o.id === selected ? " selected" : ""}>${escape(o.data.name)}</option>`).join("");
  const rels = p.relationships || [];
  const dates = p.dates || [];
  const remove = (op, i, what) => `<button class="ext-link danger" name="op" value="${op}:${i}" aria-label="Remove ${what}">Remove</button>`;
  const cancel = record ? escape(record.id) : "";
  return `<form class="ext-form" data-action="save" novalidate>` +
    // The first submit button is the one Enter presses, so Save comes first.
    `<header><h1>${record ? `Edit ${escape(record.data.name)}` : "Add person"}</h1><div class="actions"><button type="button" class="btn small" data-go="${cancel}">Cancel</button><button class="btn-primary small" name="op" value="save">Save</button></div></header>` +
    (problem ? `<p class="ext-error" role="alert">${escape(problem)}</p>` : "") +
    `<section class="ext-form-section">` +
      `<div class="ext-row">` +
        field("full_name", "Name", p.name, "text", " maxlength=\"120\" autocomplete=\"off\"") +
        field("nickname", "Nickname", p.nickname, "text", " maxlength=\"60\"") +
        field("pronouns", "Pronouns", p.pronouns, "text", " maxlength=\"40\" placeholder=\"she/her\"") +
      `</div>` +
    `</section>` +
    `<section class="ext-form-section"><h2>About</h2>` +
      `<div class="ext-field" role="group" aria-labelledby="birthday-label"><span id="birthday-label">Birthday</span>${dateInputs("birthday", p.birthday, "Birthday")}</div>` +
      `<label class="ext-field"><span>How you met</span><textarea name="how_met" rows="2" maxlength="2000" placeholder="Climbing gym, spring 2021">${escape(p.how_met || "")}</textarea></label>` +
      `<div class="ext-row">` +
        field("job", "Job", p.job, "text", " maxlength=\"120\"") +
        field("company", "Company", p.company, "text", " maxlength=\"120\"") +
      `</div>` +
      field("tags", "Tags", (p.tags || []).join(", "), "text", " placeholder=\"family\"") +
      `<label class="ext-field ext-inline-field"><span>Get in touch every</span><input type="number" name="stay_in_touch_days" value="${escape(p.stay_in_touch_days ?? "")}" min="1" max="365" step="1" aria-label="Days between getting in touch"><span>days</span></label>` +
    `</section>` +
    `<section class="ext-form-section"><h2>Contact</h2>` +
      `<div class="ext-row">` +
        field("email", "Email", p.email, "email", " maxlength=\"200\"") +
        field("phone", "Phone", p.phone, "tel", " maxlength=\"60\"") +
      `</div>` +
      `<label class="ext-field"><span>Address</span><textarea name="address" rows="2" maxlength="500">${escape(p.address || "")}</textarea></label>` +
    `</section>` +
    `<section class="ext-form-section"><h2>People they know</h2>` +
      (others.length
        ? rels.map((r, i) =>
          `<div class="ext-repeat"><select name="rel_person[]" aria-label="Person">${personOptions(r.person_id)}</select>` +
          `<input type="text" name="rel_kind[]" value="${escape(r.kind)}" placeholder="sister" maxlength="40" aria-label="Who they are to ${escape(p.name || "this person")}">${remove("rel_remove", i, "this person")}</div>`).join("") +
          `<div><button class="btn small" name="op" value="rel_add">Add someone they know</button></div>`
        : `<p class="muted">Add more people to link them here.</p>`) +
    `</section>` +
    `<section class="ext-form-section"><h2>Other dates</h2>` +
      dates.map((d, i) =>
        `<div class="ext-repeat"><input type="text" name="date_label[]" value="${escape(d.label)}" placeholder="Anniversary" maxlength="60" aria-label="What the date is">` +
        `${dateInputs("date", d.date, escape(d.label || "Date"))}${remove("date_remove", i, "this date")}</div>`).join("") +
      `<div><button class="btn small" name="op" value="date_add">Add a date</button></div>` +
    `</section>` +
    `<section class="ext-form-section"><h2>Notes</h2>` +
      `<label class="ext-field"><span class="sr-only">Notes</span><textarea name="notes" rows="6" maxlength="20000">${escape(p.notes || "")}</textarea></label>` +
    `</section>` +
    `<div class="form-actions"><button class="btn-primary" name="op" value="save">Save</button><button type="button" class="btn" data-go="${cancel}">Cancel</button></div>` +
  `</form>`;
}

function deletePage(record) {
  return `<button type="button" class="ext-back" data-go="${escape(record.id)}">${escape(record.data.name)}</button>` +
    `<header><h1>Delete ${escape(record.data.name)}?</h1></header>` +
    `<p>Their details and their log are removed from every device. Log entries that mention other people stay with them.</p>` +
    `<div class="form-actions"><button class="btn-danger" data-action="delete">Delete ${escape(record.data.name)}</button><button class="btn" data-go="${escape(record.id)}">Keep them</button></div>`;
}

// The form as typed, blank rows included, for redrawing it.
function formToDraft(f) {
  const text = (v) => String(v || "").trim() || null;
  const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
  const relKinds = list(f.rel_kind);
  const labels = list(f.date_label);
  const months = list(f.date_month);
  const days = list(f.date_day);
  const years = list(f.date_year);
  const every = parseInt(f.stay_in_touch_days, 10);
  return {
    // The app strips a field called "name", since it would shadow form.name.
    name: text(f.full_name) || "",
    nickname: text(f.nickname), pronouns: text(f.pronouns),
    birthday: dateFrom(list(f.birthday_month)[0], list(f.birthday_day)[0], list(f.birthday_year)[0]) || null,
    job: text(f.job), company: text(f.company), email: text(f.email), phone: text(f.phone), address: text(f.address),
    how_met: text(f.how_met), notes: text(f.notes),
    tags: String(f.tags || "").split(",").map((t) => t.trim()).filter(Boolean),
    stay_in_touch_days: every >= 1 ? Math.min(every, 365) : null,
    relationships: list(f.rel_person).map((id, i) => ({ person_id: String(id || ""), kind: String(relKinds[i] || "").trim() })),
    dates: labels.map((label, i) => ({ label: String(label || "").trim(), date: dateFrom(months[i], days[i], years[i]) }))
  };
}

function draftToPerson(d) {
  return {
    ...d,
    relationships: d.relationships.filter((r) => r.person_id).map((r) => ({ person_id: r.person_id, kind: r.kind || "knows" })),
    dates: d.dates.filter((x) => x.label && x.date)
  };
}

const withoutNulls = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));

aquamarine.views.register({
  id: "people",
  name: "People",
  icon: "users",
  async render({ path }) {
    const [id, sub] = path.split("/");
    const editing = id === "new" || sub === "edit";
    if (!editing) drafts.clear();
    try {
      if (!id) {
        const [everyone, interactions] = await Promise.all([aquamarine.records.list(PEOPLE), aquamarine.records.list(INTERACTIONS)]);
        const people = search ? await aquamarine.records.list(PEOPLE, { query: search }) : everyone;
        return listPage(people.slice().sort((a, b) => a.data.name.localeCompare(b.data.name)), everyone, interactions);
      }
      const everyone = await aquamarine.records.list(PEOPLE);
      if (id === "new") return editPage(null, everyone, drafts.get(path));
      const record = await aquamarine.records.get(PEOPLE, id);
      if (sub === "edit") return editPage(record, everyone, drafts.get(path));
      if (sub === "delete") return deletePage(record);
      const interactions = await aquamarine.records.list(INTERACTIONS, { filter: { person_ids: [id] } });
      const shown = notice ? `<p class="ext-notice" role="status">${escape(notice)}</p>` : "";
      notice = "";
      return shown + personPage(record, everyone, interactions);
    } finally {
      problem = "";
    }
  },
  async action(name, data, { path }) {
    const [id] = path.split("/");
    if (name === "search") { search = String(data.query ?? data.value ?? "").trim(); return; }
    if (name === "save") {
      const draft = formToDraft(data);
      const [op, index] = String(data.op || "save").split(":");
      const at = Number(index);
      if (op === "rel_add") draft.relationships.push({ person_id: "", kind: "" });
      if (op === "rel_remove") draft.relationships.splice(at, 1);
      if (op === "date_add") draft.dates.push({ label: "", date: "" });
      if (op === "date_remove") draft.dates.splice(at, 1);
      if (op !== "save") { drafts.set(path, draft); return; }
      if (!draft.name) { drafts.set(path, draft); problem = "Give them a name."; return; }
      drafts.delete(path);
      const person = draftToPerson(draft);
      if (id === "new") return { go: (await aquamarine.records.create(PEOPLE, withoutNulls(person))).id };
      await aquamarine.records.update(PEOPLE, id, person);
      return { go: id };
    }
    if (name === "delete") {
      for (const entry of await aquamarine.records.list(INTERACTIONS, { filter: { person_ids: [id] } })) {
        const rest = entry.data.person_ids.filter((p) => p !== id);
        await (rest.length ? aquamarine.records.update(INTERACTIONS, entry.id, { person_ids: rest }) : aquamarine.records.delete(INTERACTIONS, entry.id));
      }
      await aquamarine.records.delete(PEOPLE, id);
      return { go: "" };
    }
    if (name === "log") {
      const entry = { person_ids: [id], kind: KINDS[data.kind] ? data.kind : "talked", date: /^\d{4}-\d{2}-\d{2}$/.test(String(data.date)) ? String(data.date) : iso(today()) };
      if (String(data.summary || "").trim()) entry.summary = String(data.summary).trim();
      await aquamarine.records.create(INTERACTIONS, entry);
      return;
    }
    if (name === "forget") { await aquamarine.records.delete(INTERACTIONS, String(data.value)); return; }
    if (name === "remind") {
      const person = (await aquamarine.records.get(PEOPLE, id)).data;
      const d = datesOf(person)[Number(data.value)];
      const next = d && nextOccurrence(d.date);
      if (!next) return;
      const title = d.label === "Birthday" ? `${person.name}'s birthday` : `${person.name}: ${d.label}`;
      await aquamarine.tasks.create({ title, due_on: iso(next.date), ...(next.years ? { notes: `Turns ${next.years}` } : {}) });
      notice = `Added the task “${title}” for ${dateText(iso(next.date), false)}.`;
    }
  }
});
