import { marked } from "marked";
import DOMPurify from "dompurify";

// Obsidian-flavoured Markdown: frontmatter, [[wikilinks]], ==highlights==,
// #tags and > [!type] callouts on top of GitHub Markdown. The server renders
// the same syntax with its own renderer.

const FRONTMATTER = /^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/;
const WIKILINK = /(!?)\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g;
const HIGHLIGHT = /==([^=\n]+)==/g;
const CALLOUT = /^(\s*>\s*)\[!([a-z]+)\][+-]?[ \t]*(.*)$/i;

// Frontmatter keys and values, or an empty object when there is none.
export function properties(source) {
  const out = {};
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
function frontmatterEntries(source) {
  const match = source.match(FRONTMATTER);
  if (!match) return [];
  const entries = [];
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

export function withoutFrontmatter(source) {
  return source.replace(FRONTMATTER, "");
}

// The body with these frontmatter keys set: a list writes `[a, b]`, an
// empty value removes the key, other keys keep their lines. A body with no
// frontmatter gets a block when any value is set.
export function setProperties(source, patch) {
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

// Plain CommonMark: wikilinks become links with the `wiki:` scheme and
// callouts become quotes whose first line carries the type.
function toCommonMark(source) {
  return withoutFrontmatter(source).split("\n").map((line) => {
    const callout = line.match(CALLOUT);
    if (callout) return `${callout[1]}[!${callout[2].toLowerCase()}] ${callout[3].trim()}`;
    return line
      .replace(WIKILINK, (_, embed, title, label) => {
        const target = title.trim();
        const text = (label ?? target).trim() || target;
        return `[${text}](wiki:${encodeURIComponent(target)})`;
      })
      .replace(HIGHLIGHT, "<mark>$1</mark>");
  }).join("\n");
}

const renderer = {
  link({ href, text }) {
    if (!href.startsWith("wiki:")) return false;
    const title = decodeURIComponent(href.slice(5));
    return `<a href="#" class="wikilink" data-wiki="${escapeAttr(title)}">${text}</a>`;
  },
  blockquote({ tokens }) {
    const html = this.parser.parse(tokens);
    const callout = html.match(/^<p>\[!([a-z]+)\]\s*([^\n<]*)\n?/);
    if (!callout) return `<blockquote>\n${html}</blockquote>\n`;
    const kind = callout[1];
    const title = callout[2].trim() || kind[0].toUpperCase() + kind.slice(1);
    const rest = html.slice(callout[0].length).replace(/^<\/p>\s*/, "");
    return `<div class="callout" data-callout="${kind}"><p class="callout-title">${title}</p>${rest.startsWith("<") ? rest : `<p>${rest}`}</div>\n`;
  },
  listitem(item) {
    if (!item.task) return false;
    const inner = this.parser.parse(item.tokens, !!item.loose);
    const box = `<input type="checkbox" disabled${item.checked ? " checked" : ""}> `;
    return `<li class="todo">${box}${inner.replace(/^<p>/, "").replace(/<\/p>\n?$/, "")}</li>\n`;
  }
};

marked.use({ gfm: true, breaks: false, renderer });

// Safe HTML for a page body. `exists(title)` says whether a wikilink target
// is a page in this workspace, so missing ones can be styled.
export function render(source, { exists = () => true } = {}) {
  const html = DOMPurify.sanitize(marked.parse(toCommonMark(source)), { ADD_ATTR: ["data-wiki", "data-callout"] });
  return html.replace(/<a href="#" class="wikilink" data-wiki="([^"]*)"/g, (m, title) =>
    exists(unescapeAttr(title)) ? m : `<a href="#" class="wikilink missing" data-wiki="${title}"`);
}

// The headings of a body, for the outline.
// Titles this page links to, without headings and aliases.
export function linkTargets(source) {
  const out = new Set();
  for (const m of withoutFrontmatter(source).matchAll(WIKILINK)) out.add(m[2].trim().toLowerCase());
  return out;
}

// Words as a reader sees them: a link counts by its label.
export function wordCount(source) {
  return withoutFrontmatter(source)
    .replace(WIKILINK, (_, embed, title, label) => (label ?? title).trim())
    .split(/\s+/).filter(Boolean).length;
}

export function outline(source) {
  const out = [];
  let inFence = false;
  for (const line of withoutFrontmatter(source).split("\n")) {
    if (/^\s*```/.test(line)) inFence = !inFence;
    if (inFence) continue;
    const m = line.match(/^(#{1,3})\s+(.+?)\s*#*\s*$/);
    if (m) out.push({ level: m[1].length, text: m[2] });
  }
  return out;
}

function escapeAttr(s) {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function unescapeAttr(s) {
  return s.replace(/&quot;/g, "\"").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
}
