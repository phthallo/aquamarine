// Studio: a library of reference images, moodboards, palettes, commissions,
// planned posts and characters, each a part of one tab.
// Paths: "<part>" (its list), "<part>/new", "<part>/<id>", "<part>/<id>/edit",
// and a bare "<id>", which a link or a calendar event opens.
//
// Every planned post keeps one calendar event linked to its record;
// `syncPosts` brings them in line, so a post added over MCP gets one too.
const { html } = aquamarine.ui;

const PARTS = [
  { id: "library", label: "Library", collection: "references", singular: "reference" },
  { id: "boards", label: "Moodboards", collection: "boards", singular: "moodboard" },
  { id: "palettes", label: "Palettes", collection: "palettes", singular: "palette" },
  { id: "commissions", label: "Commissions", collection: "commissions", singular: "commission" },
  { id: "posts", label: "Posts", collection: "posts", singular: "post" },
  { id: "characters", label: "Characters", collection: "characters", singular: "character" }
];
const PART_IDS = new Set(PARTS.map((p) => p.id));
const BOARD_IMAGES = 40;
// The title of the canvas the "Moodboard" blueprint adds.
const BLUEPRINT_BOARD = "Moodboard";
// Canvas ids kept in the 4 KB saved state, newest last.
const ADOPTED_KEPT = 60;
const CARD = 320;
const CARD_GAP = 20;
const BOARD_COLUMNS = 4;
const POST_MINUTES = 15;
// The caption workflow looks at today and the next two days.
const CAPTION_DAYS = 3;
const DAY_MS = 86_400_000;
const LIST_LIMIT = 500;
// calendar.list without a record returns at most this many events.
const EVENT_LIST_LIMIT = 200;
const SETTLE_MS = 2000;
const CHANGE_GAP_MS = 60_000;

const POST_STATUS = { draft: "Draft", ready: "Ready", posted: "Posted" };

// Colours -----------------------------------------------------------------

// A code after "#" first, then six digits, then three, so the name "Bee"
// in "Bee f5c518" is not read as #bbeeee.
const HEXES = [/#([0-9a-f]{6}|[0-9a-f]{3})\b/i, /\b([0-9a-f]{6})\b/i, /\b([0-9a-f]{3})\b/i];

// "#1d3557 Navy" from a line such as "Navy 1D3557" or "#fa0".
function colourLine(line) {
  const m = HEXES.map((re) => re.exec(line)).find(Boolean);
  if (!m) return null;
  const digits = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
  const name = (line.slice(0, m.index) + line.slice(m.index + m[0].length)).replace(/[\s,;:|-]+/g, " ").trim().slice(0, 40);
  return `#${digits.toLowerCase()}${name ? ` ${name}` : ""}`;
}

const colours = (record) => (record.data.colors || []).map((line) => ({ hex: line.slice(0, 7), name: line.slice(8) }));

function rgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function luminance(hex) {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function mix(a, b, t) {
  const A = rgb(a);
  const B = rgb(b);
  return `#${A.map((v, i) => Math.round(v + (B[i] - v) * t).toString(16).padStart(2, "0")).join("")}`;
}

function saturation(hex) {
  const [r, g, b] = rgb(hex);
  const top = Math.max(r, g, b);
  return top ? (top - Math.min(r, g, b)) / top : 0;
}

// The app's colour tokens for one scheme from a palette: its lightest or
// darkest colour as the background, the other end as text at 7:1 or more,
// muted text at 4.5:1 or more, and its most saturated colour as the accent.
function schemeTokens(hexes, dark) {
  const byLight = [...hexes].sort((a, b) => luminance(a) - luminance(b));
  const near = dark ? "#000000" : "#ffffff";
  const far = dark ? "#ffffff" : "#000000";
  let bg = dark ? byLight[0] : byLight[byLight.length - 1];
  for (let i = 0; i < 12 && (dark ? luminance(bg) > 0.03 : luminance(bg) < 0.8); i++) bg = mix(bg, near, 0.25);
  let ink = dark ? byLight[byLight.length - 1] : byLight[0];
  for (let i = 0; i < 20 && contrast(ink, bg) < 7; i++) ink = mix(ink, far, 0.2);
  let muted = ink;
  for (let t = 0.05; t < 1; t += 0.05) {
    const c = mix(ink, bg, t);
    if (contrast(c, bg) < 4.5) break;
    muted = c;
  }
  let accent = [...hexes].sort((a, b) => saturation(b) - saturation(a))[0];
  for (let i = 0; i < 12 && contrast(accent, bg) < 3; i++) accent = mix(accent, far, 0.15);
  return {
    bg, surface: mix(bg, ink, 0.03), "surface-2": mix(bg, ink, 0.06), line: mix(bg, ink, 0.18),
    ink, "ink-2": muted, accent, "accent-ink": contrast(accent, "#ffffff") >= contrast(accent, "#000000") ? "#ffffff" : "#000000"
  };
}

const slug = (text) => text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

function cssOf(record) {
  const prefix = slug(record.data.name) || "palette";
  const used = new Set();
  const lines = colours(record).map((c, i) => {
    let key = slug(c.name) || String(i + 1);
    if (used.has(key)) key = `${key}-${i + 1}`;
    used.add(key);
    return `  --${prefix}-${key}: ${c.hex};`;
  });
  return `:root {\n${lines.join("\n")}\n}\n`;
}

// An Adobe swatch exchange file (.ase), which Photoshop, Illustrator,
// Affinity, Krita and Procreate import.
function aseOf(record) {
  const u16 = (n) => [(n >> 8) & 255, n & 255];
  const u32 = (n) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
  const f32 = (x) => {
    const view = new DataView(new ArrayBuffer(4));
    view.setFloat32(0, x);
    return [...new Uint8Array(view.buffer)];
  };
  const blocks = colours(record).map((c) => {
    const name = `${c.name || c.hex}\0`;
    const chars = [];
    for (let i = 0; i < name.length; i++) chars.push(...u16(name.charCodeAt(i)));
    const [r, g, b] = rgb(c.hex).map((v) => v / 255);
    const body = [...u16(name.length), ...chars, 82, 71, 66, 32, ...f32(r), ...f32(g), ...f32(b), ...u16(2)];
    return [...u16(1), ...u32(body.length), ...body];
  });
  const bytes = [65, 83, 69, 70, ...u16(1), ...u16(0), ...u32(blocks.length), ...blocks.flat()];
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return `data:application/octet-stream;base64,${btoa(text)}`;
}

// Swatches draw from classes, as a view's HTML keeps no style attributes:
// each colour shown gets one, and the sheet is replaced when the set grows.
const BASE_CSS = `
.studio-swatches { display: flex; flex-wrap: wrap; gap: 12px; margin: 0 0 16px; padding: 0; list-style: none; }
.studio-swatches li { display: grid; gap: 4px; width: 96px; }
.studio-swatch { display: block; height: 64px; border-radius: var(--radius); border: 1px solid var(--line); background: var(--studio-swatch); }
.studio-strip { display: inline-flex; vertical-align: middle; margin-right: 8px; }
.studio-strip .studio-swatch { width: 16px; height: 16px; border-radius: 0; }
.studio-strip .studio-swatch:first-child { border-radius: var(--radius-sm) 0 0 var(--radius-sm); }
.studio-strip .studio-swatch:last-child { border-radius: 0 var(--radius-sm) var(--radius-sm) 0; }
.studio-hex { font-family: var(--font-mono, monospace); font-size: var(--text-sm); color: var(--ink-2); }
.studio-nav { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin: 4px 0 16px; }
.studio-nav .ext-tabs { flex: 999 1 auto; min-width: 0; margin: 0; }
.studio-nav .ext-toggle { flex: none; margin-left: auto; }
.studio-css { overflow-x: auto; padding: 12px; border-radius: var(--radius); background: var(--surface-2); font-family: var(--font-mono, monospace); font-size: var(--text-sm); white-space: pre; }
`;
const shownHexes = new Set();
let sheetSize = -1;
// ui.style takes at most 32 KB; past this many colours a swatch shows the
// default fill and its hex code still reads.
const MAX_SWATCHES = 500;
function swatchClass(hex) {
  if (shownHexes.size < MAX_SWATCHES) shownHexes.add(hex);
  return `studio-swatch studio-c-${hex.slice(1)}`;
}
function flushSwatches() {
  if (shownHexes.size === sheetSize) return;
  sheetSize = shownHexes.size;
  aquamarine.ui.style(BASE_CSS + [...shownHexes].map((h) => `.studio-c-${h.slice(1)} { --studio-swatch: ${h}; }`).join("\n"));
}

const strip = (record) => html`<span class="studio-strip" aria-hidden="true">${colours(record).slice(0, 8).map((c) => html`<span class="${swatchClass(c.hex)}"></span>`)}</span>${colours(record).length} colours`;

function paletteDetail(record) {
  const swatches = html`<ul class="studio-swatches">${colours(record).map((c) => html`<li><span class="${swatchClass(c.hex)}"></span>${c.name ? html`<strong>${c.name}</strong>` : ""}<span class="studio-hex">${c.hex}</span></li>`)}</ul>`;
  const notes = record.data.notes ? html`<p>${record.data.notes}</p>` : "";
  const tags = (record.tags || []).length ? html`<p>${record.tags.map((t) => aquamarine.ui.tag(t))}</p>` : "";
  return html`${swatches}${tags}${notes}${aquamarine.ui.section("CSS", html`<pre class="studio-css">${cssOf(record)}</pre>`)}`;
}

// Commissions and posts -----------------------------------------------------

function money(amount, currency) {
  if (typeof amount !== "number") return "";
  try {
    return currency ? new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount) : amount.toLocaleString();
  } catch {
    return `${amount.toLocaleString()} ${currency}`;
  }
}

const dayText = (iso) => (iso ? new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");
const timeText = (iso) => new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const joined = (...parts) => parts.filter(Boolean).join(" · ");

function postEvent(data) {
  const start = Date.parse(data.post_at);
  if (!Number.isFinite(start)) return null;
  return {
    title: `Post: ${data.title}`, all_day: false, location: data.where || "",
    starts_at: new Date(start).toISOString(), ends_at: new Date(start + POST_MINUTES * 60_000).toISOString()
  };
}

const sameEvent = (e, attrs) => e.title === attrs.title && (e.location || "") === attrs.location && Date.parse(e.starts_at) === Date.parse(attrs.starts_at);

async function syncPosts() {
  const posts = await aquamarine.records.list("posts", { limit: LIST_LIMIT });
  const events = await aquamarine.calendar.list();
  // A full page may leave events out, so each post then asks for its own.
  const whole = events.length < EVENT_LIST_LIMIT;
  for (const post of posts) {
    const mine = whole ? events.filter((e) => e.record_id === post.id) : await aquamarine.calendar.list({ record_id: post.id });
    const attrs = postEvent(post.data);
    const keep = attrs ? mine[0] : null;
    for (const e of mine) if (e !== keep) await aquamarine.calendar.delete(e.id);
    if (attrs && !keep) await aquamarine.calendar.create({ ...attrs, record_id: post.id });
    else if (attrs && !sameEvent(keep, attrs)) await aquamarine.calendar.update(keep.id, attrs);
  }
  // Events whose post was deleted elsewhere, when both lists are whole.
  if (whole && posts.length < LIST_LIMIT) {
    const ids = new Set(posts.map((p) => p.id));
    for (const e of events) if (e.record_id && !ids.has(e.record_id)) await aquamarine.calendar.delete(e.id).catch(() => {});
  }
}

// One pass at a time, and at most one waiting.
let chain = Promise.resolve();
let waiting = null;
function reconcile() {
  if (waiting) return waiting;
  waiting = chain.then(async () => {
    waiting = null;
    await syncPosts().catch(() => {});
    await syncBoards().catch(() => {});
  });
  chain = waiting.catch(() => null);
  return waiting;
}

// "change" fires on any synced change, so a pass waits for the burst to
// settle and runs at most once a minute.
let settleTimer = null;
let lastPass = 0;
aquamarine.events.on("change", () => {
  if (settleTimer) return;
  settleTimer = setTimeout(() => {
    settleTimer = null;
    lastPass = Date.now();
    reconcile().catch(() => {});
  }, Math.max(SETTLE_MS, lastPass + CHANGE_GAP_MS - Date.now()));
});
reconcile().catch(() => {});

// Moodboards ----------------------------------------------------------------

async function boardImages(tag) {
  const refs = await aquamarine.records.list("references", tag ? { tag, limit: BOARD_IMAGES } : { limit: BOARD_IMAGES });
  return refs.filter((r) => typeof r.data.file === "string" && r.data.file);
}

// The canvas with a file card for each image not already on it, in rows
// under everything there.
function withImages(body, refs) {
  let doc;
  try {
    doc = body && body.trim() ? JSON.parse(body) : {};
  } catch {
    doc = {};
  }
  const nodes = Array.isArray(doc.nodes) ? doc.nodes : [];
  const edges = Array.isArray(doc.edges) ? doc.edges : [];
  const there = new Set(nodes.filter((n) => n && n.type === "file").map((n) => n.file));
  const fresh = refs.filter((r) => !there.has(r.data.file));
  const top = nodes.length ? Math.max(...nodes.map((n) => (Number(n.y) || 0) + (Number(n.height) || 0))) + CARD_GAP * 2 : 0;
  const step = CARD + CARD_GAP;
  fresh.forEach((r, i) => nodes.push({ id: `studio-${r.id}`, type: "file", file: r.data.file, x: (i % BOARD_COLUMNS) * step, y: top + Math.floor(i / BOARD_COLUMNS) * step, width: CARD, height: CARD }));
  return { body: JSON.stringify({ ...doc, nodes, edges }), added: fresh.length };
}

async function newBoard(title, refs) {
  const { body } = withImages("", refs);
  const note = await aquamarine.notes.create({ title, body, kind: "canvas" });
  return note.id;
}

// Undo for a moodboard just made: its canvas goes to the trash, where the
// app's own Undo can bring it back, and its record is deleted.
const unmakeBoard = (boardId, noteId) => aquamarine.ui.undo(async () => {
  await aquamarine.notes.archive(noteId);
  await aquamarine.records.delete("boards", boardId).catch(() => {});
  return { go: "boards" };
});

// The blueprint's canvas, and one an MCP client asked for with
// studio_boards_create, each get what the other lacks: a board record
// without a canvas gets one, and a "Moodboard" canvas no board names gets
// a record.
// A canvas is given a record once: deleting that moodboard keeps the canvas,
// and it is not listed again. A board is given a canvas once a session, so a
// failed save of its `note_id` does not make a canvas on every pass.
const canvasTried = new Set();
async function syncBoards() {
  const boards = (await aquamarine.records.list("boards", { limit: LIST_LIMIT })).filter((b) => b.data && typeof b.data.title === "string");
  for (const board of boards) {
    if (board.data.note_id || canvasTried.has(board.id)) continue;
    canvasTried.add(board.id);
    const noteId = await newBoard(board.data.title, await boardImages(board.data.tag));
    await aquamarine.records.update("boards", board.id, { note_id: noteId });
    board.data.note_id = noteId;
  }
  // Two devices adopting the same canvas at once each make a record; the
  // oldest stays.
  const named = new Map();
  for (const board of [...boards].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))) {
    const noteId = board.data.note_id;
    if (!noteId) continue;
    if (named.has(noteId)) await aquamarine.records.delete("boards", board.id).catch(() => {});
    else named.set(noteId, board.id);
  }
  const orphans = (await aquamarine.notes.list({ kind: "canvas" })).filter((c) => c.title === BLUEPRINT_BOARD && !named.has(c.id));
  if (!orphans.length) return;
  const state = await aquamarine.state.get();
  const adopted = Array.isArray(state.adopted) ? state.adopted : [];
  const fresh = orphans.filter((c) => !adopted.includes(c.id));
  if (!fresh.length) return;
  await aquamarine.state.set({ ...state, adopted: [...adopted, ...fresh.map((c) => c.id)].slice(-ADOPTED_KEPT) });
  for (const canvas of fresh) await aquamarine.records.create("boards", { title: canvas.title, note_id: canvas.id });
}

async function fillBoard(recordId) {
  const board = await aquamarine.records.get("boards", recordId);
  const note = await aquamarine.notes.get(board.data.note_id);
  const before = note.body || "";
  const { body, added } = withImages(before, await boardImages(board.data.tag));
  if (!added) return { toast: board.data.tag ? `Every library image tagged ${board.data.tag} is on it` : "The newest library images are on it" };
  await aquamarine.notes.update(note.id, { body });
  const undo = aquamarine.ui.undo(async () => {
    await aquamarine.notes.update(note.id, { body: before });
    return { toast: "Took the images off" };
  });
  return { toast: { text: added === 1 ? "Added 1 image" : `Added ${added} images`, undo } };
}

// The tab --------------------------------------------------------------------

const crud = (part, def) => aquamarine.ui.crud({
  id: part.id, name: part.label, icon: "star", collection: part.collection, singular: part.singular,
  base: part.id, register: false, switcher: false, ...def
});
const parts = {
  library: crud(PARTS[0], {
    views: ["gallery", "table"], tags: true,
    subtitle: (r) => joined(r.data.kind && r.data.kind[0].toUpperCase() + r.data.kind.slice(1), r.data.credit),
    actions: (r) => (r.data.file ? [{ label: "Start a moodboard", icon: "plus", action: "studio:board-from", value: r.id }] : [])
  }),
  boards: crud(PARTS[1], {
    subtitle: (r) => (r.data.tag ? `Images tagged ${r.data.tag}` : "The newest images"),
    async beforeSave(values) {
      if (values.note_id) return values;
      return { ...values, note_id: await newBoard(values.title, await boardImages(values.tag)) };
    },
    afterSave: (r, { created }) => (created ? { text: "Made a moodboard", undo: unmakeBoard(r.id, r.data.note_id) } : null),
    detail: (r) => html`<p>${r.data.note_id ? aquamarine.ui.note(r.data.note_id, "Open moodboard") : ""}</p><p class="muted">${r.data.tag ? `Library images tagged ${r.data.tag} go on it.` : "The newest library images go on it."} Move, resize and add to them on the canvas.</p>`,
    actions: (r) => [{ label: "Add new library images", icon: "refresh", action: "studio:board-fill", value: r.id }]
  }),
  palettes: crud(PARTS[2], {
    tags: true,
    subtitle: strip,
    beforeSave(values) {
      const lines = [];
      for (const line of values.colors || []) {
        const colour = colourLine(line);
        if (!colour) throw new Error(`"${line}" has no hex colour, such as #1d3557`);
        lines.push(colour);
      }
      return { ...values, colors: lines };
    },
    detail: paletteDetail,
    actions: (r) => [
      { label: "Save as theme", icon: "star", action: "studio:theme", value: r.id },
      { label: "Download CSS", icon: "download", action: "studio:css", value: r.id },
      { label: "Download swatches (.ase)", icon: "download", action: "studio:ase", value: r.id },
      { label: "Copy to a note", icon: "file", action: "studio:note", value: r.id }
    ]
  }),
  commissions: crud(PARTS[3], {
    views: ["board", "table"], group: "status",
    subtitle: (r) => joined(r.data.due && `Due ${dayText(r.data.due)}`, money(r.data.price, r.data.currency), r.data.deposit_paid && "Deposit paid"),
    sorts: [{ id: "due", label: "Due", key: (r) => r.data.due || "9999" }, { id: "recent", label: "Recently changed", key: (r) => r.updated_at, desc: true }]
  }),
  posts: crud(PARTS[4], {
    views: ["list", "board"], group: "status",
    defaults: { status: "draft" },
    subtitle: (r) => joined(r.data.post_at && timeText(r.data.post_at), r.data.where, POST_STATUS[r.data.status]),
    sorts: [{ id: "soon", label: "Post date", key: (r) => r.data.post_at || "" }, { id: "recent", label: "Recently changed", key: (r) => r.updated_at, desc: true }],
    actions: (r) => (r.data.status === "posted" ? [] : [{ label: "Mark as posted", icon: "check", action: "studio:posted", value: r.id }])
  }),
  characters: crud(PARTS[5], {
    views: ["gallery", "list"],
    subtitle: (r) => r.data.role || ""
  })
};

// A bare record id, from a link or a calendar event, opens in its part.
const partOfRecord = new Map();
async function locate(recordId) {
  if (partOfRecord.has(recordId)) return partOfRecord.get(recordId);
  for (const part of PARTS) {
    const found = await aquamarine.records.get(part.collection, recordId).then(() => true, () => false);
    if (found) {
      partOfRecord.set(recordId, part.id);
      return part.id;
    }
  }
  return null;
}

async function render({ path, size }) {
  let [part, ...rest] = String(path || "").split("/");
  if (!part) part = PARTS[0].id;
  if (!PART_IDS.has(part)) {
    const found = await locate(part);
    if (!found) return html`${aquamarine.ui.empty("This was deleted")}`;
    rest = [part, ...rest];
    part = found;
  }
  const inner = rest.join("/");
  // The parts show as tabs over each list, not over a record or a form.
  const onList = !inner || inner.startsWith("as-");
  if (part === "posts" && onList) await reconcile().catch(() => {});
  const body = await parts[part].render({ path: inner, size });
  // One row: the parts as tabs, and the part's "Show as" choice at its end.
  const nav = onList ? html`<div class="studio-nav">${aquamarine.ui.tabs(PARTS.map((p) => ({ label: p.label, go: p.id })), part, { label: "Studio" })}${parts[part].showAs(inner)}</div>` : "";
  const waiting = part === "posts" && onList ? await captionsWaiting() : 0;
  const note = waiting
    ? html`<div class="ext-summary"><span class="muted">Captions skip encrypted posts for now (${waiting === 1 ? "1 post" : `${waiting} posts`})</span><button type="button" class="btn-quiet small" data-action="studio:workflow">Open workflow</button></div>`
    : "";
  flushSwatches();
  return html`${nav}${note}${body}`;
}

// With Posts encrypted end to end, the posts due within the next two days
// that are still without a caption after the caption workflow's last run:
// that run could not read them, and nothing is decrypted on the server.
async function captionsWaiting() {
  const info = await aquamarine.workspace.info().catch(() => null);
  if (!info || !(info.encrypted || []).includes("posts")) return 0;
  const status = await aquamarine.workflows.status("post_prep").catch(() => null);
  // Captions waiting for review mean a run could read the posts.
  if (!status || !status.set_up || !status.last_run || status.waiting > 0) return 0;
  const ran = Date.parse(status.last_run.at);
  const now = Date.now();
  const posts = await aquamarine.records.list("posts", { limit: LIST_LIMIT });
  return posts.filter((p) => {
    const at = Date.parse(p.data.post_at);
    return !p.data.caption && p.data.status !== "posted" && at >= now && at <= now + CAPTION_DAYS * DAY_MS && Date.parse(p.updated_at) < ran;
  }).length;
}

async function act(name, data, ctx) {
  const id = String(data.value || "");
  if (name === "studio:board-from") {
    const ref = await aquamarine.records.get("references", id);
    const noteId = await newBoard(ref.data.title, [ref]);
    const board = await aquamarine.records.create("boards", { title: ref.data.title, note_id: noteId });
    return { go: `boards/${board.id}`, toast: { text: "Made a moodboard", undo: unmakeBoard(board.id, noteId) } };
  }
  if (name === "studio:board-fill") return fillBoard(id);
  if (name === "studio:workflow") {
    await aquamarine.workflows.open("post_prep");
    return {};
  }
  if (name === "studio:posted") {
    const post = await aquamarine.records.get("posts", id);
    const was = post.data.status || null;
    await aquamarine.records.update("posts", id, { status: "posted" });
    const undo = aquamarine.ui.undo(async () => {
      await aquamarine.records.update("posts", id, { status: was });
      return {};
    });
    return { toast: { text: "Marked as posted", undo } };
  }
  if (name.startsWith("studio:") && ["theme", "css", "ase", "note"].includes(name.slice(7))) {
    const palette = await aquamarine.records.get("palettes", id);
    const what = name.slice(7);
    if (what === "theme") {
      const hexes = colours(palette).map((c) => c.hex);
      try {
        await aquamarine.theme.save(palette.data.name, { theme: "system", tokens: { light: schemeTokens(hexes, false), dark: schemeTokens(hexes, true) } });
      } catch (e) {
        const text = /already/i.test(String(e && e.message)) ? `You already have a theme called ${palette.data.name}. Rename the palette or delete that theme first.` : String((e && e.message) || e);
        return { toast: { text, kind: "failed" } };
      }
      return {};
    }
    const file = slug(palette.data.name) || "palette";
    if (what === "css") {
      await aquamarine.files.save(`${file}.css`, `data:text/css,${encodeURIComponent(cssOf(palette))}`);
      return {};
    }
    if (what === "ase") {
      await aquamarine.files.save(`${file}.ase`, aseOf(palette));
      return {};
    }
    const rows = colours(palette).map((c) => `| ${c.name || ""} | \`${c.hex}\` |`).join("\n");
    const note = await aquamarine.notes.create({ title: `${palette.data.name} palette`, body: `| Colour | Hex |\n| --- | --- |\n${rows}\n\n\`\`\`css\n${cssOf(palette)}\`\`\`\n` });
    const undo = aquamarine.ui.undo(async () => {
      await aquamarine.notes.archive(note.id);
      return {};
    });
    return { toast: { text: `Made the note ${note.title}`, undo } };
  }
  const part = String(ctx.path || "").split("/")[0];
  if (PART_IDS.has(part)) return parts[part].action(name, data, ctx);
}

aquamarine.views.register({ id: "studio", name: "Studio", icon: "star", render, action: act });

aquamarine.commands.register({
  id: "captions",
  name: "Draft captions for the next posts",
  async run() {
    await aquamarine.workflows.ensure("post_prep");
    await aquamarine.workflows.run("post_prep");
  }
});
