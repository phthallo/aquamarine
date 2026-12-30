// Adds what an AI run chose not to propose, and takes that back. Loaded with
// Needs you.
import { ApiError, Superseded } from "./api";
import { change, refreshNeeds } from "./needs";
import type { Store } from "./store";
import type { AiAction, LeftOffItem } from "./types";

export const TITLE_OPEN = "You already have an open task with this title.";

// Makes the task of a left-off item. Not queued while offline: the outbox
// would keep the title of a sealed one on this device in plain text.
export async function addLeftOff(store: Store, item: LeftOffItem): Promise<AiAction> {
  const generation = store.generation;
  try {
    const { action } = await store.api.addLeftOff(item.id, item.data!.title);
    if (store.stale(generation)) throw new Superseded();
    change((all) => ({ ...all, leftOff: all.leftOff.filter((i) => i.id !== item.id) }));
    void store.refresh();
    return action;
  } catch (e) {
    if (store.stale(generation)) throw new Superseded();
    if (!(e instanceof ApiError) || e.unreachable) throw e;
    // Another device added it, or made the task, or it was deleted.
    void store.sync();
    void refreshNeeds(store);
    if (e.status === 404) throw new Error("This is no longer in the list.");
    if (e.data?.code === "title_open") throw new Error(TITLE_OPEN);
    throw e;
  }
}

// Takes back the task that `action` made, which puts the item in the list again.
export async function undoLeftOff(store: Store, item: LeftOffItem, action: AiAction) {
  const generation = store.generation;
  try {
    await store.api.undoAiAction(action.id);
  } catch (e) {
    if (store.stale(generation)) throw new Superseded();
    // Another device undid it first.
    if (!(e instanceof ApiError && e.data?.action?.status === "undone")) throw e;
  }
  // First the task goes from this device, as the list leaves out what has
  // the title of an open one.
  await store.refresh();
  if (store.stale(generation)) throw new Superseded();
  // Still here when the refresh failed.
  if (action.result?.id && store.tasks.delete(action.result.id)) store.changed();
  change((all) => ({ ...all, leftOff: [...all.leftOff.filter((i) => i.id !== item.id), item] }));
  void refreshNeeds(store);
}
