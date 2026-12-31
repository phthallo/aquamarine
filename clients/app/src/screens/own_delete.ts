// Deletes a collection made without an extension (extensions/own.ts), which
// the server keeps with its records so that Undo can put it back.
import type { Store } from "../store";
import type { StoredRecord } from "../collection_keys";
import { hostFor } from "../extensions/hosts";
import { OWN_RECORDS } from "../extensions/own";
import { attempt, undoNote } from "../notify";
import { confirm } from "./confirm";

const PAGE = 500;

// As the server lists them, so that a device without the key counts them too.
async function recordCount(store: Store, id: string) {
  for (let count = 0; ; ) {
    const rows = await store.api.get<StoredRecord[]>(`/extensions/${id}/records/${OWN_RECORDS}`, { limit: String(PAGE), offset: String(count) });
    count += rows.length;
    if (rows.length !== PAGE) return count;
  }
}

export function deleteCollection(store: Store, id: string) {
  return attempt(async () => {
    const host = hostFor(store);
    const own = host?.ownCollection(id);
    if (!host || !own) return;
    const count = await recordCount(store, id);
    const body = count ? `Its ${count === 1 ? "record is" : `${count.toLocaleString("en-GB")} records are`} deleted too.` : "It has no records.";
    if (!(await confirm(`Delete “${own.name}”?`, { body, action: "Delete", danger: true }))) return;
    const path = `/collections/${id}`;
    const remove = async () => { await store.api.delete(path); await host.readOwn(); };
    await remove();
    undoNote(`Deleted “${own.name}”`, async () => { await store.api.post(`${path}/restore`, {}); await host.readOwn(); }, remove);
  });
}
