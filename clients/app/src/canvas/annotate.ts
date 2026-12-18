// Annotating an image: a new canvas drawn over it, in the folder of the
// note that is open or at the top level. The image keeps its own size in
// canvas units, up to LONGEST on its longer side, so pen strokes stay the
// width they are drawn at whatever the photo's resolution.
import type { Store } from "../store";
import type { Attachment } from "../attachments";
import { BACKGROUND_FIELD, IMAGE_FIELD, serializeCanvas, type Canvas } from "./model";

const LONGEST = 2400;

// The image's size, read on this device from its bytes.
async function naturalSize(bytes: Uint8Array, type: string): Promise<{ width: number; height: number } | null> {
  try {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type }));
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size.width && size.height ? size : null;
  } catch {
    return null;
  }
}

export function annotationCanvas(file: string, width: number, height: number): Canvas {
  const scale = Math.min(1, LONGEST / Math.max(width, height));
  return {
    nodes: [],
    edges: [],
    [BACKGROUND_FIELD]: "none",
    [IMAGE_FIELD]: { file, width: Math.round(width * scale), height: Math.round(height * scale) }
  };
}

const stem = (name: string) => name.replace(/\.[^.]+$/, "");

// The new canvas's page id, or null when the image cannot be read.
export async function annotateImage(store: Store, attachment: Attachment, folder: string | null = null): Promise<string | null> {
  const size = await naturalSize(await store.attachments.bytes(attachment), attachment.content_type);
  if (!size) return null;
  const body = serializeCanvas(annotationCanvas(attachment.name, size.width, size.height));
  return store.createPage(`${stem(attachment.name)} annotated`, body, folder, "canvas").id;
}
