import { Lexer, marked, type Token, type Tokens, type TokenizerAndRendererExtension } from "marked";
import DOMPurify from "dompurify";
import { parseAnyRef } from "./references";
import { isRawLabel, urlLabel } from "./link_label";
import { calloutType } from "./callout";
import { linkText, mergeDateWords, pathLinkName, proseDatesIn } from "./note_links";
import { MARK, columnsHtml, markColumns, withoutMarkers } from "./columns";
import { imageSize } from "./image_size";
import { highlightCode } from "./editor/code_highlight";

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
const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "svg", "avif"];

export type Range = [number, number];

export function stripEdges(s: string) {
  return s.replace(EDGE_SPACE, "");
}

const LINE_MARKS = /^\s*(?:#{1,6}\s+|>\s*|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)+/;
const EMBED = /!\[\[[^\]\n]*\]\]|!\[[^\]\n]*\]\([^)\n]*\)/g;
const MD_LINK = /\[((?:\\.|[^\]\\\n])*)\]\([^)\n]*\)/g;

// One line of Markdown as a reader sees it: no heading, list, quote or
// checkbox marks, no emphasis or code marks, links as their labels and no
// embeds. The lines around an aligned block read as nothing.
export function plainText(line: string) {
  return line
    .replace(/^<div align="(?:left|center|right|justify)">\s*$|^<\/div>\s*$/, "")
    .replace(LINE_MARKS, "")
    .replace(EMBED, "")
    .replace(WIKILINK, (_, _embed: string, title: string, label: string | undefined) => (label ?? title).trim())
    .replace(MD_LINK, "$1")
    .replace(/(\*\*|__|~~|==)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*\\])[*_]([^*_\s\\](?:[^*_\n]*[^*_\s\\])?)[*_](?![\w*])/g, "$1$2")
    .replace(/`+([^`\n]*)`+/g, "$1")
    .replace(/\\([\\`*_{}[\]()#+\-.!>~=|])/g, "$1")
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
function wikiText(link: WikiMatch) {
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
function hiddenRanges(source: string): Range[] {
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

function fileExtension(title: string) {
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
const TOKEN_BASE = 0xf0000;
const TOKEN_CHARS = /[\u{F0000}-\u{10FFFF}]/gu;

// The body as Markdown for marked: comments outside code removed, each
// wikilink outside code a token, each highlight outside code a <mark>.
// Removing a comment or a link can change what is code (a comment can hide
// a fence, a link can take a span's opening backtick), so the text is read
// again after each change.
function settle(body: string): { text: string; links: WikiMatch[] } {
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
export type AttachmentLookup = (name: string) => { name: string; url: string | null; size?: number } | null;

// "19 KB", as a file manager shows a size.
export function fileSize(bytes: number) {
  if (bytes < 1000) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let n = bytes / 1000;
  let i = 0;
  while (n >= 1000 && i < units.length - 1) { n /= 1000; i++; }
  return `${n < 10 ? n.toFixed(1).replace(/\.0$/, "") : Math.round(n)} ${units[i]}`;
}

// An embedded image, or a link that opens the file.
function attachmentNode(l: WikiMatch, found: { name: string; url: string | null; size?: number }, image: boolean): Node {
  if (image && found.url) {
    const img = document.createElement("img");
    img.src = found.url;
    // Obsidian's `![[photo.png|300]]` or `![[photo.png|a dog|300]]` sets the width.
    const size = imageSize(stripEdges(l.alias ?? ""), true);
    if (size) img.width = size.width;
    // A file name says nothing about the picture.
    img.alt = size ? size.alt : wikiText(l) === l.title ? "" : wikiText(l);
    img.setAttribute("loading", "lazy");
    img.setAttribute("decoding", "async");
    img.className = "attachment-image";
    img.dataset.attachment = found.name;
    return img;
  }
  if (image) {
    const span = document.createElement("span");
    span.className = "embed-off";
    span.textContent = "Loading image";
    return span;
  }
  const a = document.createElement("a");
  a.href = "#";
  a.className = "attachment-link";
  a.dataset.attachment = found.name;
  a.title = `Download ${found.name}`;
  a.textContent = wikiText(l);
  if (found.size != null) {
    const size = document.createElement("span");
    size.className = "attachment-size";
    size.textContent = ` · ${fileSize(found.size)}`;
    a.append(size);
  }
  return a;
}

// Draws the wikilink tokens: in text as links (or, for a file embed, the
// file, or the note that it is not available), in code and attributes as
// their text.
function placeLinks(root: DocumentFragment, links: WikiMatch[], exists: (title: string) => boolean, attachment?: AttachmentLookup) {
  const link = (i: number) => links[i - TOKEN_BASE];
  const plain = (s: string) => s.replace(TOKEN_CHARS, (c) => { const l = link(c.codePointAt(0)!); return l ? wikiText(l) : ""; });
  const texts: Text[] = [];
  // Elements and text (NodeFilter.SHOW_ELEMENT | SHOW_TEXT, which the
  // fixture script's Node lacks as globals).
  const walker = document.createTreeWalker(root, 0x1 | 0x4);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === 3) {
      if (/[\u{F0000}-\u{10FFFF}]/u.test((node as Text).data)) texts.push(node as Text);
      continue;
    }
    for (const attr of [...(node as Element).attributes]) {
      if (/[\u{F0000}-\u{10FFFF}]/u.test(attr.value)) attr.value = plain(attr.value);
    }
  }
  for (const text of texts) {
    if (text.parentElement?.closest("code, a")) {
      text.data = plain(text.data);
      continue;
    }
    const parts: (string | Node)[] = [];
    let at = 0;
    for (const m of text.data.matchAll(TOKEN_CHARS)) {
      parts.push(text.data.slice(at, m.index));
      at = m.index + m[0].length;
      const l = link(m[0].codePointAt(0)!);
      if (!l) continue;
      const file = fileExtension(l.title);
      const found = file != null && attachment ? attachment(l.title) : null;
      if (found) {
        parts.push(attachmentNode(l, found, l.embed && IMAGE_EXTENSIONS.includes(file!)));
        continue;
      }
      const ext = l.embed ? file : null;
      if (ext != null) {
        const span = document.createElement("span");
        span.className = "embed-off";
        span.textContent = `${IMAGE_EXTENSIONS.includes(ext) ? "Image" : "File"} not available`;
        parts.push(span);
        continue;
      }
      const a = document.createElement("a");
      a.href = "#";
      a.className = exists(l.title) ? "wikilink" : "wikilink missing";
      a.dataset.wiki = l.title;
      a.textContent = wikiText(l);
      const before = parts[parts.length - 1];
      const merged = l.alias == null && typeof before === "string" ? mergeDateWords(before, l.title) : null;
      if (merged) {
        parts[parts.length - 1] = merged.before;
        a.textContent = merged.words;
      }
      parts.push(a);
    }
    parts.push(text.data.slice(at));
    text.replaceWith(...parts);
  }
}

// Footnotes as aquamarine-core (comrak) writes them: a reference is
// numbered by the first time its note is referenced, notes nobody refers
// to are left out, and a reference to no note is text.
const FOOTNOTE_REF = /^\[\^([^\]\s]+)\]/;
const NONBLANK = "(?=[ \\t]*\\S)[^\\n]*";
// A line that continues the note's paragraph without indent: not another
// note, nor a line that starts a block a paragraph cannot hold (heading,
// quote, fence, rule, list item, HTML).
const LAZY = "(?!\\[\\^[^\\]\\s]+\\]:)(?! {0,3}(?:#{1,6}(?:[ \\t]|$)|>|```|~~~|(?:[-*_][ \\t]*){3,}(?=\\n|$)|[-*+][ \\t]+\\S|1[.)][ \\t]+\\S|<))";
const FOOTNOTE_DEF = new RegExp(`^\\[\\^([^\\]\\s]+)\\]:[ \\t]*([^\\n]*(?:\\n${LAZY}${NONBLANK})*(?:\\n+(?: {4}|\\t)[^\\n]*(?:\\n${LAZY}${NONBLANK})*)*)(?:\\n|$)`);

interface FootnoteRef extends Tokens.Generic { label: string; ix?: number; refNum?: number }
interface FootnoteDef extends Tokens.Generic { label: string; tokens: Token[]; ix?: number; refs: number }

const footnoteDef: TokenizerAndRendererExtension = {
  name: "footnoteDef",
  level: "block",
  start: (src) => { const m = src.match(/(?:^|\n)\[\^[^\]\s]+\]:/); return m ? m.index! + (m[0].startsWith("\n") ? 1 : 0) : undefined; },
  tokenizer(src) {
    const m = FOOTNOTE_DEF.exec(src);
    if (!m) return undefined;
    const body = m[2].replace(/\n(?: {4}|\t)/g, "\n");
    return { type: "footnoteDef", raw: m[0], label: m[1], tokens: this.lexer.blockTokens(body, []), refs: 0 } as FootnoteDef;
  },
  renderer: () => ""
};

const footnoteRef: TokenizerAndRendererExtension = {
  name: "footnoteRef",
  level: "inline",
  start: (src) => { const i = src.indexOf("[^"); return i < 0 ? undefined : i; },
  tokenizer(src) {
    const m = FOOTNOTE_REF.exec(src);
    return m ? { type: "footnoteRef", raw: m[0], label: m[1] } as FootnoteRef : undefined;
  },
  renderer(token) {
    const t = token as FootnoteRef;
    if (t.ix == null) return escapeAttr(t.raw);
    const id = `fnref-${t.label}${t.refNum! > 1 ? `-${t.refNum}` : ""}`;
    return `<sup class="footnote-ref"><a href="#fn-${escapeAttr(t.label)}" id="${escapeAttr(id)}" data-footnote-ref>${t.ix}</a></sup>`;
  }
};

const footnotes: TokenizerAndRendererExtension = {
  name: "footnotes",
  level: "block",
  tokenizer: () => undefined,
  renderer(token) {
    let out = "<section class=\"footnotes\" data-footnotes>\n<ol>\n";
    for (const def of token.items as FootnoteDef[]) {
      const back = Array.from({ length: def.refs }, (_, i) => {
        const suffix = i ? `-${i + 1}` : "";
        return `<a href="#fnref-${escapeAttr(def.label)}${suffix}" class="footnote-backref" data-footnote-backref data-footnote-backref-idx="${def.ix}${suffix}" aria-label="Back to reference ${def.ix}${suffix}">↩${i ? `<sup class="footnote-ref">${i + 1}</sup>` : ""}</a>`;
      }).join(" ");
      let inner = this.parser.parse(def.tokens);
      inner = /<\/p>\n?$/.test(inner) ? inner.replace(/<\/p>\n?$/, ` ${back}</p>\n`) : `${inner}${back}\n`;
      out += `<li id="fn-${escapeAttr(def.label)}">\n${inner}</li>\n`;
    }
    return `${out}</ol>\n</section>\n`;
  }
};

function withFootnotes(tokens: Token[]) {
  // Notes written in a quote or list count too; each renders as nothing where it stands.
  const defs = new Map<string, FootnoteDef>();
  marked.walkTokens(tokens, (t) => {
    const key = t.type === "footnoteDef" ? (t as FootnoteDef).label.toLowerCase() : null;
    if (key != null && !defs.has(key)) defs.set(key, t as FootnoteDef);
  });
  if (!defs.size) return tokens;
  const order: FootnoteDef[] = [];
  // References are numbered in document order, those in a definition where
  // the definition stands.
  marked.walkTokens(tokens, (t) => {
    if (t.type !== "footnoteRef") return;
    const def = defs.get((t as FootnoteRef).label.toLowerCase());
    if (!def) return;
    if (def.ix == null) { order.push(def); def.ix = order.length; }
    Object.assign(t, { label: def.label, ix: def.ix, refNum: ++def.refs });
  });
  if (order.length) tokens.push({ type: "footnotes", raw: "", items: order } as Tokens.Generic);
  return tokens;
}

marked.use({
  gfm: true,
  breaks: false,
  extensions: [footnoteDef, footnoteRef, footnotes],
  hooks: { processAllTokens: withFootnotes },
  renderer: {
    link({ href, text, tokens }: Tokens.Link) {
      const ref = parseAnyRef(href);
      if (ref) return `<a href="#" class="ref" data-ref="${escapeAttr(`${ref.extensionId}/${ref.recordId}`)}">${this.parser.parseInline(tokens)}</a>`;
      const note = pathLinkName(href);
      // A link to a daily note whose words are its title reads as the day.
      const words = text.trim() === note?.trim() ? escapeAttr(linkText(note)) : this.parser.parseInline(tokens);
      if (note) return `<a href="#" class="wikilink" data-wiki="${escapeAttr(note)}">${words}</a>`;
      const label = isRawLabel(text, href) && urlLabel(href);
      return label ? `<a href="${escapeAttr(href)}" title="${escapeAttr(href)}">${escapeAttr(label)}</a>` : false;
    },
    // Obsidian's `![a dog|300](x.png)` sets the width.
    image({ href, title, text }: Tokens.Image) {
      const size = imageSize(text, false);
      if (!size) return false;
      return `<img src="${escapeAttr(href)}" alt="${escapeAttr(size.alt)}" width="${size.width}"${size.height ? ` height="${size.height}"` : ""}${title ? ` title="${escapeAttr(title)}"` : ""}>`;
    },
    blockquote({ tokens }: Tokens.Blockquote) {
      const html = this.parser.parse(tokens);
      // The title is the rest of the first line, with its markup.
      const callout = html.match(/^<p>\[!([^\]\n<]+)\][+-]?(?=[ \t\n]|<\/p>|<br>)[ \t]*((?:[^\n<]|<(?!\/p>|br>))*)/);
      if (!callout) return `<blockquote>\n${html}</blockquote>\n`;
      const kind = calloutType(unescapeAttr(callout[1]));
      const title = callout[2].trim() || escapeAttr(kind.charAt(0).toUpperCase() + kind.slice(1));
      const after = html.slice(callout[0].length);
      // The first paragraph goes on under the title unless the title ended it.
      const rest = after.startsWith("</p>") ? after.replace(/^<\/p>\s*/, "") : `<p>${after.replace(/^(<br>)?\n?/, "")}`;
      return `<div class="callout" data-callout="${escapeAttr(kind)}"><p class="callout-title">${title}</p>${rest}</div>\n`;
    },
    listitem(item: Tokens.ListItem) {
      if (!item.task) return false;
      const inner = this.parser.parse(item.tokens, !!item.loose);
      const box = `<input type="checkbox" disabled${item.checked ? " checked" : ""}> `;
      return `<li class="todo">${box}${inner.replace(/^<p>/, "").replace(/<\/p>\n?$/, "")}</li>\n`;
    }
  }
});

// What happens to an image from another server: "link" shows a link to it, so
// opening a note does not tell that server who read it and when; "drop"
// removes it (model output, where the address itself can carry note text);
// "keep" loads it (published pages, which are public anyway).
export type RemoteImages = "link" | "drop" | "keep";

function isRemote(src: string) {
  // Browsers read "/\host" as "//host".
  return !/^(data:|blob:|\/(?![/\\])|\.\.?\/)/i.test(src.trim());
}

// Only <img src> may load anything, and the code below decides which. Every
// other tag or attribute that fetches a URL without a click is removed, and
// so is style, which can fetch one and can cover the app.
const FORBID_TAGS = ["style", "form", "video", "audio", "source", "picture", "track", "svg", "math", "button", "select", "textarea"];
const FORBID_ATTR = ["style", "srcset", "sizes", "poster", "background", "ping"];

// Safe HTML for a page body. `exists(title)` says whether a wikilink target
// is a page in this workspace, so missing ones can be styled.
// `dates`: show bare ISO days in the text in the workspace's date format,
// for prose the AI wrote. `breaks`: a single line break shows as one, as
// Obsidian draws a canvas text card.
export function render(source: string, { exists = () => true, remoteImages = "link", attachment, dates = false, breaks = false }: { exists?: (title: string) => boolean; remoteImages?: RemoteImages; attachment?: AttachmentLookup | undefined; dates?: boolean; breaks?: boolean } = {}) {
  const lines = withoutFrontmatter(source).replaceAll(MARK, String.fromCharCode(0xfffd)).split("\n");
  const layout = markColumns(lines);
  const parse = (body: string[]) => { const s = settle(body.join("\n")); return { html: marked.parse(s.text, { breaks }) as string, links: s.links }; };
  let out = layout.marks ? parse(layout.lines) : null;
  const columns = out && columnsHtml(out.html, layout.marks);
  if (out && columns != null) out.html = columns;
  else out = parse(layout.marks ? withoutMarkers(lines) : lines);
  // <style> would restyle the whole app and <form> could post anywhere.
  const fragment = DOMPurify.sanitize(out.html, {
    ADD_ATTR: ["data-wiki", "data-callout", "data-ref", "data-width"], FORBID_TAGS, FORBID_ATTR, RETURN_DOM_FRAGMENT: true
  });
  // Markdown links to notes' files; wikilinks are marked as they are placed.
  for (const a of fragment.querySelectorAll<HTMLAnchorElement>("a.wikilink")) if (!exists(a.dataset.wiki!)) a.classList.add("missing");
  placeLinks(fragment, out.links, exists, attachment);
  highlightCode(fragment);
  // The task list checkbox is the only input a note has.
  for (const input of fragment.querySelectorAll("input")) {
    if (input.getAttribute("type") !== "checkbox") input.remove();
    else input.removeAttribute("src");
  }
  if (remoteImages !== "keep") {
    for (const img of fragment.querySelectorAll("img")) {
      const src = img.getAttribute("src") || "";
      if (!isRemote(src)) continue;
      if (remoteImages === "drop" || !/^https?:/i.test(src)) { img.remove(); continue; }
      const link = document.createElement("a");
      link.href = src;
      link.className = "remote-image";
      link.textContent = `Image: ${img.getAttribute("alt") || src}`;
      img.replaceWith(link);
    }
  }
  if (dates) proseDatesIn(fragment);
  const holder = document.createElement("div");
  holder.append(fragment);
  return holder.innerHTML;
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

function escapeAttr(s: string) {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function unescapeAttr(s: string) {
  return s.replace(/&quot;/g, "\"").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
}
