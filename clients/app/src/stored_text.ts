// Text kept in this device's local storage that may hold words from notes
// and can't be in memory only (note_words.ts), as closing the window would
// lose it: extension settings and reply drafts. Where notes are encrypted it
// is sealed to this device's own key, which also opens it for a workspace
// that isn't open and with no network.
import { deviceKeys, openFromDevice, sealToDevice, type HeldForm } from "./device_key";
import { keysFor } from "./collection_keys";
import { retries } from "./note_words";
import type { StoredDraft } from "./reply_send";
import type { Store } from "./store";

export const DRAFTS = "aquamarine.reply-drafts";
const SEALED = "sealed:";
const devices = deviceKeys();

// Text in memory only so far, by id: the device key can't be read, or the
// device has none and it isn't known yet whether the notes are plain.
// `at`: its nextOrder.
interface Unstored { store: Store; account: string; text: string; at: number; write: (kept: string) => void; trying?: Promise<void> | undefined }
export const unstored = new Map<string, Unstored>();
retries.add(() => { for (const [id, one] of unstored) tryStore(id, one).catch(() => {}); });

// The place of a change among those of every window, later than the one `after`.
// It starts from the time and only goes up, also when the clock is set back.
const ORDER = "aquamarine.order";
let latest = 0;
export function nextOrder(after = 0) {
  let stored = 0;
  try { stored = Number(localStorage.getItem(ORDER)) || 0; } catch { /* storage unavailable */ }
  latest = Math.max(Date.now(), stored + 1, latest + 1, after + 1);
  try { localStorage.setItem(ORDER, String(latest)); } catch { /* storage full or unavailable */ }
  return latest;
}

// Text removed at `at`. What another window still holds in memory from before
// goes there too, as storage may have no room to say so.
const removals = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("aquamarine:stored-text");
if (removals) removals.onmessage = ({ data: { id, at } }) => { if ((unstored.get(id)?.at ?? at) < at) unstored.delete(id); };
export function dropText(id: string, at = nextOrder()) {
  unstored.delete(id);
  removals?.postMessage({ id, at });
}

// Gives `write` the text as it may be stored: plain where the workspace's
// notes are known to be plain, sealed otherwise. Tried again until it is
// stored, replaced, or taken out of `unstored`.
export async function keepText(store: Store, account: string, id: string, text: string, at: number, write: (kept: string) => void) {
  const one: Unstored = { store, account, text, at, write };
  unstored.set(id, one);
  retries.forEach((retry) => retry());
  await tryStore(id, one);
  if (unstored.get(id) === one) console.warn(`${id} is in memory only until this device's key can be read`);
}

function tryStore(id: string, one: Unstored) {
  return one.trying ??= storeText(id, one).finally(() => { one.trying = undefined; });
}

async function storeText(id: string, one: Unstored) {
  const { store, account, text, write } = one;
  const plain = () => keysFor(store).notesPlainIn(account);
  const sealed = plain() ? null : await sealText(account, id, text).catch(() => null);
  if (unstored.get(id) !== one) return;
  const kept = sealed ?? (plain() ? text : null);
  if (kept == null) return;
  write(kept);
  unstored.delete(id);
}

// Fails on a device with no lasting key.
async function sealText(account: string, id: string, text: string) {
  return SEALED + JSON.stringify(await sealToDevice(devices, account, "pages", id, text));
}

// Null once this device no longer has the key, or for damaged text. Fails
// while the key can't be read, as with a locked keychain.
export async function openText(account: string, id: string, kept: string): Promise<string | null> {
  if (!kept.startsWith(SEALED)) return kept;
  let form: HeldForm | null;
  try { form = JSON.parse(kept.slice(SEALED.length)); } catch { return null; }
  if (!form || !(await devices.keys()).some((k) => k.publicKey === form.device)) return null;
  try {
    return await openFromDevice(devices, account, "pages", id, form);
  } catch {
    // Damaged only if the key can still be read.
    await devices.keys();
    return null;
  }
}

// Seals what `keys` hold in plain text of the workspaces in `sealed`. What
// can't be sealed stays as it is: dropping it would lose a setting or draft.
export async function sealStored(keys: string[], sealed: string[]) {
  for (const key of keys) {
    const settings = /^ext_settings:([^:]+):/.exec(key)?.[1];
    if (settings && sealed.includes(settings)) await replace(key, async (text) => (text.startsWith(SEALED) ? text : sealText(settings, key, text)));
    else if (key === DRAFTS) await replace(key, (text) => sealedDrafts(text, sealed));
    else if (key.startsWith("snapshot:") && sealed.includes(key.slice(key.lastIndexOf("|") + 1))) await replace(key, async (text) => withoutNotes(text));
  }
}

async function replace(key: string, change: (text: string) => Promise<string>) {
  try {
    for (;;) {
      const text = localStorage.getItem(key);
      const next = text && await change(text);
      if (!next || next === text) return;
      // Written meanwhile: read again.
      if (localStorage.getItem(key) === text) return localStorage.setItem(key, next);
    }
  } catch (e) {
    console.warn(`${key} could not be sealed`, e);
  }
}

async function sealedDrafts(text: string, sealed: string[]) {
  const drafts = Object.entries(JSON.parse(text) as Record<string, StoredDraft>);
  return JSON.stringify(Object.fromEntries(await Promise.all(drafts.map(async ([id, draft]) => {
    const { text: plain, ...rest } = draft ?? {};
    // One with no workspace may be of any.
    if (plain == null || (rest.account != null && !sealed.includes(rest.account))) return [id, draft];
    return [id, { ...rest, sealed: await sealText(rest.account ?? "", id, plain) }];
  }))));
}

// The snapshot is only a copy, so its plain notes go, marked for the next
// restore to fetch them again (store/saved.ts).
function withoutNotes(text: string) {
  const data = JSON.parse(text) as { pages?: Record<string, unknown>[] };
  if (!data.pages?.some(plainNote)) return text;
  return JSON.stringify({ ...data, pages: data.pages.map((page) => (plainNote(page) ? { id: page.id, text_dropped: true } : page)) });
}
const plainNote = (page: Record<string, unknown>) => !page.sealed && !page.locked && !page.text_dropped;
