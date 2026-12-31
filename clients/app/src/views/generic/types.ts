// A generic view's shapes. Kept apart from the views' code, so the
// startup files and a public form can name
// them without loading any of it.

export type FieldType = "text" | "number" | "date" | "datetime" | "choice" | "choices" | "boolean" | "tags" | "list" | "image" | "note" | "url";

export interface ViewField {
  id: string;
  label: string;
  type: FieldType;
  options?: { value: string; label: string }[];
  // A date by which something is due: one that has passed is late.
  due?: boolean;
}

// One task, note, event or extension record as a view draws it.
export interface ViewItem {
  id: string;
  title: string;
  values: Record<string, unknown>;
  done?: boolean;
}

export const valueOf = (item: ViewItem, id: string) => (id === "title" ? item.title : item.values[id]);

export type ViewKind = "table" | "board" | "gallery" | "timeline" | "calendar" | "chart" | "custom";

export const VIEW_KINDS: readonly ViewKind[] = ["table", "board", "gallery", "timeline", "calendar", "chart", "custom"];

// How a Custom view or a gallery draws an item: which parts, in which order,
// with which field. Read through `cleanLayout` (model.js). It holds only part
// names, field ids and fixed choices, never typed words.
export type Part =
  | { part: "picture"; field: string; shape: "wide" | "square" | "tall" }
  | { part: "title" }
  | { part: "field"; field: string; as: "text" | "bar"; label: boolean }
  // Side by side, one level deep.
  | { part: "row"; parts: Part[] };

export interface Layout {
  // Custom only: rows, pictures under a heading per group, or rows under a
  // heading per day.
  arrange?: "list" | "shelf" | "days";
  size: "small" | "medium" | "large";
  parts: Part[];
}

export type ViewSource =
  | { kind: "tasks" }
  | { kind: "notes" }
  | { kind: "events" }
  | { kind: "records"; extension: string; collection: string };

export const sameSource = (a: ViewSource, b: ViewSource) =>
  a.kind === b.kind && (a.kind !== "records" || (b.kind === "records" && a.extension === b.extension && a.collection === b.collection));

// A saved view, as the member's `saved_views` preference keeps it, by id.
// Field ids name the source's fields (sources.ts). The map sits on the
// server in plain, so only a task view's filter holds typed words: tasks are
// never end-to-end encrypted. A filter of notes or records holds the `tag`
// and, by field id, a choice the source itself offers.
export interface SavedView {
  id: string;
  name: string;
  source: ViewSource;
  kind: ViewKind;
  // The board's columns, the chart's bars and the shelf's headings.
  group?: string;
  // The day the calendar, timeline and days place an item on, and where the
  // timeline's bar ends.
  date?: string;
  end?: string;
  // The table's columns, in order.
  columns?: string[];
  // The line under a board card's title. With `image`, also what a gallery
  // or Custom view without a `layout` shows.
  image?: string;
  subtitle?: string;
  layout?: Layout;
  // A number field the chart sums; none counts items.
  measure?: string;
  sort?: { field: string; desc?: boolean };
  filter?: Record<string, string>;
  // Events only: the tag the view and its calendar feed narrow to.
  tag?: string;
  created_at: string;
}
