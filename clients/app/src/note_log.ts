import { note_append, note_tidy, note_upsert } from "./wasm/aquamarine_wasm.js";
import { wasmLoaded, wasmReady } from "./wasm";

// Section writes that add only what a section lacks
// (crates/aquamarine-core/src/note_write/log.rs) built as WebAssembly, so a
// device applies notes_upsert and notes_append to an end-to-end encrypted
// note as the server applies them to one it can read.

// `today` is YYYY-MM-DD; `order` the user's date format when it names one.
export interface LogContext { today: string; order: "mdy" | "dmy" | null; title: string }

export type EntryResult = { entry: string } & ({ outcome: "added" } | { outcome: "kept"; existing: string });

export interface Upserted { body: string; results: EntryResult[]; repeated_section: boolean }

// `kept_both`: the first line of each moved entry kept beside a different
// entry for the same day. `left`: headings of repeats left in place because
// they hold sub-headings.
export interface Tidied { body: string; merged: number; kept_both: string[]; left: string[] }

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

// What a waiting notes_upsert or notes_append would leave `body` as, for
// its preview. Null until the WebAssembly has loaded.
export function addedNow(tool: string, body: string, args: Record<string, unknown>, cx: LogContext): string | null {
  if (!wasmLoaded()) return null;
  const text = (key: string) => (typeof args[key] === "string" ? (args[key] as string) : "");
  const out = tool === "notes_upsert"
    ? note_upsert(body, text("section"), JSON.stringify(Array.isArray(args.entries) ? args.entries : []), cx.today, cx.order ?? "", cx.title)
    : note_append(body, text("text"), cx.today, cx.order ?? "", cx.title);
  const done = JSON.parse(out);
  return done.error ? null : (done.body as string);
}

// The note with its repeated sections merged. Null until the WebAssembly has
// loaded, as a note on screen cannot wait for it.
export function tidiedNow(body: string, cx: LogContext): Tidied | null {
  if (!wasmLoaded()) return null;
  const done = JSON.parse(note_tidy(body, cx.today, cx.order ?? "", cx.title));
  return done.error ? null : done;
}
