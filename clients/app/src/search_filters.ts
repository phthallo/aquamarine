// The filters a search narrows by besides its text, as GET /search reads
// them, and how each one reads as words on its chip.

export type Family = "pages" | "tasks" | "projects" | "routines";

export interface SearchFilters {
  kind?: Family;
  tag?: { name: string; not: boolean };
  updated?: "day" | "week" | "month";
  status?: "open" | "done";
  archived?: true;
}

export type FilterKey = keyof SearchFilters;

const FAMILY_WORDS: Record<Family, string> = { pages: "Notes", tasks: "Tasks", projects: "Projects", routines: "Routines" };
const UPDATED_WORDS = { day: "Changed today", week: "Changed this week", month: "Changed this month" };

export const FAMILIES = Object.keys(FAMILY_WORDS) as Family[];
export const UPDATED = Object.keys(UPDATED_WORDS) as NonNullable<SearchFilters["updated"]>[];

export function anyFilter(f: SearchFilters) {
  return !!(f.kind || f.tag || f.updated || f.status || f.archived);
}

export function filterWords(f: SearchFilters, key: FilterKey): string {
  switch (key) {
    case "kind": return `Only ${FAMILY_WORDS[f.kind!].toLowerCase()}`;
    case "tag": return `${f.tag!.not ? "Not tagged" : "Tagged"} #${f.tag!.name}`;
    case "updated": return UPDATED_WORDS[f.updated!];
    case "status": return f.status === "done" ? "Done tasks" : "Open tasks";
    case "archived": return "Archived";
  }
}

export const familyWords = (family: Family) => FAMILY_WORDS[family];
export const updatedWords = (u: NonNullable<SearchFilters["updated"]>) => UPDATED_WORDS[u];

// The filter turned to its opposite, for the filters that have one.
export function flipped(f: SearchFilters, key: FilterKey): SearchFilters | null {
  if (key === "tag" && f.tag) return { ...f, tag: { ...f.tag, not: !f.tag.not } };
  if (key === "status" && f.status) return { ...f, status: f.status === "done" ? "open" : "done" };
  return null;
}

const TYPED_TAG = /(^|\s)(-?)tag:#?([^\s#]+)(?=\s|$)/i;

// A `tag:name` or `-tag:name` typed in the search words, taken out of them
// as a tag filter. A filter already chosen wins.
export function typedFilters(query: string, filters: SearchFilters = {}): { query: string; filters: SearchFilters } {
  const m = TYPED_TAG.exec(query);
  if (!m || filters.tag) return { query, filters };
  const rest = (query.slice(0, m.index) + m[1] + query.slice(m.index + m[0].length)).replace(/\s+/g, " ").trim();
  return { query: rest, filters: { ...filters, tag: { name: m[3], not: m[2] === "-" } } };
}

export function filterParams(f: SearchFilters): Record<string, string> {
  const out: Record<string, string> = {};
  if (f.kind) out.kind = f.kind;
  if (f.tag) out[f.tag.not ? "not_tag" : "tag"] = f.tag.name;
  if (f.updated) out.updated = f.updated;
  if (f.status) out.status = f.status;
  if (f.archived) out.archived = "1";
  return out;
}

const DAYS = { day: 1, week: 7, month: 30 };
export const updatedSince = (updated: NonNullable<SearchFilters["updated"]>, now = Date.now()) => now - DAYS[updated] * 86_400_000;

// Whether a record on this device passes the filters, as the server decides
// it: projects, routines and events have no tags or status, so those filters
// leave them out, and tasks and events are never archived.
export function passes(f: SearchFilters, family: Family | "events", record: { tags?: string[]; status?: string; updated_at?: string | null; archived_at?: string | null }, now = Date.now()) {
  if (f.kind && f.kind !== family) return false;
  if (!!f.archived !== !!record.archived_at) return false;
  const tagged = family === "pages" || family === "tasks";
  if (f.tag) {
    if (!tagged) return false;
    const has = (record.tags ?? []).some((t) => t.toLowerCase() === f.tag!.name.toLowerCase());
    if (has === f.tag.not) return false;
  }
  if (f.status) {
    if (family !== "tasks") return false;
    const closed = record.status === "done" || record.status === "wont_do";
    if (closed !== (f.status === "done")) return false;
  }
  if (f.updated) {
    const at = record.updated_at ? Date.parse(record.updated_at) : NaN;
    if (!(at >= updatedSince(f.updated, now))) return false;
  }
  return true;
}
