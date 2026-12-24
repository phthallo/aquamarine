import { createResource, Show } from "solid-js";
import { CircleCheck, CircleDashed, Quote } from "lucide-solid";
import { hostFor } from "../extensions/hosts";
import { attempt, EditedSince, notice } from "../notify";
import { changedKeys } from "../workflow_export";
import { itemOf, markRead, sealedAsNotes, type ItemData } from "../saved";
import { dayOf } from "../zone";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import { openRecord } from "./open_reference";
import { IconButton } from "../ui/icon-button";

const CITATIONS = "citations";
const REFS = "refs";

// Adds the page to References, or finds it there.
async function cite(store: Store, nav: Pick<Nav, "go">, item: ItemData) {
  const host = hostFor(store);
  if (!host || !(await sealedAsNotes(store, CITATIONS, REFS))) return;
  const open = (id: string) => ({ label: "Open", run: () => { void openRecord(store, nav, CITATIONS, id); } });
  const known = (await host.collectionRecords(CITATIONS, REFS, { filter: { url: item.url }, limit: 1 }))[0];
  if (known) return void notice({ text: "Already in References", action: open(known.id) });
  const year = Number(item.published?.slice(0, 4));
  const id = await host.createRecord(CITATIONS, REFS, {
    type: "web", title: item.title, url: item.url, accessed: dayOf(new Date(), store.pref("timezone") || undefined),
    ...(item.author && { authors: [item.author.slice(0, 120)] }),
    ...(year && { year }),
    ...(item.site && { container: item.site }),
    ...(item.doi && { doi: item.doi })
  });
  if (!id) return;
  const fields = async () => {
    const data = (await host.record(CITATIONS, REFS, id))?.data;
    // The extension fills these two in itself.
    return data ? { ...data, label: null, key: null } : null;
  };
  const made = await fields();
  notice({ text: "Added to References", action: open(id), undo: { run: async () => {
    const now = await fields();
    if (made && now && changedKeys(made, now).length) throw new EditedSince("undo");
    await host.deleteRecord(CITATIONS, REFS, id);
  } } });
}

// The buttons that a note with the text of a saved page has.
export default function SavedTools(props: { store: Store; nav: Pick<Nav, "go">; pageId: string }) {
  const store = useStore(props.store);
  const [item] = createResource(() => ({ id: props.pageId, version: store().extensionRecordsVersion, running: !!hostFor(props.store)?.running.size }),
    async ({ id }) => ({
      page: id,
      saved: await itemOf(props.store, id).catch(() => null),
      // References must be encrypted where notes are.
      cites: !!hostFor(props.store)?.running.has(CITATIONS) && await sealedAsNotes(props.store, CITATIONS, REFS)
    }));
  // The last answer stays while the next loads, but not under another note.
  const last = () => (item.latest?.page === props.pageId ? item.latest : null);
  return (
    <Show when={last()?.saved}>{(saved) => (<>
      <IconButton size="sm" label={saved().data.status === "read" ? "Mark as unread" : "Mark as read"} onClick={() => attempt(() => markRead(props.store, saved().id, saved().data.status !== "read"))}>
        <Show when={saved().data.status === "read"} fallback={<CircleCheck size={14} />}><CircleDashed size={14} /></Show>
      </IconButton>
      <Show when={last()?.cites}>
        <IconButton size="sm" label="Cite" onClick={() => attempt(() => cite(props.store, props.nav, saved().data))}><Quote size={14} /></IconButton>
      </Show>
    </>)}</Show>
  );
}
