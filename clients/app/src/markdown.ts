import { marked, type Tokens } from "marked";
import DOMPurify from "dompurify";
import { parseReference } from "./references";
import { isRawLabel, urlLabel } from "./link_label";
import { MARK, columnsHtml, markColumns, withoutMarkers } from "./columns";

// Obsidian-flavoured Markdown: frontmatter, [[wikilinks]], ==highlights==,
// #tags and > [!type] callouts on top of GitHub Markdown. The server renders
// the same syntax with its own renderer.

const FRONTMATTER = /^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/;
const WIKILINK = /(!?)\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g;
const HIGHLIGHT = /==([^=\n]+)==/g;
const CALLOUT = /^(\s*>\s*)\[!([a-z]+)\][+-]?[ \t]*(.*)$/i;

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

// Plain CommonMark: wikilinks become links with the `wiki:` scheme and
// callouts become quotes whose first line carries the type.
function toCommonMark(lines: string[]) {
  return lines.map((line) => {
    const callout = line.match(CALLOUT);
    if (callout) return `${callout[1]}[!${callout[2].toLowerCase()}] ${callout[3].trim()}`;
    return line
      .replace(WIKILINK, (_, _embed: string, title: string, label: string | undefined) => {
        const target = title.trim();
        const text = (label ?? target).trim() || target;
        return `[${text}](wiki:${encodeURIComponent(target)})`;
      })
      .replace(HIGHLIGHT, "<mark>$1</mark>");
  }).join("\n");
}

marked.use({
  gfm: true,
  breaks: false,
  renderer: {
    link({ href, text, tokens }: Tokens.Link) {
      const ref = parseReference(href);
      if (ref) return `<a href="#" class="ref" data-ref="${escapeAttr(`${ref.extensionId}/${ref.recordId}`)}">${this.parser.parseInline(tokens)}</a>`;
      if (!href.startsWith("wiki:")) {
        const label = isRawLabel(text, href) && urlLabel(href);
        return label ? `<a href="${escapeAttr(href)}" title="${escapeAttr(href)}">${escapeAttr(label)}</a>` : false;
      }
      const title = decodeURIComponent(href.slice(5));
      return `<a href="#" class="wikilink" data-wiki="${escapeAttr(title)}">${text}</a>`;
    },
    blockquote({ tokens }: Tokens.Blockquote) {
      const html = this.parser.parse(tokens);
      // The title is the rest of the first line, with its markup.
      const callout = html.match(/^<p>\[!([a-z]+)\][ \t]*((?:[^\n<]|<(?!\/p>|br>))*)/);
      if (!callout) return `<blockquote>\n${html}</blockquote>\n`;
      const kind = callout[1];
      const title = callout[2].trim() || kind[0].toUpperCase() + kind.slice(1);
      const after = html.slice(callout[0].length);
      // The first paragraph goes on under the title unless the title ended it.
      const rest = after.startsWith("</p>") ? after.replace(/^<\/p>\s*/, "") : `<p>${after.replace(/^(<br>)?\n?/, "")}`;
      return `<div class="callout" data-callout="${kind}"><p class="callout-title">${title}</p>${rest}</div>\n`;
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
export function render(source: string, { exists = () => true, remoteImages = "link" }: { exists?: (title: string) => boolean; remoteImages?: RemoteImages } = {}) {
  const lines = withoutFrontmatter(source).replaceAll(MARK, String.fromCharCode(0xfffd)).split("\n");
  const layout = markColumns(lines);
  const html = (layout.marks ? columnsHtml(marked.parse(toCommonMark(layout.lines)) as string, layout.marks) : null)
    ?? marked.parse(toCommonMark(layout.marks ? withoutMarkers(lines) : lines)) as string;
  // <style> would restyle the whole app and <form> could post anywhere.
  const fragment = DOMPurify.sanitize(html, {
    ADD_ATTR: ["data-wiki", "data-callout", "data-ref", "data-width"], FORBID_TAGS, FORBID_ATTR, RETURN_DOM_FRAGMENT: true
  });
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
  const holder = document.createElement("div");
  holder.append(fragment);
  return holder.innerHTML.replace(/<a href="#" class="wikilink" data-wiki="([^"]*)"/g, (m, title: string) =>
    exists(unescapeAttr(title)) ? m : `<a href="#" class="wikilink missing" data-wiki="${title}"`);
}

// Same rule as Page::TAG on the server.
const TAG = /(?<![\w/&#])#(?=[\w/-]*[^\d\W])([\p{L}\p{N}_][\p{L}\p{N}_/-]*)/gu;

function list(value: string | undefined) {
  return (value ?? "").split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
}

// What the server parses from a body (Page#apply_frontmatter), for a body
// it cannot read because the device encrypted it.
export function derivedFields(source: string) {
  const props = properties(source);
  const links = [...new Set([...source.matchAll(WIKILINK)].map((m) => m[2].trim()).filter(Boolean))];
  const code = withoutFrontmatter(source).replace(/```[\s\S]*?```|`[^`]*`/g, "");
  const inline = [...code.matchAll(TAG)].map((m) => m[1]);
  const tags = [...new Set([...list(props.tags ?? props.tag).map((t) => t.replace(/^#/, "")), ...inline].filter(Boolean))];
  return {
    links, tags, aliases: [...new Set(list(props.aliases ?? props.alias))],
    category: props.category?.replace(/^["']|["']$/g, "") || null, date: props.date?.replace(/^["']|["']$/g, "") || null
  };
}

// Titles this page links to, without headings and aliases.
export function linkTargets(source: string) {
  const out = new Set<string>();
  for (const m of withoutFrontmatter(source).matchAll(WIKILINK)) out.add(m[2].trim().toLowerCase());
  return out;
}

// Words as a reader sees them: a link counts by its label.
export function wordCount(source: string) {
  return withoutFrontmatter(source)
    .replace(WIKILINK, (_, _embed: string, title: string, label: string | undefined) => (label ?? title).trim())
    .split(/\s+/).filter(Boolean).length;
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
