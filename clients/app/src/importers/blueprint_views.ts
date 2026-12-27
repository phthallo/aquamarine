// A blueprint's saved views, checked against the fields their source has.
// One that names a collection the extension lacks, a field the source
// lacks or a field of the wrong kind is left out with a line saying why;
// the rest of the blueprint still comes in.
import type { Manifest } from "../extensions/manifest";
import { fieldsOf } from "../views/generic/model.js";
import { OWN_FIELDS } from "../views/generic/fields";
import { dated, groupable } from "../views/generic/view_items";
import { EMPTY_FILTER } from "../views/task_filters";
import type { ViewField, ViewKind, ViewSource } from "../views/generic/types";
import type { NewView, PlannedView } from "./types";

const KEYS = new Set(["name", "source", "kind", "group", "date", "end", "columns", "image", "subtitle", "measure", "sort", "filter", "tag"]);
// An app of version 0.1.11 or older refuses a Custom view, so no blueprint
// offers one yet.
const KIND_NAMES: Partial<Record<ViewKind, string>> = { table: "Table", board: "Board", gallery: "Gallery", timeline: "Timeline", calendar: "Calendar", chart: "Chart" };
const MAX_NAME = 80;

const quote = (text: string) => `“${text}”`;

function humanize(key: string) {
  const text = key.replace(/[_-]+/g, " ").trim();
  return text ? text[0].toUpperCase() + text.slice(1) : key;
}

class Refused extends Error {}

// The views of a blueprint that can be saved, and a line for each left out.
export function plannedViews(manifest: Pick<Manifest, "id" | "name" | "collections">, raw: unknown[], at: string): { views: PlannedView[]; refused: string[] } {
  const views: PlannedView[] = [];
  const refused: string[] = [];
  raw.forEach((entry, i) => {
    const name = entry && typeof entry === "object" && typeof (entry as { name?: unknown }).name === "string" ? (entry as { name: string }).name.trim() : "";
    try {
      const { view, sourceName } = checkView(manifest, entry);
      views.push({ key: `${at}/views/${i}`, view, detail: `${sourceName} · ${KIND_NAMES[view.kind]}` });
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      refused.push(`Saved view ${name ? quote(name) : `${i + 1}`} left out: ${e.message}.`);
    }
  });
  return { views, refused };
}

function checkView(manifest: Pick<Manifest, "id" | "name" | "collections">, entry: unknown): { view: NewView; sourceName: string } {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Refused("not an object");
  const v = entry as Record<string, unknown>;
  const unknown = Object.keys(v).find((k) => !KEYS.has(k));
  if (unknown) throw new Refused(`unknown key ${quote(unknown)}`);
  const name = typeof v.name === "string" ? v.name.trim() : "";
  if (!name) throw new Refused("no name");
  if (Array.from(name).length > MAX_NAME) throw new Refused(`name longer than ${MAX_NAME} characters`);

  const { source, fields, sourceName } = sourceOf(manifest, v.source);
  const kind = v.kind ?? "table";
  if (typeof kind !== "string" || !Object.hasOwn(KIND_NAMES, kind)) throw new Refused(`unknown layout ${quote(String(kind))}`);
  const view: NewView = { name, source, kind: kind as ViewKind };

  const ids = new Set(fields.map((f) => f.id));
  // `otherwise`: what the named field is when it is not among `among`.
  const field = (key: string, among: ViewField[], otherwise: string) => {
    const value = v[key];
    if (value == null) return;
    if (typeof value !== "string") throw new Refused(`${quote(key)} must be a field name`);
    if (!ids.has(value)) throw new Refused(`unknown field ${quote(value)}`);
    if (!among.some((f) => f.id === value)) throw new Refused(`${quote(value)} is ${otherwise}`);
    (view as unknown as Record<string, string>)[key] = value;
  };
  field("group", groupable(fields), "not a field with choices, tags or text");
  field("date", dated(fields), "not a date field");
  field("end", dated(fields), "not a date field");
  field("image", fields.filter((f) => f.type === "image"), "not a picture field");
  field("measure", fields.filter((f) => f.type === "number"), "not a number field");
  field("subtitle", fields.filter((f) => f.type !== "image"), "a picture field");

  if (v.columns != null) {
    if (!Array.isArray(v.columns) || !v.columns.every((c) => typeof c === "string")) throw new Refused(`${quote("columns")} must be a list of field names`);
    const missing = (v.columns as string[]).find((c) => !ids.has(c));
    if (missing) throw new Refused(`unknown field ${quote(missing)}`);
    view.columns = v.columns as string[];
  }
  if (v.sort != null) {
    const sort = v.sort as { field?: unknown; desc?: unknown };
    if (typeof sort !== "object" || typeof sort.field !== "string" || (sort.desc != null && typeof sort.desc !== "boolean")) throw new Refused(`${quote("sort")} must be { field, desc }`);
    if (sort.field !== "title" && !ids.has(sort.field)) throw new Refused(`unknown field ${quote(sort.field)}`);
    view.sort = sort.desc ? { field: sort.field, desc: true } : { field: sort.field };
  }
  // Only a tasks view keeps a filter: tasks are never sealed, so its words
  // may sit on the server in plain (views/generic/types.ts).
  if (v.filter != null) {
    if (source.kind !== "tasks") throw new Refused("only a tasks view takes a filter");
    const filter = v.filter as Record<string, unknown>;
    if (typeof filter !== "object" || Array.isArray(filter)) throw new Refused(`${quote("filter")} must be an object`);
    const bad = Object.keys(filter).find((k) => !Object.hasOwn(EMPTY_FILTER, k));
    if (bad) throw new Refused(`unknown filter ${quote(bad)}`);
    if (!Object.values(filter).every((x) => typeof x === "string")) throw new Refused("filter values must be text");
    view.filter = filter as Record<string, string>;
  }
  if (v.tag != null) {
    if (source.kind !== "events") throw new Refused("only an events view takes a tag");
    if (typeof v.tag !== "string" || !v.tag.trim()) throw new Refused(`${quote("tag")} must be text`);
    view.tag = v.tag.trim();
  }
  return { view, sourceName };
}

function sourceOf(manifest: Pick<Manifest, "id" | "name" | "collections">, raw: unknown): { source: ViewSource; fields: ViewField[]; sourceName: string } {
  const s = raw as Record<string, unknown> | null;
  if (!s || typeof s !== "object") throw new Refused("no source");
  if (s.kind === "tasks" || s.kind === "notes" || s.kind === "events") {
    return { source: { kind: s.kind }, fields: OWN_FIELDS[s.kind], sourceName: humanize(s.kind) };
  }
  if (s.kind !== "records") throw new Refused(`unknown source ${quote(String(s.kind))}`);
  if (s.extension != null && s.extension !== manifest.id) throw new Refused(`${quote(String(s.extension))} is another extension`);
  const collection = typeof s.collection === "string" ? s.collection : "";
  if (!collection) throw new Refused("no collection");
  if (!Object.hasOwn(manifest.collections, collection)) throw new Refused(`no collection ${quote(collection)}`);
  const own = fieldsOf(manifest.collections[collection].schema) as ViewField[];
  // As sources.ts reads records: the workspace tags join the schema's fields.
  const fields = [...own.filter((f) => f.id !== "tags"), { id: "tags", label: "Tags", type: "tags" } as ViewField];
  const named = humanize(collection);
  return { source: { kind: "records", extension: manifest.id, collection }, fields, sourceName: named === manifest.name ? named : `${manifest.name}: ${named}` };
}
