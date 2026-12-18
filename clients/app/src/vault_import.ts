// What every import shares once its files are read (importers/): the
// attachment types, the batches pages are written in, and the stop that a
// refused batch ends in.

const TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", bmp: "image/bmp", svg: "image/svg+xml",
  pdf: "application/pdf", txt: "text/plain", csv: "text/csv", json: "application/json", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime"
};

export function typeFor(name: string) {
  return TYPES[name.split(".").pop()!.toLowerCase()] ?? "application/octet-stream";
}

// The server's limits for one write of pages (POST /pages/batch), with room
// under its 16 MB body limit for the JSON around sealed text.
export const BATCH_PAGES = 200;
export const BATCH_BYTES = 12 * 1024 * 1024;

// Splits `items` into runs of at most BATCH_PAGES whose JSON is at most
// BATCH_BYTES, in order. An item larger than that goes alone.
export function batches<T>(items: T[]): T[][] {
  const out: T[][] = [];
  let run: T[] = [];
  let bytes = 0;
  for (const item of items) {
    const size = JSON.stringify(item).length;
    if (run.length && (run.length >= BATCH_PAGES || bytes + size > BATCH_BYTES)) { out.push(run); run = []; bytes = 0; }
    run.push(item);
    bytes += size;
  }
  if (run.length) out.push(run);
  return out;
}

// An import refused after some batches were written. `result` counts the
// pages those batches wrote, of `total`; importing the same files again
// writes the rest.
export class ImportStopped extends Error {
  constructor(readonly result: { created: number; updated: number; skipped: number }, readonly total: number, cause: Error) {
    super(cause.message);
  }
}
