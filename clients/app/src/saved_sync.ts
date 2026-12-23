// What Saved does after a sync: joins items that are one page, then keeps the
// text of unread ones on this device.
import { hostFor } from "./extensions/hosts";
import { savedItems } from "./saved";
import { SAVED } from "./saved_address";
import { SAVED_FOLDER } from "./saved_folder";
import { joinSame } from "./saved_join";
import { keepTexts } from "./saved_offline";
import type { Store } from "./store";

const EVERY_MS = 60_000;

interface Last { account: string | null; at: number; seen: string; whole: boolean }
const LAST = new WeakMap<Store, Last>();

// Changes with any record of an extension and any page of the Saved folder.
function seenIn(store: Store): string {
  const folder = store.topFolder(SAVED_FOLDER)?.id;
  let count = 0;
  let latest = "";
  for (const page of store.pages.values()) {
    if (!folder || page.parent_id !== folder) continue;
    count++;
    if ((page.updated_at ?? "") > latest) latest = page.updated_at!;
  }
  return `${store.extensionRecordsVersion}|${count}|${latest}`;
}

export async function afterSync(store: Store) {
  const host = hostFor(store);
  const last = LAST.get(store);
  const seen = seenIn(store);
  if (!host?.running.has(SAVED)) return;
  if (last?.account === store.accountId && (Date.now() - last.at < EVERY_MS || (last.whole && last.seen === seen))) return;
  const now: Last = { account: store.accountId, at: Date.now(), seen, whole: false };
  LAST.set(store, now);
  const { generation } = store;
  const items = await savedItems(host);
  if (store.stale(generation)) return;
  const joined = await joinSame(store, host, items);
  if (store.stale(generation)) return;
  now.whole = await keepTexts(store, await savedItems(host)) && joined;
}
