import { other_forms } from "./wasm/aquamarine_wasm.js";
import { wasmLoaded } from "./wasm";

// The other forms of each word of a search ("sticker" for "stickers"), found
// by the server's rules (crates/aquamarine-core/src/note_search.rs) built as
// WebAssembly. `whole` finds any of them as a whole word in lowercase text.
export type WordForms = Map<string, { forms: string[]; whole: RegExp }>;

export const NO_FORMS: WordForms = new Map();
// The last query's, since a search asks again for each record.
let last = { query: "", forms: NO_FORMS };

export function otherForms(query: string): WordForms {
  if (!wasmLoaded()) return NO_FORMS;
  if (query !== last.query) {
    const found = Object.entries<string[]>(JSON.parse(other_forms(query)));
    last = { query, forms: new Map(found.map(([word, forms]) => [word, { forms, whole: new RegExp(`(?<![\\p{L}\\p{N}])(?:${forms.join("|")})(?![\\p{L}\\p{N}])`, "u") }])) };
  }
  return last.forms;
}
