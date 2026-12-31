// Links sent from a capture box, kept as items of the Saved extension
// (community/saved), which the app turns on with the first one. The server
// reads a page and keeps nothing; this device writes the text as a note in the
// "Saved" folder, so both are sealed where notes are.
import { ApiError, Superseded, type WebReading } from "./api";
import { TO_READ, underLock, undoAll } from "./capture";
import { CORE, keysFor, type StoredRecord } from "./collection_keys";
import type { ExtensionHost } from "./extensions/host";
import { ARRIVING_MS, hostFor, neverRunsSaved, whenHost } from "./extensions/hosts";
import { properties } from "./markdown";
import { errorText, notice } from "./notify";
import { SAVED, addressLine, editedLine, keyOf, mayRead, pathOf, recordLine, samePlace, sentOf, siteOf } from "./saved_address";
import { answerLinks, askLinks, linksAnswer, stopAskingLinks } from "./saved_consent";
import { SAVED_FOLDER, inSaved } from "./saved_folder";
import { durationSeconds, ruleFor, type RuleRecord } from "./saved_rules";
import type { Store } from "./store";
import { notesSealed } from "./suggest_setting";
import type { Page } from "./types";
import { dayOf } from "./zone";

export const ITEMS = "items";
const PAGE = 500;
// As the server cuts a note's title (web_read.rs TITLE_CHARS).
export const TITLE_MAX = 200;

// `picture`: the page's picture made small, as a JPEG `data:` URL.
type Reading = WebReading["save"] & { picture?: string | null };
// "not sent": an address the server is never asked to read. "permission": the
// person hasn't let the server open links, and the item stays `wanted`.
type Problem = "sign-in" | "not found" | "no text" | "not sent" | "permission" | "error";
export interface ItemData extends Record<string, unknown> {
  // Left out for a photo, video or other file, which `attachment` names.
  url?: string;
  attachment?: string;
  kind?: string;
  picture?: string;
  title: string;
  keys?: string[];
  site?: string;
  author?: string;
  published?: string;
  doi?: string;
  status?: "unread" | "read";
  archived?: boolean;
  saved_at?: string;
  note?: string;
  problem?: Problem;
  wanted?: boolean;
}
export type Changes = { [K in keyof ItemData]?: ItemData[K] | null };

// Where a link was sent from. `page`: the note the entry was written to, or
// null until it is. `day`: the day whose note it goes to. `repoint` puts `next` in place of the link's line, and answers
// false when the line was edited. `changed` hears of the place the link was
// filed in, or null once that was undone.
export interface LinkEntry {
  page: () => string | null;
  day?: string | null | undefined;
  repoint: (line: string, next: string) => Promise<boolean>;
  changed: (place: string | null) => void;
}
export interface Filing { undo: () => Promise<void> }

// An item this device is to read, kept until it has. Ids only, so in plain
// text. `fresh`: sent from a capture box and new to Saved, so the fixed rules
// apply. `note`: the id of the note for its text, so that a read tried again
// makes no second one. `stopped`: the item refused the text of that note, so it
// waits for "Try again". `sent`: no item yet, but a link from the launcher,
// which runs no extensions, for the main window to file; its address is sealed
// while notes are encrypted.
export interface Wait { item: string; page?: string | null; day?: string | null | undefined; fresh?: true; note?: string; stopped?: true; sent?: { at: number; url?: string; sealed?: { ciphertext: string; key_version: number } } }
// How long the main window waits for the launcher's entry to sync, so it can
// link the item there, before it files the link without.
const ENTRY_WAIT_MS = 10 * 60_000;

// One link sent in this session, until undone.
export interface Open {
  item: string;
  url: string;
  line: string;
  entry: Omit<LinkEntry, "day">;
  // The item as it was before the link was sent again; null when it was new.
  before: ItemData | null;
  changed: Set<string>;
  // The note made or brought back for it.
  note: string | null;
  moved: { extension: string; collection: string; id: string; made: boolean } | null;
}
const OPEN = new WeakMap<Store, Open[]>();
export const opens = (store: Store) => {
  const list = OPEN.get(store) ?? [];
  OPEN.set(store, list);
  return list;
};

// Changes to items, one at a time: two links of one page sent together would
// otherwise make two.
const ORDER = new WeakMap<Store, Promise<unknown>>();
export function inOrder<T>(store: Store, work: () => Promise<T>): Promise<T> {
  const { generation } = store;
  const next = () => {
    if (store.stale(generation)) throw new Superseded();
    return work();
  };
  const run = (ORDER.get(store) ?? Promise.resolve()).then(next, next);
  ORDER.set(store, run.catch(() => {}));
  return run;
}

// The host with Saved running, turned on first when `start`; null when the
// person turned it off, or it can't be installed now.
export async function savedHost(store: Store, start: boolean): Promise<ExtensionHost | null> {
  if (neverRunsSaved(store)) return null;
  const host = await new Promise<ExtensionHost>((done) => { whenHost(store, done); });
  for (let waited = 0; host.arriving(SAVED) && waited < ARRIVING_MS; waited += 250) await new Promise((done) => { setTimeout(done, 250); });
  if (host.running.has(SAVED)) return host;
  if (!start || host.turnedOff(SAVED)) return null;
  await host.ensureOfficial(SAVED).catch(() => {});
  return host.running.has(SAVED) ? host : null;
}

// Whether the collection can hold what a note does: it is encrypted where
// notes are. Asked before an address or a title goes to it, also in a filter.
export const sealedAsNotes = async (store: Store, extension: string, collection: string) => !(await notesSealed(store)) || keysFor(store).encrypted(extension, collection);

// Encrypts the items while notes are encrypted and they are not yet.
export async function sealIfNeeded(store: Store) {
  const keys = keysFor(store);
  await keys.ready();
  if (!keys.encrypted(CORE, "pages") || keys.encrypted(SAVED, ITEMS)) return;
  if (!keys.desktop) throw new Error("Encrypt Saved in the desktop app first, under Settings > Encryption.");
  await keys.moveToNewKey(SAVED, ITEMS);
  if (!keys.encrypted(SAVED, ITEMS)) throw new Error("Saved couldn't be encrypted.");
}
export const sealItems = (store: Store) => inOrder(store, () => sealIfNeeded(store));

export const dataOf = (row: StoredRecord) => row.data as unknown as ItemData;
export const change = (host: ExtensionHost, id: string, data: Changes) => host.updateRecord(SAVED, ITEMS, id, data);
const ownKeyOf = ({ url, attachment }: ItemData) => (url ? keyOf(url) : attachment ? `attachment:${attachment}` : null);
// What an item is known by. An Undo that parted it from the others took the
// keys they shared, which can include its own (saved_join.ts).
export function keysOf(data: ItemData): string[] {
  const own = ownKeyOf(data);
  return (data.keys ?? (own ? [own] : [])).filter((key) => key === own || (!!data.url && samePlace(own!, key)));
}
// Its own address, while the item goes by it.
export function ownKey(data: ItemData): string | null {
  const own = ownKeyOf(data);
  return own != null && keysOf(data).includes(own) ? own : null;
}

export async function savedItems(host: ExtensionHost): Promise<StoredRecord[]> {
  const rows: StoredRecord[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const part = await host.collectionRecords(SAVED, ITEMS, { limit: PAGE, offset });
    rows.push(...part);
    if (part.length < PAGE) return rows;
  }
}

const nullWhenAway = (e: unknown) => {
  if (e instanceof ApiError && e.unreachable) return null;
  throw e;
};
export const find = async (host: ExtensionHost, filter: Record<string, unknown>): Promise<StoredRecord | null> =>
  (await host.collectionRecords(SAVED, ITEMS, { filter, limit: 1 }))[0] ?? null;

// The item for an address, first the one saved under it.
async function findPage(host: ExtensionHost, url: string): Promise<StoredRecord | null> {
  const key = keyOf(url);
  const rows = (await host.collectionRecords(SAVED, ITEMS, { filter: { keys: [key] } })).filter((row) => keysOf(dataOf(row)).includes(key));
  return rows.find((row) => ownKey(dataOf(row)) === key) ?? rows[0] ?? null;
}

export const noteOf = (store: Store, id: unknown): Page | undefined => (typeof id === "string" ? store.pages.get(store.serverId(id)) : undefined);
// The note a waiting link's entry is in. The day finds one that was made only
// after the link was sent, or by the launcher.
const entryNote = (store: Store, { page, day }: Wait) => noteOf(store, page) ?? (day ? store.pageByTitle(day) : null);
// The server's answer to an earlier change is kept while a later one waits.
export function noteArchived(store: Store, note: Page): boolean {
  const queued = store.outbox.filter((e) => (e.kind === "page.archive" || e.kind === "page.restore") && e.id === note.id).at(-1);
  return queued ? queued.kind === "page.archive" : !!note.archived_at;
}
const flat = (text: string | null | undefined, max: number) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, max);
function samePage(address: unknown, url: string): boolean {
  try {
    return typeof address === "string" && keyOf(address) === keyOf(url);
  } catch {
    return false;
  }
}
const addressTitle = (url: string) => flat(siteOf(url) + pathOf(url), 300);
// The item's title, or null while it is only the address.
export const titled = ({ title, url }: Pick<ItemData, "title" | "url">) => (url && title === addressTitle(url) ? null : title);

// When the page was saved before, for the box; null when it wasn't, or this
// device can't tell. Never starts Saved.
export async function savedBefore(store: Store, url: string): Promise<string | null> {
  const host = hostFor(store);
  if (!host?.running.has(SAVED) || !(await sealedAsNotes(store, SAVED, ITEMS))) return null;
  const row = await findPage(host, url).catch(() => null);
  return row ? dataOf(row).saved_at ?? row.created_at : null;
}

export async function retitle(open: Open, next: string): Promise<boolean> {
  if (next === open.line) return true;
  if (!(await open.entry.repoint(open.line, next))) return false;
  open.line = next;
  return true;
}

// Links the address again before the record goes, under the person's own words
// where they changed them. It stops when a link to the record would be left.
async function backToAddress(store: Store, open: Open) {
  if (await retitle(open, addressLine(open.url))) return;
  const page = noteOf(store, open.entry.page());
  const body = page && (page.body ?? (await store.loadPage(page.id)).body);
  const edited = body && editedLine(body, open.line, open.url);
  if (!edited) return;
  if (!(await open.entry.repoint(edited.from, edited.to))) throw new Error("The entry was edited, so its link stays saved.");
}

// Files a link sent from a capture box in Saved, as one new item or the one
// the page already has. Null when Saved is off, so the entry keeps its link.
export async function saveLink(store: Store, url: string, entry: LinkEntry): Promise<Filing | null> {
  const { generation } = store;
  if (neverRunsSaved(store)) return leaveToFile(store, url, entry);
  const host = await savedHost(store, true);
  if (!host || store.stale(generation)) return null;
  const { open, wait } = await inOrder(store, async () => {
    let wait: Wait | null = null;
    await sealIfNeeded(store);
    const known = await findPage(host, url).catch(nullWhenAway);
    const saved_at = new Date().toISOString();
    const open: Open = { item: known?.id ?? crypto.randomUUID(), url, line: addressLine(url), entry, before: null, changed: new Set(), note: null, moved: null };
    if (known) {
      const before = { ...dataOf(known) };
      const note = noteOf(store, before.note);
      const wanted = !note && mayRead(url);
      const data: Changes = { status: "unread", archived: null, saved_at, ...(wanted && { wanted, problem: null }) };
      await change(host, known.id, data);
      Object.assign(open, { before, changed: new Set(Object.keys(data)) });
      if (note && noteArchived(store, note)) {
        open.note = note.id;
        await store.restorePage(note.id);
      }
      if (wanted) wait = { item: known.id, page: entry.page(), day: entry.day };
    } else {
      const wanted = mayRead(url) || !!ruleFor({ url });
      const data: ItemData = { url, keys: [keyOf(url)], title: addressTitle(url), site: siteOf(url).slice(0, 200), kind: "page", status: "unread", saved_at, ...(wanted ? { wanted } : { problem: "not sent" }) };
      if (!(await host.createRecord(SAVED, ITEMS, data, open.item))) throw new Error("Saved was turned off.");
      if (wanted) wait = { item: open.item, page: entry.page(), day: entry.day, fresh: true };
    }
    opens(store).push(open);
    await retitle(open, recordLine(url, `${SAVED}/${open.item}`, known && titled(dataOf(known))));
    return { open, wait };
  });
  entry.changed("Saved");
  if (wait) void toRead(store, wait);
  return { undo: () => undo(store, open) };
}

// Files the links of an entry written to another day's note, `pageId`, which
// has no line under it to say so.
export async function saveWritten(store: Store, urls: string[], pageId: string) {
  const { generation } = store;
  const places: (string | null)[] = [];
  const filings: Filing[] = [];
  for (const [i, url] of urls.entries()) {
    try {
      const filing = await saveLink(store, url, {
        page: () => pageId,
        repoint: (line, next) => store.captureChat.repoint(null, pageId, line, next),
        changed: (place) => { places[i] = place; }
      });
      if (filing) filings.push(filing);
    } catch (e) {
      if (!store.stale(generation)) notice({ kind: "failed", text: `Couldn't save the link: ${errorText(e)}` });
    }
  }
  if (!filings.length || store.stale(generation)) return;
  notice({ text: `Filed to ${[...new Set(places.filter(Boolean))].join(", ")}`, undo: { run: () => undoAll(filings) } });
}

export async function dropPicture(host: ExtensionHost, picture: string | null | undefined) {
  if (picture) await host.call(SAVED, "files.delete", [picture]).catch(() => {});
}

// The pictures of items that don't name theirs yet, so that a read tried again
// stores no second one. In memory only, as a handle holds the picture's key.
const UNNAMED = new Map<string, string>();
// Null when it can't be stored now: the item then has no picture.
export async function putPicture(host: ExtensionHost, item: string, dataUrl: string): Promise<string | null> {
  const picture = UNNAMED.get(item) ?? await host.call(SAVED, "files.put", [dataUrl]).then((handle) => handle as string, () => null);
  if (picture) UNNAMED.set(item, picture);
  return picture;
}
export async function finishRead(host: ExtensionHost, item: string, data: Changes) {
  await change(host, item, data);
  UNNAMED.delete(item);
}

export async function undo(store: Store, open: Open) {
  const host = await savedHost(store, false);
  if (!host) throw new Error("Turn on Saved in Settings to undo this.");
  await inOrder(store, async () => {
    const list = opens(store);
    if (!list.includes(open)) return;
    if (open.url) await backToAddress(store, open);
    // Another entry of this session has the same item. A later one's Undo then
    // puts back what was there before this one.
    const others = list.filter((o) => o !== open && o.item === open.item);
    const later = others.find((o) => list.indexOf(o) > list.indexOf(open));
    if (open.moved) {
      if (others[0]?.moved) others[0].moved.made ||= open.moved.made;
      else if (open.moved.made) await host.deleteRecord(open.moved.extension, open.moved.collection, open.moved.id);
    } else if (later) {
      Object.assign(later, { before: open.before, changed: new Set([...open.changed, ...later.changed]), note: open.note ?? later.note });
    } else if (open.before) {
      const { before } = open;
      const row = open.changed.has("picture") ? await host.record(SAVED, ITEMS, open.item) : null;
      await change(host, open.item, Object.fromEntries([...open.changed].map((key) => [key, before[key] ?? null])));
      if (open.note) await store.archivePage(open.note);
      const picture = row && dataOf(row).picture;
      if (picture && picture !== before.picture) await dropPicture(host, picture);
    } else {
      const row = await host.record(SAVED, ITEMS, open.item);
      const note = row && noteOf(store, dataOf(row).note);
      await host.deleteRecord(SAVED, ITEMS, open.item);
      if (note && !noteArchived(store, note)) await store.archivePage(note.id);
      if (row) await dropPicture(host, dataOf(row).picture);
    }
    list.splice(list.indexOf(open), 1);
    open.entry.changed(null);
  });
}

// Reading -------------------------------------------------------------------

const listed = async (store: Store, key: string): Promise<Wait[]> => JSON.parse(await store.readKept(key) ?? "[]");

// One change at a time here too: a page served over plain HTTP has no
// navigator.locks for underLock.
let changing: Promise<unknown> = Promise.resolve();
function changeList(store: Store, key: string, next: (list: Wait[]) => Wait[]): Promise<void> {
  const done = changing.then(() => underLock(key, async () => {
    const list = next(await listed(store, key));
    await store.writeKept(key, list.length ? JSON.stringify(list) : null);
  }));
  changing = done.catch(() => {});
  return done;
}

export async function toRead(store: Store, wait: Wait) {
  const key = store.keptKey(TO_READ);
  if (key == null) return;
  await changeList(store, key, (list) => {
    const { stopped: _, ...had } = list.find((w) => w.item === wait.item) ?? wait;
    return [...list.filter((w) => w.item !== wait.item), { ...had, ...wait }];
  });
  await readWaiting(store);
}

async function leaveToFile(store: Store, url: string, entry: LinkEntry): Promise<Filing | null> {
  const { generation } = store;
  const key = store.keptKey(TO_READ);
  if (key == null) return null;
  const item = crypto.randomUUID();
  const address = (await notesSealed(store)) ? { sealed: await keysFor(store).seal(CORE, "pages", item, { url }) } : { url };
  if (store.stale(generation)) return null;
  await changeList(store, key, (list) => [...list, { item, page: entry.page(), day: entry.day, sent: { at: Date.now(), ...address } }]);
  return { undo: () => changeList(store, key, (list) => list.filter((w) => w.item !== item)) };
}

async function addressOf(store: Store, { item, sent }: Wait): Promise<string> {
  if (!sent?.sealed) return sent!.url!;
  const keys = keysFor(store);
  await keys.ready();
  const at = new Date(sent.at).toISOString();
  const [row] = await keys.openAll([{ id: item, extension_id: CORE, collection: "pages", created_at: at, updated_at: at, ...sent.sealed }]);
  if (typeof row.data?.url !== "string") throw new Error("The link couldn't be opened.");
  return row.data.url;
}

// Files the links the launcher left here.
async function fileSent(store: Store, key: string) {
  const { generation } = store;
  for (const { item } of (await listed(store, key)).filter((w) => w.sent)) {
    await underLock(`${key}|reading`, async () => {
      // Undone, or filed by another window meanwhile.
      const wait = (await listed(store, key)).find((w) => w.item === item);
      if (!wait || store.stale(generation)) return;
      const url = await addressOf(store, wait);
      const page = entryNote(store, wait);
      const body = page && (page.body ?? (await store.loadPage(page.id)).body);
      if (!body?.includes(addressLine(url)) && Date.now() - wait.sent!.at < ENTRY_WAIT_MS) return;
      if (store.stale(generation)) return;
      await changeList(store, key, (list) => list.filter((w) => w.item !== item));
      await saveWritten(store, [url], page?.id ?? "");
    }).catch(() => {});
  }
}

const READING = new WeakMap<Store, Promise<void>>();

// Reads the pages this device still has to, one at a time.
export function readWaiting(store: Store): Promise<void> {
  const next = (READING.get(store) ?? Promise.resolve()).then(() => readAll(store)).catch(() => {});
  READING.set(store, next);
  return next;
}

async function readAll(store: Store) {
  const { generation } = store;
  const key = store.keptKey(TO_READ);
  if (key == null || neverRunsSaved(store) || !(await listed(store, key)).length) return;
  await fileSent(store, key);
  const host = await savedHost(store, false);
  if (!host) return;
  // Those that wait for the person.
  const held = new Set<string>();
  let asks = false;
  // Another window reads the same list.
  const readNext = () => underLock(`${key}|reading`, async () => {
    const wait = (await listed(store, key)).find((w) => !w.sent && !held.has(w.item));
    if (!wait || store.stale(generation)) return false;
    try {
      const outcome = await readItem(store, host, wait);
      if (outcome !== "done") {
        asks ||= outcome === "permission";
        held.add(wait.item);
        return true;
      }
    } catch (e) {
      // Tried again after the next sync that reaches the server.
      if (e instanceof Superseded || (e instanceof ApiError && (e.unreachable || e.status === 429))) return false;
      held.add(wait.item);
      await changeList(store, key, (list) => list.flatMap((w) => (w.item !== wait.item ? [w] : w.note ? [{ ...w, stopped: true as const }] : [])));
      return true;
    }
    await changeList(store, key, (list) => list.filter((w) => w.item !== wait.item));
    return true;
  });
  while (await readNext());
  // Every link that waited for the permission is undone or deleted.
  if (!asks) stopAskingLinks(store);
}

// Where notes are encrypted, the server reads a page only once the person has
// let it open links. Elsewhere it does unless they turned that off.
const serverMayRead = async (store: Store) => {
  const answer = linksAnswer(store);
  return answer === "allowed" || (answer !== "declined" && !(await notesSealed(store)));
};

// Keeps the person's answer, and reads the pages that waited for a yes.
export function answerForLinks(store: Store, allowed: boolean) {
  answerLinks(store, allowed ? "allowed" : "declined");
  if (allowed) void readWaiting(store);
}

// Asks when the person wants one page read, whatever they answered before.
async function askToRead(store: Store, url: string | undefined) {
  const { generation } = store;
  if (!url || !mayRead(url) || await serverMayRead(store)) return;
  const { confirm } = await import("./screens/confirm");
  const allowed = await confirm("Let the server open links you save?", {
    body: "It sees each address, the page's text and its picture, and keeps none of them.", action: "Allow", cancel: "Not now"
  });
  // Another person may have signed in while the question was open.
  if (store.stale(generation)) throw new Superseded();
  answerForLinks(store, allowed);
}

const SIGN_IN = /(^|[/.])(log-?in|sign-?in|sso)([/.?]|$)/i;
export const askedToSignIn = (url: string, answered: string) => {
  const at = (address: string) => { const u = new URL(address); return SIGN_IN.test(u.hostname + u.pathname); };
  return at(answered) && !at(url);
};

// The server's words for a page that answered with an error name its status
// (web_fetch.rs).
function problemOf(e: unknown): Problem {
  const status = /answered an error \((\d{3})/.exec((e as Error).message)?.[1];
  return status === "404" || status === "410" ? "not found" : status === "401" || status === "402" ? "sign-in" : "error";
}

// "permission" and "stopped": the item goes on waiting for the person to allow
// the reading, or to try again.
async function readItem(store: Store, host: ExtensionHost, wait: Wait): Promise<"done" | "permission" | "stopped"> {
  const { generation } = store;
  const row = await host.record(SAVED, ITEMS, wait.item);
  if (!row) {
    // Undone after its text was kept but before the item could name the note.
    const note = noteOf(store, wait.note);
    if (note && !noteArchived(store, note)) await store.archivePage(note.id);
    await dropPicture(host, UNNAMED.get(wait.item));
    UNNAMED.delete(wait.item);
    return "done";
  }
  if (!dataOf(row).wanted) return "done";
  if (wait.stopped) return "stopped";
  // Its title and author are as private as the note.
  if (!(await sealedAsNotes(store, SAVED, ITEMS))) await sealItems(store);
  const { url } = dataOf(row);
  if (!url) {
    await (await import("./saved_files")).keepFile(store, host, wait);
    return "done";
  }
  let read: Reading | null = null;
  let problem: Problem | null = null;
  const allowed = mayRead(url) && await serverMayRead(store);
  // The answer may be another person's who signed in meanwhile.
  if (store.stale(generation)) throw new Superseded();
  if (!mayRead(url)) problem = "not sent";
  else if (!allowed) problem = "permission";
  else {
    try {
      read = await store.api.post<Reading>("/web/read", { url: sentOf(url), as: "save", picture: true });
      if (askedToSignIn(url, read.url)) [read, problem] = [null, "sign-in"];
      else if (!read.markdown.trim()) problem = "no text";
    } catch (e) {
      if (!(e instanceof ApiError) || e.unreachable || e.status === 429) throw e;
      problem = problemOf(e);
    }
    if (store.stale(generation)) throw new Superseded();
  }
  const done = await inOrder(store, () => keepReading(store, host, wait, read, problem));
  if (done) return "done";
  askLinks(store);
  return "permission";
}

async function keepReading(store: Store, host: ExtensionHost, wait: Wait, read: Reading | null, problem: Problem | null): Promise<boolean> {
  const { generation } = store;
  // Undone, deleted or read elsewhere meanwhile.
  const row = await host.record(SAVED, ITEMS, wait.item);
  if (!row || !dataOf(row).wanted) return true;
  const was = dataOf(row);
  const url = was.url!;
  if (noteOf(store, was.note)) {
    await change(host, row.id, { wanted: null, problem: null });
    return true;
  }
  const mine = opens(store).filter((o) => o.item === row.id);
  // The entry of a link sent before the app closed.
  const page = entryNote(store, wait)?.id;
  if (!mine.length && page) {
    mine.push({
      item: row.id, url, line: recordLine(url, `${SAVED}/${row.id}`), before: null, changed: new Set(), note: null, moved: null,
      entry: { page: () => page, repoint: (line, next) => store.captureChat.repoint(null, page, line, next), changed: () => {} }
    });
  }
  const rule = wait.fresh ? ruleFor({ url, title: read?.title, schema_type: read?.schema_type, schema: read?.schema }) : null;
  if (rule && await moveOn(store, host, rule, row.id, url, mine)) return true;
  if (problem === "permission") {
    if (was.problem !== problem) await change(host, row.id, { problem });
    return false;
  }

  const title = (was.title === addressTitle(url) && flat(read?.title, TITLE_MAX)) || was.title;
  const picture = read?.picture && !was.picture ? await putPicture(host, row.id, read.picture) : null;
  const data: Changes = { wanted: null, problem, title, ...(read && factsOf(read, url)), ...(picture && { picture }) };
  if (read && !problem) data.note = await savedNote(store, wait, title, textOf(store, url, read.markdown));
  await finishRead(host, row.id, data);
  for (const [i, open] of mine.entries()) {
    // The first entry's Undo takes the reading back, the others' leave it.
    if (i > 0) Object.assign(open.before ?? {}, data);
    else {
      for (const key of Object.keys(data)) open.changed.add(key);
      if (data.note) open.note = data.note;
    }
    await retitle(open, recordLine(url, `${SAVED}/${row.id}`, titled({ url, title })));
  }
  return true;
}

function kindOf(read: Reading) {
  const type = `${read.type ?? ""} ${read.schema_type ?? ""}`;
  return /\bvideo|VideoObject|Movie|Clip/.test(type) ? "video" : /\bmusic|Audio|Podcast|MusicRecording/.test(type) ? "sound" : /\bphoto|ImageObject|Photograph/.test(type) ? "photo" : "page";
}

function factsOf(read: Reading, url: string): Changes {
  // Another site's address is no proof of the same page.
  const ownSite = (address: string | null) => {
    try {
      return !!address && address.length <= 2000 && /^https?:/.test(address) && siteOf(address) === siteOf(url);
    } catch {
      return false;
    }
  };
  const canonical = ownSite(read.canonical) ? read.canonical! : null;
  const kind = kindOf(read);
  const length = kind === "video" || kind === "sound" ? durationSeconds((read.schema as { duration?: unknown } | null)?.duration) : null;
  return {
    site: flat(read.site_name, TITLE_MAX) || siteOf(url).slice(0, 200),
    author: flat(read.author, 200) || null,
    published: /^\d{4}-\d{2}-\d{2}/.test(read.published ?? "") ? read.published!.slice(0, 40) : null,
    doi: /^10\.\d{4,9}\/\S+$/.test(read.doi ?? "") ? read.doi!.slice(0, 200) : null,
    kind,
    length,
    canonical,
    keys: keysOf({ url, title: "", keys: [...new Set([url, ...(ownSite(read.url) ? [read.url] : []), ...(canonical ? [canonical] : [])].map(keyOf))] })
  };
}

// The page's text as the body of its note. The server knows a copy of a web page
// by these properties (web_read.rs clip_body).
function textOf(store: Store, url: string, markdown: string): string {
  const source = url.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const clipped = dayOf(new Date(), store.pref("timezone") || undefined);
  return `---\nsource: "${source}"\nclipped: ${clipped}\nuntrusted: true\n---\n\n${markdown}\n`;
}

// The note of a waiting item, made in "Saved" unless an earlier try made it.
// Answers with its id.
export async function savedNote(store: Store, wait: Wait, title: string, body: string): Promise<string> {
  const { generation } = store;
  const id = wait.note ?? crypto.randomUUID();
  if (!wait.note) await changeList(store, store.keptKey(TO_READ)!, (list) => list.map((w) => (w.item === wait.item ? { ...w, note: id } : w)));
  if (store.stale(generation)) throw new Superseded();
  const made = noteOf(store, id);
  if (made) return made.id;
  const folder = store.topFolder(SAVED_FOLDER) ?? store.createPage(SAVED_FOLDER, "", null, "folder", crypto.randomUUID());
  return store.createPage(title.slice(0, TITLE_MAX), body, folder.id, "page", id).id;
}

// Files the link as a record of another extension in place of the saved item.
// False when that extension is off, its records would not be sealed where
// notes are, a record with the same name has another address, or the entry was
// edited and can't name the record.
async function moveOn(store: Store, host: ExtensionHost, rule: RuleRecord, item: string, url: string, mine: Open[]): Promise<boolean> {
  const { extension, collection, data, same, address } = rule;
  const place = host.running.get(extension)?.manifest.name;
  if (!place || !mine.length || !(await sealedAsNotes(store, extension, collection))) return false;
  try {
    const rows = await host.collectionRecords(extension, collection, { filter: same });
    const known = rows.find((row) => samePage(row.data?.[address], url));
    // The record wouldn't keep this address.
    if (rows.length && !known) return false;
    const id = known?.id ?? await host.createRecord(extension, collection, data);
    if (!id) return false;
    const line = recordLine(url, `${extension}/${id}`, String(data.name));
    const moved: Open[] = [];
    for (const open of mine) if (await retitle(open, line)) moved.push(open);
    if (!moved.length) {
      if (!known) await host.deleteRecord(extension, collection, id);
      return false;
    }
    moved.forEach((open, i) => { open.moved = { extension, collection, id, made: !known && i === 0 }; });
    await host.deleteRecord(SAVED, ITEMS, item);
    for (const open of moved) open.entry.changed(place);
    return true;
  } catch (e) {
    if (e instanceof Superseded || (e instanceof ApiError && e.unreachable)) throw e;
    return false;
  }
}

// Items and their notes ------------------------------------------------------

// After the extension wrote an item: its note follows, and a page asked for
// there is read. `before`: a deleted item.
export async function itemWritten(store: Store, method: string, id: string, data: unknown, before?: Record<string, unknown>) {
  const changes = (data ?? {}) as Changes;
  await inOrder(store, async () => {
    if (method === "records.delete") {
      const note = noteOf(store, before?.note);
      if (note && !noteArchived(store, note)) await store.archivePage(note.id);
      return;
    }
    if (!("archived" in changes || "title" in changes || (method === "records.create" && changes.note))) return;
    const row = await hostFor(store)?.record(SAVED, ITEMS, id);
    const item = row && dataOf(row);
    const note = item && noteOf(store, item.note);
    if (!item || !note) return;
    if (!!item.archived !== noteArchived(store, note)) await (item.archived ? store.archivePage(note.id) : store.restorePage(note.id));
    if ("title" in changes && item.title !== note.title) await store.updatePage(note.id, { title: item.title });
  });
  if (!changes.wanted) return;
  const row = await hostFor(store)?.record(SAVED, ITEMS, id);
  // A deleted item that Undo brings back still waits for the permission, and
  // nobody asked for it to be read now.
  if (row && dataOf(row).problem !== "permission") await askToRead(store, dataOf(row).url);
  await toRead(store, { item: id });
}

// After a note in Saved was renamed, archived, restored, moved or deleted on
// this device: its item follows.
export async function noteChanged(store: Store, pageId: string) {
  const host = hostFor(store);
  if (!host?.running.has(SAVED)) return;
  await inOrder(store, async () => {
    const page = noteOf(store, pageId);
    const kept = !!page && inSaved(store, page);
    const row = await find(host, { note: pageId });
    const sealed = await sealedAsNotes(store, SAVED, ITEMS);
    if (!row) {
      if (!kept || !sealed || noteArchived(store, page)) return;
      const source = properties(page.body ?? (await store.loadPage(page.id)).body ?? "").source?.replace(/^"|"$/g, "") ?? "";
      const again = /^https?:\/\//.test(source) ? await findPage(host, source) : null;
      if (again && !noteOf(store, dataOf(again).note)) await change(host, again.id, { note: page.id, problem: null });
      return;
    }
    if (!kept) return change(host, row.id, { note: null });
    const item = dataOf(row);
    const title = page.title.trim().slice(0, 300) || item.title;
    const archived = noteArchived(store, page);
    const data: Changes = {
      ...(sealed && title !== item.title && { title }),
      ...(archived !== !!item.archived && { archived: archived || null })
    };
    if (Object.keys(data).length) await change(host, row.id, data);
  });
}

// The item whose text is note `pageId`, for the note's toolbar.
export async function itemOf(store: Store, pageId: string): Promise<{ id: string; data: ItemData } | null> {
  const host = hostFor(store);
  if (!host?.running.has(SAVED)) return null;
  const row = await find(host, { note: pageId }).catch(nullWhenAway);
  return row && { id: row.id, data: dataOf(row) };
}

export const markRead = (store: Store, id: string, read: boolean) => inOrder(store, async () => {
  const host = hostFor(store);
  if (host) await change(host, id, { status: read ? "read" : "unread" });
});
