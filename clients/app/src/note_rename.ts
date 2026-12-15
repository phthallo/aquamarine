import { isNote, type Store } from "./store";
import type { Page } from "./types";
import { canLink, renameCanvasLinks, renameLinks } from "./wikilink_rename";
import { noteWikilinks } from "./markdown";
import { fileName } from "./note_links";

// The notes whose [[links]] to `title` go to `page`, `page` included when it
// links to itself. Read before the rename: afterwards the old title may
// resolve to another note. Links by an alias still go to the note and are
// left alone.
export function notesLinking(store: Store, page: Page, title: string): string[] {
  // A Markdown link names the note by its file.
  const keys = [title.trim().toLowerCase(), fileName(title).toLowerCase()];
  if (store.linkTarget(title)?.id !== page.id) return [];
  // A canvas card may name the note by its id alone.
  const canvases = store.linkGraph().get(page.id)?.in ?? new Set<string>();
  return [...store.pages.values()]
    .filter((p) => (isNote(p) && store.linksOf(p).some((l) => keys.includes(l))) || (p.kind === "canvas" && (canvases.has(p.id) || store.linksOf(p).some((l) => keys.includes(l)))))
    .map((p) => p.id);
}

// Rewrites [[old]] to [[title]], and Markdown links to old's file to
// title's, in the notes `ids`, and canvas cards of note `pageId`. Returns how many were not rewritten: locked
// or not loadable, or holding wikilinks when the new title cannot be
// linked with [[...]].
export async function rewriteLinks(store: Store, ids: string[], old: string, title: string, pageId?: string) {
  let skipped = 0;
  const key = old.trim().toLowerCase();
  for (const id of ids) {
    let from = store.pages.get(id);
    if (from && from.body == null && !from.locked) from = await store.loadPage(id).catch(() => undefined);
    if (!from || from.locked || from.body == null) {
      skipped++;
      continue;
    }
    const body = from.kind === "canvas" ? renameCanvasLinks(from.body, old, title, pageId) : renameLinks(from.body, old, title);
    if (body != null) await store.updatePage(id, { body });
    if (!canLink(title) && noteWikilinks(from.body).some((l) => l.title.toLowerCase() === key)) skipped++;
  }
  return skipped;
}

// Renames note `page` and rewrites the links to it. Returns how many
// linking notes were not rewritten.
export async function renameNote(store: Store, page: Page, title: string) {
  const old = page.title;
  const linking = notesLinking(store, page, old);
  await store.updatePage(page.id, { title });
  return rewriteLinks(store, linking, old, title, page.id);
}

// What to tell the person when some links could not be rewritten.
export function skippedLinksNote(skipped: number, old: string, title: string) {
  const who = skipped === 1 ? "note still links" : "notes still link";
  const why = canLink(title) ? "they're locked or couldn't be loaded" : "the new title has ], | or #, which can't be in a link";
  return `${skipped} ${who} to [[${old}]]: ${why}.`;
}
