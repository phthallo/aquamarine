// Links inside rendered Markdown that have no address of their own: a
// footnote, a file, a record, and a note that is not here.
import type { Store } from "../store";
import type { Nav } from "./shell";
import { noteTitle } from "../format";
import { namesFile } from "../markdown";
import { attempt, notice } from "../notify";
import { parseAnyRef } from "../references";
import { openRecord } from "./open_reference";
import { glideTo } from "~/lib/glide";

// A note link in an answer or on a card opens a note and never makes one:
// the reader is not writing there.
async function openNote(store: Store, nav: Nav, name: string) {
  if (store.notesMissing) await store.allNotes();
  const note = store.linkTarget(name);
  if (note) nav.page(note.id);
  else if (store.attachments.find(name)) await openFile(store, nav, name);
  else notice({ text: `No ${namesFile(name) ? "file" : "note"} is named “${noteTitle({ title: name })}”` });
}

const openFile = async (store: Store, nav: Nav, name: string) => (await import("./file_view")).openFile(store, name, nav);

export function followTextLink(store: Store, nav: Nav, link: HTMLAnchorElement) {
  const { wiki, attachment, ref, label } = link.dataset;
  const href = link.getAttribute("href")!;
  if (/^#fn(ref)?-/.test(href)) {
    // Two answers on one screen can both have a footnote 1.
    const to = [...link.closest(".prose")?.querySelectorAll("[id]") ?? []].find((el) => el.id === href.slice(1));
    if (!to) return;
    // A canvas card cuts off long text and has no scrollbar, so the link back
    // shows the card's start again: nothing else would.
    const card = link.closest<HTMLElement>(".card-prose");
    glideTo(card && href.startsWith("#fnref-") ? card.firstElementChild! : to, "start", card);
  } else if (link.dataset.media) void attempt(async () => (await import("../ui/media_player")).playInPlace(store, link));
  else if (attachment != null) void attempt(() => openFile(store, nav, attachment));
  else if (wiki != null) void attempt(() => openNote(store, nav, wiki));
  else if (ref != null) {
    const record = parseAnyRef(`aquamarine:${ref}`);
    if (record) void openRecord(store, nav, record.extensionId, record.recordId, label ?? link.textContent ?? "");
  }
}
