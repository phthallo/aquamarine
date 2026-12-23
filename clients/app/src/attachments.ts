// Files added to notes: uploaded from the editors, found by `![[name]]`,
// shown from blob URLs (the attachment route needs the token header, which
// an <img src> cannot send).
//
// In a workspace whose notes are end-to-end encrypted, each file gets a
// random key. The bytes go up as the IV then AES-GCM ciphertext, bound to
// the workspace and the attachment id; the name, type and key are sealed
// under the pages key like a note. The server never sees the name.
import { ApiError, type Api } from "./api";
import { encode, decode, randomBytes } from "./collection_crypto";
import { namesImage, noteWikilinks } from "./markdown";
import type { Change, StoredAttachment } from "./types";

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
}

// An upload on its way, or one the server refused, kept with its reason
// until it is tried again or discarded.
export interface Upload {
  id: string;
  file: File;
  name: string;
  error: string | null;
  // The server will not take it (too large): trying again cannot help.
  refused: boolean;
  edit: NoteEdit;
  // The note it was added to, when it has an id.
  page: string | null;
  // Settles when the server has answered.
  sent: Promise<void>;
}

// How an upload changes the note it was added to: the link goes in at
// once, and is renamed or taken out later.
export interface NoteEdit {
  insert(markdown: string): void;
  replace(markdown: string, next: string): void;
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

// The name a file gets in the note. A pasted screenshot arrives as
// "image.png"; it gets a dated name, as Obsidian gives one.
export function uploadName(file: File, now = new Date()) {
  const name = file.name && !/^image\.\w+$/i.test(file.name) ? file.name : "";
  if (name) return cleanName(name);
  const ext = (file.type.split("/")[1] || "png").replace(/\W.*$/, "").replace("jpeg", "jpg");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `Pasted image ${stamp}.${ext}`;
}

// What goes into the note for a file: images are embedded.
export function embedMarkdown(name: string) {
  return namesImage(name) ? `![[${name}]]` : `[[${name}]]`;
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

  // The server's list has been read since the workspace opened.
  loaded = false;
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

  // Replaces a link in the note the upload went into: in its open editor,
  // else in the stored note.
  private relink(upload: Upload, markdown: string, next: string) {
    if (upload.page == null) return upload.edit.replace(markdown, next);
    const page = this.host.noteId(upload.page);
    const open = this.editors.get(page) ?? [...this.editors].find(([id]) => this.host.noteId(id) === page)?.[1];
    if (open) open.replace(markdown, next);
    else this.host.editNote(page, (body) => body.replace(markdown, next));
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
        if (row.name) out.push({ id: row.id, name: row.name, content_type: row.content_type, size: row.size, sealed: false, sha256: row.sha256 });
        continue;
      }
      const d = open.get(row.id);
      if (d && typeof d.name === "string" && typeof d.key === "string") {
        out.push({
          // Another device sealed the name; it becomes a path in the
          // workspace folder and in exports.
          id: row.id, name: cleanName(d.name), content_type: typeof d.content_type === "string" ? d.content_type : "application/octet-stream", size: row.size, sealed: true, key: d.key,
          ...(typeof d.sha256 === "string" ? { sha256: d.sha256 } : {})
        });
      }
    }
    return out;
  }

  // Replaces what this device knows with the server's list.
  async load() {
    const rows = await this.host.api().attachments();
    const list = await this.opened(rows);
    this.loaded = true;
    this.complete = list.length === rows.filter((r) => r.sealed || r.name).length;
    const same = list.length === this.byId.size && list.every((a) => {
      const known = this.byId.get(a.id);
      // A new version keeps the id and name but not the bytes.
      return known?.name === a.name && known.key === a.key && known.content_type === a.content_type && known.sha256 === a.sha256 && known.size === a.size;
    });
    this.plainLeft = this.host.keys().sealing() ? rows.filter((r) => !r.sealed && r.name).length : 0;
    // An earlier run on any device that stopped part way is finished here.
    if (this.plainLeft) void this.sealPlain().catch(() => {});
    if (same) return;
    const kept = new Set(list.map((a) => a.id));
    for (const id of [...this.byId.keys()]) if (!kept.has(id)) this.drop(id);
    for (const a of list) this.put(a);
    this.changed();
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
    const sealed = await keys.seal(id, { name: row.name, content_type: row.content_type, key: encode(raw), sha256 });
    switched();
    // `replaces`: the server leaves the plain copy's bytes out of the quota
    // check, so a full workspace can still be encrypted.
    const made = await api.uploadAttachment(id, { ciphertext: sealed.ciphertext, key_version: String(sealed.key_version), replaces: row.id }, body, "application/octet-stream");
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
    this.loaded = false;
    this.complete = true;
    this.plainLeft = 0;
    this.nameTaken = 0;
    this.unopened.clear();
    this.loading.clear();
    this.uploads = [];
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
    let row: StoredAttachment;
    if (!attachment.sealed) {
      row = await api.replaceAttachment(attachment.id, version, {}, file, type);
    } else {
      if (!account) throw new Error("No workspace is open.");
      const raw = randomBytes(KEY_BYTES);
      const plain = new Uint8Array(await file.arrayBuffer());
      const sha256 = await digest(plain);
      const body = await encryptFile(raw, plain, aad(account, attachment.id));
      const sealed = await keys.seal(attachment.id, { name: attachment.name, content_type: type, key: encode(raw), sha256 });
      row = await api.replaceAttachment(attachment.id, version, { ciphertext: sealed.ciphertext, key_version: String(sealed.key_version) }, body, "application/octet-stream");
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
  lookup = (name: string): { name: string; url: string | null; size: number } | null => {
    const a = this.find(name);
    if (!a) return null;
    const url = this.urls.get(a.id);
    if (url == null && namesImage(a.name)) void this.url(a.name);
    return { name: a.name, url: url ?? null, size: a.size };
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
  add(file: File, edit: NoteEdit, page: string | null = null): Upload {
    const name = freeName(uploadName(file), (n) => this.taken(n));
    const upload: Upload = { id: crypto.randomUUID(), file, name, error: null, refused: false, edit, page, sent: Promise.resolve() };
    this.uploads = [...this.uploads, upload];
    // Before the insert: the editor asks for the image as the link goes in,
    // and url() waits on `sent`.
    upload.sent = this.send(upload);
    edit.insert(embedMarkdown(name));
    return upload;
  }

  // A note created after its file was added: the upload is now its.
  place(upload: Upload, page: string) {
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
    this.uploads = [...this.uploads];
    upload.sent = this.send(upload);
  }

  // Gives up on a refused upload and takes its link out of the note.
  discard(id: string) {
    const upload = this.uploads.find((u) => u.id === id);
    this.uploads = this.uploads.filter((u) => u.id !== id);
    if (upload) this.relink(upload, embedMarkdown(upload.name), "");
    this.changed();
  }

  private async send(upload: Upload) {
    this.changed();
    const account = this.host.account();
    try {
      const made = await this.store(upload);
      // The workspace changed while it went up; its note is not open.
      if (this.host.account() !== account) return;
      this.put(made);
      this.uploads = this.uploads.filter((u) => u !== upload);
      // Another device took the name meanwhile.
      if (made.name !== upload.name) this.relink(upload, embedMarkdown(upload.name), embedMarkdown(made.name));
    } catch (e) {
      upload.error = uploadError(e);
      // A full workspace takes it again once files are deleted.
      upload.refused = tooLarge(e);
      this.uploads = [...this.uploads];
    }
    this.changed();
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

  private async store(upload: Pick<Upload, "id" | "file" | "name">): Promise<Attachment> {
    const { file, id } = upload;
    const api = this.host.api();
    const keys = this.host.keys();
    const account = this.host.account();
    const type = file.type || "application/octet-stream";
    if (!(await keys.encrypted())) {
      const row = await api.uploadAttachment(id, { name: upload.name }, file, type);
      return { id: row.id, name: row.name!, content_type: row.content_type, size: row.size, sealed: false, sha256: row.sha256 };
    }
    if (!account) throw new Error("No workspace is open.");
    // The server cannot see sealed names, so this device keeps them unique.
    const name = freeName(upload.name, (n) => { const a = this.find(n); return a != null && a.id !== id; });
    const raw = randomBytes(KEY_BYTES);
    const plain = new Uint8Array(await file.arrayBuffer());
    const sha256 = await digest(plain);
    const body = await encryptFile(raw, plain, aad(account, id));
    const sealed = await keys.seal(id, { name, content_type: type, key: encode(raw), sha256 });
    const row = await api.uploadAttachment(id, { ciphertext: sealed.ciphertext, key_version: String(sealed.key_version) }, body, "application/octet-stream");
    // A retry after a lost answer gets the row the first try made, sealed
    // with that try's file key.
    const [made] = await this.opened([row], keys);
    if (!made) throw new Error("could not open the uploaded file's details");
    return made;
  }

  // Adds files read from an imported vault under their own names. A file
  // whose name and bytes are already here is not sent again. `placed` maps
  // each file's vault path, lower case, to its name in the workspace.
  async importFiles(files: { name: string; file: File }[]) {
    const placed: Placed = new Map();
    const failed: { name: string; reason: string }[] = [];
    let added = 0;
    for (const { name: path, file } of files) {
      const name = cleanName(path.split("/").pop() || path);
      const existing = this.find(name);
      if (existing?.sha256 && existing.sha256 === (await digest(new Uint8Array(await file.arrayBuffer())))) {
        placed.set(vaultPath(path), existing.name);
        continue;
      }
      const upload: Upload = { id: crypto.randomUUID(), file, name: freeName(name, (n) => this.find(n) != null), error: null, refused: false, edit: { insert() {}, replace() {} }, page: null, sent: Promise.resolve() };
      try {
        const made = await this.store(upload);
        this.put(made);
        added++;
        placed.set(vaultPath(path), made.name);
      } catch (e) {
        failed.push({ name, reason: uploadError(e) });
      }
    }
    this.changed();
    return { placed, added, failed };
  }
}

async function digest(bytes: Uint8Array) {
  const hash = new Uint8Array(await subtle().digest("SHA-256", new Uint8Array(bytes)));
  return [...hash].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// An imported vault's files: each path, lower case, and the name the file
// has in the workspace.
export type Placed = Map<string, string>;

const vaultPath = (path: string) => path.replace(/^\/+/, "").trim().toLowerCase();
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
// a clash renamed it. Links in code are left as written.
export function renameLinks(body: string, notePath: string, placed: Placed) {
  if (!placed.size) return body;
  let out = "";
  let at = 0;
  for (const { title, titleFrom, titleTo } of noteWikilinks(body)) {
    const name = resolveFile(title, notePath, placed);
    if (!name || name.toLowerCase() === key(title)) continue;
    out += body.slice(at, titleFrom) + name;
    at = titleTo;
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

// Without the server's address, which the person cannot act on. Shown after
// "Not uploaded: ".
export function uploadError(e: unknown): string {
  if ((e instanceof ApiError && e.status === 0) || e instanceof TypeError) return "Can't reach the server. Try again when you're online.";
  if (workspaceFull(e)) return `the workspace's files are at their ${storageSize((e as ApiError).data.limit)} limit. Delete attachments to make room.`;
  return e instanceof Error ? e.message : String(e);
}
