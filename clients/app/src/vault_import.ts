// Reads an Obsidian vault on this device, as app/models/vault_import.rb does
// on the server: a zip or a set of .md files. Used when notes are end-to-end
// encrypted, since the server cannot write pages it cannot read.
import { unzipSync } from "fflate";
import { ApiError } from "./api";

export const MAX_ENTRIES = 5000;
export const MAX_NOTE_BYTES = 2 * 1024 * 1024;
const HIDDEN = /(^|\/)\./;

// A note to import: its folders, its title and its text.
export interface VaultNote { folders: string[]; title: string; body: string }

export async function readVault(files: File[]): Promise<{ notes: VaultNote[]; skipped: number }> {
  const zip = files.find((f) => f.name.toLowerCase().endsWith(".zip"));
  const raw: [string, Uint8Array][] = [];
  let skipped = 0;
  if (zip) {
    const bytes = new Uint8Array(await zip.arrayBuffer());
    let entries: Record<string, Uint8Array>;
    let count = 0;
    try {
      entries = unzipSync(bytes, {
        filter: (file) => {
          if (++count > MAX_ENTRIES) throw new ApiError(422, `The archive has more than ${MAX_ENTRIES} files.`);
          if (!file.name.endsWith(".md")) return false;
          if (file.originalSize > MAX_NOTE_BYTES) { skipped++; return false; }
          return true;
        }
      });
    } catch (e) {
      throw e instanceof ApiError ? e : new ApiError(422, "That file is not a zip archive.");
    }
    raw.push(...Object.entries(entries));
  } else {
    for (const file of files) raw.push([file.name, new Uint8Array(await file.arrayBuffer())]);
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const notes: VaultNote[] = [];
  for (const [path, bytes] of raw.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (HIDDEN.test(path) || !path.endsWith(".md")) continue;
    let body: string;
    try { body = decoder.decode(bytes); } catch { continue; }
    const segments = path.replace(/^\//, "").split("/").filter((s) => s.trim());
    const title = segments.pop()!.slice(0, -3).trim();
    if (title) notes.push({ folders: segments.map((s) => s.trim().slice(0, 200)), title: title.slice(0, 200), body });
  }
  return { notes, skipped };
}
