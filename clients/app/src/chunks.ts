import { note } from "./notify";
import { reloadApp } from "./platform";

// A deploy replaces the hashed files a page loads later, so a tab opened
// before it asks for files the server no longer has. Each browser words
// the failed import differently.
const MISSING = /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/i;

export function isMissingChunk(e: unknown) {
  const text = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  return MISSING.test(text);
}

export const UPDATED = "Aquamarine was updated. Reload to keep using it.";

let told = false;
export function missingChunk() {
  if (told) return;
  told = true;
  note(UPDATED, "warning", { label: "Reload", run: reloadApp });
}

export function watchMissingChunks() {
  window.addEventListener("vite:preloadError", () => missingChunk());
  window.addEventListener("unhandledrejection", (e) => { if (isMissingChunk(e.reason)) missingChunk(); });
  window.addEventListener("error", (e) => { if (isMissingChunk(e.error ?? e.message)) missingChunk(); });
}
