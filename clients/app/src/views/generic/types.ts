// A generic view's shapes. Kept apart from the views' code, so the
// startup files and a public form can name
// them without loading any of it.

export type FieldType = "text" | "number" | "date" | "datetime" | "choice" | "choices" | "boolean" | "tags" | "list" | "image" | "note" | "url";

export interface ViewField {
  id: string;
  label: string;
  type: FieldType;
  options?: { value: string; label: string }[];
}

// One task, note, event or extension record as a view draws it.
export interface ViewItem {
  id: string;
  title: string;
  values: Record<string, unknown>;
  done?: boolean;
}

export const valueOf = (item: ViewItem, id: string) => (id === "title" ? item.title : item.values[id]);

export type ViewKind = "table" | "board" | "gallery" | "timeline" | "calendar" | "chart";

export const VIEW_KINDS: readonly ViewKind[] = ["table", "board", "gallery", "timeline", "calendar", "chart"];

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
  // The board's columns and the chart's bars.
  group?: string;
  // The day the calendar and timeline place an item on, and where the
  // timeline's bar ends.
  date?: string;
  end?: string;
  // The table's columns, in order.
  columns?: string[];
  // The gallery card's picture and the line under each card's title.
  image?: string;
  subtitle?: string;
  // A number field the chart sums; none counts items.
  measure?: string;
  sort?: { field: string; desc?: boolean };
  filter?: Record<string, string>;
  // Events only: the tag the view and its calendar feed narrow to.
  tag?: string;
  created_at: string;
}
