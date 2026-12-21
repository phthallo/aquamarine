// A folder of Markdown files kept level with the workspace, so the notes
// open as an Obsidian vault and the app has them when the server is away.
//
// The server stays the record of truth. After every sync the vault is
// written from the store; a note edited in the folder is read back and
// pushed to the server, and when that push fails the file stays different
// from what was last written, so the next pull tries again.
//
//   <vault>/<Parent>/<Title>.md       pages, folders named after parent pages
//   <vault>/<name>                    attachments, written from the server only
//   <vault>/Tasks/{Unscheduled,Planned,Done}.md   task lists in Obsidian Tasks form
//   <vault>/.aquamarine/tasks.json    every task as the server sends it
//   <vault>/.aquamarine/layout.json   the workspace layout preference
//   <vault>/.aquamarine/theme.css     the workspace's custom CSS
//   <vault>/.aquamarine/settings.json appearance preferences
//   <vault>/.aquamarine/sections.json sidebar sections and the paths in each
//   <vault>/.aquamarine/index.json    which file holds which page, the hash
//                                     of what was written to it, and the
//                                     hash of the body it was written from
//                                     (never note text); which task each
//                                     list line is
//   <vault>/.aquamarine/adopted/      task lists that were in the folder
//                                     before it joined the workspace or
//                                     its index was lost
//   <vault>/.aquamarine/ink/<kind>-<id>.json  the handwriting on a note or
//                                     task, written from the server only;
//                                     anchored to words of the text, so a
//                                     note edited in the folder keeps it
//
// Each workspace has its own folder. A folder that already has notes keeps
// them: they become pages and stay at their paths.

import { isLocal, type Store } from "./store";
import { isNote } from "./page_kind";
import { onInkChange } from "./ink/feed";
import { handwritingOn } from "./ink/setting";
import type { InkGroup } from "./ink/cache";
import type { DirEntry, LocalFs } from "./platform";
import { notice, undoNote } from "./notify";
import type { Page, Task } from "./types";
import { fileName } from "./note_links";
import { restoredFields } from "./task_restore";
import { isClosed } from "./task_status";
import { isSnoozed } from "./views/task_meta";
import { dayOf, instant } from "./zone";
import { checkboxLine } from "./quick_parse";
import { parseCanvas } from "./canvas/model";

const META = ".aquamarine";
const TASK_FILES: Record<string, string> = { inbox: "Tasks/Unscheduled.md", planned: "Tasks/Planned.md", done: "Tasks/Done.md" };
const TASK_PATHS = new Set(Object.values(TASK_FILES));
const APPEARANCE = ["theme", "accent", "font", "density", "panels", "widget_placement", "theme_tokens", "theme_style", "themes", "time_format", "week_start", "start_page"];
const FRONTMATTER = /^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/;
const PRIORITY = ["", "🔽", "🔼", "⏫"];
// Page bodies fetched at once on the first mirror of a workspace.
const BODY_FETCHES = 6;
const SCHEDULE_DELAY = 300;
const TEMP_SUFFIX = ".aquamarine-tmp";
// A note file read back with almost nothing of what was last written looks
// cut off: emptied, or under this share of a body longer than CUT_MIN.
const CUT_SHARE = 0.2;
const CUT_MIN = 200;
export const EARLIER_VERSION = " (earlier version)";
export const FROM_FOLDER = " (from folder)";
// Past this many differing files, or files that would become new notes,
// none is kept as a new note unasked.
const FROM_FOLDER_UNASKED = 5;
// Past this many notes with no file in one run, none is archived unasked.
const MISSING_UNASKED = 5;

// `title` and `parent` are what the page had when its file was written; a
// file stays at its path until one of them changes. `base` is the hash of
// the page body the file was last written from or read as. That body is the
// base a folder edit is sent on, so a change made elsewhere since then is
// kept as a conflict copy; its text stays in memory (`Vault.bases`), never
// in the folder, which sync tools copy. `body`: that text, as indexes
// written before `base` held it; it is moved to memory on read.
// `plain`: the file holds the base as read, with no frontmatter but the id
// added by the mirror.
// `hash` "": pull matched the file to its note by its `aquamarine-id` line
// alone, as after the index was lost, and has not compared them yet.
// `held`: one of too many such files that differ from their notes, left as
// they are until the person imports them.
interface IndexEntry { path: string; hash: string; updated_at?: string | undefined; title?: string; parent?: string | null; base?: string; body?: string; plain?: boolean; held?: boolean }
// A task list as last written: its hash, which task each line is, and the
// lines that aren't tasks (headings, notes), kept at the top.
interface TaskFile { hash: string; lines: { id: string; text: string }[]; head: string[] }
// `account` is the workspace the folder belongs to. `tasks` is set once the
// task lists in the folder are the ones this app wrote. `sections` is the
// hash of the sections.json last written.
// `files`: the name each attachment was written under, by id.
// `toldArchived`: the files of archived notes last said to be left alone.
// `notices`: what the folder row in Settings lists until it is acted on or
// dismissed. `dismissed`: by kind, the notes or files of a notice
// dismissed, until they change.
// `ink`: the ink files written, by path.
interface Index { pages: Record<string, IndexEntry>; account?: string; tasks?: boolean; taskFiles?: Record<string, TaskFile>; sections?: string; files?: Record<string, string>; ink?: string[]; toldArchived?: string | undefined; notices?: FolderNotice[]; dismissed?: Partial<Record<NoticeKind, string>> }
// `ids`: the notes or files it is about, which an action on it works on.
export interface FolderNotice { kind: NoticeKind; text: string; ids?: string[] }
const noticeKey = (text: string, ids?: string[]) => (ids ? [...ids].sort().join("\n") : text);
type NoticeKind = "differing" | "new" | "missing" | "gone" | "archived" | "earlier";
export const NOTICE_ACTIONS: Partial<Record<NoticeKind, string>> = { differing: "Import as new notes", new: "Import as notes", missing: "Archive those notes", gone: "Remove those files" };
// A folder's index for one workspace, with the index text and the hashes of
// the other files as last written there. An unchanged file is not written
// again: every write wakes the watcher, which would start another run.
interface Held { root: string; account: string; index: Index; text: string | null; written: Map<string, string> }
interface SectionEntry { id?: string; name?: string; items?: string[] }
// A task deleted from a list file, with the tasks of the lines around it
// and the subtasks deleted with it.
interface Deleted { task: Task; prev: string | null; next: string | null; subtasks: Task[] }
// A task line as last recorded, and one as read now; `at` is its place
// among the task lines of list `rel`.
interface OldLine { id: string; text: string; rel: string; at: number; used?: boolean }
interface NewLine { line: TaskLine; text: string; rel: string; at: number; id?: string }

const pathKey = (account: string) => `vault_path:${account}`;
// Set when the person chose to keep a workspace without a folder.
const skipKey = (account: string) => `vault_skipped:${account}`;

export { fileName };

// "Folder/Parent/Title.md", as the server's vault export names it. Sections
// have no folder on disk.
export function pagePath(page: Page, pages: Map<string, Page>, used = new Map<string, number>()) {
  const parts: string[] = [];
  for (let p: Page | undefined = page; p; p = p.parent_id ? pages.get(p.parent_id) : undefined) {
    if (parts.length > 50) break;
    if (p.kind !== "section") parts.unshift(fileName(p.title));
  }
  const ext = page.kind === "canvas" ? CANVAS : ".md";
  let path = parts.join("/") + ext;
  const key = path.toLowerCase();
  const count = (used.get(key) || 0) + 1;
  used.set(key, count);
  if (count > 1) path = `${path.slice(0, -ext.length)} (${count})${ext}`;
  return path;
}

// Pages with a file in the folder: notes as ".md", canvases as ".canvas".
const CANVAS = ".canvas";
const mirrored = (page: Page) => isNote(page) || page.kind === "canvas";
const isCanvasFile = (path: string) => path.endsWith(CANVAS);
const readable = (text: string) => parseCanvas(text) != null;

// The title a file stands for: its name without ".md" or ".canvas" and a trailing " (N)".
function titleFromPath(path: string) {
  return path.slice(path.lastIndexOf("/") + 1).replace(/\.(md|canvas)$/, "").replace(/ \(\d+\)$/, "");
}

function dirOf(path: string) {
  return path.slice(0, Math.max(path.lastIndexOf("/"), 0));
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

// A note file names its page with an `aquamarine-id` key in its frontmatter,
// so a file renamed and rewritten in another app still finds its note. The
// key is the folder's own: it is taken out before a body goes to the store.
// A plain `id` key belongs to the note (Obsidian and Zettelkasten use it),
// unless it names a note of the workspace: versions before 2026-12-04 wrote
// the folder's key as `id`. Such a line is taken out with the folder's own.
const ID_KEY = "aquamarine-id";
const ID_LINE = /^aquamarine-id:[ \t]*(\S*)[ \t]*$/;
const LEGACY_ID_LINE = /^id:[ \t]*(\S*)[ \t]*$/;
const NOTE_ID = /^(local-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// `known`: whether an id is a note's of this workspace, for the legacy key.
export function fileId(text: string, known?: (id: string) => boolean) {
  const lines = FRONTMATTER.exec(text)?.[0].split("\n") ?? [];
  for (const line of lines) {
    const id = ID_LINE.exec(line)?.[1];
    if (id) return id;
  }
  for (const line of lines) {
    const id = LEGACY_ID_LINE.exec(line)?.[1];
    if (id && known?.(id)) return id;
  }
  return null;
}

// The note id in an `id` line an earlier version wrote. It held a UUID; any
// other `id` is the person's own key.
function legacyId(text: string) {
  return FRONTMATTER.exec(text)?.[0].split("\n").map((line) => LEGACY_ID_LINE.exec(line)?.[1]).find((id) => id && NOTE_ID.test(id));
}

// `id`: the note's id, whose legacy `id` line goes too.
export function stripId(text: string, id?: string) {
  const block = FRONTMATTER.exec(text)?.[0];
  if (!block) return text;
  const lines = block.split("\n");
  const kept = lines.filter((line) => !ID_LINE.test(line) && !(id && LEGACY_ID_LINE.exec(line)?.[1] === id));
  if (kept.length === lines.length) return text;
  const rest = text.slice(block.length);
  // A block that held only our key was the folder's.
  return kept.slice(1).some((line) => line.trim() && !/^---[ \t]*$/.test(line)) ? kept.join("\n") + rest : rest;
}

export function withId(text: string, id: string) {
  const plain = stripId(text, id);
  return FRONTMATTER.test(plain) ? plain.replace(/^---[ \t]*\n/, (open) => `${open}${ID_KEY}: ${id}\n`) : `---\n${ID_KEY}: ${id}\n---\n${plain}`;
}

// Sidebar sections have no directory, so which top-level folders and notes
// each one groups is kept as vault paths: "Work" for a folder, "Ideas.md"
// for a note.
export function sectionsFile(pages: Map<string, Page>, written: Record<string, IndexEntry>) {
  const sections = [...pages.values()]
    .filter((p) => p.kind === "section")
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.title.localeCompare(b.title));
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

function wakeDay(task: Task, zone?: string) {
  return task.snoozed_until && isSnoozed(task) ? dayOf(new Date(task.snoozed_until), zone) : null;
}

// One task as a line the Obsidian Tasks plugin reads. A task that others
// wait for (`blocking`) carries its id (🆔), so their ⛔ can name it; a
// snoozed task's wake day is its start date (🛫).
export function taskLine(task: Task, { blocking = false, zone }: { blocking?: boolean; zone?: string | undefined } = {}) {
  // A won't-do task is ticked too, so it reads as closed in other apps.
  const bits = [checkboxLine(task.title, isClosed(task))];
  for (const t of task.tags || []) bits.push(`#${t}`);
  if (task.priority && PRIORITY[task.priority]) bits.push(PRIORITY[task.priority]);
  if (blocking) bits.push(`🆔 ${task.id}`);
  if (task.blocked_by?.length) bits.push(`⛔ ${task.blocked_by.join(",")}`);
  const wakes = wakeDay(task, zone);
  if (wakes) bits.push(`🛫 ${wakes}`);
  if (task.scheduled_at) bits.push(`⏳ ${task.scheduled_at.slice(0, 10)}`);
  if (task.due_on) bits.push(`📅 ${task.due_on}`);
  if (task.completed_at) bits.push(`✅ ${task.completed_at.slice(0, 10)}`);
  return bits.join(" ");
}

export interface TaskLine { title: string; done: boolean; tags: string[]; priority: number; due_on: string | null; scheduled_on: string | null; snoozed_on: string | null; blocked_by: string[] }

// The reverse of taskLine, for a checkbox line in a task list; null for any
// other line.
export function parseTaskLine(line: string): TaskLine | null {
  const m = /^\s*[-*] \[([ xX])\] (.*)$/.exec(line);
  if (!m) return null;
  let rest = m[2];
  const take = (re: RegExp) => {
    const found = re.exec(rest);
    if (found) rest = rest.replace(re, " ");
    return found?.[1];
  };
  take(/✅ (\d{4}-\d{2}-\d{2})/);
  const due = take(/📅 (\d{4}-\d{2}-\d{2})/);
  const scheduled = take(/⏳ (\d{4}-\d{2}-\d{2})/);
  const snoozed = take(/🛫 (\d{4}-\d{2}-\d{2})/);
  take(/🆔 ([\w-]+)/);
  const blockedBy = take(/⛔ ([\w-]+(?:,[\w-]+)*)/);
  let priority = 0;
  for (let i = PRIORITY.length - 1; i > 0; i--) if (take(new RegExp(`(${PRIORITY[i]})`))) { priority = i; break; }
  const tags: string[] = [];
  rest = rest.replace(/(^|\s)#([^\s#]+)/g, (_, space, tag) => { tags.push(tag); return space; });
  const title = rest.replace(/\s+/g, " ").trim();
  if (!title) return null;
  return {
    title, done: m[1] !== " ", tags, priority, due_on: due || null, scheduled_on: scheduled || null,
    snoozed_on: snoozed || null, blocked_by: blockedBy ? blockedBy.split(",") : []
  };
}

// The share of non-blank lines two texts have in common, out of the longer.
function sharedLines(a: string, b: string) {
  const lines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);
  const left = lines(a);
  const right = lines(b);
  const longer = Math.max(left.length, right.length);
  if (!longer) return 0;
  const counts = new Map<string, number>();
  for (const line of left) counts.set(line, (counts.get(line) || 0) + 1);
  let shared = 0;
  for (const line of right) {
    const n = counts.get(line) || 0;
    if (n) { shared++; counts.set(line, n - 1); }
  }
  return shared / longer;
}

// Line endings and trailing newlines, which editors change on save.
function normal(text: string) {
  return text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
}

// The front matter pageMarkdown writes holds only these lines.
const MIRROR_LINE = /^(?:tags:|  - .*|icon: .*|category: .*|date: .*|updated: .*)$/;

// A note file's text without its id line and without front matter the
// mirror wrote, which may be out of date.
function fileBody(text: string, id?: string) {
  const body = stripId(text, id);
  const block = FRONTMATTER.exec(body)?.[0];
  if (!block) return body;
  const inner = block.replace(/\n$/, "").split("\n").slice(1, -1);
  return inner.every((line) => MIRROR_LINE.test(line)) ? body.slice(block.length) : body;
}

// Whether a file holds what the note holds, front matter and line endings aside.
function sameText(text: string, page: Page) {
  const body = normal(page.body ?? "");
  return normal(stripId(text, page.id)) === body || normal(fileBody(text, page.id)) === body;
}

// Whether a file still holds what was last written to it: an editor that
// only changed line endings or trailing newlines made no edit.
function unchanged(text: string, entry: IndexEntry) {
  if (!entry.hash) return false;
  const lines = normal(text);
  return [text, lines, `${lines}\n`].some((t) => hash(t) === entry.hash);
}

function cutOff(before: string, after: string) {
  const was = before.trim().length;
  const now = after.trim().length;
  return was > 0 && (now === 0 || (was > CUT_MIN && now < was * CUT_SHARE));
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
  // A task list that read as cut off, kept past the runs its rewrite wakes.
  notice: string | null = null;
  mirroredAt: Date | null = null;
  // A failed run shows a note; the runs after it stay quiet until one works.
  private failing = false;
  private queued = false;
  // Held files differing from their notes (IndexEntry.held): the paths the
  // person asked to import.
  private importDiffering: Set<string> | null = null;
  // Files that would become new notes, past FROM_FOLDER_UNASKED: the paths
  // the person asked to import.
  private importNew: Set<string> | null = null;
  // Each note's IndexEntry.base text, by page id. Lost when the app quits:
  // a file edited after that, whose note changed elsewhere meanwhile, is
  // kept as a note of its own (see baseOf).
  private bases = new Map<string, string>();
  // Notes with no file, past MISSING_UNASKED: the ids this session told the
  // person about, and those they asked to archive.
  private toldMissing = "";
  private archiveMissing: Set<string> | null = null;
  // Files of notes that are gone, past MISSING_UNASKED: those the person
  // asked to remove.
  private removeGone: Set<string> | null = null;
  // The note pointing to the folder row is shown once per start.
  private alerted = false;
  private keptRoot: string | null = null;
  private runGeneration = 0;
  private unwatch: (() => void) | null = null;
  private watchError: string | null = null;
  // The index of the current folder and workspace, and the one the run
  // going works on, which a workspace or folder change does not replace.
  private held: Held | null = null;
  private work: Held | null = null;
  // The folder changed since its notes were last read.
  private dirty = true;
  // Each directory's entries as first listed in this run, for writeWhole.
  private listed = new Map<string, Promise<DirEntry[]>>();
  // Task lists read back from the folder this run; the mirror rewrites them.
  private editedTasks = new Set<string>();
  // Set while this vault's own change event is out, so the store change it
  // causes does not schedule another run.
  private notifying = false;
  private scheduled: ReturnType<typeof setTimeout> | null = null;
  // The workspace and folder the current run works on.
  private account: string | null;
  private root: string | null = null;
  private home: string | null = null;

  constructor(store: Store, fs: LocalFs | null) {
    super();
    this.store = store;
    this.fs = fs;
    this.account = store.accountId;
    fs?.homeDir?.().then((home) => { this.home = home; this.changed(); }, () => {});
    onInkChange(() => { this.inkStale = true; this.schedule(); });
  }

  // Set until the ink files were written after the last ink change.
  private inkStale = true;

  get available() { return this.fs != null; }
  get path() { return this.account ? this.store.read(pathKey(this.account)) : null; }
  pathFor(account: string) { return this.store.read(pathKey(account)); }

  // The path with the home directory shortened to ~.
  displayPath(path: string | null) {
    if (path && this.fs?.label) return this.fs.label(path);
    if (!path || !this.home) return path;
    const home = this.home.replace(/[\\/]+$/, "");
    return path === home ? "~" : path.startsWith(home + "/") || path.startsWith(home + "\\") ? "~" + path.slice(home.length) : path;
  }
  get enabled() { return this.available && this.path != null; }
  // Desktop workspaces can't be used until they have a folder. Where the
  // folder is optional (the Android app) the person may skip it.
  get needsFolder() { return this.available && this.store.hasWorkspace && this.store.read(pathKey(this.store.accountId!)) == null && !this.skipped; }
  get skipped() { return !!this.fs?.optional && !!this.store.accountId && this.store.read(skipKey(this.store.accountId)) != null; }
  skip() {
    if (!this.fs?.optional || !this.store.accountId) return;
    this.store.write(skipKey(this.store.accountId), "1");
    this.changed();
  }

  // Another workspace on this device whose folder is `path`, holds it or
  // is inside it: either mirror would read the other's notes as its own.
  ownerOf(path: string) {
    const trim = (p: string) => p.replace(/[\\/]+$/, "");
    const within = (inner: string, outer: string) => inner === outer || inner.startsWith(outer + "/") || inner.startsWith(outer + "\\");
    const chosen = trim(path);
    for (const a of this.store.accounts) {
      const saved = a.id === this.store.accountId ? null : this.store.read(pathKey(a.id));
      if (saved == null) continue;
      const other = trim(saved);
      if (within(chosen, other) || within(other, chosen)) return { account: a, same: chosen === other };
    }
    return null;
  }

  // Makes `path` the current workspace's folder. Notes already in it are
  // kept and become pages.
  async open(path: string) {
    const owner = this.ownerOf(path);
    if (owner?.same) throw new Error(`That folder belongs to ${owner.account.name}. Each workspace needs its own folder.`);
    if (owner) throw new Error(`That folder is inside the folder of ${owner.account.name}, or holds it. Each workspace needs its own folder.`);
    this.follow();
    const old = this.path;
    // Keeping the folder also opens its .aquamarine to the app, which the
    // check below reads.
    await this.fs!.keepFolder?.(path);
    // A folder synced from another device names the workspace that wrote
    // it. One no longer listed (deleted, or left) can be taken over.
    const writer = await this.fs!.readText(`${path.replace(/[\\/]+$/, "")}/${META}/index.json`)
      .then((text) => (JSON.parse(text) as Partial<Index>).account)
      .catch(() => undefined);
    const other = writer && writer !== this.store.accountId ? this.store.accounts.find((a) => a.id === writer) : null;
    // A folder refused is not kept for the next start; the grant this
    // session made for it cannot be taken back.
    try {
      if (other) throw new Error(`That folder belongs to ${other.name}. Each workspace needs its own folder.`);
      await this.fs!.mkdir(path);
    } catch (e) {
      if (path !== old) await this.fs!.forgetFolder?.(path).catch(() => {});
      throw e;
    }
    this.store.write(pathKey(this.account!), path);
    this.store.write(skipKey(this.account!), null);
    this.reset();
    if (old && old !== path) await this.fs!.forgetFolder?.(old).catch(() => {});
    this.changed();
    await this.run();
    this.watch();
  }

  private reset() {
    this.held = null;
    this.error = null;
    this.notice = null;
    this.mirroredAt = null;
    this.dirty = true;
    // An action pressed for another folder or workspace.
    this.importDiffering = null;
    this.importNew = null;
    this.bases.clear();
    this.archiveMissing = null;
    this.removeGone = null;
    this.toldMissing = "";
  }

  // Picks up a workspace switch: the folder, index and watcher change with it.
  follow() {
    const id = this.store.accountId;
    if (id === this.account) return;
    this.account = id;
    this.reset();
    if (this.enabled) this.watch();
    else { this.unwatch?.(); this.unwatch = null; this.watchError = null; }
  }

  // Called on every store change and folder event. A burst of them becomes
  // one run, started once they stop or after the current run.
  schedule() {
    if (this.notifying) return;
    if (this.scheduled) clearTimeout(this.scheduled);
    this.scheduled = setTimeout(() => {
      this.scheduled = null;
      this.follow();
      if (!this.enabled || this.store.syncing) return;
      if (this.busy) { this.queued = true; return; }
      this.run();
    }, SCHEDULE_DELAY);
  }

  // Pull first so an edit in the folder is not overwritten by the mirror.
  // A workspace switch during the run stops it before it writes anything
  // more, so one workspace's records never land in another's folder.
  // While this device cannot seal notes, edits in note files are not read
  // in and no note file is written, so the files keep them; task lists,
  // settings and attachments go on as usual.
  async run() {
    if (!this.enabled) return;
    // The store's records are being cleared; the run after the leave reads
    // the folder.
    if (this.store.leaving) { this.dirty = true; return; }
    if (this.busy) { this.queued = true; return; }
    this.busy = true;
    this.error = this.watchError;
    this.root = this.path;
    this.listed.clear();
    const generation = this.store.generation;
    this.runGeneration = generation;
    this.work = null;
    const switched = () => this.stopped();
    try {
      // Once per start, so a folder an earlier version kept is kept by the
      // path it is used by, through the same checks as a folder picked now.
      if (this.keptRoot !== this.root) {
        await this.fs!.keepFolder?.(this.root!);
        this.keptRoot = this.root;
      }
      const work = this.work = await this.load();
      // Each record in the index changes right after its own file write or
      // removal, so the index written here, also after a run stopped or
      // failed part way, describes the files as the run left them.
      try {
        this.followIds(work.index);
        const blocked = await this.store.writeBlocked("pages");
        if (switched()) return;
        // Without a watcher there is no telling when the folder changed.
        const pulled = this.dirty || !this.unwatch || !!this.watchError;
        let read = true;
        if (pulled) {
          this.dirty = false;
          try {
            read = await this.pull(!blocked);
            // The app may be closed before the run ends: what was applied
            // from the folder is recorded first.
            await this.writeIndex(work);
          } catch (e) {
            this.dirty = true;
            throw e;
          }
        }
        if (switched()) return;
        // Note files not yet read are not written over.
        await this.mirror(generation, pulled, !blocked && read);
        if (blocked) {
          this.dirty = true;
          throw new Error(blocked);
        }
        this.mirroredAt = new Date();
        this.failing = false;
      } finally {
        await this.writeIndex(work);
      }
    } catch (e) {
      if (switched()) return;
      this.error = (e as Error)?.message || String(e);
      if (!this.failing) {
        this.failing = true;
        notice({ kind: "failed", text: `Couldn't write to the workspace folder: ${this.error}`, action: { label: "Try again", run: () => { void this.run(); } } });
      }
    } finally {
      this.busy = false;
      this.changed();
      if (this.queued) { this.queued = false; this.run(); }
    }
  }

  watch() {
    this.unwatch?.();
    this.watchError = null;
    this.unwatch = this.fs?.watch?.(
      this.path!,
      () => { this.dirty = true; this.schedule(); },
      (error) => {
        const was = this.watchError;
        this.watchError = error;
        if (error) this.dirty = true;
        if (!this.busy && this.error === was) this.error = error;
        this.changed();
      }
    ) || null;
  }

  changed() {
    this.notifying = true;
    try {
      this.dispatchEvent(new Event("change"));
    } finally {
      this.notifying = false;
    }
  }

  // Files -------------------------------------------------------------------

  file(rel: string) { return rel ? `${this.root}/${rel}` : this.root!; }

  // An index written for another workspace, or none, starts empty: pull
  // matches the files that name a note of this workspace to it and adopts
  // the rest as new. One held for another folder or workspace is not used,
  // nor one whose file another writer changed or removed since.
  private async load(): Promise<Held> {
    const root = this.root!;
    const account = this.account!;
    if (this.held?.root === root && this.held.account === account) {
      const now = await this.readFile(`${META}/index.json`);
      if (now === this.held.text) return this.held;
      // A drive no longer mounted leaves neither its index nor its notes.
      // The held index stays, so the next run finds the drive again.
      if (now === null && Object.keys(this.held.index.pages).length && !(await this.notes("").catch(() => [])).length) {
        throw new Error("The workspace folder has no notes in it. Nothing was changed.");
      }
    }
    // The folder is read with it, also when the watcher saw no change.
    this.dirty = true;
    let index: Index | null = null;
    let text: string | null = null;
    try {
      text = await this.fs!.readText(this.file(`${META}/index.json`));
      index = JSON.parse(text);
    } catch {
      index = null;
    }
    if (!index || index.account !== account) index = { pages: {}, account };
    index.pages ||= {};
    for (const [id, e] of Object.entries(index.pages)) {
      if (e.body == null) continue;
      e.base ??= hash(e.body);
      if (!this.bases.has(id)) this.bases.set(id, e.body);
      delete e.body;
    }
    this.held = { root, account, index, text, written: new Map() };
    this.alert(index);
    return this.held;
  }

  // A note made from the folder has a local id until the store sends it;
  // the index follows the id the server gave it.
  private followIds(index: Index) {
    for (const [id, entry] of Object.entries(index.pages)) {
      if (entry.parent) entry.parent = this.store.serverId(entry.parent);
      const real = this.store.serverId(id);
      if (real === id) continue;
      delete index.pages[id];
      index.pages[real] = entry;
      const base = this.bases.get(id);
      if (base != null) { this.bases.delete(id); this.bases.set(real, base); }
    }
  }

  // The body a note's file was last written from or read as. The store's
  // body stands in when its hash matches, as after a restart before the
  // note changed elsewhere; null when neither is known.
  private baseOf(id: string, e: IndexEntry, page: Page | undefined) {
    if (!e.base) return null;
    const kept = this.bases.get(id);
    if (kept != null && hash(kept) === e.base) return kept;
    return page?.body != null && hash(page.body) === e.base ? page.body : null;
  }

  private setBase(id: string, e: IndexEntry, body: string) {
    e.base = hash(body);
    this.bases.set(id, body);
  }

  private async writeIndex(held: Held) {
    const text = JSON.stringify(held.index, null, 2);
    if (text === held.text) return;
    await this.fs!.mkdir(`${held.root}/${META}`);
    await this.writeWhole(`${held.root}/${META}/index.json`, text);
    held.text = text;
  }

  // The workspace changed since the run started: what it read belongs to
  // the last one, and the store holds the next one's records.
  private stopped() {
    const work = this.work;
    return this.busy && !!work && (this.store.stale(this.runGeneration) || this.store.accountId !== work.account);
  }

  // Stops the run before its next file or store write, with nothing more
  // written. `run` says nothing for it.
  private stopIfSwitched() {
    if (this.stopped()) throw new Error("The workspace changed during the run.");
  }

  get notices(): FolderNotice[] { return this.held?.index.notices ?? []; }

  // Replaces the notice of this kind; it is written with the index.
  // A notice dismissed for the same notes or files is not told again.
  // `ids`: the notes or files it is about.
  private tell(index: Index, kind: NoticeKind, text: string, ids?: string[]) {
    if (index.dismissed?.[kind] === noticeKey(text, ids)) return;
    index.notices = [...(index.notices ?? []).filter((n) => n.kind !== kind), { kind, text, ...(ids ? { ids } : {}) }];
    this.alert(index);
  }

  // What the notice said is no longer so.
  private untell(index: Index, kind: NoticeKind) {
    if (index.notices?.some((n) => n.kind === kind)) index.notices = index.notices.filter((n) => n.kind !== kind);
    if (!index.notices?.length) delete index.notices;
    if (index.dismissed?.[kind] != null) delete index.dismissed[kind];
    if (index.dismissed && !Object.keys(index.dismissed).length) delete index.dismissed;
  }

  private alert(index: Index) {
    if (this.alerted || !index.notices?.length) return;
    this.alerted = true;
    notice({ kind: "warning", text: "Some files in the workspace folder weren't synced.", action: { label: "Show", run: () => { location.hash = "#/settings/workspace"; } } });
  }

  async act(kind: NoticeKind) {
    const ids = new Set(this.notices.find((n) => n.kind === kind)?.ids ?? []);
    if (kind === "differing") this.importDiffering = ids;
    if (kind === "new") this.importNew = ids;
    if (kind === "missing") this.archiveMissing = ids;
    if (kind === "gone") this.removeGone = ids;
    if (this.held) this.untell(this.held.index, kind);
    this.dirty = true;
    this.changed();
    await this.run();
  }

  async dismiss(kind: NoticeKind) {
    const held = this.held;
    if (!held) return;
    const notice = this.notices.find((n) => n.kind === kind);
    this.untell(held.index, kind);
    if (notice) held.index.dismissed = { ...held.index.dismissed, [kind]: noticeKey(notice.text, notice.ids) };
    this.changed();
    await this.writeIndex(held);
  }

  // Writes a copy beside `path` and renames it over, so a crash or a full
  // disk mid-write leaves the old file instead of a cut-off one. The copy's
  // name does not end in ".md", so it is never read as a note. The copy is
  // made with the file's mode. A link is written through, since a rename
  // would put a plain file in its place.
  async writeWhole(path: string, text: string) {
    const fs = this.fs!;
    if (!fs.rename) return fs.writeText(path, text);
    const slash = path.lastIndexOf("/");
    const dir = path.slice(0, slash);
    if (!this.listed.has(dir)) this.listed.set(dir, fs.readDir(dir).catch(() => []));
    const entry = (await this.listed.get(dir)!).find((e) => e.name === path.slice(slash + 1));
    if (entry?.isSymlink) return fs.writeText(path, text);
    const mode = entry && fs.mode ? await fs.mode(path).catch(() => null) : null;
    const temp = `${path}${TEMP_SUFFIX}`;
    await fs.writeText(temp, text, mode ?? undefined);
    try {
      await fs.rename(temp, path);
    } catch {
      // Windows refuses to replace a file another program has open.
      try {
        await fs.writeText(path, text);
      } finally {
        await fs.remove(temp).catch(() => {});
      }
    }
  }

  // Writes a file when its content differs from the last write: the page's
  // index entry for a note, this session's last write for any other file.
  async put(rel: string, text: string, entry?: IndexEntry | null) {
    this.stopIfSwitched();
    const { written } = this.work!;
    const h = hash(text);
    if (entry ? entry.hash === h : entry === undefined && written.get(rel) === h) return false;
    const dir = rel.includes("/") ? this.file(rel.slice(0, rel.lastIndexOf("/"))) : null;
    if (dir) await this.fs!.mkdir(dir);
    await this.writeWhole(this.file(rel), text);
    if (entry === undefined) written.set(rel, h);
    return true;
  }

  // Store → folder ----------------------------------------------------------

  // `pulled`: the folder was read back during this mirror already. `notes`
  // false leaves the note files and sections.json as they are.
  private async mirror(generation: number, pulled: boolean, notes = true): Promise<void> {
    const store = this.store;
    const index = this.work!.index;
    // A create may have flushed since the run started.
    this.followIds(index);
    if (notes && !(await this.mirrorNotes(index, generation, pulled))) return;
    if (store.stale(generation)) return;
    // Lists written from records not loaded yet would be empty, and a copy
    // on this device may hold none for the workspace.
    if (index.tasks && store.syncedAt) await this.mirrorTasks(index);
    const prefs = store.preferences;
    await this.put(`${META}/layout.json`, JSON.stringify(prefs.layout || {}, null, 2));
    await this.put(`${META}/theme.css`, String(prefs.custom_css || ""));
    await this.put(`${META}/settings.json`, JSON.stringify(Object.fromEntries(APPEARANCE.map((k) => [k, prefs[k]])), null, 2));
    await this.mirrorFiles(index);
    if ((this.inkStale || !index.ink) && handwritingOn()) await this.mirrorInk(index);
  }

  // One file per note or task with ink. Ink is fetched only after it
  // changed, as it is not in the store.
  private async mirrorInk(index: Index) {
    this.inkStale = false;
    let groups: InkGroup[];
    try {
      const cache = (await import("./ink/cache")).inkCache(this.store);
      groups = [...(await cache.all("page")), ...(await cache.all("task"))];
    } catch {
      // Offline: tried again on a later run.
      this.inkStale = true;
      return;
    }
    const byTarget = new Map<string, InkGroup[]>();
    for (const g of groups) {
      const rel = `${META}/ink/${g.target_kind}-${g.target_id}.json`;
      byTarget.set(rel, [...(byTarget.get(rel) || []), g]);
    }
    const before = new Set(index.ink || []);
    for (const [rel, list] of byTarget) {
      this.stopIfSwitched();
      // A group this device can't open would be left out: the file stays as it was.
      if (list.some((g) => !g.data)) continue;
      const file = { target_kind: list[0].target_kind, target_id: list[0].target_id, groups: list.map((g) => ({ id: g.id, user_id: g.user_id, data: g.data })) };
      await this.put(rel, JSON.stringify(file, null, 2));
    }
    for (const rel of before) {
      if (byTarget.has(rel)) continue;
      this.stopIfSwitched();
      await this.fs!.remove(this.file(rel)).catch(() => {});
    }
    index.ink = [...byTarget.keys()];
  }

  // Note files and sections.json. False when the run has to stop: the
  // workspace switched, or a file edited meanwhile was read back and the
  // mirror ran again.
  private async mirrorNotes(index: Index, generation: number, pulled: boolean): Promise<boolean> {
    const store = this.store;
    // The page list leaves bodies out; fetch the ones not seen yet. One that
    // can't be fetched (offline) keeps its file until a later run.
    const missing = [...store.pages.values()].filter((p) => !p.archived_at && p.body == null && mirrored(p));
    const fetchNext = async () => {
      for (let page = missing.shift(); page; page = missing.shift()) {
        await this.withBody(page);
        if (store.stale(generation)) return;
      }
    };
    await Promise.all(Array.from({ length: BODY_FETCHES }, fetchNext));
    if (store.stale(generation)) return false;
    // Read with no wait between them, so a create answered meanwhile can't
    // give a page an id the index does not follow yet.
    this.followIds(index);
    const pages = new Map<string, Page>([...store.pages.values()].filter((p) => !p.archived_at).map((p) => [p.id, p]));
    // A page keeps its file while its title and parent are what they were
    // when the file was written, so adopted notes stay where they are and
    // no new page takes their path.
    const parentOf = (id: string | null | undefined) => (id ? store.serverId(id) : null);
    const kept = new Map<string, string>();
    for (const page of pages.values()) {
      const old = index.pages[page.id];
      if (old && (old.hash === "" || page.body == null || (old.title === page.title && parentOf(old.parent) === parentOf(page.parent_id)))) kept.set(page.id, old.path);
    }
    const next: Record<string, IndexEntry> = {};
    const nextBases = new Map<string, string>();
    const removals: IndexEntry[] = [];
    // Until the workspace has synced, a page missing from the store may
    // only not be loaded yet; its file stays. So does the file of a note
    // made from the folder and lost before it was sent: pull reads it back.
    // One dropped on purpose goes, unless it was edited since: pull then
    // reads it back as a new note.
    const keptPaths = new Set([...kept].filter(([id]) => mirrored(pages.get(id)!)).map(([, path]) => path));
    const gone: [string, IndexEntry][] = [];
    for (const [id, old] of Object.entries(index.pages)) {
      const page = pages.get(id);
      if ((page && mirrored(page)) || keptPaths.has(old.path)) continue;
      const dropped = isLocal(id) && store.droppedNote(id);
      if (dropped ? !(await this.editedOnDisk([old])) : store.syncedAt && !isLocal(id)) gone.push([id, old]);
      else next[id] = old;
    }
    // The files of notes archived, or deleted on this device, go as usual.
    // Past MISSING_UNASKED notes the store has no record of at all (a store
    // loaded only in part), those files stay until the person asks.
    const asked = this.removeGone ?? new Set<string>();
    this.removeGone = null;
    const unasked = gone.filter(([id]) => !store.pages.has(id) && !store.deletedPages.has(id) && !asked.has(id));
    if (unasked.length > MISSING_UNASKED) {
      for (const [id, old] of unasked) next[id] = old;
      removals.push(...gone.filter(([id]) => !next[id]).map(([, old]) => old));
      this.tell(index, "gone", unasked.length === 1 ? "1 file belongs to a note that is gone." : `${unasked.length} files belong to notes that are gone.`, unasked.map(([id]) => id));
    } else {
      this.untell(index, "gone");
      removals.push(...gone.map(([, old]) => old));
    }
    // The task lists' files are never a page's, or a page "Unscheduled" under "Tasks" would overwrite one.
    // Nor is a file the index keeps for another note.
    const taken = new Set([...kept.values(), ...Object.values(next).map((e) => e.path), ...TASK_PATHS].map((p) => p.toLowerCase()));
    const used = new Map<string, number>();
    const writes: { id: string; page: Page; text: string; old: IndexEntry | null }[] = [];
    for (const page of [...pages.values()].filter(mirrored).sort((a, b) => a.title.localeCompare(b.title))) {
      // A file matched by its id alone is not written over before pull has
      // compared it with the note's body, which is here now: pull next.
      const unread = index.pages[page.id]?.hash === "";
      if (page.body == null || unread) {
        if (index.pages[page.id]) next[page.id] = index.pages[page.id];
        if (unread && page.body != null && !index.pages[page.id].held) { this.dirty = true; this.queued = true; }
        continue;
      }
      let path = kept.get(page.id);
      if (!path) {
        path = pagePath(page, pages, used);
        while (taken.has(path.toLowerCase())) path = pagePath(page, pages, used);
        taken.add(path.toLowerCase());
      }
      const old = index.pages[page.id];
      if (old && old.path !== path) removals.push(old);
      // A file read back as the page's body, as an adopted note is, gets
      // only the id, not the rest of the frontmatter pageMarkdown adds.
      const plain = old?.path === path && !!old.plain && old.base === hash(page.body);
      // A canvas file is its body: front matter would make it no JSON.
      const text = page.kind === "canvas" ? page.body : withId(plain ? page.body : pageMarkdown(page), page.id);
      if (old?.path !== path || old.hash !== hash(text)) writes.push({ id: page.id, page, text, old: old?.path === path ? old : null });
      next[page.id] = { path, hash: hash(text), updated_at: page.updated_at, title: page.title, parent: page.parent_id ?? null, base: hash(page.body), ...(plain ? { plain } : {}) };
      nextBases.set(page.id, page.body);
    }
    // The watcher reports a folder edit only after it settles, so a file
    // about to be replaced or removed is read first; one edited since it was
    // written is read back into its page before anything is written.
    const replaced = writes.flatMap((w) => (w.old && w.old.hash !== hash(w.text) ? [w.old] : []));
    if (!pulled && await this.editedOnDisk([...replaced, ...removals])) {
      if (await this.pull() && !store.stale(generation)) await this.mirror(generation, true);
      return false;
    }
    // A workspace switch stops the run between two files.
    // A file edited since it was written is never removed. Out of the index,
    // the next pull reads it as a new note.
    for (const old of removals) {
      if (await this.editedOnDisk([old])) this.dirty = true;
      else {
        this.stopIfSwitched();
        await this.fs!.remove(this.file(old.path));
      }
      for (const [id, entry] of Object.entries(index.pages)) if (entry === old) delete index.pages[id];
    }
    // A file at a new path that the index does not track was made in the
    // folder since the last pull: the note goes to the next free name, and
    // the next pull reads that file as a note of its own. A file the index
    // tracks is free only when it is the note's own, also under the local
    // id it had before the server's came; another note's is never written.
    const tracked = new Map(Object.entries(index.pages).map(([by, e]) => [e.path.toLowerCase(), by]));
    for (const { id, page, text, old } of writes) {
      this.stopIfSwitched();
      let path = next[id].path;
      const by = tracked.get(path.toLowerCase());
      if (!old && (by ? store.serverId(by) !== store.serverId(id) : await this.otherFileAt(path, text))) {
        while (taken.has(path.toLowerCase()) || await this.otherFileAt(path, text)) path = pagePath(page, pages, used);
        taken.add(path.toLowerCase());
        next[id] = { ...next[id], path };
        this.dirty = true;
      }
      // A canvas file edited into one the server would refuse is the
      // person's text: it is kept until it is fixed and read back.
      if (old && page.kind === "canvas") {
        const now = await this.readFile(path);
        if (now != null && !unchanged(now, old) && !readable(now)) {
          next[id] = old;
          nextBases.delete(id);
          continue;
        }
      }
      await this.put(path, text, old);
      index.pages[id] = next[id];
      this.bases.set(id, nextBases.get(id)!);
    }
    if (store.stale(generation)) return false;
    index.pages = next;
    for (const [id, body] of nextBases) this.bases.set(id, body);
    const sections = JSON.stringify(sectionsFile(pages, next), null, 2);
    await this.put(`${META}/sections.json`, sections);
    index.sections = hash(sections);
    return true;
  }

  private async mirrorTasks(index: Index) {
    const tasks = [...this.store.tasks.values()].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    const files = index.taskFiles ??= {};
    const blocking = new Set(tasks.flatMap((t) => t.blocked_by || []));
    for (const [status, rel] of Object.entries(TASK_FILES)) {
      const head = files[rel]?.head || [];
      // Won't-do tasks are listed with the done ones.
      const lines = tasks.filter((t) => (t.status === "wont_do" ? "done" : t.status) === status).map((t) => ({ id: t.id, text: taskLine(t, { blocking: blocking.has(t.id), zone: this.store.timezone }) }));
      const all = [...head, ...lines.map((l) => l.text)];
      const text = all.length ? all.join("\n") + "\n" : "";
      // A list edited in the folder is rewritten even when the result is
      // what was last written, so the file and the index agree again.
      const edited = this.editedTasks.has(rel);
      if (edited || files[rel]?.hash !== hash(text)) await this.put(rel, text, edited ? null : undefined);
      files[rel] = { hash: hash(text), lines, head };
      this.editedTasks.delete(rel);
    }
    index.tasks = true;
    // Lines the app wrote are never read back as new tasks, even when the app
    // is closed before the run ends.
    await this.writeIndex(this.work!);
    await this.fs!.mkdir(this.file(META));
    await this.put(`${META}/tasks.json`, JSON.stringify(tasks, null, 2));
  }

  // Whether a file other than `text` is at `rel`.
  private async otherFileAt(rel: string, text: string) {
    const now = await this.readFile(rel);
    return now !== null && now !== text;
  }

  // The file's text; null when there is no file. A file there that can't be
  // read (a link to nothing, no permission) fails the run.
  private async readFile(rel: string): Promise<string | null> {
    try {
      return await this.fs!.readText(this.file(rel));
    } catch (e) {
      const path = this.file(rel);
      const slash = path.lastIndexOf("/");
      const entries = await this.fs!.readDir(path.slice(0, slash)).catch(() => []);
      if (!entries.some((entry) => entry.name === path.slice(slash + 1))) return null;
      throw e;
    }
  }

  // The page with its body, fetched when this device has none yet; null
  // when it can't be fetched (offline, or the workspace switched).
  private async withBody(page: Page): Promise<Page | null> {
    if (page.body != null) return page;
    try {
      const full = { ...page, ...(await this.store.api.page(page.id)) };
      if (this.stopped()) return null;
      this.store.pages.set(page.id, full);
      return full;
    } catch {
      return null;
    }
  }

  // Attachments at the top of the folder by name, each downloaded once and
  // removed when it is deleted. Files added to the folder are not uploaded,
  // and a file there that this did not write is never replaced.
  private async mirrorFiles(index: Index) {
    const fs = this.fs!;
    const attachments = this.store.attachments;
    if (!fs.writeBytes || !attachments.loaded) return;
    const list = attachments.list();
    const files = index.files ??= {};
    const notes = new Set(Object.values(index.pages).map((e) => e.path.toLowerCase()));
    const mirrored = new Set(Object.values(files).map((n) => n.toLowerCase()));
    const onDisk = new Set((await fs.readDir(this.file("")).catch(() => [])).filter((e) => !e.isDirectory).map((e) => e.name.toLowerCase()));
    for (const a of list) {
      this.stopIfSwitched();
      const lower = a.name.toLowerCase();
      // A note or task list is written at that path instead.
      if (notes.has(lower) || TASK_PATHS.has(a.name)) { delete files[a.id]; continue; }
      if (files[a.id] === a.name || (onDisk.has(lower) && !mirrored.has(lower))) continue;
      // One that can't be downloaded now (offline) is tried on a later run.
      try {
        await fs.writeBytes(this.file(a.name), await attachments.bytes(a));
        files[a.id] = a.name;
      } catch { /* next run */ }
    }
    // Some files could not be opened (keys locked): those not listed may
    // still exist, so nothing is removed.
    if (!attachments.complete) return;
    const live = new Set(list.map((a) => a.id));
    for (const [id, name] of Object.entries(files)) {
      if (live.has(id)) continue;
      this.stopIfSwitched();
      if (!list.some((a) => files[a.id] === name)) await fs.remove(this.file(name));
      delete files[id];
    }
  }

  // Whether any of these files differs from what the index says was written.
  async editedOnDisk(entries: IndexEntry[]) {
    for (const entry of entries) {
      const text = await this.readFile(entry.path);
      if (text != null && !unchanged(text, entry)) return true;
    }
    return false;
  }

  // Folder → store ----------------------------------------------------------

  async readTaskFile(rel: string) {
    const text = await this.readFile(rel);
    this.stopIfSwitched();
    return text;
  }

  // The lines of a task list that aren't tasks, without trailing blanks.
  static head(text: string) {
    const head = text.split("\n").filter((line) => !parseTaskLine(line));
    while (head.length && !head[head.length - 1].trim()) head.pop();
    return head;
  }

  async addTask(line: TaskLine) {
    const task = await this.store.createTask({
      title: line.title, tags: line.tags, priority: line.priority, due_on: line.due_on,
      ...(line.scheduled_on ? { scheduled_at: line.scheduled_on, status: "planned" } : {}),
      ...(line.snoozed_on ? { snoozed_until: instant(line.snoozed_on, 0, 0, this.store.timezone).toISOString() } : {}),
      ...(line.blocked_by.length ? { blocked_by: line.blocked_by } : {})
    });
    if (line.done) await this.store.completeTask(task.id);
    return task.id;
  }

  // Task lists in a folder with no index for this workspace (it joined the
  // workspace, or its index was lost). The lists have the names this app
  // writes, so they are taken as an earlier copy of its own: no line is
  // applied, since one may be a task renamed, completed or deleted since.
  // The files are copied under .aquamarine/adopted and written again from
  // the tasks; a list with a line that matches no task, or whose tick
  // differs from its task's, is first kept as a note "<list> (earlier
  // version)".
  async adoptTasks(index: Index) {
    if (index.tasks) return;
    if (!this.store.syncedAt) { this.dirty = true; return; }
    const found: [string, string][] = [];
    for (const rel of Object.values(TASK_FILES)) {
      const text = await this.readTaskFile(rel);
      if (text != null) found.push([rel, text]);
    }
    // An earlier version note cannot be made while notes cannot be written;
    // a folder with no lists needs none.
    if (found.length && this.store.writeBlockedNow("pages")) {
      this.dirty = true;
      return;
    }
    const tasks = [...this.store.tasks.values()];
    const used = new Set<string>();
    const take = (match: (task: Task) => boolean) => {
      const task = tasks.find((t) => !used.has(t.id) && match(t));
      if (task) used.add(task.id);
      return task?.id;
    };
    const read: [string, string, { raw: string; title: string; done: boolean }[]][] = [];
    for (const [rel, text] of found) {
      // An adoption that stopped may have rewritten the list already: the
      // copy made then holds the person's text.
      if ((await this.readFile(`${META}/adopted/${rel}`)) == null) await this.put(`${META}/adopted/${rel}`, text);
      read.push([rel, text, text.split("\n").flatMap((raw) => { const line = parseTaskLine(raw); return line ? [{ raw: raw.trim(), title: line.title, done: line.done }] : []; })]);
    }
    const ids = new Map<{ raw: string }, string | undefined>();
    const blocking = new Set([...this.store.tasks.values()].flatMap((t) => t.blocked_by || []));
    const written = (t: Task) => taskLine(t, { blocking: blocking.has(t.id), zone: this.store.timezone });
    for (const [, , lines] of read) for (const line of lines) ids.set(line, take((t) => written(t) === line.raw));
    for (const [, , lines] of read) for (const line of lines) if (!ids.get(line)) ids.set(line, take((t) => t.title === line.title));
    const matches = (l: { raw: string; done: boolean }) => {
      const task = this.store.tasks.get(ids.get(l) ?? "");
      return !!task && l.done === isClosed(task);
    };
    this.stopIfSwitched();
    index.taskFiles = {};
    const kept: string[] = [];
    for (const [rel, text, lines] of read) {
      index.taskFiles[rel] = { hash: "", lines: [], head: Vault.head(text) };
      this.editedTasks.add(rel);
      if (lines.every(matches)) continue;
      const title = `${titleFromPath(rel)}${EARLIER_VERSION}`;
      // A run that stopped before writing the index may have made it already.
      if (![...this.store.pages.values()].some((p) => p.title === title && p.body === text)) this.store.createPage(title, text);
      kept.push(`"${title}"`);
    }
    if (kept.length) this.tell(index, "earlier", `Task lines that match no task were kept as ${kept.join(", ")}.`);
    // The lists are written from the tasks before `tasks` is set, so no line
    // of the old lists can ever be read as a new task.
    await this.mirrorTasks(index);
  }

  // Task lists edited in the folder. A line still as written is left alone;
  // one whose title matches a task that was in the lists updates that task,
  // even when it moved to another list; any other line is a new task, and a
  // task whose line is gone is deleted, with Undo. A list file that is
  // missing is left for the mirror to write again. A list file left empty
  // reads as cut off: none of its tasks are deleted, and the mirror writes
  // them back. One that keeps a heading or other text was emptied on purpose.
  // Each list's record is updated with what was applied before this returns
  // or throws, so no line is applied twice, whether or not the mirror runs.
  async pullTasks(index: Index) {
    const files = index.taskFiles;
    if (!index.tasks || !files) return;
    const before: OldLine[] = [];
    const now: NewLine[] = [];
    const read = new Map<string, string>();
    const cutOff: string[] = [];
    for (const rel of Object.values(TASK_FILES)) {
      const record = files[rel];
      const text = await this.readTaskFile(rel);
      if (!record || text == null || hash(text) === record.hash) continue;
      this.editedTasks.add(rel);
      before.push(...record.lines.map((l, at) => ({ ...l, rel, at })));
      const lines = text.split("\n").flatMap((raw) => {
        const line = parseTaskLine(raw);
        return line ? [{ line, text: raw.trim(), rel }] : [];
      });
      if (record.lines.length && !text.trim()) { cutOff.push(rel); continue; }
      read.set(rel, text);
      now.push(...lines.map((l, at) => ({ ...l, at })));
    }
    if (!read.size && !cutOff.length) return;
    let done = false;
    try {
      await this.applyTasks(files, before, now, cutOff);
      done = true;
    } finally {
      // Stopped part way: the lines applied are recorded as they are now and
      // the rest as they were, and the file is read again.
      const applied = new Set(now.flatMap((n) => (n.id ? [n.id] : [])));
      for (const [rel, text] of read) {
        const lines = now.flatMap((n) => (n.rel === rel && n.id ? [{ id: n.id, text: n.text }] : []));
        if (!done) lines.push(...before.flatMap((b) => (b.rel === rel && !applied.has(b.id) ? [{ id: b.id, text: b.text }] : [])));
        files[rel].lines = lines;
        files[rel].head = Vault.head(text);
        if (done) files[rel].hash = hash(text);
      }
    }
  }

  // Sets the `id` of each line in `now` as it is applied.
  private async applyTasks(files: Record<string, TaskFile>, before: OldLine[], now: NewLine[], cutOff: string[]) {
    const take = (match: (b: OldLine) => boolean) => {
      const found = before.find((b) => !b.used && match(b));
      if (found) found.used = true;
      return found;
    };
    // Lines left as written, then lines whose title is unchanged, then a
    // line edited in place: same list, same position.
    let rest = now.filter((n) => {
      const found = take((b) => b.text === n.text);
      if (found) n.id = found.id;
      return !found;
    });
    const changed: [NewLine, string][] = [];
    for (const match of [
      (n: NewLine) => (b: OldLine) => parseTaskLine(b.text)?.title === n.line.title,
      (n: NewLine) => (b: OldLine) => b.rel === n.rel && b.at === n.at
    ]) {
      rest = rest.filter((n) => {
        const found = take(match(n));
        if (found) changed.push([n, found.id]);
        return !found;
      });
    }
    // Only a cut-off list that lost a task warns; one whose tasks all moved
    // to another list was emptied on purpose.
    const lost = cutOff.filter((rel) => before.some((b) => !b.used && b.rel === rel));
    this.notice = lost.length ? `${lost.join(", ")} ${lost.length > 1 ? "look" : "looks"} cut off. No tasks were deleted from ${lost.length > 1 ? "them" : "it"}.` : null;
    if (this.notice) notice({ kind: "warning", text: this.notice });
    for (const [n, id] of changed) {
      this.stopIfSwitched();
      await this.updateTask(this.store.serverId(id), n.line);
      n.id = id;
    }
    for (const n of rest) {
      this.stopIfSwitched();
      n.id = await this.addTask(n.line);
    }
    // Every deleted task and its subtasks are read before any is deleted:
    // the server deletes a task's subtasks with it.
    const deleted: Deleted[] = [];
    const from = new Set<string>();
    for (const gone of before.filter((b) => !b.used && !cutOff.includes(b.rel))) {
      const task = this.store.tasks.get(this.store.serverId(gone.id));
      if (!task) continue;
      const lines = files[gone.rel].lines;
      deleted.push({ task, prev: lines[gone.at - 1]?.id ?? null, next: lines[gone.at + 1]?.id ?? null, subtasks: await this.subtasksOf(task) });
      from.add(gone.rel);
    }
    for (const { task } of deleted) {
      this.stopIfSwitched();
      await this.store.deleteTask(task.id);
    }
    if (deleted.length) {
      undoNote(`Deleted ${deleted.length} ${deleted.length === 1 ? "task" : "tasks"} from ${[...from].join(", ")}`, () => this.restoreTasks(deleted));
    }
  }

  // A task's subtasks at every depth, each before its own subtasks. Empty
  // when they can't be read (offline, never loaded on this device).
  async subtasksOf(task: Task, depth = 0): Promise<Task[]> {
    if (depth > 50 || !(task.subtasks_total || this.store.subtasks.get(task.id)?.length)) return [];
    const children = (await this.store.loadSubtasks(task.id).catch(() => null)) ?? [];
    const out: Task[] = [];
    for (const child of children) out.push(child, ...await this.subtasksOf(child, depth + 1));
    return out;
  }

  // Makes deleted tasks again with their fields, each next to the line it
  // was beside, so the mirror writes their lines back where they were under
  // the ids the new tasks get. Subtasks are made after their parents and
  // attached to the new ids.
  async restoreTasks(deleted: Deleted[]) {
    const store = this.store;
    const made = new Map<string, string>();
    const restore = async (task: Task, parent?: string) => {
      const attrs = restoredFields(task);
      if (parent) attrs.parent_id = parent;
      const copy = await store.createTask({ ...attrs, status: isClosed(task) ? "inbox" : task.status });
      if (task.status === "done") await store.completeTask(copy.id);
      else if (task.status === "wont_do") await store.wontDoTask(copy.id);
      made.set(task.id, copy.id);
    };
    for (const { task } of deleted) await restore(task);
    for (const { subtasks } of deleted) {
      for (const sub of subtasks) await restore(sub, made.get(sub.parent_id!) ?? store.serverId(sub.parent_id!));
    }
    const now = (id: string | null) => (id ? made.get(id) ?? store.serverId(id) : null);
    const order = [...store.tasks.values()].sort((a, b) => (a.position ?? 0) - (b.position ?? 0)).map((t) => t.id).filter((id) => ![...made.values()].includes(id));
    for (const { task, prev, next } of deleted) {
      const after = order.indexOf(now(prev)!);
      const before = order.indexOf(now(next)!);
      order.splice(after >= 0 ? after + 1 : before >= 0 ? before : order.length, 0, made.get(task.id)!);
    }
    await store.reorderTasks(order);
  }

  async updateTask(id: string, line: TaskLine) {
    const store = this.store;
    const task = store.tasks.get(id);
    if (!task) return;
    const attrs: Partial<Task> = {};
    if (line.title !== task.title) attrs.title = line.title;
    if ([...line.tags].sort().join(" ") !== [...(task.tags || [])].sort().join(" ")) attrs.tags = line.tags;
    if (line.priority !== (task.priority || 0)) attrs.priority = line.priority;
    if (line.due_on !== (task.due_on || null)) attrs.due_on = line.due_on;
    const scheduled = task.scheduled_at ? task.scheduled_at.slice(0, 10) : null;
    if (line.scheduled_on && line.scheduled_on !== scheduled) attrs.scheduled_at = line.scheduled_on;
    const snoozed = wakeDay(task, store.timezone);
    if (line.snoozed_on !== snoozed) attrs.snoozed_until = line.snoozed_on ? instant(line.snoozed_on, 0, 0, store.timezone).toISOString() : null;
    if ([...line.blocked_by].sort().join(",") !== [...(task.blocked_by || [])].sort().join(",")) attrs.blocked_by = line.blocked_by;
    if (Object.keys(attrs).length) await store.updateTask(id, attrs);
    if (!line.scheduled_on && scheduled) await store.unscheduleTask(id);
    if (line.done && !isClosed(task)) await store.completeTask(id);
    else if (!line.done && isClosed(task)) await store.reopenTask(id);
  }

  // Reads every note back. A changed file updates its page; a file moved or
  // renamed renames and moves its note; a deleted file puts its note in the
  // trash; an unknown file becomes a note under the page its directory is
  // named after, made as a folder when there is none.
  // `notes` false reads only the task lists.
  // A folder with no index of this workspace is matched to the notes and
  // tasks only once the workspace has synced, never against a store that
  // is empty or partly loaded: until then this answers false and the folder
  // stays to be read.
  private async pull(notes = true): Promise<boolean> {
    const store = this.store;
    const index = this.work!.index;
    if (!index.tasks && !Object.keys(index.pages).length && !store.syncedAt) {
      this.dirty = true;
      return false;
    }
    // Every note file is read before anything is applied, so a file that
    // can't be read fails the run with nothing changed.
    const texts = new Map<string, string>();
    for (const rel of notes ? await this.notes("") : []) {
      const text = await this.readFile(rel);
      if (text != null) texts.set(rel, text);
    }
    this.stopIfSwitched();
    // A folder whose disk is not mounted reads as empty; archiving every
    // note then would empty the workspace.
    if (notes && !texts.size && Object.keys(index.pages).length) throw new Error("The workspace folder has no notes in it. Nothing was changed.");
    await this.adoptTasks(index);
    await this.pullTasks(index);
    if (!notes) return true;
    const onDisk = new Set(texts.keys());
    const known = new Set(Object.values(index.pages).map((e) => e.path));
    // A file matched by id alone (hash "") was never applied to its note, so
    // its removal says nothing about the note: only the entry goes.
    for (const [id, e] of Object.entries(index.pages)) {
      if (e.hash === "" && !onDisk.has(e.path)) delete index.pages[id];
    }
    const missing = Object.keys(index.pages).filter((id) => !onDisk.has(index.pages[id].path));
    const relocated: [string, string][] = [];
    const added: [string, string][] = [];
    const archived: string[] = [];
    for (const [rel, text] of texts) {
      if (known.has(rel)) continue;
      // A moved file names its note in its frontmatter. One whose id line
      // was deleted still holds what was last written to its old path, or
      // was moved to another folder and then edited before this read: it
      // kept its name and most of its lines. A second copy of a file finds
      // its note taken and becomes a note of its own.
      const named = fileId(text, (id) => store.pages.has(store.serverId(id)));
      let at = named ? missing.indexOf(store.serverId(named)) : -1;
      if (at < 0) at = missing.findIndex((m) => index.pages[m].hash === hash(text));
      if (at < 0) at = this.renamedFrom(rel, text, missing, index);
      // A lost or unreadable index: a file that names a note of this
      // workspace the index does not list is that note's again. It has no
      // base, so below it is only compared with the note, never applied, and
      // the mirror leaves it alone until then (an empty hash). The file of
      // an archived note is left as it is.
      const owner = at < 0 && named ? store.pages.get(store.serverId(named)) : undefined;
      if (owner?.archived_at && mirrored(owner)) { archived.push(rel); continue; }
      if (owner && mirrored(owner) && !index.pages[owner.id]) {
        index.pages[owner.id] = { path: rel, hash: "", title: owner.title, parent: owner.parent_id ?? null };
        continue;
      }
      // Before the first sync, the note a file names may only not be loaded yet.
      if (at < 0 && (named || legacyId(text)) && !owner && !store.syncedAt) { this.dirty = true; continue; }
      // A canvas file names no page, so with no index entry it is matched to
      // the canvas this folder would write at its path, like a file named by id.
      if (at < 0 && isCanvasFile(rel)) {
        if (!store.syncedAt) { this.dirty = true; continue; }
        const canvas = this.canvasAt(rel, index);
        if (canvas) {
          index.pages[canvas.id] = { path: rel, hash: "", title: canvas.title, parent: canvas.parent_id ?? null };
          continue;
        }
      }
      if (at < 0) { added.push([rel, text]); continue; }
      const [id] = missing.splice(at, 1);
      relocated.push([id, rel]);
    }
    const toldArchived = archived.sort().join("\n");
    if (toldArchived !== (index.toldArchived ?? "")) {
      if (archived.length) this.tell(index, "archived", `${archived.length === 1 ? "1 file belongs to an archived note and was" : `${archived.length} files belong to archived notes and were`} left alone.`);
      else this.untell(index, "archived");
      index.toldArchived = toldArchived || undefined;
    }
    // Many files gone at once are more likely not here yet (a sync tool that
    // brought the index first, a partial restore) than deleted: past
    // MISSING_UNASKED, those notes and their entries stay until the person
    // asks to archive them.
    const active = (id: string) => { const page = store.pages.get(id); return !!page && !page.archived_at; };
    const asked = this.archiveMissing ?? new Set<string>();
    this.archiveMissing = null;
    const unasked = missing.filter((id) => active(id) && !asked.has(id));
    const hold = unasked.length > MISSING_UNASKED ? new Set(unasked) : new Set<string>();
    // Notes not loaded since the workspace changed are not archived.
    for (const id of store.syncedAt ? missing : []) {
      if (hold.has(id)) continue;
      this.stopIfSwitched();
      if (active(id)) await store.archivePage(id);
      delete index.pages[id];
    }
    const told = [...hold].sort().join("\n");
    if (hold.size && told !== this.toldMissing) {
      this.toldMissing = told;
      this.tell(index, "missing", hold.size === 1 ? "1 note has no file in the folder." : `${hold.size} notes have no file in the folder.`, [...hold]);
    } else if (!hold.size) {
      this.untell(index, "missing");
    }
    const dirs = this.dirs();
    for (const [id, rel] of relocated) {
      this.stopIfSwitched();
      const entry = index.pages[id];
      const page = store.pages.get(id);
      if (page) {
        const title = titleFromPath(rel);
        const parent = this.parentFor(dirOf(rel), dirs);
        // A file name cannot hold every title ("Meeting: Q4" is "Meeting- Q4.md"),
        // so a move that kept the name keeps the title.
        if (titleFromPath(`${fileName(page.title)}.md`) !== title) await store.updatePage(id, { title });
        if ((page.parent_id ?? null) !== parent) store.movePage(id, parent);
        const now = store.pages.get(id)!;
        entry.title = now.title;
        entry.parent = now.parent_id ?? null;
      }
      entry.path = rel;
    }
    // The file of a note that is gone: a note made from the folder that this
    // device lost before sending it, or one deleted elsewhere whose file was
    // edited since it was written, becomes a new note. Until the workspace
    // has synced, a note with a server id may only not be loaded yet.
    // A note made on this device and then dropped on purpose (discarded, or
    // refused by the server) is not read back: the mirror removes its file.
    // A file edited since is the person's text, so it becomes a new note.
    // A local id the store no longer maps to the server's (it was sent, and
    // the workspace switched or the app restarted before the index followed)
    // is first looked for among the notes: once the workspace has synced, a
    // note with the file's title and text and no file of its own is it.
    for (const [id, e] of Object.entries(index.pages)) {
      if (store.pages.has(id) || !onDisk.has(e.path) || !store.syncedAt) continue;
      const text = texts.get(e.path)!;
      const dropped = isLocal(id) && store.droppedNote(id);
      if ((!isLocal(id) || dropped) && unchanged(text, e)) continue;
      if (isLocal(id) && !dropped) {
        const sent = await this.sentAs(e, text, index);
        if (sent === undefined) { this.dirty = true; continue; }
        if (sent) {
          delete index.pages[id];
          index.pages[sent.id] = { ...e, parent: sent.parent_id ?? null };
          continue;
        }
      }
      delete index.pages[id];
      added.push([e.path, text]);
    }
    // Past FROM_FOLDER_UNASKED such files (a folder with many notes joining
    // the workspace, many files dropped in at once), none becomes a note or
    // gets a folder page until the person asks; the mirror leaves them, as
    // files the index does not track.
    const toAdd = this.importNew ?? new Set<string>();
    this.importNew = null;
    const unaskedNew = added.filter(([rel]) => !toAdd.has(rel));
    const holdNew = unaskedNew.length > FROM_FOLDER_UNASKED;
    if (holdNew) this.tell(index, "new", `${unaskedNew.length} files in the folder aren't notes yet.`, unaskedNew.map(([rel]) => rel));
    else this.untell(index, "new");
    for (const [rel, text] of added.filter(([rel]) => !holdNew || toAdd.has(rel))) {
      this.stopIfSwitched();
      const canvas = isCanvasFile(rel);
      if (canvas && !readable(text)) continue;
      const parent = this.parentFor(dirOf(rel), dirs);
      // An `id` line an earlier version wrote names a note that is gone.
      const body = canvas ? text : stripId(text, legacyId(text));
      const page = store.createPage(titleFromPath(rel), body, parent, canvas ? "canvas" : "page");
      index.pages[page.id] = { path: rel, hash: hash(text), updated_at: page.updated_at, title: page.title, parent, plain: true };
      this.setBase(page.id, index.pages[page.id], body);
    }
    // Files matched to their notes by id alone, as when the index was lost:
    // nothing tells an edit from an older copy (a backup, a clone), so such
    // a file is never applied to its note. One that holds what the note
    // holds becomes its file; one that differs is kept as a note of its
    // own, and the note's text then replaces it. Past FROM_FOLDER_UNASKED
    // differing files, and while any is held, nothing changes until the
    // person asks for the copies.
    const differing: [IndexEntry, Page, string][] = [];
    for (const [id, e] of Object.entries(index.pages)) {
      const page = store.pages.get(id);
      if (e.hash !== "" || !onDisk.has(e.path) || page?.body == null) continue;
      const text = texts.get(e.path)!;
      if (sameText(text, page)) {
        Object.assign(e, { hash: hash(text), plain: normal(stripId(text, id)) === normal(page.body) });
        this.setBase(id, e, page.body);
        delete e.held;
      } else {
        differing.push([e, page, text]);
      }
    }
    let fromFolder = 0;
    const toImport = this.importDiffering ?? new Set<string>();
    this.importDiffering = null;
    const unaskedFiles = differing.filter(([e]) => !toImport.has(e.path));
    if (unaskedFiles.length > FROM_FOLDER_UNASKED || unaskedFiles.some(([e]) => e.held)) {
      const fresh = unaskedFiles.some(([e]) => !e.held);
      for (const [e] of unaskedFiles) e.held = true;
      // Held files were told about when they were held: a dismissed notice
      // stays dismissed until another file differs.
      if (fresh) this.tell(index, "differing", unaskedFiles.length === 1 ? "1 file differs from your notes." : `${unaskedFiles.length} files differ from your notes.`, unaskedFiles.map(([e]) => e.path));
    } else {
      this.untell(index, "differing");
    }
    for (const [e, page, text] of differing.filter(([e]) => !e.held || toImport.has(e.path))) {
      this.stopIfSwitched();
      const canvas = page.kind === "canvas";
      if (canvas && !readable(text)) continue;
      const title = `${page.title || "Untitled"}${FROM_FOLDER}`;
      const body = canvas ? text : fileBody(text, page.id);
      // A run that stopped before writing the index may have queued it already.
      if (![...store.pages.values()].some((p) => p.title === title && normal(p.body ?? "") === normal(body))) {
        store.createPage(title, body, page.parent_id ?? null, canvas ? "canvas" : "page");
      }
      Object.assign(e, { hash: hash(text), plain: false });
      this.setBase(page.id, e, page.body!);
      delete e.held;
      fromFolder++;
    }
    for (const [id, e] of Object.entries(index.pages)) {
      let page = store.pages.get(id);
      if (!onDisk.has(e.path) || !page || e.hash === "") continue;
      const text = texts.get(e.path)!;
      if (unchanged(text, e)) continue;
      this.stopIfSwitched();
      const canvas = page.kind === "canvas";
      // A canvas file the server would refuse is left as it is until it is fixed.
      if (canvas && !readable(text)) continue;
      const body = canvas ? text : stripId(text, id);
      let base = this.baseOf(id, e, page);
      // The note's text, as after a restart, may stand in for the base. A
      // note whose text can't be fetched or opened here (keys locked) gets
      // no file written over either.
      if (base == null && e.base && (page.locked || page.body == null)) {
        const full = page.locked ? null : await this.withBody(page);
        if (full?.body == null) continue;
        page = full;
        base = this.baseOf(id, e, page);
      }
      // A file that differs only by its id line, or by the frontmatter the
      // mirror made for it, has no edit to send.
      if (base != null ? [base, pageMarkdown({ ...page, body: base })].some((was) => normal(was) === normal(body)) : e.base === hash(body)) {
        e.hash = hash(text);
        continue;
      }
      // The note changed elsewhere since the file was written, and the text
      // it was written from went with the last session: an edit can't be
      // told from an older copy, so it is kept as a note of its own and the
      // note's text replaces the file.
      if (base == null && e.base) {
        const title = `${page.title || "Untitled"}${FROM_FOLDER}`;
        const kept = canvas ? text : fileBody(text, id);
        if (![...store.pages.values()].some((p) => p.title === title && normal(p.body ?? "") === normal(kept))) store.createPage(title, kept, page.parent_id ?? null, canvas ? "canvas" : "page");
        e.hash = hash(text);
        fromFolder++;
        continue;
      }
      // The edit still goes on the note; what it held is kept as a note of
      // its own.
      const before = page.body ?? base;
      if (!canvas && before != null && cutOff(before, body)) {
        const copy = `${page.title || "Untitled"}${EARLIER_VERSION}`;
        store.createPage(copy, before);
        notice({ kind: "warning", text: `${e.path} in the workspace folder looks cut off. The note's earlier text was kept as "${copy}".` });
      }
      await store.updatePage(id, { body }, { base: base ?? page.body });
      Object.assign(e, { hash: hash(text), plain: true });
      this.setBase(id, e, body);
    }
    if (fromFolder) {
      notice({ kind: "warning", text: `${fromFolder === 1 ? "1 file" : `${fromFolder} files`} in the workspace folder differed from ${fromFolder === 1 ? "its note" : "their notes"} and ${fromFolder === 1 ? "was" : "were"} kept as ${fromFolder === 1 ? "a new note" : "new notes"} ending in "${FROM_FOLDER.trim()}".` });
    }
    await this.pullSections(index);
    return true;
  }

  // The note a file made from the folder became on the server: one with the
  // entry's title and the file's text that has no file of its own. Null when
  // there is none; undefined when a candidate's text can't be fetched yet.
  async sentAs(entry: IndexEntry, text: string, index: Index): Promise<Page | null | undefined> {
    const title = entry.title ?? titleFromPath(entry.path);
    const candidates = [...this.store.pages.values()].filter((p) => p.title === title && !p.archived_at && mirrored(p) && !isLocal(p.id) && !index.pages[p.id]);
    for (const candidate of candidates) {
      const page = await this.withBody(candidate);
      if (!page) return undefined;
      if (sameText(text, page)) return page;
    }
    return null;
  }

  // The position in `missing` of the page whose file `rel` most likely is:
  // the same file name in another folder, and at least 60% of the non-blank
  // lines shared with what was last written. -1 when none is. Files in one
  // folder are not compared: daily notes made from one template share most
  // of their lines.
  // The canvas outside the trash with no file in the index whose path is `rel`.
  canvasAt(rel: string, index: Index): Page | undefined {
    const pages = this.store.pages;
    return [...pages.values()].find((p) => p.kind === "canvas" && !p.archived_at && !index.pages[p.id] && pagePath(p, pages).toLowerCase() === rel.toLowerCase());
  }

  renamedFrom(rel: string, text: string, missing: string[], index: Index) {
    let best = -1;
    let bestShare = 0.6;
    missing.forEach((id, at) => {
      const entry = index.pages[id];
      if (dirOf(entry.path) === dirOf(rel) || titleFromPath(entry.path) !== titleFromPath(rel)) return;
      const page = this.store.pages.get(id);
      const body = this.baseOf(id, entry, page) ?? page?.body;
      if (body == null) return;
      const share = sharedLines(page ? pageMarkdown({ ...page, body }) : body, stripId(text));
      if (share >= bestShare) { best = at; bestShare = share; }
    });
    return best;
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

  // Folders and notes by their directory path, lowercased, since disks may
  // ignore case. A folder wins over a note of the same path.
  dirs() {
    const pages = this.store.pages;
    const byPath = new Map<string, string>();
    for (const wantFolder of [true, false]) {
      for (const page of pages.values()) {
        if (page.archived_at || page.kind === "section" || page.kind === "canvas" || (page.kind === "folder") !== wantFolder) continue;
        const key = pagePath(page, pages).slice(0, -3).toLowerCase();
        if (!byPath.has(key)) byPath.set(key, page.id);
      }
    }
    return byPath;
  }

  // The page a directory stands for, made as a folder (with its parents)
  // when there is none.
  parentFor(dir: string, dirs: Map<string, string>): string | null {
    if (!dir) return null;
    const known = dirs.get(dir.toLowerCase());
    if (known) return this.store.serverId(known);
    const parent = this.parentFor(dirOf(dir), dirs);
    const folder = this.store.createPage(dir.slice(dir.lastIndexOf("/") + 1), "", parent, "folder");
    dirs.set(dir.toLowerCase(), folder.id);
    return folder.id;
  }

  // Note paths under `dir`, relative to the vault, skipping hidden entries.
  async notes(dir: string): Promise<string[]> {
    const out: string[] = [];
    const entries = await this.fs!.readDir(this.file(dir));
    const names = new Set(entries.map((e) => e.name));
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory) out.push(...await this.notes(rel));
      else if ((entry.name.endsWith(".md") || isCanvasFile(entry.name)) && !TASK_PATHS.has(rel)) out.push(rel);
      else if (entry.name.endsWith(`.md${TEMP_SUFFIX}`) || entry.name.endsWith(`${CANVAS}${TEMP_SUFFIX}`)) {
        // Left by a write cut short before its rename. Where the file it was
        // for is gone (Android deletes it before the rename), the copy holds
        // the newest text and takes its place; otherwise that file is whole.
        const target = rel.slice(0, -TEMP_SUFFIX.length);
        const restored = !names.has(entry.name.slice(0, -TEMP_SUFFIX.length)) && this.fs!.rename &&
          await this.fs!.rename(this.file(rel), this.file(target)).then(() => true, () => false);
        if (restored) { if (!TASK_PATHS.has(target)) out.push(target); }
        else await this.fs!.remove(this.file(rel)).catch(() => {});
      }
    }
    return out;
  }
}
