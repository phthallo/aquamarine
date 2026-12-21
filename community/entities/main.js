// Organisations and places: who and where, how to reach them, the people
// there and everything that mentions them.
// Paths: "" (the list), "new" (an organisation), "new-place", "<id>" and
// "<id>/edit".
const ENTITIES = "entities";
const PAGE = 500;
const KINDS = { organisation: "Organisation", place: "Place" };

const { html } = aquamarine.ui;

// Field errors of the last save of a form, by path; shown once.
const problems = new Map();

const list = aquamarine.ui.list({
  id: "entities",
  placeholder: "Search organisations and places",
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

function row(r) {
  const d = r.data;
  const second = [d.category, d.address].filter(Boolean).join(" · ");
  return html`<li data-record="${ENTITIES}/${r.id}"><button type="button" class="ext-item" data-go="${r.id}"><span class="ext-item-text"><strong>${d.name}</strong>${second && html`<span class="muted ext-clamp">${second}</span>`}</span><span class="ext-aside">${KINDS[d.kind]}</span></button></li>`;
}

async function listPage() {
  const all = await listAll();
  const actions = aquamarine.ui.overflowMenu([
    { label: "New place", icon: "plus", go: "new-place" },
    { label: "New organisation", icon: "plus", go: "new", key: "n", primary: true }
  ]);
  if (!all.length) return html`<header><h1>Organisations and places</h1><div class="actions">${actions}</div></header>${aquamarine.ui.empty("No organisations or places yet")}`;
  const { items, active, toolbar, more } = list.apply(all);
  return html`<header><h1>Organisations and places</h1><div class="actions">${actions}</div></header>` +
    toolbar +
    (items.length ? html`<ul class="ext-rows">${items.map(row)}</ul>${more}` : aquamarine.ui.empty("Nothing matches", active ? { label: "Clear", action: list.clearAction } : {}));
}

function detailPage(r) {
  const d = r.data;
  const fact = (label, value) => (value ? html`<dt>${label}</dt><dd>${value}</dd>` : "");
  const link = (text, address) => html`<button type="button" class="ext-link" data-url="${address}">${text}</button>`;
  const people = (d.people || []).map((ref) => aquamarine.ui.recordLink(ref)).join(", ");
  return aquamarine.ui.recordHeader({
    back: { label: "Organisations and places", go: "" },
    title: d.name,
    subtitle: [KINDS[d.kind], d.category].filter(Boolean).join(" · "),
    record: `${ENTITIES}/${r.id}`,
    actions: [
      { label: "Edit", icon: "pencil", go: `${r.id}/edit`, key: "e", primary: true },
      { label: `Delete ${d.kind === "place" ? "place" : "organisation"}`, action: "delete", value: r.id, danger: true }
    ]
  }) +
    html`<dl class="ext-facts-list ext-facts-aligned">` +
    fact("Website", d.website ? link(d.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""), d.website) : "") +
    fact("Email", d.email ? link(d.email, `mailto:${d.email}`) : "") +
    fact("Phone", d.phone ? link(d.phone, `tel:${d.phone.replace(/[^\d+]/g, "")}`) : "") +
    fact("Address", d.address) +
    fact("Part of", d.part_of ? aquamarine.ui.raw(aquamarine.ui.recordLink(d.part_of)) : "") +
    fact("People", people ? aquamarine.ui.raw(people) : "") +
    html`</dl>` +
    (d.notes ? aquamarine.ui.section("Notes", html`<p class="ext-lede">${d.notes}</p>`) : "") +
    aquamarine.ui.section("Linked from", aquamarine.ui.mentions(r.id, { empty: `Nothing links ${d.name} yet` }));
}

function form(r, path, kind) {
  const d = r?.data || { kind };
  const problem = problems.get(path) || {};
  problems.delete(path);
  const input = (name, label, attrs = "") => aquamarine.ui.field(label, html`<input name="f.${name}" value="${d[name] || ""}"${aquamarine.ui.raw(attrs)}>`, { error: problem[name] });
  const place = d.kind === "place";
  return aquamarine.ui.formPage({
    back: r ? { label: d.name, go: r.id } : { label: "Organisations and places", go: "" },
    title: r ? `Edit ${place ? "place" : "organisation"}` : place ? "New place" : "New organisation",
    action: "save",
    fields: [
      { html: html`<input type="hidden" name="f.kind" value="${d.kind}">` },
      { html: input("name", "Name", ' required maxlength="120" autofocus') },
      { html: input("category", "Category", ` maxlength="60" placeholder="${place ? "café, venue, park" : "company, school, club"}"`) },
      { html: input("address", "Address", ' maxlength="500"') },
      { html: input("website", "Website", ' inputmode="url" maxlength="2000" placeholder="example.com"') },
      { html: input("email", "Email", ' type="email" maxlength="254"') },
      { html: input("phone", "Phone", ' type="tel" maxlength="40"') },
      { html: html`<div class="ext-field"><span>Part of</span>${aquamarine.ui.recordPicker("f.part_of", d.part_of ? [d.part_of] : [], { placeholder: "Add an organisation" })}</div>` },
      { html: html`<div class="ext-field"><span>People</span>${aquamarine.ui.recordPicker("f.people", d.people || [], { placeholder: "Add a person" })}</div>` },
      { html: aquamarine.ui.field("Notes", html`<textarea name="f.notes" rows="4" maxlength="5000">${d.notes || ""}</textarea>`) }
    ]
  });
}

async function render({ path }) {
  const [first, second] = (path || "").split("/");
  if (!first) return listPage();
  if (first === "new") return form(null, path, "organisation");
  if (first === "new-place") return form(null, path, "place");
  const r = await getOrNull(first);
  if (!r) return html`${aquamarine.ui.back({ label: "Organisations and places", go: "" })}${aquamarine.ui.empty("This was deleted")}`;
  if (second === "edit") return form(r, path, r.data.kind);
  return detailPage(r);
}

// Actions ------------------------------------------------------------------

// A record picker posts its refs joined with commas.
const refs = (value, pattern) => String(value ?? "").split(",").map((v) => v.trim()).filter((v) => pattern.test(v));

function read(form) {
  const text = (k, max) => String(form[`f.${k}`] ?? "").trim().slice(0, max);
  let website = text("website", 2000);
  if (website && !/^https?:\/\//i.test(website)) website = `https://${website}`;
  const data = {
    name: text("name", 120),
    kind: form["f.kind"] === "place" ? "place" : "organisation",
    category: text("category", 60) || null,
    address: text("address", 500) || null,
    website: website || null,
    email: text("email", 254) || null,
    phone: text("phone", 40) || null,
    part_of: refs(form["f.part_of"], /^entities\/[\w-]{1,64}$/)[0] ?? null,
    people: refs(form["f.people"], /^people\/[\w-]{1,64}$/).slice(0, 50),
    notes: String(form["f.notes"] ?? "").trim().slice(0, 5000) || null
  };
  if (!data.people.length) data.people = null;
  const errors = {};
  if (!data.name) errors.name = "Give it a name.";
  if (data.email && !/^[^@\s]+@[^@\s]+$/.test(data.email)) errors.email = "Write an email address such as name@example.com.";
  return { data, errors };
}

async function action(name, form, { path }) {
  const [first] = (path || "").split("/");
  if (name === "save") {
    const { data, errors } = read(form);
    if (first !== "new" && first !== "new-place" && data.part_of === `${ENTITIES}/${first}`) data.part_of = null;
    if (Object.keys(errors).length) {
      problems.set(path, errors);
      return { go: path };
    }
    if (first === "new" || first === "new-place") {
      const made = await aquamarine.records.create(ENTITIES, Object.fromEntries(Object.entries(data).filter(([, v]) => v != null)));
      return { go: made.id, toast: `Added ${data.name}` };
    }
    await aquamarine.records.update(ENTITIES, first, data);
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

aquamarine.views.register({ id: "entities", name: "Orgs and places", icon: "box", render, action });
