import { parser, GFM } from "@lezer/markdown";
import { splitFrontmatter } from "./markdown";

// Rewrites [[wikilinks]] when a note is renamed, finding them as
// aquamarine-core's markdown::parse does: wikilinks anywhere outside code
// and comments, frontmatter included. Code is code spans and fenced or
// indented code blocks in the body. A comment opens at `%%` or `<!--`
// outside frontmatter and code and closes at the next `%%` or `-->`; an
// unclosed one runs to the end.

type Range = [number, number];

const md = parser.configure(GFM);
const CODE = new Set(["FencedCode", "CodeBlock", "InlineCode"]);
const WIKILINK = /!?\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/y;
const EDGE_SPACE = /^[ \t\n\v\f\r\0]+|[ \t\n\v\f\r\0]+$/g;

function strip(s: string) {
  return s.replace(EDGE_SPACE, "");
}

// Whether `title` can be written inside [[...]]: `]`, `|` and `#` end a
// wikilink title.
export function canLink(title: string) {
  const t = strip(title);
  return t !== "" && !/[\]|#]/.test(t);
}

// The source with the wikilinks to `oldTitle` pointing at `newTitle`,
// keeping their heading, alias and embed mark. Titles match without regard
// to case. Null when nothing links to `oldTitle`. Throws when `newTitle`
// cannot be linked (see canLink).
export function renameLinks(source: string, oldTitle: string, newTitle: string): string | null {
  if (!canLink(newTitle)) throw new RangeError("A title linked to with [[...]] cannot be blank or contain ], | or #");
  const next = strip(newTitle);
  const old = strip(oldTitle).toLowerCase();
  const hits = wikilinkTitles(source).filter(([from, to]) => source.slice(from, to).toLowerCase() === old);
  if (!hits.length) return null;
  let out = "";
  let at = 0;
  for (const [from, to] of hits) {
    out += source.slice(at, from) + next;
    at = to;
  }
  return out + source.slice(at);
}

// Where each wikilink's title is written, without surrounding whitespace.
function wikilinkTitles(source: string): Range[] {
  const fmLength = splitFrontmatter(source)[0].length;
  const code = codeRanges(source.slice(fmLength), fmLength);
  const notComment = merge(fmLength ? [...code, [0, fmLength]] : code);
  const comments = scan(source, notComment, (at) => commentLength(source, at));
  const hidden = merge([...code, ...comments]);
  const titles: Range[] = [];
  scan(source, hidden, (at) => {
    WIKILINK.lastIndex = at;
    const m = WIKILINK.exec(source);
    if (!m) return null;
    const end = at + m[0].length;
    // A link that runs into code or a comment is text.
    if (hidden.some(([from, to]) => from < end && end <= to)) return null;
    const start = at + m[0].indexOf("[[") + 2;
    const raw = m[1];
    const lead = raw.length - raw.replace(/^[ \t\n\v\f\r\0]+/, "").length;
    const title = strip(raw);
    titles.push([start + lead, start + lead + title.length]);
    return m[0].length;
  });
  return titles;
}

function codeRanges(body: string, offset: number): Range[] {
  const out: Range[] = [];
  md.parse(body).iterate({
    enter(node) {
      if (!CODE.has(node.name)) return;
      out.push([node.from + offset, node.to + offset]);
      return false;
    }
  });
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
