import { strToU8, unzipSync, zipSync, type Zippable } from "fflate";
import type { Store } from "./store";
import { isNote } from "./page_kind";
import { pageMarkdown, pagePath } from "./vault";

// The workspace name as the server writes it in file names.
function slug(name: string) {
  return name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join("-") || "workspace";
}

// One file per active note at the path the server's zip gives it, and each
// attachment by its name at the top, where Obsidian finds `![[name]]`. The
// server refuses the zip of an encrypted workspace, as it cannot read the
// notes, so this device writes those. `skipped` counts the notes this device
// cannot open and `missing` the files it could not download.
export async function markdownExport(store: Store) {
  const files: Zippable = {};
  let skipped = 0;
  let missing = 0;
  let filename: string;
  if (!(await store.api.sealing?.encrypts("pages"))) {
    const server = await store.api.exportWorkspace("zip");
    if (!store.attachments.list().length) return { ...server, skipped: 0, missing: 0 };
    filename = server.filename;
    Object.assign(files, unzipSync(server.bytes));
  } else {
    const pages = store.pages;
    const used = new Map<string, number>();
    // In id order, as the server numbers same-named files.
    for (const page of [...pages.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
      if (!isNote(page) || page.archived_at) continue;
      if (page.locked) {
        skipped++;
        continue;
      }
      const path = pagePath(page, pages, used);
      const full = page.body != null ? page : await store.loadPage(page.id);
      if (full.locked || full.body == null) {
        skipped++;
        continue;
      }
      files[path] = strToU8(pageMarkdown(full));
    }
    const name = slug(store.accounts.find((a) => a.id === store.accountId)?.name || "");
    const date = store.today?.date || new Date().toLocaleDateString("en-CA");
    filename = `${name}-notes-${date}.zip`;
  }
  for (const attachment of store.attachments.list()) {
    if (files[attachment.name]) continue;
    try {
      // Stored as they are: most are compressed already.
      files[attachment.name] = [await store.attachments.bytes(attachment), { level: 0 }];
    } catch {
      missing++;
    }
  }
  return { bytes: zipSync(files, { level: 6 }), filename, type: "application/zip", skipped, missing };
}
