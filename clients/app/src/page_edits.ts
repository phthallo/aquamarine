import type { Store } from "./store";

// `taskEditedSince` for a note, a canvas or a folder. A move is no edit, and
// neither is a text put back as it was.
export function pageEditedSince(store: Store, id: string) {
  const made = store.pages.get(store.serverId(id));
  return () => {
    const now = store.pages.get(store.serverId(id));
    if (!made || !now) return false;
    // A page that changed on another device has no text here until it is read.
    if (now.body == null || made.body == null) return now.edited_at !== made.edited_at;
    return now.body !== made.body || now.title !== made.title || (now.icon ?? null) !== (made.icon ?? null);
  };
}
