import { kept } from "./kept";
import type { Store } from "./store";
import { otherNamesOf } from "./other_names";
import { allRecords } from "./views/generic/sources";
import { people_mentions } from "./wasm/aquamarine_wasm.js";
import { wasmReady } from "./wasm";

const SHOWN = 3;

export interface LinkedPerson { id: string; name: string }

// The people `question` names, then those the notes link. Read on this device,
// which can open encrypted people and notes.
export async function linkedPeople(store: Store, question: string, noteIds: string[]): Promise<LinkedPerson[]> {
  const generation = store.generation;
  const records = await allRecords(store, "people", "people");
  const people = records.flatMap(({ id, data }) => {
    const names = [data?.name, data?.nickname].filter((n): n is string => typeof n === "string" && !!n.trim());
    return names.length && !data?.archived ? [{ id, names, other_names: otherNamesOf(data) }] : [];
  });
  if (!people.length || store.stale(generation)) return [];
  await wasmReady;
  const ids: string[] = JSON.parse(people_mentions(question, JSON.stringify(people)));
  const notes = await Promise.all(noteIds.map((id) => {
    const note = store.pages.get(id);
    return note?.body != null ? note : store.loadPage(id).catch(() => null);
  }));
  for (const note of notes) {
    for (const ref of note ? store.refsOf(note) : []) if (ref.startsWith("people/")) ids.push(kept(ref).slice("people/".length));
  }
  return [...new Set(ids)].flatMap((id) => people.filter((p) => p.id === id)).slice(0, SHOWN).map(({ id, names }) => ({ id, name: names[0]! }));
}
