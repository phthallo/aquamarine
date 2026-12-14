import { noteMarkdownLinks, noteWikilinks, stripEdges } from "./markdown";
import { encodeSegment, fileName } from "./note_links";

// Rewrites links to a note when it is renamed: [[wikilinks]], found as
// aquamarine-core's markdown::parse does (see noteWikilinks), and Markdown
// links to the note's file (see noteMarkdownLinks).

// Whether `title` can be written inside [[...]]: `]`, `|` and `#` end a
// wikilink title.
export function canLink(title: string) {
  const t = stripEdges(title);
  return t !== "" && !/[\]|#]/.test(t);
}

// The source with the links to `oldTitle` pointing at `newTitle`. A
// wikilink keeps its heading, alias and embed mark; a Markdown link keeps
// its text and folders, and only its file name changes. Titles match
// without regard to case, and a Markdown link matches by the old title's
// file name too. Null when nothing links to `oldTitle`. Wikilinks are left
// alone when `newTitle` cannot be linked with [[...]] (see canLink).
export function renameLinks(source: string, oldTitle: string, newTitle: string): string | null {
  const next = stripEdges(newTitle);
  const old = stripEdges(oldTitle).toLowerCase();
  const oldFile = fileName(oldTitle).toLowerCase();
  const edits: { from: number; to: number; text: string }[] = [];
  if (canLink(newTitle)) {
    for (const l of noteWikilinks(source)) if (l.title.toLowerCase() === old) edits.push({ from: l.titleFrom, to: l.titleTo, text: next });
  }
  for (const l of noteMarkdownLinks(source)) {
    const name = l.title.toLowerCase();
    if (name === old || name === oldFile) edits.push({ from: l.nameFrom, to: l.nameTo, text: encodeSegment(fileName(next)) });
  }
  if (!edits.length) return null;
  edits.sort((a, b) => a.from - b.from);
  let out = "";
  let at = 0;
  for (const { from, to, text } of edits) {
    out += source.slice(at, from) + text;
    at = to;
  }
  return out + source.slice(at);
}
