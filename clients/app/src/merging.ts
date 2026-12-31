// Merges two records and takes a merge back. The server does both for what it
// can read. Of end-to-end encrypted records this device does it, by the same
// rules, and sends the result sealed.
import { ApiError } from "./api";
import { keysFor } from "./collection_keys";
import type { ExtensionHost } from "./extensions/host";
import { hostFor } from "./extensions/hosts";
import { fieldWord } from "./field_labels";
import type { Merge } from "./merges";
import type { Store } from "./store";
import { runsJson, wasmRuns } from "./wasm_runs";

export type Data = Record<string, unknown>;
export interface Side { id: string; data: Data; updated_at: string }
export const RECORD = "ExtensionRecord";
// Among the fields to take: the name that doesn't stay becomes another name of
// the kept record, which is still found by it then.
export const OLD_NAME = "other_names";

const whole = (data: Data) => Object.fromEntries(Object.entries(data).filter(([, value]) => value != null));

// Merges `from` into `into`, two of the extension collection `of` or, with
// null, two projects, as they were when `updated_at` was read. The kept one
// gets the fields `take` of the other. A 409 says that one of them changed.
// Answers the merge, which another device may have made the other way round.
export async function mergeRecords(store: Store, of: string | null, from: Side, into: Side, take: string[]): Promise<Merge> {
  const read_at = { [from.id]: from.updated_at, [into.id]: into.updated_at };
  const body: Data = { record_type: of ? RECORD : "Project", from: from.id, into: into.id, read_at };
  const keys = keysFor(store);
  await keys.ready(true);
  if (of && keys.encrypted(of, of)) {
    const host = hostFor(store) as ExtensionHost;
    const [hidden, stays] = await Promise.all([host.storedRecord(of, of, from.id), host.storedRecord(of, of, into.id)]);
    if (hidden.updated_at !== from.updated_at || stays.updated_at !== into.updated_at) throw new ApiError(409, "One of these records changed.");
    const made = JSON.parse((await wasmRuns()).merge_records(runsJson(hidden.data), runsJson(stays.data), into.id, JSON.stringify(take), JSON.stringify(host.limits(of, of))));
    if (made.over) throw new Error(`Together they have more ${fieldWord(made.over)} than one record holds. Remove some first.`);
    body.record = await keys.seal(of, of, into.id, whole({ ...stays.data, ...made.changed }));
    body.undo = [await keys.seal(of, of, crypto.randomUUID(), { data: made.undo })];
  } else body.take = take;
  return store.api.post<Merge>("/merges", body);
}

interface Kept { id: string; from_id: string; into_id: string; ciphertext: string | null; key_version: number | null; later: Kept[] }

// Takes the merge `id` back, and answers the fields that were edited since,
// which stay as they are.
export async function undoRecords(store: Store, of: string | null, id: string): Promise<string[]> {
  const keys = keysFor(store);
  await keys.ready(true);
  try {
    const { left, body } = of && keys.encrypted(of, of) ? await sealedUndo(store, of, await store.api.get<Kept>(`/merges/${id}`)) : { left: [], body: {} };
    const undone = await store.api.post<{ left?: string[] }>(`/merges/${id}/undo`, body);
    return [...left, ...undone.left ?? []];
  } catch (e) {
    throw e instanceof ApiError && e.status === 404 ? new Error("This can't be undone any more: a record was deleted, or it was undone already.") : e;
  }
}

// The kept record without the merge, and what Undo of each later one then
// needs, sealed.
async function sealedUndo(store: Store, of: string, merge: Kept): Promise<{ left: string[]; body: Data }> {
  const keys = keysFor(store), host = hostFor(store) as ExtensionHost;
  const dataOf = async (kept: Kept) => {
    if (kept.ciphertext == null) throw new Error("This can't be undone: what Undo needs is gone.");
    const row = { id: kept.id, extension_id: of, collection: of, created_at: "", updated_at: "", ciphertext: kept.ciphertext, key_version: kept.key_version! };
    return (await keys.open(row)).data!.data;
  };
  const into = await host.storedRecord(of, of, merge.into_id);
  const later = await Promise.all(merge.later.map(async (one) => ({ undo: await dataOf(one), from: (await host.storedRecord(of, of, one.from_id)).data })));
  const { back, left, later: rest } = JSON.parse((await wasmRuns()).undo_merge(runsJson(await dataOf(merge)), runsJson(into.data), into.id, runsJson(later))) as { back: Data; left: string[]; later: unknown[] };
  return {
    left,
    body: {
      read_at: { [into.id]: into.updated_at },
      record: await keys.seal(of, of, into.id, whole({ ...into.data, ...back })),
      undo: await Promise.all(merge.later.map((one, i) => keys.seal(of, of, one.id, { data: rest[i] })))
    }
  };
}
