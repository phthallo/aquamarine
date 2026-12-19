// References: works to cite, looked up by DOI, ISBN or address.
// Paths: "" (list), "new" (look up), "new/edit" (the form), "bibtex",
// "<id>", "<id>/edit" and "<id>/bibtex".
//
// What a lookup reads comes from the web through the server's web.read and
// is untrusted: it only fills a form the person saves, and every field is
// cut to the schema first.
const REFS = "refs";
const PAGE = 500;
const TYPES = { article: "Journal article", book: "Book", chapter: "Book chapter", web: "Web page", other: "Other" };
const BIBTEX_TYPES = { article: "article", book: "book", chapter: "incollection", web: "misc", other: "misc" };
const DOI = /\b(10\.\d{4,9}\/[^\s"<>]+)/;
const LIMITS = { title: 500, container: 300, publisher: 200, volume: 30, issue: 30, pages: 30, url: 2000 };

const { html } = aquamarine.ui;

// The lookup's result, waiting in the form until it is saved.
let draft = null;
let lookupProblem = null;
const problems = new Map();

const list = aquamarine.ui.list({
  id: "citations",
  placeholder: "Search references",
  pageSize: 50,
  sorts: [
    { id: "author", label: "Author", key: (r) => (r.data.label || r.data.title).toLowerCase() },
    { id: "year", label: "Newest", key: (r) => r.data.year, desc: true },
    { id: "added", label: "Recently added", key: (r) => r.created_at, desc: true }
  ],
  filters: [{ id: "type", label: "Type", options: Object.entries(TYPES).map(([value, label]) => ({ value, label })), match: (r, v) => (r.data.type || "other") === v }]
});

async function listAll() {
  const out = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await aquamarine.records.list(REFS, { limit: PAGE, offset });
    out.push(...page);
    if (page.length < PAGE) return out;
  }
}

const withoutNulls = (data) => Object.fromEntries(Object.entries(data).filter(([, v]) => v != null && !(Array.isArray(v) && !v.length)));

// Names, labels and keys -----------------------------------------------------------

function family(name) {
  const n = String(name || "").trim();
  if (n.includes(",")) return n.split(",")[0].trim();
  const parts = n.split(/\s+/);
  return parts[parts.length - 1] || "";
}

// "Watson 1953", "Watson and Crick 1953", "Smith et al. 2020".
function labelOf(d) {
  const names = (d.authors || []).map(family).filter(Boolean);
  const who = names.length === 0 ? "" : names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names[0]} et al.`;
  const shortTitle = d.title.length > 60 ? `${d.title.slice(0, 57)}…` : d.title;
  return [who || shortTitle, d.year].filter((x) => x != null && x !== "").join(" ").slice(0, 200);
}

const ascii = (text) => String(text || "").normalize("NFKD").replace(/[^A-Za-z0-9]/g, "").toLowerCase();
const STOP = new Set(["a", "an", "the", "on", "of", "in", "for", "and", "to"]);

function baseKey(d) {
  const word = (d.title.split(/\s+/).map(ascii).find((w) => w && !STOP.has(w)) || "").slice(0, 20);
  return `${ascii(family((d.authors || [])[0])) || "anon"}${d.year ?? ""}${word}` || "ref";
}

// A key no other reference has: the base, then with b, c and so on.
function uniqueKey(d, others) {
  const taken = new Set(others.map((r) => r.data.key).filter(Boolean));
  const base = baseKey(d).slice(0, 76);
  if (!taken.has(base)) return base;
  for (let i = 1; i < 26; i++) {
    const next = base + String.fromCharCode(97 + i);
    if (!taken.has(next)) return next;
  }
  return `${base}${Date.now().toString(36)}`;
}

// The fields the app keeps, for a record saved without them, such as one
// an MCP client added.
async function fillKept() {
  const all = await listAll();
  for (const r of all) {
    const patch = {};
    const label = labelOf(r.data);
    if (r.data.label !== label) {
      patch.label = label;
      r.data.label = label;
    }
    if (!r.data.key) {
      patch.key = uniqueKey(r.data, all.filter((o) => o.id !== r.id));
      r.data.key = patch.key;
    }
    if (Object.keys(patch).length) await aquamarine.records.update(REFS, r.id, patch).catch(() => {});
  }
  return all;
}

// BibTeX -----------------------------------------------------------------------------

const bibEscape = (text) => String(text).replace(/[{}\\]/g, "").replace(/([&%$#_])/g, "\\$1");

function bibtex(r) {
  const d = r.data;
  const names = (d.authors || []).map((a) => bibEscape(a)).join(" and ");
  const containerField = d.type === "article" ? "journal" : d.type === "chapter" ? "booktitle" : d.type === "web" ? "howpublished" : null;
  const fields = [
    ["author", names],
    ["title", `{${bibEscape(d.title)}}`],
    [containerField || "note", d.container ? bibEscape(d.container) : ""],
    ["publisher", d.publisher ? bibEscape(d.publisher) : ""],
    ["year", d.year ?? ""],
    ["volume", d.volume ? bibEscape(d.volume) : ""],
    ["number", d.issue ? bibEscape(d.issue) : ""],
    ["pages", d.pages ? bibEscape(d.pages).replace(/-+/g, "--") : ""],
    ["doi", d.doi || ""],
    ["isbn", d.isbn || ""],
    ["url", d.url || ""],
    ["urldate", d.accessed || ""]
  ].filter(([, v]) => v !== "");
  return `@${BIBTEX_TYPES[d.type] || "misc"}{${d.key || baseKey(d)},\n${fields.map(([k, v]) => `  ${k} = {${v}}`).join(",\n")}\n}`;
}

// Looking up ---------------------------------------------------------------------------

const clean = (value, max) => {
  if (value == null) return null;
  const text = String(value).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, " ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
};

function isbnOf(text) {
  const digits = text.replace(/[\s-]/g, "").toUpperCase();
  return /^(\d{9}[\dX]|\d{13})$/.test(digits) ? digits : null;
}

function fromCrossref(m, doi) {
  const type = { "journal-article": "article", book: "book", monograph: "book", "edited-book": "book", "book-chapter": "chapter" }[m.type] || "other";
  const year = m.issued?.["date-parts"]?.[0]?.[0] ?? m.published?.["date-parts"]?.[0]?.[0];
  return {
    type,
    title: clean(Array.isArray(m.title) ? m.title[0] : m.title, LIMITS.title),
    authors: (m.author || []).slice(0, 50).map((a) => clean(a.family ? [a.family, a.given].filter(Boolean).join(", ") : a.name, 120)).filter(Boolean),
    year: Number.isInteger(year) ? year : null,
    container: clean(Array.isArray(m["container-title"]) ? m["container-title"][0] : m["container-title"], LIMITS.container),
    publisher: clean(m.publisher, LIMITS.publisher),
    volume: clean(m.volume, LIMITS.volume),
    issue: clean(m.issue, LIMITS.issue),
    pages: clean(m.page, LIMITS.pages),
    doi,
    isbn: isbnOf(String((m.ISBN || [])[0] || "")),
    url: /^https?:\/\//.test(m.URL || "") ? clean(m.URL, LIMITS.url) : null
  };
}

function fromOpenLibrary(b, isbn) {
  const year = String(b.publish_date || "").match(/\d{4}/)?.[0];
  return {
    type: "book",
    title: clean(b.subtitle ? `${b.title}: ${b.subtitle}` : b.title, LIMITS.title),
    authors: (b.authors || []).slice(0, 50).map((a) => {
      const name = clean(a.name, 120);
      if (!name || name.includes(",")) return name;
      const parts = name.split(" ");
      return parts.length > 1 ? `${parts.pop()}, ${parts.join(" ")}` : name;
    }).filter(Boolean),
    year: year ? Number(year) : null,
    publisher: clean(b.publishers?.[0]?.name, LIMITS.publisher),
    isbn
  };
}

function fromPage(p, url, today) {
  const year = String(p.published || "").match(/\d{4}/)?.[0];
  return {
    type: "web",
    title: clean(p.title, LIMITS.title),
    authors: p.author ? [clean(p.author, 120)].filter(Boolean) : [],
    year: year ? Number(year) : null,
    container: clean(p.site_name, LIMITS.container),
    url: clean(p.canonical && /^https?:\/\//.test(p.canonical) ? p.canonical : p.url || url, LIMITS.url),
    accessed: today
  };
}

// The fields a DOI, ISBN or address gives, or a sentence saying why not.
async function lookUp(input) {
  const text = String(input || "").trim();
  const doi = text.match(DOI)?.[1]?.replace(/[.,;)]+$/, "");
  const today = new Date().toLocaleDateString("en-CA");
  let found;
  if (doi) {
    const read = await aquamarine.web.read(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, { as: "json" });
    if (!read.data?.message) throw new Error("No work has that DOI.");
    found = fromCrossref(read.data.message, doi.slice(0, 200));
  } else if (isbnOf(text)) {
    const isbn = isbnOf(text);
    const read = await aquamarine.web.read(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&format=json&jscmd=data`, { as: "json" });
    const book = read.data?.[`ISBN:${isbn}`];
    if (!book) throw new Error("Open Library has no book with that ISBN.");
    found = fromOpenLibrary(book, isbn);
  } else if (/^https?:\/\/\S+$/i.test(text)) {
    found = fromPage(await aquamarine.web.read(text, { as: "metadata" }), text, today);
  } else {
    throw new Error("Enter a DOI, an ISBN or an address starting with https://.");
  }
  if (!found.title) throw new Error("That page has no title to cite.");
  return withoutNulls(found);
}

// Pages ----------------------------------------------------------------------------------

function row(r) {
  const d = r.data;
  const second = [d.title !== d.label ? d.title : "", d.container].filter(Boolean).join(" · ");
  return html`<li data-record="${REFS}/${r.id}"><button type="button" class="ext-item" data-go="${r.id}"><span class="ext-item-text"><strong>${d.label || d.title}</strong>${second && html`<span class="muted ext-clamp">${second}</span>`}</span>${d.type && html`<span class="ext-aside">${TYPES[d.type]}</span>`}</button></li>`;
}

async function listPage() {
  const all = await fillKept();
  if (!all.length) return html`<header><h1>References</h1></header>${aquamarine.ui.empty("No references yet", { label: "New reference", go: "new" })}`;
  const { items, active, toolbar, more } = list.apply(all);
  return html`<header><h1>References</h1><div class="actions">${aquamarine.ui.overflowMenu([
    { label: "New reference", icon: "plus", go: "new", key: "n", primary: true },
    { label: "Export BibTeX", icon: "download", go: "bibtex" }
  ])}</div></header>` +
    toolbar +
    (items.length ? html`<ul class="ext-rows">${items.map(row)}</ul>${more}` : aquamarine.ui.empty(active ? "No references match" : "No references yet", active ? { label: "Clear", action: list.clearAction } : {}));
}

function lookupPage() {
  const problem = lookupProblem;
  lookupProblem = null;
  return aquamarine.ui.formPage({
    back: { label: "References", go: "" },
    title: "New reference",
    action: "lookup",
    submit: "Look up",
    fields: [
      { html: aquamarine.ui.field("DOI, ISBN or address", html`<input name="lookup" required autofocus>`, { error: problem }) },
      { html: html`<p><button type="button" class="ext-link" data-action="by_hand">Enter by hand</button></p>` }
    ]
  });
}

function detailPage(r) {
  const d = r.data;
  const fact = (label, value) => (value ? html`<dt>${label}</dt><dd>${value}</dd>` : "");
  const link = (value, address) => html`<button type="button" class="ext-link" data-url="${address}">${value}</button>`;
  return aquamarine.ui.recordHeader({
    back: { label: "References", go: "" },
    title: d.title,
    subtitle: d.label,
    record: `${REFS}/${r.id}`,
    actions: [
      { label: "Edit", icon: "pencil", go: `${r.id}/edit`, key: "e", primary: true },
      { label: "BibTeX", go: `${r.id}/bibtex`, collapse: "never" },
      { label: "Delete reference", action: "delete", value: r.id, danger: true }
    ]
  }) +
    html`<dl class="ext-facts-list ext-facts-aligned">` +
    fact("Type", TYPES[d.type || "other"]) +
    fact("Authors", (d.authors || []).join("; ")) +
    fact("Year", d.year) +
    fact(d.type === "web" ? "Website" : "Published in", d.container) +
    fact("Publisher", d.publisher) +
    fact("Volume", [d.volume, d.issue && `(${d.issue})`].filter(Boolean).join(" ")) +
    fact("Pages", d.pages) +
    fact("DOI", d.doi && link(d.doi, `https://doi.org/${d.doi}`)) +
    fact("ISBN", d.isbn) +
    fact("Address", d.url && /^https?:\/\//.test(d.url) ? link(d.url, d.url) : d.url) +
    fact("Accessed", d.accessed && aquamarine.ui.date(d.accessed)) +
    fact("Cite key", d.key) +
    html`</dl>` +
    (d.notes ? html`<p class="ext-lede">${d.notes}</p>` : "") +
    html`<section class="section"><h2>Cited in</h2>${aquamarine.ui.mentions(r.id, { empty: "No note cites this yet" })}</section>`;
}

function bibtexPage(records, back) {
  const text = records.map(bibtex).join("\n\n");
  return html`${aquamarine.ui.back(back)}<header><h1>BibTeX</h1></header>` +
    (records.length ? html`<textarea class="citation-bibtex" readonly rows="16" aria-label="BibTeX" spellcheck="false">${text}</textarea>` : aquamarine.ui.empty("No references yet"));
}

aquamarine.ui.style(`
.citation-bibtex { width: 100%; font-family: var(--font-mono, monospace); font-size: var(--text-sm); }
`);

function formFor(path, values, { title, back }) {
  const errors = problems.get(path) || {};
  problems.delete(path);
  return aquamarine.ui.form(REFS, values, { action: "save", title, back, errors });
}

aquamarine.views.register({
  id: "citations",
  name: "References",
  icon: "star",
  async render({ path }) {
    const [id, sub = ""] = path.split("/");
    if (!id) return listPage();
    if (id === "bibtex") return bibtexPage((await fillKept()).sort((a, b) => (a.data.key || "").localeCompare(b.data.key || "")), { label: "References", go: "" });
    if (id === "new") {
      if (sub === "edit") return formFor(path, draft || { type: "article" }, { title: "New reference", back: { label: "References", go: "" } });
      return lookupPage();
    }
    const r = await aquamarine.records.get(REFS, id).catch((e) => {
      if (e.message === "not found") return null;
      throw e;
    });
    if (!r) return html`${aquamarine.ui.back({ label: "References", go: "" })}${aquamarine.ui.empty("This reference was deleted")}`;
    if (sub === "edit") return formFor(path, r.data, { title: `Edit ${r.data.label || r.data.title}`, back: { label: r.data.label || r.data.title, go: id } });
    if (sub === "bibtex") return bibtexPage([r], { label: r.data.label || r.data.title, go: id });
    return detailPage(r);
  },
  async action(name, data, { path }) {
    const [id] = path.split("/");
    if (name === "lookup") {
      try {
        draft = await lookUp(data.lookup);
      } catch (e) {
        lookupProblem = e.message;
        return;
      }
      return { go: "new/edit" };
    }
    if (name === "by_hand") {
      draft = null;
      return { go: "new/edit" };
    }
    if (name === "save") {
      const { data: values, errors, ok } = aquamarine.ui.readForm(REFS, data);
      if (!ok) {
        problems.set(path, errors);
        draft = id === "new" ? values : draft;
        return;
      }
      const all = await listAll();
      const others = all.filter((r) => r.id !== id);
      values.label = labelOf(values);
      if (!values.key) values.key = uniqueKey(values, others);
      else if (others.some((r) => r.data.key === values.key)) {
        problems.set(path, { key: "Another reference has this key." });
        if (id === "new") draft = values;
        return;
      }
      if (id === "new") {
        const made = await aquamarine.records.create(REFS, withoutNulls(values));
        draft = null;
        return { go: made.id };
      }
      await aquamarine.records.update(REFS, id, values);
      return { go: id };
    }
    if (name === "delete") {
      const r = await aquamarine.records.get(REFS, String(data.value));
      await aquamarine.records.delete(REFS, r.id);
      const undo = aquamarine.ui.undo(async () => {
        await aquamarine.records.create(REFS, r.data, { id: r.id, tags: r.tags || [] });
        return { go: r.id };
      });
      return { go: "", toast: { text: `Deleted ${r.data.label || r.data.title}`, undo } };
    }
  }
});
