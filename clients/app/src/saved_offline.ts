// The text of unread saved pages, kept on this device so they open and are
// found with no network. In IndexedDB and not in the snapshot, whose storage
// they would fill. Sealed as notes are where notes are encrypted.
import { ApiError } from "./api";
import { CORE, keysFor, type StoredRecord } from "./collection_keys";
import { underLock } from "./capture";
import { database, request, type Database } from "./idb";
import { dataOf, noteArchived, noteOf } from "./saved";
import type { CopyForgotten, Store } from "./store";
import { notesSealed } from "./suggest_setting";
import type { Page } from "./types";

const LIMIT = 50_000_000;

type Text = { updated_at: string } & ({ body: string } | { sealed: { ciphertext: string; key_version: number } });
type Index = Record<string, { updated_at: string; size: number; sealed: boolean }>;

let opened: Database | null = null;
const db = () => (opened ??= database("aquamarine_saved", "texts"));
const available = () => typeof indexedDB !== "undefined";

// A workspace's keys: this, then a note's id, or nothing for its index.
const placeOf = (gone: NonNullable<CopyForgotten>) => `${gone.server}|${gone.account}|`;
const openPlace = (store: Store) => (available() && store.server && store.accountId ? placeOf({ server: store.server, account: store.accountId }) : null);

const waits = (store: Store, id: string) => store.outbox.some((e) => "id" in e && store.serverId(e.id) === id);

const read = <T>(key: string) => db().transaction("readonly", (rows) => request(rows.get(key) as IDBRequest<T | undefined>));
const write = (place: string, index: Index, texts: Record<string, Text | null>) => db().transaction("readwrite", async (rows) => {
  await Promise.all([
    ...Object.entries(texts).map(([id, text]) => (text ? request(rows.put(text, place + id)) : request(rows.delete(place + id)))),
    request(rows.put(index, place))
  ]);
});

const known = (store: Store, index: Index) => { store.textsKept = new Map(Object.entries(index).map(([id, { updated_at }]) => [id, updated_at])); };

async function textOf(store: Store, id: string, body: string, updated_at: string, sealed: boolean): Promise<Text> {
  if (!sealed) return { updated_at, body };
  const { ciphertext, key_version } = await keysFor(store).seal(CORE, "pages", id, { body });
  return { updated_at, sealed: { ciphertext, key_version } };
}

async function bodyOf(store: Store, id: string, text: Text): Promise<string | null> {
  if ("body" in text) return text.body;
  const keys = keysFor(store);
  await keys.ready();
  const [row] = await keys.openAll([{ id, extension_id: CORE, collection: "pages", created_at: text.updated_at, updated_at: text.updated_at, ...text.sealed }]);
  return typeof row.data?.body === "string" ? row.data.body : null;
}

// Keeps the texts of unread items, the newest first up to the limit, then of
// the read ones already here. False when some are left for a later sync.
export async function keepTexts(store: Store, items: StoredRecord[]): Promise<boolean> {
  const place = openPlace(store);
  if (!place) return true;
  const { generation } = store;
  return underLock(`saved_texts:${place}`, async () => {
    const index = await read<Index>(place) ?? {};
    if (store.stale(generation)) return true;
    known(store, index);
    const sealed = await notesSealed(store);
    const isUnread = (row: StoredRecord) => dataOf(row).status !== "read";
    const wanted = items.flatMap((row) => {
      const note = noteOf(store, dataOf(row).note);
      return note && !noteArchived(store, note) && (isUnread(row) || index[note.id]) ? [{ note, unread: isUnread(row), at: dataOf(row).saved_at ?? row.created_at }] : [];
    }).sort((a, b) => Number(b.unread) - Number(a.unread) || b.at.localeCompare(a.at));

    const keep = new Set<string>();
    let whole = true;
    let full = false;
    let total = 0;
    for (const { note } of wanted) {
      const changing = waits(store, note.id);
      let held: Index[string] | undefined = index[note.id];
      if (!held || held.sealed !== sealed || (held.updated_at !== note.updated_at && !changing)) {
        if (changing) whole = false;
        if (full || changing) continue;
        let page: Page;
        try {
          page = note.body != null && !note.locked ? note : await store.api.page(note.id);
        } catch (e) {
          if (e instanceof ApiError && (e.unreachable || e.status === 429)) return false;
          continue;
        }
        if (page.locked || page.body == null || !page.updated_at) continue;
        const text = await textOf(store, note.id, page.body, page.updated_at, sealed);
        const size = new Blob([JSON.stringify(text)]).size;
        if (store.stale(generation)) return true;
        if (total + size > LIMIT) { full = true; continue; }
        held = { updated_at: page.updated_at, size, sealed };
        index[note.id] = held;
        await write(place, index, { [note.id]: text });
      }
      if (total + held.size > LIMIT) { full = true; continue; }
      total += held.size;
      keep.add(note.id);
    }
    if (store.stale(generation)) return true;
    const gone = Object.keys(index).filter((id) => !keep.has(id));
    for (const id of gone) delete index[id];
    if (gone.length) await write(place, index, Object.fromEntries(gone.map((id) => [id, null])));
    known(store, index);
    return whole;
  });
}

// The kept text of `page`, or null when there is none, or only an older one.
export async function keptText(store: Store, page: Page): Promise<string | null> {
  const place = openPlace(store);
  if (!place) return null;
  const text = await read<Text>(place + page.id).catch(() => undefined);
  if (!text || (text.updated_at !== page.updated_at && !waits(store, page.id))) return null;
  return bodyOf(store, page.id, text);
}

const OPENED = new WeakMap<Store, string>();

// Puts every kept text in its note, once in a session, for a search with no
// network.
export async function openTexts(store: Store) {
  const place = openPlace(store);
  if (!place || OPENED.get(store) === place) return;
  const { generation } = store;
  const index = await read<Index>(place).catch(() => undefined) ?? {};
  if (store.stale(generation)) return;
  known(store, index);
  for (const id of Object.keys(index)) {
    const page = store.pages.get(id);
    if (!page || page.body != null) continue;
    const body = await keptText(store, page).catch(() => null);
    if (store.stale(generation)) return;
    const now = store.pages.get(id);
    if (body != null && now?.body == null) store.pages.set(id, { ...page, ...now, body, locked: false });
  }
  OPENED.set(store, place);
}

// Null: every workspace of this device.
export async function forgetTexts(gone: CopyForgotten | null) {
  if (!available()) return;
  await db().transaction("readwrite", async (rows) => {
    if (!gone) return void await request(rows.clear());
    const place = placeOf(gone);
    const keys = (await request(rows.getAllKeys())).filter((key) => String(key).startsWith(place));
    await Promise.all(keys.map((key) => request(rows.delete(key))));
  });
}
