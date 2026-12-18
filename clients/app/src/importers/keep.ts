// Google Keep from Google Takeout: a .json file per note (with an .html copy,
// which is left out). Notes go in a "Keep" folder, archived ones in
// "Keep/Archive"; trashed ones are skipped. A list becomes checkboxes,
// labels tags, attached images attachments shown in the note.
import { setProperties } from "../markdown";
import { MAX_NOTE_BYTES, baseName, clip, decodeText, extensionOf, ymd } from "./source";
import { emptyPreview, type Importer } from "./types";

export const KEEP_FOLDER = "Keep";

interface KeepNote {
  title?: string;
  textContent?: string;
  listContent?: { text?: string; isChecked?: boolean }[];
  labels?: { name?: string }[];
  attachments?: { filePath?: string }[];
  isTrashed?: boolean;
  isArchived?: boolean;
  isPinned?: boolean;
  createdTimestampUsec?: number;
  userEditedTimestampUsec?: number;
}

const isKeep = (value: unknown): value is KeepNote =>
  !!value && typeof value === "object" && !Array.isArray(value) && ("textContent" in value || "listContent" in value) && ("userEditedTimestampUsec" in value || "createdTimestampUsec" in value);

function parse(bytes: Uint8Array): unknown {
  const text = decodeText(bytes);
  if (text == null) return undefined;
  try { return JSON.parse(text); } catch { return undefined; }
}

// A title for a note without one: its first line, as Keep shows it.
const firstLine = (text: string) => clip(text.split("\n").find((l) => l.trim()) ?? "", 60);

export const keep: Importer = {
  id: "keep",
  name: "Google Keep",
  detect: (source) => {
    const json = source.files.filter((f) => extensionOf(f.path) === "json");
    if (json.some((f) => /(^|\/)Keep\//.test(f.path) && isKeep(parse(f.bytes)))) return 4;
    return json.slice(0, 5).some((f) => isKeep(parse(f.bytes))) ? 3 : 0;
  },
  preview(source) {
    const preview = emptyPreview("Google Keep");
    preview.rejected.push(...source.rejected);
    const byName = new Map(source.files.map((f) => [baseName(f.path).toLowerCase(), f]));
    for (const file of source.files) {
      if (extensionOf(file.path) !== "json") continue;
      if (file.bytes.length > MAX_NOTE_BYTES) { preview.rejected.push({ path: file.path, reason: "too-large" }); continue; }
      const note = parse(file.bytes);
      if (note === undefined) { preview.rejected.push({ path: file.path, reason: "not-json" }); continue; }
      if (!isKeep(note)) continue;
      if (note.isTrashed) { preview.rejected.push({ path: file.path, reason: "trashed" }); continue; }
      const text = (note.textContent ?? "").replace(/\r\n?/g, "\n");
      const items = (note.listContent ?? []).filter((i) => i.text?.trim()).map((i) => `- [${i.isChecked ? "x" : " "}] ${i.text!.trim()}`);
      const images: string[] = [];
      for (const a of note.attachments ?? []) {
        const found = a.filePath ? byName.get(baseName(a.filePath).toLowerCase()) : undefined;
        if (!found) continue;
        if (!preview.attachments.includes(found)) preview.attachments.push(found);
        images.push(`![[${found.path}]]`);
      }
      let body = [text.trim(), items.join("\n"), images.join("\n")].filter(Boolean).join("\n\n");
      const title = clip(note.title ?? "") || firstLine(text) || firstLine(items.join("\n").replace(/^- \[.\] /gm, "")) || "Untitled";
      if (!note.title?.trim() && body.split("\n")[0].trim() === title) body = body.slice(body.indexOf("\n") + 1 || body.length).replace(/^\n+/, "");
      const tags = (note.labels ?? []).map((l) => l.name?.trim().replace(/\s+/g, "-") ?? "").filter(Boolean);
      body = setProperties(body, {
        tags,
        created: ymd((note.createdTimestampUsec ?? 0) / 1000 || undefined) ?? null,
        pinned: note.isPinned ? "true" : null
      });
      preview.notes.push({ path: file.path, folders: note.isArchived ? [KEEP_FOLDER, "Archive"] : [KEEP_FOLDER], title, body });
    }
    return preview;
  }
};
