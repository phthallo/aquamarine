// What connects two records because both hold it, such as the same web
// address, where the server can't read one of them. The server finds the
// others (crates/aquamarine-server/src/routes/about/shared.rs). Nothing of
// what an encrypted record holds is sent to ask for it.
import { kept } from "./kept";
import type { Store } from "./store";
import type { Page } from "./types";
import type { Backlink } from "./links";
import { noteTitle } from "./format";
import { hostFor } from "./extensions/hosts";
import { parseCoreRef } from "./references";
import { coreRef, sealedEventsLinking } from "./link_search";
import { addressesIn } from "./saved_address";

// As the server has them.
const COMMON = 50;
const MOST = 100;

// What the texts of `data` hold, each as the index of links keeps a link.
export function thingsIn(data: unknown): string[] {
  const texts = typeof data === "string" ? [data] : data && typeof data === "object" ? Object.values(data) : [];
  return [...new Set(texts.flatMap((t) => (typeof t === "string" ? addressesIn(t).map((key) => `https://${key}`) : t && typeof t === "object" ? thingsIn(t) : [])))];
}

function inNote(page: Page): string[] {
  if (typeof page.body !== "string") return [];
  if (page.kind !== "canvas") return thingsIn(page.body);
  try { return thingsIn(JSON.parse(page.body).nodes); } catch { return []; }
}

async function heldBy(store: Store, ref: string): Promise<string[]> {
  const core = parseCoreRef(kept(ref));
  if (!core) {
    const slash = ref.indexOf("/");
    return thingsIn(await hostFor(store)?.recordData(ref.slice(0, slash), ref.slice(slash + 1)));
  }
  if (core.kind === "note") {
    const page = store.pages.get(core.id);
    return page ? inNote(page) : [];
  }
  if (core.kind === "task") {
    const task = store.tasks.get(core.id);
    return task ? thingsIn([task.title, task.notes]) : [];
  }
  const event = core.kind === "event" ? store.cachedEvents().find((e) => e.id === core.id) : undefined;
  return event ? thingsIn([event.title, event.description, event.location, event.meeting_url]) : [];
}

export async function sharedHere(store: Store, ref: string): Promise<Backlink[]> {
  const own = (await heldBy(store, ref)).slice(0, MOST);
  if (!own.length) return [];
  const notes = store.pageList.filter((p) => !p.archived_at).map((p) => [{ ref: coreRef("note", p.id), label: noteTitle(p), kind: "note" as const }, inNote(p)] as const);
  const tasks = [...store.tasks.values()].map((t) => [{ ref: coreRef("task", t.id), label: t.title, kind: "task" as const }, thingsIn([t.title, t.notes])] as const);
  const found = await Promise.all(own.map(async (thing) => {
    const here = [notes, tasks].flatMap((rows) => limited(rows.filter(([, held]) => held.includes(thing)).map(([row]) => row)));
    const [events, records] = await Promise.all([sealedEventsLinking(store, thing), hostFor(store)?.sealedRecordsLinking(thing) ?? []]);
    return [...here, ...limited(events), ...limited(records)];
  }));
  return found.flat().filter((l) => l.ref !== kept(ref)).map((l) => ({ ...l, through: "address" }));
}

const limited = (rows: Backlink[]) => (rows.length > COMMON ? [] : rows);
