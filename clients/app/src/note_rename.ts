import type { Store } from "./store";
import { isNote } from "./page_kind";
import type { Page } from "./types";
import { canLink, renameCanvasLinks, renameLinks } from "./wikilink_rename";
import { noteWikilinks } from "./markdown";
import { fileName } from "./note_links";

// The notes whose [[links]] to `title` go to `page`, `page` included when it
// links to itself. Read before the rename: afterwards the old title may
// resolve to another note. Links by an alias still go to the note and are
// left alone.
// `target`: `title` was seen to lead to `page` already, before a save that
// may have moved it.
export function notesLinking(store: Store, page: Page, title: string, target = false): string[] {
  if (page.kind === "canvas") return pagesLinkingCanvas(store, page, title, target);
  // A Markdown link names the note by its file.
  const keys = [title.trim().toLowerCase(), fileName(title).toLowerCase()];
  if (!target && store.linkTarget(title)?.id !== page.id) return [];
  // A canvas card may name the note by its id alone.
  const canvases = store.linkGraph().get(page.id)?.in ?? new Set<string>();
  return [...store.pages.values()]
    .filter((p) => (isNote(p) && store.linksOf(p).some((l) => keys.includes(l))) || (p.kind === "canvas" && (canvases.has(p.id) || store.linksOf(p).some((l) => keys.includes(l)))))
    .map((p) => p.id);
}

// The notes and canvases that link to canvas `page`, by any name that goes
// to it, `page` included when it links to itself.
function pagesLinkingCanvas(store: Store, page: Page, title: string, target: boolean): string[] {
  if (!target && store.linkTarget(`${title.trim()}.canvas`)?.id !== page.id) return [];
  const linking = store.linkGraph().get(page.id)?.in ?? new Set<string>();
  const own = [`${title.trim()}.canvas`, `${fileName(title)}.canvas`].map((k) => k.toLowerCase());
  return [...store.pages.values()]
    .filter((p) => (isNote(p) || p.kind === "canvas") && (linking.has(p.id) || (p.id === page.id && store.linksOf(p).some((l) => own.includes(l)))))
    .map((p) => p.id);
}

// Which links renameLinks rewrites for `page` titled `title`: a canvas's
// ".canvas" name, and its bare name only while no note takes that name.
// Read before the rename, as notesLinking is.
export function renameKind(store: Store, page: Page, title: string) {
  return page.kind === "canvas" ? { canvas: true, bare: store.linkTarget(title)?.id === page.id } : {};
}

// Rewrites [[old]] to [[title]], and Markdown links to old's file to
// title's, in the notes `ids`, and canvas cards of page `pageId`. `rename`
// comes from renameKind. Returns how many were not rewritten: locked or not
// loadable, or holding wikilinks when the new title cannot be linked with
// [[...]].
export async function rewriteLinks(store: Store, ids: string[], old: string, title: string, pageId?: string, rename: { canvas?: boolean; bare?: boolean } = {}) {
  let skipped = 0;
  const keys = [...((rename.bare ?? true) ? [old.trim().toLowerCase()] : []), ...(rename.canvas ? [`${old.trim().toLowerCase()}.canvas`] : [])];
  for (const id of ids) {
    let from = store.pages.get(id);
    if (from && from.body == null && !from.locked) from = await store.loadPage(id).catch(() => undefined);
    if (!from || from.locked || from.body == null) {
      skipped++;
      continue;
    }
    const body = from.kind === "canvas" ? renameCanvasLinks(from.body, old, title, pageId, rename) : renameLinks(from.body, old, title, rename);
    if (body != null) await store.updatePage(id, { body });
    if (!canLink(title) && noteWikilinks(from.body).some((l) => keys.includes(l.title.toLowerCase()))) skipped++;
  }
  return skipped;
}

// Renames note or canvas `page` and rewrites the links to it. Returns how
// many linking pages were not rewritten.
export async function renameNote(store: Store, page: Page, title: string) {
  const old = page.title;
  await store.allNotes();
  const linking = notesLinking(store, page, old);
  const rename = renameKind(store, page, old);
  await store.updatePage(page.id, { title });
  return rewriteLinks(store, linking, old, title, page.id, rename);
}

// What to tell the person when some links could not be rewritten.
export function skippedLinksNote(skipped: number, old: string, title: string) {
  const who = skipped === 1 ? "note still links" : "notes still link";
  const why = canLink(title) ? "they're locked or couldn't be loaded" : "the new title has ], | or #, which can't be in a link";
  return `${skipped} ${who} to [[${old}]]: ${why}.`;
}
