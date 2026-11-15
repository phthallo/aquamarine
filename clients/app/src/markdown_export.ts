import { strToU8, zipSync } from "fflate";
import { isNote, type Store } from "./store";
import { pageMarkdown, pagePath } from "./vault";

// The workspace name as the server writes it in file names.
function slug(name: string) {
  return name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join("-") || "workspace";
}

// The server refuses the zip of an encrypted workspace, as it cannot read
// the notes, so this device builds it: one file per active note at the path
// the server's zip gives it. Notes this device cannot open are left out.
export async function markdownExport(store: Store) {
  if (!(await store.api.sealing?.encrypts("pages"))) return store.api.exportWorkspace("zip");
  const pages = store.pages;
  const used = new Map<string, number>();
  const files: Record<string, Uint8Array> = {};
  // In id order, as the server numbers same-named files.
  for (const page of [...pages.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (!isNote(page) || page.archived_at || page.locked) continue;
    const path = pagePath(page, pages, used);
    const full = page.body != null ? page : await store.loadPage(page.id);
    if (full.locked || full.body == null) continue;
    files[path] = strToU8(pageMarkdown(full));
  }
  const name = slug(store.accounts.find((a) => a.id === store.accountId)?.name || "");
  const date = store.today?.date || new Date().toLocaleDateString("en-CA");
  return { bytes: zipSync(files, { level: 6 }), filename: `${name}-notes-${date}.zip`, type: "application/zip" };
}
