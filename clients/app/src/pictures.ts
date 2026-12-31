// The pictures of a message to the AI. The message names them by id. When the
// model asks to see them, this device opens each file and makes the copy that
// is sent: smaller, and encoded again, so nothing of the file but its pixels
// goes along. The file itself is untouched.
import { ApiError } from "./api";
import { kindOf } from "./capture_kinds";
import { fileExtension, noteWikilinks } from "./markdown";
import type { Store } from "./store";
import { notesSealed, noteTextAllowed, personKey } from "./suggest_setting";
import type { AiRun } from "./types";

// `Opened` in aquamarine-core/src/pictures.rs, which has the words for each
// problem.
interface OpenedPicture { name?: string; type?: string; data?: string; problem?: "format" | "missing" | "locked" | "failed" }
type Files = Pick<Store, "attachments">;

const LONGEST = 1568;
// Under the limits of every provider, also once it is base64.
const MOST_BYTES = 3 * 1024 * 1024;

const isPicture = (type: string, name: string) => kindOf(type, name) === "photo" || /^tiff?$/.test(fileExtension(name) ?? "");

// The ids of the pictures that `words` link, in their order. `words` are the
// links the app wrote for the files sent with a message, never text of a note
// or text that was typed or pasted, which could name any file.
export async function pictureIds(store: Store, words: string): Promise<string[]> {
  const { attachments } = store;
  if (!attachments.loaded) await attachments.load();
  const ids = noteWikilinks(words).flatMap(({ title }) => {
    const upload = attachments.uploading(title);
    const file = upload ?? attachments.find(title);
    return file && isPicture(upload ? upload.type : attachments.find(title)!.content_type, file.name) ? [file.id] : [];
  });
  if (ids.length && await notesSealed(store)) keepAsked(store, ids);
  return [...new Set(ids)];
}

// Where notes are encrypted, the server can't open a file, so it must not get
// one by naming it: only pictures sent with a message from this device go, and
// only while the person agrees to the AI's host.
const ASKED_KEY = "aquamarine.asked-pictures";
const ASKED_MAX = 200;

function asked(store: Store): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(`${ASKED_KEY}.${personKey(store)}`) ?? "[]");
    return Array.isArray(kept) ? kept.filter((id) => typeof id === "string") : [];
  } catch { return []; }
}

function keepAsked(store: Store, ids: string[]) {
  try { localStorage.setItem(`${ASKED_KEY}.${personKey(store)}`, JSON.stringify([...new Set([...asked(store), ...ids])].slice(-ASKED_MAX))); } catch { /* storage unavailable */ }
}

const maySend = async (store: Store, id: string) => !(await notesSealed(store)) || (asked(store).includes(id) && await noteTextAllowed(store));

// What a picture without a background is drawn on: dark under light pixels,
// so that white text on nothing can still be read.
function backdrop(context: CanvasRenderingContext2D, width: number, height: number): string {
  const { data } = context.getImageData(0, 0, width, height);
  let light = 0, seen = 0;
  for (let i = 0; i < data.length; i += 16) {
    const alpha = data[i + 3]!;
    seen += alpha;
    light += alpha * (data[i]! * 0.3 + data[i + 1]! * 0.59 + data[i + 2]! * 0.11);
  }
  return seen && light / seen > 160 ? "#222" : "#fff";
}

// The copy of a picture, or null when this browser can't open it. An animated
// one gives its first frame. The browser turns it as its camera held it.
export async function copyOf(file: Blob, name: string): Promise<{ type: string; data: string } | null> {
  // An SVG is a document with text and links of its own, not a photo.
  if (/svg/i.test(file.type) || fileExtension(name) === "svg") return null;
  const url = URL.createObjectURL(file);
  const canvas = document.createElement("canvas");
  try {
    const image = new Image();
    image.src = url;
    try { await image.decode(); } catch { return null; }
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height) return null;
    const scale = Math.min(1, LONGEST / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    image.src = "";
    if (file.type !== "image/jpeg") {
      context.globalCompositeOperation = "destination-over";
      context.fillStyle = backdrop(context, canvas.width, canvas.height);
      context.fillRect(0, 0, canvas.width, canvas.height);
    }
    let copy: Blob | null = null;
    for (const quality of [0.9, 0.6]) {
      copy = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", quality));
      if (copy && copy.size <= MOST_BYTES) break;
    }
    if (!copy) return null;
    const bytes = copy;
    const data = await new Promise<string>((done, failed) => {
      const reader = new FileReader();
      reader.onload = () => done((reader.result as string).split(",")[1]!);
      reader.onerror = () => failed(reader.error ?? new Error("The picture couldn't be read."));
      reader.readAsDataURL(bytes);
    });
    return { type: "image/jpeg", data };
  } finally {
    URL.revokeObjectURL(url);
    // A phone's browser keeps a canvas's memory until it is made small.
    canvas.width = canvas.height = 0;
  }
}

// The picture with this id. It opens on this device, from the file still
// going up when this device has it.
async function openPicture(store: Files, id: string): Promise<OpenedPicture> {
  const { attachments } = store;
  const upload = attachments.uploads.find((u) => u.id === id);
  const known = () => attachments.get(id);
  try {
    if (!upload && !known()) await attachments.load();
    const file = known();
    if (!upload && !file) return { problem: attachments.complete ? "missing" : "locked" };
    const { name } = (upload ?? file)!;
    try {
      const blob = upload ? await attachments.reopened(upload) : new Blob([await attachments.bytes(file!) as BlobPart], { type: file!.content_type });
      return { name, ...(await copyOf(blob, name) ?? { problem: "format" as const }) };
    } catch {
      return { name, problem: "failed" };
    }
  } catch {
    return { problem: "failed" };
  }
}

// A sealed file's name stays on the device, as in every other request.
const named = async (store: Store, { name, ...rest }: OpenedPicture): Promise<OpenedPicture> => (name && !(await notesSealed(store)) ? { name, ...rest } : rest);

// One after another: a photo of 40 megapixels takes 160 MB while it is open.
export async function openPictures(store: Store, ids: string[]): Promise<OpenedPicture[]> {
  const opened: OpenedPicture[] = [];
  for (const id of ids) opened.push(await named(store, await openPicture(store, id)));
  return opened;
}

const sending = new Set<string>();

// Sends the pictures that `run` waits for, once, however often it is polled.
export async function sendPictures(store: Store, run: AiRun) {
  if (sending.has(run.id)) return;
  sending.add(run.id);
  const { api, generation } = store;
  try {
    for (const id of run.pictures_wanted ?? []) {
      if (!(await maySend(store, id))) continue;
      const picture = await named(store, await openPicture(store, id));
      if (store.stale(generation)) return;
      // 409: another device sent it first, or the run waits no more.
      await api.sendPicture(run.id, { id, ...picture }).catch((e) => { if (!(e instanceof ApiError && e.status === 409)) throw e; });
    }
    // The next poll may come before the server has taken the last one.
    await new Promise((done) => setTimeout(done, 5000));
  } finally {
    sending.delete(run.id);
  }
}
