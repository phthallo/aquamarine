import type { Store } from "../../store";
import { OWN_RECORDS, type OwnCollection } from "../../extensions/own";
import { defaultsFor } from "./defaults";
import type { Part, SavedView } from "./types";

// The most fields a list's row has under its title (model.js VIEW_PARTS).
const ROW_FIELDS = 7;

// All records of a collection made without an extension: a table of every
// field, or in a narrow place a list with the first ones.
export function ownListView(store: Store, own: OwnCollection, narrow: boolean): SavedView {
  const source = { kind: "records", extension: own.id, collection: OWN_RECORDS } as const;
  const fields = own.order.filter((id) => id !== "title");
  const parts: Part[] = [{ part: "title" }, ...fields.slice(0, ROW_FIELDS).map((id) => ({ part: "field", field: id, as: "text", label: true }) as const)];
  const kind = narrow ? { kind: "custom", layout: { arrange: "list", size: "medium", parts } } as const : { kind: "table" } as const;
  // Without a column, a table would choose some.
  return { ...defaultsFor(store, source), id: `all-${own.id}`, name: own.name, source, created_at: "", columns: ["title", ...fields], ...kind } as SavedView;
}
