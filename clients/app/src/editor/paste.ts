// The files a paste adds to a note, or none when the clipboard also holds
// text to paste: Word, Excel and web pages put a picture of the copied
// text beside the text itself.
export function pastedFiles(data: Pick<DataTransfer, "files" | "getData"> | null): File[] {
  const files = data ? [...data.files] : [];
  if (!files.length) return [];
  const text = (data!.getData("text/plain") || "").trim();
  if (!text) return files;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // A file manager puts the copied files' paths or URIs beside them.
  const decoded = (line: string) => { try { return decodeURIComponent(line); } catch { return line; } };
  if (lines.every((l) => files.some((f) => f.name && decoded(l).endsWith(f.name)))) return files;
  // A browser's "Copy image" may give the image's address as the text.
  if (lines.length === 1 && /^https?:\/\/\S+$/.test(lines[0]) && files.every((f) => f.type.startsWith("image/"))) return files;
  return [];
}
