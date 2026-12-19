// Resurfacing (G33): up to 3 notes related to Today's Now task or the next
// event, from `GET /related`. Fetched once per item and kept for the
// session; a workspace switch starts over.
import { isLocal, type Store } from "./store";
import { noteTitle } from "./format";

export interface RelatedNote { id: string; title: string }

type Answer = Promise<{ id: string; title: string | null }[]>;
const keptBy = new WeakMap<Store, Map<string, Answer>>();

function fetchRelated(store: Store, ref: string) {
  const kept = keptBy.get(store) ?? new Map<string, Answer>();
  keptBy.set(store, kept);
  const key = `${store.generation}|${ref}`;
  let found = kept.get(key);
  if (!found) {
    found = store.api.send("GET", "/related", { query: { ref } })
      .then((answer: { notes?: { id: string; title: string | null }[] }) => answer.notes ?? [])
      .catch(() => {
        kept.delete(key);
        return [];
      });
    kept.set(key, found);
  }
  return found;
}

// `kind` and `id` name a task or an event as this device knows it. An item
// not yet on the server has nothing related.
export async function relatedNotes(store: Store, kind: "task" | "event", id: string): Promise<RelatedNote[]> {
  const server = store.serverId(id);
  if (isLocal(server)) return [];
  const notes = await fetchRelated(store, `${kind}:${server}`);
  // An encrypted note's title comes from this device.
  return notes.flatMap((n) => {
    const page = store.pages.get(n.id) ?? [...store.pages.values()].find((p) => store.serverId(p.id) === n.id);
    const title = n.title ?? (page ? noteTitle(page) : null);
    return title ? [{ id: page?.id ?? n.id, title }] : [];
  });
}
