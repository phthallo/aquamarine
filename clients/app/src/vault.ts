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
//   <vault>/.aquamarine/sections.json sidebar sections and the paths in each
//   <vault>/.aquamarine/index.json    which file holds which page, and the
//                                     hash of what was written to it

import { isNote, type Store } from "./store";
import type { LocalFs } from "./platform";
import type { Page, Task } from "./types";

const META = ".aquamarine";
const TASK_FILES: Record<string, string> = { inbox: "Tasks/Inbox.md", planned: "Tasks/Planned.md", done: "Tasks/Done.md" };
const APPEARANCE = ["theme", "accent", "font", "density", "theme_tokens", "themes", "time_format", "week_start", "start_page"];
const FRONTMATTER = /^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/;
const PRIORITY = ["", "🔽", "🔼", "⏫"];

interface IndexEntry { path: string; hash: string; updated_at?: string }
// `account` is the workspace the folder belongs to; `sections` is the hash
// of the sections.json last written.
interface Index { pages: Record<string, IndexEntry>; account?: string; sections?: string }

const LEGACY_PATH_KEY = "vault_path";
const pathKey = (account: string) => `vault_path:${account}`;
interface SectionEntry { id?: string; name?: string; items?: string[] }

export function fileName(title: string | null | undefined) {
  return (title || "").replace(/[\\/:*?"<>|]/g, "-").trim() || "Untitled";
}

// "Folder/Parent/Title.md", as the server's vault export names it. Sections
// have no folder on disk.
export function pagePath(page: Page, pages: Map<string, Page>, used = new Map<string, number>()) {
  const parts: string[] = [];
  for (let p: Page | undefined = page; p; p = p.parent_id ? pages.get(p.parent_id) : undefined) {
    if (parts.length > 50) break;
    if (p.kind !== "section") parts.unshift(fileName(p.title));
  }
  let path = parts.join("/") + ".md";
  const key = path.toLowerCase();
  const count = (used.get(key) || 0) + 1;
  used.set(key, count);
  if (count > 1) path = path.replace(/\.md$/, ` (${count}).md`);
  return path;
}

// A page body with frontmatter: the page's own, or one made from its fields.
export function pageMarkdown(page: Page) {
  const body = page.body || "";
  if (FRONTMATTER.test(body)) return body;
  const lines: string[] = [];
  if (page.tags?.length) lines.push("tags:", ...page.tags.map((t) => `  - ${t}`));
  if (page.icon) lines.push(`icon: ${page.icon}`);
  if (page.category) lines.push(`category: ${page.category}`);
  if (page.date) lines.push(`date: ${page.date}`);
  if (page.updated_at) lines.push(`updated: ${page.updated_at.slice(0, 10)}`);
  return lines.length ? `---\n${lines.join("\n")}\n---\n${body}` : body;
}

// Sidebar sections have no directory, so which top-level folders and notes
// each one groups is kept as vault paths: "Work" for a folder, "Ideas.md"
// for a note.
export function sectionsFile(pages: Map<string, Page>, written: Record<string, IndexEntry>) {
  const sections = [...pages.values()]
    .filter((p) => p.kind === "section")
    .sort((a, b) => ((a.position as number) ?? 0) - ((b.position as number) ?? 0) || a.title.localeCompare(b.title));
  return sections.map((section) => ({
    id: section.id,
    name: section.title,
    items: [...pages.values()]
      .filter((p) => p.parent_id === section.id)
      .map((p) => (p.kind === "folder" ? pagePath(p, pages).replace(/\.md$/, "") : written[p.id]?.path))
      .filter((path): path is string => !!path)
      .sort()
  }));
}

// One task as a line the Obsidian Tasks plugin reads.
export function taskLine(task: Task) {
  const bits = [`- [${task.status === "done" ? "x" : " "}] ${task.title}`];
  for (const t of task.tags || []) bits.push(`#${t}`);
  if (task.priority && PRIORITY[task.priority]) bits.push(PRIORITY[task.priority]);
  if (task.scheduled_at) bits.push(`⏳ ${task.scheduled_at.slice(0, 10)}`);
  if (task.due_on) bits.push(`📅 ${task.due_on}`);
  if (task.completed_at) bits.push(`✅ ${task.completed_at.slice(0, 10)}`);
  return bits.join(" ");
}

export function hash(text: string) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export class Vault extends EventTarget {
  store: Store;
  // The platform's folder access; null means the app runs where it has
  // none, and the vault stays off.
  fs: LocalFs | null;
  busy = false;
  error: string | null = null;
  mirroredAt: Date | null = null;
  private queued = false;
  private unwatch: (() => void) | null = null;
  private cached: Index | null = null;

  constructor(store: Store, fs: LocalFs | null) {
    super();
    this.store = store;
    this.fs = fs;
  }

  get available() { return this.fs != null; }
  get enabled() { return this.available && this.path != null; }

  // Each workspace has its own folder. A path saved before that, under the
  // one shared key, goes to the workspace open when it is first read.
  get path() {
    const account = this.store.accountId;
    if (!account) return null;
    const legacy = this.store.read(LEGACY_PATH_KEY);
    if (legacy != null) {
      if (this.store.read(pathKey(account)) == null) this.store.write(pathKey(account), legacy);
      this.store.write(LEGACY_PATH_KEY, null);
    }
    return this.store.read(pathKey(account));
  }

  // Uses `path` as this workspace's folder, making it when it is missing.
  // A folder another workspace mirrors into is refused, since mirroring
  // this one there would remove that workspace's notes.
  async open(path: string) {
    const account = this.store.accountId;
    if (!account) throw new Error("Open a workspace first");
    const owner = await this.ownerOf(path);
    if (owner && owner !== account) throw new Error("That folder belongs to another workspace. Choose a different one.");
    await this.fs!.mkdir(path);
    this.store.write(pathKey(account), path);
    this.follow();
    this.changed();
    await this.run();
  }

  // The workspace id a folder's index names, if it has one.
  private async ownerOf(path: string) {
    try {
      return (JSON.parse(await this.fs!.readText(`${path}/${META}/index.json`)) as Index).account ?? null;
    } catch {
      return null;
    }
  }

  // Points the index cache and the watcher at the open workspace's folder,
  // at launch, after a workspace switch or for a new folder.
  follow() {
    const path = this.path;
    if (path === this.root) return;
    this.root = path;
    this.cached = null;
    this.error = null;
    this.mirroredAt = null;
    this.watch();
  }

  // Called on every store change; coalesces into one run after the current.
  schedule() {
    if (!this.enabled) { this.follow(); return; }
    if (this.store.syncing) return;
    if (this.busy) { this.queued = true; return; }
    this.run();
  }

  // Pull first so an edit in the folder is not overwritten by the mirror.
  // A workspace switch during the run stops it before it writes anything
  // more, so one workspace's records never land in another's folder.
  async run() {
    if (!this.enabled || this.busy) return;
    this.follow();
    this.busy = true;
    this.error = null;
    const generation = this.store.generation;
    try {
      const index = await this.index();
      if (index.account !== this.store.accountId) throw new Error("This folder belongs to another workspace. Choose a different one in Settings.");
      await this.adoptIds();
      await this.pull();
      if (this.store.stale(generation)) return;
      await this.mirror(generation);
      this.mirroredAt = new Date();
    } catch (e) {
      this.error = (e as Error)?.message || String(e);
    } finally {
      this.busy = false;
      this.changed();
      if (this.queued) { this.queued = false; this.run(); }
    }
  }

  watch() {
    this.unwatch?.();
    this.unwatch = this.root ? this.fs?.watch?.(this.root, () => this.schedule()) || null : null;
  }

  changed() { this.dispatchEvent(new Event("change")); }

  // Files -------------------------------------------------------------------

  // The folder this run works in, fixed when it starts.
  private root: string | null = null;

  file(rel: string) { return rel ? `${this.root}/${rel}` : this.root!; }

  async index(): Promise<Index> {
    if (this.cached) return this.cached;
    try {
      this.cached = JSON.parse(await this.fs!.readText(this.file(`${META}/index.json`)));
    } catch {
      this.cached = { pages: {} };
    }
    this.cached!.pages ||= {};
    this.cached!.account ??= this.store.accountId ?? undefined;
    return this.cached!;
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
    await this.fs!.mkdir(this.file(META));
    await this.fs!.writeText(this.file(`${META}/index.json`), JSON.stringify(this.cached, null, 2));
  }

  // Writes a file when its content differs from the last write.
  async put(rel: string, text: string, entry?: IndexEntry | null) {
    if (entry && entry.hash === hash(text)) return false;
    const dir = rel.includes("/") ? this.file(rel.slice(0, rel.lastIndexOf("/"))) : null;
    if (dir) await this.fs!.mkdir(dir);
    await this.fs!.writeText(this.file(rel), text);
    return true;
  }

  // Store → folder ----------------------------------------------------------

  async mirror(generation = this.store.generation) {
    const store = this.store;
    const index = await this.index();
    const pages = new Map<string, Page>([...store.pages.values()].filter((p) => !p.archived_at).map((p) => [p.id, p]));
    // The page list leaves bodies out; fetch the ones not seen yet.
    for (const page of pages.values()) {
      if (page.body != null || !isNote(page)) continue;
      const full = await store.api.page(page.id);
      if (store.stale(generation)) return;
      store.pages.set(page.id, { ...page, ...full });
      pages.set(page.id, store.pages.get(page.id)!);
    }
    const used = new Map<string, number>();
    const next: Record<string, IndexEntry> = {};
    for (const page of [...pages.values()].filter(isNote).sort((a, b) => a.title.localeCompare(b.title))) {
      const path = pagePath(page, pages, used);
      const text = pageMarkdown(page);
      const old = index.pages[page.id];
      if (old && old.path !== path) await this.fs!.remove(this.file(old.path));
      await this.put(path, text, old?.path === path ? old : null);
      next[page.id] = { path, hash: hash(text), updated_at: page.updated_at };
    }
    if (store.stale(generation)) return;
    for (const [id, old] of Object.entries(index.pages)) {
      if (!next[id]) await this.fs!.remove(this.file(old.path));
    }
    index.pages = next;
    const sections = JSON.stringify(sectionsFile(pages, next), null, 2);
    await this.put(`${META}/sections.json`, sections);
    index.sections = hash(sections);

    const tasks = [...store.tasks.values()].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    for (const [status, rel] of Object.entries(TASK_FILES)) {
      const lines = tasks.filter((t) => t.status === status).map(taskLine);
      await this.put(rel, lines.length ? lines.join("\n") + "\n" : "");
    }
    await this.fs!.mkdir(this.file(META));
    await this.put(`${META}/tasks.json`, JSON.stringify(tasks, null, 2));
    const prefs = store.preferences;
    await this.put(`${META}/layout.json`, JSON.stringify(prefs.layout || {}, null, 2));
    await this.put(`${META}/theme.css`, String(prefs.custom_css || ""));
    await this.put(`${META}/settings.json`, JSON.stringify(Object.fromEntries(APPEARANCE.map((k) => [k, prefs[k]])), null, 2));
    await this.writeIndex();
  }

  // Folder → store ----------------------------------------------------------

  // Reads every note back: a changed one updates its page, an unknown one
  // becomes a page under the page its folder is named after.
  async pull() {
    const store = this.store;
    const index = await this.index();
    let touched = false;
    for (const rel of await this.notes("")) {
      const text = await this.fs!.readText(this.file(rel));
      const entry = Object.entries(index.pages).find(([, e]) => e.path === rel);
      if (entry) {
        const [id, e] = entry;
        if (e.hash === hash(text) || !store.pages.has(id)) continue;
        const page = await store.updatePage(id, { body: text });
        e.hash = hash(pageMarkdown(page));
      } else {
        const parts = rel.split("/");
        const title = parts.pop()!.replace(/\.md$/, "").replace(/ \(\d+\)$/, "");
        const parent = parts.length ? this.parentFor(parts.join("/"), index) : null;
        const page = store.createPage(title, text, parent);
        index.pages[page.id] = { path: rel, hash: hash(text), updated_at: page.updated_at };
      }
      touched = true;
    }
    if (await this.pullSections(index)) touched = true;
    if (touched) await this.writeIndex();
  }

  // Applies an edited sections.json: renames sections, makes the ones with
  // no known id, deletes the ones left out, and moves the listed top-level
  // folders and notes into them. Paths inside a folder are skipped, so the
  // directories stay what decides which folder a note is in. A file that
  // does not parse changes nothing.
  async pullSections(index: Index) {
    let text: string;
    try { text = await this.fs!.readText(this.file(`${META}/sections.json`)); } catch { return false; }
    if (index.sections === undefined || hash(text) === index.sections) return false;
    let listed: SectionEntry[];
    try { listed = JSON.parse(text); } catch { return false; }
    if (!Array.isArray(listed)) return false;

    const store = this.store;
    const active = () => new Map([...store.pages.values()].filter((p) => !p.archived_at).map((p) => [p.id, p]));
    const resolve = (path: string) => {
      if (path.includes("/")) return null;
      const note = Object.entries(index.pages).find(([, e]) => e.path === path)?.[0];
      if (note) return store.serverId(note);
      const pages = active();
      return [...pages.values()].find((p) => p.kind === "folder" && pagePath(p, pages) === `${path}.md`)?.id ?? null;
    };

    // Each page moves once, straight to where the file puts it, so a reply
    // to an earlier move cannot land after a later one.
    const kept = new Set<string>();
    const placed = new Map<string, string>();
    for (const entry of listed) {
      if (!entry || typeof entry !== "object") continue;
      const name = String(entry.name ?? "").trim() || "Section";
      const known = entry.id ? store.pages.get(store.serverId(entry.id)) : undefined;
      let section = known?.kind === "section" && !known.archived_at ? known : null;
      if (!section) section = store.createPage(name, "", null, "section");
      else if (section.title !== name) await store.updatePage(section.id, { title: name });
      kept.add(section.id);
      for (const path of Array.isArray(entry.items) ? entry.items : []) {
        const id = resolve(String(path));
        if (id) placed.set(id, section.id);
      }
    }
    for (const page of active().values()) {
      const target = placed.get(page.id) ?? (page.parent_id && store.pages.get(page.parent_id)?.kind === "section" ? null : undefined);
      if (target !== undefined && target !== page.parent_id) store.movePage(page.id, target);
    }
    // Their pages have moved already, so archiving moves nothing more.
    for (const page of active().values()) {
      if (page.kind === "section" && !kept.has(page.id)) await store.archivePage(page.id);
    }
    return true;
  }

  // The folder a directory stands for, or the note it is named after.
  parentFor(dir: string, index: Index) {
    const pages = this.store.pages;
    const folder = [...pages.values()].find((p) => p.kind === "folder" && !p.archived_at && pagePath(p, pages) === `${dir}.md`);
    return folder?.id ?? Object.entries(index.pages).find(([, e]) => e.path === `${dir}.md`)?.[0] ?? null;
  }

  // Note paths under `dir`, relative to the vault, skipping hidden entries.
  async notes(dir: string): Promise<string[]> {
    const out: string[] = [];
    for (const entry of await this.fs!.readDir(this.file(dir))) {
      if (entry.name.startsWith(".")) continue;
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory) out.push(...await this.notes(rel));
      else if (entry.name.endsWith(".md") && !rel.startsWith("Tasks/")) out.push(rel);
    }
    return out;
  }
}
