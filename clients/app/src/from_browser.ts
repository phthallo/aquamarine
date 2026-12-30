// What the browser extension's "Save page" and "Send to Aquamarine" hand to
// this tab while notes are encrypted, so that the extension sends the server
// nothing (clients/extension/api.js handToTab). It goes the way of an entry
// sent from the capture box, sealed on this device.
import type { Store } from "./store";
import { addressLine } from "./saved_address";

// `url`: a page for Saved. `text`: an entry with words or a picture of a page.
interface Handed { id: string; account: string; url: string | null; text: string | null }

const took = new Set<string>();

export function takeFromBrowser(store: Store) {
  addEventListener("message", (e) => {
    const sent = (e.data as { aquamarineCapture?: Handed } | null)?.aquamarineCapture;
    if (!sent || e.origin !== location.origin || !store.signedIn || sent.account !== store.accountId) return;
    if (!took.has(sent.id)) {
      const { url, text } = sent;
      // No caption, so the AI reads none of it: these are a page's words.
      if (url && /^https?:/.test(url) && URL.canParse(url)) void store.captureChat.sendFiles([], "", [{ url, line: addressLine(url) }]);
      else if (text) void store.captureChat.send(text, { prompt: "" });
      else return;
      took.add(sent.id);
    }
    postMessage({ aquamarineTook: sent.id }, location.origin);
  });
}
