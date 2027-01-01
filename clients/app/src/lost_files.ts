// Files kept on this device whose note isn't known: the app closed before the
// note was saved, or before the file was told of its note.
import { embedMarkdown, freeName, type Upload } from "./attachments";
import { notice } from "./notify";
import type { Store } from "./store";

// Puts each file in the note whose text links it. Once every note is here,
// those that none links go in a new note, and a notice names it. `later`: those
// that can't be looked for yet. `gone`: those whose note was discarded.
export async function findNotes(store: Store, uploads: Upload[]): Promise<{ later: Upload[]; gone: Upload[] }> {
  const { generation, attachments } = store;
  const unlinked = (files: Upload[]) => files.filter((u) => {
    const link = embedMarkdown(u.name);
    const page = [...store.pages.values()].find((p) => (p.body != null ? p.body.includes(link) : p.links?.includes(u.name)));
    if (page) attachments.place(u, page.id);
    return !page;
  });
  const first = unlinked(uploads);
  if (!first.length || !store.online()) return { later: first, gone: [] };
  await store.allNotes();
  await store["_encryptedLoad"];
  if (store.stale(generation)) return { later: first, gone: [] };
  const left = unlinked(first);
  const gone = left.filter((u) => u.page != null && store.droppedNote(u.page));
  const lost = left.filter((u) => !gone.includes(u));
  if (lost.length) {
    const title = freeName(lost[0].name.replace(/(.)\.\w+$/, "$1"), (name) => !!store.pageByTitle(name));
    const page = store.createPage(title, lost.map((u) => embedMarkdown(u.name)).join("\n\n"));
    for (const u of lost) attachments.place(u, page.id);
    notice({ text: `${lost.length === 1 ? `${lost[0].name} is` : `${lost.length} files are`} in the new note “${title}”` });
  }
  return { later: [], gone };
}
