// Organisations and places: who and where, how to reach them, the people
// there and everything that mentions them.
// Paths: "" (the list), "new", "<id>" and "<id>/edit".
const ENTITIES = "entities";
const PAGE = 500;
const MAX_OTHER_NAMES = 20;
const KINDS = { organisation: "Organisation", place: "Place" };

const { html } = aquamarine.ui;

// Field errors of the last save of a form, by path; shown once.
const problems = new Map();
// What a form holds before it is saved, by path: choosing a kind redraws the
// form, and so does a save with errors.
const drafts = new Map();

const list = aquamarine.ui.list({
  id: "entities",
  placeholder: "Search organisations and places",
  text: ({ data: d }) => [d.name, ...(d.other_names || []), KINDS[d.kind], d.category, d.address, d.phone, siteOf(d), d.email, d.notes],
  pageSize: 50,
  sorts: [
    { id: "name", label: "Name", key: (r) => r.data.name.toLowerCase() },
    { id: "added", label: "Recently added", key: (r) => r.created_at, desc: true }
  ],
  filters: [{ id: "kind", label: "Kind", options: [{ value: "organisation", label: "Organisations" }, { value: "place", label: "Places" }], match: (r, v) => r.data.kind === v }]
});

async function listAll() {
  const out = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await aquamarine.records.list(ENTITIES, { limit: PAGE, offset });
    out.push(...page);
    if (page.length < PAGE) return out;
  }
}

async function getOrNull(id) {
  return aquamarine.records.get(ENTITIES, id).catch((e) => {
    if (e.message === "not found") return null;
    throw e;
  });
}

// Views --------------------------------------------------------------------

// What a record is, in its own words when it has a category.
const sortOf = (d) => (d.category ? `${d.category[0].toUpperCase()}${d.category.slice(1)}` : KINDS[d.kind]);
const siteOf = (d) => (d.website || "").replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");

function row(r, size) {
  const d = r.data;
  const reach = d.address || d.phone || siteOf(d) || d.email;
  // Beside the name only where a long address leaves the name its room.
  const under = size !== "full";
  const line = (under && reach) || sortOf(d);
  const menu = aquamarine.ui.rowMenu([
    { label: "Edit", go: `${r.id}/edit` },
    { label: `Delete ${d.kind}`, action: "delete", value: r.id, danger: true }
  ]);
  return html`<li data-record="${ENTITIES}/${r.id}"><button type="button" class="ext-item" data-go="${r.id}"><span class="ext-lead" data-icon="${d.kind === "place" ? "map-pin" : "briefcase"}" title="${KINDS[d.kind]}"></span><span class="ext-item-text"><strong>${d.name}</strong>${line !== KINDS[d.kind] && html`<span class="sr-only">${KINDS[d.kind]}</span>`}<span class="muted ext-clamp">${line}</span></span>${!under && reach && html`<span class="ext-aside">${reach}</span>`}</button>${menu}</li>`;
}

async function listPage(size) {
  const all = await listAll();
  const actions = aquamarine.ui.overflowMenu([{ label: "New organisation or place", icon: "plus", go: "new", key: "n", primary: true }]);
  if (!all.length) return html`<header><h1>Organisations and places</h1><div class="actions">${actions}</div></header>${aquamarine.ui.empty("No organisations or places yet")}`;
  const { items, toolbar, more } = list.apply(all);
  return html`<header><h1>Organisations and places</h1><div class="actions">${actions}</div></header>` +
    toolbar +
    (items.length ? html`<ul class="ext-rows">${items.map((r) => row(r, size))}</ul>${more}` : aquamarine.ui.empty("Nothing matches", { label: "Clear", action: list.clearAction }));
}

function detailPage(r) {
  const d = r.data;
  const fact = (label, value) => (value ? html`<dt>${label}</dt><dd>${value}</dd>` : "");
  const link = (text, address) => html`<button type="button" class="ext-link" data-url="${address}">${text}</button>`;
  const people = (d.people || []).map((ref) => aquamarine.ui.recordLink(ref)).join(", ");
  const facts = fact("Other names", (d.other_names || []).join(", ")) +
    fact("Website", d.website ? link(siteOf(d), d.website) : "") +
    fact("Email", d.email ? link(d.email, `mailto:${d.email}`) : "") +
    fact("Phone", d.phone ? link(d.phone, `tel:${d.phone.replace(/[^\d+]/g, "")}`) : "") +
    fact("Address", d.address) +
    fact("Part of", d.part_of ? aquamarine.ui.raw(aquamarine.ui.recordLink(d.part_of)) : "") +
    fact("People", people ? aquamarine.ui.raw(people) : "");
  return aquamarine.ui.recordHeader({
    back: { label: "Organisations and places", go: "" },
    title: d.name,
    subtitle: sortOf(d),
    record: `${ENTITIES}/${r.id}`,
    actions: [
      { label: "Edit", icon: "pencil", go: `${r.id}/edit`, key: "e", primary: true },
      { label: `Delete ${d.kind === "place" ? "place" : "organisation"}`, action: "delete", value: r.id, danger: true }
    ]
  }) +
    html`<div class="ext-split ext-split-facts-first"><div class="ext-main">` +
    (d.notes ? aquamarine.ui.section("Notes", html`<p class="ext-lede">${d.notes}</p>`) : "") +
    aquamarine.ui.section("Linked from", aquamarine.ui.mentions(r.id, { empty: `Nothing links ${d.name} yet` })) +
    html`</div><aside class="ext-side" aria-label="Details">${facts && html`<dl class="ext-facts-list ext-facts-aligned">${aquamarine.ui.raw(facts)}</dl>`}${aquamarine.ui.part?.("facts", r.id)}</aside></div>`;
}

function form(r, path) {
  const draft = drafts.get(path);
  const d = draft || r?.data || { kind: "place" };
  const problem = problems.get(path) || {};
  problems.delete(path);
  const input = (name, label, attrs = "") => aquamarine.ui.field(label, html`<input name="f.${name}" value="${d[name] || ""}"${aquamarine.ui.raw(attrs)}>`, { error: problem[name] });
  const picker = (name, label, options) => html`<div class="ext-field${problem[name] ? " invalid" : ""}"><span>${label}</span>${aquamarine.ui.recordPicker(`f.${name}`, [d[name] ?? []].flat(), options)}${problem[name] ? html`<small class="ext-field-error" role="alert">${problem[name]}</small>` : ""}</div>`;
  const names = d.other_names || [];
  const hadNames = html`<input type="hidden" name="had_names" value="${draft ? draft.had_names : JSON.stringify(names)}">`;
  const nameRows = names.map((name, i) => aquamarine.ui.repeatRow(html`<input type="text" name="f.other_names[]" value="${name}" maxlength="120" aria-label="Other name"><button class="btn-quiet small ext-icon-btn" name="op" value="name_remove:${i}" aria-label="Remove this name" title="Remove this name"><span class="ext-icon" data-icon="x"></span></button>`));
  const addName = names.length < MAX_OTHER_NAMES && html`<div><button class="btn small" name="op" value="name_add"><span class="ext-icon" data-icon="plus"></span>Add a name</button></div>`;
  const kinds = Object.entries(KINDS).reverse().map(([value, label]) => html`<option value="${value}"${aquamarine.ui.raw(value === d.kind ? " selected" : "")}>${label}</option>`);
  return aquamarine.ui.formPage({
    back: r ? { label: r.data.name, go: r.id } : { label: "Organisations and places", go: "" },
    title: `${r ? "Edit" : "New"} ${d.kind}`,
    action: "save",
    ready: !!draft,
    fields: [
      { html: input("name", "Name", ' required maxlength="120" autofocus') },
      { html: html`<div class="ext-field" role="group" aria-labelledby="other-names-label"><span id="other-names-label">Other names</span>${hadNames}${nameRows}${addName}</div>` },
      { html: aquamarine.ui.fieldRow(aquamarine.ui.field("Kind", html`<select name="f.kind" data-refresh="kind">${kinds}</select>`), input("category", "Category", ' maxlength="60" placeholder="café"')) },
      { html: input("address", "Address", ' maxlength="500"') },
      { html: input("website", "Website", ' inputmode="url" maxlength="2000" placeholder="example.com"') },
      { html: aquamarine.ui.fieldRow(input("email", "Email", ' type="email" maxlength="254"'), input("phone", "Phone", ' type="tel" maxlength="40"')) },
      { html: picker("part_of", "Part of", { placeholder: "Add an organisation", kinds: ["entities/entities"] }) },
      { html: picker("people", "People", { placeholder: "Add a person", kinds: ["people/people"] }) },
      { html: aquamarine.ui.field("Notes", html`<textarea name="f.notes" rows="4" maxlength="5000">${d.notes || ""}</textarea>`) }
    ]
  });
}

async function render({ path, size }) {
  const [first, second] = (path || "").split("/");
  if (first !== "new" && second !== "edit") drafts.clear();
  if (!first) return listPage(size);
  if (first === "new") return form(null, path);
  const r = await getOrNull(first);
  if (!r) return html`${aquamarine.ui.back({ label: "Organisations and places", go: "" })}${aquamarine.ui.empty("This was deleted")}`;
  if (second === "edit") return form(r, path);
  return detailPage(r);
}

// Actions ------------------------------------------------------------------

// A record picker posts its refs joined with commas.
const refs = (value) => String(value ?? "").split(",").map((v) => v.trim()).filter(Boolean);
const ENTITY_REF = /^entities\/[\w-]{1,64}$/;
const PERSON_REF = /^people\/[\w-]{1,64}$/;

const kindOf = (form) => (form["f.kind"] === "place" ? "place" : "organisation");

const namesOf = (form) => [form["f.other_names"] ?? []].flat().map(String);

// Without empty names, repeats and the record's own name.
function otherNames(names, own) {
  const key = (name) => name.normalize("NFKC").toLowerCase();
  const seen = new Set(["", key(own)]);
  return names.map((name) => name.trim().replace(/\s+/g, " ")).filter((name) => !seen.has(key(name)) && seen.add(key(name)));
}

// The form as typed, for its next draw.
const typed = (form) => ({
  ...Object.fromEntries(["name", "category", "address", "website", "email", "phone", "notes"].map((k) => [k, String(form[`f.${k}`] ?? "")])),
  kind: kindOf(form),
  other_names: namesOf(form),
  had_names: String(form.had_names ?? ""),
  part_of: refs(form["f.part_of"]),
  people: refs(form["f.people"])
});

function read(form) {
  const text = (k, max) => String(form[`f.${k}`] ?? "").trim().slice(0, max);
  let website = text("website", 2000);
  if (website && !/^https?:\/\//i.test(website)) website = `https://${website}`;
  const data = {
    name: text("name", 120),
    kind: kindOf(form),
    category: text("category", 60) || null,
    address: text("address", 500) || null,
    website: website || null,
    email: text("email", 254) || null,
    phone: text("phone", 40) || null,
    part_of: refs(form["f.part_of"])[0] ?? null,
    people: refs(form["f.people"]).slice(0, 50),
    notes: String(form["f.notes"] ?? "").trim().slice(0, 5000) || null
  };
  // Saved whole, so names not changed here would undo what another device
  // saved since.
  if (JSON.stringify(namesOf(form)) !== form.had_names) {
    const names = otherNames(namesOf(form), data.name);
    data.other_names = names.length ? names : null;
  }
  if (!data.people.length) data.people = null;
  const errors = {};
  if (!data.name) errors.name = "Give it a name.";
  if (data.email && !/^[^@\s]+@[^@\s]+$/.test(data.email)) errors.email = "Write an email address such as name@example.com.";
  // An app older than the picker's `kinds` offers every record.
  if (!refs(form["f.part_of"]).every((ref) => ENTITY_REF.test(ref))) errors.part_of = "Only an organisation or a place can be chosen here.";
  if (!refs(form["f.people"]).every((ref) => PERSON_REF.test(ref))) errors.people = "Only people can be chosen here.";
  return { data, errors };
}

async function action(name, form, { path }) {
  const [first] = (path || "").split("/");
  if (name === "save") {
    const draft = typed(form);
    drafts.set(path, draft);
    const [op, at] = String(form.op ?? "").split(":");
    if (op === "name_add" && draft.other_names.length < MAX_OTHER_NAMES) draft.other_names.push("");
    if (op === "name_remove") draft.other_names.splice(Number(at), 1);
    if (["kind", "name_add", "name_remove"].includes(op)) return null;
    const { data, errors } = read(form);
    if (first !== "new" && data.part_of === `${ENTITIES}/${first}`) data.part_of = null;
    if (Object.keys(errors).length) {
      problems.set(path, errors);
      return { go: path };
    }
    if (first === "new") {
      const made = await aquamarine.records.create(ENTITIES, Object.fromEntries(Object.entries(data).filter(([, v]) => v != null)));
      drafts.delete(path);
      return { go: made.id, toast: `Added ${data.name}` };
    }
    await aquamarine.records.update(ENTITIES, first, data);
    drafts.delete(path);
    return { go: first, toast: "Saved" };
  }
  if (name === "delete") {
    const r = await aquamarine.records.get(ENTITIES, form.value);
    await aquamarine.records.delete(ENTITIES, r.id);
    const undo = aquamarine.ui.undo(() => aquamarine.records.create(ENTITIES, r.data, { id: r.id, tags: r.tags || [] }));
    return { go: "", toast: { text: `Deleted ${r.data.name}`, undo } };
  }
  return null;
}

aquamarine.views.register({ id: "entities", name: "Orgs and places", icon: "map-pin", render, action });
