// The records of every collection an extension lists, read as one list for
// the Collections screen (screens/collections.tsx).
import type { ExtensionHost } from "./extensions/host";
import type { Listing } from "./extensions/manifest";
import type { StoredRecord } from "./collection_keys";
import { errorText } from "./notify";
import { viewField } from "./views/generic/model.js";

export type Collection = ReturnType<ExtensionHost["collections"]>[number] & { listing: Listing };

export const collectionKey = (c: { extensionId: string; collection: string }) => `${c.extensionId}/${c.collection}`;

const properties = (c: Collection) => (c.schema.properties ?? {}) as Record<string, { enum?: unknown[] }>;
export const fieldOf = (c: Collection, id: string) => viewField(id, properties(c)[id]);

// A collection that filters by a boolean named "archived" leaves archived
// records out until that filter asks for them.
export const defaultPick = (field: string) => (field === "archived" ? "false" : "");

// What the server can filter by, and what is left to check here: a boolean
// that was never set counts as false, and the server matches only `false`.
export function narrowing(c: Collection, picked: Record<string, string>) {
  const filter: Record<string, unknown> = {};
  const unset: string[] = [];
  for (const id of c.listing.filters) {
    const value = picked[id] ?? defaultPick(id);
    if (!value) continue;
    if (fieldOf(c, id)?.type !== "boolean") filter[id] = properties(c)[id]?.enum?.find((v) => String(v) === value) ?? value;
    else if (value === "true") filter[id] = true;
    else unset.push(id);
  }
  return { filter, keep: (r: StoredRecord) => unset.every((id) => r.data?.[id] !== true), whole: !unset.length };
}

export interface Source {
  key: string;
  page: number;
  read(offset: number, limit: number): Promise<StoredRecord[]>;
  keep(record: StoredRecord): boolean;
}
export interface Found { key: string; record: StoredRecord }

// A collection holds at most this many records, which is also the last offset the server takes.
const MOST = 5000;
const changedAt = (r: StoredRecord) => Date.parse(r.updated_at ?? "") || 0;

// Reads several collections, each newest first, as one list, newest first. A
// row is given only once every collection has its next row ready, so a later
// page never belongs above rows already shown. A collection that fails is
// left out and named in `failed`.
export function merged(sources: Source[], since: number | null) {
  const readers = sources.map((source) => ({ source, offset: 0, rows: [] as StoredRecord[], done: false, error: null as string | null }));
  type Reader = (typeof readers)[number];
  const seen = new Set<string>();

  async function fill(r: Reader) {
    // A page can pass no filter at all while later pages do.
    while (!r.rows.length && !r.done && r.error == null) {
      try {
        const page = await r.source.read(r.offset, r.source.page);
        r.offset += page.length;
        r.done = page.length < r.source.page || r.offset >= MOST;
        for (const record of page) {
          if (since != null && changedAt(record) < since) { r.done = true; break; }
          const id = `${r.source.key}/${record.id}`;
          if (seen.has(id) || !r.source.keep(record)) continue;
          seen.add(id);
          r.rows.push(record);
        }
      } catch (e) {
        r.error = errorText(e);
      }
    }
  }

  return {
    async next(count: number): Promise<Found[]> {
      const out: Found[] = [];
      while (out.length < count) {
        await Promise.all(readers.map(fill));
        let first: Reader | undefined;
        for (const r of readers) if (r.rows.length && (!first || changedAt(r.rows[0]!) > changedAt(first.rows[0]!))) first = r;
        if (!first) break;
        out.push({ key: first.source.key, record: first.rows.shift()! });
      }
      return out;
    },
    more: () => readers.some((r) => r.rows.length > 0 || (!r.done && r.error == null)),
    failed: () => readers.flatMap((r) => (r.error == null ? [] : [{ key: r.source.key, error: r.error }]))
  };
}
