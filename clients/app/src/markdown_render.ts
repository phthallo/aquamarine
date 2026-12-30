// Markdown to safe HTML. Apart from markdown.ts so that DOMPurify loads only
// with the screens that draw a note, not at startup.
import { marked, Renderer, Tokenizer, type Token } from "marked";
import DOMPurify from "dompurify";
import { placeLinks, settle, splitFrontmatter, withoutFrontmatter, type AttachmentLookup } from "./markdown";
import { linkText, proseDatesIn } from "./note_links";
import { MARK, columnsHtml, markColumns, withoutMarkers } from "./columns";
import { mediaCard } from "./media_card";
import { highlightCode } from "./editor/code_highlight";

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
// as [Title]; those names show without the brackets.
export function render(source: string, { exists = () => true, remoteImages = "link", attachment, dates = false, breaks = false, cited = [] }: { exists?: (title: string) => boolean; remoteImages?: RemoteImages; attachment?: AttachmentLookup | undefined; dates?: boolean; breaks?: boolean; cited?: { title: string | null }[] } = {}) {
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
