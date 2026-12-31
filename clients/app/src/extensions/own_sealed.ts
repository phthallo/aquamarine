// What this device does for an end-to-end encrypted own collection (own.ts)
// where the server can't: gives a new one its key, and brings each record up
// to date with a change of the fields, by the server's own rules
// (aquamarine_core::own_collections) as WebAssembly.
import { ApiError, staysQueued, Superseded } from "../api";
import { keysFor, type StoredRecord } from "../collection_keys";
import type { Store } from "../store";
import { wasmRuns } from "../wasm_runs";
import type { ExtensionHost } from "./host";
import { OWN_RECORDS, shownFields, type OwnCollection } from "./own";

type Data = Record<string, unknown>;
// The part of PATCH /collections/:id that moves values.
export interface FieldOps {
  remove?: string[];
  restore?: string[];
  change?: { field: string; type?: string; name?: string; due?: boolean; after?: string | null }[];
}
export interface Loses { values: number; titles: string[] }

const TRIES = 4;
// Records sealed at once.
const SEALED = 100;
const PEOPLE = "people";

// The rules' own words say what is wrong with a value.
function checked<T>(run: () => string): T {
  try {
    return JSON.parse(run()) as T;
  } catch (e) {
    throw new ApiError(422, (e as Error).message, { final: true });
  }
}

// One at a time for each store: a second load of the keys would find the
// first one's collection already moved.
const giving = new WeakMap<Store, Promise<void>>();

// Loads the keys once the server says that a collection has one this device
// doesn't know of, and gives those that wait theirs, where this device holds
// the whole account key. Another device may be first: its key is then loaded.
// One that fails is tried again when the collection is next read.
export function followKeys(store: Store, list: OwnCollection[]): Promise<void> {
  const mine = (giving.get(store) ?? Promise.resolve()).then(async () => {
    const keys = keysFor(store);
    const { generation } = store;
    const sealed = list.filter((c) => c.key_version != null);
    if (!sealed.length) return;
    await keys.ready();
    if (sealed.some((c) => c.key_version === 0 || c.key_version !== keys.version(c.id, OWN_RECORDS))) await keys.ready(true);
    for (const { id } of sealed) {
      if (store.stale(generation) || keys.version(id, OWN_RECORDS) !== 0 || !keys.grantsWorkflowKeys) continue;
      // The collection takes no record until then, so a member whose key this
      // device can't check doesn't hold it up: they get it as they are verified.
      const verified = keys.status!.members.flatMap((m) => (m.verified && m.identity_key_id) || []);
      await keys.moveToNewKey(id, OWN_RECORDS, [], verified).catch(() => keys.ready(true));
    }
  }).catch(() => {});
  giving.set(store, mine);
  return mine;
}

// What people are called and when each was last saved, by the reference that a
// field holds. Asked for only where a value of `records` can turn into a name.
async function names(host: ExtensionHost, own: OwnCollection, records: Data[]): Promise<Record<string, [string, string]>> {
  const fields = [...Object.entries(own.schema.properties), ...Object.entries(own.removed).map(([id, gone]) => [id, gone.property] as const)]
    .flatMap(([id, property]) => (property?.["x-ref"] ? [id] : []));
  const wanted = new Set(records.flatMap((data) => fields.flatMap((id) => (typeof data[id] === "string" && (data[id] as string).startsWith(`${PEOPLE}/`) ? [data[id] as string] : []))));
  const found: Record<string, [string, string]> = {};
  for (const reference of wanted) {
    const person = await host.record(PEOPLE, PEOPLE, reference.slice(PEOPLE.length + 1)).catch((e) => {
      // Converted without the name, the value would go out of sight unsaid.
      if (e instanceof ApiError && staysQueued(e)) throw e;
      return null;
    });
    const name = person?.data?.name;
    if (typeof name === "string") found[reference] = [name, person!.updated_at];
  }
  return found;
}

// The whole data of the record that holds `stored` after a write of
// `changes`, in which null clears a field. What it keeps of removed fields
// stays until the server forgets them, and a change to one whose type changed
// since goes into the field as it is now.
export async function settled(host: ExtensionHost, own: OwnCollection, stored: Data, changes: Data): Promise<Data> {
  const { own_settle } = await wasmRuns();
  const sent = { ...shownFields(own, stored), ...changes };
  const named = Object.keys(own.removed).some((id) => id in changes) ? await names(host, own, [changes]) : {};
  return checked(() => own_settle(JSON.stringify(own), JSON.stringify(stored), JSON.stringify(sent), JSON.stringify(named)));
}

// Changes the fields with the records, or with `dry` answers what would no
// longer be seen. Nothing is saved until the one request at the end, which the
// server refuses whole when a record was saved since: then all are read again.
export async function changeSealed(host: ExtensionHost, id: string, ops: FieldOps, dry: true): Promise<Loses>;
export async function changeSealed(host: ExtensionHost, id: string, ops: FieldOps, dry: false): Promise<OwnCollection>;
export async function changeSealed(host: ExtensionHost, id: string, ops: FieldOps, dry: boolean): Promise<Loses | OwnCollection> {
  const { store } = host;
  const { generation } = store;
  const keys = keysFor(store);
  const { own_convert } = await wasmRuns();
  for (let attempt = 1; ; attempt++) {
    const own = host.ownCollection(id);
    if (!own || store.stale(generation)) throw new ApiError(404, host.ownMissing());
    const rows: StoredRecord[] = await keys.openAll(await keys.readAll(store.api, id, OWN_RECORDS, true));
    const people = await names(host, own, rows.map((r) => r.data ?? {}));
    const found = checked<Loses & { into: string[]; records: Record<string, Data> }>(() => own_convert(
      JSON.stringify(own), JSON.stringify(ops), JSON.stringify(rows.map((r) => ({ id: r.id, updated_at: r.updated_at, data: r.data }))), JSON.stringify(people)
    ));
    if (dry) return { values: found.values, titles: found.titles };
    // The key can move while they are sealed.
    const versions = new Set<number>();
    const records: { id: string; updated_at: string; ciphertext?: string }[] = [];
    for (let at = 0; at < rows.length; at += SEALED) {
      records.push(...await Promise.all(rows.slice(at, at + SEALED).map(async (r) => {
        const data = found.records[r.id];
        const sealed = data && await keys.seal(id, OWN_RECORDS, r.id, data);
        if (sealed) versions.add(sealed.key_version);
        return { id: r.id, updated_at: r.updated_at, ...(sealed && { ciphertext: sealed.ciphertext }) };
      })));
    }
    if (store.stale(generation)) throw new Superseded();
    try {
      return await store.api.patch<OwnCollection>(`/collections/${id}`, { ...ops, sealed: { key_version: Math.min(...versions, keys.version(id, OWN_RECORDS)!), into: found.into, records } });
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409) || attempt >= TRIES) throw e;
      await host.readOwn();
      await keys.ready(true);
    }
  }
}
