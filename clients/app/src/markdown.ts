import { Lexer, marked, type Token } from "marked";
import { linkText, pathLinkName } from "./note_links";
import type { MediaPreview } from "./types";

// Obsidian-flavoured Markdown: frontmatter, [[wikilinks]], ==highlights==,
// %%comments%%, footnotes, #tags and > [!type] callouts on top of GitHub
// Markdown. Published pages are rendered by aquamarine-core's markdown
// module, which this matches: code is code spans and fenced or indented
// code blocks, and comments, wikilinks and highlights are only read outside
// code. A comment opens at `%%` or `<!--` and closes at the next `%%` or
// `-->`; an unclosed one runs to the end.

const FRONTMATTER = /^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/;
const WIKILINK = /(!?)\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g;
const WIKILINK_AT = /(!?)\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/y;
const HIGHLIGHT_AT = /==[^=\n]+==/y;
const EDGE_SPACE = /^[ \t\n\v\f\r\0]+|[ \t\n\v\f\r\0]+$/g;
export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "svg", "avif"];

export type Range = [number, number];

export function stripEdges(s: string) {
  return s.replace(EDGE_SPACE, "");
}

const LINE_MARKS = /^\s*(?:>\s*|(?:[-*+]|\d+[.)])(?:\s+|$)(?:\[[ xX]\](?:\s+|$))?)*(?:#{1,6}(?:\s+|$))?/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const STRONG = /(\*\*|__|~~)(\S(?:.*?\S)?)\1/g;
const EMBED = /!\[\[[^\]\n]*\]\]|!\[[^\]\n]*\]\([^)\n]*\)/g;
const MD_LINK = /\[((?:\\.|[^\]\\\n])*)\]\([^)\n]*\)/g;
const CODE_OR_ESCAPE = /`+([^`\n]*)`+|\\([!-/:-@[-`{-~])/g;

// Punctuation that is no formatting, moved to private characters while the
// formatting around it is removed.
const hidden = (s: string) => s.replace(/[!-/:-@[-`{-~]/g, (c) => String.fromCharCode(0xe000 + c.charCodeAt(0)));
const shown = (s: string) => s.replace(/[\ue021-\ue07e]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xe000));

// One line of Markdown as a reader sees it: no heading, list, quote or
// checkbox marks, no emphasis or code marks, links as their labels and no
// embeds. The lines around an aligned block read as nothing. The server reads
// a line the same (`plain_line` in aquamarine-core's markdown/line.rs).
export function plainText(line: string) {
  return shown(line
    .replace(/^<div align="(?:left|center|right|justify)">\s*$|^<\/div>\s*$/, "")
    .replace(RULE, "")
    .replace(LINE_MARKS, "")
    .replace(EMBED, "")
    .replace(WIKILINK, (_, _embed: string, title: string, label: string | undefined) => (label ?? title).trim())
    .replace(CODE_OR_ESCAPE, (_, code: string | undefined, mark: string) => hidden(code ?? mark))
    .replace(MD_LINK, "$1")
    .replace(/==([^=\n]+)==/g, "$1")
    // Twice, for one inside another.
    .replace(STRONG, "$2")
    .replace(STRONG, "$2")
    .replace(/(^|[^\w*])[*_]([^*_\s](?:[^*_\n]*[^*_\s])?)[*_](?![\w*])/g, "$1$2"))
    .trim();
}

// Code spans and fenced or indented code blocks of `text`, shifted by
// `offset`. marked's tokens have no positions: the top-level blocks' text
// follows on one after another, and each code token is found in its block
// after the one before. In a quote or a list item a block's lines lose
// their prefixes, so such a block runs from its first line to its last,
// and a table cell's span has its escaped pipes unescaped. A block starts
// after its indent. The options are GitHub Markdown alone: none of this
// file's extensions. Inline Markdown is only read in blocks with a
// backtick: marked reads some runs of unclosed brackets in time that grows
// faster than the text.
class CodeLexer extends Lexer {
  override inlineTokens(src: string, tokens: Token[] = []): Token[] {
    return src.includes("`") ? super.inlineTokens(src, tokens) : tokens;
  }
}

export function codeRanges(text: string, offset = 0): Range[] {
  const out: Range[] = [];
  let start = 0;
  for (const block of new CodeLexer({ gfm: true }).lex(text)) {
    const end = start + block.raw.length;
    const find = (s: string, from: number) => {
      const i = text.indexOf(s, from);
      return i >= 0 && i + s.length <= end ? i : -1;
    };
    let at = start;
    void marked.walkTokens([block], (t) => {
      if (t.type !== "code" && t.type !== "codespan") return;
      let raw = t.raw.replace(/\n+$/, "");
      if (t.type === "codespan" && find(raw, at) < 0) raw = raw.replace(/\|/g, "\\|");
      let from = find(raw, at);
      let to = from + raw.length;
      if (from < 0) {
        const lines = raw.split("\n");
        const [first, last] = [lines[0].trimStart(), lines[lines.length - 1].trimStart()];
        from = find(first, at);
        const close = from < 0 ? -1 : lines.length === 1 ? from : find(last, from + first.length);
        if (close < 0) return;
        to = close + last.length;
      }
      while (text[from] === " " || text[from] === "\t") from++;
      out.push([from + offset, to + offset]);
      at = to;
    });
    start = end;
  }
  return out;
}

function commentLength(text: string, at: number): number | null {
  const [open, close] = text.startsWith("%%", at) ? ["%%", "%%"] : text.startsWith("<!--", at) ? ["<!--", "-->"] : [null, null];
  if (!open || !close) return null;
  const end = text.indexOf(close, at + open.length);
  return end < 0 ? text.length - at : end + close.length - at;
}

// Walks `text` outside `skip` (sorted, not overlapping), calling `find` at
// each position; a match of the length it returns is kept and stepped over.
function scan(text: string, skip: Range[], find: (at: number) => number | null): Range[] {
  const out: Range[] = [];
  let s = 0;
  let i = 0;
  while (i < text.length) {
    while (s < skip.length && skip[s][1] <= i) s++;
    if (s < skip.length && skip[s][0] <= i) {
      i = skip[s][1];
      continue;
    }
    const length = find(i);
    if (length != null) {
      out.push([i, i + length]);
      i += Math.max(length, 1);
      continue;
    }
    i++;
  }
  return out;
}

function merge(ranges: Range[]): Range[] {
  const out: Range[] = [];
  for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

function commentsOutside(text: string, code: Range[]) {
  return scan(text, code, (at) => commentLength(text, at));
}

function without(text: string, ranges: Range[]) {
  let out = "";
  let at = 0;
  for (const [from, to] of ranges) {
    out += text.slice(at, from);
    at = to;
  }
  return out + text.slice(at);
}

export interface WikiMatch {
  from: number;
  to: number;
  embed: boolean;
  // The title without surrounding whitespace, and where it is written.
  title: string;
  titleFrom: number;
  titleTo: number;
  alias: string | undefined;
}

// What a reader sees: the alias, or the title when there is none, a daily
// note's as a date.
export function wikiText(link: WikiMatch) {
  return linkText(link.title, stripEdges(link.alias ?? ""));
}

// Wikilinks outside `hidden`. A link that ends inside hidden text is text.
function wikilinksOutside(text: string, hidden: Range[]): WikiMatch[] {
  const out: WikiMatch[] = [];
  scan(text, hidden, (at) => {
    WIKILINK_AT.lastIndex = at;
    const m = WIKILINK_AT.exec(text);
    if (!m) return null;
    const end = at + m[0].length;
    if (hidden.some(([from, to]) => from < end && end <= to)) return null;
    const start = at + m[1].length + 2;
    // In a table cell the alias's bar is escaped: `[[Title\|alias]]`.
    const typed = m[3] != null && m[2].length > 1 && m[2].endsWith("\\") ? m[2].slice(0, -1) : m[2];
    const lead = typed.length - typed.replace(/^[ \t\n\v\f\r\0]+/, "").length;
    const title = stripEdges(typed);
    out.push({ from: at, to: end, embed: !!m[1], title, titleFrom: start + lead, titleTo: start + lead + title.length, alias: m[3] });
    return m[0].length;
  });
  return out;
}

// The wikilinks of a note as aquamarine-core's markdown::parse finds them:
// outside code and comments, frontmatter included. `%%` in frontmatter
// opens no comment.
export function noteWikilinks(source: string): WikiMatch[] {
  return wikilinksOutside(source, hiddenRanges(source));
}

// Code, comments and the frontmatter's code, where no link is read.
export function hiddenRanges(source: string): Range[] {
  const fmLength = splitFrontmatter(source)[0].length;
  const code = codeRanges(source.slice(fmLength), fmLength);
  const notComment = merge(fmLength ? [...code, [0, fmLength]] : code);
  return merge([...code, ...commentsOutside(source, notComment)]);
}

// A note's wikilinks and its Markdown links to notes' files, read in one
// pass over its code and comments.
export function noteLinks(source: string) {
  const hidden = hiddenRanges(source);
  const wikilinks = wikilinksOutside(source, hidden);
  const markdown = noteLinksOutside(source, merge([...hidden, ...wikilinks.map((l): Range => [l.from, l.to])]));
  return { wikilinks, markdown };
}

// A Markdown link (or image, which embeds) whose address names a note's
// file, `[text](Folder/Note%20name.md)`.
export interface NoteLinkMatch {
  from: number;
  to: number;
  embed: boolean;
  // The note's name as its file is named, and where that is written in the
  // address, percent-encoded.
  title: string;
  nameFrom: number;
  nameTo: number;
  text: string;
}

// `[label](address "title")` with one level of parentheses in the address,
// as Obsidian writes "Report%20(2).md". The address and title are capped,
// as in the Rust reader, so unclosed ones are not read to the end each time.
// As in CommonMark, `<address>` holds no `<`, and an address without the
// angle brackets cannot start with one.
const MD_LINK_AT = /(!?)\[((?:[^\]\\\n]|\\.)*)\]\( *(?:<([^<>\n]{0,4096})>|(?!<)((?:[^\s()]|\([^\s()]*\)){1,4096})) *(?:"[^"\n]{0,4096}" *)?\)/y;

function noteLinksOutside(text: string, hidden: Range[]): NoteLinkMatch[] {
  const out: NoteLinkMatch[] = [];
  // A label that fails reads to the same end as every label opened inside
  // it, so text full of unclosed brackets is read once.
  let missed = 0;
  scan(text, hidden, (at) => {
    const open = at + (text[at] === "!" ? 1 : 0);
    if (text[open] !== "[" || open < missed) return null;
    MD_LINK_AT.lastIndex = at;
    const m = MD_LINK_AT.exec(text);
    const href = m && (m[3] ?? m[4]);
    const title = href != null ? pathLinkName(href) : null;
    if (!m || title == null || !stripEdges(title)) {
      let end = open + 1;
      while (end < text.length && text[end] !== "]" && text[end] !== "\n") end += text[end] === "\\" && text[end + 1] !== "\n" ? 2 : 1;
      missed = end;
      return null;
    }
    const addressAt = m[1].length + m[2].length + 3;
    const hrefFrom = at + addressAt + m[0].slice(addressAt).indexOf(href!);
    const path = href!.replace(/[?#].*$/, "");
    const nameFrom = hrefFrom + path.lastIndexOf("/") + 1;
    out.push({ from: at, to: at + m[0].length, embed: !!m[1], title: stripEdges(title), nameFrom, nameTo: hrefFrom + path.length - (/\.canvas$/i.test(path) ? 7 : 3), text: m[2].replace(/\\(.)/g, "$1") });
    return m[0].length;
  });
  return out;
}

// Whether a link title names a file other than a note, as `photo.png` does.
export function namesFile(title: string) {
  return fileExtension(title) != null;
}

export function namesImage(title: string) {
  const ext = fileExtension(title);
  return ext != null && IMAGE_EXTENSIONS.includes(ext);
}

export function fileExtension(title: string) {
  const m = title.match(/\.([a-z0-9]{1,5})$/i);
  return m && m[1].toLowerCase() !== "md" ? m[1].toLowerCase() : null;
}

interface Entry { key: string; value: string; lines: string[] }

// Frontmatter keys and values, or an empty object when there is none.
export function properties(source: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of frontmatterEntries(source)) {
    let value = entry.value;
    if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1);
    out[entry.key] = value;
  }
  return out;
}

// Each frontmatter key with its value and the raw lines it spans. A key
// followed by indented "- item" lines (Obsidian's list form) is one entry
// whose value is the items joined with commas.
function frontmatterEntries(source: string): Entry[] {
  const match = source.match(FRONTMATTER);
  if (!match) return [];
  const entries: Entry[] = [];
  for (const line of match[0].split("\n")) {
    if (!line.trim() || line.startsWith("---")) continue;
    const last = entries[entries.length - 1];
    const item = line.match(/^\s+-\s*(.*)$/);
    if (item && last) {
      last.lines.push(line);
      last.value = [last.value, item[1].trim()].filter(Boolean).join(", ");
      continue;
    }
    const colon = line.indexOf(":");
    const key = colon > 0 ? line.slice(0, colon).trim() : "";
    if (!key) continue;
    entries.push({ key, value: line.slice(colon + 1).trim(), lines: [line] });
  }
  return entries;
}

export function withoutFrontmatter(source: string) {
  return source.replace(FRONTMATTER, "");
}

// The frontmatter block as written and the text after it.
export function splitFrontmatter(source: string): [string, string] {
  const match = source.match(FRONTMATTER);
  return match ? [match[0], source.slice(match[0].length)] : ["", source];
}

// The text after the frontmatter as the rich editor writes it. Without
// frontmatter, a divider on the first line and a later `---` line would read
// back as frontmatter, so that divider is written `***`.
export function afterFrontmatter(front: string, rest: string) {
  return !front && FRONTMATTER.test(rest) ? rest.replace(/^---/, "***") : rest;
}

// The body with these frontmatter keys set: a list writes `[a, b]`, an
// empty value removes the key, other keys keep their lines. A body with no
// frontmatter gets a block when any value is set.
export function setProperties(source: string, patch: Record<string, string | string[] | null | undefined>) {
  const match = source.match(FRONTMATTER);
  const keep = frontmatterEntries(source).filter((e) => !(e.key in patch)).flatMap((e) => e.lines);
  const added = Object.entries(patch).flatMap(([key, value]) => {
    const text = Array.isArray(value) ? value.filter(Boolean).join(", ") : String(value ?? "").trim();
    if (!text) return [];
    return [`${key}: ${Array.isArray(value) ? `[${text}]` : text}`];
  });
  const block = [...keep, ...added];
  const rest = match ? source.slice(match[0].length) : source;
  if (!block.length) return rest;
  return `---\n${block.join("\n")}\n---\n${rest}`;
}

// Each wikilink is replaced by one character from the private-use planes
// while the Markdown is parsed, and drawn once the HTML is safe. A note's
// own characters from those planes are replaced first.
export const TOKEN_BASE = 0xf0000;
export const TOKEN_CHARS = /[\u{F0000}-\u{10FFFF}]/gu;

// The body as Markdown for marked: comments outside code removed, each
// wikilink outside code a token, each highlight outside code a <mark>.
// Removing a comment or a link can change what is code (a comment can hide
// a fence, a link can take a span's opening backtick), so the text is read
// again after each change.
export function settle(body: string): { text: string; links: WikiMatch[] } {
  let text = body.replace(TOKEN_CHARS, "�");
  const links: WikiMatch[] = [];
  for (;;) {
    const code = codeRanges(text);
    const comments = commentsOutside(text, code);
    if (comments.length) {
      text = without(text, comments);
      continue;
    }
    const found = wikilinksOutside(text, code);
    if (!found.length) return { text: withMarks(text, code), links };
    let out = "";
    let at = 0;
    for (const link of found) {
      out += text.slice(at, link.from) + String.fromCodePoint(TOKEN_BASE + links.length);
      links.push(link);
      at = link.to;
    }
    text = out + text.slice(at);
  }
}

function withMarks(text: string, code: Range[]) {
  const found = scan(text, code, (at) => {
    HIGHLIGHT_AT.lastIndex = at;
    return HIGHLIGHT_AT.exec(text)?.[0].length ?? null;
  }).filter(([from, to]) => !code.some(([a, b]) => a < to && from < b));
  let out = "";
  let at = 0;
  for (const [from, to] of found) {
    out += `${text.slice(at, from)}<mark>${text.slice(from + 2, to - 2)}</mark>`;
    at = to;
  }
  return out + text.slice(at);
}

// A file stored in the workspace: `url` is where its bytes are on this
// device, null until they are loaded.
export type AttachmentLookup = (name: string) => { name: string; url: string | null; size?: number; type?: string; preview?: MediaPreview | undefined } | null;

// "19 KB", as a file manager shows a size.
export function fileSize(bytes: number) {
  if (bytes < 1000) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let n = bytes / 1000;
  let i = 0;
  while (n >= 1000 && i < units.length - 1) { n /= 1000; i++; }
  return `${n < 10 ? n.toFixed(1).replace(/\.0$/, "") : Math.round(n)} ${units[i]}`;
}

// Same rule as Page::TAG on the server.
const TAG = /(?<![\w/&#])#(?=[\w/-]*[^\d\W])([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu;

function list(value: string | undefined) {
  return (value ?? "").split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
}

// What the server parses from a body (Page#apply_frontmatter), for a body
// it cannot read because the device encrypted it.
export function derivedFields(source: string) {
  return { links: [...linkNames(source)], ...fieldsWithoutLinks(source) };
}

// derivedFields without the links, which take most of its time.
export function fieldsWithoutLinks(source: string) {
  const props = properties(source);
  const code = withoutFrontmatter(source).replace(/```[\s\S]*?```|`[^`]*`/g, "");
  const inline = [...code.matchAll(TAG)].map((m) => m[1]);
  const tags = [...new Set([...list(props.tags ?? props.tag).map((t) => t.replace(/^#/, "")), ...inline].filter(Boolean))];
  return { tags, category: props.category?.replace(/^["']|["']$/g, "") || null, ...fieldsOf(props) };
}

// The aliases and date of derivedFields, read from the properties alone:
// cheap enough to call on every keystroke in a long note.
export function propertyFields(source: string) {
  return fieldsOf(properties(source));
}

function fieldsOf(props: Record<string, string>) {
  return { aliases: [...new Set(list(props.aliases ?? props.alias))], date: props.date?.replace(/^["']|["']$/g, "") || null };
}

// The names a note links to, by wikilink or by Markdown link to a note's
// file, in the order written.
function linkNames(source: string) {
  const { wikilinks, markdown } = noteLinks(source);
  const found = [...wikilinks, ...markdown].sort((a, b) => a.from - b.from);
  return new Set(found.map((l) => l.title).filter(Boolean));
}

// Titles this page links to, without headings and aliases, lowercased.
export function linkTargets(source: string) {
  return new Set([...linkNames(withoutFrontmatter(source))].map((t) => t.toLowerCase()));
}

// Words as a reader sees them: a link counts by its label, an embedded file
// or image and the lines around an aligned block not at all.
export function wordCount(source: string) {
  return withoutFrontmatter(source)
    .replace(/^<div align="(?:left|center|right|justify)">[ \t]*$|^<\/div>[ \t]*$/gm, " ")
    .replace(WIKILINK, (_, embed: string, title: string, label: string | undefined) => (embed ? " " : (label ?? title).trim()))
    .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, " ")
    .split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

// The characters of a body that a reader sees, spaces included: each line and
// each table cell as plainText reads it, code as it is written, and no comments.
export function characterCount(source: string) {
  const body = withoutFrontmatter(source);
  const text = /%%|<!--/.test(body) ? without(body, commentsOutside(body, codeRanges(body))) : body;
  let fence = "";
  let count = 0;
  for (const line of text.split("\n")) {
    const [, mark = ""] = line.match(/^\s*(`{3,}|~{3,})/) ?? [];
    if (mark && (!fence || mark.startsWith(fence))) fence = fence ? "" : mark;
    else if (fence) count += line.length;
    else if (!/^\s*\|?[\s:]*-[-\s:|]*$/.test(line)) {
      const cells = /^\s*\|/.test(line) ? line.replaceAll("\\|", "\0").split("|").map((cell) => cell.replaceAll("\0", "|")) : [line.replace(/^\s*>\s*\[![^\]]*\][+-]?/, "")];
      for (const cell of cells) count += plainText(cell).length;
    }
  }
  return count;
}

// The headings of a body, for the outline.
export function outline(source: string) {
  const out: { level: number; text: string }[] = [];
  let inFence = false;
  for (const line of withoutFrontmatter(source).split("\n")) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const m = line.match(/^(#{1,3})\s+(.+?)\s*#*\s*$/);
    if (m) out.push({ level: m[1].length, text: m[2] });
  }
  return out;
}
