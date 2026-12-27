import { cleanLayout } from "./model.js";
import { dated } from "./view_items";
import type { Layout, Part, SavedView, ViewField } from "./types";

// The layout a gallery or a Custom view draws, and its parts as the one flat
// list that Display edits.

export const SHAPE = { shelf: "tall", list: "square", days: "square", gallery: "wide" } as const;

// What a view starts with before its layout is edited: the picture, the title
// and the second line it already names. A Custom view with a picture field is
// a shelf, with a date field days, else a list. With `keep`, a field that the
// view names counts also when it is gone.
function startLayout(view: SavedView, fields: ViewField[], keep: boolean): Layout {
  const has = (id: string | undefined): { id: string } | undefined => fields.find((f) => f.id === id) ?? (keep && id ? { id } : undefined);
  const custom = view.kind === "custom";
  const image = has(view.image) ?? (custom ? fields.find((f) => f.type === "image") : undefined);
  const under = view.subtitle === "title" ? undefined : has(view.subtitle);
  const arrange = image ? "shelf" : dated(fields).length || (keep && view.date) ? "days" : "list";
  return {
    ...(custom && { arrange }),
    size: "medium",
    parts: [
      ...(image ? [{ part: "picture", field: image.id, shape: SHAPE[custom ? arrange : "gallery"] } as const] : []),
      { part: "title" },
      ...(under ? [{ part: "field", field: under.id, as: "text", label: false } as const] : [])
    ]
  };
}

// The view's own layout, or the one it starts with. Without `drawn`, parts of
// a field that is gone are kept, so an edit doesn't lose them while the
// extension that has the field is off or still loading. `keep` does the same
// for the fields that a view without a layout names.
export function layoutOf(view: SavedView, fields: ViewField[], drawn = true, keep = !drawn): Layout {
  const own = cleanLayout(view.layout, drawn ? fields : undefined);
  const start = startLayout(view, fields, keep);
  if (!own) return start;
  return { ...start, ...own, parts: own.parts.length ? own.parts : [{ part: "title" }] };
}

// The field that puts an item under a day.
export const dayField = (view: SavedView, fields: ViewField[]) => dated(fields).find((f) => f.id === view.date) ?? dated(fields)[0];

// A part, and whether it is on the same line as the one before.
export type FlatPart = Exclude<Part, { part: "row" }> & { beside: boolean };

export function flatParts(parts: Part[]): FlatPart[] {
  return parts.flatMap((p) => (p.part === "row" ? p.parts : [p]).map((q, i) => ({ ...q, beside: i > 0 }) as FlatPart));
}

export function nestedParts(flat: FlatPart[]): Part[] {
  const lines: Part[][] = [];
  for (const { beside, ...part } of flat) {
    if (beside && lines.length) lines[lines.length - 1].push(part);
    else lines.push([part]);
  }
  return lines.map((line) => (line.length > 1 ? { part: "row", parts: line } : line[0]));
}
