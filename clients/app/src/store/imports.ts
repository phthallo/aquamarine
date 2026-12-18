import { ApiError } from "../api";
import type { Page, PageKind } from "../types";
import type { ImportResult } from "../types";
import { CORE, keysFor } from "../collection_keys";
import type { ImportPlanItem } from "../vault_import";
import { renameLinks, type Placed } from "../attachments";
import { isNote } from "../page_kind";
import { StoreDaily } from "./daily";

export abstract class StoreImports extends StoreDaily {
  // An Obsidian vault: a zip or .md files. Folders become folders, and a note
  // whose title is already in the same folder is updated. Encrypted notes
  // are imported here, as the server cannot write pages it cannot read.
  // The vault's other files go up first, so the notes can point at the
  // names a clash gave them.
  protected async importAttachments(files: File[]) {
    const found = await (await import("../vault_import")).readAttachments(files);
    if (!found.length) return { placed: new Map() as Placed, renamed: false, counts: {} };
    await this.attachments.load();
    const { placed, added, failed } = await this.attachments.importFiles(found);
    const renamed = [...placed].some(([path, name]) => path.split("/").pop() !== name.toLowerCase());
    return { placed, renamed, counts: { files: added, ...(failed.length ? { failed_files: failed.length } : {}) } };
  }

  async importNotes(files: File[]): Promise<ImportResult> {
    if (!(await this.encryptsPages())) {
      const { placed, renamed, counts } = await this.importAttachments(files);
      const sent = renamed ? await (await import("../vault_import")).rewriteNotes(files, (body, path) => renameLinks(body, path, placed)) : files;
      const result = await this.api.importNotes(sent);
      if (result.created || result.updated) await this.refresh();
      return { ...result, ...counts };
    }
    // Sends what the outbox holds, so no parent is a page the server lacks,
    // and reads the pages again: a batch whose answer was lost may have been
    // written, and matching against it keeps a retry from making it twice.
    const generation = this._generation;
    await this.refresh();
    const { notes, skipped } = await this.readImport(files, true);
    const { placed, renamed, counts } = await this.importAttachments(files);
    if (renamed) for (const note of notes) note.body = renameLinks(note.body, note.path, placed);
    const { folders, existing, key } = this.importIndex();
    const api = this.api;
    const sealing = api.sealing!;
    // Sealed here, parents before what they hold, and written in batches
    // the server takes whole. `counts`: what the write adds to the result.
    const writes: { item: Record<string, unknown>; counts?: "created" | undefined }[] = [];
    const make = async (title: string, body: string, parent: string | null, kind: PageKind) => {
      const page: Page = { id: crypto.randomUUID(), kind, title, body, parent_id: parent, tags: [], links: [], updated_at: "" };
      const attrs = { title, body, kind, ...(parent ? { parent_id: parent } : {}) };
      writes.push({ item: { ...(await sealing.page(page.id, attrs)), id: page.id }, counts: kind === "folder" ? undefined : "created" });
      return page;
    };
    for (const note of notes) {
      let parent: string | null = null;
      for (const name of note.folders) {
        const k = key(parent, name);
        let folder = folders.get(k);
        if (!folder) folders.set(k, (folder = await make(name, "", parent, "folder")));
        parent = folder.id;
      }
      const match = await this.importMatch(existing, key, parent, note.title, note.body);
      if (!match.page) {
        const k = key(parent, match.title);
        const created = await make(match.title, note.body, parent, "page");
        existing.set(k, created);
        if (!folders.has(k)) folders.set(k, created);
      }
    }
    const result: ImportResult = { created: 0, updated: 0, skipped, ...counts };
    const total = writes.filter((w) => w.counts).length;
    // Sealed with the keys of the workspace the import started in, so a
    // switch stops it, with no Retry: that would import into the new one.
    const switched = () => new ApiError(409, `${result.created + result.updated} of ${total} notes imported. The workspace changed during the import.`);
    const { batches, ImportStopped } = await import("../vault_import");
    try {
      for (const run of batches(writes)) {
        if (this.stale(generation)) throw switched();
        const pages = await api.writeSealedPages(run.map((w) => w.item));
        for (const w of run) if (w.counts) result[w.counts]++;
        if (this.stale(generation)) throw switched();
        for (const page of pages) if (!this.outbox.some((e) => "id" in e && e.id === page.id)) this.pages.set(page.id, page);
      }
    } catch (e) {
      if ((!result.created && !result.updated) || this.stale(generation)) throw e;
      throw new ImportStopped(result, total, e as Error);
    } finally {
      this.snapshot();
      this.changed();
    }
    return result;
  }

  // What importNotes(files) would do with each file, by path, without
  // writing anything.
  async previewImport(files: File[]): Promise<ImportPlanItem[]> {
    const { notes, rejected } = await this.readImport(files, await this.encryptsPages());
    const { folders, existing, key } = this.importIndex();
    const items: ImportPlanItem[] = rejected.map(({ path, reason }) => ({ path, outcome: reason }));
    // The folders and notes the import would make are added as it goes, as
    // the import does, so a later file matches them.
    const planned = (k: string, title: string, kind: PageKind, body: string) =>
      ({ id: `planned\n${k}`, kind, title, body, parent_id: null, tags: [], links: [], updated_at: "" }) as Page;
    for (const note of notes) {
      let parent: string | null = null;
      for (const name of note.folders) {
        const k = key(parent, name);
        let folder = folders.get(k);
        if (!folder) folders.set(k, (folder = planned(k, name, "folder", "")));
        parent = folder.id;
      }
      const match = await this.importMatch(existing, key, parent, note.title, note.body);
      if (!match.page) {
        const k = key(parent, match.title);
        const page = planned(k, match.title, "page", note.body);
        existing.set(k, page);
        if (!folders.has(k)) folders.set(k, page);
      }
      items.push({ path: note.path, outcome: match.page ? "unchanged" : match.copy ? "copy" : "create" });
    }
    return items.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }

  // Where an imported note goes, as the server's import decides: the note of
  // that title when it has the same text, else the first free or identical
  // "Title (imported)", "Title (imported 2)"... An existing note is never
  // changed. `page`: the note it matches; null when one titled `title` is made.
  protected async importMatch(existing: Map<string, Page>, key: (parent: string | null, title: string) => string, parent: string | null, title: string, body: string) {
    let name = title;
    let base: string | null = null;
    for (let n = 1; ; n++) {
      const page = existing.get(key(parent, name));
      if (!page) return { page: null, title: name, copy: base !== null };
      // A body the bulk load did not bring is read.
      const text = page.body ?? (await this.loadPage(page.id).catch(() => undefined))?.body;
      if (text === body) return { page, title: name, copy: base !== null };
      base ??= page.title;
      name = (await import("../vault_import")).copyTitle(base, n);
    }
  }

  protected async readImport(files: File[], encrypted: boolean) {
    const { readVault } = await import("../vault_import");
    if (!encrypted) return readVault(files);
    if (!keysFor(this).holds(CORE, "pages")) throw new ApiError(403, "Notes are end-to-end encrypted and this device has no key for them.");
    const read = await readVault(files);
    // Titles and bodies are only known once the encrypted pages are open here.
    await this._encryptedLoad;
    return read;
  }

  // Active folders and notes by parent and lowercased title, as an import
  // matches them.
  protected importIndex() {
    const key = (parent: string | null, title: string) => `${parent ?? ""}\n${title.toLowerCase()}`;
    const folders = new Map<string, Page>();
    const existing = new Map<string, Page>();
    for (const p of this.pages.values()) {
      if (p.archived_at) continue;
      if (p.kind === "folder" || isNote(p)) { const k = key(p.parent_id ?? null, p.title.trim()); if (!folders.has(k)) folders.set(k, p); }
      if (isNote(p)) { const k = key(p.parent_id ?? null, p.title); if (!existing.has(k)) existing.set(k, p); }
    }
    return { folders, existing, key };
  }
}
