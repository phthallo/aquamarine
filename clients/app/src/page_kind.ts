import type { Page } from "./types";

// Records from before kinds existed have none and are notes.
export function isNote(page: Page) {
  return !page.kind || page.kind === "page";
}

// A page that is opened rather than expanded: archived with undo, never a move destination.
export function isNoteOrCanvas(page: Page) {
  return isNote(page) || page.kind === "canvas";
}
