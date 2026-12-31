// Joins items of Saved that turned out to be one page: saved on two devices
// before either had synced, or under two addresses that only the read showed
// to be the same. The oldest item stays, so every device keeps the same one.
import { ApiError } from "./api";
import { TO_READ, underLock } from "./capture";
import type { StoredRecord } from "./collection_keys";
import type { ExtensionHost } from "./extensions/host";
import { notesLinking } from "./link_search";
import { notice, undoWindow } from "./notify";
import { isNote } from "./page_kind";
import { referenceHref } from "./references";
import { ITEMS, dataOf, dropPicture, inOrder, keysOf, noteArchived, noteOf, opens, ownKey, retitle, savedHost, savedItems, titled, type Changes, type ItemData, type Open } from "./saved";
import { SAVED, recordLine } from "./saved_address";
import type { Store } from "./store";
import { notesSealed } from "./suggest_setting";

// As the manifest allows (community/saved/manifest.json).
const KEYS_MAX = 8;

interface Keyed { row: StoredRecord; own: string | null; keys: string[] }
// The address of one must be known for the other: two articles that both name
// or lead to a third page are not the same.
const onePage = (a: Keyed, b: Keyed) => (a.own != null && b.keys.includes(a.own)) || (b.own != null && a.keys.includes(b.own));

// The items that are one page, each with every other of its group, oldest first.
function groupsOf(rows: StoredRecord[]): StoredRecord[][] {
  const byAge = [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at) || (a.id < b.id ? -1 : 1));
  const groups: Keyed[][] = [];
  const withKey = new Map<string, Set<Keyed[]>>();
  for (const row of byAge) {
    const item: Keyed = { row, own: ownKey(dataOf(row)), keys: keysOf(dataOf(row)) };
    let group = item.keys.flatMap((key) => [...withKey.get(key) ?? []]).find((g) => g.every((other) => onePage(item, other)));
    if (!group) groups.push(group = []);
    group.push(item);
    for (const key of item.keys) withKey.set(key, (withKey.get(key) ?? new Set()).add(group));
  }
  return groups.filter((g) => g.length > 1).map((g) => g.map(({ row }) => row));
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// What changes in the item that stays.
function joinedData(store: Store, group: StoredRecord[]): Changes {
  const all = group.map(dataOf);
  const was = all[0]!;
  const from = all.find((d) => noteOf(store, d.note)) ?? was;
  const note = noteOf(store, from.note)?.id ?? null;
  const facts = ["site", "author", "published", "doi", "kind", "length", "canonical"] as const;
  const next: Changes = {
    // With the note comes its title, which is the same as the item's.
    ...(from !== was && { title: titled(from) ?? was.title, note, ...Object.fromEntries(facts.map((key) => [key, from[key] ?? was[key]])) }),
    picture: from.picture ?? all.find((d) => d.picture)?.picture ?? null,
    keys: [...new Set(all.flatMap(keysOf))].slice(0, KEYS_MAX),
    status: all.every((d) => d.status === "read") ? "read" : "unread",
    archived: all.every((d) => d.archived) || null,
    saved_at: group.map((r) => dataOf(r).saved_at ?? r.created_at).sort().at(-1)!,
    wanted: null,
    ...(note && { problem: null })
  };
  return Object.fromEntries(Object.entries(next).filter(([key, value]) => !same(value, was[key])).map(([key, value]) => [key, value ?? null]));
}

interface Relinked { id: string; before: string; after: string }
interface Joined {
  kept: StoredRecord;
  lost: StoredRecord[];
  data: Changes;
  // All tags, when the others had more than the item that stays.
  tags: string[] | undefined;
  notes: Relinked[];
  tasks: Relinked[];
  opens: { open: Open; was: Open }[];
  // Notes this put in the archive or took out of it.
  archived: string[];
  restored: string[];
}

const waits = (store: Store, id: string) => store.outbox.some((e) => "id" in e && store.serverId(e.id) === id);

// Null while a note or task that links one of the items has a change that is
// not sent yet: the group is left for a later sync.
async function joinGroup(store: Store, host: ExtensionHost, group: StoredRecord[]): Promise<Joined | null> {
  const [kept, ...lost] = group as [StoredRecord, ...StoredRecord[]];
  const linking = await Promise.all(lost.map(async ({ id }) => [await notesLinking(store, `${SAVED}/${id}`), await store.api.tasksLinking(`${SAVED}/${id}`)] as const));
  const tasks = new Map(linking.flatMap(([, list]) => list).map((t) => [t.id, t]));
  const pages: string[] = [];
  for (const id of new Set(linking.flatMap(([list]) => list).map((p) => p.id))) {
    if (waits(store, id)) return null;
    const page = await store.loadPage(id).catch((e) => {
      if (e instanceof ApiError && e.unreachable) throw e;
      return null;
    });
    if (page?.body != null && !page.locked) pages.push(id);
  }
  if ([...pages, ...tasks.keys()].some((id) => waits(store, id))) return null;

  const data = joinedData(store, group);
  const now = { ...dataOf(kept), ...data } as ItemData;
  const tags = [...new Set(group.flatMap((r) => r.tags ?? []))];
  const done: Joined = { kept, lost, data, tags: tags.length > (kept.tags ?? []).length ? tags : undefined, notes: [], tasks: [], opens: [], archived: [], restored: [] };
  const relink = (text: string) => lost.reduce((out, { id }) => out.replaceAll(referenceHref(SAVED, id), referenceHref(SAVED, kept.id)), text);

  // An entry sent in this session keeps its text apart from the note's.
  for (const open of opens(store).filter((o) => lost.some((r) => r.id === o.item))) {
    done.opens.push({ open, was: { ...open } });
    if (open.url) await retitle(open, recordLine(open.url, `${SAVED}/${kept.id}`, titled(now)));
    Object.assign(open, { item: kept.id, before: { ...dataOf(kept) }, changed: new Set(Object.keys(data)), note: open.note === data.note ? open.note : null });
  }
  for (const id of pages) {
    const before = store.pages.get(id)?.body ?? "";
    const after = relink(before);
    if (after === before) continue;
    await store.updatePage(id, { body: after });
    done.notes.push({ id, before, after });
  }
  for (const { id, notes } of tasks.values()) {
    const before = notes ?? "";
    const after = relink(before);
    if (after === before) continue;
    await store.updateTask(id, { notes: after });
    done.tasks.push({ id, before, after });
  }

  await host.updateRecord(SAVED, ITEMS, kept.id, data, done.tags);
  for (const { id } of lost) await host.deleteRecord(SAVED, ITEMS, id);
  for (const id of new Set(group.map((r) => noteOf(store, dataOf(r).note)?.id))) {
    const note = noteOf(store, id);
    if (!note) continue;
    const archive = note.id !== noteOf(store, now.note)?.id || !!now.archived;
    if (noteArchived(store, note) === archive) continue;
    await (archive ? store.archivePage(note.id) : store.restorePage(note.id));
    (archive ? done.archived : done.restored).push(note.id);
  }
  return done;
}

// Parts the items again. Only what is still as the join left it is changed.
async function part(store: Store, { kept, lost, data, tags, notes, tasks, opens: entries, archived, restored }: Joined) {
  const host = await savedHost(store, false);
  if (!host) throw new Error("Turn on Saved in Settings to undo this.");
  await inOrder(store, async () => {
    const was = dataOf(kept);
    const row = await host.record(SAVED, ITEMS, kept.id);
    if (row) {
      const now = dataOf(row);
      const back = Object.entries(data).filter(([key, value]) => same(now[key], value)).map(([key]) => [key, was[key] ?? null]);
      await host.updateRecord(SAVED, ITEMS, kept.id, Object.fromEntries(back), tags && same(row.tags, tags) ? kept.tags ?? [] : undefined);
    }
    // Without the addresses they share, a later sync leaves the items apart.
    const taken = new Set(keysOf(was));
    for (const { id, data: old, tags: oldTags } of lost) {
      const { wanted: _, ...rest } = old as unknown as ItemData;
      const keys = keysOf(rest as ItemData).filter((key) => !taken.has(key));
      for (const key of keys) taken.add(key);
      await host.createRecord(SAVED, ITEMS, { ...rest, keys }, id, oldTags);
    }
    for (const id of archived) await store.restorePage(id);
    for (const id of restored) await store.archivePage(id);
    for (const { id, before, after } of notes) {
      const page = await store.loadPage(id).catch(() => null);
      if (page?.body === after) await store.updatePage(id, { body: before });
    }
    for (const { id, before, after } of tasks) {
      const task = store.tasks.get(id) ?? await store.api.task(id).catch(() => null);
      if (task?.notes === after) await store.updateTask(id, { notes: before });
    }
    for (const { open, was: old } of entries) {
      if (!opens(store).includes(open) || open.item !== kept.id) continue;
      await retitle(open, old.line);
      Object.assign(open, { ...old, line: open.line });
    }
  });
}

// Joins what can be joined now. False when something is left for a later sync.
export async function joinSame(store: Store, host: ExtensionHost, rows: StoredRecord[]): Promise<boolean> {
  const key = store.keptKey(TO_READ);
  if (key == null || !groupsOf(rows).length) return true;
  // A link in a note whose text is still to be decrypted would be missed.
  if (await notesSealed(store) && store.pageList.some((p) => isNote(p) && !p.locked && p.body == null)) return false;
  const { generation } = store;
  let whole = true;
  const done: Joined[] = [];
  await underLock(`${key}|joining`, () => inOrder(store, async () => {
    // Read again: another window may have joined them meanwhile.
    for (const group of groupsOf(await savedItems(host))) {
      if (store.stale(generation)) return;
      const reading = group.some((r) => dataOf(r).wanted) && !group.some((r) => noteOf(store, dataOf(r).note));
      try {
        const joined = reading ? null : await joinGroup(store, host, group);
        if (joined) done.push(joined);
        else whole = false;
      } catch (e) {
        whole = false;
        if (e instanceof ApiError && (e.unreachable || e.status === 429)) return;
      }
    }
  }));
  const [first] = done;
  if (!first || store.stale(generation)) return whole;

  let undone = false;
  const until = undoWindow();
  // The person may have written in one of them.
  const archived = done.flatMap((one) => one.archived).length;
  const text = done.length === 1 ? `Joined ${first.lost.length + 1} copies of ${dataOf(first.kept).title}` : `Joined copies of ${done.length} saved pages`;
  notice({
    text: archived ? `${text}${/[.!?…]$/.test(text) ? "" : "."} The other ${archived === 1 ? "note is" : "notes are"} in the archive.` : text,
    undo: {
      until,
      run: async () => {
        undone = true;
        for (const one of done) await part(store, one);
      }
    }
  });
  void until.then(async () => {
    if (undone || store.stale(generation)) return;
    for (const { kept, lost, data } of done) {
      const used = "picture" in data ? data.picture : dataOf(kept).picture;
      for (const { picture } of [kept, ...lost].map(dataOf)) if (picture !== used) await dropPicture(host, picture);
    }
  });
  return whole;
}
