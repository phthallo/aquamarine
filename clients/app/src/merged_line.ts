// "Merged from Ana B" in the details of a record that others were merged into,
// as a tree of elements: the page of an extension draws it in its frame
// (app_parts.ts), and a project's dialog through screens/merged_from.tsx.
import type { Node } from "./extensions/app_parts";
import { mergeOff } from "./merge_menu";
import { mergesInto } from "./merges";
import { attempt } from "./notify";
import { hiddenName, type Of } from "./same_person";
import type { Store } from "./store";

// The button's name.
export const MERGED = "merged";

// The names of the hidden records, by the merge: nobody can change one while
// it stands. Undefined until read.
const names = new Map<string, string | undefined>();

export function mergedLine(store: Store, of: Of, id: string, draw: () => void) {
  const known = () => (mergeOff(store, of) === null ? [] : mergesInto(store, id));
  return {
    // Reads the name of a record that is the only one.
    read() {
      const [merge, more] = known();
      if (!merge?.id || more || store.offline || names.has(merge.id)) return;
      const key = merge.id;
      names.set(key, undefined);
      void hiddenName(store, of, merge.from_id).then((name) => { names.set(key, name); draw(); }, () => names.delete(key));
    },
    tree(): Node[] {
      const merges = known(), off = mergeOff(store, of);
      if (!merges.length) return [];
      const name = merges.length === 1 ? names.get(merges[0]!.id ?? "") : undefined;
      return [{ tag: "div", cls: "facts merged-line", kids: [
        {
          tag: "button", cls: "facts-more", press: MERGED, text: name ? "Merged from " : `Merged from ${merges.length} record${merges.length === 1 ? "" : "s"}`,
          attrs: { "aria-haspopup": "dialog", ...(off && { "aria-disabled": "true" }) }, ...(name && { kids: [{ tag: "bdi", text: name }] })
        },
        ...(off ? [{ tag: "span", text: off }] : [])
      ] }];
    },
    press: () => attempt(async () => (await import("./screens/merged_from")).openMerged(store, of, id))
  };
}
