import { AGENT_NOTE } from "../agent_note";
import { ApiError, Superseded } from "../api";
import type { Page, PageKind, PageVersion } from "../types";
import type { PagePublication, Publication, PublicationSettings } from "../types";
import { dayOf } from "../zone";
import { CORE, keysFor } from "../collection_keys";
import { NO_PAGE_KEY } from "../sealing";
import { derivedFields } from "../markdown";
import type { PublishedText } from "../api";
import { isNote } from "../page_kind";
import { SAVED_FOLDER, inSaved } from "../saved_folder";
import type { Store } from "../store";
import { SWITCHED, isLocal, localId, renderTemplate } from "./shared";
import { StoreTasks } from "./tasks";

export abstract class StorePages extends StoreTasks {
  // Fetches a page with its body; the list endpoint leaves bodies out. A
  // body already on this device stands in while the server is unreachable.
  async loadPage(id: string) {
    const known = this.pages.get(id);
    // An edit still waiting to be sent is newer than the server's copy.
    const waits = () => this.outbox.some((e) => "id" in e && e.id === id);
    if (known?.body != null && (isLocal(id) || waits())) return known;
    try {
      const page = await this.api.page(id);
      const edited = this.pages.get(id);
      if (edited?.body != null && waits()) return edited;
      this.pages.set(page.id, page);
      this.changed();
      return page;
    } catch (e) {
      if (!(e instanceof ApiError) || !e.unreachable) throw e;
      // A sealed copy from before the start opens once the keys load,
      // from the cached key answers when the server cannot give them.
      if (known && this._unopened.has(known)) await this.openSaved();
      const saved = this.pages.get(id);
      if (saved?.body != null) {
        this.fail(e);
        this.changed();
        return saved;
      }
      const store = this as unknown as Store;
      if (saved && inSaved(store, saved)) {
        const body = await import("../saved_offline").then((m) => m.keptText(store, saved)).catch(() => null);
        if (body != null) {
          const page = { ...(this.pages.get(id) ?? saved), body, locked: false };
          this.pages.set(id, page);
          this.fail(e);
          this.changed();
          return page;
        }
      }
      throw e;
    }
  }

  // `id`: as for createEvent.
  // `draft`: a note the assistant made, which the member keeps or discards.
  createPage(title: string, body: string, parentId: string | null = null, kind: PageKind = "page", id = localId(), draft = false) {
    const page: Page = { id, kind, title, body, parent_id: parentId, tags: [], links: [], updated_at: new Date().toISOString(), ...(draft && { draft }) };
    this.pages.set(page.id, page);
    this.enqueue({ kind: "page.create", id, uid: isLocal(id) ? crypto.randomUUID() : id, title, body, parent_id: parentId, page_kind: kind, ...(draft && { draft }) });
    return page;
  }

  // The item of a saved page follows its note, which is or was in `parentId`.
  private savedNoteChanged(id: string, ...parentIds: (string | null | undefined)[]) {
    const saved = parentIds.some((parentId) => {
      const parent = parentId ? this.pages.get(parentId) : undefined;
      return parent?.kind === "folder" && !parent.parent_id && parent.title === SAVED_FOLDER;
    });
    if (saved) void import("../saved").then((m) => m.noteChanged(this as unknown as Store, id)).catch(() => {});
  }

  // Puts a page or folder in a folder or section, or at the top level with
  // `parentId` null. Sections stay at the top level and a folder never goes
  // under a note or inside itself; a move that breaks that is ignored.
  movePage(id: string, parentId: string | null) {
    const page = this.pages.get(id);
    if (!page || (page.parent_id ?? null) === parentId) return;
    if (parentId != null) {
      const parent = this.pages.get(parentId);
      if (!parent || page.kind === "section" || (page.kind === "folder" && isNote(parent))) return;
      for (let p: Page | undefined = parent; p; p = p.parent_id ? this.pages.get(p.parent_id) : undefined) if (p.id === id) return;
    }
    this.patchPage(id, { parent_id: parentId });
    this.enqueue({ kind: "page.update", id, attrs: { parent_id: parentId } });
    this.savedNoteChanged(id, page.parent_id, parentId);
  }

  // `base`: the body the edit started from, when an editor took it before
  // a change from elsewhere replaced the one on this device. The server's
  // body is kept as a conflict copy when it differs from both that and
  // the body sent. `keepVersion`: the text this replaces goes into the
  // note's history even when a version was kept in the last 10 minutes.
  // `typed`: the person had this whole text before them, so as their agent
  // instructions it is approved. Leave it out where the app edits a note.
  async updatePage(id: string, attrs: Partial<Page>, { base, keepVersion, typed }: { base?: string | undefined; keepVersion?: boolean; typed?: boolean } = {}) {
    id = this.serverId(id);
    const known = this.pages.get(id);
    const now = new Date().toISOString();
    const edited = attrs.title != null || attrs.body != null || attrs.icon !== undefined;
    const page = { ...(known || { id, title: "", tags: [], links: [] }), ...attrs, id, updated_at: now, ...(edited ? { edited_at: now, edited_by: undefined } : {}) } as Page;
    this.pages.set(id, page);
    const baseBody = attrs.body != null ? base ?? known?.body : undefined;
    // The record's updated_at is the server's while no write to it waits;
    // behind one, the write's answer sets it (`rebase`). An editor's own
    // older base has no stamp here, so the send reads the server's.
    const waiting = [...this.outbox].reverse().find((e) => e.kind.startsWith("page.") && "id" in e && e.id === id);
    const stamp = base != null && base !== known?.body ? undefined
      : waiting ? (waiting.kind === "page.update" ? waiting.base_updated_at : undefined) : known?.updated_at;
    this.enqueue({ kind: "page.update", id, attrs, ...(baseBody != null ? { base_body: baseBody, ...(stamp ? { base_updated_at: stamp } : {}) } : {}), ...(keepVersion && { keep_version: true }), ...(typed && attrs.body != null && this.preferences[AGENT_NOTE] === id && { typed: true }) });
    if (attrs.title != null && attrs.title !== known?.title) this.savedNoteChanged(id, page.parent_id);
    return page;
  }

  // As on the server, what a folder or section held moves up a level.
  // A published page goes offline with it; pass `confirmTakedown` once the
  // user has agreed to that.
  async archivePage(id: string, { confirmTakedown = false } = {}) {
    const known = this.pages.get(id);
    if (known && this.draftOf(id)) {
      this.discardDraft(id);
      return known;
    }
    if (known && !isNote(known)) {
      for (const child of this.pages.values()) if (child.parent_id === id && !child.archived_at) this.patchPage(child.id, { parent_id: known.parent_id ?? null });
    }
    const page = this.patchPage(id, { archived_at: new Date().toISOString() });
    this.enqueue(confirmTakedown ? { kind: "page.archive", id, confirm_takedown: true } : { kind: "page.archive", id });
    this.savedNoteChanged(id, known?.parent_id);
    return page;
  }

  // Drops a page nobody wrote in. One the server has not been sent yet is
  // forgotten; otherwise it is archived.
  discardPage(id: string) {
    const unsent = isLocal(id) && this.outbox.some((e) => e.kind === "page.create" && e.id === id && !e.tried);
    if (!unsent) return this.archivePage(id);
    this.dropNote(id);
    this.pages.delete(id);
    this.outbox = this.outbox.filter((e) => !("id" in e && e.id === id));
    this.snapshot();
    this.changed();
  }

  // The public address of a published page.
  publicUrl(publication: PagePublication) {
    return publication.domain ? `https://${publication.domain}${publication.path}` : new URL(publication.path, this.server || location.origin).toString();
  }

  // Publishing talks to the server directly: a snapshot taken from a
  // queued, half-sent body would publish the wrong text. Queued edits go
  // first so the snapshot has them.
  async publish(pageId: string, settings: PublicationSettings, confirm: boolean) {
    await this.flush();
    if (this.hasQueuedEdits(pageId)) throw new ApiError(0, "Not published: this note has edits that haven't synced yet.");
    return this.keepPublication(pageId, await this.api.publish(pageId, settings, confirm, await this.textToPublish(pageId)));
  }

  publicationCheck(pageId: string) {
    return this.textToPublish(pageId).then((text) => this.api.publicationCheck(pageId, text));
  }

  // The server cannot read an encrypted page, so publishing one sends the
  // title and body this device decrypted, and the note each [[link]] goes
  // to, since the server cannot read the titles to resolve them.
  protected async textToPublish(pageId: string): Promise<PublishedText | undefined> {
    if (!(await this.encryptsPages())) return undefined;
    const page = await this.loadPage(pageId);
    if (page.locked || page.body == null) throw new ApiError(403, NO_PAGE_KEY);
    const link_targets: Record<string, string> = {};
    const resolve = this.linkResolver();
    for (const title of derivedFields(page.body).links) {
      const target = resolve(title);
      if (target) link_targets[title.toLowerCase()] = target.id;
    }
    return { title: page.title, body: page.body, link_targets };
  }

  async updatePublication(pageId: string, settings: PublicationSettings) {
    return this.keepPublication(pageId, await this.api.updatePublication(pageId, settings));
  }

  async unpublish(pageId: string, confirmTakedown = false) {
    return this.keepPublication(pageId, await this.api.unpublish(pageId, confirmTakedown));
  }

  protected keepPublication(pageId: string, publication: Publication) {
    const known = this.pages.get(pageId);
    if (known) {
      const { path, domain, live, stale, closed, published_at } = publication;
      this.pages.set(pageId, { ...known, publication: { path, ...(domain !== undefined && { domain }), live, stale, ...(closed && { closed }), published_at } });
      this.changed();
    }
    return publication;
  }

  async restorePage(id: string, only: { publish?: boolean; unless?: string[] } = {}) {
    const page = this.patchPage(id, { archived_at: null });
    this.enqueue({ kind: "page.restore", id, ...only });
    this.savedNoteChanged(id, this.pages.get(id)?.parent_id);
    return page;
  }

  // Erases an archived page on the server. Not queued: it cannot be undone.
  async deletePage(id: string) {
    await this.api.delete(`/pages/${id}`);
    const parentId = this.pages.get(id)?.parent_id;
    this.pages.delete(id);
    this.savedNoteChanged(id, parentId);
    this.deletedPages.add(id);
    this.snapshot();
    this.changed();
  }

  async favoritePage(id: string) {
    const page = this.patchPage(id, { favorite: !this.pages.get(id)?.favorite });
    this.enqueue({ kind: "page.favorite", id });
    return page;
  }

  // A sealed name this device cannot open reads as "Encrypted name", and so
  // does a plain one where notes are encrypted, which no member wrote.
  async pageVersions(id: string) {
    return Promise.all((await this.api.pageVersions(id)).map((v) => this.openVersionName(v)));
  }

  // A version's title and body, opened on this device when it was sealed.
  async pageVersion(id: string, versionId: string): Promise<{ title: string; body: string }> {
    const v = await this.api.pageVersion(id, versionId);
    if (v.ciphertext == null) {
      // As for a plain page (`Sealing.open`): where notes are encrypted, no
      // member wrote this text.
      if (await this.encryptsPages()) throw new ApiError(403, NO_PAGE_KEY);
      return { title: v.title ?? "", body: v.body ?? "" };
    }
    const opened = await this.openSealed(id, v.ciphertext, v.key_version!);
    if (!opened) throw new ApiError(403, NO_PAGE_KEY);
    return { title: String(opened.title ?? ""), body: String(opened.body ?? "") };
  }

  // The server keeps the text it holds, so queued edits go first. `seen`:
  // the text the member named; when the note holds another by now, nothing
  // is saved and the note is loaded again.
  async savePageVersion(id: string, name: string, seen: { title: string; body: string | undefined }) {
    await this.flush();
    if (this.hasQueuedEdits(id)) throw new ApiError(0, "Not saved: this note has edits that haven't synced yet.");
    id = this.serverId(id);
    const page = this.pages.get(id);
    if (page?.title === seen.title && page.body === seen.body) {
      try {
        return await this.openVersionName(await this.api.savePageVersion(id, name, page.updated_at));
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 409)) throw e;
      }
    }
    await this.loadPage(id);
    throw new ApiError(409, "Not saved: this note changed on another device. Check its text, then save again.");
  }

  // A blank name removes the one it has.
  async namePageVersion(id: string, versionId: string, name: string) {
    return this.openVersionName(await this.api.namePageVersion(id, versionId, name));
  }

  private async openVersionName({ ciphertext, key_version, ...version }: PageVersion): Promise<PageVersion> {
    const closed = { ...version, name: "Encrypted name", unreadable: true };
    if (ciphertext == null) return version.name && (await this.encryptsPages()) ? closed : version;
    const opened = await this.openSealed(version.id, ciphertext, key_version!);
    return opened ? { ...version, name: String(opened.name ?? "") } : closed;
  }

  private openSealed(id: string, ciphertext: string, key_version: number) {
    return keysFor(this).open({ id, extension_id: CORE, collection: "pages", created_at: "", updated_at: "", ciphertext, key_version })
      .then((row) => row.data ?? null, () => null);
  }

  private hasQueuedEdits(id: string) {
    return this.outbox.some((e) => e.kind.startsWith("page.") && "id" in e && e.id === id);
  }

  // A copy made on the server, with template placeholders filled in. The
  // server cannot read an encrypted page, so this device copies it.
  async duplicatePage(id: string) {
    if (await this.encryptsPages()) {
      const page = await this.loadPage(id);
      if (page.locked || page.body == null) throw new ApiError(403, NO_PAGE_KEY);
      const title = page.title || "Untitled";
      const body = page.template ? renderTemplate(page.body, title, dayOf(new Date(), this.pref("timezone") || undefined)) : page.body;
      const created = await this.api.createPage(page.title, body);
      const copy = page.icon || page.tags.length ? await this.api.updatePage(created.id, { icon: page.icon ?? null, tag_names: page.tags.join(",") }, created.tags) : created;
      this.pages.set(copy.id, copy);
      this.snapshot();
      this.changed();
      return copy;
    }
    const copy = await this.api.duplicatePage(id);
    this.pages.set(copy.id, copy);
    this.snapshot();
    this.changed();
    return copy;
  }

  protected patchPage(id: string, attrs: Partial<Page>): Page {
    const known = this.pages.get(id);
    const page = { ...(known || { id, title: "", tags: [], links: [] }), ...attrs, id, updated_at: new Date().toISOString() } as Page;
    if (known) this.pages.set(id, page);
    return page;
  }

  // Why a write to `collection` would be refused on this device for want of
  // its key, or null.
  // A check that outlives a workspace switch refuses, so the write is not
  // queued into the workspace opened since.
  async writeBlocked(collection: "pages" | "calendar_events") {
    try {
      return (await this.api.sealing?.blocked(collection)) ?? null;
    } catch (e) {
      if (e instanceof Superseded) return SWITCHED;
      throw e;
    }
  }

  writeBlockedNow(collection: "pages" | "calendar_events") {
    try {
      return this.api.sealing?.blockedNow(collection) ?? null;
    } catch (e) {
      if (e instanceof Superseded) return SWITCHED;
      throw e;
    }
  }

  protected async encryptsPages() {
    return (await this.api.sealing?.encrypts("pages")) === true;
  }
}
