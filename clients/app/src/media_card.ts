// What stands in a note for an embedded video or sound until it is played: its
// picture and length, made on the device that added it. Nothing of the file is
// fetched before the press, which app_links.ts takes.
import { kindOf } from "./capture_kinds";
import type { AttachmentLookup } from "./markdown";
import { mediaLength } from "./ui/file_frame";

const span = (name: string, text = "") => {
  const el = document.createElement("span");
  el.className = name;
  el.textContent = text;
  return el;
};

// The player holds the card's styles too. Apart from this module, since most
// notes have no card.
const loadPlayer = () => { import("./ui/media_player").catch(() => {}); };

// Null for a file that is neither.
export function mediaCard(file: ReturnType<AttachmentLookup>): HTMLAnchorElement | null {
  const kind = file && kindOf(file.type ?? "", file.name);
  if (!file || (kind !== "video" && kind !== "sound")) return null;
  loadPlayer();
  const { seconds, picture } = file.preview ?? {};
  const length = typeof seconds === "number" ? mediaLength(seconds) : "";
  const card = document.createElement("a");
  card.href = "#";
  card.className = "media-card";
  card.dataset.attachment = file.name;
  card.dataset.media = kind;
  card.title = file.name;
  card.setAttribute("aria-label", ["Play", file.name, length].filter(Boolean).join(" "));
  card.append(span("media-play"));
  if (kind === "video" && typeof picture === "string") {
    const img = document.createElement("img");
    img.src = `data:image/jpeg;base64,${picture}`;
    img.alt = "";
    card.prepend(img);
    if (length) card.append(span("file-length", length));
  } else {
    card.append(span("media-name", file.name));
    if (length) card.append(span("media-length", length));
  }
  return card;
}
