// Highlights in PDFs, kept as records of the Highlights extension's
// `highlights` collection (community/highlights), which the app turns on by
// itself with the first one. Every read and write goes through the
// extension host, so an end-to-end encrypted collection is opened and
// sealed on this device. While notes are encrypted the collection is
// encrypted before the first highlight is written, and a highlight is
// never sent when that fails: its passage is text of a sealed file.
import { CORE, keysFor, type StoredRecord } from "../collection_keys";
import { ARRIVING_MS, hostFor } from "../extensions/hosts";
import type { ExtensionHost } from "../extensions/host";
import type { Store } from "../store";
import type { TextAnchor } from "./anchor";

export const EXTENSION = "highlights";
export const HIGHLIGHTS = "highlights";

// [x, y, width, height] as fractions of the page.
export type Rect = [number, number, number, number];

export interface HighlightData extends TextAnchor {
  file: string;
  page: number;
  rects: Rect[];
  color?: string;
  note?: string;
}

export interface Highlight extends HighlightData { id: string }

export const MAX_RECTS = 200;
const MAX_QUOTE = 4000;
const LIST_LIMIT = 500;
const COLLECTION_LIMIT = 5000;

const round = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 10000) / 10000;

// The data as the collection's schema takes it.
export function highlightData(h: HighlightData): HighlightData {
  return {
    file: h.file,
    page: h.page,
    quote: h.quote.slice(0, MAX_QUOTE),
    prefix: h.prefix.slice(-64),
    suffix: h.suffix.slice(0, 64),
    rects: h.rects.slice(0, MAX_RECTS).map((r) => r.map(round) as Rect),
    ...(h.color ? { color: h.color } : {}),
    ...(h.note ? { note: h.note.slice(0, MAX_QUOTE) } : {})
  };
}

function read(id: string, data: unknown): Highlight | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (typeof d.file !== "string" || typeof d.page !== "number" || typeof d.quote !== "string" || !Array.isArray(d.rects)) return null;
  const rects = d.rects.filter((r): r is Rect => Array.isArray(r) && r.length === 4 && r.every((n) => typeof n === "number" && Number.isFinite(n)));
  return {
    id, file: d.file, page: d.page, quote: d.quote, rects,
    prefix: typeof d.prefix === "string" ? d.prefix : "",
    suffix: typeof d.suffix === "string" ? d.suffix : "",
    ...(typeof d.color === "string" ? { color: d.color } : {}),
    ...(typeof d.note === "string" ? { note: d.note } : {})
  };
}

export class HighlightError extends Error {}

// The host with the extension running. It is turned on first when `start`, and
// for a read once the workspace has highlights: the person may have turned it
// off, or signed its token out, back when it was listed in Settings.
async function running(store: Store, start: boolean): Promise<ExtensionHost | null> {
  const host = hostFor(store);
  if (!host || host.running.has(EXTENSION)) return host;
  for (let waited = 0; host.arriving(EXTENSION) && waited < ARRIVING_MS; waited += 250) await new Promise((done) => { setTimeout(done, 250); });
  if (host.running.has(EXTENSION)) return host;
  if (!start) {
    const keys = keysFor(store);
    await keys.ready();
    if (!keys.registered(EXTENSION)) return null;
  }
  if (host.canReconnect(EXTENSION)) await host.reconnect(EXTENSION);
  else await host.ensureOfficial(EXTENSION);
  if (!host.running.has(EXTENSION)) throw new HighlightError("Highlights couldn't be turned on. Check your connection and try again.");
  return host;
}

// `work` with the extension, once more when its token was signed out since:
// the refused call stops it, and running() then reconnects it.
async function using<T>(store: Store, start: boolean, work: (host: ExtensionHost) => Promise<T>): Promise<T | null> {
  const host = await running(store, start);
  if (!host) return null;
  try {
    return await work(host);
  } catch (e) {
    if (host.running.has(EXTENSION)) throw e;
    return work((await running(store, true))!);
  }
}

// Encrypts the collection while notes are encrypted and it is not yet.
async function sealIfNeeded(store: Store) {
  const keys = keysFor(store);
  await keys.ready();
  if (!keys.encrypted(CORE, "pages") || keys.encrypted(EXTENSION, HIGHLIGHTS)) return;
  await keys.moveToNewKey(EXTENSION, HIGHLIGHTS);
  if (!keys.encrypted(EXTENSION, HIGHLIGHTS)) throw new HighlightError("Highlights couldn't be encrypted, so this one wasn't saved.");
}

export async function listHighlights(store: Store, file: string): Promise<Highlight[]> {
  const rows = await using(store, false, (host) => host.collectionRecords(EXTENSION, HIGHLIGHTS, { filter: { file }, limit: LIST_LIMIT })) ?? [];
  return rows.map((r) => read(r.id, r.data)).filter((h): h is Highlight => h != null && h.file === file);
}

export interface ListedHighlight extends Highlight { tags: string[]; at: string }

// Every highlight of the workspace. Only an owner or admin can turn the
// extension on, so for others a workspace that never had it has none.
export async function allHighlights(store: Store): Promise<ListedHighlight[]> {
  const rows = await using(store, store.manager, async (host) => {
    // An encrypted collection is read whole for each page asked for.
    const size = keysFor(store).encrypted(EXTENSION, HIGHLIGHTS) ? COLLECTION_LIMIT : LIST_LIMIT;
    const out: StoredRecord[] = [];
    for (;;) {
      const page = await host.collectionRecords(EXTENSION, HIGHLIGHTS, { limit: size, offset: out.length });
      out.push(...page);
      if (page.length < size) return out;
    }
  }) ?? [];
  return rows.flatMap((r) => {
    const h = read(r.id, r.data);
    return h ? [{ ...h, tags: r.tags ?? [], at: r.created_at }] : [];
  });
}

async function save(store: Store, clean: HighlightData, id?: string, tags?: string[]): Promise<string> {
  const made = await using(store, true, async (host) => {
    await sealIfNeeded(store);
    return host.createRecord(EXTENSION, HIGHLIGHTS, clean as unknown as Record<string, unknown>, id, tags);
  });
  if (!made) throw new HighlightError("Highlights couldn't be turned on. Check your connection and try again.");
  return made;
}

export async function addHighlight(store: Store, data: HighlightData): Promise<Highlight> {
  const clean = highlightData(data);
  return { id: await save(store, clean), ...clean };
}

export async function removeHighlight(store: Store, id: string) {
  await using(store, false, (host) => host.deleteRecord(EXTENSION, HIGHLIGHTS, id));
}

// Puts a removed highlight back under its own id.
export async function restoreHighlight(store: Store, h: ListedHighlight) {
  await save(store, highlightData(h), h.id, h.tags);
}
