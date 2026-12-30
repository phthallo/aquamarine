import { uploadName } from "./attachments";

// What a capture can hold besides words. The Android share screen has its own
// copy of the kinds (CaptureKind.kt) and limits (CaptureBox.kt). Both are
// tested against capture_kinds.fixture.json.
export type Kind = "photo" | "video" | "sound" | "file";

export const LIMITS = { things: 10, each: 25 * 1024 * 1024, together: 100 * 1024 * 1024 };

const KINDS: { kind: Kind; family: string; extensions: string[] }[] = [
  { kind: "photo", family: "image/", extensions: ["avif", "bmp", "gif", "heic", "heif", "jpeg", "jpg", "png", "svg", "webp"] },
  { kind: "video", family: "video/", extensions: ["3gp", "avi", "m4v", "mkv", "mov", "mp4", "webm"] },
  { kind: "sound", family: "audio/", extensions: ["aac", "amr", "flac", "m4a", "mp3", "oga", "ogg", "opus", "wav"] }
];

export function kindOf(type: string, name: string): Kind {
  const said = type.toLowerCase();
  // Systems give the second one for any file they don't know.
  if (said && said !== "application/octet-stream") return KINDS.find((k) => said.startsWith(k.family))?.kind ?? "file";
  const dot = name.lastIndexOf(".");
  const extension = dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
  return KINDS.find((k) => k.extensions.includes(extension))?.kind ?? "file";
}

// Whether a name alone says that the file is a video or a sound.
export const namesMedia = (name: string) => /^(video|sound)$/.test(kindOf("", name));

// A file waiting in a capture box. Nothing of it is uploaded before Send.
export interface Piece { id: string; file: File; name: string; kind: Kind }

export const newPiece = (file: File): Piece => ({ id: crypto.randomUUID(), file, name: uploadName(file), kind: kindOf(file.type, file.name) });

export type OverLimit = "Too large to send" | "Over 10 files" | "Over 100 MB";

// The pieces the next Send leaves in the box, with the limit each is over.
export function overLimit(pieces: readonly Piece[]): Map<string, OverLimit> {
  const over = new Map<string, OverLimit>();
  let things = 0;
  let together = 0;
  for (const { id, file } of pieces) {
    if (file.size > LIMITS.each) over.set(id, "Too large to send");
    else if (things === LIMITS.things) over.set(id, "Over 10 files");
    else if (together + file.size > LIMITS.together) over.set(id, "Over 100 MB");
    else {
      things++;
      together += file.size;
    }
  }
  return over;
}
