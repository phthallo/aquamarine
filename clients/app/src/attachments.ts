// Files added to notes: uploaded from the editors, found by `![[name]]`,
// shown from blob URLs (the attachment route needs the token header, which
// an <img src> cannot send).
//
// In a workspace whose notes are end-to-end encrypted, each file gets a
// random key. The bytes go up as the IV then AES-GCM ciphertext, bound to
// the workspace and the attachment id; the name, type and key are sealed
// under the pages key like a note. The server never sees the name.
//
// Until the server has a file it is kept on this device too (upload_queue.ts),
// so an upload goes on after the app closes.
import { createSignal, type Signal } from "solid-js";
import { ApiError, type Api, type UploadWatch } from "./api";
import { encode, decode, randomBytes } from "./collection_crypto";
import { entryAnchor, entryAt, journalEntries, stampLength, withEntryReplaced, withJournalEntry, withoutFile } from "./journal";
import { namesImage, noteWikilinks, type AttachmentLookup } from "./markdown";
import { namesMedia } from "./capture_kinds";
import type { FileLink } from "./importers/types";
import type { Change, MediaPreview, StoredAttachment } from "./types";
import { claimFile, forgetFile, keepFile, keptFile, keepStored, keptIds, keptWhole, moveFile, type KeptDetails } from "./upload_queue";

const DROPPED = "files_dropped";
const IV_BYTES = 12;
const KEY_BYTES = 32;

export interface Attachment {
  id: string;
  name: string;
  content_type: string;
  size: number;
  sealed: boolean;
  // A sealed file's key, base64url.
  key?: string;
  // Of the bytes as added, hex; files sealed before it was kept have none.
  sha256?: string;
  preview?: MediaPreview | undefined;
}

// Earlier bytes of an attachment, opened on this device.
export interface AttachmentVersion {
  id: string;
  content_type: string;
  size: number;
  sealed: boolean;
  key?: string;
  sha256?: string;
  created_by: string | null;
  // When these bytes became the file's, and when newer ones replaced them.
  saved_at: string;
  replaced_at: string;
}

// The pages key, as the store holds it.
export interface AttachmentKeys {
  encrypted(): Promise<boolean>;
  // The keys are loaded, notes are encrypted and this device can seal them.
  sealing(): boolean;
  seal(id: string, data: Record<string, unknown>): Promise<{ ciphertext: string; key_version: number }>;
  // Each row's sealed data, or null for one this device cannot open.
  open(rows: StoredAttachment[]): Promise<(Record<string, unknown> | null)[]>;
  // The server said which keys this device has (CollectionKeys.confirmed).
  confirmed(): boolean;
  // The sealed data of a file kept on this device, once the keys have loaded.
  // Null when it is damaged; throws while this device doesn't have its key.
  openKept(id: string, ciphertext: string, key_version: number): Promise<Record<string, unknown> | null>;
}

export interface AttachmentHost {
  api(): Api;
  // The open workspace's keys; they refuse to seal or open once it changes.
  keys(): AttachmentKeys;
  account(): string | null;
  // Changes with every workspace or session change.
  generation(): number;
  changed(): void;
  // A note's id as the server knows it, also for one made on this device.
  noteId(page: string): string;
  // Rewrites the stored body of note `page`, for a note no editor has open.
  editNote(page: string, edit: (body: string) => string): void;
  // Rewrites the capture message that `upload` belongs to and that is in no note
  // yet, for a file added before the app last closed.
  editMessage(upload: Upload, markdown: string, next: string): void;
  // Gives the files kept without a note theirs (lost_files.ts). Answers those
  // to look for `later`, and those whose note is `gone`.
  findNotes(uploads: Upload[]): Promise<{ later: Upload[]; gone: Upload[] }>;
  // Where files not uploaded yet are kept on this device (upload_queue.ts).
  // Null where there is no such place, undefined while the person isn't known.
  place(): string | null | undefined;
  // This device's storage, which its windows share.
  read(key: string): string | null;
  write(key: string, value: string | null): void;
}

// An upload on its way, or one the server refused, kept with its reason
// until it is tried again or discarded.
export interface Upload {
  id: string;
  // Null for one added before the app last closed: read from this device when
  // its turn comes.
  file: File | null;
  name: string;
  type: string;
  size: number;
  added: number;
  // On this device until the server has it, so closing the app doesn't lose
  // it. False when the device refused, null until it is known.
  kept: boolean | null;
  // That copy is encrypted.
  sealed: boolean;
  // Settles after the last write to this device's copy. Never rejects.
  saving: Promise<void>;
  // Lets another window send it.
  release: (() => void) | null;
  error: string | null;
  // The server will not take it (too large): trying again cannot help.
  refused: boolean;
  // The server couldn't be reached at this time; `retryUnsent` sends it again.
  unsentAt: number | null;
  // A try may have brought it to the server, also where no answer came.
  tried: boolean;
  // Goes up after the uploads added before it with `inTurn`.
  inTurn: boolean;
  waiting: boolean;
  // The part of the bytes sent so far, 0 to 1. Its own signal, so that a
  // step does not draw every screen again.
  progress: Signal<number>;
  // Discarding, or leaving the workspace, stops an upload on its way.
  stop: AbortController;
  edit: NoteEdit;
  // The note it was added to, when it has an id. "" for a file in no note: a
  // task's, or one of an entry not written yet.
  page: string | null;
  // Settles when the server has answered.
  sent: Promise<void>;
}

// How an upload changes the note it was added to: the link goes in at
// once, and is renamed or taken out later.
export interface NoteEdit {
  insert(markdown: string): void;
  replace(markdown: string, next: string): void;
  // Told of a link changed in the note `page`, for whoever keeps a copy of
  // the words around it.
  relinked?(markdown: string, next: string): void;
  // Puts in a block of its own: after the block that has the cursor, or at the
  // end when the editor never had one. As one step of the editor's Undo.
  insertBlock?(markdown: string): void;
  // Takes it out again. False when it isn't there as it was.
  removeBlock?(markdown: string): boolean;
}

// How long after a failed try `retryUnsent` waits: syncs run every few seconds.
const RETRY_AFTER_MS = 30_000;

// The browser cleared this device's copy of a file before it was sent.
class CopyGone extends Error {
  constructor() { super("this device no longer has the file."); }
}

const aad = (account: string, id: string) => `attachment|${account}|${id}`;

const subtle = () => globalThis.crypto.subtle;

async function fileKey(raw: Uint8Array) {
  return subtle().importKey("raw", new Uint8Array(raw), "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptFile(key: Uint8Array, bytes: Uint8Array, aadText: string): Promise<Uint8Array> {
  const iv = randomBytes(IV_BYTES);
  const body = await subtle().encrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aadText) }, await fileKey(key), new Uint8Array(bytes));
  const out = new Uint8Array(IV_BYTES + body.byteLength);
  out.set(iv);
  out.set(new Uint8Array(body), IV_BYTES);
  return out;
}

export async function decryptFile(key: Uint8Array, sealed: Uint8Array, aadText: string): Promise<Uint8Array> {
  const iv = sealed.slice(0, IV_BYTES);
  const body = sealed.slice(IV_BYTES);
  try {
    return new Uint8Array(await subtle().decrypt({ name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aadText) }, await fileKey(key), body));
  } catch {
    throw new Error("could not decrypt");
  }
}

// Characters a link or a file system cannot hold become "-", as the server
// does for plain uploads.
export function cleanName(name: string) {
  const cleaned = name.trim().replace(/[\\/:*?"<>|[\]#^\p{Cc}]/gu, "-").replace(/^\.+/, "").trim();
  return cleaned || "file";
}

function splitExtension(name: string): [string, string] {
  const at = name.lastIndexOf(".");
  return at > 0 && name.length - at <= 10 ? [name.slice(0, at), name.slice(at)] : [name, ""];
}

// `photo.png`, then `photo 1.png`, `photo 2.png`, as Obsidian names copies.
export function freeName(name: string, taken: (name: string) => boolean) {
  if (!taken(name)) return name;
  const [stem, ext] = splitExtension(name);
  for (let n = 1; ; n++) {
    const candidate = `${stem} ${n}${ext}`;
    if (!taken(candidate)) return candidate;
  }
}

const pad = (n: number) => String(n).padStart(2, "0");

// The files a paste adds, or none when the clipboard also holds text to
// paste: Word, Excel and web pages put a picture of the copied text beside the
// text itself.
export function pastedFiles(data: Pick<DataTransfer, "files" | "getData"> | null): File[] {
  const files = data ? [...data.files] : [];
  if (!files.length) return [];
  const text = (data!.getData("text/plain") || "").trim();
  if (!text) return files;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // A file manager puts the copied files' paths or URIs beside them.
  const decoded = (line: string) => { try { return decodeURIComponent(line); } catch { return line; } };
  if (lines.every((l) => files.some((f) => f.name && decoded(l).endsWith(f.name)))) return files;
  // A browser's "Copy image" may give the image's address as the text.
  if (lines.length === 1 && /^https?:\/\/\S+$/.test(lines[0]) && files.every((f) => f.type.startsWith("image/"))) return files;
  return [];
}

// The name a file gets in the note. A pasted screenshot arrives as
// "image.png"; it gets a dated name, as Obsidian gives one.
export function uploadName(file: File, now = new Date()) {
  const name = file.name && !/^image\.\w+$/i.test(file.name) ? file.name : "";
  if (name) return cleanName(name);
  const ext = (file.type.split("/")[1] || "png").replace(/\W.*$/, "").replace("jpeg", "jpg");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `Pasted image ${stamp}.${ext}`;
}

// What goes into the note for a file: images, videos and sounds are embedded.
export function embedMarkdown(name: string) {
  return namesImage(name) || namesMedia(name) ? `![[${name}]]` : `[[${name}]]`;
}

const LINK_LINE = /^\s*(!?)\[\[([^\]|]+)\]\]\s*$/;

// The files linked on lines of their own before an entry's words, and the
// words. `known`: a link without "!" can be to a note as well.
export function splitFiles(text: string, known: (name: string, embed: boolean) => boolean) {
  const lines = text.split("\n");
  const files: string[] = [];
  for (const line of lines) {
    const [, embed, name] = line.match(LINK_LINE) ?? [];
    if (!name || !((embed && namesImage(name)) || known(name, !!embed))) break;
    files.push(name);
  }
  return { files, words: lines.slice(files.length).join("\n") };
}

// The text with the link to a file renamed, or taken out when `next` is "". A
// video or a sound added before 2026-12-31 has its link without "!".
export function replaceLink(text: string, markdown: string, next: string) {
  const link = text.includes(markdown) ? markdown : markdown.replace("!", "");
  return next ? text.replace(link, () => next) : withoutFile(text, link);
}

// `entry`, with its stamp or without, and the file `link` as line `at` of its
// words.
export function withFileLine(entry: string, link: string, at: number) {
  const stamp = entry.slice(0, stampLength(entry));
  const words = entry.slice(stamp.length);
  const lines = words ? words.split("\n") : [];
  lines.splice(at, 0, link);
  return stamp + lines.join("\n");
}

// The body with the file `link` back as line `at` of `entry`, however its words
// read now, and that entry. `alone`: the entry held only the file and left the
// note with it. `day`: the title of the note, its date when it is a daily one.
export function withFileBack(body: string, entry: string, link: string, at: number, alone: boolean, day: string) {
  const anchor = entryAnchor(entry)!;
  const words = entry.slice(stampLength(entry));
  // `entry` can be from before the file was taken out.
  const now = alone ? null : entryAt(body, anchor, -1, [words, words.split("\n").filter((_, i) => i !== at).join("\n")]);
  if (now) {
    const next = withFileLine(now, link, at);
    return { body: withEntryReplaced(body, now, next) ?? body, entry: next };
  }
  // A later entry can have its stamp by now.
  const used = new Set(journalEntries(body).map((e) => e.anchor));
  let time = anchor;
  for (let s = 0; used.has(time) && s < 60; s++) time = `${anchor.slice(0, 5)}:${pad(s)}`;
  const next = entry.slice(0, stampLength(entry)).replace(anchor, time) + link;
  return { body: withJournalEntry(body, next, day), entry: next };
}

// `![[folder/photo.png]]` finds `photo.png`, as Obsidian finds it by name.
const key = (name: string) => (name.split("/").pop() || name).trim().toLowerCase();

export class Attachments {
  private host: AttachmentHost;
  private byId = new Map<string, Attachment>();
  private byName = new Map<string, Attachment>();
  private urls = new Map<string, string>();
  private loading = new Map<string, Promise<string | null>>();
  // The editor open on each note, which a later rename of a link goes
  // through so unsaved typing is kept.
  private editors = new Map<string, NoteEdit>();
  uploads: Upload[] = [];

  // The server's list has been read since the workspace opened. A signal, so
  // that an empty list draws again only what shows a file's link.
  private read = createSignal(false);
  get loaded() { return this.read[0](); }
  // Every file on the server could be opened here; false while some are
  // sealed under keys this device does not hold.
  complete = true;

  constructor(host: AttachmentHost) { this.host = host; }

  private watchers = new Set<() => void>();

  // Calls `fn` whenever the files or uploads change, until the returned
  // function is called.
  watch(fn: () => void) {
    this.watchers.add(fn);
    return () => { this.watchers.delete(fn); };
  }

  private changed() {
    this.host.changed();
    for (const fn of [...this.watchers]) fn();
  }

  // Marks `edit` as the editor open on note `page` until the returned
  // function is called.
  editing(page: string, edit: NoteEdit) {
    this.editors.set(this.host.noteId(page), edit);
    return () => {
      for (const [id, open] of this.editors) if (open === edit) this.editors.delete(id);
    };
  }

  // The editor open on note `page`, or the only one open and its note.
  editorOf(page?: string): [string, NoteEdit] | undefined {
    const open = [...this.editors].map(([id, edit]): [string, NoteEdit] => [this.host.noteId(id), edit]);
    return page ? open.find(([id]) => id === this.host.noteId(page)) : open.length === 1 ? open[0] : undefined;
  }

  // Replaces a link in the note the upload went into: in its open editor,
  // else in the stored note.
  private relink(upload: Upload, markdown: string, next: string) {
    if (!upload.page) return upload.edit.replace(markdown, next);
    this.relinkNote(upload.page, markdown, next);
    upload.edit.relinked?.(markdown, next);
  }

  relinkNote(id: string, markdown: string, next: string) {
    const page = this.host.noteId(id);
    const open = this.editors.get(page) ?? [...this.editors].find(([id]) => this.host.noteId(id) === page)?.[1];
    if (open) open.replace(markdown, next);
    else this.host.editNote(page, (body) => replaceLink(body, markdown, next));
  }

  list(): Attachment[] { return [...this.byId.values()]; }

  find(name: string): Attachment | null { return this.byName.get(key(name)) ?? null; }

  private put(attachment: Attachment) {
    this.drop(attachment.id);
    this.byId.set(attachment.id, attachment);
    this.byName.set(key(attachment.name), attachment);
  }

  private drop(id: string) {
    const old = this.byId.get(id);
    if (!old) return;
    this.byId.delete(id);
    if (this.byName.get(key(old.name))?.id === id) this.byName.delete(key(old.name));
    const url = this.urls.get(id);
    if (url) URL.revokeObjectURL(url);
    this.urls.delete(id);
  }

  private async opened(rows: StoredAttachment[], keys = this.host.keys()): Promise<Attachment[]> {
    const sealed = rows.filter((r) => r.sealed);
    const data = sealed.length ? await keys.open(sealed).catch(() => sealed.map(() => null)) : [];
    const open = new Map(sealed.map((r, i) => [r.id, data[i]]));
    const out: Attachment[] = [];
    for (const row of rows) {
      if (!row.sealed) {
        if (row.name) out.push({ id: row.id, name: row.name, content_type: row.content_type, size: row.size, sealed: false, sha256: row.sha256, preview: row.preview });
        continue;
      }
      const d = open.get(row.id);
      if (d && typeof d.name === "string" && typeof d.key === "string") {
        out.push({
          // Another device sealed the name; it becomes a path in the
          // workspace folder and in exports.
          id: row.id, name: cleanName(d.name), content_type: typeof d.content_type === "string" ? d.content_type : "application/octet-stream", size: row.size, sealed: true, key: d.key, preview: d.preview as MediaPreview | undefined,
          ...(typeof d.sha256 === "string" ? { sha256: d.sha256 } : {})
        });
      }
    }
    return out;
  }

  // Replaces what this device knows with the server's list.
  async load() {
    const generation = this.host.generation();
    const rows = await this.host.api().attachments();
    const list = await this.opened(rows);
    // The workspace was left meanwhile.
    if (this.host.generation() !== generation) return;
    this.complete = list.length === rows.filter((r) => r.sealed || r.name).length;
    const same = list.length === this.byId.size && list.every((a) => {
      const known = this.byId.get(a.id);
      // A new version keeps the id and name but not the bytes.
      return known?.name === a.name && known.key === a.key && known.content_type === a.content_type && known.sha256 === a.sha256 && known.size === a.size && known.preview?.picture === a.preview?.picture && known.preview?.seconds === a.preview?.seconds;
    });
    this.plainLeft = this.host.keys().sealing() ? rows.filter((r) => !r.sealed && r.name).length : 0;
    // An earlier run on any device that stopped part way is finished here.
    if (this.plainLeft) void this.sealPlain().catch(() => {});
    if (!same) {
      const kept = new Set(list.map((a) => a.id));
      for (const id of [...this.byId.keys()]) if (!kept.has(id)) this.drop(id);
      for (const a of list) this.put(a);
    }
    this.read[1](true);
    if (!same) this.changed();
  }

  // Plain files added before notes were encrypted, still to be uploaded
  // again sealed; counted once this device can seal.
  plainLeft = 0;
  private sealingPlain: Promise<void> | null = null;

  // Uploads each plain file again sealed, under the same name so the notes'
  // `![[name]]` links keep pointing at it, and deletes the plain one only
  // once its sealed copy is on the server. One file at a time; a sealed
  // file with the same name and bytes counts as done, so a run cut short
  // finishes on the next. A file that fails stays plain for the next run.
  // `progress` also hears a run already going, as one a sync started.
  sealPlain(progress?: (done: number, total: number) => void): Promise<void> {
    if (progress) this.sealProgress = progress;
    this.sealingPlain ??= this.runSealPlain().finally(() => { this.sealingPlain = null; this.sealProgress = null; });
    return this.sealingPlain;
  }

  private sealProgress: ((done: number, total: number) => void) | null = null;

  // Plain files left as they are because a different sealed file has their
  // name, which the links cannot tell apart.
  nameTaken = 0;
  // Plain files whose sealed copy did not open on this device: not tried
  // again until the app starts again.
  private unopened = new Set<string>();
  get notOpened() { return this.unopened.size; }

  // Uses only the workspace, keys and Api it started with, and stops as soon
  // as the workspace changes, before anything more is uploaded or deleted.
  private async runSealPlain() {
    const generation = this.host.generation();
    const account = this.host.account();
    const api = this.host.api();
    const keys = this.host.keys();
    const moved = () => this.host.generation() !== generation;
    if (!account || !(await keys.encrypted()) || moved()) return;
    const rows = await api.attachments();
    if (moved()) return;
    const sealed = await this.opened(rows.filter((r) => r.sealed), keys);
    if (moved()) return;
    const taken = (row: StoredAttachment) => {
      const name = key(row.name!);
      return !sealed.some((a) => key(a.name) === name && a.sha256 === row.sha256) && sealed.some((a) => key(a.name) === name);
    };
    const plain = rows.filter((r) => !r.sealed && r.name);
    this.plainLeft = plain.length;
    this.nameTaken = 0;
    this.changed();
    let done = 0;
    for (const row of plain) {
      if (moved()) return;
      // Taken by a file sealed in this run too.
      if (taken(row)) this.nameTaken++;
      else if (!this.unopened.has(row.id)) {
        try {
          let copy = sealed.find((a) => key(a.name) === key(row.name!) && a.sha256 === row.sha256);
          if (!copy) {
            copy = await this.sealedCopy(row, account, api, keys, moved);
            sealed.push(copy);
          }
          if (moved()) return;
          await api.deleteAttachment(row.id).catch((e) => {
            if (!(e instanceof ApiError && e.status === 404)) throw e;
          });
          if (moved()) return;
          this.drop(row.id);
          this.put(copy);
          this.plainLeft--;
        } catch (e) {
          if (moved()) return;
          console.warn("A file could not be encrypted; it stays as it is until the next try", e);
        }
      }
      this.sealProgress?.(++done, plain.length);
      this.changed();
    }
  }

  // A copy whose details do not open is deleted again, so a later run does
  // not leave another one beside it.
  private async sealedCopy(row: StoredAttachment, account: string, api: Api, keys: AttachmentKeys, moved: () => boolean): Promise<Attachment> {
    const switched = () => { if (moved()) throw new Error("the workspace changed"); };
    const plain = new Uint8Array(await (await api.attachmentBytes(row.id)).arrayBuffer());
    const sha256 = await digest(plain);
    if (sha256 !== row.sha256) throw new Error("the file's bytes do not match the server's record of them");
    const id = crypto.randomUUID();
    const raw = randomBytes(KEY_BYTES);
    const body = await encryptFile(raw, plain, aad(account, id));
    switched();
    const details = { name: row.name, content_type: row.content_type, key: encode(raw), sha256 };
    const sealed = await keys.seal(id, details);
    switched();
    // `replaces`: the server leaves the plain copy's bytes out of the quota
    // check, so a full workspace can still be encrypted.
    let made = await api.uploadAttachment(id, { ciphertext: sealed.ciphertext, key_version: String(sealed.key_version), replaces: row.id }, body, "application/octet-stream");
    switched();
    made = await withPreview(api, made, row.preview, { keys, details, body });
    switched();
    const [copy] = await this.opened([made], keys);
    switched();
    if (!copy || key(copy.name) !== key(row.name!)) {
      this.unopened.add(row.id);
      await api.deleteAttachment(made.id).catch(() => {});
      throw new Error("could not open the uploaded file's details");
    }
    return copy;
  }

  // A change from the feed.
  async apply(change: Change) {
    if (change.action === "deleted" || change.record == null) {
      this.drop(change.record_id);
    } else {
      const [a] = await this.opened([change.record as unknown as StoredAttachment]);
      if (a) this.put(a);
      else this.complete = false;
    }
    this.changed();
  }

  clear() {
    for (const id of [...this.byId.keys()]) this.drop(id);
    this.read[1](false);
    this.complete = true;
    this.plainLeft = 0;
    this.nameTaken = 0;
    this.unopened.clear();
    this.loading.clear();
    for (const u of this.uploads) {
      u.stop.abort();
      this.save(u, async () => { u.release?.(); });
    }
    this.uploads = [];
    this.turn = Promise.resolve();
    this.seen.clear();
    this.locked.clear();
    this.scannedAt = 0;
  }

  // The file's bytes as they were added.
  async bytes(attachment: Attachment): Promise<Uint8Array> {
    const blob = await this.host.api().attachmentBytes(attachment.id);
    const raw = new Uint8Array(await blob.arrayBuffer());
    if (!attachment.sealed) return raw;
    const account = this.host.account();
    if (!account || !attachment.key) throw new Error("no key for this file");
    return decryptFile(decode(attachment.key), raw, aad(account, attachment.id));
  }

  // Uploads `file` as a new version of `attachment`, under the same id and
  // name; the bytes it held become the earlier version `kept`. A sealed
  // file's new bytes get a key of their own, sealed for its id like the first.
  async replace(attachment: Attachment, file: Blob): Promise<{ attachment: Attachment; kept: string }> {
    const api = this.host.api();
    const keys = this.host.keys();
    const account = this.host.account();
    const version = crypto.randomUUID();
    const type = file.type || attachment.content_type || "application/octet-stream";
    const preview = await previewOf(file, attachment.name);
    let row: StoredAttachment;
    if (!attachment.sealed) {
      row = await api.replaceAttachment(attachment.id, version, {}, file, type);
      row = await withPreview(api, row, preview);
    } else {
      if (!account) throw new Error("No workspace is open.");
      const raw = randomBytes(KEY_BYTES);
      const plain = new Uint8Array(await file.arrayBuffer());
      const sha256 = await digest(plain);
      const body = await encryptFile(raw, plain, aad(account, attachment.id));
      const details = { name: attachment.name, content_type: type, key: encode(raw), sha256 };
      const sealed = await keys.seal(attachment.id, details);
      row = await api.replaceAttachment(attachment.id, version, { ciphertext: sealed.ciphertext, key_version: String(sealed.key_version) }, body, "application/octet-stream");
      row = await withPreview(api, row, preview, { keys, details, body });
    }
    const [made] = await this.opened([row], keys);
    if (!made) throw new Error("could not open the uploaded file's details");
    this.put(made);
    this.changed();
    return { attachment: made, kept: version };
  }

  // The file's earlier versions, newest first. A sealed version whose key
  // this device cannot open is left out.
  async versions(attachment: Attachment): Promise<AttachmentVersion[]> {
    const rows = await this.host.api().attachmentVersions(attachment.id);
    const sealed = rows.filter((r) => r.sealed);
    const keys = this.host.keys();
    // Sealed for the attachment's id, as its own details are.
    const data = sealed.length
      ? await keys.open(sealed.map((r) => ({ id: attachment.id, name: null, content_type: r.content_type, size: r.size, sha256: r.sha256, sealed: true, ciphertext: r.ciphertext!, key_version: r.key_version!, created_at: r.created_at }))).catch(() => sealed.map(() => null))
      : [];
    const open = new Map(sealed.map((r, i) => [r.id, data[i]]));
    const out: AttachmentVersion[] = [];
    for (const r of rows) {
      const base = { id: r.id, size: r.size, saved_at: r.saved_at, replaced_at: r.created_at, created_by: r.created_by };
      if (!r.sealed) { out.push({ ...base, content_type: r.content_type, sealed: false, sha256: r.sha256 }); continue; }
      const d = open.get(r.id);
      if (d && typeof d.key === "string") {
        out.push({ ...base, content_type: typeof d.content_type === "string" ? d.content_type : "application/octet-stream", sealed: true, key: d.key, ...(typeof d.sha256 === "string" ? { sha256: d.sha256 } : {}) });
      }
    }
    return out;
  }

  // An earlier version's bytes as they were added.
  async versionBytes(attachment: Attachment, version: AttachmentVersion): Promise<Uint8Array> {
    const blob = await this.host.api().attachmentVersionBytes(attachment.id, version.id);
    const raw = new Uint8Array(await blob.arrayBuffer());
    if (!version.sealed) return raw;
    const account = this.host.account();
    if (!account || !version.key) throw new Error("no key for this version");
    return decryptFile(decode(version.key), raw, aad(account, attachment.id));
  }

  // Makes `version` the file's bytes again. Answers the id of the version
  // the replaced bytes became, which restoring undoes this.
  async restore(attachment: Attachment, version: string): Promise<{ attachment: Attachment; kept: string }> {
    const kept = crypto.randomUUID();
    const row = await this.host.api().restoreAttachmentVersion(attachment.id, version, kept);
    const [made] = await this.opened([row]);
    if (!made) throw new Error("could not open the restored file's details");
    this.put(made);
    this.changed();
    return { attachment: made, kept };
  }

  get(id: string): Attachment | null { return this.byId.get(id) ?? null; }

  // For the Markdown renderer: the file `name` names, with its blob URL
  // once loaded. Asking starts the load; the store changes when it ends.
  lookup: AttachmentLookup = (name) => {
    const a = this.find(name);
    if (!a) return null;
    const url = this.urls.get(a.id);
    if (url == null && namesImage(a.name)) void this.url(a.name);
    return { name: a.name, url: url ?? null, size: a.size, type: a.content_type, preview: a.preview };
  };

  // A blob URL for the file, or null when there is no such file or it
  // cannot be read.
  url(name: string): Promise<string | null> {
    const a = this.find(name);
    if (!a) {
      // A file still going up, linked before the server has it.
      const upload = this.uploads.find((u) => u.error == null && key(u.name) === key(name));
      return upload ? upload.sent.then(() => (this.find(name) ? this.url(name) : null)) : Promise.resolve(null);
    }
    const known = this.urls.get(a.id);
    if (known) return Promise.resolve(known);
    let pending = this.loading.get(a.id);
    if (!pending) {
      pending = this.bytes(a).then((bytes) => {
        if (this.byId.get(a.id) !== a) return null;
        const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: a.content_type }));
        this.urls.set(a.id, url);
        this.changed();
        return url;
      }).catch(() => null).finally(() => this.loading.delete(a.id));
      this.loading.set(a.id, pending);
    }
    return pending;
  }

  // Saves the file to the person's downloads.
  async download(name: string) {
    const a = this.find(name);
    const url = a && (await this.url(a.name));
    if (!a || !url) return;
    const link = document.createElement("a");
    link.href = url;
    link.download = a.name;
    link.click();
  }

  private taken(name: string) {
    return this.find(name) != null || this.uploads.some((u) => key(u.name) === key(name));
  }

  // Puts the link to `file` into note `page` at once and uploads the file.
  // A refused upload stays in `uploads` with its reason, its link in place.
  // `inTurn`: it waits for the ones added before it the same way.
  add(file: File, edit: NoteEdit, page: string | null = null, { inTurn = false } = {}): Upload {
    const name = freeName(uploadName(file), (n) => this.taken(n));
    const upload = this.upload({ id: crypto.randomUUID(), file, name, type: file.type, size: file.size, added: Date.now(), inTurn, edit, page });
    this.uploads = [...this.uploads, upload];
    // Before the insert: the editor asks for the image as the link goes in,
    // and url() waits on `sent`.
    this.start(upload);
    edit.insert(embedMarkdown(name));
    return upload;
  }

  private upload(of: Pick<Upload, "id" | "file" | "name" | "type" | "size" | "added" | "inTurn" | "edit" | "page">): Upload {
    this.seen.add(of.id);
    return { ...of, kept: null, sealed: false, saving: Promise.resolve(), release: null, error: null, refused: false, unsentAt: null, tried: false, waiting: false, progress: createSignal(0), stop: new AbortController(), sent: Promise.resolve() };
  }

  // The uploads of this session, which `resume` leaves alone.
  private seen = new Set<string>();
  private scannedAt = 0;

  // Ids of the damaged copies on this device, which it can never open. No row
  // shows them. Kept over a workspace switch.
  readonly unreadable = new Set<string>();
  // The open workspace's that couldn't be opened yet, by id, and whether the
  // server confirmed that this device doesn't have the key. The message of the
  // error it answered with instead, if it did.
  readonly locked = new Map<string, boolean | string>();

  // The copies, as `place|id`, of files sent or discarded: these never upload
  // again. Stored before the delete, which can fail. `undeleted` are the ones
  // where it did, also when the list couldn't be stored.
  private undeleted = new Set<string>();
  private storedDropped(): string[] {
    try {
      const list = JSON.parse(this.host.read(DROPPED) || "[]");
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }
  dropped() { return new Set([...this.undeleted, ...this.storedDropped()]); }
  private setDropped(copy: string, dropped: boolean) {
    const before = this.storedDropped();
    if (before.includes(copy) === dropped) return;
    const list = dropped ? [...before, copy] : before.filter((c) => c !== copy);
    try {
      this.host.write(DROPPED, list.length ? JSON.stringify(list) : null);
    } catch (e) {
      console.warn("A discarded file could not be remembered", e);
    }
  }
  private async deleteCopy(place: string, id: string) {
    await forgetFile(place, id);
    this.undeleted.delete(`${place}|${id}`);
    this.setDropped(`${place}|${id}`, false);
  }

  // One write at a time for all uploads: each may read a whole file into memory.
  private saves = Promise.resolve();
  private save(upload: Upload, work: () => Promise<void>) {
    upload.saving = this.saves = this.saves.then(work).catch((e) => console.warn("A file not uploaded yet could not be written to this device", e));
  }

  // Writes the file to this device, sealed where notes are. One kept in plain
  // text is written again once notes are encrypted.
  private keep(upload: Upload) {
    if (upload.refused) return;
    const { id, stop: { signal } } = upload;
    const { host } = this;
    const place = host.place();
    if (place === undefined) return;
    if (place === null) {
      upload.kept = false;
      return;
    }
    const generation = host.generation();
    const keys = host.keys();
    const account = host.account()!;
    const gone = () => signal.aborted || host.generation() !== generation || !this.uploads.includes(upload);
    this.save(upload, async () => {
      const { kept } = upload;
      if ((kept && upload.sealed) || (!kept && !upload.file) || upload.refused || gone()) return;
      try {
        upload.release ??= await claimFile(id);
        const encrypted = await keys.encrypted();
        if (kept && !encrypted) return;
        const file = upload.file ?? await this.keptCopy(place, id, upload);
        const { name, type, size, added } = upload;
        let bytes: Blob | Uint8Array = file;
        let sealed = null;
        if (encrypted) {
          const raw = randomBytes(KEY_BYTES);
          bytes = await encryptFile(raw, new Uint8Array(await file.arrayBuffer()), aad(account, id));
          sealed = await keys.seal(id, { name, content_type: type, key: encode(raw) });
        }
        if (gone()) return;
        await keepFile(place, id, { added, page: upload.page, size, ...(sealed ?? { name, type }) }, bytes);
        Object.assign(upload, { kept: true, sealed: encrypted });
        if (!kept) keepStored();
      } catch (e) {
        if (gone()) return;
        console.warn("A file not uploaded yet could not be kept on this device", e);
        // A plain copy from before is still there.
        upload.kept = !!kept;
      }
      // The entry says so while the device doesn't have it.
      if (upload.kept !== kept && (kept === false || !upload.kept)) this.changed();
    });
  }

  // Deletes this device's copy. `undo`: `restart` may need the file again.
  private forget(upload: Upload, undo = false) {
    const { id } = upload;
    const place = this.host.place();
    if (place) this.setDropped(`${place}|${id}`, true);
    this.save(upload, async () => {
      try {
        if (!place) return;
        // Read whole, as the copy's Blob may not outlast it. If that fails, the
        // copy stays until the next start.
        if (undo && !upload.file) {
          try {
            const copy = await this.keptCopy(place, id, upload);
            upload.file = new File([await copy.arrayBuffer()], copy.name, { type: copy.type });
          } catch (e) {
            if (!(e instanceof CopyGone)) throw e;
          }
        }
        await this.deleteCopy(place, id);
      } catch (e) {
        this.undeleted.add(`${place}|${id}`);
        if (upload.id !== id) this.recover(upload, place!, id);
        throw e;
      } finally {
        upload.kept = null;
        upload.release?.();
        upload.release = null;
      }
    });
  }

  // An upload started again. While the copy under its old id `was` may be the
  // only one, closing the app doesn't lose it. If its bytes couldn't be read,
  // the next `resume` lists it.
  private recover(upload: Upload, place: string, was: string) {
    const copy = `${place}|${was}`;
    const failed = this.undeleted.has(copy);
    if (failed && !upload.file) {
      this.undeleted.delete(copy);
      this.seen.delete(was);
    }
    this.setDropped(copy, failed && !!upload.file);
  }

  // The name and type of a file kept on this device, and the key of its bytes
  // when they are sealed. Null when they are damaged; throws while this device
  // doesn't have the key.
  private async openKept(id: string, details: KeptDetails, keys: AttachmentKeys): Promise<{ name: string; type: string; key: string | null } | null> {
    if ("name" in details) return { name: details.name, type: details.type, key: null };
    const data = await keys.openKept(id, details.ciphertext, details.key_version);
    if (typeof data?.name !== "string" || typeof data.key !== "string") return null;
    return { name: data.name, type: typeof data.content_type === "string" ? data.content_type : "", key: data.key };
  }

  private async keptCopy(place: string, id: string, { name, type }: Pick<Upload, "name" | "type">): Promise<File> {
    const keys = this.host.keys();
    const account = this.host.account();
    const [details, bytes] = await keptWhole(place, id);
    if (!details || !bytes) throw new CopyGone();
    const opened = await this.openKept(id, details, keys);
    if (!opened) throw new Error("could not open the file kept on this device");
    const part = opened.key ? await decryptFile(decode(opened.key), bytes instanceof Blob ? new Uint8Array(await bytes.arrayBuffer()) : bytes, aad(account!, id)) : bytes;
    return new File([part as BlobPart], name, { type });
  }

  // Goes on with the uploads that this device kept when the app closed or the
  // workspace was left, oldest first. One that another window is sending, or
  // that this device can't open yet, stays for a later run.
  async resume() {
    const { host } = this;
    const place = host.place();
    if (place === undefined) return;
    for (const u of this.uploads) if (u.kept == null || (u.kept && !u.sealed)) this.keep(u);
    if (!place || Date.now() - this.scannedAt < RETRY_AFTER_MS) return;
    this.scannedAt = Date.now();
    const generation = host.generation();
    const left = () => host.generation() !== generation;
    const found: Upload[] = [];
    try {
      const dropped = this.dropped();
      const ids = (await keptIds(place)).filter((id) => !this.seen.has(id) && !dropped.has(`${place}|${id}`));
      void this.deleteDropped(place, dropped);
      if (!ids.length || left()) return;
      const keys = host.keys();
      for (const id of ids) {
        const release = await claimFile(id);
        if (!release) continue;
        let upload: Upload | null = null;
        try {
          // The server had it, but the app closed before the copy was deleted.
          if (this.byId.has(id)) {
            await forgetFile(place, id);
            continue;
          }
          // Read under the lock: another window may have sent it meanwhile.
          const details = await keptFile(place, id);
          const opened = details && (await this.openKept(id, details, keys));
          if (left()) return;
          this.locked.delete(id);
          this.unreadable.delete(id);
          if (!opened) {
            if (details) this.unreadable.add(id);
            continue;
          }
          const { name, type } = opened;
          const { size, added, page } = details;
          const made = upload = this.upload({ id, file: null, name, type, size, added, inTurn: true, page, edit: { insert: () => {}, replace: (markdown, next) => host.editMessage(made, markdown, next) } });
          Object.assign(upload, { release, tried: true, waiting: true, kept: true, sealed: opened.key != null });
          found.push(upload);
        } catch (e) {
          if (left()) return;
          // An ApiError: a newer key was asked for and the server didn't say.
          this.locked.set(id, e instanceof ApiError ? e.status !== 0 && e.message : keys.confirmed());
          console.warn("A file not uploaded yet could not be read", e);
        } finally {
          if (!upload) release();
        }
      }
      if (left()) return;
      found.sort((a, b) => a.added - b.added);
      // Not scanned again meanwhile, as this can wait for the notes to load.
      this.scannedAt = Infinity;
      const { later, gone } = await host.findNotes(found);
      if (left()) return;
      // The next sync looks for the notes still missing.
      this.scannedAt = later.length ? 0 : Date.now();
      const uploads = found.filter((u) => !later.includes(u));
      found.splice(0, found.length, ...later);
      this.uploads = [...uploads, ...this.uploads];
      this.stop(gone);
      for (const u of uploads) if (!gone.includes(u)) this.start(u);
      if (uploads.length) this.changed();
    } catch (e) {
      console.warn("The files not uploaded yet could not be read", e);
    } finally {
      for (const u of found) {
        this.seen.delete(u.id);
        u.release?.();
      }
    }
  }

  // Tries again to delete the copies dropped before this session of the
  // workspace. One that another window holds may still be needed for its Undo.
  private async deleteDropped(place: string, dropped: Set<string>) {
    for (const copy of dropped) {
      const id = copy.slice(copy.lastIndexOf("|") + 1);
      if (copy !== `${place}|${id}` || this.seen.has(id)) continue;
      const release = await claimFile(id);
      if (!release) continue;
      try {
        // An Undo meanwhile keeps it.
        if (this.dropped().has(copy)) await this.deleteCopy(place, id);
      } catch (e) {
        console.warn("The copy of a discarded file could not be deleted", e);
      } finally {
        release();
      }
    }
  }

  // A note created after its file was added: the upload is now its.
  place(upload: Upload, page: string) {
    const { id } = upload;
    const place = this.host.place();
    this.save(upload, async () => { if (place) await moveFile(place, id, page); });
    upload.page = page;
    this.uploads = [...this.uploads];
    this.changed();
  }

  // The upload of the file of that name, while it goes up or after it failed.
  uploading(name: string): Upload | null {
    return this.uploads.find((u) => key(u.name) === key(name)) ?? null;
  }

  retry(id: string) {
    const upload = this.uploads.find((u) => u.id === id);
    if (upload?.error == null) return;
    upload.error = null;
    upload.unsentAt = null;
    this.uploads = [...this.uploads];
    this.start(upload);
  }

  // Called after each sync, when the server can be reached.
  retryUnsent() {
    void this.resume();
    for (const u of this.uploads) if (u.unsentAt != null && Date.now() - u.unsentAt >= RETRY_AFTER_MS) this.retry(u.id);
  }

  // Gives up on an upload, also one on its way, and takes its link out of
  // the note.
  discard(id: string) {
    const upload = this.uploads.find((u) => u.id === id);
    if (!upload) return;
    this.relink(upload, embedMarkdown(upload.name), "");
    this.stop([upload]);
  }

  // Gives up on uploads whose links the caller takes out. Answers the ones
  // that were still in the list.
  stop(uploads: readonly Upload[]): Upload[] {
    const stopped = this.uploads.filter((u) => uploads.includes(u));
    this.uploads = this.uploads.filter((u) => !stopped.includes(u));
    for (const u of stopped) {
      // One on its way is deleted once its request has ended (send).
      if (u.tried && (u.waiting || u.error != null)) void this.host.api().deleteAttachment(u.id).catch(() => {});
      u.stop.abort();
      this.forget(u, true);
    }
    if (stopped.length) this.changed();
    return stopped;
  }

  // Starts an upload given up on again, for Undo. Answers its link, which the
  // caller puts back: its name may have been taken since.
  restart(upload: Upload): string {
    const name = freeName(upload.name, (n) => this.taken(n));
    const place = this.host.place();
    if (place) this.recover(upload, place, upload.id);
    // The server deletes what it has under the old id.
    Object.assign(upload, { id: crypto.randomUUID(), name, error: null, refused: false, unsentAt: null, tried: false, stop: new AbortController() });
    this.seen.add(upload.id);
    this.uploads = [...this.uploads, upload];
    this.start(upload);
    return embedMarkdown(name);
  }

  // The last upload added with `inTurn`.
  private turn = Promise.resolve();

  private start(upload: Upload) {
    const { signal } = upload.stop;
    this.keep(upload);
    if (!upload.inTurn) { upload.sent = this.send(upload, signal); return; }
    upload.waiting = true;
    upload.sent = this.turn.then(() => this.send(upload, signal));
    this.turn = upload.sent.catch(() => {});
  }

  // `signal` is this try's own: a restarted upload has a new one.
  private async send(upload: Upload, signal: AbortSignal) {
    // Stopped while it waited its turn.
    if (signal.aborted) return;
    const { id } = upload;
    upload.waiting = false;
    upload.tried = true;
    const [, progress] = upload.progress;
    progress(0);
    this.changed();
    const generation = this.host.generation();
    const api = this.host.api();
    try {
      const file = upload.file ?? await this.reopened(upload);
      const made = await this.store({ id, file, name: upload.name }, { progress, signal });
      this.put(made);
      this.uploads = this.uploads.filter((u) => u !== upload);
      this.forget(upload);
      // Another device took the name meanwhile.
      if (made.name !== upload.name) this.relink(upload, embedMarkdown(upload.name), embedMarkdown(made.name));
    } catch (e) {
      // The workspace was left; its note may link the file.
      if (this.host.generation() !== generation) return;
      if (signal.aborted) {
        // The server may have it already.
        await api.deleteAttachment(id).catch(() => {});
        return;
      }
      upload.error = uploadError(e);
      upload.unsentAt = unreachable(e) ? Date.now() : null;
      // A full workspace takes it again once files are deleted.
      upload.refused = tooLarge(e) || e instanceof CopyGone;
      if (upload.refused) this.forget(upload);
      this.uploads = [...this.uploads];
    }
    this.changed();
  }

  // Only for this try, so that the files still waiting don't fill the memory.
  async reopened(upload: Upload): Promise<File> {
    // `restart` can come before the copy it needs has been read.
    await upload.saving;
    if (upload.file) return upload.file;
    const place = this.host.place();
    // A sealed name is compared with the files of the workspace.
    if (!this.loaded) await this.load();
    if (!place) throw new CopyGone();
    return this.keptCopy(place, upload.id, upload);
  }

  // Uploads a file from the phone's capture box (android_capture.ts) and
  // answers its name. `id` is the phone's, so a file sent again after a lost
  // answer isn't added twice, and `read` runs only for one not here yet. Null
  // when it can never be added: `read` found nothing, or it is too large.
  async receive(id: string, read: () => Promise<File | null>): Promise<string | null> {
    const generation = this.host.generation();
    const switched = () => { if (this.host.generation() !== generation) throw new Error("the workspace changed"); };
    if (!this.loaded) await this.load();
    switched();
    const known = this.byId.get(id);
    if (known) return known.name;
    const file = await read();
    switched();
    if (!file) return null;
    try {
      const made = await this.store({ id, file, name: freeName(uploadName(file), (n) => this.taken(n)) });
      switched();
      this.put(made);
      this.changed();
      return made.name;
    } catch (e) {
      if (tooLarge(e)) return null;
      throw e;
    }
  }

  private async store(upload: { id: string; file: File; name: string }, watch?: UploadWatch): Promise<Attachment> {
    const { file, id } = upload;
    const api = this.host.api();
    const keys = this.host.keys();
    const account = this.host.account();
    const type = file.type || "application/octet-stream";
    const generation = this.host.generation();
    const going = <T,>(value: T) => {
      watch?.signal?.throwIfAborted();
      if (this.host.generation() !== generation) throw new Error("the workspace changed");
      return value;
    };
    const preview = going(await previewOf(file, file.name));
    if (!going(await keys.encrypted())) {
      const row = going(await api.uploadAttachment(id, { name: upload.name }, file, type, watch));
      return (await this.opened([going(await withPreview(api, row, preview))]))[0]!;
    }
    if (!account) throw new Error("No workspace is open.");
    // The server cannot see sealed names, so this device keeps them unique.
    const name = freeName(upload.name, (n) => { const a = this.find(n); return a != null && a.id !== id; });
    const raw = randomBytes(KEY_BYTES);
    const plain = new Uint8Array(going(await file.arrayBuffer()));
    const sha256 = going(await digest(plain));
    const body = going(await encryptFile(raw, plain, aad(account, id)));
    const details = { name, content_type: type, key: encode(raw), sha256 };
    const sealed = going(await keys.seal(id, details));
    const sent = going(await api.uploadAttachment(id, { ciphertext: sealed.ciphertext, key_version: String(sealed.key_version) }, body, "application/octet-stream", watch));
    const row = going(await withPreview(api, sent, preview, { keys, details, body }));
    // A retry after a lost answer gets the row the first try made, sealed
    // with that try's file key.
    const [made] = going(await this.opened([row], keys));
    if (!made) throw new Error("could not open the uploaded file's details");
    return made;
  }

  // The name an imported file has here already: its own, or the free one that
  // a clash gave it.
  private async nameHere(path: string, file: File) {
    const same: Attachment[] = [];
    freeName(cleanName(path.split("/").pop() || path), (name) => { const a = this.find(name); if (a) same.push(a); return !!a; });
    if (!same.length) return undefined;
    const sha256 = await digest(new Uint8Array(await file.arrayBuffer()));
    return same.find((a) => a.sha256 === sha256)?.name;
  }

  // As `importFiles` places them, for the files that are here already.
  async placedFiles(files: { name: string; file: File }[]) {
    const placed: Placed = new Map();
    for (const { name: path, file } of files) {
      const name = await this.nameHere(path, file);
      if (name) place(placed, path, name);
    }
    return placed;
  }

  // Adds files read from an imported vault under their own names. A file
  // whose name and bytes are already here is not sent again. `placed` maps
  // each file's vault path, as it is and in lower case, to its name in the
  // workspace.
  async importFiles(files: { name: string; file: File }[]) {
    const placed: Placed = new Map();
    const failed: { name: string; reason: string }[] = [];
    let added = 0;
    for (const { name: path, file } of files) {
      const name = cleanName(path.split("/").pop() || path);
      const here = await this.nameHere(path, file);
      if (here) {
        place(placed, path, here);
        continue;
      }
      try {
        const made = await this.store({ id: crypto.randomUUID(), file, name: freeName(name, (n) => this.find(n) != null) });
        this.put(made);
        added++;
        place(placed, path, made.name);
      } catch (e) {
        failed.push({ name, reason: uploadError(e) });
      }
    }
    this.changed();
    return { placed, added, failed };
  }
}

// A video or a sound goes up without one when it can't be made.
const previewOf = (file: Blob, name: string) => import("./media_preview").then((m) => m.mediaPreview(file, name)).catch(() => undefined);

// `row` with its preview. A server from before previews refuses it, and the
// file shows by name. `sealed`: the details sealed again with it inside, only
// while the server has the bytes that their key opens.
async function withPreview(api: Api, row: StoredAttachment, preview: MediaPreview | undefined, sealed?: { keys: AttachmentKeys; details: object; body: Uint8Array }) {
  if (!preview) return row;
  try {
    if (!sealed) return await api.previewAttachment(row.id, { sha256: row.sha256, ...preview });
    const sha256 = await digest(sealed.body);
    if (row.sha256 !== sha256) return row;
    const { ciphertext, key_version } = await sealed.keys.seal(row.id, { ...sealed.details, preview });
    return await api.previewAttachment(row.id, { sha256, ciphertext, key_version });
  } catch {
    return row;
  }
}

async function digest(bytes: Uint8Array) {
  const hash = new Uint8Array(await subtle().digest("SHA-256", new Uint8Array(bytes)));
  return [...hash].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// An imported vault's files: each path, as it is and in lower case, and the
// name the file has in the workspace.
export type Placed = Map<string, string>;

const vaultPath = (path: string) => path.replace(/^\/+/, "").trim().toLowerCase();
const place = (placed: Placed, path: string, name: string) => placed.set(vaultPath(path), name).set(path, name);
const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

// The file a link in the note at `notePath` goes to, as Obsidian finds it:
// a link with a folder names the file whose path ends with it; a bare name
// is the file of that name, the one in the note's own folder when there
// are several, else the one with the shortest path.
function resolveFile(title: string, notePath: string, placed: Placed): string | undefined {
  const link = vaultPath(title);
  const matches = [...placed.keys()].filter((p) => p === link || p.endsWith(`/${link}`));
  if (!matches.length) return undefined;
  const here = folderOf(vaultPath(notePath));
  const best = matches.find((p) => folderOf(p) === here) ?? matches.sort((a, b) => a.length - b.length || (a < b ? -1 : 1))[0];
  return placed.get(best);
}

// Points each wikilink to an imported file at the name it was given, when
// a clash renamed it, and writes `links` by that name. One whose file didn't
// go up, and links in code, are left as written.
export function renameLinks(body: string, notePath: string, placed: Placed, links: FileLink[] = []) {
  if (!placed.size) return body;
  const edits = links.flatMap(({ from, to, path, before, after }) => (placed.has(path) ? [{ from, to, text: before + placed.get(path) + after }] : []));
  for (const { title, titleFrom, titleTo } of noteWikilinks(body)) {
    const name = resolveFile(title, notePath, placed);
    if (name && name.toLowerCase() !== key(title)) edits.push({ from: titleFrom, to: titleTo, text: name });
  }
  let out = "";
  let at = 0;
  for (const { from, to, text } of edits.sort((a, b) => a.from - b.from)) {
    out += body.slice(at, from) + text;
    at = to;
  }
  return out + body.slice(at);
}

// The workspace's file storage as the server counts its limit, in units of
// 1024: "1.2 GB", "340 MB".
export function storageSize(bytes: number) {
  const MB = 1024 * 1024;
  const GB = 1024 * MB;
  if (bytes >= GB) return `${(bytes / GB).toFixed(1).replace(/\.0$/, "")} GB`;
  if (bytes >= MB) return `${Math.round(bytes / MB)} MB`;
  return `${Math.ceil(bytes / 1024)} KB`;
}

// The 413 for a workspace whose files would pass its limit, unlike the
// per-file one, names `used` and `limit`.
const workspaceFull = (e: unknown) => e instanceof ApiError && e.status === 413 && typeof e.data?.limit === "number";
const tooLarge = (e: unknown) => e instanceof ApiError && e.status === 413 && !workspaceFull(e);

const unreachable = (e: unknown) => (e instanceof ApiError && e.status === 0) || e instanceof TypeError;

// Beside files not uploaded yet, when closing the app loses one that this
// device couldn't keep.
export const inMemory = (uploads: readonly Upload[]) => (uploads.some((u) => u.kept === false && !u.refused) ? " · Keep the app open" : "");

// Without the server's address, which the person cannot act on. Shown after
// "Not uploaded: ".
export function uploadError(e: unknown): string {
  if (unreachable(e)) return "Can't reach the server. Try again when you're online.";
  if (workspaceFull(e)) return `the workspace's files are at their ${storageSize((e as ApiError).data.limit)} limit. Delete attachments to make room.`;
  return e instanceof Error ? e.message : String(e);
}
