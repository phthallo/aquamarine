import type { NoteEdit } from "../attachments";
import { withBlock, withoutBlock } from "../drawing/block";
import { noteTitle } from "../format";
import { splitFrontmatter } from "../markdown";
import { nextTask } from "../next_task";
import { EditedSince, notice } from "../notify";
import { isNote } from "../page_kind";
import type { Store } from "../store";
import { pickRecord } from "./widgets";

// The note that `route` shows, else the only one open in an editor, as an
// answer finds its canvas (canvas/hub.ts). None that can't be written in.
function openNote(store: Store, route: string): string | undefined {
  const [head, id] = route.split(/[/?]/);
  const writable = (id: string | undefined) => {
    const page = id && store.pages.get(store.serverId(id));
    return page && isNote(page) && !page.locked && !page.archived_at ? page.id : undefined;
  };
  return writable(head === "page" ? id : undefined) ?? writable(store.attachments.editorOf()?.[0]);
}

// Changes the body of a note that has no editor open.
async function change(store: Store, id: string, next: (body: string) => string | null) {
  const { generation } = store;
  const problem = await store.writeBlocked("pages");
  if (problem) throw new Error(problem);
  // What was typed just before the note went to reading view.
  store.dispatchEvent(new Event("save-drafts"));
  await new Promise<void>((resolve) => nextTask(resolve));
  if (store.stale(generation)) return;
  if (store.pages.get(store.serverId(id))?.body == null) await store.loadPage(store.serverId(id));
  if (store.stale(generation)) return;
  const page = store.pages.get(store.serverId(id));
  if (!page || page.locked || page.archived_at || page.body == null) throw new Error("This note can't be changed.");
  const body = next(page.body);
  if (body == null) throw new EditedSince("undo");
  await store.updatePage(page.id, { body });
}

// Puts `block` in the open note, or one that the member picks, with Undo.
// `told` hears of an Undo and a Redo. False when no note was picked.
export async function addToNote(store: Store, route: string, block: string, told: (added: boolean) => void): Promise<boolean> {
  const { generation } = store;
  const id = openNote(store, route) ?? (await pickRecord(store, "page", "Add to a note"))?.page_id;
  if (!id || store.stale(generation)) return false;
  const editor = (): NoteEdit | undefined => store.attachments.editorOf(id)?.[1];
  let before: string | null = null, after: string | null = null;
  const add = async () => {
    const edit = editor();
    if (edit?.insertBlock) { edit.insertBlock(block); return; }
    const { openFence } = await import("../editor/markdown_doc");
    await change(store, id, (body) => { before = body; return (after = withBlock(body, block, openFence(splitFrontmatter(body)[1]))); });
  };
  const undo = async () => {
    const edit = editor();
    if (edit?.removeBlock) { if (!edit.removeBlock(block)) throw new EditedSince("undo"); } else {
      await change(store, id, (body) => (body === after ? before : withoutBlock(body, block)));
    }
    told(false);
  };
  await add();
  const page = store.pages.get(store.serverId(id));
  notice({ text: `Added to ${page ? noteTitle(page) : "the note"}`, undo: { run: undo, redo: async () => { await add(); told(true); } } });
  told(true);
  return true;
}
