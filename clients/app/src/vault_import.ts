// Reads an Obsidian vault on this device, as app/models/vault_import.rb does
// on the server: a zip or a set of .md files. Used when notes are end-to-end
// encrypted, since the server cannot write pages it cannot read, and to show
// what an import will do before it is sent.
import { unzipSync } from "fflate";
import { ApiError } from "./api";

export const MAX_ENTRIES = 5000;
export const MAX_NOTE_BYTES = 2 * 1024 * 1024;
const HIDDEN = /(^|\/)\./;

// A note to import: its path in the vault, its folders, its title and its text.
export interface VaultNote { path: string; folders: string[]; title: string; body: string }

// A .md file that is not imported, and why.
export interface RejectedFile { path: string; reason: "too-large" | "not-text" | "no-title" }

export async function readVault(files: File[]): Promise<{ notes: VaultNote[]; skipped: number; rejected: RejectedFile[] }> {
  const zip = files.find((f) => f.name.toLowerCase().endsWith(".zip"));
  const raw: [string, Uint8Array][] = [];
  const rejected: RejectedFile[] = [];
  if (zip) {
    const bytes = new Uint8Array(await zip.arrayBuffer());
    let entries: Record<string, Uint8Array>;
    let count = 0;
    try {
      entries = unzipSync(bytes, {
        filter: (file) => {
          if (++count > MAX_ENTRIES) throw new ApiError(422, `The archive has more than ${MAX_ENTRIES} files.`);
          if (!file.name.endsWith(".md")) return false;
          if (file.originalSize > MAX_NOTE_BYTES) { rejected.push({ path: file.name, reason: "too-large" }); return false; }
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
  const skipped = rejected.length;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const notes: VaultNote[] = [];
  for (const [path, bytes] of raw.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (HIDDEN.test(path) || !path.endsWith(".md")) continue;
    let body: string;
    try { body = decoder.decode(bytes); } catch { rejected.push({ path, reason: "not-text" }); continue; }
    const segments = path.replace(/^\//, "").split("/").filter((s) => s.trim());
    const title = segments.pop()!.slice(0, -3).trim();
    if (title) notes.push({ path, folders: segments.map((s) => s.trim().slice(0, 200)), title: title.slice(0, 200), body });
    else rejected.push({ path, reason: "no-title" });
  }
  return { notes, skipped, rejected };
}

// The server's limits for one write of sealed pages (POST /pages/batch),
// with room under its 16 MB body limit for the JSON around the ciphertext.
export const BATCH_PAGES = 200;
export const BATCH_BYTES = 12 * 1024 * 1024;

// Splits `items` into runs of at most BATCH_PAGES whose JSON is at most
// BATCH_BYTES, in order. An item larger than that goes alone.
export function batches<T>(items: T[]): T[][] {
  const out: T[][] = [];
  let run: T[] = [];
  let bytes = 0;
  for (const item of items) {
    const size = JSON.stringify(item).length;
    if (run.length && (run.length >= BATCH_PAGES || bytes + size > BATCH_BYTES)) { out.push(run); run = []; bytes = 0; }
    run.push(item);
    bytes += size;
  }
  if (run.length) out.push(run);
  return out;
}

// An encrypted import refused after some batches were written. `result`
// counts the notes those batches wrote, of `total`; importing the same
// files again writes the rest.
export class ImportStopped extends Error {
  constructor(readonly result: { created: number; updated: number; skipped: number }, readonly total: number, cause: Error) {
    super(cause.message);
  }
}

// What importing one file does. "replaced": a later file has the same
// folders and title, so its text is the one kept.
export type ImportOutcome = "create" | "overwrite" | "unchanged" | "replaced" | RejectedFile["reason"];
export interface ImportPlanItem { path: string; outcome: ImportOutcome }
