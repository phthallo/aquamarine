// Reads the chosen files into one list of paths and bytes: the entries of a
// zip (and of zips inside it, as Notion splits a large export), or the files
// themselves. Hidden paths and macOS metadata are left out.
import { unzipSync } from "fflate";
import { ApiError } from "../api";
import type { Source, SourceFile } from "./types";

export const MAX_ENTRIES = 5000;
export const MAX_NOTE_BYTES = 2 * 1024 * 1024;
// Above the server's default cap for a file; the server refuses what is over its own.
export const MAX_FILE_BYTES = 100 * 1024 * 1024;

const HIDDEN = /(^|\/)(\.|__MACOSX\/)/;

export async function readSource(files: File[]): Promise<Source> {
  const out: SourceFile[] = [];
  const rejected: Source["rejected"] = [];
  let count = 0;
  const add = (path: string, bytes: Uint8Array, loose = false) => {
    const clean = path.normalize("NFC").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!clean || clean.endsWith("/") || HIDDEN.test(clean)) return;
    out.push({ path: clean, bytes, ...(loose && { loose }) });
  };
  const unzip = (bytes: Uint8Array, depth: number) => {
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(bytes, {
        filter: (file) => {
          if (++count > MAX_ENTRIES) throw new ApiError(422, `The archive has more than ${MAX_ENTRIES} files.`);
          if (file.name.endsWith("/") || HIDDEN.test(file.name)) return false;
          if (file.originalSize > MAX_FILE_BYTES) { rejected.push({ path: file.name, reason: "too-large" }); return false; }
          return true;
        }
      });
    } catch (e) {
      throw e instanceof ApiError ? e : new ApiError(422, "That file is not a zip archive.");
    }
    for (const [path, entry] of Object.entries(entries)) {
      if (depth === 0 && path.toLowerCase().endsWith(".zip")) unzip(entry, depth + 1);
      else add(path, entry);
    }
  };
  for (const file of files) {
    if (file.size > MAX_FILE_BYTES && !file.name.toLowerCase().endsWith(".zip")) { rejected.push({ path: file.name, reason: "too-large" }); continue; }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (file.name.toLowerCase().endsWith(".zip")) unzip(bytes, 0);
    else {
      const path = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
      add(path || file.name, bytes, !path);
    }
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files: out, rejected };
}

// The text of a file: UTF-8, or UTF-16 with its byte order mark, with any
// mark dropped. Null when it is not text in those.
export function decodeText(bytes: Uint8Array): string | null {
  try {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le", { fatal: true }).decode(bytes.subarray(2));
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be", { fatal: true }).decode(bytes.subarray(2));
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
}

// `decodeText` with Windows line endings made "\n".
export function decodeLines(bytes: Uint8Array): string | null {
  return decodeText(bytes)?.replace(/\r\n?/g, "\n") ?? null;
}

export const extensionOf = (path: string) => path.slice(path.lastIndexOf(".") + 1).toLowerCase();

// The file name without its folders.
export const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

// A title cut to the 200 characters a page title holds.
export const clip = (text: string, max = 200) => Array.from(text.trim()).slice(0, max).join("").trim();

// A date as YYYY-MM-DD in UTC, or undefined for a missing or broken one.
export function ymd(value: number | string | undefined | null): string | undefined {
  if (value == null || value === "") return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString().slice(0, 10);
}
