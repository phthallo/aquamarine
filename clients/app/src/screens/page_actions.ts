import type { Store } from "../store";
import { isNoteOrCanvas } from "../page_kind";
import type { Page } from "../types";
import { attempt, undoNote } from "../notify";
import { noteTitle } from "../format";
import { confirmArchive } from "./takedown";

// Archives a note, or deletes a folder or section and moves its contents up
// a level, with an undo that moves back the children still there.
export async function archivePage(store: Store, p: Page) {
  const options = await confirmArchive(store, p);
  if (!options) return;
  const children = isNoteOrCanvas(p) ? [] : [...store.pages.values()].filter((c) => c.parent_id === p.id && !c.archived_at).map((c) => c.id);
  const up = p.parent_id ?? null;
  const restore = async () => {
    await store.restorePage(p.id);
    for (const id of children) if ((store.pages.get(id)?.parent_id ?? null) === up) store.movePage(id, p.id);
  };
  attempt(async () => {
    await store.archivePage(p.id, options);
    const text = isNoteOrCanvas(p) ? `Archived ${noteTitle(p)}` : `Deleted ${noteTitle(p)}. Its contents moved up a level.`;
    undoNote(text, restore, () => store.archivePage(p.id, options));
  });
}

// The server makes the copy at the top level; it goes beside the original.
export function duplicatePage(store: Store, p: Page, open: (id: string) => void) {
  attempt(async () => {
    const copy = await store.duplicatePage(p.id);
    if (p.parent_id) store.movePage(copy.id, p.parent_id);
    open(copy.id);
  });
}
