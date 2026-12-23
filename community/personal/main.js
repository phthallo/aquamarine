// Personal: an index over the notes tagged "personal", grouped by their
// frontmatter `category` into themes, years and projects, under the first
// paragraph of the note titled "Memory" in any case. Paths: "" (the index),
// "relationships" (the old relationships, to copy into People by hand) and
// "settings" (the folder for new pages).
const TAG = "personal";
const SECTIONS = [["theme", "Themes"], ["year", "Years"], ["project", "Projects"]];
const MEMORY = "Memory";
// The manifest's "Update Personal pages" workflow.
const WORKFLOW = "daily";
// What the assistant reads of the memory note (agent.rs MEMORY_LIMIT).
const MEMORY_LIMIT = 2000;
const NOTE_REF = /^aquamarine\/note-([\w-]+)$/;
const RECORD_REF = /^[a-z0-9][a-z0-9-]{1,63}\/[\w-]{1,64}$/;

// Aquamarine 0.1.2's kit styles only data-go rows and has no
// ext-rows-no-dividers. Drop this once minAppVersion is past 0.1.2.
const OLD_APP_ROWS = `
.ext-rows-no-dividers.personal-rows > li { border-bottom: 0; }
.ext-rows > li > button.personal-row { flex: 1; min-width: 0; display: flex; min-height: 40px; margin: 0 -8px; padding: 8px; border: 0; border-radius: var(--radius); background: none; font: inherit; color: var(--ink); text-align: left; cursor: pointer; }
@media (hover: hover) and (pointer: fine) { .ext-rows > li > button.personal-row:hover { background: var(--state-hover); } }`;

aquamarine.ui.style(`
.personal-main > .ext-lede { margin: 0 0 28px; font-size: var(--text-lg); line-height: 1.55; color: var(--ink); }
.personal-main > .ext-lede:has(+ .muted) { margin-bottom: 6px; }
.personal-main > .muted { margin: 0 0 28px; font-size: var(--text-sm); }
.personal-memory { display: -webkit-box; -webkit-line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; padding: 0; border: 0; background: none; font: inherit; color: inherit; text-align: left; cursor: pointer; }
.ext-rows > li > button.personal-row { flex-direction: column; align-items: stretch; gap: 2px; }
${aquamarine.ui.undo ? "" : OLD_APP_ROWS}
.personal-row > strong, .personal-row-head > strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.personal-row-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.personal-dot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); }
.personal-para { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; max-width: 65ch; font-size: var(--text-sm); line-height: 1.5; color: var(--ink-2); }
.personal-side > .section { margin: 0 0 24px; }
.personal-side p { margin: 0; font-size: var(--text-sm); line-height: 1.5; color: var(--ink-2); }
.personal-side .ext-link:not(.danger, .personal-ask) { color: var(--ink); }
.personal-side .ext-link:focus-visible { text-decoration: underline; }
@container ext-view (width < 900px) { .personal-para { -webkit-line-clamp: 1; } }
.ext-rows > li.personal-copy { display: block; padding: 8px 0 16px; }
.personal-copy-head { display: flex; align-items: baseline; gap: 12px; margin: 0; }
.personal-copy-head .ext-link { margin-left: auto; font-size: var(--text-sm); }
.personal-copy .muted { margin: 2px 0 6px; font-size: var(--text-sm); }
.personal-copy .personal-para { display: block; white-space: pre-wrap; }
[data-eink="on"] .personal-para { display: block; }
[data-eink="on"] .personal-row > strong, [data-eink="on"] .personal-row-head > strong { white-space: normal; overflow-wrap: anywhere; }
.personal-questions { display: flex; flex-direction: column; gap: 24px; }
`);

// Version 1's records, kept only so "Move" can turn them into notes.
const PAGES = "pages";
const RELATIONSHIPS = "relationships";
const BRIEFING = "briefing";

const { ui } = aquamarine;
const { html } = ui;
// ui.back and ui.empty, drawn by hand on an app older than them.
const back = () => (ui.back ? ui.back({ label: "Personal", go: "" }) : html`<button type="button" class="ext-back" data-go="" data-key="Escape">Personal</button>`);
const empty = (text, clear) => (ui.empty ? ui.empty(text, clear) : html`<div class="ext-empty"><p>${text}</p>${clear ? html`<button type="button" class="btn" data-action="${clear.action}">${clear.label}</button>` : null}</div>`);

// First paragraphs by note id, for the `updated_at` they were read at.
const paragraphs = new Map();
// Bodies being read, by note id. One the host has to fetch renders the view
// again when it arrives, so each is asked for once.
const reading = new Map();
// How long a render waits for bodies before it shows titles alone. Bodies
// this device holds arrive well within it.
const BODY_WAIT = 150;
// Records the last "Move" could not move.
let unmoved = 0;
// The last "Remove"'s Undo, on an app older than ui.undo.
let removed = null;

function plural(n, word) {
  return `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;
}

function same(a, b) {
  return String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
}

function frontmatterEnd(body) {
  const m = /^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/.exec(body);
  return m ? m[0].length : 0;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
// A day in words right before a link, as the app's note_links.ts reads it.
const DAY_MONTH = new RegExp(`(?<![\\p{L}\\p{N}])(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}(?:,?\\s+(\\d{4}))?\\s*$`, "iu");
const MONTH_DAY = new RegExp(`(?<![\\p{L}\\p{N}])${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\s*$`, "iu");

// The day a daily note's title names, or null.
function titleDay(title) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(title.trim());
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3]);
  return d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : null;
}

// How the workspace writes dates (workspace.dateFormat); the view reads it
// before each draw.
let dateFormat = "day_month";
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n) => String(n).padStart(2, "0");

// A day as the app writes it in running text: "21 Nov" or "Nov 21", with
// the year when it isn't this year's; the numeric formats always have it.
function dayLabel(day) {
  const [d, m, y] = [day.getDate(), day.getMonth(), day.getFullYear()];
  if (dateFormat === "dmy") return `${two(d)}/${two(m + 1)}/${y}`;
  if (dateFormat === "mdy") return `${two(m + 1)}/${two(d)}/${y}`;
  if (dateFormat === "iso") return `${y}-${two(m + 1)}-${two(d)}`;
  const label = dateFormat === "month_day" ? `${SHORT_MONTHS[m]} ${d}` : `${d} ${SHORT_MONTHS[m]}`;
  return y === new Date().getFullYear() ? label : `${label} ${y}`;
}

// Links as their words: the alias, else a daily note's day in the
// workspace's date format, else the title. A bare link to a daily note
// right after its day in words adds nothing.
function linkWords(text) {
  return text.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/!?\[\[([^\]|#]*)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_, title, alias, at, all) => {
    if (alias?.trim()) return alias.trim();
    const day = titleDay(title.replace(/\\$/, ""));
    if (!day) return title;
    const before = all.slice(0, at);
    const same = (m, date, month, year) => m && +date === day.getDate() && MONTHS.indexOf(month.slice(0, 3).toLowerCase()) === day.getMonth() && (!year || +year === day.getFullYear());
    const dm = DAY_MONTH.exec(before);
    const md = MONTH_DAY.exec(before);
    if (same(dm, dm?.[1], dm?.[2], dm?.[3]) || same(md, md?.[2], md?.[1], md?.[3])) return "\0";
    return dayLabel(day);
  }).replace(/\s*\0/g, "");
}

// The first block of text after the frontmatter and any heading, without
// Markdown, link syntax or tags.
function firstParagraph(body) {
  const source = String(body || "");
  const blocks = source.slice(frontmatterEnd(source))
    .replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?(\n[ \t]*\1[^\n]*|$(?![\s\S]))/gm, "")
    .split(/\r?\n[ \t]*\r?\n/);
  for (const block of blocks) {
    const lines = block.split(/\r?\n/).filter((l) => l.trim() && !/^\s*#{1,6}(\s|$)/.test(l) && !/^\s*([-*_])(\s*\1){2,}\s*$/.test(l));
    // Code spans keep their links as typed.
    const text = lines.join(" ").split(/(`+[^`]*?`+)/).map((part, i) => (i % 2 ? part : linkWords(part))).join("")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/^\s*([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/gm, "")
      .replace(/(^|\s)#[\w/-]+/g, "$1")
      .replace(/[*_~`>]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (text) return text;
  }
  return "";
}

function tagged(note) {
  return (note.tags || []).some((t) => same(t, TAG));
}

function categoryOf(note) {
  return String(note.category || "").trim().toLowerCase();
}

function isPage(note) {
  return tagged(note) && SECTIONS.some(([id]) => id === categoryOf(note));
}

function memoryNote(notes) {
  return notes.filter((n) => same(n.title, MEMORY)).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))[0] || null;
}

// The "System" folder's id, or null in an app from before notes.systemFolder.
function systemFolder() {
  return Promise.resolve().then(() => aquamarine.notes.systemFolder()).catch(() => null);
}

async function createMemory(body) {
  const folder = await systemFolder();
  return aquamarine.notes.create(folder ? { title: MEMORY, body, parent_id: folder } : { title: MEMORY, body });
}

let filingMemory = null;

// Moves a memory note still at the top level, from before the "System" folder,
// into it. One the person put in another folder stays there.
function fileMemory(notes) {
  const memory = memoryNote(notes);
  if (filingMemory || !memory || memory.parent_id || memory.locked) return filingMemory;
  filingMemory = systemFolder()
    .then((folder) => folder && aquamarine.notes.update(memory.id, { parent_id: folder }))
    .catch(() => {})
    .finally(() => { filingMemory = null; });
  return filingMemory;
}

function sorted(notes, section) {
  if (section === "year") return notes.sort((a, b) => String(b.title).localeCompare(String(a.title), undefined, { numeric: true }));
  return notes.sort((a, b) => String(a.title).localeCompare(String(b.title), undefined, { sensitivity: "base", numeric: true }));
}

// The note's first paragraph, or null while its body is still to come.
function paragraphOf(note) {
  const known = paragraphs.get(note.id);
  return known && known.at === note.updated_at && known.dates === dateFormat ? known : null;
}

// Reads the bodies of `notes` that have no current paragraph, waiting at
// most BODY_WAIT. A locked note (no key on this device) has no body to read.
function readParagraphs(notes) {
  const reads = notes.filter((n) => n && !n.locked && !paragraphOf(n)).map((note) => {
    if (!reading.has(note.id)) {
      reading.set(note.id, aquamarine.notes.get(note.id).then((page) => {
        if (page.body != null) paragraphs.set(note.id, { at: page.updated_at, dates: dateFormat, text: firstParagraph(page.body), long: page.body.length > MEMORY_LIMIT });
      }, () => {}).finally(() => reading.delete(note.id)));
    }
    return reading.get(note.id);
  });
  return reads.length ? Promise.race([Promise.all(reads), new Promise((done) => setTimeout(done, BODY_WAIT))]) : null;
}

// Index ----------------------------------------------------------------------

// What the index opens with: the memory note's first paragraph. Phase 3's
// per-member "About me" goes here for a workspace with more than one member,
// where the assistant skips the memory note; the SDK tells neither yet.
function introduction(memory) {
  if (!memory) return null;
  const read = paragraphOf(memory);
  const long = read?.long ? html`<p class="muted">The assistant reads the first 2,000 characters.</p>` : null;
  return html`<p class="ext-lede"><button type="button" class="personal-memory" data-note="${memory.id}">${read?.text || "Open your memory note"}</button></p>${long}`;
}

// A page the last update changed has a dot until it is opened from here,
// so its row opens it through an action that records the open.
function row(note, unread) {
  const read = paragraphOf(note);
  const para = read?.text ? html`<span class="personal-para">${read.text}</span>` : null;
  const title = html`<strong>${note.title || "Untitled"}</strong>`;
  if (!unread.has(note.id)) return html`<li><button type="button" class="ext-item personal-row" data-note="${note.id}">${title}${para}</button></li>`;
  const dot = html`<span class="personal-dot" title="Changed by the daily update"><span class="sr-only">changed by the daily update</span></span>`;
  return html`<li><button type="button" class="ext-item personal-row" data-action="open_page" data-value="${note.id}"><span class="personal-row-head">${title}${dot}</span>${para}</button></li>`;
}

// The pages the last run changed that have not been opened from here since.
function unreadPages(status, saved) {
  const run = status?.last_run;
  if (!run?.changed?.length) return new Set();
  const opened = saved.opened?.run === run.id ? saved.opened.ids : [];
  return new Set(run.changed.map((c) => c.note_id).filter((id) => !opened.includes(id)));
}

// Whether Update now may start a run. A second run started while one is due,
// running or has changes waiting would write the same pages again.
function updatable(status) {
  return !!status?.enabled && !status.ai_off && !status.due && status.last_run?.status !== "running" && !status.waiting;
}

// The "Update Personal pages" workflow's state, from `workflows.status`.
// `undefined` means the status could not be read, such as offline, and the
// block is left out. Changes its runs proposed that wait for the person add
// a text button.
function updateStatus(status) {
  if (status === undefined) return null;
  const count = status?.waiting || 0;
  const waiting = count
    ? html` <button type="button" class="ext-link" data-action="review_changes">${count === 1 ? "1 change waiting" : `${count.toLocaleString()} changes waiting`}</button>`
    : "";
  const link = (action, label) => html` <button type="button" class="ext-link" data-action="${action}">${label}</button>`;
  // A switch in the heading row, and at most a short state line under it.
  const on = status.set_up && status.enabled;
  const toggle = on
    ? { on: true, label: "Pause", action: "turn_off" }
    : status.set_up
      ? { on: false, label: "Resume", action: "turn_on" }
      : { on: false, label: "Turn on", action: "turn_on", confirm: "Turn on the daily update?", body: "Once a day, sends the notes you changed to your AI model and updates these pages. You can undo each update." };
  const block = (text, extra = "") => ui.section("Daily update", text || waiting ? html`<p class="personal-status">${text ?? ""}${extra}${waiting}</p>` : null, { toggle });
  if (status.ai_off) return ui.section("Daily update", html`<p class="personal-status">Needs AI, which is off.</p>`, { action: { label: "Open Settings", action: "ai_settings" } });
  if (!on) return block(null);
  const last = status.last_run;
  if (last?.status === "running") return block("Updating now.");
  if (status.due && status.runs_on === "device") return block("Runs the next time the app is open.");
  if (last?.status === "failed") return block(`Last update failed: ${String(last.error || "no reason given").replace(/\.$/, "")}.`);
  if (last?.status === "cancelled") return block("The last update was stopped.");
  if (last?.status === "done" && last.changed?.length) {
    // The waiting link already opens the run's changes.
    const text = html`Changed ${plural(last.changed.length, "page")} ${ui.date(last.at, { relative: true })}.`;
    return block(text, html`${last.undoable ? link("undo_run", "Undo") : ""}${count ? "" : link("review_changes", "Show changes")}`);
  }
  if (last?.status === "done") return block(html`Last run ${ui.date(last.at, { relative: true })}`);
  return block(null);
}

// "Undid 3 changes", or "Undid 2 of 3. Health was edited since."
function undoToast(undone, failed) {
  if (!failed.length) return undone ? `Undid ${plural(undone, "change")}` : "Nothing left to undo";
  const titles = [...new Set(failed.map((f) => f.title || "A page"))].join(", ");
  const why = failed.every((f) => /edited/i.test(f.reason))
    ? `${titles} ${failed.length === 1 ? "was" : "were"} edited since.`
    : `Not undone: ${titles}. ${failed[0].reason}`;
  return `Undid ${undone.toLocaleString()} of ${(undone + failed.length).toLocaleString()}. ${why}`;
}

// The SDK reads only Personal's own records, so People's are reached by
// opening People.
// `close` is null when People can't be read, such as with "No other
// extensions" chosen.
function closePeople(close) {
  if (!close?.length) return null;
  return ui.section("People close to you", html`<ul class="ext-rows">${close.map((p) =>
    html`<li><button type="button" class="ext-item" data-action="open_person" data-value="${p.id}">${ui.avatar({ name: p.name }, { size: "small" })}<span class="ext-item-text"><strong>${p.name}</strong><span class="muted">${p.label}</span></span></button></li>`)}</ul>`);
}

function moveNotice(old) {
  const pages = old.pages.length + old.briefing.length;
  if (!pages && !old.relationships.length) return null;
  const failed = unmoved ? ` ${plural(unmoved, "page")} could not be moved last time.` : "";
  const move = pages ? html`Move ${plural(pages, "old page")} into notes.${failed} <button type="button" class="ext-link" data-action="move">Move</button>` : "";
  const copy = old.relationships.length ? html`${pages ? " " : ""}${plural(old.relationships.length, "old relationship")} to copy into People. <button type="button" class="ext-link" data-go="relationships">Show</button>` : "";
  return html`<p class="ext-notice">${move}${copy}</p>`;
}

const pageList = ui.list({
  id: "personal",
  placeholder: "Search personal notes",
  text: (note) => [note.title, paragraphOf(note)?.text]
});

// What the index shows around its notes, and the search it was last drawn for.
let surroundings = null;
let drawnSearch = "";

function loadSurroundings() {
  // Offline, the index still lists the notes this device has synced.
  const none = { pages: [], relationships: [], briefing: [] };
  return Promise.all([
    oldRecords().catch(() => none),
    aquamarine.workflows.status(WORKFLOW).catch(() => undefined),
    // An app from before workspace.dateFormat has no such method.
    Promise.resolve().then(() => aquamarine.workspace.dateFormat()).catch(() => "day_month"),
    // Unsynced, such as offline, the block is left out.
    solo().then((alone) => (alone ? loadAsked().then((asked) => unanswered(asked).length) : 0)).catch(() => 0),
    Promise.resolve().then(() => aquamarine.people.closeness()).catch(() => null)
  ]);
}

function indexPage(notes, old, status, unread, left, close) {
  const mine = notes.filter(isPage);
  const { items, active: searching, toolbar } = pageList.apply(mine);
  const sections = SECTIONS.map(([id, label]) => [label, sorted(items.filter((n) => categoryOf(n) === id), id)]).filter(([, of]) => of.length);
  const memory = memoryNote(notes);
  const always = (label, action) => ({ label, action, collapse: "always" });
  const menu = ui.overflowMenu([
    { label: "New page", icon: "plus", action: "new_page", key: "n", primary: true, collapse: "never" },
    ...(memory ? [] : [always("Write memory note", "write_memory")]),
    ...(updatable(status) ? [always("Update now", "update_now")] : []),
    // workflows.open needs the workflow set up.
    ...(status?.set_up ? [always("Daily update settings", "review_changes")] : []),
    always("Folder for new pages", "folder_settings")
  ]);
  const groups = sections.length
    ? sections.map(([label, of]) => ui.section(label, html`<ul class="ext-rows ext-rows-no-dividers personal-rows">${of.map((n) => row(n, unread))}</ul>`, { count: of.length.toLocaleString() }))
    : mine.length ? empty("Nothing matches", { label: "Clear", action: pageList.clearAction }) : empty("No notes tagged personal yet");
  // A search shows only what it found.
  const alone = searching && mine.length;
  const intro = alone ? "" : html`${moveNotice(old)}${introduction(memory)}`;
  const side = alone ? "" : html`<aside class="ext-side personal-side">${closePeople(close)}${questionsBlock(left)}${updateStatus(status)}</aside>`;
  return html`<header><h1>Personal</h1><div class="actions">${menu}</div></header>` + toolbar +
    html`<div class="ext-split"><div class="ext-main personal-main">${intro}${groups}</div>${side}</div>`;
}

function relationshipsPage(relationships) {
  const rows = relationships.map((r) => {
    const since = r.data.since ? `, since ${r.data.since}` : "";
    const summary = r.data.summary ? html`<p class="personal-para">${r.data.summary}</p>` : null;
    return html`<li class="personal-copy"><p class="personal-copy-head">${ui.recordLink(r.data.ref)}<button type="button" class="ext-link" data-action="remove_relationship" data-value="${r.id}">Remove</button></p><p class="muted">${r.data.kind}${since}</p>${summary}</li>`;
  });
  const list = rows.length ? html`<ul class="ext-rows ext-rows-no-dividers personal-rows">${rows}</ul>` : empty("Nothing left to copy");
  return html`${back()}<header><h1>Old relationships</h1></header>` +
    html`<div class="ext-reading"><p>Open each person, choose Edit and copy these under "What they are to you", then remove them here.</p>${list}</div>`;
}

// Folder for new pages ---------------------------------------------------------

// The host's refusal of a parent that is deleted, archived or not a folder.
const NOT_A_FOLDER = "That isn't a folder.";

function notAFolder(e) {
  return String(e?.message || e).includes(NOT_A_FOLDER);
}

// Where `state` exists, what Personal saves (the folder for new pages, the
// pages filed and opened, the questions asked) follows the person to each of
// their devices; an older app keeps it on this device.
function stored() {
  return aquamarine.state || aquamarine.settings;
}

// What is saved, or nothing before this device has synced, such as offline.
function savedValues() {
  return stored().get().catch(() => ({}));
}

// `set` replaces everything saved, so each write starts from the saved values.
// Writes go one at a time, so filing pages and opening one don't drop each other's change.
let saving = Promise.resolve();
function save(changes) {
  const run = saving.then(async () => stored().set({ ...(await stored().get()), ...changes }));
  saving = run.catch(() => {});
  return run;
}

// Questions asked later, one at a time, as a row in Today's tray. Each
// answer is appended to the memory note under the question's heading, where
// the assistant and the daily workflow read it. Edit freely: an id that was
// answered is not asked again, and a new id is asked in its turn.
const QUESTIONS = [
  { id: "people", heading: "People who matter", text: "Who are the people you see or talk to most?", placeholder: "Sam, my sister; Ana from work" },
  { id: "home", heading: "Where I live", text: "What city or town do you live in?", placeholder: "Leeds, in a flat near the canal" },
  { id: "work", heading: "Work or study", text: "What do you do for work or study?", placeholder: "Nursing degree, second year" },
  { id: "health", heading: "Health and exercise", text: "How do you usually stay active?", placeholder: "Swim twice a week, walk to work" },
  { id: "hobbies", heading: "Hobbies", text: "What do you do in your free time?", placeholder: "Climbing, baking, old sci-fi films" },
  { id: "places", heading: "Places I go", text: "Which places do you go to most often?", placeholder: "Climbing gym, the library on Elm St" },
  { id: "goals", heading: "Goals this year", text: "What is one thing you want to finish this year?", placeholder: "Run a half marathon in October" },
  { id: "dislikes", heading: "Things I avoid", text: "What do you try to avoid or dislike?", placeholder: "Early meetings, loud restaurants" },
  { id: "planning", heading: "How I plan", text: "How do you like to plan your day?", placeholder: "Three tasks each morning, on paper" },
  { id: "food", heading: "Food", text: "What do you usually eat, or not eat?", placeholder: "Vegetarian, no coriander" },
  { id: "upcoming", heading: "Coming up", text: "What date or event is coming up for you?", placeholder: "Sister's wedding, 14 March" },
  { id: "learning", heading: "Learning now", text: "What are you learning at the moment?", placeholder: "Spanish, about 20 minutes a day" }
];
// One question a day for the first week after the first one, then one a week.
const DAILY_DAYS = 7;
const WEEK = 7;

function localDate(at = new Date()) {
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
}

function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000);
}

// The question to show today, or null. `asked` is { first, shown, answered,
// answeredOn }: the day the first one was shown, the day the last one was,
// the ids answered and the day of the last answer. A question shown today
// stays until it is answered; one answer a day at most.
function questionFor(asked, today) {
  const next = QUESTIONS.find((q) => !(asked.answered || []).includes(q.id));
  if (!next || asked.answeredOn === today) return null;
  if (!asked.first || asked.shown === today) return next;
  const due = daysBetween(asked.first, today) < DAILY_DAYS || daysBetween(asked.shown, today) >= WEEK;
  return due ? next : null;
}

async function loadAsked() {
  return (await stored().get()).questions || {};
}

function saveAsked(asked) {
  return save({ questions: asked });
}

function unanswered(asked) {
  return QUESTIONS.filter((q) => !(asked.answered || []).includes(q.id));
}

// An app from before workspace.solo has no such method, and shows no questions.
function solo() {
  return Promise.resolve().then(() => aquamarine.workspace.solo()).catch(() => false);
}

async function offerQuestion() {
  const asked = await loadAsked();
  const today = localDate();
  const question = questionFor(asked, today);
  if (!question) return;
  if (asked.shown !== today) await saveAsked({ ...asked, first: asked.first || today, shown: today });
  aquamarine.tray.offer({
    id: question.id, text: question.text, placeholder: question.placeholder, solo: true,
    answer: (text) => answerQuestion(question, text)
  });
}

const LOCKED = "The memory note is locked on this device. Unlock it and try again.";

// The lines of `## heading` in the memory note, up to the next heading of
// level 1 or 2, or null.
function headingRange(body, heading) {
  const lines = body.split("\n");
  const start = lines.findIndex((l) => /^##\s/.test(l) && same(l.slice(2), heading));
  if (start < 0) return null;
  const next = lines.findIndex((l, i) => i > start && /^#{1,2}\s/.test(l));
  return { lines, start, end: next < 0 ? lines.length : next };
}

function answerIn(body, heading) {
  const range = headingRange(body, heading);
  return range ? range.lines.slice(range.start + 1, range.end).join("\n").trim() : "";
}

// The body with `answer` under the heading in place of what was there, the
// section added at the end when missing, or removed when `answer` is empty.
function withAnswer(body, heading, answer) {
  const section = answer ? [`## ${heading}`, "", answer, ""] : [];
  const range = headingRange(body, heading);
  if (!range) return answer ? (body.trim() ? `${body.trimEnd()}\n\n${section.join("\n")}` : section.join("\n")) : body;
  return [...range.lines.slice(0, range.start), ...section, ...range.lines.slice(range.end)].join("\n").replace(/\n{3,}/g, "\n\n");
}

// Two fields saved close together would each read the note before the
// other wrote it, so writes go one at a time.
let writing = Promise.resolve();
function saveAnswer(question, text, { append = false } = {}) {
  const run = writing.then(() => writeAnswer(question, String(text || "").trim(), append));
  writing = run.catch(() => {});
  return run;
}

// Links to People records in an answer, `[words](aquamarine:people/<id>)`.
const PERSON_LINK = /\[((?:\\.|[^\]\\])*)\]\((aquamarine:people\/[A-Za-z0-9_-]+)\)/g;
const unescape = (label) => label.replace(/\\(.)/g, "$1");

function linksIn(text) {
  return [...text.matchAll(PERSON_LINK)].map((m) => ({ text: unescape(m[1]), href: m[2] }));
}

// The answer as the Questions page shows it, links as their words.
function plainAnswer(text) {
  return text.replace(PERSON_LINK, (_, label) => unescape(label));
}

// Links the first plain mention of each name, as typed, outside any link.
function linkNames(text, names) {
  let out = text;
  for (const { text: words, href } of names) {
    if (!words) continue;
    const word = new RegExp(`(^|[^\\p{L}\\p{N}])(${words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?![\\p{L}\\p{N}])`, "u");
    const parts = out.split(/(\[(?:\\.|[^\]\\])*\]\([^)]*\))/);
    const at = parts.findIndex((part, i) => i % 2 === 0 && word.test(part));
    if (at < 0) continue;
    parts[at] = parts[at].replace(word, (_, before, name) => `${before}[${name.replace(/[[\]\\]/g, "\\$&")}](${href})`);
    out = parts.join("");
  }
  return out;
}

function unlinkNames(text, hrefs) {
  return text.replace(PERSON_LINK, (link, label, href) => (hrefs.includes(href) ? unescape(label) : link));
}

async function writeAnswer(question, answer, append) {
  const memory = memoryNote(await aquamarine.notes.list());
  if (!memory) {
    if (answer) await createMemory(withAnswer("", question.heading, answer));
  } else {
    const current = await aquamarine.notes.get(memory.id);
    if (current.body == null) throw new Error(LOCKED);
    // The tray can't show what the heading already holds, so it adds to it.
    // The Questions page shows links as their words, so an edit there keeps
    // the links whose words are still in it.
    const before = answerIn(current.body, question.heading);
    const kept = plainAnswer(before) === answer ? before : linkNames(answer, linksIn(before));
    const body = withAnswer(current.body, question.heading, append ? (before ? `${before}\n\n${answer}` : answer) : kept);
    if (body !== current.body) await aquamarine.notes.update(memory.id, { body });
  }
  const asked = await loadAsked();
  const answered = asked.answered || [];
  if (answer && !answered.includes(question.id)) await saveAsked({ ...asked, answered: [...answered, question.id], answeredOn: localDate() });
  if (!answer && answered.includes(question.id)) await saveAsked({ ...asked, answered: answered.filter((id) => id !== question.id) });
}

async function answerQuestion(question, text) {
  if (!String(text || "").trim()) throw new Error("Write an answer first");
  // Another device may have answered it since this one offered it.
  if (!unanswered(await loadAsked()).includes(question)) {
    aquamarine.tray?.withdraw();
    throw new Error("That question was already answered");
  }
  await saveAnswer(question, text, { append: true });
  if (question.id === "people") await proposePeople(question, text);
  aquamarine.tray?.withdraw();
}

// Lists the people in the answer in Today's tray for adding to People. An
// app without people.propose, or the scope option "No other extensions",
// leaves the answer in the memory note only.
async function proposePeople(question, text) {
  if (!aquamarine.people?.propose) return;
  const memory = memoryNote(await aquamarine.notes.list().catch(() => []));
  const body = memory ? (await aquamarine.notes.get(memory.id).catch(() => null))?.body ?? "" : "";
  const places = ["Where I live", "Places I go"].map((h) => plainAnswer(answerIn(body, h))).filter(Boolean);
  await Promise.resolve().then(() => aquamarine.people.propose(text, { id: question.id, places })).catch(() => false);
}

// After Add the names in the answer link to their People records; after
// Undo the links go back to plain words.
function linkAnswer({ id, added, undone }) {
  const question = QUESTIONS.find((q) => q.id === id);
  if (!question) return Promise.resolve();
  const run = writing.then(async () => {
    const memory = memoryNote(await aquamarine.notes.list());
    if (!memory) return;
    const current = await aquamarine.notes.get(memory.id);
    if (current.body == null) return;
    const before = answerIn(current.body, question.heading);
    const after = Array.isArray(added) ? linkNames(before, added) : Array.isArray(undone) ? unlinkNames(before, undone) : before;
    if (after !== before) await aquamarine.notes.update(memory.id, { body: withAnswer(current.body, question.heading, after) });
  });
  writing = run.catch(() => {});
  return run;
}

function questionsBlock(left) {
  if (!left) return null;
  return html`<p class="section"><button type="button" class="ext-link personal-ask" data-go="questions">Answer ${plural(left, "question")} about you</button></p>`;
}

// Every question, each answer read back from the memory note into its field.
// `body` is null while the note is locked on this device.
function questionsPage(body, memory) {
  const head = html`${back()}<header><h1>Questions</h1>` +
    (memory ? html`<div class="actions"><button type="button" class="btn-quiet small" data-note="${memory.id}">Open memory note</button></div>` : "") + html`</header>`;
  if (body === null) return head + html`<p class="muted">The memory note is locked on this device.</p>`;
  const fields = QUESTIONS.map((q) => ui.writingField(`answer_${q.id}`, plainAnswer(answerIn(body, q.heading)), { action: "answer_question", label: q.text, placeholder: q.placeholder, maxLength: 4000 }));
  return head + html`<div class="ext-reading personal-questions">${fields}</div>`;
}

// "ok", "removed" when it was deleted or archived, or "unknown" offline.
async function folderState(id) {
  try {
    const page = await aquamarine.notes.get(id);
    return page.kind === "folder" && !page.archived_at ? "ok" : "removed";
  } catch (e) {
    return /not found/i.test(String(e?.message || e)) ? "removed" : "unknown";
  }
}

function settingsPage(folder, state) {
  const removed = state === "removed";
  const problem = removed ? html`<small class="ext-field-error" role="alert">The folder was removed. Pick another.</small>` : null;
  const field = html`<label class="ext-field${removed ? " invalid" : ""}"><span>Folder for new pages</span>${ui.notePicker("folder", removed ? "" : folder, { kind: "folder" })}<small>With none, new pages go in the System folder. Existing pages stay where they are.</small>${problem}</label>`;
  return ui.formPage({ back: { label: "Personal", go: "" }, title: "Personal settings", action: "save_settings", fields: [field] });
}

function createdBy(run) {
  return (run?.changed || []).filter((c) => c.created).map((c) => c.note_id);
}

let filing = null;

// Moves the pages tagged personal that the last run made, at the top level or
// in "System", into the
// folder for new pages, or the "System" folder when none is picked or the picked
// one was removed. It runs on this device, so it moves end-to-end
// encrypted notes too. `filed` remembers what was moved for the run, so a
// page moved back out stays out, and a change the device saves after the run
// ended is still filed.
function fileNewPages(notes, status) {
  const run = status?.last_run;
  if (filing || !run || run.status === "running") return filing;
  filing = (async () => {
    const saved = await stored().get();
    const filed = saved.filed?.run === run.id ? saved.filed.ids : [];
    const made = new Set(createdBy(run).filter((id) => !filed.includes(id)));
    const fresh = notes.filter((n) => made.has(n.id) && tagged(n));
    if (!fresh.length) return;
    // A run's new note lands in "System" when it names no folder, or at the top level from an older server.
    const system = await systemFolder();
    const moving = fresh.filter((n) => !n.parent_id || n.parent_id === system);
    if (!moving.length) return;
    const folder = saved.folder && (await folderState(saved.folder)) !== "removed" ? saved.folder : system;
    if (!folder) return;
    for (const n of moving) if (n.parent_id !== folder) await aquamarine.notes.update(n.id, { parent_id: folder });
    await save({ filed: { run: run.id, ids: [...filed, ...moving.map((n) => n.id)] } });
  })().catch(() => {}).finally(() => { filing = null; });
  return filing;
}

// Conversion -----------------------------------------------------------------

async function oldRecords() {
  const [pages, relationships, briefing] = await Promise.all([PAGES, RELATIONSHIPS, BRIEFING].map((c) => aquamarine.records.list(c, { limit: 500 })));
  return { pages, relationships, briefing };
}

function frontmatter(category) {
  return `---\ntags: [${TAG}]\ncategory: ${category}\n---\n`;
}

function pageBody(page, section, titles) {
  const d = page.data;
  const sources = [];
  const records = [];
  for (const ref of [...new Set([...(d.sources || []), ...(d.refs || [])])]) {
    const note = NOTE_REF.exec(ref);
    if (note && titles.has(note[1])) sources.push(`- [[${titles.get(note[1])}]]`);
    else if (!note && RECORD_REF.test(ref)) records.push(`- [${ref.split("/")[0]}](aquamarine:${ref})`);
    else if (String(ref).trim()) sources.push(`- ${String(ref).trim()}`);
  }
  return [
    frontmatter(section).trimEnd(),
    d.summary ? d.summary.trim() : "",
    d.body ? d.body.trim() : "",
    records.length ? `## About\n\n${records.join("\n")}` : "",
    sources.length ? `## Sources\n\n${sources.join("\n")}` : ""
  ].filter(Boolean).join("\n\n") + "\n";
}

// Whether a note titled `title` already holds exactly `body`: the copy an
// earlier Move made before the record's delete failed.
async function copied(notes, title, body) {
  for (const note of notes.filter((n) => same(n.title, title) && !n.locked)) {
    if ((await aquamarine.notes.get(note.id)).body === body) return true;
  }
  return false;
}

// Each record is deleted only once its note has saved.
async function move() {
  const old = await oldRecords();
  const notes = await aquamarine.notes.list();
  const titles = new Map(notes.map((n) => [n.id, n.title]));
  let failed = 0;
  for (const page of old.pages) {
    try {
      const section = SECTIONS.some(([id]) => id === page.data.section) ? page.data.section : "theme";
      const body = pageBody(page, section, titles);
      if (!(await copied(notes, page.data.title, body))) await aquamarine.notes.create({ title: page.data.title, body });
      await aquamarine.records.delete(PAGES, page.id);
    } catch {
      failed++;
    }
  }
  for (const brief of old.briefing) {
    try {
      const text = String(brief.data.body || "").trim();
      const memory = memoryNote(notes);
      if (!memory) notes.push(await createMemory(`${text}\n`));
      else {
        const current = await aquamarine.notes.get(memory.id);
        if (current.body == null) throw new Error("locked");
        if (!current.body.includes(text)) await aquamarine.notes.update(memory.id, { body: `${current.body.trimEnd()}\n\n${text}\n` });
      }
      await aquamarine.records.delete(BRIEFING, brief.id);
    } catch {
      failed++;
    }
  }
  unmoved = failed;
}

// View -----------------------------------------------------------------------

aquamarine.views.register({
  id: "personal",
  name: "Personal",
  icon: "book",
  wide: true,
  async render({ path }) {
    if (path === "questions") {
      if (!(await solo())) return html`${back()}<header><h1>Questions</h1></header>`;
      const memory = memoryNote(await aquamarine.notes.list());
      return questionsPage(memory ? (await aquamarine.notes.get(memory.id)).body ?? null : "", memory);
    }
    if (path === "relationships") return relationshipsPage((await oldRecords()).relationships);
    if (path === "settings") {
      const { folder } = await savedValues();
      return settingsPage(folder || "", folder ? await folderState(folder) : "ok");
    }
    // A draw for new search text keeps the rest of the page as it was, so
    // typing doesn't ask the server for the workflow each time.
    if (!surroundings || pageList.search === drawnSearch) surroundings = loadSurroundings();
    drawnSearch = pageList.search;
    const [notes, saved, [old, status, dates, left, close]] = await Promise.all([aquamarine.notes.list(), savedValues(), surroundings]);
    dateFormat = dates;
    fileNewPages(notes, status);
    fileMemory(notes);
    await readParagraphs([memoryNote(notes), ...notes.filter(isPage)]);
    return indexPage(notes, old, status, unreadPages(status, saved), left, close);
  },
  async action(name, data) {
    // A removed folder means no folder: the page goes at the top level.
    if (name === "new_page") {
      const page = { title: "Untitled", body: `${frontmatter("theme")}\n` };
      const { folder } = await savedValues();
      const note = await aquamarine.notes.create(folder ? { ...page, parent_id: folder } : page).catch((e) => {
        if (folder && notAFolder(e)) return aquamarine.notes.create(page);
        throw e;
      });
      aquamarine.workspace.open(`page/${note.id}`);
      return;
    }
    if (name === "folder_settings") return { go: "settings" };
    if (name === "answer_question") {
      const question = QUESTIONS.find((q) => Object.hasOwn(data, `answer_${q.id}`));
      if (!question) throw new Error("That question was removed");
      await saveAnswer(question, data[`answer_${question.id}`]);
      return;
    }
    if (name === "save_settings") {
      const folder = typeof data.folder === "string" && data.folder ? data.folder : null;
      if (folder && (await folderState(folder)) !== "ok") throw new Error(NOT_A_FOLDER);
      // Pages already made, the last run's too, stay where they are.
      const run = (await aquamarine.workflows.status(WORKFLOW).catch(() => null))?.last_run;
      await save({ folder, ...(run && { filed: { run: run.id, ids: createdBy(run) } }) });
      return { go: "", toast: "Saved" };
    }
    if (name === "open_page" && data.value) {
      const id = String(data.value);
      const run = (await aquamarine.workflows.status(WORKFLOW).catch(() => null))?.last_run;
      if (run) {
        // Offline the page still opens; it is marked read once this device syncs.
        const saved = await savedValues();
        const opened = saved.opened?.run === run.id ? saved.opened.ids : [];
        if (!opened.includes(id)) await save({ opened: { run: run.id, ids: [...opened, id] } }).catch(() => {});
      }
      aquamarine.workspace.open(`page/${id}`);
      return;
    }
    if (name === "undo_run") {
      const { undone, failed } = await aquamarine.workflows.undoLast(WORKFLOW);
      return { go: "", toast: undoToast(undone, failed) };
    }
    if (name === "write_memory") {
      const note = await createMemory("");
      aquamarine.workspace.open(`page/${note.id}`);
      return;
    }
    // People's list filters live inside People, so this opens its list unfiltered.
    if (name === "open_person" && /^[\w-]+$/.test(String(data.value))) {
      aquamarine.workspace.open(`ext/people/people/${data.value}`);
      return;
    }
    if (name === "move") {
      await move();
      return { go: "" };
    }
    if (name === "remove_relationship" && data.value) {
      const rel = await aquamarine.records.get(RELATIONSHIPS, String(data.value));
      // Where notes are end-to-end encrypted the server takes no new plain
      // record, so a removal it would refuse to put back is not made.
      try {
        await aquamarine.records.update(RELATIONSHIPS, rel.id, {});
      } catch (e) {
        throw new Error(`Not removed, because it could not be put back: ${e?.message || e}`);
      }
      await aquamarine.records.delete(RELATIONSHIPS, rel.id);
      const putBack = async () => {
        await aquamarine.records.create(RELATIONSHIPS, rel.data, { tags: rel.tags || [], id: rel.id });
        return { go: "relationships" };
      };
      // An app older than ui.undo runs the Undo through "undo_remove".
      const undo = ui.undo ? ui.undo(putBack) : (removed = putBack, { action: "undo_remove" });
      return { go: "relationships", toast: { text: "Removed relationship", undo } };
    }
    if (name === "undo_remove" && removed) {
      const run = removed;
      removed = null;
      return run();
    }
    // `ensure` sets the workflow up, or resumes it when paused.
    if (name === "turn_on") {
      await aquamarine.workflows.ensure(WORKFLOW);
      return { go: "" };
    }
    if (name === "turn_off") {
      // An app from before workflows.pause pauses it in Settings, Workflows.
      if (typeof aquamarine.workflows.pause !== "function") return void (await aquamarine.workflows.open(WORKFLOW));
      await aquamarine.workflows.pause(WORKFLOW);
      return { go: "" };
    }
    if (name === "update_now") {
      await aquamarine.workflows.run(WORKFLOW);
      return { go: "", toast: "Updating your Personal pages" };
    }
    if (name === "review_changes") {
      await aquamarine.workflows.open(WORKFLOW);
      return;
    }
    if (name === "ai_settings") {
      await aquamarine.workspace.open("settings/behaviour");
      return;
    }
  }
});

// An app from before tray.offer has no tray, and asks nothing.
if (aquamarine.tray) offerQuestion().catch(() => {});
aquamarine.events.on("people", (data) => { linkAnswer(data || {}).catch(() => {}); });
// Synced records changed, such as a person close to you or the workflow's run.
aquamarine.events.on("change", () => { surroundings = null; });
