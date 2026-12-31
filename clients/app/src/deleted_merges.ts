// Undo of the delete of a record that others were merged into. The server keeps
// those for a day and gives them back when the record is made again. This
// device tells it what only the device can read, and puts back the links that
// named one of them.
import { keysFor } from "./collection_keys";
import { hiddenLinks, kept, mergedGone, mergedPairs } from "./kept";
import { followed, loadMerges } from "./merges";
import type { Api } from "./api";
import { holdNote } from "./notify";
import type { Store } from "./store";
import type { ExtensionRecordWrite } from "./store/shared";

type Data = Record<string, unknown>;
const FILE = /\b([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})#[\w-]{43}/gi;
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// Before the delete `write` is sent: the query that names the files of a sealed
// record and of those merged into it, which go with them after the day.
export async function beforeDelete(store: Store, api: Api, { ext, collection, record }: ExtensionRecordWrite): Promise<string> {
  mergedGone.set(record, mergedPairs().filter(([from]) => kept(from) === record).length);
  const keys = keysFor(store);
  if (!keys.encrypted(ext, collection)) return "";
  try {
    const rows = await keys.openAll(await keys.readAll(api, ext, collection, true));
    const mine = new Set<string>(), others = new Set<string>();
    const add = (to: Set<string>, data: unknown) => { for (const [, id] of JSON.stringify(data ?? {}).matchAll(FILE)) to.add(id!.toLowerCase()); };
    for (const row of rows) add(kept(row.id) === record ? mine : others, row.data);
    const { merges } = await store.api.get<{ merges: { id: string; into_id: string }[] }>("/merges");
    for (const { id } of merges.filter((m) => kept(m.into_id) === record)) {
      const { ciphertext, key_version } = await store.api.get<{ ciphertext: string | null; key_version: number }>(`/merges/${id}`);
      if (ciphertext) add(mine, (await keys.open({ id, extension_id: ext, collection, created_at: "", updated_at: "", ciphertext, key_version })).data);
    }
    const files = [...mine].filter((id) => !others.has(id));
    return files.length ? `?files=${files}` : "";
  } catch (e) {
    // The delete goes on. Its files then stay until something else removes them.
    console.warn("The files of the merged records could not be read", e);
    return "";
  }
}

// After the deleted record was made again: whether all came back with it.
export async function afterUndo(store: Store, record: string, merged = 0) {
  const lost = mergedGone.get(record)! - merged;
  mergedGone.delete(record);
  // The feed brings them later too.
  if (merged) await loadMerges(store).catch(() => {});
  if (lost <= 0) return;
  // Links to them would name nothing.
  hiddenLinks.clear();
  // Held, as "Undone" comes right after it.
  holdNote(lost === 1 ? "The record that was merged into it could not be brought back." : `${lost} records that were merged into it could not be brought back.`, { label: "Dismiss", run: () => {} });
}

// What an extension saves of the record `id`, with each link that it read of a
// hidden record as it was stored. `made`: the record was deleted, and this is
// its Undo.
export async function asStored(id: string, sent: Data, made: boolean): Promise<Data> {
  const reads = hiddenLinks.get(id)!;
  const back: Data = {};
  if (made) {
    const last = reads.at(-1);
    for (const [field, value] of Object.entries(last?.stored ?? {})) if (same(sent[field], last!.read[field])) back[field] = value;
    return { ...sent, ...back };
  }
  for (const field of Object.keys(sent)) {
    for (const was of reads) {
      if (!was || !(field in was.stored) || !same(sent[field], was.read[field])) continue;
      // Not once the merge was undone.
      const [now] = await followed([{ id, data: { [field]: was.stored[field] } }]);
      if (same(now!.data[field], sent[field])) back[field] = was.stored[field];
    }
  }
  return { ...sent, ...back };
}

