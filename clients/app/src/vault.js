// A folder of Markdown files kept level with the workspace, so the notes
// open as an Obsidian vault and the app has them when the server is away.
//
// The server stays the record of truth. After every sync the vault is
// written from the store; a note edited in the folder is read back and
// pushed to the server, and when that push fails the file stays different
// from what was last written, so the next pull tries again.
//
//   <vault>/<Parent>/<Title>.md       pages, folders named after parent pages
//   <vault>/Tasks/{Inbox,Planned,Done}.md   task lists in Obsidian Tasks form
//   <vault>/.aquamarine/tasks.json    every task as the server sends it
//   <vault>/.aquamarine/layout.json   the workspace layout preference
//   <vault>/.aquamarine/theme.css     the workspace's custom CSS
//   <vault>/.aquamarine/settings.json appearance preferences
//   <vault>/.aquamarine/index.json    which file holds which page, and the
//                                     hash of what was written to it

const META = ".aquamarine";
const TASK_FILES = { inbox: "Tasks/Inbox.md", planned: "Tasks/Planned.md", done: "Tasks/Done.md" };
const APPEARANCE = ["theme", "accent", "font", "density", "time_format", "week_start", "start_page"];
const FRONTMATTER = /^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/;
const PRIORITY = ["", "🔽", "🔼", "⏫"];

export function fileName(title) {
  return (title || "").replace(/[\\/:*?"<>|]/g, "-").trim() || "Untitled";
}

// "Parent/Child/Title.md", as the server's vault export names it.
export function pagePath(page, pages, used = new Map()) {
  const parts = [];
  for (let p = page; p; p = pages.get(p.parent_id)) {
    if (parts.length > 50) break;
    parts.unshift(fileName(p.title));
  }
  let path = parts.join("/") + ".md";
  const key = path.toLowerCase();
  const count = (used.get(key) || 0) + 1;
  used.set(key, count);
  if (count > 1) path = path.replace(/\.md$/, ` (${count}).md`);
  return path;
}

// A page body with frontmatter: the page's own, or one made from its fields.
export function pageMarkdown(page) {
  const body = page.body || "";
  if (FRONTMATTER.test(body)) return body;
  const lines = [];
  if (page.tags?.length) lines.push("tags:", ...page.tags.map((t) => `  - ${t}`));
  if (page.icon) lines.push(`icon: ${page.icon}`);
  if (page.category) lines.push(`category: ${page.category}`);
  if (page.date) lines.push(`date: ${page.date}`);
  if (page.updated_at) lines.push(`updated: ${page.updated_at.slice(0, 10)}`);
  return lines.length ? `---\n${lines.join("\n")}\n---\n${body}` : body;
}

// One task as a line the Obsidian Tasks plugin reads.
export function taskLine(task) {
  const bits = [`- [${task.status === "done" ? "x" : " "}] ${task.title}`];
  for (const t of task.tags || []) bits.push(`#${t}`);
  if (PRIORITY[task.priority]) bits.push(PRIORITY[task.priority]);
  if (task.scheduled_at) bits.push(`⏳ ${task.scheduled_at.slice(0, 10)}`);
  if (task.due_on) bits.push(`📅 ${task.due_on}`);
  if (task.completed_at) bits.push(`✅ ${task.completed_at.slice(0, 10)}`);
  return bits.join(" ");
}

export function hash(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export class Vault extends EventTarget {
  // `fs` is the platform's folder access (see platform.js); null means the
  // app runs where it has none, and the vault stays off.
  constructor(store, fs) {
    super();
    this.store = store;
    this.fs = fs;
    this.busy = false;
    this.error = null;
    this.mirroredAt = null;
    this._queued = false;
    this._unwatch = null;
    this._index = null;
  }

  get available() { return this.fs != null; }
  get path() { return this.store.read("vault_path"); }
  get enabled() { return this.available && this.path != null; }

  async open(path) {
    this.store.write("vault_path", path);
    this._index = null;
    await this.fs.mkdir(path);
    this.changed();
    await this.run();
    this.watch();
  }

  close() {
    this._unwatch?.();
    this._unwatch = null;
    this.store.write("vault_path", null);
    this._index = null;
    this.error = null;
    this.mirroredAt = null;
    this.changed();
  }

  // Called on every store change; coalesces into one run after the current.
  schedule() {
    if (!this.enabled || this.store.syncing) return;
    if (this.busy) { this._queued = true; return; }
    this.run();
  }

  // Pull first so an edit in the folder is not overwritten by the mirror.
  async run() {
    if (!this.enabled || this.busy) return;
    this.busy = true;
    this.error = null;
    try {
      await this.adoptIds();
      await this.pull();
      await this.mirror();
      this.mirroredAt = new Date();
    } catch (e) {
      this.error = e?.message || String(e);
    } finally {
      this.busy = false;
      this.changed();
      if (this._queued) { this._queued = false; this.run(); }
    }
  }

  watch() {
    this._unwatch?.();
    this._unwatch = this.fs.watch?.(this.path, () => this.schedule()) || null;
  }

  changed() { this.dispatchEvent(new Event("change")); }

  // Files -------------------------------------------------------------------

  file(rel) { return rel ? `${this.path}/${rel}` : this.path; }

  async index() {
    if (this._index) return this._index;
    try {
      this._index = JSON.parse(await this.fs.readText(this.file(`${META}/index.json`)));
    } catch {
      this._index = { pages: {} };
    }
    this._index.pages ||= {};
    return this._index;
  }

  // A note made from the folder has a local id until the store sends it;
  // the index follows the id the server gave it.
  async adoptIds() {
    const index = await this.index();
    for (const [id, entry] of Object.entries(index.pages)) {
      const real = this.store.serverId(id);
      if (real === id) continue;
      delete index.pages[id];
      index.pages[real] = entry;
    }
  }

  async writeIndex() {
    await this.fs.mkdir(this.file(META));
    await this.fs.writeText(this.file(`${META}/index.json`), JSON.stringify(this._index, null, 2));
  }

  // Writes a file when its content differs from the last write.
  async put(rel, text, entry) {
    if (entry && entry.hash === hash(text)) return false;
    const dir = rel.includes("/") ? this.file(rel.slice(0, rel.lastIndexOf("/"))) : null;
    if (dir) await this.fs.mkdir(dir);
    await this.fs.writeText(this.file(rel), text);
    return true;
  }

  // Store → folder ----------------------------------------------------------

  async mirror() {
    const store = this.store;
    const index = await this.index();
    const pages = new Map([...store.pages.values()].filter((p) => !p.archived_at).map((p) => [p.id, p]));
    // The page list leaves bodies out; fetch the ones not seen yet.
    for (const page of pages.values()) {
      if (page.body != null) continue;
      const full = await store.api.page(page.id);
      store.pages.set(page.id, { ...page, ...full });
      pages.set(page.id, store.pages.get(page.id));
    }
    const used = new Map();
    const next = {};
    for (const page of [...pages.values()].sort((a, b) => a.title.localeCompare(b.title))) {
      const path = pagePath(page, pages, used);
      const text = pageMarkdown(page);
      const old = index.pages[page.id];
      if (old && old.path !== path) await this.fs.remove(this.file(old.path));
      await this.put(path, text, old?.path === path ? old : null);
      next[page.id] = { path, hash: hash(text), updated_at: page.updated_at };
    }
    for (const [id, old] of Object.entries(index.pages)) {
      if (!next[id]) await this.fs.remove(this.file(old.path));
    }
    index.pages = next;

    const tasks = [...store.tasks.values()].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    for (const [status, rel] of Object.entries(TASK_FILES)) {
      const lines = tasks.filter((t) => t.status === status).map(taskLine);
      await this.put(rel, lines.length ? lines.join("\n") + "\n" : "");
    }
    await this.fs.mkdir(this.file(META));
    await this.put(`${META}/tasks.json`, JSON.stringify(tasks, null, 2));
    const prefs = store.preferences;
    await this.put(`${META}/layout.json`, JSON.stringify(prefs.layout || {}, null, 2));
    await this.put(`${META}/theme.css`, prefs.custom_css || "");
    await this.put(`${META}/settings.json`, JSON.stringify(Object.fromEntries(APPEARANCE.map((k) => [k, prefs[k]])), null, 2));
    await this.writeIndex();
  }

  // Folder → store ----------------------------------------------------------

  // Reads every note back: a changed one updates its page, an unknown one
  // becomes a page under the page its folder is named after.
  async pull() {
    const store = this.store;
    const index = await this.index();
    const seen = new Set();
    let touched = false;
    for (const rel of await this.notes("")) {
      seen.add(rel);
      const text = await this.fs.readText(this.file(rel));
      const entry = Object.entries(index.pages).find(([, e]) => e.path === rel);
      if (entry) {
        const [id, e] = entry;
        if (e.hash === hash(text) || !store.pages.has(id)) continue;
        const page = await store.updatePage(id, { body: text });
        e.hash = hash(pageMarkdown(page));
      } else {
        const parts = rel.split("/");
        const title = parts.pop().replace(/\.md$/, "").replace(/ \(\d+\)$/, "");
        const parentPath = parts.length ? parts.join("/") + ".md" : null;
        const parent = parentPath ? Object.entries(index.pages).find(([, e]) => e.path === parentPath)?.[0] : null;
        let page = await store.createPage(title, text);
        if (parent) page = await store.updatePage(page.id, { parent_id: parent });
        index.pages[page.id] = { path: rel, hash: hash(text), updated_at: page.updated_at };
      }
      touched = true;
    }
    if (touched) await this.writeIndex();
  }

  // Note paths under `dir`, relative to the vault, skipping hidden entries.
  async notes(dir) {
    const out = [];
    for (const entry of await this.fs.readDir(this.file(dir))) {
      if (entry.name.startsWith(".")) continue;
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory) out.push(...await this.notes(rel));
      else if (entry.name.endsWith(".md") && !rel.startsWith("Tasks/")) out.push(rel);
    }
    return out;
  }
}
