// What connects two records because both hold it, the same web address or the
// same file, where the server can't read one of them. The server finds the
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
import { noteWikilinks } from "./markdown";

const FILE = "file:";
const UUID = /^(?:attachment:)?([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i;

// As the server has them.
const COMMON = 50;
const MOST = 100;

// What the texts of `data` hold, each as the index of links keeps a link: a
// web address, or a file by its name or its id.
export function thingsIn(data: unknown): string[] {
  if (data && typeof data === "object") return [...new Set(Object.values(data).flatMap(thingsIn))];
  if (typeof data !== "string") return [];
  const id = UUID.exec(data);
  if (id) return [FILE + id[1].toLowerCase()];
  return [...addressesIn(data).map((key) => `https://${key}`), ...noteWikilinks(data).map(({ title }) => FILE + title.split("/").pop()!.trim().toLowerCase())];
}

function inNote(page: Page): string[] {
  if (typeof page.body !== "string") return [];
  if (page.kind !== "canvas") return thingsIn(page.body);
  try {
    const nodes: { type?: string; file?: string }[] = JSON.parse(page.body).nodes;
    return thingsIn(nodes.map((n) => (n.type === "file" ? `[[${n.file}]]` : n)));
  } catch { return []; }
}

// `things` with each file by its name and by its id, and without a name that no
// file has.
function known(store: Store, things: string[]): string[] {
  const files = store.attachments.list();
  return things.flatMap((thing) => {
    if (!thing.startsWith(FILE)) return [thing];
    const name = thing.slice(FILE.length);
    const file = files.find((f) => f.id === name || f.name.toLowerCase() === name);
    return file ? [FILE + file.id, FILE + file.name.toLowerCase()] : [];
  });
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
  const own = known(store, (await heldBy(store, ref)).slice(0, MOST));
  if (!own.length) return [];
  const notes = store.pageList.filter((p) => !p.archived_at).map((p) => [{ ref: coreRef("note", p.id), label: noteTitle(p), kind: "note" as const }, inNote(p)] as const);
  const tasks = [...store.tasks.values()].map((t) => [{ ref: coreRef("task", t.id), label: t.title, kind: "task" as const }, thingsIn([t.title, t.notes])] as const);
  const found = await Promise.all(own.map(async (thing) => {
    const here = [notes, tasks].flatMap((rows) => limited(rows.filter(([, held]) => held.includes(thing)).map(([row]) => row)));
    const [events, records] = await Promise.all([sealedEventsLinking(store, thing), hostFor(store)?.sealedRecordsLinking(thing) ?? []]);
    const through = thing.startsWith(FILE) ? "file" : "address";
    return [...here, ...limited(events), ...limited(records)].map((l) => ({ ...l, through }));
  }));
  return found.flat().filter((l) => l.ref !== kept(ref));
}

const limited = (rows: Backlink[]) => (rows.length > COMMON ? [] : rows);
