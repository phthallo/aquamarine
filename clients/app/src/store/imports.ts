import { ApiError } from "../api";
import type { Page, PageKind } from "../types";
import { CORE, keysFor } from "../collection_keys";
import type { Placed } from "../attachments";
import type { SourceFile } from "../importers/types";
import type { Workspace } from "../importers/plan";
import { StoreDaily } from "./daily";
import { DAILY_FOLDER } from "./shared";
import { isClosed } from "../task_status";

// A page an import or a blueprint makes, with the id chosen here.
export interface NewPage { id: string; title: string; body: string; kind: PageKind; parent_id: string | null; template?: boolean; icon?: string | null }

const NO_KEY = "Notes are end-to-end encrypted and this device has no key for them.";

async function asFiles(files: SourceFile[]) {
  const { typeFor } = await import("../vault_import");
  return files.map(({ path, bytes }) => ({ name: path, file: new File([new Uint8Array(bytes)], path.split("/").pop()!, { type: typeFor(path) }) }));
}

export abstract class StoreImports extends StoreDaily {
  // Files an import adds as attachments, under their own names. A file whose
  // name and bytes are already here is not sent again. `placed` maps each
  // file's path in the export to its name in the workspace.
  async importFiles(files: SourceFile[]): Promise<{ placed: Placed; added: number; failed: number }> {
    if (!files.length) return { placed: new Map(), added: 0, failed: 0 };
    await this.attachments.load();
    const { placed, added, failed } = await this.attachments.importFiles(await asFiles(files));
    return { placed, added, failed: failed.length };
  }

  // Writes `pages`, parents before what they hold, in batches the server
  // takes whole, sealed here where notes are end-to-end encrypted. Sends
  // what the outbox holds first, so no parent is a page the server lacks.
  // A batch refused after others were written stops with ImportStopped;
  // a workspace switch stops it with no retry, which would write into the
  // other workspace. Answers the pages written.
  async writePages(pages: NewPage[]): Promise<Page[]> {
    const generation = this._generation;
    await this.flush();
    const api = this.api;
    const sealing = api.sealing;
    if ((await this.encryptsPages()) && !keysFor(this).holds(CORE, "pages")) throw new ApiError(403, NO_KEY);
    const items: Record<string, unknown>[] = [];
    for (const { id, ...attrs } of pages) {
      items.push({ ...(sealing ? await sealing.page(id, attrs) : attrs), id });
    }
    const { batches, ImportStopped } = await import("../vault_import");
    const written: Page[] = [];
    const switched = () => new ApiError(409, `${written.length} of ${pages.length} pages written. The workspace changed during the import.`);
    try {
      for (const run of batches(items)) {
        if (this.stale(generation)) throw switched();
        // Named for sealed pages; the batch takes plain ones where notes are not sealed.
        const made = await api.writeSealedPages(run);
        if (this.stale(generation)) throw switched();
        for (const page of made) {
          if (!this.outbox.some((e) => "id" in e && e.id === page.id)) this.pages.set(page.id, page);
          written.push(page);
        }
      }
    } catch (e) {
      if (!written.length || this.stale(generation)) throw e;
      throw new ImportStopped({ created: written.length, updated: 0, skipped: 0 }, pages.length, e as Error);
    } finally {
      this.snapshot();
      this.changed();
    }
    return written;
  }

  // The workspace as an import matches against it, read again so that the
  // pages of a batch whose answer was lost match and are not made twice.
  // Encrypted notes are matched by title and text, so it waits for this
  // device to open them. `workflows`: those already set up, as
  // "<extension>/<id>".
  async importWorkspace(workflows: string[] = []): Promise<Workspace> {
    const encrypted = await this.encryptsPages();
    if (encrypted && !keysFor(this).holds(CORE, "pages")) throw new ApiError(403, NO_KEY);
    await this.refresh();
    if (encrypted) await this._encryptedLoad;
    return {
      pages: [...this.pages.values()],
      // A body the bulk load did not bring is read.
      body: async (page: Page) => (await this.loadPage(page.id).catch(() => undefined))?.body ?? undefined,
      placed: async (files: SourceFile[]) => { await this.attachments.load(); return this.attachments.placedFiles(await asFiles(files)); },
      hasFile: async (name: string) => { if (!this.attachments.loaded) await this.attachments.load(); return !!this.attachments.find(name); },
      tasks: [...this.tasks.values()].filter((t) => !isClosed(t)),
      projects: [...this.projects.values()],
      routines: [...this.routines.values()],
      workflows,
      dailyFolder: DAILY_FOLDER
    };
  }
}
