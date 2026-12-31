import type { Store } from "./store";
import { dateOrder } from "./date_phrases";
import { noteTitle } from "./format";
import { fieldsOf } from "./views/generic/model.js";
import { sourceChoices } from "./views/generic/sources";
import type { ViewSource } from "./views/generic/types";
import { hostFor } from "./extensions/hosts";
import { filter_words } from "./wasm/aquamarine_wasm.js";
import { wasmLoaded } from "./wasm";
import { dayOf } from "./zone";

// A typed line as the filter of a list, read on the device by
// crates/aquamarine-core/src/dates/filter_words.rs. The line is never sent.
export interface FilterWords {
  source: ViewSource;
  // As a saved view keeps it (views/generic/types.ts).
  filter: Record<string, string>;
  // The runs of words that are in neither, by their place in the line.
  unread: { from: number; to: number; words: string }[];
}

// Null until the WebAssembly has loaded.
export function filterWords(store: Store, line: string): FilterWords | null {
  if (!wasmLoaded()) return null;
  const records = sourceChoices(store).filter((c) => c.source.kind === "records");
  const known = hostFor(store)?.collections() ?? [];
  const collections = records.map(({ source, name }) => {
    const schema = known.find((c) => source.kind === "records" && c.extensionId === source.extension && c.collection === source.collection)?.schema ?? {};
    return {
      names: [name, name.slice(name.indexOf(": ") + 1)],
      fields: fieldsOf(schema).filter((f) => f.id !== "tags").map((f) => (f.type === "boolean"
        ? { key: f.id, label: "", choices: [{ id: "true", name: f.label }] }
        : { key: f.id, label: f.label, choices: (f.options ?? []).map((o) => ({ id: o.value, name: o.label })) }))
    };
  });
  const pages = [...store.pages.values()].filter((p) => !p.archived_at);
  const parents = new Set(pages.map((p) => p.parent_id));
  const names = {
    projects: store.projectList.map((p) => ({ id: p.id, name: p.name, keyword: p.keyword ?? null, other_names: p.other_names ?? [] })),
    tags: [...new Set([...store.tasks.values(), ...pages].flatMap((x) => x.tags ?? []))].filter((tag) => !store.heldTags.has(tag)),
    folders: pages.filter((p) => parents.has(p.id)).map((p) => ({ id: p.id, name: noteTitle(p) })),
    collections,
    shared: store.shared
  };
  const read = JSON.parse(filter_words(line, dayOf(new Date(), store.timezone), dateOrder(store.pref("date_format")) ?? "", JSON.stringify(names)));
  return {
    source: read.source.kind === "records" ? records[read.source.collection].source : read.source,
    filter: read.filter,
    unread: read.unread.map((run: { from: number; to: number }) => ({ ...run, words: line.slice(run.from, run.to) }))
  };
}
