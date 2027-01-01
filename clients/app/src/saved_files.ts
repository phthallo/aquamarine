// Photos, videos and other files as items of Saved. The file stays a workspace
// file; the item names it, and its note shows it.
import { ApiError } from "./api";
import type { Attachment } from "./attachments";
import { kindOf } from "./capture_kinds";
import type { ExtensionHost } from "./extensions/host";
import { EditedSince, undoNote } from "./notify";
import { pageEditedSince } from "./page_edits";
import { ITEMS, change, dataOf, find, finishRead, inOrder, noteArchived, noteOf, opens, putPicture, savedHost, savedNote, sealIfNeeded, TITLE_MAX, toRead, undo, type Changes, type ItemData, type Open, type Wait } from "./saved";
import { SAVED } from "./saved_address";
import type { Store } from "./store";

// Half the side of the picture kept, as ExtensionHost.image doubles it.
const PICTURE_SIZE = 200;
// The host answers with the whole file where it can't draw a smaller one.
const PICTURE_MAX = 300_000;

const embed = (name: string) => `![[${name}]]\n`;

async function smallPicture(host: ExtensionHost, item: string, file: Attachment): Promise<string | null> {
  if (kindOf(file.content_type, file.name) !== "photo") return null;
  try {
    const picture = await host.image(SAVED, `attachment:${file.id}`, PICTURE_SIZE);
    return picture.length <= PICTURE_MAX ? await putPicture(host, item, picture) : null;
  } catch (e) {
    if (e instanceof ApiError && (e.unreachable || e.status === 429)) throw e;
    return null;
  }
}

// Makes the note and the small picture of an item that names a file.
export async function keepFile(store: Store, host: ExtensionHost, wait: Wait) {
  const { attachments } = store;
  const id = wait.item;
  if (!attachments.loaded) await attachments.load();
  await inOrder(store, async () => {
    const row = await host.record(SAVED, ITEMS, id);
    if (!row || !dataOf(row).wanted) return;
    const item = dataOf(row);
    if (noteOf(store, item.note)) return change(host, id, { wanted: null, problem: null });
    const file = item.attachment ? attachments.get(item.attachment) : null;
    if (!file) return change(host, id, { wanted: null, problem: "error" });
    const picture = item.picture ? null : await smallPicture(host, id, file);
    const data: Changes = { wanted: null, problem: null, note: await savedNote(store, wait, item.title, embed(file.name)), ...(picture && { picture }) };
    await finishRead(host, id, data);
    const open = opens(store).find((o) => o.item === id);
    if (!open) return;
    for (const key of Object.keys(data)) open.changed.add(key);
    open.note = data.note!;
  });
}

// What the app keeps of an item by itself, and whether it was read.
const KEPT = ["keys", "wanted", "problem", "note", "picture", "status", "archived", "saved_at"];

// Whether Undo would delete an item, or archive a note, that was edited since.
async function editedSince(store: Store, { item, before }: Open, made: ItemData | null, back: () => boolean) {
  if (before || !made) return back();
  const row = await (await savedHost(store, false))?.record(SAVED, ITEMS, item);
  if (!row) return false;
  const data = dataOf(row);
  if (row.tags?.length || Object.keys({ ...made, ...data }).some((k) => !KEPT.includes(k) && data[k] !== made[k])) return true;
  const note = noteOf(store, data.note);
  if (!note || noteArchived(store, note)) return false;
  const { title, body } = note.body == null && !note.locked ? await store.loadPage(note.id) : note;
  return title !== made.title.slice(0, TITLE_MAX) || body !== embed(store.attachments.get(made.attachment!)?.name ?? made.title);
}

// "Add to Saved" on a file of an entry and in the file viewer.
export async function saveFile(store: Store, name: string) {
  const file = store.attachments.find(name);
  if (!file) return;
  const { generation } = store;
  const host = await savedHost(store, true);
  if (store.stale(generation)) return;
  if (!host) throw new Error("Turn on Saved in Settings to save files.");
  let made: ItemData | null = null;
  const open = await inOrder(store, async () => {
    await sealIfNeeded(store);
    const known = await find(host, { attachment: file.id });
    const saved_at = new Date().toISOString();
    const open: Open = { item: known?.id ?? crypto.randomUUID(), url: "", line: "", entry: { page: () => null, repoint: async () => true, changed: () => {} }, before: null, changed: new Set(), note: null, moved: null };
    let wanted = true;
    if (known) {
      const before = { ...dataOf(known) };
      const note = noteOf(store, before.note);
      wanted = !note;
      const data: Changes = { status: "unread", archived: null, saved_at, ...(wanted && { wanted, problem: null }) };
      await change(host, known.id, data);
      Object.assign(open, { before, changed: new Set(Object.keys(data)) });
      if (note && noteArchived(store, note)) {
        open.note = note.id;
        await store.restorePage(note.id);
      }
    } else {
      const data: ItemData = { attachment: file.id, title: file.name.slice(0, 300), kind: kindOf(file.content_type, file.name), status: "unread", saved_at, wanted };
      made = data;
      if (!(await host.createRecord(SAVED, ITEMS, data, open.item))) throw new Error("Saved was turned off.");
    }
    opens(store).push(open);
    if (wanted) void toRead(store, { item: open.item });
    return open;
  });
  const back = open.note ? pageEditedSince(store, open.note) : () => false;
  undoNote(`Saved ${file.name}`, async () => {
    if (await editedSince(store, open, made, back)) throw new EditedSince("undo");
    await undo(store, open);
  });
}
