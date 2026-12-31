// An Obsidian vault, or any folder of Markdown files: each .md file is a
// note titled by its file name, in folders as its path; every other file is
// an attachment. The text is kept exactly as written, but for Markdown links
// to files of the import (file_links.ts).
import { MAX_NOTE_BYTES, clip, decodeText, extensionOf } from "./source";
import { linkFiles } from "./file_links";
import { emptyPreview, type Importer } from "./types";

export const obsidian: Importer = {
  id: "obsidian",
  name: "Markdown",
  // The fallback for any Markdown: other importers answer higher for their own.
  detect: (source) => (source.files.some((f) => extensionOf(f.path) === "md") ? 1 : 0),
  preview(source) {
    const preview = emptyPreview("Markdown");
    preview.rejected.push(...source.rejected);
    for (const file of source.files) {
      if (extensionOf(file.path) !== "md") { preview.attachments.push(file); continue; }
      if (file.bytes.length > MAX_NOTE_BYTES) { preview.rejected.push({ path: file.path, reason: "too-large" }); continue; }
      const body = decodeText(file.bytes);
      if (body == null) { preview.rejected.push({ path: file.path, reason: "not-text" }); continue; }
      const segments = file.path.split("/").filter((s) => s.trim());
      const title = clip(segments.pop()!.slice(0, -3));
      if (!title) { preview.rejected.push({ path: file.path, reason: "no-title" }); continue; }
      preview.notes.push({ path: file.path, folders: segments.map((s) => clip(s)), title, body });
    }
    const loose = new Set(source.files.filter((f) => f.loose).map((f) => f.path));
    linkFiles(preview.notes, preview.attachments, loose, source.rejected.map((r) => r.path));
    return preview;
  }
};
