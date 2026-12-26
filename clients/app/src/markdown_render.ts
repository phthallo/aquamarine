// Markdown to safe HTML. Apart from markdown.ts so that DOMPurify loads only
// with the screens that draw a note, not at startup.
import { marked } from "marked";
import DOMPurify from "dompurify";
import { placeLinks, settle, withoutFrontmatter, type AttachmentLookup } from "./markdown";
import { proseDatesIn, proseIn } from "./note_links";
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

// Safe HTML for a page body. `exists(title)` says whether a wikilink target
// is a page in this workspace, so missing ones can be styled.
// `dates`: show bare ISO days in the text in the workspace's date format,
// for prose the AI wrote. `breaks`: a single line break shows as one, as
// Obsidian draws a canvas text card. `cited`: the notes that Ask's model names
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

// Longest first, for a title that is the start of another. The server sends
// the model a title's " as '.
function namesIn(root: ParentNode, titles: string[]) {
  const names = titles.sort((a, b) => b.length - a.length).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/"/g, "[\"']"));
  const cited = new RegExp(`\\[(${names.join("|")})\\]`, "g");
  proseIn(root, (text) => text.replace(cited, "$1"));
}
