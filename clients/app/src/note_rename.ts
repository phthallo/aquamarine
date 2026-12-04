import { isNote, type Store } from "./store";
import type { Page } from "./types";
import { canLink, renameLinks } from "./wikilink_rename";

// The notes whose [[links]] to `title` go to `page`, `page` included when it
// links to itself. Read before the rename: afterwards the old title may
// resolve to another note. Links by an alias still go to the note and are
// left alone.
export function notesLinking(store: Store, page: Page, title: string): string[] {
  const key = title.trim().toLowerCase();
  if (store.linkTarget(title)?.id !== page.id) return [];
  return [...store.pages.values()].filter((p) => isNote(p) && store.linksOf(p).includes(key)).map((p) => p.id);
}

// Rewrites [[old]] to [[title]] in the notes `ids`. Returns how many were
// not rewritten: locked or not loadable, or every one when the new title
// cannot be linked.
export async function rewriteLinks(store: Store, ids: string[], old: string, title: string) {
  if (!canLink(title)) return ids.length;
  let skipped = 0;
  for (const id of ids) {
    let from = store.pages.get(id);
    if (from && from.body == null && !from.locked) from = await store.loadPage(id).catch(() => undefined);
    if (!from || from.locked || from.body == null) {
      skipped++;
      continue;
    }
    const body = renameLinks(from.body, old, title);
    if (body != null) await store.updatePage(id, { body });
  }
  return skipped;
}

// Renames note `page` and rewrites the links to it. Returns how many
// linking notes were not rewritten.
export async function renameNote(store: Store, page: Page, title: string) {
  const old = page.title;
  const linking = notesLinking(store, page, old);
  await store.updatePage(page.id, { title });
  return rewriteLinks(store, linking, old, title);
}

// What to tell the person when some links could not be rewritten.
export function skippedLinksNote(skipped: number, old: string, title: string) {
  const who = skipped === 1 ? "note still links" : "notes still link";
  const why = canLink(title) ? "they're locked or couldn't be loaded" : "the new title has ], | or #, which can't be in a link";
  return `${skipped} ${who} to [[${old}]]: ${why}.`;
}
