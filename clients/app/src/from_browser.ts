// What the browser extension's "Save page" and "Send to Aquamarine" hand to
// this tab while notes are encrypted, so that the extension sends the server
// nothing (clients/extension/api.js handToTab). It goes the way of an entry
// sent from the capture box, sealed on this device.
import { CORE, keysFor } from "./collection_keys";
import type { Store } from "./store";
import { addressLine } from "./saved_address";
import { notesSealed } from "./suggest_setting";

// `url`: a page for Saved. `text`: an entry with words or a picture of a page.
// `until`: when the extension stops waiting and offers it to another tab.
interface Handed { id: string; account: string; until: number; url: string | null; text: string | null }

const took = new Set<string>();

export function takeFromBrowser(store: Store) {
  addEventListener("message", (e) => {
    const sent = (e.data as { aquamarineCapture?: Handed } | null)?.aquamarineCapture;
    if (sent && e.origin === location.origin) void take(store, sent);
  });
}

async function take(store: Store, sent: Handed) {
  const { id, account, until, url, text } = sent;
  const here = () => store.signedIn && account === store.accountId && Date.now() < until;
  if (!here()) return;
  if (!took.has(id)) {
    // A tab that can't seal it couldn't keep it either.
    if ((await notesSealed(store)) && !keysFor(store).holds(CORE, "pages")) return;
    if (!here() || took.has(id)) return;
    // No caption, so the AI reads none of it: these are a page's words.
    if (url && /^https?:/.test(url) && URL.canParse(url)) void store.captureChat.sendFiles([], "", [{ url, line: addressLine(url) }]);
    else if (text) void store.captureChat.send(text, { prompt: "" });
    else return;
    took.add(id);
  }
  postMessage({ aquamarineTook: id }, location.origin);
}
