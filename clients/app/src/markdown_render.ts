// Markdown to safe HTML. Apart from markdown.ts so that DOMPurify loads only
// with the screens that draw a note, not at startup.
import { marked, Renderer } from "marked";
import DOMPurify from "dompurify";
import { placeLinks, settle, withoutFrontmatter, type AttachmentLookup } from "./markdown";
import { proseDatesIn } from "./note_links";
import { MARK, columnsHtml, markColumns, withoutMarkers } from "./columns";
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

// HTML in the Markdown as the text it is, but for the marks that `settle` sets.
const asText = new Renderer();
asText.html = ({ text }) => (/^<\/?mark>$/.test(text) ? text : text.replace(/&/g, "&amp;").replace(/</g, "&lt;"));

// Safe HTML for a page body. `exists(title)` says whether a wikilink target
// is a page in this workspace, so missing ones can be styled.
// `dates`: show bare ISO days in the text in the workspace's date format,
// for prose the AI wrote. `breaks`: a single line break shows as one, as
// Obsidian draws a canvas text card. `cited`: the sources that Ask's model names
// as [Title]; those names show without the brackets.
// `html`: false shows HTML in the text instead of reading it.
export function render(source: string, { exists = () => true, remoteImages = "link", attachment, dates = false, breaks = false, cited = [], html = true }: { exists?: (title: string) => boolean; remoteImages?: RemoteImages; attachment?: AttachmentLookup | undefined; dates?: boolean; breaks?: boolean; cited?: { title: string | null }[]; html?: boolean } = {}) {
  const lines = withoutFrontmatter(source).replaceAll(MARK, String.fromCharCode(0xfffd)).split("\n");
  const layout = markColumns(lines);
  const parse = (body: string[]) => { const s = settle(body.join("\n")); return { html: marked.parse(s.text, { breaks, ...(!html && { renderer: asText }) }) as string, links: s.links }; };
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
