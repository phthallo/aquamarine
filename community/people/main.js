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

let search = "";
// Shown once, on the next render after "Remind me".
let notice = "";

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

function dateText(value) {
  const m = DATE.exec(value || "");
  if (!m) return escape(value);
  const date = new Date(2000, Number(m[2]) - 1, Number(m[3]));
  const day = date.toLocaleDateString(undefined, { month: "long", day: "numeric" });
  return m[1] ? `${day}, ${m[1]}` : day;
}

function whenText(days) {
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  return `in ${days} days`;
}

function ago(isoDate) {
  const days = Math.round((today() - new Date(`${isoDate}T00:00:00`)) / DAY);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 60) return `${days} days ago`;
  return `${Math.round(days / 30)} months ago`;
}

function displayName(p) {
  return p.nickname ? `${p.name} (${p.nickname})` : p.name;
}

// Birthdays and other dates coming up for everyone, soonest first.
function upcoming(people) {
  const out = [];
  for (const person of people) {
    const dates = [...(person.data.birthday ? [{ label: "Birthday", date: person.data.birthday }] : []), ...(person.data.dates || [])];
    for (const d of dates) {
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

function listPage(people, everyone, interactions) {
  const last = lastContact(interactions);
  const soon = search ? [] : upcoming(everyone);
  const due = search ? [] : everyone.filter((p) => {
    if (!p.data.stay_in_touch_days) return false;
    const seen = last.get(p.id);
    return !seen || (today() - new Date(`${seen}T00:00:00`)) / DAY >= p.data.stay_in_touch_days;
  });
  const row = (p, extra = "") => `<li><button type="button" data-go="${escape(p.id)}"><strong>${escape(displayName(p.data))}</strong>${extra ? `<span class="muted">${extra}</span>` : ""}</button></li>`;
  const soonHtml = soon.length
    ? `<section class="section"><h2>Coming up</h2><ul class="ext-rows">${soon.map((s) => row(s.person, `${escape(s.label)}${s.years ? ` (${s.years})` : ""} ${whenText(s.days)}`)).join("")}</ul></section>`
    : "";
  const dueHtml = due.length
    ? `<section class="section"><h2>Get in touch</h2><ul class="ext-rows">${due.map((p) => row(p, last.get(p.id) ? `last ${ago(last.get(p.id))}` : "no contact logged")).join("")}</ul></section>`
    : "";
  const meta = (p) => [p.data.job && p.data.company ? `${p.data.job} at ${p.data.company}` : p.data.job || p.data.company, (p.data.tags || []).join(", ")].filter(Boolean).map(escape).join(" · ");
  const all = people.length
    ? `<section class="section"><h2>${search ? "Matches" : "Everyone"} <span class="count">${people.length}</span></h2><ul class="ext-rows">${people.map((p) => row(p, meta(p))).join("")}</ul></section>`
    : search
      ? `<p class="empty">No one matches “${escape(search)}”.</p>`
      : `<p class="empty">No one here yet. Add someone to keep their birthday, how you met and when you last talked.</p>`;
  return `<header><h1>People</h1><div class="actions"><button class="btn small" data-go="new">Add person</button></div></header>` +
    (everyone.length ? `<form class="ext-search" data-action="search" role="search"><input type="search" name="query" value="${escape(search)}" placeholder="Search people" aria-label="Search people"><button class="btn">Search</button></form>` : "") +
    soonHtml + dueHtml + all;
}

function personPage(record, everyone, interactions) {
  const p = record.data;
  const byId = new Map(everyone.map((e) => [e.id, e]));
  const facts = [
    ["Pronouns", p.pronouns], ["Job", [p.job, p.company].filter(Boolean).join(" at ")], ["Email", p.email], ["Phone", p.phone], ["Address", p.address],
    ["Birthday", p.birthday ? `${dateText(p.birthday)}${nextOccurrence(p.birthday)?.years ? `, turns ${nextOccurrence(p.birthday).years} ${whenText(nextOccurrence(p.birthday).days)}` : ""}` : ""],
    ["How you met", p.how_met], ["Stay in touch", p.stay_in_touch_days ? `every ${p.stay_in_touch_days} days` : ""]
  ].filter(([, v]) => v);
  const factHtml = facts.length ? `<dl class="ext-facts-list">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${k === "Birthday" ? v : escape(v)}</dd>`).join("")}</dl>` : "";
  const rels = (p.relationships || []).map((r) => {
    const other = byId.get(r.person_id);
    return `<li>${other ? `<button type="button" class="ext-link" data-go="${escape(other.id)}">${escape(displayName(other.data))}</button>` : `<span class="muted">Someone removed</span>`} <span class="muted">${escape(r.kind)}</span></li>`;
  }).join("");
  const dates = [...(p.birthday ? [{ label: "Birthday", date: p.birthday }] : []), ...(p.dates || [])];
  const dateHtml = dates.length
    ? `<section class="section"><h2>Dates</h2><ul class="ext-rows static">${dates.map((d, i) => {
      const next = nextOccurrence(d.date);
      return `<li><span><strong>${escape(d.label)}</strong><span class="muted">${dateText(d.date)}${next ? `, ${whenText(next.days)}` : ""}</span></span>` +
        (next ? `<button type="button" class="btn" data-action="remind" data-value="${i}">Remind me</button>` : "") + `</li>`;
    }).join("")}</ul></section>`
    : "";
  const log = interactions
    .slice().sort((a, b) => String(b.data.date || "").localeCompare(String(a.data.date || "")))
    .map((i) => {
      const others = (i.data.person_ids || []).filter((id) => id !== record.id).map((id) => byId.get(id)).filter(Boolean);
      return `<li><span class="muted">${escape(KINDS[i.data.kind] || "Note")} · ${i.data.date ? escape(ago(i.data.date)) : "undated"}${others.length ? ` · with ${others.map((o) => escape(o.data.name)).join(", ")}` : ""}</span>` +
        `${i.data.summary ? `<p>${escape(i.data.summary)}</p>` : ""}<button type="button" class="ext-link danger" data-action="forget" data-value="${escape(i.id)}" aria-label="Delete this entry">Delete</button></li>`;
    }).join("");
  const kindOptions = Object.entries(KINDS).map(([k, label]) => `<option value="${k}">${label}</option>`).join("");
  return `<header><h1>${escape(displayName(p))}</h1><div class="actions"><button class="btn small" data-go="${escape(record.id)}/edit">Edit</button></div></header>` +
    ((p.tags || []).length ? `<ul class="ext-chips">${p.tags.map((t) => `<li>${escape(t)}</li>`).join("")}</ul>` : "") +
    factHtml +
    (rels ? `<section class="section"><h2>People they know</h2><ul class="ext-list">${rels}</ul></section>` : "") +
    dateHtml +
    (p.notes ? `<section class="section"><h2>Notes</h2><p class="ext-pre">${escape(p.notes)}</p></section>` : "") +
    `<section class="section"><h2>Log</h2>` +
      `<form class="ext-form ext-log" data-action="log">` +
        `<div class="ext-row"><label class="ext-field"><span>What</span><select name="kind">${kindOptions}</select></label>` +
        `<label class="ext-field"><span>When</span><input type="date" name="date" value="${iso(today())}" required></label></div>` +
        `<label class="ext-field"><span>Summary</span><textarea name="summary" rows="2" maxlength="5000" placeholder="What you talked about"></textarea></label>` +
        `<div class="form-actions"><button class="btn-primary">Add to log</button></div>` +
      `</form>` +
      (log ? `<ul class="ext-log-list">${log}</ul>` : `<p class="empty">Nothing logged yet.</p>`) +
    `</section>` +
    `<p class="ext-foot"><button type="button" class="ext-link" data-go="">Everyone</button><button type="button" class="ext-link danger" data-go="${escape(record.id)}/delete">Delete person</button></p>`;
}

function editPage(record, everyone) {
  const p = record ? record.data : {};
  const field = (name, label, value, type = "text", extra = "") =>
    `<label class="ext-field"><span>${label}</span><input type="${type}" name="${name}" value="${escape(value ?? "")}"${extra}></label>`;
  const others = everyone.filter((e) => !record || e.id !== record.id);
  const personOptions = (selected) => `<option value="">Nobody</option>` + others.map((o) => `<option value="${escape(o.id)}"${o.id === selected ? " selected" : ""}>${escape(o.data.name)}</option>`).join("");
  const rels = [...(p.relationships || []), { person_id: "", kind: "" }];
  const dates = [...(p.dates || []), { label: "", date: "" }];
  return `<header><h1>${record ? `Edit ${escape(p.name)}` : "Add person"}</h1></header>` +
    `<form class="ext-form" data-action="save">` +
      `<div class="ext-row">` +
        field("full_name", "Name", p.name, "text", " required maxlength=\"120\"") +
        field("nickname", "Nickname", p.nickname, "text", " maxlength=\"60\"") +
        field("pronouns", "Pronouns", p.pronouns, "text", " maxlength=\"40\"") +
      `</div>` +
      field("birthday", "Birthday", p.birthday, "text", ` placeholder="1990-04-12, or --04-12 without the year" pattern="(\\d{4}-|--)\\d{2}-\\d{2}"`) +
      `<div class="ext-row">` +
        field("job", "Job", p.job, "text", " maxlength=\"120\"") +
        field("company", "Company", p.company, "text", " maxlength=\"120\"") +
      `</div>` +
      `<div class="ext-row">` +
        field("email", "Email", p.email, "email", " maxlength=\"200\"") +
        field("phone", "Phone", p.phone, "tel", " maxlength=\"60\"") +
      `</div>` +
      field("address", "Address", p.address, "text", " maxlength=\"500\"") +
      field("tags", "Tags", (p.tags || []).join(", "), "text", " placeholder=\"family, climbing\"") +
      `<label class="ext-field"><span>How you met</span><textarea name="how_met" rows="2" maxlength="2000">${escape(p.how_met || "")}</textarea></label>` +
      field("stay_in_touch_days", "Remind me to get in touch after this many days", p.stay_in_touch_days, "number", " min=\"1\" max=\"365\" step=\"1\"") +
      `<fieldset class="ext-fieldset"><legend>People they know</legend>${others.length ? rels.map((r) =>
        `<div class="ext-row"><label class="ext-field"><span>Person</span><select name="rel_person[]">${personOptions(r.person_id)}</select></label>` +
        `<label class="ext-field"><span>Is their</span><input type="text" name="rel_kind[]" value="${escape(r.kind)}" placeholder="sister, coworker" maxlength="40"></label></div>`).join("")
        : `<p class="muted">Add more people to link them here.</p>`}</fieldset>` +
      `<fieldset class="ext-fieldset"><legend>Other dates</legend>${dates.map((d) =>
        `<div class="ext-row"><label class="ext-field"><span>What</span><input type="text" name="date_label[]" value="${escape(d.label)}" placeholder="Anniversary" maxlength="60"></label>` +
        `<label class="ext-field"><span>Date</span><input type="text" name="date_value[]" value="${escape(d.date)}" placeholder="2019-06-01 or --06-01" pattern="(\\d{4}-|--)\\d{2}-\\d{2}"></label></div>`).join("")}</fieldset>` +
      `<label class="ext-field"><span>Notes</span><textarea name="notes" rows="6" maxlength="20000">${escape(p.notes || "")}</textarea></label>` +
      `<div class="form-actions"><button class="btn-primary">Save</button><button type="button" class="btn" data-go="${record ? escape(record.id) : ""}">Cancel</button></div>` +
    `</form>`;
}

function deletePage(record) {
  return `<header><h1>Delete ${escape(record.data.name)}?</h1></header>` +
    `<p>Their details and their log are removed from every device. Log entries that mention other people stay with them.</p>` +
    `<div class="form-actions"><button class="btn-danger" data-action="delete">Delete person</button><button class="btn" data-go="${escape(record.id)}">Keep them</button></div>`;
}

function formToPerson(f) {
  const text = (v) => String(v || "").trim() || null;
  const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
  const relPeople = list(f.rel_person);
  const relKinds = list(f.rel_kind);
  const labels = list(f.date_label);
  const values = list(f.date_value);
  const days = parseInt(f.stay_in_touch_days, 10);
  return {
    // The app strips a field called "name", since it would shadow form.name.
    name: text(f.full_name) || "",
    nickname: text(f.nickname), pronouns: text(f.pronouns), birthday: text(f.birthday),
    job: text(f.job), company: text(f.company), email: text(f.email), phone: text(f.phone), address: text(f.address),
    how_met: text(f.how_met), notes: text(f.notes),
    tags: String(f.tags || "").split(",").map((t) => t.trim()).filter(Boolean),
    stay_in_touch_days: days >= 1 ? Math.min(days, 365) : null,
    relationships: relPeople.map((id, i) => ({ person_id: id, kind: String(relKinds[i] || "").trim() || "knows" })).filter((r) => r.person_id),
    dates: labels.map((label, i) => ({ label: String(label).trim(), date: String(values[i] || "").trim() })).filter((d) => d.label && d.date)
  };
}

const withoutNulls = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));

aquamarine.views.register({
  id: "people",
  name: "People",
  icon: "users",
  async render({ path }) {
    const [id, sub] = path.split("/");
    if (!id) {
      const [everyone, interactions] = await Promise.all([aquamarine.records.list(PEOPLE), aquamarine.records.list(INTERACTIONS)]);
      const people = search ? await aquamarine.records.list(PEOPLE, { query: search }) : everyone;
      return listPage(people.slice().sort((a, b) => a.data.name.localeCompare(b.data.name)), everyone, interactions);
    }
    const everyone = await aquamarine.records.list(PEOPLE);
    if (id === "new") return editPage(null, everyone);
    const record = await aquamarine.records.get(PEOPLE, id);
    if (sub === "edit") return editPage(record, everyone);
    if (sub === "delete") return deletePage(record);
    const interactions = await aquamarine.records.list(INTERACTIONS, { filter: { person_ids: [id] } });
    const shown = notice ? `<p class="ext-notice" role="status">${escape(notice)}</p>` : "";
    notice = "";
    return shown + personPage(record, everyone, interactions);
  },
  async action(name, data, { path }) {
    const [id] = path.split("/");
    if (name === "search") { search = String(data.query || "").trim(); return; }
    if (name === "save") {
      const person = formToPerson(data);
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
      const entry = { person_ids: [id], kind: KINDS[data.kind] ? data.kind : "talked", date: String(data.date || iso(today())) };
      if (String(data.summary || "").trim()) entry.summary = String(data.summary).trim();
      await aquamarine.records.create(INTERACTIONS, entry);
      return;
    }
    if (name === "forget") { await aquamarine.records.delete(INTERACTIONS, String(data.value)); return; }
    if (name === "remind") {
      const person = (await aquamarine.records.get(PEOPLE, id)).data;
      const dates = [...(person.birthday ? [{ label: "Birthday", date: person.birthday }] : []), ...(person.dates || [])];
      const d = dates[Number(data.value)];
      const next = d && nextOccurrence(d.date);
      if (!next) return;
      const title = d.label === "Birthday" ? `${person.name}'s birthday` : `${person.name}: ${d.label}`;
      await aquamarine.tasks.create({ title, due_on: iso(next.date), ...(next.years ? { notes: `Turns ${next.years}` } : {}) });
      notice = `Added the task “${title}” for ${dateText(iso(next.date).replace(/^\d{4}/, "--"))}.`;
    }
  }
});
