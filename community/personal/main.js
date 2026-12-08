// Personal: pages about the person, grouped into themes, years and projects,
// the people they're close to, and one short briefing. An AI writes them
// through the manifest's tools; the person reads and edits them here.
// Paths: "" (index), "briefing", "briefing/edit", "new/<section>",
// "relationship/new", then "<id>", "<id>/edit" and "<id>/delete" for a page
// or a relationship.
const PAGES = "pages";
const RELATIONSHIPS = "relationships";
const BRIEFING = "briefing";
const SECTIONS = [["theme", "Themes", "Theme"], ["year", "Years", "Year"], ["project", "Projects", "Project"]];
const SECTION_NAME = Object.fromEntries(SECTIONS.map(([id, , one]) => [id, one]));
const RECORD_REF = /^[a-z0-9][a-z0-9-]{1,63}\/[\w-]{1,64}$/;
const SINCE = /^\d{4}(-\d{2}(-\d{2})?)?$/;
const SOURCES_SHOWN = 20;

const { ui } = aquamarine;

// Shown once, on the next render of a form after a failed save.
let problem = "";
// What the last Delete removed, for its Undo.
let deleted = null;

function escape(text) {
  return String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function plural(n, word) {
  return `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
}

function words(text) {
  return (String(text || "").match(/\S+/g) || []).length;
}

function list(value) {
  return Array.isArray(value) ? value : value == null || value === "" ? [] : [value];
}

function text(value) {
  const s = String(value ?? "").trim();
  return s || null;
}

function refs(value) {
  return [...new Set(list(value).map(String).filter((r) => RECORD_REF.test(r)))];
}

// Update removes a field sent as null; create takes only the fields set.
function save(collection, id, data) {
  if (id) return aquamarine.records.update(collection, id, data);
  return aquamarine.records.create(collection, Object.fromEntries(Object.entries(data).filter(([, v]) => v != null)));
}

// Markdown -------------------------------------------------------------------

function emphasis(escaped) {
  return escaped
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*\w])\*(?!\s)([^*]+?)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/(^|[^_\w])_(?!\s)([^_]+?)_(?!\w)/g, "$1<em>$2</em>");
}

// For one-line previews: link labels and text without the marks.
function plain(source) {
  return String(source || "").replace(/\[([^\]]+)\]\([^)\s]+\)/g, "$1").replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim();
}

// Links to records become pills the app names; web links open in the browser.
function inline(raw) {
  const link = /\[([^\]]+)\]\(([^)\s]+)\)/g;
  let out = "";
  let last = 0;
  for (const m of raw.matchAll(link)) {
    out += emphasis(escape(raw.slice(last, m.index)));
    const target = m[2];
    const ref = target.startsWith("aquamarine:") ? target.slice("aquamarine:".length) : "";
    if (RECORD_REF.test(ref)) out += ui.recordLink(ref);
    else if (/^https?:\/\//.test(target)) out += `<button type="button" class="ext-link" data-url="${escape(target)}">${emphasis(escape(m[1]))}</button>`;
    else out += emphasis(escape(m[0]));
    last = m.index + m[0].length;
  }
  return out + emphasis(escape(raw.slice(last)));
}

// Headings, paragraphs, lists and quotes. The page's title is the only h1, so
// `#` draws as h2 like `##`.
function markdown(source) {
  const blocks = [];
  let para = [];
  let items = null;
  let quote = [];
  const flush = () => {
    if (para.length) blocks.push(`<p>${inline(para.join(" "))}</p>`);
    if (items) blocks.push(`<${items.tag}>${items.lines.map((l) => `<li>${inline(l)}</li>`).join("")}</${items.tag}>`);
    if (quote.length) blocks.push(`<blockquote>${markdown(quote.join("\n"))}</blockquote>`);
    para = [];
    items = null;
    quote = [];
  };
  for (const line of String(source || "").split(/\r?\n/)) {
    const heading = /^(#{1,5})\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    const quoted = /^>\s?(.*)$/.exec(line);
    if (!line.trim()) flush();
    else if (heading) {
      flush();
      const level = Math.max(heading[1].length, 2);
      blocks.push(`<h${level}>${inline(heading[2])}</h${level}>`);
    } else if (quoted) {
      if (!quote.length) flush();
      quote.push(quoted[1]);
    } else if (bullet || numbered) {
      const tag = bullet ? "ul" : "ol";
      if (!items || items.tag !== tag) { flush(); items = { tag, lines: [] }; }
      items.lines.push((bullet || numbered)[1]);
    } else if (items && /^\s+\S/.test(line)) items.lines[items.lines.length - 1] += ` ${line.trim()}`;
    else if (quote.length) quote.push(line);
    else {
      if (items) flush();
      para.push(line.trim());
    }
  }
  flush();
  return blocks.join("");
}

// Records --------------------------------------------------------------------

async function getRecord(collection, id) {
  return aquamarine.records.get(collection, id).catch((e) => {
    if (e.message === "not found") return null;
    throw e;
  });
}

// A path's id is a page or a relationship.
async function find(id) {
  const page = await getRecord(PAGES, id);
  if (page) return { collection: PAGES, record: page };
  const rel = await getRecord(RELATIONSHIPS, id);
  return rel ? { collection: RELATIONSHIPS, record: rel } : null;
}

async function briefing() {
  const [first] = await aquamarine.records.list(BRIEFING, { limit: 1 });
  return first || null;
}

function inSection(pages, section) {
  const of = pages.filter((p) => p.data.section === section);
  const title = (p) => String(p.data.title ?? "");
  if (section === "year") return of.sort((a, b) => title(b).localeCompare(title(a), undefined, { numeric: true }));
  return of.sort((a, b) => (a.data.order ?? 10000) - (b.data.order ?? 10000) || title(a).localeCompare(title(b)));
}

// Pages ----------------------------------------------------------------------

function sourcesLine(sources) {
  const n = list(sources).length;
  return n ? `from ${plural(n, "note")}` : "";
}

// The app runs the daily update and records each run in `settings.last`.
function dailySection(settings) {
  const last = settings.last;
  const status = !settings.daily ? ""
    : settings.requested ? "Updating soon."
    : !last ? "Runs the next time the app opens on this device."
    : last.error ? `Last run ${ui.date(last.at)} failed: ${escape(last.error)}`
    : `Last run ${ui.date(last.at)}: ${last.changed ? plural(last.changed, "change") : "nothing new"}.` +
      (last.kept ? ` Kept ${plural(last.kept, "record")} as they were because the new text was much shorter or too long to save.` : "");
  const buttons = settings.daily
    ? `<button type="button" class="btn small" data-action="update_now">Update now</button><button type="button" class="ext-link" data-action="daily_off">Turn off</button>`
    : `<button type="button" class="btn small" data-action="daily_on">Turn on daily updates</button>`;
  return `<section class="section"><h2>Daily updates</h2>` +
    `<p class="muted">Once a day, this device sends the notes you changed to your AI model and updates these pages from them. The server passes them on without keeping them.</p>` +
    (status ? `<p>${status}</p>` : "") + `<p class="personal-refs">${buttons}</p></section>`;
}

function indexPage(pages, relationships, brief, size, settings) {
  const compact = size === "compact";
  const row = (p) => `<li><button type="button" class="ext-item" data-go="${escape(p.id)}">` +
    `<span class="ext-item-text"><strong>${escape(p.data.title)}</strong>` +
    (p.data.summary && !compact ? `<span class="muted ext-clamp">${escape(plain(p.data.summary))}</span>` : "") +
    `</span><span class="ext-aside">${ui.date(p.updated_at)}</span></button></li>`;
  const sections = SECTIONS.map(([id, label]) => {
    const of = inSection(pages, id);
    if (!of.length) return "";
    return `<section class="section"><h2>${label} <span class="muted">${of.length}</span></h2><ul class="ext-rows">${of.map(row).join("")}</ul></section>`;
  }).join("");
  const rels = relationships.length
    ? `<section class="section"><h2>Relationships <span class="muted">${relationships.length}</span></h2><ul class="ext-rows">` +
      relationships.map((r) => `<li>${ui.recordLink(r.data.ref)}` +
        `<button type="button" data-go="${escape(r.id)}"><span class="muted">${escape(r.data.kind)}</span>` +
        (r.data.since ? `<span class="ext-aside">since ${escape(r.data.since)}</span>` : "") + `</button></li>`).join("") +
      `</ul></section>`
    : "";
  const briefCard = brief
    ? `<section class="section personal-brief"><h2>Briefing</h2><div class="personal-prose personal-brief-text">${markdown(brief.data.body)}</div>` +
      `<p><button type="button" class="ext-link" data-go="briefing">Read the briefing</button></p></section>`
    : "";
  const empty = !pages.length && !relationships.length && !brief
    ? `<div class="ext-empty"><p>Pages about you: themes like health or work, years, projects and the people you're close to. Write one, or ask the AI to write them from your notes.</p>` +
      `<button type="button" class="btn-primary" data-go="new/theme">Write a page</button></div>`
    : "";
  const menu = ui.overflowMenu([
    { label: "New page", icon: "plus", go: "new/theme", primary: true, collapse: "never" },
    { label: "Add relationship", icon: "users", go: "relationship/new" },
    { label: brief ? "Edit briefing" : "Write briefing", icon: "pencil", go: "briefing/edit" }
  ]);
  return `<header><h1>Personal</h1><div class="actions">${menu}</div></header>` + empty + briefCard + rels + sections + dailySection(settings);
}

function pageView(page) {
  const d = page.data;
  const meta = [sourcesLine(d.sources), `updated ${ui.date(page.updated_at)}`, d.body ? plural(words(d.body), "word") : ""].filter(Boolean).join(" · ");
  const about = refs(d.refs);
  const sources = refs(d.sources);
  const more = sources.length - SOURCES_SHOWN;
  return `<button type="button" class="ext-back" data-go="">Personal</button>` +
    `<p class="personal-kicker">${escape(SECTION_NAME[d.section] || "Page")}</p>` +
    `<header><h1>${escape(d.title)}</h1><div class="actions"><button class="btn small" data-go="${escape(page.id)}/edit">Edit</button></div></header>` +
    `<p class="muted personal-meta">${meta}</p>` +
    (d.summary ? `<blockquote class="personal-summary">${inline(d.summary)}</blockquote>` : "") +
    (d.body ? `<div class="personal-prose">${markdown(d.body)}</div>` : `<p class="muted">Nothing written yet.</p>`) +
    (about.length ? `<section class="section"><h2>About</h2><p class="personal-refs">${about.map((r) => ui.recordLink(r)).join("")}</p></section>` : "") +
    (sources.length ? `<section class="section"><h2>Written from</h2><p class="personal-refs">${sources.slice(0, SOURCES_SHOWN).map((r) => ui.recordLink(r)).join("")}` +
      (more > 0 ? `<span class="muted">and ${plural(more, "more note")}</span>` : "") + `</p></section>` : "") +
    `<section class="section"><h2>Linked from</h2>${ui.mentions(page.id, { empty: "Nothing links this page yet. Type ~ in a note to link it." })}</section>` +
    `<p class="ext-foot"><button type="button" class="ext-link danger" data-go="${escape(page.id)}/delete">Delete page</button></p>`;
}

function relationshipView(rel) {
  const d = rel.data;
  const meta = [d.since ? `since ${escape(d.since)}` : "", sourcesLine(d.sources), `updated ${ui.date(rel.updated_at)}`].filter(Boolean).join(" · ");
  return `<button type="button" class="ext-back" data-go="">Personal</button>` +
    `<p class="personal-kicker">Relationship</p>` +
    `<header><h1>${escape(d.kind)}</h1><div class="actions"><button class="btn small" data-go="${escape(rel.id)}/edit">Edit</button></div></header>` +
    `<p class="personal-refs">${ui.recordLink(d.ref)}</p>` +
    `<p class="muted personal-meta">${meta}</p>` +
    (d.summary ? `<div class="personal-prose">${markdown(d.summary)}</div>` : `<p class="muted">Nothing written yet.</p>`) +
    `<p class="ext-foot"><button type="button" class="ext-link danger" data-go="${escape(rel.id)}/delete">Delete relationship</button></p>`;
}

function briefingView(brief) {
  return `<button type="button" class="ext-back" data-go="">Personal</button>` +
    `<header><h1>Briefing</h1><div class="actions"><button class="btn small" data-go="briefing/edit">${brief ? "Edit" : "Write"}</button></div></header>` +
    (brief
      ? `<p class="muted personal-meta">updated ${ui.date(brief.updated_at)}</p><div class="personal-prose">${markdown(brief.data.body)}</div>`
      : `<div class="ext-empty"><p>A few paragraphs about who you are and what matters to you now. The AI reads it before your other pages.</p></div>`);
}

function deletedView() {
  return `<button type="button" class="ext-back" data-go="">Personal</button><header><h1>This was deleted</h1></header>`;
}

function deleteView(found) {
  const isPage = found.collection === PAGES;
  const name = isPage ? found.record.data.title : found.record.data.kind;
  const id = escape(found.record.id);
  return `<button type="button" class="ext-back" data-go="${id}">${escape(name)}</button>` +
    `<header><h1>Delete ${escape(name)}?</h1></header>` +
    (isPage ? "" : `<p>The person stays in People.</p>`) +
    `<div class="form-actions"><button class="btn-danger" data-action="delete">Delete ${isPage ? "page" : "relationship"}</button><button class="btn" data-go="${id}">Keep it</button></div>`;
}

// Forms ----------------------------------------------------------------------

function errorLine() {
  const shown = problem ? `<p class="ext-error" role="alert">${escape(problem)}</p>` : "";
  problem = "";
  return shown;
}

function formHead(heading, cancel) {
  return `<header><h1>${heading}</h1><div class="actions"><button type="button" class="btn small" data-go="${escape(cancel)}">Cancel</button><button class="btn-primary small">Save</button></div></header>` + errorLine();
}

function formFoot(cancel) {
  return `<div class="form-actions"><button class="btn-primary">Save</button><button type="button" class="btn" data-go="${escape(cancel)}">Cancel</button></div>`;
}

function pageForm(page, section) {
  const d = page ? page.data : { section };
  const cancel = page ? page.id : "";
  const options = SECTIONS.map(([id, , one]) => `<option value="${id}"${d.section === id ? " selected" : ""}>${one}</option>`).join("");
  return `<form class="ext-form" data-action="save_page" novalidate>` +
    formHead(page ? `Edit ${escape(d.title)}` : "New page", cancel) +
    `<section class="ext-form-section">` +
      `<div class="ext-row">` +
        `<label class="ext-field"><span>Title</span><input type="text" name="page_title" value="${escape(d.title || "")}" maxlength="200" autocomplete="off" required></label>` +
        `<label class="ext-field"><span>Section</span><select name="section">${options}</select></label>` +
      `</div>` +
      `<label class="ext-field"><span>Summary</span><textarea name="summary" rows="3" maxlength="2000">${escape(d.summary || "")}</textarea></label>` +
      `<label class="ext-field"><span>Page</span><textarea name="body" rows="18" maxlength="100000">${escape(d.body || "")}</textarea><small>Markdown. Start a line with ## for a heading.</small></label>` +
      `<div class="ext-field"><span>About</span>${ui.recordPicker("refs", d.refs, { placeholder: "People, notes or other records this page is about" })}</div>` +
    `</section>` +
    formFoot(cancel) +
  `</form>`;
}

function relationshipForm(rel) {
  const d = rel ? rel.data : {};
  const cancel = rel ? rel.id : "";
  return `<form class="ext-form" data-action="save_relationship" novalidate>` +
    formHead(rel ? `Edit ${escape(d.kind)}` : "New relationship", cancel) +
    `<section class="ext-form-section">` +
      `<div class="ext-field"><span>Person</span>${ui.recordPicker("person", d.ref ? [d.ref] : [], { placeholder: "Someone in People" })}</div>` +
      `<div class="ext-row">` +
        `<label class="ext-field"><span>What they are to you</span><input type="text" name="kind" value="${escape(d.kind || "")}" maxlength="60" placeholder="best friend" required></label>` +
        `<label class="ext-field"><span>Since</span><input type="text" name="since" value="${escape(d.since || "")}" maxlength="10" placeholder="2019"></label>` +
      `</div>` +
      `<label class="ext-field"><span>About the relationship</span><textarea name="summary" rows="12" maxlength="20000">${escape(d.summary || "")}</textarea><small>Markdown.</small></label>` +
    `</section>` +
    formFoot(cancel) +
  `</form>`;
}

function briefingForm(brief) {
  return `<form class="ext-form" data-action="save_briefing" novalidate>` +
    formHead(brief ? "Edit briefing" : "Write briefing", "briefing") +
    `<label class="ext-field"><span>Briefing</span><textarea name="body" rows="14" maxlength="20000" required>${escape(brief?.data.body || "")}</textarea>` +
      `<small>Markdown. Who you are, what you're working on and what matters to you now.</small></label>` +
    formFoot("briefing") +
  `</form>`;
}

// View -----------------------------------------------------------------------

aquamarine.views.register({
  id: "personal",
  name: "Personal",
  icon: "book",
  async render({ path, size }) {
    const [id, sub = ""] = path.split("/");
    if (!id) {
      const [pages, relationships, brief, settings] = await Promise.all([
        aquamarine.records.list(PAGES, { limit: 500 }), aquamarine.records.list(RELATIONSHIPS, { limit: 500 }), briefing(), aquamarine.settings.get()
      ]);
      return indexPage(pages, relationships, brief, size, settings);
    }
    if (id === "briefing") {
      const brief = await briefing();
      return sub === "edit" ? briefingForm(brief) : briefingView(brief);
    }
    if (id === "new") return pageForm(null, SECTION_NAME[sub] ? sub : "theme");
    if (id === "relationship") return relationshipForm(null);
    const found = await find(id);
    if (!found) return deletedView();
    if (sub === "delete") return deleteView(found);
    if (found.collection === PAGES) return sub === "edit" ? pageForm(found.record) : pageView(found.record);
    return sub === "edit" ? relationshipForm(found.record) : relationshipView(found.record);
  },
  async action(name, data, { path }) {
    const [id] = path.split("/");
    const editing = id && id !== "new" && id !== "relationship" && id !== "briefing";

    if (name === "daily_on" || name === "daily_off" || name === "update_now") {
      const settings = await aquamarine.settings.get();
      if (name === "daily_off") await aquamarine.settings.set({ ...settings, daily: false, requested: null });
      else await aquamarine.settings.set({ ...settings, daily: true, requested: name === "update_now" ? new Date().toISOString() : settings.requested || null });
      return { go: "" };
    }

    if (name === "save_page") {
      const title = text(data.page_title);
      if (!title) { problem = "Give the page a title."; return; }
      const page = {
        title,
        section: SECTION_NAME[data.section] ? data.section : "theme",
        summary: text(data.summary),
        body: text(data.body),
        refs: refs(data.refs).length ? refs(data.refs) : null
      };
      const saved = await save(PAGES, editing ? id : null, page);
      return { go: saved.id };
    }

    if (name === "save_relationship") {
      const [ref] = refs(data.person);
      const kind = text(data.kind);
      const since = text(data.since);
      if (!ref) { problem = "Pick the person."; return; }
      if (!kind) { problem = "Say what they are to you."; return; }
      if (since && !SINCE.test(since)) { problem = "Write since as a year, such as 2019, or as 2019-04 or 2019-04-12."; return; }
      const rel = { ref, kind, since, summary: text(data.summary) };
      const saved = await save(RELATIONSHIPS, editing ? id : null, rel);
      return { go: saved.id };
    }

    if (name === "save_briefing") {
      const body = text(data.body);
      if (!body) { problem = "Write something, or press Cancel."; return; }
      const brief = await briefing();
      if (brief) await aquamarine.records.update(BRIEFING, brief.id, { body });
      else await aquamarine.records.create(BRIEFING, { body });
      return { go: "briefing" };
    }

    if (name === "delete" && editing) {
      const found = await find(id);
      if (!found) return { go: "" };
      await aquamarine.records.delete(found.collection, id);
      deleted = { id, collection: found.collection, data: found.record.data, tags: found.record.tags || [] };
      const what = found.collection === PAGES ? "page" : "relationship";
      return { go: "", toast: { text: `Deleted ${what}`, undo: { action: "undo_delete", value: "", label: "Undo" } } };
    }

    if (name === "undo_delete" && deleted) {
      const { id: was, collection, data: restored, tags } = deleted;
      deleted = null;
      const again = await aquamarine.records.create(collection, restored, { tags, id: was });
      return { go: again.id };
    }
  }
});
