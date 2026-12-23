import { staleClient, type ServerVersion } from "./diagnostics";
import { notice } from "./notify";
import { inTauri, reloadApp } from "./platform";

// A deploy replaces the hashed files a page loads later, so a tab opened
// before it asks for files the server no longer has. Each browser words
// the failed import differently; Chrome also names the server's JSON 404
// as the wrong MIME type.
const MISSING = /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS|Expected a JavaScript.* MIME type/i;

export function isMissingChunk(e: unknown) {
  const text = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  return MISSING.test(text);
}

export const UPDATED = "Aquamarine was updated. Reload to get the latest version.";
const OFFLINE = "You're offline. Reload when you're back online.";
const NOT_LOADED = "Part of Aquamarine didn't load. Reload to try again.";

// The first missing file reloads the tab, which loads the new files. A
// second within this window means reloading didn't help, so the note asks
// instead of reloading again.
const RELOADED_AT = "chunk_reloaded_at";
const RELOAD_WINDOW_MS = 60_000;

// Marks the reload, and says whether it may go ahead: not when one was
// marked within the window, or when the mark can't be saved.
function markReload() {
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOADED_AT) || 0) < RELOAD_WINDOW_MS) return false;
    sessionStorage.setItem(RELOADED_AT, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

// What a reload needs from the open app, once there is one: the server's
// version, to tell a deploy from a file missing for another reason, and a
// save of what is open, as closing the page does.
export interface Reloading {
  serverVersion: () => Promise<ServerVersion | null>;
  save: () => Promise<unknown>;
  // Words or files wait in a write box, which the save doesn't keep.
  holdsDraft: () => boolean;
}
let app: Reloading | null = null;
export function reloadWith(reloading: Reloading) {
  app = reloading;
}

const ask = (text: string) => notice({ kind: "warning", text, action: { label: "Reload", run: reloadApp }, stay: true, primary: true });

let told = false;
export async function missingChunk() {
  if (told) return;
  // Offline, the same import error means the network is down, and a reload
  // would land on the browser's error page. A failure once back online is
  // handled as a missing file.
  if (!navigator.onLine) return void ask(OFFLINE);
  told = true;
  // The desktop app's files are on the device, so a deploy can't remove them.
  if (inTauri()) return void ask(UPDATED);
  // With the server still on this build, a reload would load the same files.
  if (app && !staleClient(await app.serverVersion().catch(() => null))) return void ask(NOT_LOADED);
  if (app?.holdsDraft() || !markReload()) return void ask(UPDATED);
  if (app) await app.save().catch(() => {});
  reloadApp();
}

export function watchMissingChunks() {
  window.addEventListener("vite:preloadError", () => missingChunk());
  window.addEventListener("unhandledrejection", (e) => { if (isMissingChunk(e.reason)) missingChunk(); });
  window.addEventListener("error", (e) => { if (isMissingChunk(e.error ?? e.message)) missingChunk(); });
}
