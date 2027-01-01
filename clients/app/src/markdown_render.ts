// Markdown to safe HTML. Apart from markdown.ts so that this and DOMPurify load
// only with the screens that draw a note, not at startup.
import { marked, Renderer, Tokenizer, type Token, type Tokens, type TokenizerAndRendererExtension } from "marked";
import DOMPurify from "dompurify";
import { fileExtension, fileSize, IMAGE_EXTENSIONS, settle, splitFrontmatter, stripEdges, TOKEN_BASE, TOKEN_CHARS, wikiText, withoutFrontmatter, type AttachmentLookup, type WikiMatch } from "./markdown";
import { linkText, pathLinkName } from "./note_links";
import { mergeDateWords, proseDatesIn } from "./note_dates";
import { parseAnyRef } from "./references";
import { isRawLabel, urlLabel } from "./link_label";
import { calloutType } from "./callout";
import { imageSize } from "./image_size";
import { MARK, columnsHtml, markColumns, withoutMarkers } from "./columns";
import { mediaCard } from "./media_card";
import { highlightCode } from "./editor/code_highlight";
import "./styles/later/note_text.css";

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
  if (l.embed) a.dataset.embed = "";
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

// Footnotes as aquamarine-core (comrak) writes them: a note is numbered by
// the first reference to it, the text's references before those in the notes,
// notes nobody refers to are left out, and a reference to no note is text.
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
  // The note each reference in one stands in: the innermost, which is walked last.
  const within = new Map<Token, FootnoteDef>();
  marked.walkTokens(tokens, (t) => {
    if (t.type !== "footnoteDef") return;
    const def = t as FootnoteDef;
    const key = def.label.toLowerCase();
    if (!defs.has(key)) defs.set(key, def);
    marked.walkTokens(def.tokens, (ref) => { if (ref.type === "footnoteRef") within.set(ref, def); });
  });
  if (!defs.size) return tokens;
  const order: FootnoteDef[] = [];
  const number = (from: Token[], note?: FootnoteDef) => marked.walkTokens(from, (t) => {
    if (t.type !== "footnoteRef" || within.get(t) !== note) return;
    const def = defs.get((t as FootnoteRef).label.toLowerCase());
    if (!def) return;
    if (def.ix == null) { order.push(def); def.ix = order.length; }
    Object.assign(t, { label: def.label, ix: def.ix, refNum: ++def.refs });
  });
  number(tokens);
  // Goes on over the notes it adds.
  for (const def of order) number(def.tokens, def);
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

function escapeAttr(s: string) {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

function unescapeAttr(s: string) {
  return s.replace(/&quot;/g, "\"").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
}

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
// Obsidian draws a canvas text card. `cited`: the sources that Ask's model names
// as [Title]; those names show without the brackets. `drawings`: the drawings
// kept in a note are marked for showDrawings (drawing/show.tsx), which has to
// be on the element. Without it their words show, but not the ids of notes.
export function render(source: string, { exists = () => true, remoteImages = "link", attachment, dates = false, breaks = false, cited = [], drawings = false }: { exists?: (title: string) => boolean; remoteImages?: RemoteImages; attachment?: AttachmentLookup | undefined; dates?: boolean; breaks?: boolean; cited?: { title: string | null }[]; drawings?: boolean } = {}) {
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
  for (const a of fragment.querySelectorAll<HTMLElement>("a.attachment-link[data-embed]")) {
    const card = mediaCard(attachment?.(a.dataset.attachment ?? "") ?? null);
    if (card) a.replaceWith(card);
  }
  for (const code of fragment.querySelectorAll("pre > code.language-drawing")) {
    if (!drawings) { code.textContent = code.textContent!.replace(/^simulation:/.test(code.textContent!) ? /^(from your notes|code):.*\n?/gm : /^from your notes:.*\n?/gm, ""); continue; }
    const place = document.createElement("div");
    place.className = "note-drawing";
    code.parentElement!.replaceWith(place);
    place.append(code.parentElement!);
  }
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
  if (cited.length) namesIn(fragment, cited.map((p) => p.title?.trim() || "Untitled"));
  if (dates) proseDatesIn(fragment);
  const holder = document.createElement("div");
  holder.append(fragment);
  return holder.innerHTML;
}

const BLOCKS = "p, li, td, th, h1, h2, h3, h4, h5, h6, blockquote, div, pre";

// The text a title shows as once its own Markdown is drawn.
function drawn(title: string) {
  return DOMPurify.sanitize(marked.parseInline(title) as string, { RETURN_DOM_FRAGMENT: true }).textContent ?? "";
}

// Takes the brackets off the names, with a comma between two side by side. A
// title's Markdown and a line's end split a name over text nodes, so each
// block's text is read as one. Longest first, for a title that is the start of
// another. The server sends the model a title's " as ', and its <> as ‹›. A
// bracket right after a word is code or a footnote ("arr[0]"), not a name.
function namesIn(root: ParentNode, titles: string[]) {
  const names = [...new Set(titles.flatMap((t) => [t, drawn(t).trim()]))].filter(Boolean).sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/["']/g, "[\"']").replace(/</g, "[<‹]").replace(/>/g, "[>›]").replace(/\s+/g, "\\s+"));
  const name = `\\[(?:${names.join("|")})\\]`;
  const cited = new RegExp(`(?<![\\w$)\\]])${name}(?:\\s*${name})*`, "g");
  const blocks: Text[][] = [];
  let last: Element | null | undefined;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const block = n.parentElement?.closest(BLOCKS) ?? null;
    if (block !== last) blocks.push([]);
    last = block;
    blocks.at(-1)!.push(n);
  }
  for (const nodes of blocks) {
    const text = nodes.map((n) => n.data).join("");
    const edits: [at: number, put: string][] = [];
    for (const run of text.matchAll(cited)) {
      for (const one of run[0].matchAll(new RegExp(name, "g"))) {
        const end = one.index + one[0].length;
        const next = run[0][end];
        edits.push([run.index + one.index, ""], [run.index + end - 1, next == null ? "" : next === "[" ? ", " : ","]);
      }
    }
    // From the end, so the places before stay right.
    for (const [at, put] of edits.reverse()) {
      let from = 0;
      const node = nodes.find((n) => at < from + n.length || !(from += n.length))!;
      if (!node.parentElement?.closest("code, pre, a, kbd")) node.replaceData(at - from, 1, put);
    }
  }
}

const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

// HTML, images and the definitions of links are the text they are written as,
// and so is a link that has a title or nothing to press.
const noDefinitions = new Tokenizer();
noDefinitions.def = () => undefined;
const asText = new Renderer();
asText.html = ({ text }) => escaped(text);
asText.image = ({ raw }) => escaped(raw);
asText.link = function ({ raw, href, title, text, tokens }) {
  if (title || !/[\p{L}\p{N}\p{S}]/u.test(text.replace(/&#?\w+;|\p{Default_Ignorable_Code_Point}|\u2800/gu, ""))) return escaped(raw);
  const address = raw.startsWith("[") ? ` title="${escaped(href)}"` : "";
  return `<a href="${escaped(href)}"${address}>${this.parser.parseInline(tokens)}</a>`;
};

const MARKS = /^(?:[ \t>]*(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t])?)+/gm;
const LETTER = /[\p{L}\p{N}\p{So}]/gu;

// With "&amp;" as the character it stands for. "&word;" stands for none.
const decoded = (text: string) => text.replace(/&#?\w+;/g, (code) => {
  const box = document.createElement("textarea");
  box.innerHTML = code;
  return box.value;
});

// Whether a block shows fewer of some letter or symbol than its source has.
// The numbers of a list, a ticked box and a code block's language, when it is
// one short word, don't count as hidden, and neither does the address of a link.
function hides(block: Token, drawn: DocumentFragment) {
  const left = new Map<string, number>();
  const count = (text: string, by: number) => { for (const [c] of decoded(text).matchAll(LETTER)) left.set(c, (left.get(c) ?? 0) + by); };
  count(block.raw.replace(MARKS, ""), 1);
  void marked.walkTokens([block], (t) => { if (t.type === "code" && /^[a-z\d+#]{1,12}$/i.test(t.lang ?? "")) count(t.lang, -1); });
  count(drawn.textContent ?? "", -1);
  for (const a of drawn.querySelectorAll("a[href][title]")) count(a.getAttribute("title")!, -1);
  return [...left.values()].some((n) => n > 0);
}

// Two or more characters with no width, one that turns the text around, or one
// that stands for a letter nobody sees. An emoji's own two are left.
const UNSEEN = /[\0-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202d\u202e]|(?!\ufe0f\u200d\p{Extended_Pictographic})\p{Default_Ignorable_Code_Point}{2,}|[\u{e0000}-\u{e007f}]/gu;
const seen = (run: string) => [...run].map((c) => c.codePointAt(0)! - 0xe0000).filter((n) => n >= 0x20 && n < 0x7f).map((n) => String.fromCharCode(n)).join("") || "\ufffd";

// Safe HTML for a message that agents read too. They read its source, so all of
// it shows: a block that would hide some of its words is its source.
export function renderMessage(source: string) {
  const options = { ...marked.defaults, breaks: true, renderer: asText, tokenizer: noDefinitions };
  const [front, body] = splitFrontmatter(source);
  const out = document.createElement("div");
  const asWritten = (text: string) => {
    const p = document.createElement("p");
    p.className = "as-written";
    p.textContent = text.trimEnd();
    out.append(p);
  };
  try {
    if (front) asWritten(front);
    for (const block of marked.lexer(body, options)) {
      const drawn = DOMPurify.sanitize(marked.parser([block], options), { FORBID_TAGS, FORBID_ATTR, RETURN_DOM_FRAGMENT: true });
      if (hides(block, drawn)) asWritten(block.raw);
      else out.append(drawn);
    }
  } catch {
    // Thousands of quotes or lists in each other are too deep for marked.
    out.replaceChildren();
    asWritten(source);
  }
  const walker = document.createTreeWalker(out, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) texts.push(n as Text);
  for (const text of texts) {
    text.data = text.data.replace(UNSEEN, seen);
    if (text.parentElement!.closest("code, a, .as-written")) continue;
    const parts: (string | Node)[] = [];
    let at = 0;
    for (const link of text.data.matchAll(/(?<!!)\[\[([^[\]|#\n]+)(#[^[\]|\n]*)?(?:\|([^[\]\n]*))?\]\]/g)) {
      const a = document.createElement("a");
      a.href = "#";
      a.className = "wikilink";
      a.dataset.wiki = link[1]!.trim();
      a.textContent = linkText(a.dataset.wiki, link[3]);
      parts.push(text.data.slice(at, link.index), a);
      // With other words, or a heading, where it leads is beside it.
      if (link[2] || link[3]) parts.push(` (${link[1]!.trim()}${link[2] ?? ""})`);
      at = link.index + link[0].length;
    }
    if (parts.length) text.replaceWith(...parts, text.data.slice(at));
  }
  highlightCode(out);
  proseDatesIn(out);
  return out.innerHTML;
}
