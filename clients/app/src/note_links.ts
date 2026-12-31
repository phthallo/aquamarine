// How links to notes read. Daily notes are titled by their day
// ("2026-11-21"): a bare link to one reads as a date in the workspace's
// format, and one typed right after the same date in words ("on 21 November
// [[2026-11-21]]") becomes a link on those words, so the date is not shown
// twice. A Markdown link to a note's file, `[text](Folder/Note%20name.md)`,
// as Obsidian writes with wikilinks turned off, opens the note. The
// `link_style` preference says which of the two the app writes.
// aquamarine-core's markdown/note_links.rs reads and writes them by the same
// rules.
import { fmtDayLabel, titleDay } from "./format";

// The name of the note a relative link to a `.md` file names, as its file
// is named, without ".md"; null for any other address. Store.linkTarget
// resolves it by title, then by file name (see fileName), then without the
// " (2)" the workspace folder adds to a second file of the same name.
export function notePathTitle(href: string): string | null {
  if (/^([a-z][a-z\d+.-]*:|[#/?]|\\)/i.test(href)) return null;
  const path = href.replace(/[?#].*$/, "");
  let name: string;
  try { name = decodeURIComponent(path.slice(path.lastIndexOf("/") + 1)); } catch { return null; }
  return /^.+\.md$/i.test(name) ? name.slice(0, -3) : null;
}

// The name a relative link to a `.canvas` file links by: "Plans/Board.canvas"
// is "Board.canvas", which Store.linkTarget resolves to canvases only.
export function canvasPathTitle(href: string): string | null {
  if (/^([a-z][a-z\d+.-]*:|[#/?]|\\)/i.test(href)) return null;
  const path = href.replace(/[?#].*$/, "");
  let name: string;
  try { name = decodeURIComponent(path.slice(path.lastIndexOf("/") + 1)); } catch { return null; }
  return /^.+\.canvas$/i.test(name) ? `${name.slice(0, -7)}.canvas` : null;
}

// The name a relative link to a note's or a canvas's file links by.
export function pathLinkName(href: string): string | null {
  return notePathTitle(href) ?? canvasPathTitle(href);
}

// The canvas title a link name asks for, when it ends in ".canvas"
// ("Board.canvas" is "Board"); null for a name that may go to a note.
export function canvasLinkTitle(name: string): string | null {
  return /^.+\.canvas$/i.test(name) ? name.slice(0, -7) : null;
}

// A title of only dots would be "." or ".." on disk. A leading dot would
// make a hidden file, which the folder scan skips and then takes for deleted.
export function fileName(title: string | null | undefined) {
  const name = (title || "").replace(/[\\/:*?"<>|]/g, "-").trim();
  return /^\.*$/.test(name) ? "Untitled" : name.replace(/^\./, "-");
}

// The name without the " (2)" the workspace folder adds to a second file of
// the same name, or null when it has none.
export function withoutCopyNumber(name: string): string | null {
  const m = / \(\d+\)$/.exec(name);
  return m ? name.slice(0, m.index) : null;
}

// A path segment as a link address: spaces and characters that would end or
// change the address are percent-encoded.
export function encodeSegment(segment: string) {
  // eslint-disable-next-line no-control-regex
  return segment.replace(/[\u0000-\u001f\u007f-\u009f %()#?<>[\]\\^`{}|"]/g, (c) => [...new TextEncoder().encode(c)].map((b) => `%${b.toString(16).toUpperCase().padStart(2, "0")}`).join(""));
}

// Link text with what would end it or start markup escaped.
export function escapeLabel(text: string) {
  return text.replace(/[[\]\\|`]/g, "\\$&");
}

// `[text](Folder/Note%20name.md)` to the note titled `title` inside
// `folders`, root first.
export function markdownNoteLink(text: string, folders: string[], title: string) {
  const href = [...folders.map((f) => encodeSegment(fileName(f))), encodeSegment(`${fileName(title)}.md`)].join("/");
  return `[${escapeLabel(text)}](${href})`;
}

// "wikilink" or "markdown": how the editor writes a link to a note, and the
// folders a note titled so is in, root first. The store sets both when the
// workspace loads.
let linkStyle = "wikilink";
let folders: (title: string) => string[] = () => [];
export function setLinkStyle(style: string | undefined, noteFolders?: (title: string) => string[]) {
  linkStyle = style === "markdown" ? "markdown" : "wikilink";
  if (noteFolders) folders = noteFolders;
}
export const writesMarkdownLinks = () => linkStyle === "markdown";

// A link to a note as the workspace writes them: `[[Title]]` or
// `[[Title|text]]`, or a Markdown link to its file. `text` is the link's
// words when they are not the title.
export function noteLinkMarkdown(title: string, text?: string) {
  return noteLinkParts(title, text).markdown;
}

// noteLinkMarkdown, with a Markdown link's words and address apart for the
// rich editor, which holds such a link as text with a link mark.
export function noteLinkParts(title: string, text?: string): { markdown: string; link?: { text: string; href: string } } {
  const words = text?.trim() && text.trim().toLowerCase() !== title.toLowerCase() ? text.trim() : "";
  if (writesMarkdownLinks()) {
    const markdown = markdownNoteLink(words || title, folders(title), title);
    return { markdown, link: { text: words || title, href: markdown.slice(markdown.lastIndexOf("](") + 2, -1) } };
  }
  return { markdown: words && !/[[\]|]/.test(words) ? `[[${title}|${words}]]` : `[[${title}]]` };
}

// A link to a note over words that must read as they were typed, so unlike
// noteLinkMarkdown it keeps words that differ from the title only in case.
// Titles and words a wikilink can't hold become a Markdown link.
export function noteLinkOver(title: string, words: string) {
  if (writesMarkdownLinks() || /[[\]|#^\n]/.test(title) || /[[\]|]/.test(words)) return markdownNoteLink(words, folders(title), title);
  return words === title ? `[[${title}]]` : `[[${title}|${words}]]`;
}

// What a reader sees of a link: its alias, else the date a daily note's
// title names, else the title.
export function linkText(title: string, alias?: string) {
  const shown = alias?.trim();
  if (shown) return shown;
  const day = titleDay(title);
  return day ? fmtDayLabel(day) : title;
}
