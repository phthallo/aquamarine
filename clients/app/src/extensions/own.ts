// Collections that members and agents make without an extension's code
// (routes/collections.rs): each runs here as an extension would, from the
// declaration that the server wrote.
import type { Manifest } from "./manifest";
import type { ViewEntry } from "./host";
import type { OwnPart } from "../types";
import { EXTENSION_ICONS } from "./icons";
import { VIEW_ICONS } from "../screens/nav";

export const OWN_RECORDS = "records";
export const OWN_VIEW = "list";
// The path of the form for a new record.
export const OWN_NEW = "new";
// The path of the page that changes the fields.
export const OWN_FIELDS = "fields";

interface Removed { property?: Record<string, unknown>; at?: string; after?: string; into?: string }

// One of GET /collections.
export interface OwnCollection {
  id: string;
  name: string;
  singular: string;
  icon: string;
  listing: { title: string; subtitle?: string };
  schema: { properties: Record<string, Record<string, unknown>>; required?: string[] };
  // The fields in order: the server's JSON keeps none.
  order: string[];
  tools: Manifest["tools"];
  removed: Record<string, Removed>;
  // Null when the records are not end-to-end encrypted, 0 while the server
  // waits for a device to give them a key.
  key_version?: number | null;
  // Whether this member may delete the collection.
  can_delete?: boolean;
  // What this member's agents did to its fields without asking, in the last
  // day, the first one first.
  last?: { id: string; by: string | null; parts: OwnPart[] }[];
}

export type OwnKind = "text" | "person" | "date" | "number" | "checkbox";

// The type of a field, as own_collections.rs `Kind::of` reads it.
export function ownKind(property: Record<string, unknown> | undefined): OwnKind {
  if (property?.type === "number") return "number";
  if (property?.type === "boolean") return "checkbox";
  if (property?.["x-ref"]) return "person";
  return property?.format === "date" ? "date" : "text";
}

const isCollection = (c: any): c is OwnCollection =>
  !!c && typeof c.id === "string" && typeof c.name === "string" && !!c.listing && !!c.schema?.properties && Array.isArray(c.order);

export function ownList(value: unknown): OwnCollection[] {
  return Array.isArray(value) ? value.filter(isCollection) : [];
}

export function ownView(c: OwnCollection): ViewEntry {
  const icon = Object.hasOwn(VIEW_ICONS, c.icon) ? c.icon : "box";
  return { extensionId: c.id, id: OWN_VIEW, name: c.name, icon, wide: true, listing: { collection: OWN_RECORDS, name: c.name, icon, form: { singular: c.singular, path: OWN_NEW } } };
}

export const ownViews = (c: OwnCollection) => new Map<string, ViewEntry>([[OWN_VIEW, ownView(c)]]);

export function ownManifest(c: OwnCollection): Manifest {
  const { title, subtitle = null } = c.listing;
  const listing = { name: c.name, singular: c.singular, icon: ownView(c).icon, view: OWN_VIEW, title, subtitle, filters: [], new: OWN_NEW };
  const schema = { ...c.schema, properties: Object.fromEntries(c.order.filter((id) => id in c.schema.properties).map((id) => [id, c.schema.properties[id]])) };
  // A person is an id there, which a list of links has no name for.
  const second = subtitle && ownKind(c.schema.properties[subtitle]) !== "person" ? subtitle : null;
  return {
    id: c.id, name: c.name, version: "1.0.0", minAppVersion: "0.1.0", description: "", capture: "", author: "", scopes: [], main: "",
    collections: { [OWN_RECORDS]: { schema, listing } },
    tools: c.tools ?? [],
    references: [{ prefix: "@", keyword: null, icon: Object.hasOwn(EXTENSION_ICONS, c.icon) ? c.icon : null, collection: OWN_RECORDS, title, subtitle: second, view: OWN_VIEW }],
    links: [], workflows: [], readings: [], scopeChoices: null, blueprints: [], parts: {}, partOf: null
  };
}

// Where each field that isn't shown any more went: the field its type's
// change made of it, or null.
export function movedFields(c: OwnCollection): Record<string, string | null> {
  const now = (id: string) => {
    const seen = new Set<string>();
    let at: string | undefined = id;
    while (at && !(at in c.schema.properties) && !seen.has(at)) { seen.add(at); at = c.removed[at]?.into; }
    return at && at in c.schema.properties ? at : null;
  };
  return Object.fromEntries(Object.keys(c.removed ?? {}).map((id) => [id, now(id)]));
}

// Whether a record can read otherwise under `after` than under `before`.
export const fieldsMoved = (before: OwnCollection, after: OwnCollection) =>
  [...before.order].sort().join() !== [...after.order].sort().join();

// A record's data without what it keeps of removed fields.
export function shownFields(c: OwnCollection, data: Record<string, unknown> | undefined) {
  return Object.fromEntries(Object.entries(data ?? {}).filter(([id]) => id in c.schema.properties));
}
