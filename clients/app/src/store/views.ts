import { kept } from "../kept";
import type { Page } from "../types";
import { canvasLinkTitle, fileName, withoutCopyNumber } from "../note_links";
import { isNote, isNoteOrCanvas } from "../page_kind";
import { CONFLICT_COPY, needsAttention, notificationRow, taskBlock, type LinkEdges, byPosition, byRecent, namesOf, byTreeOrder } from "./shared";
import { StoreState } from "./state";
import { isClosed } from "../task_status";
import { dayOf } from "../zone";
import { isOffer } from "../ai_session";
import { laterDismissed } from "../later_dismissed";
import { asksInNeeds } from "../needs_keys";
import type { Store } from "../store";

export abstract class StoreViews extends StoreState {
  // Views ------------------------------------------------------------------

  get inbox() { return [...this.tasks.values()].filter((t) => t.status === "inbox").sort(byPosition); }
  get openTasks() { return [...this.tasks.values()].filter((t) => !isClosed(t)).sort(byPosition); }
  get routineList() { return [...this.routines.values()].filter((r) => !r.archived_at).sort(byPosition); }
  get archivedRoutines() { return [...this.routines.values()].filter((r) => r.archived_at).sort(byPosition); }
  // The open task whose calendar block is under way.
  get currentBlockTask() {
    const now = Date.now();
    return [...this.tasks.values()].find((t) => {
      const block = !isClosed(t) && !t.parent_id ? taskBlock(t) : null;
      return block && block.start <= now && block.end > now;
    }) || null;
  }
  get runningFocus() { return [...this.focusSessions.values()].find((s) => s.ended_at == null) || null; }
  get focusHistory() { return [...this.focusSessions.values()].filter((s) => s.ended_at != null).sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at)); }
  // The last session, if it ended today by pausing its task: then both carry
  // the same time. A task put off to Someday has its own.
  get pausedFocus() {
    if (this.runningFocus) return null;
    const last = this.focusHistory[0];
    const task = last?.task_id ? this.tasks.get(last.task_id) : null;
    if (!task?.paused_at || isClosed(task) || Date.parse(task.paused_at) !== Date.parse(last.ended_at!)) return null;
    return dayOf(new Date(last.ended_at!), this.timezone) === this.today?.date ? last : null;
  }
  // Unread first, newest first within each.
  get notificationList() {
    const notice = this.crashNotice();
    return [...this.notifications.values(), ...this.notices.values(), ...(notice ? [notice] : [])].sort((a, b) => Number(a.read_at != null) - Number(b.read_at != null) || b.created_at.localeCompare(a.created_at));
  }
  get unreadCount() { return this.notificationList.filter((n) => n.read_at == null).length; }
  // The questions whether to save, or to use a tool, without asking.
  get openOffers() {
    const hidden = laterDismissed();
    return this.ai.proposals.filter((a) => isOffer(a) && !a.review?.held && !hidden.has(a.id));
  }
  // The bell's count: the unread rows that need the person, and the offers,
  // without those that the count of Needs you has.
  get attentionCount() {
    const counted = (id: string) => { const a = this.ai.actions.get(id); return a?.status === "proposed" && asksInNeeds(this as unknown as Store, a); };
    return new Set(this.notificationList.filter((n) => needsAttention(n) && !n.change_ids?.some(counted)).map(notificationRow)).size + this.openOffers.filter((a) => !counted(a.id)).length;
  }
  // Notes only; folders and sections are in `pageTree`.
  get pageList() { return [...this.pages.values()].filter((p) => !p.archived_at && isNote(p)).sort(byRecent); }
  // pageList with canvases, for lists that only open what they show.
  get openableList() { return [...this.pages.values()].filter((p) => !p.archived_at && isNoteOrCanvas(p)).sort(byRecent); }
  // Active pages, folders and sections by parent id ("" for the top level),
  // sections first, then folders, then notes, each by position and title.
  // A page whose parent is gone sits at the top level.
  get pageTree() {
    const active = [...this.pages.values()].filter((p) => !p.archived_at);
    const ids = new Set(active.map((p) => p.id));
    const tree = new Map<string, Page[]>();
    for (const p of active) {
      const key = p.parent_id && ids.has(p.parent_id) ? p.parent_id : "";
      const list = tree.get(key);
      if (list) list.push(p);
      else tree.set(key, [p]);
    }
    for (const list of tree.values()) list.sort(byTreeOrder);
    return tree;
  }
  // Notes marked as templates, by title.
  get templates() { return this.pageList.filter((p) => p.template).sort((a, b) => (a.title || "").localeCompare(b.title || "")); }
  get archivedPages() { return [...this.pages.values()].filter((p) => p.archived_at).sort(byRecent); }
  project(id: string | null | undefined) { return id == null ? null : this.projects.get(kept(id)) || null; }
  get projectList() { return [...this.projects.values()].filter((p) => !p.archived_at).sort(byPosition); }
  get archivedProjects() { return [...this.projects.values()].filter((p) => p.archived_at).sort(byPosition); }
  pageByTitle(title: string) {
    const wanted = title.trim().toLowerCase();
    return this.pageList.find((p) => p.title.toLowerCase() === wanted) || null;
  }

  // Resolves once every note of the workspace is here. Making a note when
  // none has a title, or rewriting the links to a note, waits for it, so a
  // note that is still loading is not taken for missing.
  allNotes(): Promise<void> { return this._notesIn; }
  get notesMissing() { return this._notesMissing; }

  protected missNotes() {
    if (this._notesMissing) return;
    this._notesMissing = true;
    this._notesIn = new Promise((resolve) => { this._notesArrived = resolve; });
  }

  protected notesIn() {
    this._notesMissing = false;
    this._notesArrived?.();
    this._notesArrived = null;
  }

  // Bodies come from the page endpoint; the list leaves them out, and gives
  // an encrypted title as null until loadEncryptedBodies opens it. A body
  // kept from before the page changed elsewhere is stale.
  protected takePages(pages: Page[]) {
    this.replaceRecords(this.pages, pages.map((p) => {
      const known = this.knownPage(p.id);
      const body = known?.updated_at === p.updated_at ? {} : { body: undefined };
      const page = { ...known, ...p, ...body, ...(p.title == null ? { title: known?.title ?? "" } : {}) };
      // The server leaves edited_by out once no member is behind the last edit.
      if (!p.edited_by) delete page.edited_by;
      return page;
    }));
  }

  // The note a [[link]] goes to: a title before an alias, and a note in the
  // trash only when no other has the name. A canvas of the name comes after
  // every note, and a name ending ".canvas" goes only to a canvas.
  // Encrypted notes are resolved here; the server cannot read their titles.
  linkTarget(name: string): Page | null {
    return this.linkResolver()(name);
  }

  // The titles of the folders the note a link to `title` goes to is in,
  // root first, as the workspace folder lays them out (vault.ts pagePath).
  noteFolders(title: string): string[] {
    const out: string[] = [];
    const note = this.linkTarget(title);
    for (let p = note?.parent_id ? this.pages.get(note.parent_id) : undefined; p && out.length < 50; p = p.parent_id ? this.pages.get(p.parent_id) : undefined) {
      if (p.kind !== "section") out.unshift(p.title);
    }
    return out;
  }

  // linkTarget for many names at once, such as every link in a body.
  linkResolver(): (name: string) => Page | null {
    const resolve = this.linkCache().resolve;
    return (name) => { const id = resolve(name.trim().toLowerCase()); return (id && this.pages.get(id)) || null; };
  }

  // The lowercased names `page` links to.
  linksOf(page: Page) { return [...namesOf(page).links]; }

  // Each note outside the trash with its lowercased aliases.
  noteNames(): { page: Page; aliases: string[] }[] {
    return [...this.pages.values()].filter((p) => isNote(p) && !p.archived_at && p.title?.trim()).map((page) => ({ page, aliases: namesOf(page).aliases }));
  }

  // Pages with a link that goes to `page`.
  backlinksOf(page: Page): Page[] {
    return [...(this.linkGraph().get(page.id)?.in ?? [])]
      .map((id) => this.pages.get(id)!)
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  // Which notes each page links to and which pages link to it, by id. Links
  // to oneself are left out. Rebuilt when any page record is replaced.
  linkGraph(): Map<string, LinkEdges> {
    return this.linkCache().graph;
  }

  // The "<extension>/<record id>" refs in `page`'s body on this device.
  refsOf(page: Page) { return namesOf(page).refs; }

  // Ids of the pages on this device whose body links `ref`.
  localReferrers(ref: string): string[] {
    return [...(this.linkCache().referrers.get(ref) ?? [])];
  }

  // The copies kept of `page` when another device's body would have been
  // overwritten, newest first. A copy is titled with the note's title when
  // it was made, so one made before a rename is not found.
  conflictCopiesOf(page: Page): Page[] {
    const wanted = `${page.title}${CONFLICT_COPY}`;
    return this.pageList.filter((p) => p.title === wanted);
  }

  // `pages` is written from outside the store and even replaced whole, so
  // the cache checks every record against the last build instead of
  // relying on each writer to invalidate it. Page objects are replaced,
  // never changed, so comparing them by identity is enough.
  protected linkCache() {
    const cache = this._linkCache;
    if (cache && cache.pages.length === this.pages.size) {
      let i = 0, same = true;
      for (const p of this.pages.values()) if (p !== cache.pages[i++]) { same = false; break; }
      if (same) return cache;
    }
    const pages = [...this.pages.values()];
    // Names to pages, by title and alias, then by file name: a Markdown link
    // names a page by its file (note_links.ts), which drops characters such
    // as ":" and may end in " (2)". Pages outside the trash come first.
    const named = (kind: (p: Page) => boolean) => {
      const of = pages.filter(kind);
      const groups = [of.filter((p) => !p.archived_at), of.filter((p) => p.archived_at)];
      const names = new Map<string, string>();
      const files = new Map<string, string>();
      const add = (map: Map<string, string>, name: string, id: string) => { if (name && !map.has(name)) map.set(name, id); };
      for (const group of groups) {
        for (const p of group) add(names, p.title.trim().toLowerCase(), p.id);
        for (const p of group) for (const a of namesOf(p).aliases) add(names, a, p.id);
      }
      for (const group of groups) for (const p of group) add(files, fileName(p.title).toLowerCase(), p.id);
      return (name: string) => {
        const found = names.get(name) ?? files.get(name);
        if (found) return found;
        const plain = withoutCopyNumber(name);
        return plain == null ? undefined : names.get(plain) ?? files.get(plain);
      };
    };
    const note = named(isNote);
    const canvas = named((p) => p.kind === "canvas");
    // A name ending ".canvas" goes only to a canvas; any other goes to a note
    // before a canvas of that name, as Obsidian and the server resolve it.
    const resolve = (name: string) => {
      const title = canvasLinkTitle(name);
      return title != null ? canvas(title) : note(name) ?? canvas(name);
    };
    const graph = new Map<string, LinkEdges>();
    const edges = (id: string) => { let e = graph.get(id); if (!e) graph.set(id, (e = { out: new Set(), in: new Set() })); return e; };
    const referrers = new Map<string, Set<string>>();
    for (const p of pages) {
      const { links, refs, ids } = namesOf(p);
      // A canvas's note cards name their notes by id.
      const byId = (ids ?? []).filter((id) => this.pages.has(id));
      for (const target of [...links].map(resolve).concat(byId)) {
        if (!target || target === p.id) continue;
        edges(p.id).out.add(target);
        edges(target).in.add(p.id);
      }
      for (const ref of refs) {
        const set = referrers.get(ref);
        if (set) set.add(p.id); else referrers.set(ref, new Set([p.id]));
      }
    }
    return (this._linkCache = { pages, resolve, graph, referrers });
  }
}
