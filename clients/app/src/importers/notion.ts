// A Notion export ("Markdown & CSV", a zip, maybe of zips). Every page is
// "<title> <32 hex id>.md", its subpages in a folder of the same name. The id
// is dropped; the title is the page's first heading, which the file name may
// have shortened. Links between pages become wikilinks, images and files
// attachments, and a database row's property lines its frontmatter.
import { setProperties } from "../markdown";
import { MAX_NOTE_BYTES, baseName, clip, decodeLines, extensionOf } from "./source";
import { emptyPreview, type Importer, type SourceFile } from "./types";

const ID = /\s+[0-9a-f]{32}$/i;
const IMAGE = /^(png|jpe?g|gif|webp|avif|bmp|svg)$/;

// "Plan 0b1c…" to "Plan".
const stem = (name: string) => name.replace(/\.(md|csv)$/i, "").replace(/_all$/, "").replace(ID, "").trim();
const dirOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

// `href` from a note in `dir`, as a path from the export's root.
function resolve(dir: string, href: string) {
  let decoded: string;
  try { decoded = decodeURIComponent(href); } catch { decoded = href; }
  const parts = (dir + decoded.normalize("NFC")).split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "..") out.pop();
    else if (part !== "." && part !== "") out.push(part);
  }
  return out.join("/");
}

// Property lines right under the title of a database row: "Status: Done".
const PROPERTY = /^([^:\n#>*\-|[][^:\n]{0,60}):\s(.*)$/;

function properties(text: string) {
  const lines = text.split("\n");
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  const found: [string, string][] = [];
  for (; i < lines.length; i++) {
    const m = PROPERTY.exec(lines[i]);
    if (!m) break;
    found.push([m[1].trim(), m[2].trim()]);
  }
  if (!found.length || (i < lines.length && lines[i].trim())) return { props: [], rest: text };
  return { props: found, rest: lines.slice(i).join("\n").replace(/^\n+/, "") };
}

export const notion: Importer = {
  id: "notion",
  name: "Notion",
  detect: (source) => {
    const named = source.files.filter((f) => /\.(md|csv)$/i.test(f.path) && ID.test(baseName(f.path).replace(/\.(md|csv)$/i, "").replace(/_all$/, "")));
    return named.length ? 3 : 0;
  },
  preview(source) {
    const preview = emptyPreview("Notion");
    preview.rejected.push(...source.rejected);
    const pages = source.files.filter((f) => extensionOf(f.path) === "md");
    const byPath = new Map(source.files.map((f) => [f.path.toLowerCase(), f]));
    // A database is a .csv beside a folder of its rows.
    const databases = new Set(source.files.filter((f) => extensionOf(f.path) === "csv").map((f) => f.path.replace(/(_all)?\.csv$/i, "").toLowerCase()));
    const read = new Map<string, { file: SourceFile; text: string; title: string }>();
    for (const file of pages) {
      if (file.bytes.length > MAX_NOTE_BYTES) { preview.rejected.push({ path: file.path, reason: "too-large" }); continue; }
      const text = decodeLines(file.bytes);
      if (text == null) { preview.rejected.push({ path: file.path, reason: "not-text" }); continue; }
      const heading = /^#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*(?:\n|$)/.exec(text);
      const title = clip(heading?.[1] ?? stem(baseName(file.path)));
      if (!title) { preview.rejected.push({ path: file.path, reason: "no-title" }); continue; }
      read.set(file.path.toLowerCase(), { file, text: heading ? text.slice(heading[0].length) : text, title });
    }
    // A folder's name is the title of the page it holds the subpages of.
    const folderName = (dirPath: string) => read.get(`${dirPath}.md`.toLowerCase())?.title ?? clip(stem(baseName(dirPath)));
    const used = new Set<string>();
    for (const { file, text, title } of read.values()) {
      const dir = dirOf(file.path);
      const segments = dir.split("/").filter(Boolean);
      const folders = segments.map((_, i) => folderName(segments.slice(0, i + 1).join("/")));
      let body = text.replace(/(!?)\[([^\]\n]*)\]\(([^)\s]+)\)/g, (whole, bang: string, label: string, href: string) => {
        if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("#")) return whole;
        const target = resolve(dir, href);
        const ext = extensionOf(target);
        if (ext === "md") {
          const page = read.get(target.toLowerCase());
          const name = page?.title ?? clip(stem(baseName(target)));
          return label && label !== name ? `[[${name}|${label}]]` : `[[${name}]]`;
        }
        if (ext === "csv") return `[[${folderName(target.replace(/(_all)?\.csv$/i, ""))}]]`;
        if (!byPath.has(target.toLowerCase())) return whole;
        used.add(target.toLowerCase());
        return IMAGE.test(ext) || bang ? `![[${target}]]` : `[[${target}|${label || baseName(target)}]]`;
      });
      if (databases.has(dir.replace(/\/$/, "").toLowerCase())) {
        const { props, rest } = properties(body);
        if (props.length) {
          const patch: Record<string, string | string[]> = {};
          for (const [key, value] of props) {
            if (/^tags?$/i.test(key)) patch.tags = value.split(",").map((t) => t.trim().replace(/\s+/g, "-")).filter(Boolean);
            else patch[key.replace(/\s+/g, "_").toLowerCase()] = value;
          }
          body = setProperties(rest, patch);
        }
      }
      preview.notes.push({ path: file.path, folders, title, body: body.replace(/^\n+/, "") });
    }
    for (const file of source.files) {
      if (used.has(file.path.toLowerCase())) preview.attachments.push(file);
    }
    preview.notes.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return preview;
  }
};
