// A module worker from a hashed file of this build. The web app's policy
// allows a same-origin worker, while the desktop app's (tauri.conf.json)
// allows only blob: workers, so there a blob module imports the same file.
import { inTauri } from "./platform";

export function startWorker(url: string): Worker {
  const absolute = new URL(url, document.baseURI).href;
  if (!inTauri()) return new Worker(absolute, { type: "module" });
  const blob = new Blob([`import ${JSON.stringify(absolute)};`], { type: "text/javascript" });
  const blobUrl = URL.createObjectURL(blob);
  const worker = new Worker(blobUrl, { type: "module" });
  // The worker has read the blob by the time it runs its first message.
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
  return worker;
}
