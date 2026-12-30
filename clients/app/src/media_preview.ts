// The length of a video or a sound, and a small picture of a video, made on
// this device before the file goes up and sealed with its name where notes are.
import { kindOf } from "./capture_kinds";
import type { MediaPreview } from "./types";
import { mediaSeconds } from "./ui/media_seconds";

const SIDE = 160;
// In base64. It goes up in the address with the file's name, and many proxies
// refuse an address over 8 KB.
const PICTURE_MAX = 4000;
// The upload waits this long at most.
const WAIT = 5000;

const event = (media: HTMLMediaElement, name: string) => new Promise((resolve, reject) => {
  media.addEventListener(name, resolve, { once: true });
  media.addEventListener("error", reject, { once: true });
});

function smallPicture(video: HTMLVideoElement): string | undefined {
  const scale = Math.min(1, SIDE / Math.max(video.videoWidth, video.videoHeight));
  if (!Number.isFinite(scale)) return;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  canvas.getContext("2d")!.drawImage(video, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.7, 0.5, 0.3, 0.1]) {
    const [head, picture] = canvas.toDataURL("image/jpeg", quality).split(",");
    if (head === "data:image/jpeg;base64" && picture!.length <= PICTURE_MAX) return picture;
  }
}

// Undefined for any other file, and for one that this browser can't read.
export async function mediaPreview(file: Blob, name: string): Promise<MediaPreview | undefined> {
  const kind = kindOf(file.type, name);
  if (kind !== "video" && kind !== "sound") return;
  const media = document.createElement(kind === "video" ? "video" : "audio");
  // Chrome doesn't name QuickTime among its types, and plays most of it.
  if (!media.canPlayType(file.type.replace("quicktime", "mp4"))) return;
  const url = URL.createObjectURL(file);
  const preview: MediaPreview = {};
  const read = async () => {
    const ready = event(media, "loadeddata");
    media.muted = true;
    media.setAttribute("playsinline", "");
    media.preload = "auto";
    media.src = url;
    await ready;
    const seconds = await mediaSeconds(media);
    if (seconds != null) preview.seconds = Math.round(seconds * 10) / 10;
    if (!(media instanceof HTMLVideoElement)) return;
    // The first picture is often black.
    const moved = event(media, "seeked");
    media.currentTime = Math.min(1, (seconds ?? 0) / 2);
    await moved;
    const picture = smallPicture(media);
    if (picture) preview.picture = picture;
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([read(), new Promise((resolve) => { timer = setTimeout(resolve, WAIT); })]);
  } catch {
    // What was read before it failed is kept.
  } finally {
    clearTimeout(timer);
    media.removeAttribute("src");
    media.load();
    URL.revokeObjectURL(url);
  }
  return "seconds" in preview || "picture" in preview ? { ...preview } : undefined;
}
