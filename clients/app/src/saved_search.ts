// Search over saved pages, whose text is in notes.
import { ApiError } from "./api";
import type { StoredRecord } from "./collection_keys";
import { hostFor } from "./extensions/hosts";
import { inSaved } from "./saved_folder";
import type { Store } from "./store";
import { notesSealed } from "./suggest_setting";
import type { Page, SearchRecord, SearchResults } from "./types";

// Not from saved.ts, which is loaded only once something is saved.
const SAVED = "saved";
const ITEMS = "items";

// A saved page and the note with its text are one result, among the records,
// that opens the note.
export async function oneForSaved(store: Store, results: SearchResults): Promise<SearchResults> {
  const isSaved = (r: SearchRecord) => r.extension_id === SAVED && r.collection === ITEMS;
  const notes = results.pages.filter((p) => inSaved(store, p));
  if (!notes.length && !results.records.some(isSaved)) return results;
  const shown = new Set(notes.map((p) => p.id));
  const host = hostFor(store);
  const records: SearchRecord[] = notes.map((p) => ({
    id: p.id, extension_id: SAVED, collection: ITEMS, title: p.title, view: null, updated_at: p.updated_at ?? "", note: p
  }));
  for (const rec of results.records) {
    if (!isSaved(rec)) { records.push(rec); continue; }
    const item = await host?.record(SAVED, ITEMS, rec.id).catch(() => null);
    const named = item?.data?.note;
    const note = typeof named === "string" ? store.pages.get(store.serverId(named)) : undefined;
    if (note && shown.has(note.id)) continue;
    records.push(note ? { ...rec, note } : rec);
  }
  return { ...results, pages: results.pages.filter((p) => !shown.has(p.id)), records };
}

// `rows`, the items whose own fields match `query`, and after them those
// whose text does.
export async function withTextMatches(store: Store, query: string, rows: StoredRecord[]): Promise<StoredRecord[]> {
  const local = async (): Promise<Page[]> => {
    await (await import("./saved_offline")).openTexts(store);
    const q = query.trim().toLowerCase();
    return [...store.pages.values()].filter((p) => p.body?.toLowerCase().includes(q));
  };
  const pages = await notesSealed(store) ? await local() : await store.api.get<Page[]>("/pages", { q: query, archived: "1" }).catch((e) => {
    if (e instanceof ApiError && e.unreachable) return local();
    throw e;
  });
  const notes = new Set(pages.filter((p) => inSaved(store, p)).map((p) => p.id));
  const host = hostFor(store);
  if (!notes.size || !host) return rows;
  const found = new Set(rows.map((r) => r.id));
  const { savedItems } = await import("./saved");
  const more = (await savedItems(host)).filter((r) => !found.has(r.id) && typeof r.data?.note === "string" && notes.has(store.serverId(r.data.note)));
  return [...rows, ...more];
}
