// The demo's collection made without an extension, as the server lists it
// (routes/collections.rs). Its records are in extension_records.ts.
import { ownView, type OwnCollection } from "../extensions/own";

const property = (title: string, rest: Record<string, unknown>) => ({ title, ...rest });
const date = { type: "string", format: "date", pattern: "^\\d{4}-\\d\\d-\\d\\d$" };

export const LENT_BOOKS: OwnCollection = {
  id: "own-1e47b005", name: "Lent books", singular: "book", icon: "book",
  listing: { title: "title", subtitle: "who_has_it" },
  schema: {
    properties: {
      title: property("Book", { type: "string", maxLength: 2000 }),
      who_has_it: property("Who has it", { type: "string", maxLength: 120, "x-ref": "people/people" }),
      lent_on: property("Lent on", date),
      back_by: property("Back by", { ...date, "x-due": true })
    },
    required: ["title"]
  },
  order: ["title", "who_has_it", "lent_on", "back_by"],
  tools: [], removed: {}, key_version: null, can_delete: false
};

// What this device keeps of it, from which the sidebar draws its tab before
// the extensions start.
export const keptCollections = () => JSON.stringify([{ ...LENT_BOOKS, tab: ownView(LENT_BOOKS) }]);
