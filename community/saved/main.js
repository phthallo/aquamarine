// Saved: the pages sent from a capture box, and photos, videos and files. The
// app reads a page and keeps its text in the note an item names
// (clients/app/src/saved.ts), and makes a note for a file; this shows the
// items. One with `wanted` set is read by the app.
// Paths: "" (all), "unread", "read", "archived", "new", "<id>" and "<id>/edit".
const ITEMS = "items";
const PAGE = 500;
const LIMIT = 5000;
const NEAR_LIMIT = 4500;
const KINDS = { page: "Page", video: "Video", photo: "Photo", sound: "Sound", file: "File" };
const PROBLEMS = { "sign-in": "Needs a sign-in", "not found": "Page not found", "no text": "No text to keep", "not sent": "Link only", error: "Couldn't be read" };
const TABS = [
  { go: "", label: "All", icon: "box", none: "Nothing saved yet", has: (d) => !d.archived },
  { go: "unread", label: "Unread", icon: "book", none: "Nothing unread", has: (d) => !d.archived && d.status !== "read" },
  { go: "read", label: "Read", icon: "check", none: "Nothing read yet", has: (d) => !d.archived && d.status === "read" },
  { go: "archived", label: "Archived", icon: "archive", none: "Nothing archived", has: (d) => !!d.archived }
];

const { html } = aquamarine.ui;

aquamarine.ui.style(`
.saved-mark { flex: none; align-self: center; width: 8px; height: 8px; border-radius: 50%; }
.saved-unread .saved-mark { background: var(--accent); }
.ext-rows .saved-unread strong { font-weight: 650; }
.saved-picture { flex: none; margin-left: auto; }
.saved-picture img { width: 40px; height: 40px; object-fit: cover; }
.ext-tags + .saved-picture { margin-left: 8px; }
.saved-picture + .ext-aside { margin-left: 0; }
.saved-cover { margin: 0 0 16px; }
.saved-cover img { width: 200px; height: auto; }
`);

// A deleted item's picture is kept this long, so Undo can bring it back.
const PICTURE_KEPT_MS = 2 * 60 * 1000;
const drafts = new Map();
const problems = new Map();

// App 0.1.11 has no menu item that opens an address.
const menuOpens = (() => {
  try { return !!aquamarine.ui.rowMenu([{ label: "Open page", url: "https://example.com" }]); } catch { return false; }
})();

// App 0.1.11 can't open its file picker for an extension.
const choosesFiles = typeof aquamarine.files.choose === "function";

// The items whose text has the words searched for, as the app found them.
let inText = new Set();

const list = aquamarine.ui.list({
  id: "saved",
  placeholder: "Search Saved",
  text: ({ id, data: d, tags }) => [d.title, d.site || "", d.author || "", ...(tags || []), ...(inText.has(id) ? [list.search] : [])],
  pageSize: 50,
  sorts: [
    { id: "saved", label: "Recently saved", key: (r) => r.data.saved_at || r.created_at, desc: true },
    { id: "title", label: "Title", key: (r) => r.data.title.toLowerCase() }
  ],
  filters: [
    { id: "kind", label: "Kind", options: (all) => Object.keys(KINDS).filter((k) => all.some((r) => kindOf(r.data) === k)).map((value) => ({ value, label: KINDS[value] })), match: (r, v) => kindOf(r.data) === v },
    { id: "tag", label: "Tag", options: (all) => [...new Set(all.flatMap((r) => r.tags || []))].sort(), match: (r, v) => (r.tags || []).includes(v) }
  ]
});

async function listAll() {
  const out = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await aquamarine.records.list(ITEMS, { limit: PAGE, offset });
    out.push(...page);
    if (page.length < PAGE) return out;
  }
}

const getOrNull = (id) => aquamarine.records.get(ITEMS, id).catch((e) => {
  if (e.message === "not found") return null;
  throw e;
});

// Addresses ----------------------------------------------------------------

const TRACKING = /^(utm_.*|fbclid|gclid)$/i;
const HASH_PAGE = /^#[/!]/;

// The form in which two addresses of one page are equal. The app has the
// same rule (saved_address.ts), and both are tested on one table.
function keyOf(address) {
  const url = new URL(address);
  for (const name of [...url.searchParams.keys()]) if (TRACKING.test(name)) url.searchParams.delete(name);
  return `${url.host}${url.pathname.replace(/\/$/, "")}${url.search}${HASH_PAGE.test(url.hash) ? url.hash : ""}`;
}

const siteOf = (address) => new URL(address).hostname.replace(/^www\./, "");

function addressIn(text) {
  const typed = String(text ?? "").trim();
  if (!typed || /\s/.test(typed)) return null;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(typed) ? typed : `https://${typed}`);
    return /^https?:$/.test(url.protocol) && url.hostname.includes(".") && url.href.length <= 2000 ? url.href : null;
  } catch {
    return null;
  }
}

// Views --------------------------------------------------------------------

const kindOf = (d) => d.kind || "page";
const stateOf = (d) => !d.note && (d.wanted ? (d.attachment ? "Adding…" : "Not read yet") : PROBLEMS[d.problem]);
// For an item without text. The app asks for the permission when it is missing.
function readAction(r) {
  const { note, problem } = r.data;
  if (note || problem === "not sent") return [];
  return [{ ...(problem === "permission" ? { label: "Allow reading", icon: "book" } : { label: "Try again", icon: "refresh" }), action: "retry", value: r.id }];
}

function row(r, size) {
  const d = r.data;
  const unread = d.status !== "read";
  const tags = size === "full" ? r.tags || [] : [];
  const opens = d.note ? html`data-note="${d.note}"` : html`data-go="${r.id}"`;
  const menu = aquamarine.ui.rowMenu([
    ...(menuOpens && d.url ? [{ label: "Open page", icon: "file", url: d.url }] : []),
    { label: unread ? "Mark as read" : "Mark as unread", icon: "check", action: "status", value: r.id },
    { label: d.archived ? "Unarchive" : "Archive", action: "archive", value: r.id },
    { label: "Edit", go: `${r.id}/edit` },
    ...readAction(r),
    { label: "Delete saved item", action: "delete", value: r.id, danger: true }
  ]);
  const under = stateOf(d) || d.site || KINDS[kindOf(d)];
  return html`<li data-record="${ITEMS}/${r.id}"${aquamarine.ui.raw(unread ? ' class="saved-unread"' : "")}><button type="button" class="ext-item" ${opens}><span class="saved-mark"></span><span class="ext-item-text"><strong>${d.title}</strong>${unread && html`<span class="sr-only">Unread</span>`}<span class="muted ext-clamp">${under}</span></span>${tags.length > 0 && html`<span class="ext-tags">${tags.map((t) => aquamarine.ui.tag(t, { link: false }))}</span>`}${d.picture && html`<span class="saved-picture">${aquamarine.ui.image(d.picture, { size: 40 })}</span>`}${size === "full" && html`<span class="ext-aside">${aquamarine.ui.date((d.saved_at || r.created_at).slice(0, 10))}</span>`}</button>${menu}</li>`;
}

async function listPage(path, size) {
  const all = await listAll();
  inText = new Set(list.search ? (await aquamarine.records.list(ITEMS, { query: list.search, limit: PAGE })).map((r) => r.id) : []);
  const actions = aquamarine.ui.overflowMenu([...(choosesFiles ? [{ label: "Upload files", icon: "upload", action: "files", collapse: "never" }] : []), { label: "New saved item", icon: "plus", go: "new", key: "n", primary: true }]);
  const header = html`<header><h1>Saved</h1><div class="actions">${actions}</div></header>`;
  if (!all.length) return html`${header}${aquamarine.ui.empty(TABS[0].none)}`;
  const tab = TABS.find((t) => t.go === path) || TABS[0];
  const shown = all.filter((r) => tab.has(r.data));
  const unread = all.filter((r) => TABS[1].has(r.data)).length;
  const tabs = aquamarine.ui.tabs(TABS.map(({ go, label, icon }) => ({ go, label, icon, count: go === "unread" ? unread : 0 })), tab.go, { label: "Saved", panel: "saved-items" });
  const full = all.length >= NEAR_LIMIT && html`<p class="ext-notice ext-notice-quiet" role="status">${all.length.toLocaleString()} of ${LIMIT.toLocaleString()} saved items used, with archived ones</p>`;
  const { items, toolbar, more } = list.apply(shown, { count: all.length });
  const rows = items.length ? html`<ul class="ext-rows">${items.map((r) => row(r, size))}</ul>${more}`
    : shown.length ? aquamarine.ui.empty("Nothing matches", { label: "Clear", action: list.clearAction })
    : aquamarine.ui.empty(tab.none);
  // Under the tabs of Collections, the app moves the header's buttons into a
  // toolbar only when it is no other element's child.
  return html`${header}${tabs}${toolbar}<div id="saved-items">${full}${rows}</div>`;
}

function itemPage(r) {
  const d = r.data;
  const fact = (label, value) => (value ? html`<dt>${label}</dt><dd>${value}</dd>` : "");
  const tags = (r.tags || []).map((t) => aquamarine.ui.tag(t));
  const state = stateOf(d);
  return aquamarine.ui.recordHeader({
    back: { label: "Saved", go: "" },
    title: d.title,
    subtitle: d.site || KINDS[kindOf(d)],
    record: `${ITEMS}/${r.id}`,
    actions: [
      ...readAction(r).map((a) => ({ ...a, primary: true })),
      { label: d.status === "read" ? "Mark as unread" : "Mark as read", icon: "check", action: "status", value: r.id },
      { label: d.archived ? "Unarchive" : "Archive", icon: "archive", action: "archive", value: r.id },
      { label: "Edit", icon: "pencil", go: `${r.id}/edit`, key: "e" },
      { label: "Delete saved item", action: "delete", value: r.id, danger: true }
    ]
  }) +
    (state ? html`<p class="ext-notice ext-notice-quiet" role="status">${state}</p>` : "") +
    (d.picture ? html`<div class="saved-cover">${aquamarine.ui.image(d.picture, { size: 200 })}</div>` : "") +
    html`<dl class="ext-facts-list ext-facts-aligned">` +
    fact("Address", d.url && html`<button type="button" class="ext-link" data-url="${d.url}">${d.url.replace(/^https?:\/\/(www\.)?/, "")}</button>`) +
    fact(d.url ? "Text" : "File", d.note && html`<button type="button" class="ext-link" data-note="${d.note}">Open the note</button>`) +
    fact("Author", d.author) +
    fact("Published", d.published && aquamarine.ui.date(d.published.slice(0, 10))) +
    fact("Saved", d.saved_at && aquamarine.ui.date(d.saved_at.slice(0, 10))) +
    fact("Tags", tags.length > 0 && html`<span class="ext-chips ext-tag-chips">${tags}</span>`) +
    html`</dl>`;
}

function form(r, path) {
  const d = drafts.get(path) || (r ? { title: r.data.title, tags: r.tags || [] } : { url: "", tags: [] });
  const problem = problems.get(path);
  problems.delete(path);
  return aquamarine.ui.formPage({
    back: r ? { label: r.data.title, go: r.id } : { label: "Saved", go: "" },
    title: r ? "Edit saved item" : "New saved item",
    action: "save",
    fields: [
      { html: r ? aquamarine.ui.field("Title", html`<input name="f.title" value="${d.title}" required maxlength="300" autofocus>`, { error: problem })
        : aquamarine.ui.field("Address", html`<input name="f.url" value="${d.url}" required inputmode="url" maxlength="2000" autofocus>`, { error: problem }) },
      { html: html`<div class="ext-field"><span>Tags</span>${aquamarine.ui.tagPicker("tags", d.tags)}</div>` }
    ]
  });
}

async function render({ path, size }) {
  const [first, second] = (path || "").split("/");
  if (first !== "new" && second !== "edit") drafts.clear();
  if (TABS.some((t) => t.go === first)) return listPage(first, size);
  if (first === "new") return form(null, path);
  const r = await getOrNull(first);
  if (!r) return html`${aquamarine.ui.back({ label: "Saved", go: "" })}${aquamarine.ui.empty("This was deleted")}`;
  return second === "edit" ? form(r, path) : itemPage(r);
}

// Actions ------------------------------------------------------------------

async function save(fields, path) {
  const id = path === "new" ? null : path.split("/")[0];
  const tags = [fields.tags].flat().map((t) => String(t ?? "").trim()).filter(Boolean);
  const url = String(fields["f.url"] ?? "").trim();
  const title = String(fields["f.title"] ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
  const refuse = (problem) => {
    drafts.set(path, { url, title, tags });
    problems.set(path, problem);
    return { go: path };
  };
  if (id) {
    if (!title) return refuse("Give it a title.");
    await aquamarine.records.update(ITEMS, id, { title }, { tags });
    return { go: id, toast: "Saved" };
  }
  const address = addressIn(url);
  if (!address) return refuse("Write a web address, such as example.com.");
  const key = keyOf(address);
  // By its own address only: the app joins the copies when a read shows that
  // another address is the same page (saved_join.ts).
  const again = (await listAll()).find(({ data: d }) => d.url && keyOf(d.url) === key && (!d.keys || d.keys.includes(key)));
  if (again) {
    await aquamarine.records.update(ITEMS, again.id, { status: "unread", archived: null, saved_at: new Date().toISOString() }, tags.length ? { tags: [...new Set([...(again.tags || []), ...tags])] } : undefined);
    return { go: again.id, toast: "This page was already saved" };
  }
  const made = await aquamarine.records.create(ITEMS, {
    url: address, keys: [key], title: address.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "").slice(0, 300), site: siteOf(address),
    kind: "page", status: "unread", saved_at: new Date().toISOString(), wanted: true
  }, { tags });
  return { go: made.id, toast: "Saved" };
}

async function saveFiles() {
  const { files, refused } = await aquamarine.files.choose();
  if (!files.length && !refused.length) return;
  const failed = [...refused];
  const saved = [];
  const all = files.length ? await listAll() : [];
  for (const { handle, name, kind } of files) {
    const attachment = handle.replace("attachment:", "");
    // The same file chosen twice.
    if (saved.some((s) => s.attachment === attachment)) continue;
    const now = { status: "unread", saved_at: new Date().toISOString() };
    try {
      const again = all.find((r) => r.data.attachment === attachment);
      const { id } = again
        ? await aquamarine.records.update(ITEMS, again.id, { ...now, archived: null, ...(again.data.note ? {} : { wanted: true, problem: null }) })
        : await aquamarine.records.create(ITEMS, { ...now, attachment, title: name.slice(0, 300), kind, wanted: true });
      saved.push({ id, name, attachment, before: again && again.data });
    } catch (e) {
      failed.push({ name, reason: e.message });
    }
  }
  const text = [
    saved.length > 0 && `Added ${saved.length === 1 ? saved[0].name : `${saved.length} files`}`,
    failed.length > 0 && `Couldn't add ${failed.map((f) => `${f.name} (${f.reason.replace(/\.$/, "")})`).join(", ")}`
  ].filter(Boolean).join(". ");
  aquamarine.views.toast({ text, ...(!saved.length && { kind: "failed" }), ...(saved.length && { undo: aquamarine.ui.undo(() => unsaveFiles(saved)) }) });
}

async function unsaveFiles(saved) {
  const results = await Promise.allSettled(saved.map(async ({ id, before }) => {
    if (before) {
      const { status, saved_at = null, archived = null } = before;
      return aquamarine.records.update(ITEMS, id, { status, saved_at, archived });
    }
    const r = await getOrNull(id);
    if (!r) return;
    await aquamarine.records.delete(ITEMS, id);
    if (r.data.picture) await aquamarine.files.delete(r.data.picture).catch(() => {});
  }));
  const refused = results.find((r) => r.status === "rejected");
  if (refused) throw refused.reason;
}

async function action(name, fields, { path }) {
  if (name === "save") return save(fields, path);
  if (name === "files") {
    // Not waited for: choosing may take longer than an action may run.
    saveFiles().catch((e) => aquamarine.views.toast({ text: `Couldn't add the files: ${e.message}`, kind: "failed" }));
    return null;
  }
  const r = await getOrNull(fields.value);
  if (!r) return null;
  const change = (data) => aquamarine.records.update(ITEMS, r.id, data);
  if (name === "status") {
    await change({ status: r.data.status === "read" ? "unread" : "read" });
    return null;
  }
  if (name === "retry") {
    await change({ wanted: true, problem: null });
    return null;
  }
  if (name === "archive") {
    await change({ archived: r.data.archived ? null : true });
    const undo = aquamarine.ui.undo(() => change({ archived: r.data.archived || null }));
    return { toast: { text: r.data.archived ? "Unarchived" : "Archived", undo } };
  }
  if (name === "delete") {
    await aquamarine.records.delete(ITEMS, r.id);
    let restored = false;
    if (r.data.picture) {
      setTimeout(() => {
        if (!restored) aquamarine.files.delete(r.data.picture).catch(() => {});
      }, PICTURE_KEPT_MS);
    }
    const undo = aquamarine.ui.undo(() => {
      restored = true;
      return aquamarine.records.create(ITEMS, r.data, { id: r.id, tags: r.tags || [] });
    });
    return { go: path.startsWith(r.id) ? "" : path, toast: { text: `Deleted ${r.data.title}`, undo } };
  }
  return null;
}

aquamarine.views.register({ id: "saved", name: "Saved", icon: "book", render, action });
