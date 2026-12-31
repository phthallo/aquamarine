// What the member's agents did to a collection's fields without asking, said
// once on this device when the collection is open, with Undo.
import type { Store } from "../store";
import type { OwnCollection } from "../extensions/own";
import { hostFor } from "../extensions/hosts";
import type { AiAction } from "../types";
import { EditedSince, notice, NOTHING, Refused } from "../notify";
import { didText } from "../own_changes";
import { undoOne } from "~/ui/proposal-row";

// More than the changes of a day.
const KEPT = 200;

const quoteless = (name: string) => [...name.trim().replace(/\s+/g, " ")].slice(0, 60).join("");

// Undoes one change. One that others edited since is left, and doesn't keep the
// others of a notice from being undone.
async function takeBack(store: Store, id: string, text: string) {
  try {
    return await undoOne(store, id, text);
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    // Undone from another place already.
    if ((e.cause as AiAction | undefined)?.status === "undone") return NOTHING;
    const edited = new EditedSince("undo");
    throw e.message === edited.message ? edited : e;
  } finally {
    await hostFor(store)?.readOwn();
  }
}

function say(store: Store, own: OwnCollection) {
  const key = store.keptKey("own_seen");
  if (key == null) return;
  let seen: string[] = [];
  try { seen = JSON.parse(store.read(key) ?? "[]"); } catch { /* starts over */ }
  const fresh = (own.last ?? []).filter((change) => !seen.includes(change.id));
  if (!fresh.length) return;
  store.write(key, JSON.stringify([...seen, ...fresh.map((change) => change.id)].slice(-KEPT)));
  const names = new Set(fresh.map((change) => quoteless(change.by || "AI")));
  const whose = names.size > 1 ? "Agents" : [...names][0]!;
  for (const change of fresh) {
    const text = `${whose} ${didText(change.parts)}`;
    notice({
      text,
      undo: { run: () => takeBack(store, change.id, text) },
      merge: { key: `own:${own.id}`, text: (n) => `${whose} made ${n} changes`, unit: "change" }
    });
  }
}

// One window at a time, so that two that show the collection don't both say it.
export async function sayLast(store: Store, own: OwnCollection) {
  const { generation } = store;
  const run = () => { if (!store.stale(generation) && !document.hidden) say(store, own); };
  await (navigator.locks ? navigator.locks.request("aquamarine:own_seen", run) : run());
}
