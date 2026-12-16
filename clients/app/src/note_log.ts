import { note_append, note_tidy, note_upsert } from "./wasm/aquamarine_wasm.js";
import { wasmReady } from "./wasm";

// Section writes that add only what a section lacks
// (crates/aquamarine-core/src/note_write/log.rs) built as WebAssembly, so a
// device applies notes_upsert and notes_append to an end-to-end encrypted
// note as the server applies them to one it can read.

// `today` is YYYY-MM-DD; `order` the user's date format when it names one.
export interface LogContext { today: string; order: "mdy" | "dmy" | null; title: string }

export type EntryResult = { entry: string } & ({ outcome: "added" } | { outcome: "kept"; existing: string });

export interface Upserted { body: string; results: EntryResult[]; repeated_section: boolean }

export interface Tidied { body: string; merged: number; check: string[] }

function parsed<T>(json: string): T {
  const out = JSON.parse(json);
  if (out.error) throw new Error(out.error);
  return out;
}

export async function noteUpsert(body: string, section: string, entries: string[], cx: LogContext): Promise<Upserted> {
  await wasmReady;
  return parsed(note_upsert(body, section, JSON.stringify(entries), cx.today, cx.order ?? "", cx.title));
}

export async function noteAppend(body: string, text: string, cx: LogContext): Promise<Upserted> {
  await wasmReady;
  return parsed(note_append(body, text, cx.today, cx.order ?? "", cx.title));
}

export async function noteTidy(body: string, cx: LogContext): Promise<Tidied> {
  await wasmReady;
  return parsed(note_tidy(body, cx.today, cx.order ?? "", cx.title));
}
