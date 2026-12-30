// crates/aquamarine-wasm-runs: the rules of the AI runs that this app drives
// itself where notes are end-to-end encrypted. Loaded by the first one.
import wasmUrl from "./wasm_runs/aquamarine_wasm_runs_bg.wasm?url";
import workerUrl from "./pass_worker?worker&url";
import { startWorker } from "./workers";

type Runs = typeof import("./wasm_runs/aquamarine_wasm_runs.js");
let loading: Promise<Runs> | null = null;

// `value` as JSON for these rules, which can't read text that was cut in the
// middle of an emoji: the half left of it becomes "\ufffd".
export const runsJson = (value: unknown) => JSON.stringify(value, (_, v) => (typeof v === "string" ? v.replace(/\p{Surrogate}/gu, "\ufffd") : v));

// `note_pass` in a worker, or on the page where there are none.
export async function notePass(tool: string, opened: string): Promise<string> {
  if (typeof Worker === "undefined") return (await wasmRuns()).note_pass(tool, opened);
  const worker = startWorker(workerUrl);
  try {
    return await new Promise<string>((done, failed) => {
      worker.onerror = () => failed(new Error("The pass could not run."));
      worker.onmessage = ({ data }: MessageEvent<{ found?: string; error?: string }>) => (data.found == null ? failed(new Error(data.error)) : done(data.found));
      worker.postMessage({ wasm: new URL(wasmUrl, document.baseURI).href, tool, opened });
    });
  } finally {
    worker.terminate();
  }
}

export function wasmRuns(): Promise<Runs> {
  loading ??= import("./wasm_runs/aquamarine_wasm_runs.js").then(async (m) => {
    await m.default({ module_or_path: wasmUrl });
    return m;
  }).catch((e) => { loading = null; throw e; });
  return loading;
}
