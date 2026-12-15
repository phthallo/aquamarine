import { noteLinks, stripEdges } from "./markdown";
import { canvasLinkTitle, encodeSegment, fileName } from "./note_links";
import { fileCanvasName, fileNoteTitle, parseCanvas, serializeCanvas, type FileNode } from "./canvas/model";

// Rewrites links to a note or a canvas when it is renamed: [[wikilinks]], found as
// aquamarine-core's markdown::parse does (see noteWikilinks), and Markdown
// links to the note's file (see noteLinks).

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
// For a canvas, links by its ".canvas" name are rewritten, and links by the
// bare name only when `bare` says they go to it rather than to a note.
export function renameLinks(source: string, oldTitle: string, newTitle: string, rename: { canvas?: boolean; bare?: boolean } = {}): string | null {
  const { canvas = false, bare = true } = rename;
  const next = stripEdges(newTitle);
  const old = stripEdges(oldTitle).toLowerCase();
  const oldFile = fileName(oldTitle).toLowerCase();
  const edits: { from: number; to: number; text: string }[] = [];
  const { wikilinks, markdown } = noteLinks(source);
  if (canLink(newTitle)) {
    for (const l of wikilinks) {
      const title = l.title.toLowerCase();
      const name = canvasLinkTitle(title);
      if (name != null ? canvas && name === old : bare && title === old) edits.push({ from: l.titleFrom, to: l.titleTo, text: name != null ? `${next}.canvas` : next });
    }
  }
  for (const l of markdown) {
    const title = l.title.toLowerCase();
    const name = canvasLinkTitle(title);
    const named = name != null ? (canvas ? name : null) : bare ? title : null;
    if (named === old || named === oldFile) edits.push({ from: l.nameFrom, to: l.nameTo, text: encodeSegment(fileName(next)) });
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

// The canvas `body` with its links to `oldTitle` pointing at `newTitle`:
// file cards of the note's file, which keep their folder, and the links in
// text cards as renameLinks rewrites them. A card that names the note by
// its id (`pageId`) is rewritten whatever its path. For a renamed canvas,
// file cards of its ".canvas" file are rewritten, and text cards as
// renameLinks rewrites them with `rename`. Null when nothing links to it.
export function renameCanvasLinks(body: string, oldTitle: string, newTitle: string, pageId?: string, rename: { canvas?: boolean; bare?: boolean } = {}): string | null {
  const canvas = parseCanvas(body);
  if (!canvas) return null;
  const old = [stripEdges(oldTitle).toLowerCase(), fileName(oldTitle).toLowerCase()];
  const ext = rename.canvas ? ".canvas" : ".md";
  const titleOf = (file: string) => (rename.canvas ? canvasLinkTitle(fileCanvasName(file) ?? "") : fileNoteTitle(file));
  let changed = false;
  const shows = (node: FileNode) => (pageId && node.x_aquamarine_page != null
    ? node.x_aquamarine_page === pageId
    : old.includes(titleOf(node.file)?.toLowerCase() ?? ""));
  const nodes = canvas.nodes.map((node) => {
    if (node.type === "file" && shows(node)) {
      changed = true;
      return { ...node, file: `${node.file.slice(0, node.file.lastIndexOf("/") + 1)}${fileName(newTitle)}${ext}` };
    }
    const text = node.type === "text" ? renameLinks(node.text, oldTitle, newTitle, rename) : null;
    if (text == null) return node;
    changed = true;
    return { ...node, text };
  });
  return changed ? serializeCanvas({ ...canvas, nodes }) : null;
}
