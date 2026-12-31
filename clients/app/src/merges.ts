// The workspace's merges of two records as this device uses them: which record
// stands for which, and the links in end-to-end encrypted records, which the
// server can't follow. Loaded after the first sync.
import { hiddenLinks, kept, mergedPairs, takeMerges } from "./kept";
import type { StoredRecord } from "./collection_keys";
import type { Store } from "./store";
import { runsJson, wasmRuns } from "./wasm_runs";

export interface Merge { id: string; record_type: string; from_id: string; into_id: string }
interface Merges { merges: Merge[]; pairs: { record_type: string; ids: [string, string] }[]; todoist?: string[]; added?: Record<string, string> }

const loaded = new WeakMap<Store, Merges & { generation: number }>();
const loading = new WeakMap<Store, { again: boolean; done: Promise<void> }>();

// The pairs a member said are not the same, as of the last load.
export const apart = (store: Store) => (loaded.get(store)?.generation === store.generation ? loaded.get(store)!.pairs : null);

// Whether a task of the project is in Todoist too.
export const movesInTodoist = (store: Store, project: string) => !!loaded.get(store)?.todoist?.includes(project);

// When the project was made, which the project itself doesn't say.
export const projectAdded = (store: Store, project: string) => loaded.get(store)?.added?.[project];

// The merges into the record `id`, also through another one, the newest first.
// A device that started without a network doesn't know their ids.
export function mergesInto(store: Store, id: string): (Omit<Merge, "id" | "record_type"> & { id?: string })[] {
  const known = loaded.get(store);
  const all = known?.generation === store.generation ? known.merges : mergedPairs().map(([from_id, into_id]) => ({ from_id, into_id }));
  return all.filter((m) => kept(m.into_id) === id).reverse();
}

// Reads the merges again. One asked for while another runs may be about a
// merge that one missed, so it runs after it.
export function loadMerges(store: Store): Promise<void> {
  const running = loading.get(store);
  if (running) {
    running.again = true;
    return running.done;
  }
  const mine = { again: false, done: Promise.resolve() };
  mine.done = (async () => {
    try {
      do {
        mine.again = false;
        await load(store);
      } while (mine.again);
    } finally {
      loading.delete(store);
    }
  })();
  loading.set(store, mine);
  return mine.done;
}

async function load(store: Store) {
  const { generation } = store;
  const found = await store.api.get<Merges>("/merges");
  if (store.stale(generation)) return;
  loaded.set(store, { ...found, generation });
  const text = JSON.stringify(found.merges.map((m) => [m.from_id, m.into_id]));
  if (text === JSON.stringify(mergedPairs())) return;
  takeMerges(text);
  store.writeCopy("merges", found.merges.length ? text : null);
  // What was read before names the other record.
  store.extensionRecordsVersion++;
  store.changed();
}

// `rows` with their links to hidden records made to name the kept ones. The
// server has done the same in what it can read.
export async function followed<T extends Pick<StoredRecord, "id" | "data">>(rows: T[]): Promise<T[]> {
  if (!mergedPairs().length || !rows.length) return rows;
  const { follow_links } = await wasmRuns();
  const read = JSON.parse(follow_links(JSON.stringify(mergedPairs()), runsJson(rows.map((r) => [r.id, r.data ?? {}])))) as [string, Record<string, unknown>][];
  return rows.map((row, i) => ({ ...row, data: read[i]![1] }));
}

// The same for an extension, whose reads are remembered with the links as they
// are stored. The server says those of what it can read in `stored`.
export async function readFollowed<T extends Pick<StoredRecord, "id" | "data"> & { stored?: Data }>(rows: T[]): Promise<T[]> {
  const read = await followed(rows);
  return read.map((row, i) => {
    const { stored: said, ...rest } = row;
    const data = row.data ?? {}, was = { ...rows[i]!.data, ...said };
    const stored = Object.fromEntries(Object.entries(was).filter(([field, value]) => JSON.stringify(value) !== JSON.stringify(data[field])));
    const reads = hiddenLinks.get(row.id);
    if (Object.keys(stored).length) remember(row.id, reads ?? [], { read: data, stored });
    else if (reads?.at(-1)) reads.push(null);
    return rest as unknown as T;
  });
}

type Data = Record<string, unknown>;
type Read = { read: Data; stored: Data };
// Enough for a list, the change and its Undo.
const READS = 6;

function remember(id: string, reads: (Read | null)[], now: Read) {
  const text = JSON.stringify(now);
  hiddenLinks.set(id, [...reads.filter((r) => JSON.stringify(r) !== text), now].slice(-READS));
}

// `sent`, which was made from the followed `stored`, with each link that was
// left alone as it is stored, so that Undo of a merge gives it back.
export async function unfollowed(id: string, stored: unknown, sent: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!mergedPairs().length) return sent;
  const { unfollow_links } = await wasmRuns();
  return JSON.parse(unfollow_links(JSON.stringify(mergedPairs()), id, runsJson(stored ?? {}), runsJson(sent)));
}
