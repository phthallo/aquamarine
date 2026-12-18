// pdf.js (pdfjs-dist 6.5.438, pinned; Apache-2.0, which GPL-3.0 code may
// include), loaded only when a PDF opens (script/bundle-size.mjs keeps it out
// of startup). The legacy build runs on older WebViews, such as an e-ink
// tablet's. Its worker is a hashed file of this build, never a CDN's:
// the web app's policy allows a same-origin worker, while the desktop app's
// (tauri.conf.json) allows only blob: workers, so there a blob module
// imports the same file. The document is always given as bytes, already
// decrypted on this device, so pdf.js fetches nothing.
import { inTauri } from "../platform";
// Static, so the address stays in this lazy chunk: as a dynamic import the
// tiny module would be merged into a chunk loaded at startup.
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

export type PdfJs = typeof import("pdfjs-dist");
export type PdfDocument = import("pdfjs-dist").PDFDocumentProxy;
export type PdfPage = import("pdfjs-dist").PDFPageProxy;

let loading: Promise<{ pdfjs: PdfJs; worker: Worker }> | null = null;

function startWorker(url: string): Worker {
  const absolute = new URL(url, document.baseURI).href;
  if (!inTauri()) return new Worker(absolute, { type: "module" });
  const blob = new Blob([`import ${JSON.stringify(absolute)};`], { type: "text/javascript" });
  const blobUrl = URL.createObjectURL(blob);
  const worker = new Worker(blobUrl, { type: "module" });
  // The worker has read the blob by the time it runs its first message.
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
  return worker;
}

export function loadPdfJs() {
  loading ??= (import("pdfjs-dist/legacy/build/pdf.min.mjs") as Promise<PdfJs>).then((pdfjs) => {
    const worker = startWorker(workerUrl);
    pdfjs.GlobalWorkerOptions.workerPort = worker;
    return { pdfjs, worker };
  }).catch((e) => {
    loading = null;
    throw e;
  });
  return loading;
}

// `bytes` as a document. pdf.js takes the buffer over, so it gets a copy.
// The document, and `close` to free it and its worker-side copy.
export async function openPdf(bytes: Uint8Array): Promise<{ doc: PdfDocument; close: () => void }> {
  const { pdfjs } = await loadPdfJs();
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    // Nothing is fetched: no fonts, character maps or decoders from a URL.
    disableAutoFetch: true,
    disableStream: true,
    useSystemFonts: true,
    stopAtErrors: false
  });
  const doc = await task.promise;
  return { doc, close: () => void task.destroy() };
}
