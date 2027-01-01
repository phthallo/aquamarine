// Where a capture entry fits, worked out on this device where notes are
// end-to-end encrypted, by the server's own rules built as WebAssembly
// (crates/aquamarine-core/src/folder_habits.rs). The server is told the
// titles of the best folders and the nearest notes, and nothing of their text.
import { isLocal, type Store } from "./store";
import type { AiContext, Page } from "./types";
import type { FilingBlock } from "./filing";
import { titleDay } from "./format";
import { isNote } from "./page_kind";
import { runsCall, runsJson } from "./wasm_runs";
import { dayOf } from "./zone";

// As much of each note as the rules read.
const HEAD = 2000;
const TAIL = 200;
const ENTRY_LINK = /\[\[(\d{4}-\d{2}-\d{2})#\d{2}:\d{2}[^\]\n]*\]\]\s*$/;
const DAY_MS = 86_400_000;
const REMEMBERED_DAYS = 90;

// Archived by Undo soon after an entry was filed as this note.
function undone(page: Page, tail: string) {
  const day = ENTRY_LINK.exec(tail)?.[1];
  const at = Date.parse(page.archived_at!);
  return !!day && at - Date.parse(day) < 2 * DAY_MS && Date.now() - at < REMEMBERED_DAYS * DAY_MS;
}

async function opened(store: Store, entry: string, day: string, from: string | null) {
  await store.allNotes();
  const filed = await store.api.filings().catch(() => []);
  const id = (local: string | null | undefined) => (local ? store.serverId(local) : null);
  const folders = [];
  const notes = [];
  const changed = (p: Page) => p.edited_at ?? p.updated_at ?? "";
  for (const page of [...store.pages.values()].sort((a, b) => changed(b).localeCompare(changed(a)))) {
    if (page.locked || page.title == null) continue;
    if (page.kind === "folder" || page.kind === "section") {
      if (!page.archived_at) folders.push({ id: id(page.id), title: page.title, parent: id(page.parent_id) });
      continue;
    }
    const body = isNote(page) ? page.body ?? "" : "";
    const tail = body.slice(-TAIL);
    if (page.archived_at && !undone(page, tail)) continue;
    notes.push({
      id: id(page.id), title: page.title, head: body.slice(0, HEAD), tail, folder: id(page.parent_id), tags: page.tags ?? [],
      canvas: !isNote(page), apart: !!page.template || !!page.draft, undone: !!page.archived_at
    });
  }
  const filings = filed.flatMap(({ page_id, anchor, folder_id }) => {
    const title = store.pages.get(page_id)?.title;
    return title ? [{ day: title, anchor, folder: folder_id }] : [];
  });
  return runsJson({ entry, today: titleDay(day) ? day : dayOf(new Date(), store.timezone), from: id(from), folders, notes, filings });
}

// The folders and notes that the run is told of.
export async function placesFor(store: Store, entry: string, day: string, from: string | null): Promise<NonNullable<AiContext["destinations"]>> {
  const places = JSON.parse(await runsCall("filing_places", await opened(store, entry, day, from)));
  return places.filter((p: { id: string }) => !isLocal(p.id));
}

// The block with the folder, when the AI named none, and what others there have.
export async function settled(store: Store, block: FilingBlock, entry: { text: string; dailyId: string; dailyTitle: string }): Promise<FilingBlock> {
  const args = [await opened(store, entry.text, entry.dailyTitle, entry.dailyId), block.destination_id ?? undefined, block.title] as const;
  const { folder, ...habits } = JSON.parse(await runsCall("filing_settled", ...args));
  return { ...block, destination_id: folder, habits };
}
