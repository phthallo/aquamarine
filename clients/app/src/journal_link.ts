// Opens the daily note a task came from and scrolls to its journal entry.
import { entryAnchor } from "./journal";
import { glideTo } from "./lib/glide";

let pending: { pageId: string; anchor: string } | null = null;

export function openJournalEntry(go: (route: string) => void, pageId: string, anchor: string | null | undefined) {
  pending = anchor ? { pageId, anchor } : null;
  go(`page/${pageId}`);
  if (pending) reveal(pending);
}

// The note's editor mounts after the route changes, so this looks for the
// entry for a few frames before giving up.
function reveal(target: { pageId: string; anchor: string }, tries = 30) {
  requestAnimationFrame(() => {
    if (pending !== target) return;
    const line = entryLine(target.anchor);
    if (line) {
      pending = null;
      glideTo(line, "center");
      line.classList.add("entry-flash");
      setTimeout(() => line.classList.remove("entry-flash"), 1600);
    } else if (tries > 0) {
      setTimeout(() => reveal(target, tries - 1), 100);
    } else {
      pending = null;
    }
  });
}

// The rich editor shows the stamp as bold text opening a paragraph; the
// source editor shows the line as written.
function entryLine(anchor: string): HTMLElement | null {
  for (const p of document.querySelectorAll<HTMLElement>(".ProseMirror p")) {
    const first = p.firstElementChild;
    if (first?.tagName === "STRONG" && first.textContent === anchor && p.textContent?.startsWith(anchor)) return p;
  }
  for (const line of document.querySelectorAll<HTMLElement>(".cm-line")) {
    if (entryAnchor(line.textContent ?? "") === anchor) return line;
  }
  return null;
}
