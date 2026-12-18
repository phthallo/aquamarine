import type { Store } from "../store";
import type { SuggestSource } from "../screens/note_suggestions";
import { nextTask } from "../next_task";

// A table cell holds one line of text, so the paragraphs Google Docs and
// Word put in each cell are joined with spaces; otherwise the parser closes
// the table at the first paragraph. A Markdown table always has a header
// row, so the first row becomes one. Word's list paragraphs, which carry
// their bullet or number as text, become lists, and the line breaks Google
// Docs puts between blocks are dropped.
export function cleanPastedHtml(html: string): string {
  if (!/<t[dh][\s>]|mso-list|docs-internal-guid/i.test(html)) return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  for (const cell of doc.querySelectorAll("td, th")) {
    const blocks = [...cell.querySelectorAll("p, div, h1, h2, h3, h4, h5, h6, li")].filter((b) => !b.querySelector("p, div, h1, h2, h3, h4, h5, h6, li"));
    if (!blocks.length) continue;
    const parts = blocks.map((b) => b.innerHTML.trim()).filter((p) => p && p !== "<br>");
    cell.innerHTML = parts.join(" ");
  }
  for (const table of doc.querySelectorAll("table")) {
    const first = table.rows[0];
    if (!first || first.querySelector("th")) continue;
    for (const cell of [...first.cells]) {
      const th = doc.createElement("th");
      th.innerHTML = cell.innerHTML;
      th.style.textAlign = cell.style.textAlign;
      cell.replaceWith(th);
    }
  }
  for (const br of doc.querySelectorAll("body > br, b[id^='docs-internal-guid'] > br")) br.remove();
  wordLists(doc);
  return doc.body.innerHTML;
}

const WORD_LIST = /mso-list:\s*l(\d+)\s+level(\d+)/i;

function wordLists(doc: Document) {
  let run: { stack: { list: HTMLElement; level: number }[]; id: string } | null = null;
  for (const p of [...doc.querySelectorAll<HTMLElement>("p")]) {
    const match = WORD_LIST.exec(p.getAttribute("style") || "");
    if (!match) { run = null; continue; }
    const marker = wordMarker(p);
    const level = Number(match[2]);
    const tag = /^\(?[0-9a-z]{1,4}[.)]$/i.test(marker) ? "OL" : "UL";
    const prev = p.previousElementSibling;
    if (!run || run.id !== match[1] || !prev || !prev.matches("ul, ol")) run = { stack: [], id: match[1] };
    while (run.stack.length && run.stack.at(-1)!.level > level) run.stack.pop();
    let top = run.stack.at(-1);
    if (!top || top.level < level) {
      const list = doc.createElement(tag);
      if (top) (top.list.lastElementChild ?? top.list).append(list);
      else p.before(list);
      top = { list, level };
      run.stack.push(top);
    }
    const item = doc.createElement("li");
    item.innerHTML = p.innerHTML.trim();
    top.list.append(item);
    p.remove();
  }
}

// Removes the bullet or number Word writes before a list paragraph's text,
// between `<![if !supportLists]>` and `<![endif]>` or in a span marked
// mso-list:Ignore, and returns it.
function wordMarker(p: HTMLElement): string {
  const ignored = p.querySelector<HTMLElement>("[style*='mso-list:Ignore' i], [style*='mso-list: Ignore' i]");
  if (ignored) {
    const text = (ignored.textContent || "").replace(/\s+/g, "");
    ignored.remove();
    return text;
  }
  const nodes = [...p.childNodes];
  const start = nodes.findIndex((n) => n.nodeType === 8 && /if\s+!supportLists/i.test(n.textContent || ""));
  if (start < 0) return "";
  const end = nodes.findIndex((n, i) => i > start && n.nodeType === 8 && /endif/i.test(n.textContent || ""));
  const between = nodes.slice(start, end < 0 ? start + 2 : end + 1);
  const text = between.map((n) => (n.nodeType === 8 ? "" : n.textContent || "")).join("").replace(/[\s ]+/g, "");
  for (const n of between) n.remove();
  return text;
}

// The files a paste adds to a note, or none when the clipboard also holds
// text to paste: Word, Excel and web pages put a picture of the copied
// text beside the text itself.
export function pastedFiles(data: Pick<DataTransfer, "files" | "getData"> | null): File[] {
  const files = data ? [...data.files] : [];
  if (!files.length) return [];
  const text = (data!.getData("text/plain") || "").trim();
  if (!text) return files;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // A file manager puts the copied files' paths or URIs beside them.
  const decoded = (line: string) => { try { return decodeURIComponent(line); } catch { return line; } };
  if (lines.every((l) => files.some((f) => f.name && decoded(l).endsWith(f.name)))) return files;
  // A browser's "Copy image" may give the image's address as the text.
  if (lines.length === 1 && /^https?:\/\/\S+$/.test(lines[0]) && files.every((f) => f.type.startsWith("image/"))) return files;
  return [];
}

// Smart paste (plan B3). Pasted text always lands as typed. Afterwards a
// row of reading chips under the caret offers what else it could become
// (paste_offers.tsx, loaded on the first paste); nothing changes until one
// is picked. Each editor reports its pastes, edits and keys through
// paste_rich.ts or paste_source.ts.

// The note the editor shows, from the page screen. Without one (a canvas
// card) nothing is offered.
export interface PasteHost {
  store: Store;
  pageId: () => string | null;
}

// What the chip row needs of the editor. The note's text is read and
// written whole, as Markdown, so both editors share one way to change it.
export interface PasteEditor {
  caret: () => DOMRect | null;
  // The element the row's position follows as it scrolls.
  dom: () => HTMLElement | null;
  body: () => string;
  // Writes the whole note as one edit of the editor's own.
  setBody: (body: string) => void;
  // The caret is in code, where a paste is offered nothing.
  inCode: () => boolean;
  focus: () => void;
}

export interface PasteRow { key: (e: KeyboardEvent) => boolean; close: () => void }

export interface PasteWatch {
  pasted: (text: string) => void;
  // Any other edit or caret move: the row closes.
  changed: () => void;
  key: (e: KeyboardEvent) => boolean;
  close: () => void;
}

// Longer pastes are documents: no row (paste_detect.ts MAX_CHARS).
const MAX_PASTE = 20_000;

export function watchPastes(host: () => PasteHost | null, suggest: () => SuggestSource | null, editor: PasteEditor): PasteWatch {
  let row: PasteRow | null = null;
  let seq = 0;
  const close = () => {
    seq++;
    row?.close();
    row = null;
  };
  return {
    pasted(text) {
      close();
      const h = host();
      const s = suggest();
      if (!h || !s || !text.trim() || text.length > MAX_PASTE || editor.inCode()) return;
      const n = seq;
      // After the paste's own transaction and layout, so the caret is where
      // the text ended.
      nextTask(() => {
        void import("./paste_offers").then(async (m) => {
          if (n !== seq) return;
          let opened: PasteRow | null = null;
          opened = await m.openPasteOffers(text, h, s, editor, () => { if (row && row === opened) row = null; });
          if (n !== seq) opened?.close();
          else row = opened;
        }).catch(() => {});
      });
    },
    changed: close,
    key: (e) => row?.key(e) ?? false,
    close
  };
}
