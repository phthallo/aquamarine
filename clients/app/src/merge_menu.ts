// "Merge with…" in the menu of a person, an organisation, a place or a project.
import { Merge } from "lucide-solid";
import { keysFor } from "./collection_keys";
import { hostFor, inDemo } from "./extensions/hosts";
import { attempt } from "./notify";
import type { MenuEntry } from "./actions/action";
import type { Store } from "./store";

type Of = "people" | "entities" | null;

// The extensions with a collection of their own name whose records can be merged.
export const mergeable = (extension: string): extension is "people" | "entities" => extension === "people" || extension === "entities";

// Null where nothing can be merged, as on a device without the key of an
// encrypted collection, else why it can't be now, or "".
export function mergeOff(store: Store, of: Of): string | null {
  const keys = keysFor(store);
  if (inDemo(store) || (of && (!hostFor(store)?.running.has(of) || (keys.encrypted(of, of) && !keys.holds(of, of))))) return null;
  return store.offline ? "Connect to merge" : "";
}

// `then`: opens the record that stays.
export const mergeWith = (store: Store, of: Of, id: string, then: (kept: string) => void) => attempt(async () => {
  const kept = await (await import("./screens/merge_with")).mergeWith(store, of, id);
  if (kept) then(kept);
});

export function mergeEntry(store: Store, of: Of, id: string, then: (kept: string) => void): MenuEntry[] {
  const why = mergeOff(store, of);
  return why === null ? [] : [{ label: "Merge with…", glyph: Merge, disabled: !!why, why, run: () => void mergeWith(store, of, id, then) }];
}

// The same icon for the page of an extension, whose frame can't load one.
export const MERGE_ICON = `<svg class="lucide" xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 6 4-4 4 4"/><path d="M12 2v10.3a4 4 0 0 1-1.172 2.872L4 22"/><path d="m20 22-5-5"/></svg>`;
