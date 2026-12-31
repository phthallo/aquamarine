// Opens a note and scrolls to a line of it: the journal entry a task came from,
// or the line that states a fact.
import { entryAnchor } from "./journal";
import { glideTo } from "./lib/glide";

type Find = () => HTMLElement | null;
let pending: Find | null = null;

export function openJournalEntry(go: (route: string) => void, pageId: string, anchor: string | null | undefined) {
  open(go, pageId, anchor ? () => entryLine(anchor) : null);
}

export function openNoteLine(go: (route: string) => void, pageId: string, text: string) {
  open(go, pageId, () => lineOf(text));
}

function open(go: (route: string) => void, pageId: string, find: Find | null) {
  pending = find;
  go(`page/${pageId}`);
  if (find) reveal(find);
}

// The note's editor mounts after the route changes, so this looks for the
// line for a few frames before giving up.
function reveal(target: Find, tries = 30) {
  requestAnimationFrame(() => {
    if (pending !== target) return;
    const line = target();
    if (line) {
      pending = null;
      glideTo(line, "center");
      // Not a class: the note's editor draws a line again when its attributes change.
      const mark = document.documentElement.dataset.eink === "on" ? { outline: "2px solid var(--ink)" } : { backgroundColor: "color-mix(in srgb, var(--accent) 16%, transparent)" };
      line.animate([mark, mark], 1600);
    } else if (tries > 0) {
      setTimeout(() => reveal(target, tries - 1), 100);
    } else {
      pending = null;
    }
  });
}

// The rich editor shows the stamp as bold text opening a paragraph, with
// the writer's name after the time in a shared workspace; the source editor
// shows the line as written.
function entryLine(anchor: string): HTMLElement | null {
  for (const p of document.querySelectorAll<HTMLElement>(".ProseMirror p")) {
    const first = p.firstElementChild;
    const stamp = first?.textContent ?? "";
    if (first?.tagName === "STRONG" && (stamp === anchor || stamp.startsWith(`${anchor} · `)) && p.textContent?.startsWith(stamp)) return p;
  }
  for (const line of document.querySelectorAll<HTMLElement>(".cm-line")) {
    if (entryAnchor(line.textContent ?? "") === anchor) return line;
  }
  return null;
}

// The line with the words of `text`, as it is stored: first by the words of its
// links too, then without them, as the editor shows a record by its name now.
function lineOf(text: string): HTMLElement | null {
  const letters = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, "");
  const LINK = /\[([^[\]]*)\]\([^()\s]*\)|\[\[(?:[^[\]|]*\|)?([^[\]|]*)\]\]/g;
  const label = (s: string) => letters(s.replace(LINK, "$1$2"));
  const parts = text.replace(LINK, "\0").split("\0").map(letters);
  const lines = [...document.querySelectorAll<HTMLElement>(".doc :is(.ProseMirror, .prose:not(.rich)) :is(p, li, h1, h2, h3, h4, h5, h6, tr, pre), .doc .cm-line")].map((el) => [el, label(el.textContent ?? "")] as const);
  const whole = label(text);
  const rest = (line: string) => parts.every((part) => { const at = line.indexOf(part); line = line.slice(at + part.length); return at >= 0; });
  const hits = lines.filter(([, line]) => line.includes(whole));
  // Of nested ones, the innermost.
  return (hits.length ? hits : lines.filter(([, line]) => rest(line))).sort(([, a], [, b]) => a.length - b.length)[0]?.[0] ?? null;
}
