// The folder with the text of saved pages. The server keeps clipped pages in
// the same one (web_read.rs).
import type { Store } from "./store";
import type { Page } from "./types";

export const SAVED_FOLDER = "Saved";

export function inSaved(store: Pick<Store, "topFolder">, page: Pick<Page, "parent_id"> | undefined): boolean {
  return !!page?.parent_id && page.parent_id === store.topFolder(SAVED_FOLDER)?.id;
}

// What the notice of a move adds when it takes pages out of Saved. Asked
// before the move.
export function leavingSaved(store: Store, pages: Page[], parentId: string | null): string {
  const leaving = pages.filter((p) => inSaved(store, p) && parentId !== p.parent_id).length;
  return leaving ? `. Saved keeps only the ${leaving === 1 ? "link" : "links"}.` : "";
}
