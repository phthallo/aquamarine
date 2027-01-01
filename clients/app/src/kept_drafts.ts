// What waits in the write boxes (tray_draft.ts), kept in IndexedDB so that it
// is in the box again after a reload. A draft is one record under
// `server|workspace|person|box|tab|id`, and the bytes of each file are one of
// their own under `server|workspace|person|bytes|file id`, written once. In an
// encrypted workspace the record is sealed as a note is, and each file under a
// key that the record holds. A tab writes only the records under its own id,
// and takes over those of closed tabs. Loaded with the first box.
import { createEffect, createRoot, createSignal, untrack } from "solid-js";
import { addLine } from "./ai_drafts";
import { askMode } from "./ask_mode";
import { decryptFile, encryptFile } from "./attachments";
import { kindOf, overLimit, type Piece } from "./capture_kinds";
import { CORE, keysFor } from "./collection_keys";
import { decode, encode, randomBytes } from "./collection_crypto";
import type { ReadingId } from "./composer_readings";
import type { TrayOffer } from "./extensions/host";
import { committed, request } from "./idb";
import { laterKey, trayAnswering } from "./needs";
import type { Store } from "./store";
import { webLocks } from "./store/shared";
import type { LinkPiece, SentPart, TrayDraft } from "./tray_draft";
import { drafts as database, keepStored } from "./upload_queue";

const SAVE_AFTER_MS = 400;

// `name`: the file's own. `label`: the one that the box shows.
interface KeptPiece { id: string; name: string; label: string; type: string; key?: string }
interface Words {
  text: string;
  links: LinkPiece[];
  picked: ReadingId | null;
  length: number | null;
  answers: { offer: TrayOffer; text: string }[];
  files: KeptPiece[];
}
type Sealed = { ciphertext: string; key_version: number };
// `words`: it holds more than files, for counting it without its key.
type KeptDraft = { at: number; words: boolean } & ({ plain: Words } | { sealed: Sealed });

interface Box {
  store: Store;
  key: string;
  draft: TrayDraft;
  id: string;
  at: number;
  // The records on this device that the box holds the words of.
  records: Set<string>;
  // Those it can't open yet, with the version of the key they wait for.
  locked: Map<string, number>;
  // The key of each file that is kept sealed.
  keys: Map<string, string>;
  // Files that didn't fit on the device. They aren't tried again.
  refused: Set<string>;
  // What the record says, as `signature` gives it.
  written: string;
  sealed: boolean;
  // A save that had to wait: for the workspace to open or for its key.
  missed: boolean;
  read: boolean;
  reading: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  // One read or write at a time.
  turn: Promise<void>;
  dispose: () => void;
}

const boxes = new WeakMap<Store, Set<Box>>();

const idOf = (name: string) => name.slice(name.lastIndexOf("|") + 1);
const placeOf = (key: string) => key.split("|").slice(0, 3).join("|");
const bytesKey = (key: string, file: string) => `${placeOf(key)}|bytes|${file}`;
const fileAad = (key: string, file: string) => `draft|${key.split("|")[1]}|${file}`;
// A lasting key of the open workspace: another one's can't be read or sealed.
const isOpen = ({ store, key }: Box) => { const open = store.keptKey(""); return !!open && key.startsWith(open); };
// Whether the box is still this draft's, and no one signed out since.
const inUse = ({ store, key, draft }: Box) => store.trayDrafts.get(key) === draft && !store.signedOut;
const holdsKey = (store: Store, ...version: [number?]) => keysFor(store).holds(CORE, "pages", ...version);

// Keeps `draft`, which the boxes under `key` show, from now on, and puts in it
// what was kept there before.
export function keepDraft(store: Store, key: string, draft: TrayDraft) {
  if (!store.keepsDrafts || store.trayDrafts.get(key) !== draft) return;
  let all = boxes.get(store);
  if (!all) {
    boxes.set(store, (all = new Set()));
    store.addEventListener("change", () => storeChanged(store));
    store.keepDrafts = () => Promise.all([...boxes.get(store)!].map(saveNow));
  }
  if ([...all].some((b) => b.draft === draft)) return;
  const box: Box = {
    store, key, draft, id: crypto.randomUUID(), at: Date.now(), records: new Set(), locked: new Map(), keys: new Map(), refused: new Set(),
    written: "", sealed: false, missed: false, read: false, reading: false, timer: undefined, turn: Promise.resolve(), dispose: () => {}
  };
  box.written = signature({ text: "", links: [], picked: null, length: null, answers: [], pieces: [] });
  all.add(box);
  createRoot((dispose) => {
    box.dispose = dispose;
    createEffect(() => {
      // The box may turn to another question, whose words are then heard too.
      trayAnswering();
      draft.kept.words = signature(contents(box)) === box.written;
      clearTimeout(box.timer);
      box.timer = undefined;
      if (!draft.kept.words) saveLater(box);
    });
  });
  void readIn(box);
}

// Once what `part` of the box was sent is kept elsewhere: in the outbox, the
// capture chat's list or the upload queue. Until then a reload brings it back.
export async function sent(store: Store, draft: TrayDraft, part: SentPart) {
  const { captureChat: chat, attachments } = store;
  while (chat.keepsPending) {
    await chat.settled;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await Promise.all(attachments.uploads.map((u) => u.saving));
  while (!(await store.writesKept()) && store.pending) await new Promise((resolve) => setTimeout(resolve, 1000));
  draft.out[1]((all) => all.filter((p) => p !== part));
  const box = [...boxes.get(store) ?? []].find((b) => b.draft === draft);
  if (box) await saveNow(box);
}

function storeChanged(store: Store) {
  for (const box of boxes.get(store)!) {
    if (!inUse(box)) {
      clearTimeout(box.timer);
      box.dispose();
      boxes.get(store)!.delete(box);
    } else if (!isOpen(box)) continue;
    else if (!box.read || [...box.locked.values()].some((version) => holdsKey(store, version))) void readIn(box);
    else if (!box.timer) {
      const keys = keysFor(store), encrypted = keys.encrypted(CORE, "pages");
      // This device can keep it now, or notes were encrypted since it did.
      if (box.missed ? !keys.stateUnknown && (!encrypted || holdsKey(store)) : encrypted && !box.sealed && box.records.size) saveLater(box);
    }
  }
}

// What the box holds, with what is on its way from it.
function contents({ draft }: Box) {
  const out = draft.out[0]();
  const parts = [...out, { text: draft.text[0](), links: draft.links[0](), pieces: draft.pieces[0]() }];
  const last = out.at(-1);
  const text = parts.reduce((all, p) => (p.text.trim() ? addLine(all, p.text) : all), "");
  return {
    text,
    links: parts.flatMap((p) => p.links),
    pieces: parts.flatMap((p) => p.pieces),
    picked: draft.picked[0]() ?? last?.picked ?? (text && askMode() && draft.trays.length ? "ask" as const : null),
    length: draft.length[0]() ?? last?.length ?? null,
    answers: [...draft.answers.values()].map(({ offer, words }) => ({ offer, text: words[0]() })).filter((a) => a.text.trim())
  };
}
type Contents = ReturnType<typeof contents>;
const signature = ({ pieces, ...rest }: Contents) => JSON.stringify({ ...rest, pieces: pieces.map((p) => p.id) });
const wordless = (now: Contents) => !now.text && !now.links.length && !now.answers.length;

function saveLater(box: Box) {
  clearTimeout(box.timer);
  box.timer = setTimeout(() => void saveNow(box), SAVE_AFTER_MS);
}

const inTurn = (box: Box, work: () => Promise<void>) => (box.turn = box.turn.then(work).catch((e) => console.warn("What waits in a write box could not be kept on this device", e)));

function saveNow(box: Box) {
  clearTimeout(box.timer);
  box.timer = undefined;
  return inTurn(box, () => save(box));
}

// Deletes the box's records and the files that only they have.
const remove = (box: Box) => write(box, null, [], []);

// In one step: the record `next`, its new files and what it replaces.
async function write(box: Box, next: KeptDraft | null, added: { id: string; bytes: Blob | Uint8Array }[], left: string[]) {
  const { key, draft, records } = box;
  const name = `${key}|${box.store.tab}|${box.id}`;
  const gone = [...draft.kept.files].filter((id) => !left.includes(id) && !added.some((a) => a.id === id));
  await database.transaction("readwrite", (rows, tx) => {
    const done = committed(tx);
    done.catch(() => {});
    try {
      for (const { id, bytes } of added) rows.put(bytes, bytesKey(key, id));
      if (next) rows.put(next, name);
      for (const old of records) if (!next || old !== name) rows.delete(old);
      for (const id of gone) rows.delete(bytesKey(key, id));
    } catch (e) {
      // A file that can't be read any more: nothing of this is kept.
      tx.abort();
      throw e;
    }
    return done;
  });
  // Not for what a start puts together from kept records.
  if (next && !records.size) keepStored();
  box.records = new Set(next ? [name] : []);
  draft.kept.files = new Set([...left, ...added.map(({ id }) => id)]);
}

async function save(box: Box): Promise<void> {
  const { store, draft, key } = box;
  if (!box.read || !inUse(box)) return;
  const now = untrack(() => contents(box));
  const says = signature(now);
  const empty = wordless(now) && !now.pieces.length;
  if (empty) {
    if (box.records.size) await remove(box);
    box.missed = false;
    return settle(box, says);
  }
  if (!isOpen(box)) { box.missed = true; return; }
  const { generation } = store;
  const left = () => store.stale(generation) || !inUse(box);
  // Throws while it isn't known, and then nothing is written.
  box.missed = true;
  const sealed = await store.api.sealing!.encrypts("pages");
  box.missed = false;
  if (left()) return;
  // What was kept before notes were encrypted is written again.
  const again = box.records.size > 0 && sealed !== box.sealed;
  if (says === box.written && !again) return settle(box, says);
  const over = overLimit(now.pieces);
  const fits = now.pieces.filter((p) => !over.has(p.id) && !box.refused.has(p.id));
  const isNew = (p: Piece) => again || !draft.kept.files.has(p.id);
  const fresh = fits.filter(isNew);
  const added: { id: string; bytes: Blob | Uint8Array }[] = [];
  const { pieces: _, ...rest } = now;
  let next: KeptDraft = { at: box.at, words: !wordless(now), plain: { ...rest, files: fits.map(({ id, file, name }) => ({ id, name: file.name, label: name, type: file.type })) } };
  if (!sealed) added.push(...fresh.map(({ id, file }) => ({ id, bytes: file })));
  else {
    for (const { id } of fresh) box.keys.set(id, encode(randomBytes(32)));
    const { plain: words, ...about } = next;
    try {
      const { ciphertext, key_version } = await keysFor(store).seal(CORE, "pages", box.id, { ...words, files: words.files.map((f) => ({ ...f, key: box.keys.get(f.id)! })) });
      next = { ...about, sealed: { ciphertext, key_version } };
    } catch (e) {
      if (left()) return;
      // It is in memory only until this device can seal it. No plain copy may
      // stay in an encrypted workspace.
      box.missed = true;
      if (again) {
        await remove(box);
        box.written = "";
        draft.kept.words = false;
      }
      throw e;
    }
    for (const { id, file } of fresh) {
      const bytes = await file.arrayBuffer().catch(() => null);
      if (!bytes) {
        box.refused.add(id);
        return save(box);
      }
      added.push({ id, bytes: await encryptFile(decode(box.keys.get(id)!), new Uint8Array(bytes), fileAad(key, id)) });
    }
  }
  if (left()) return;
  try {
    await write(box, next, added, fits.filter((p) => !isNew(p)).map((p) => p.id));
  } catch (e) {
    if (!added.length) throw e;
    // The words alone may still fit.
    for (const { id } of added) box.refused.add(id);
    return save(box);
  }
  box.sealed = sealed;
  settle(box, says);
}

// The record now says `says`. The box may have changed since.
function settle(box: Box, says: string) {
  box.written = says;
  box.draft.kept.words = untrack(() => signature(contents(box))) === says;
  if (!box.draft.kept.words && !box.timer) saveLater(box);
}

function readIn(box: Box) {
  if (box.reading) return;
  box.reading = true;
  return inTurn(box, () => read(box).finally(() => { box.reading = false; }));
}

async function read(box: Box) {
  const { store, key } = box;
  const { generation } = store;
  if (!isOpen(box) || !inUse(box)) return;
  const first = !box.read;
  const rows = first ? await claim(store, key).catch((e) => {
    // What is there waits for the next start.
    box.read = true;
    if (!box.draft.kept.words) saveLater(box);
    throw e;
  }) : await rowsOf([...box.locked.keys()]);
  if (store.stale(generation) || !inUse(box)) return;
  const fresh = first && signature(untrack(() => contents(box))) === box.written;
  const found: { name: string; row: KeptDraft; words: Words; pieces: Piece[] }[] = [];
  for (const [name, row] of rows) {
    try {
      const words = await open(store, name, row);
      box.locked.delete(name);
      // Damaged: this device can never open it, and sign-out deletes it.
      if (words) found.push({ name, row, words, pieces: await piecesOf(key, words.files) });
    } catch (e) {
      if (store.stale(generation)) return;
      // Any other failure waits for the next start.
      if ("sealed" in row && !holdsKey(store, row.sealed.key_version)) box.locked.set(name, row.sealed.key_version);
      else box.locked.delete(name);
      console.warn("What waited in a write box could not be read", e);
    }
    if (store.stale(generation) || !inUse(box)) return;
  }
  box.read = true;
  if (!found.length) {
    if (!box.draft.kept.words) saveLater(box);
    return;
  }
  found.sort((a, b) => a.row.at - b.row.at);
  // A plain one among them is written again where notes are encrypted.
  box.sealed = found.every(({ row }) => "sealed" in row) && (box.sealed || !box.records.size);
  for (const { name, words } of found) {
    box.records.add(name);
    for (const { id, key } of words.files) {
      box.draft.kept.files.add(id);
      if (key) box.keys.set(id, key);
    }
  }
  putIn(box.draft, found);
  if (found.some(({ words }) => words.answers.length)) store.changed();
  const [only] = found;
  // One record in an empty box stays as it is. Several become one.
  if (!fresh || found.length > 1) return void saveLater(box);
  box.id = idOf(only.name);
  box.at = only.row.at;
  settle(box, untrack(() => signature(contents(box))));
}

// Puts what was kept in the box, before what was typed since.
function putIn(draft: TrayDraft, found: { words: Words; pieces: Piece[] }[]) {
  const kept = found.map(({ words }) => words.text).filter(Boolean);
  // Words to a sheet that came back are kept there too (unsent_replies.ts).
  const text = (typed: string) => {
    const missing = kept.filter((words) => !`\n${typed}\n`.includes(`\n${words}\n`));
    return [...missing, ...(typed.trim() || !missing.length ? [typed] : [])].join("\n");
  };
  const fresh = <T extends { id: string }>(was: T[]) => (list: T[]) => [...was.filter((w) => !list.some((l) => l.id === w.id)), ...list];
  const empty = !untrack(draft.text[0]).trim();
  if (kept.length) draft.text[1](text);
  const links = found.flatMap(({ words }) => words.links);
  if (links.length) draft.links[1](fresh(links));
  const pieces = found.flatMap((f) => f.pieces);
  if (pieces.length) draft.pieces[1](fresh(pieces));
  for (const { offer, text } of found.flatMap(({ words }) => words.answers)) {
    const at = laterKey.offer(offer), typed = draft.answers.get(at);
    if (typed) typed.words[1]((words) => addLine(text, words).trimEnd());
    else draft.answers.set(at, { offer, words: createSignal(text) });
  }
  // A pick is for its own words.
  if (found.length !== 1 || !empty) return;
  const [{ words }] = found;
  draft.picked[1]((picked) => picked ?? words.picked);
  draft.length[1]((length) => length ?? words.length);
}

const rowsOf = (names: string[]) => database.transaction("readonly", (rows) => Promise.all(names.map(async (name) => [name, await request(rows.get(name) as IDBRequest<KeptDraft | undefined>)] as const)))
  .then((all) => all.filter((r): r is readonly [string, KeptDraft] => !!r[1]));

// The records of this box that are this tab's or a closed tab's, which become
// this tab's. One tab at a time, and the open tabs are asked for after the
// list, so that a record of a tab opened meanwhile isn't taken.
async function claim(store: Store, key: string) {
  const take = async () => {
    const names = (await database.transaction("readonly", (rows) => request(rows.getAllKeys()))).map(String).filter((name) => name.startsWith(`${key}|`));
    const tabOf = (name: string) => name.split("|")[4];
    const free = new Set(await store.freeTabs(names.map(tabOf)));
    const ours = (name: string) => name.replace(`${key}|${tabOf(name)}|`, () => `${key}|${store.tab}|`);
    const mine = await rowsOf(names.filter((name) => free.has(tabOf(name))));
    const moved = mine.filter(([name]) => name !== ours(name));
    if (moved.length) await database.transaction("readwrite", (rows, tx) => {
      for (const [name, row] of moved) {
        rows.put(row, ours(name));
        rows.delete(name);
      }
      return committed(tx);
    });
    return mine.map(([name, row]) => [ours(name), row] as const);
  };
  const locks = webLocks();
  return locks ? await locks.request(`aquamarine:drafts:${placeOf(key)}`, {}, take) as Awaited<ReturnType<typeof take>> : take();
}

// Null for a damaged record. Throws while this device doesn't have its key.
async function open(store: Store, name: string, row: KeptDraft): Promise<Words | null> {
  let words: Partial<Words> | null;
  if ("sealed" in row) {
    const keys = keysFor(store);
    words = await keys.openKept({ id: idOf(name), extension_id: CORE, collection: "pages", ...row.sealed });
  } else words = row.plain;
  if (!words) return null;
  // Another version of the app may have written it with less.
  return { text: words.text ?? "", links: words.links ?? [], picked: words.picked ?? null, length: words.length ?? null, answers: words.answers ?? [], files: words.files ?? [] };
}

// Read whole, as a Blob from the device may not outlast its record.
async function piecesOf(key: string, files: KeptPiece[]): Promise<Piece[]> {
  const pieces: Piece[] = [];
  for (const { id, name, label, type, key: sealedWith } of files) {
    const bytes = await database.transaction("readonly", (rows) => request(rows.get(bytesKey(key, id)) as IDBRequest<Blob | Uint8Array | undefined>));
    if (!bytes) continue;
    const whole = bytes instanceof Blob ? new Uint8Array(await bytes.arrayBuffer()) : bytes;
    const plain = sealedWith ? await decryptFile(decode(sealedWith), whole, fileAad(key, id)) : whole;
    pieces.push({ id, name: label, kind: kindOf(type, name), file: new File([plain as BlobPart], name, { type }) });
  }
  return pieces;
}
