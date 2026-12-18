// A Logseq graph folder or zip: `pages/` and `journals/` of Markdown
// outlines, `assets/` of files. Pages go in a "Logseq" folder, a namespace
// ("Work/Plans", saved as "Work___Plans.md") as folders inside it; journals
// become daily notes. Page properties ("tags:: a, b") become frontmatter,
// task markers checkboxes, block references the text they point at.
import { setProperties } from "../markdown";
import { MAX_NOTE_BYTES, baseName, clip, decodeLines, extensionOf } from "./source";
import { emptyPreview, type Importer } from "./types";

export const LOGSEQ_FOLDER = "Logseq";

const JOURNAL = /^(\d{4})[_-](\d{2})[_-](\d{2})\.md$/;
const PAGE_PROPERTY = /^([A-Za-z][\w-]*)::\s?(.*)$/;
const BLOCK_PROPERTY = /^\s*(?:-\s+)?(id|collapsed|heading|background-color|card-[\w-]+)::.*\n?/gm;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const MARKER = /^(\s*-\s+)(TODO|DOING|NOW|LATER|WAITING|DONE|CANCELED|CANCELLED)\s+/gm;

// Inside the graph, wherever it sits in the zip.
const graphPath = (path: string) => /(^|\/)(pages|journals|assets)\/.*/.exec(path)?.[0].replace(/^\//, "") ?? null;

// "Work___Plans" (or the older "Work%2FPlans") to ["Work", "Plans"].
function pageName(file: string) {
  let name = file.replace(/\.md$/i, "");
  try { name = decodeURIComponent(name); } catch { /* kept as written */ }
  return name.split(/___|\//).map((s) => clip(s)).filter(Boolean);
}

const listValue = (value: string) => value.split(",").map((v) => v.trim().replace(/^\[\[(.*)\]\]$/, "$1").replace(/^#/, "")).filter(Boolean);

export const logseq: Importer = {
  id: "logseq",
  name: "Logseq",
  detect: (source) => {
    const md = source.files.filter((f) => extensionOf(f.path) === "md");
    if (source.files.some((f) => /(^|\/)logseq\/config\.edn$/.test(f.path))) return 4;
    return md.some((f) => /(^|\/)(pages|journals)\//.test(f.path)) && md.some((f) => /^\s*-\s|::/m.test(new TextDecoder().decode(f.bytes.subarray(0, 2000)))) ? 2 : 0;
  },
  preview(source) {
    const preview = emptyPreview("Logseq");
    preview.rejected.push(...source.rejected);
    const read: { path: string; text: string; journal: string | null; names: string[] }[] = [];
    // Each block's text by its `id::`, for ((references)) to it.
    const blocks = new Map<string, string>();
    const blockWithId = new RegExp(`^\\s*-\\s+(.*)\\n(?:\\s+.*\\n)*?\\s+id::\\s*(${UUID})`, "gim");
    for (const file of source.files) {
      const inGraph = graphPath(file.path);
      if (!inGraph) continue;
      if (inGraph.startsWith("assets/")) { preview.attachments.push(file); continue; }
      if (extensionOf(file.path) !== "md") continue;
      if (file.bytes.length > MAX_NOTE_BYTES) { preview.rejected.push({ path: file.path, reason: "too-large" }); continue; }
      const text = decodeLines(file.bytes);
      if (text == null) { preview.rejected.push({ path: file.path, reason: "not-text" }); continue; }
      const day = inGraph.startsWith("journals/") ? JOURNAL.exec(baseName(file.path)) : null;
      const names = day ? [] : pageName(baseName(file.path));
      if (!day && !names.length) { preview.rejected.push({ path: file.path, reason: "no-title" }); continue; }
      // A referenced task shows its text without its marker, as Logseq shows it.
      for (const m of text.matchAll(blockWithId)) blocks.set(m[2].toLowerCase(), m[1].replace(/^(TODO|DOING|NOW|LATER|WAITING|DONE|CANCELED|CANCELLED)\s+/, "").trim());
      read.push({ path: file.path, text, journal: day ? `${day[1]}-${day[2]}-${day[3]}` : null, names });
    }
    const blockText = (id: string) => blocks.get(id.toLowerCase()) ?? "";
    for (const { path, text, journal, names } of read) {
      const lines = text.split("\n");
      const props: Record<string, string | string[]> = {};
      let title = journal ?? names[names.length - 1];
      let i = 0;
      for (; i < lines.length; i++) {
        const m = PAGE_PROPERTY.exec(lines[i].replace(/^-\s+/, ""));
        if (!m) break;
        const key = m[1].toLowerCase();
        if (key === "title") title = clip(m[2]).split("/").pop()!.trim() || title;
        else if (key === "tags") props.tags = listValue(m[2]);
        else if (key === "alias") props.aliases = listValue(m[2]);
        else props[key] = m[2].trim();
      }
      let body = lines.slice(i).join("\n").replace(/^\n+/, "")
        .replace(BLOCK_PROPERTY, "")
        .replace(new RegExp(`\\{\\{embed \\(\\((${UUID})\\)\\)\\}\\}`, "gi"), (_, id: string) => blockText(id))
        .replace(/\{\{embed \[\[([^\]]+)\]\]\}\}/g, (_, name: string) => `![[${name.split("/").pop()}]]`)
        .replace(new RegExp(`\\(\\((${UUID})\\)\\)`, "gi"), (_, id: string) => blockText(id))
        .replace(/#\[\[([^\]]+)\]\]/g, (_, tag: string) => `#${tag.trim().replace(/\s+/g, "-")}`)
        .replace(/\[\[([^\]|]+\/[^\]|]+)\]\]/g, (_, name: string) => `[[${name.split("/").pop()!.trim()}]]`)
        .replace(/!\[([^\]]*)\]\((?:\.\.\/)+assets\/([^)\s]+)\)/g, (_, _alt: string, file: string) => `![[assets/${file}]]`)
        .replace(MARKER, (_, lead: string, marker: string) => `${lead}[${/DONE|CANCEL/.test(marker) ? "x" : " "}] `);
      if (Object.keys(props).length) body = setProperties(body, props);
      if (journal) preview.notes.push({ path, folders: [], daily: true, title, body });
      else preview.notes.push({ path, folders: [LOGSEQ_FOLDER, ...names.slice(0, -1)], title, body });
    }
    return preview;
  }
};
