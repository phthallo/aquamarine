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

// The rules that read every note.
type Call = "close_matches" | "note_pass" | "filing_places" | "filing_settled";

// One of them in a worker, or on the page where there are none.
export async function runsCall<C extends Call>(call: C, ...args: Parameters<Runs[C]>): Promise<string> {
  if (typeof Worker === "undefined") return ((await wasmRuns())[call] as (...args: unknown[]) => string)(...args);
  const worker = startWorker(workerUrl);
  try {
    return await new Promise<string>((done, failed) => {
      worker.onerror = () => failed(new Error("The pass could not run."));
      worker.onmessage = ({ data }: MessageEvent<{ found?: string; error?: string }>) => (data.found == null ? failed(new Error(data.error)) : done(data.found));
      worker.postMessage({ wasm: new URL(wasmUrl, document.baseURI).href, call, args });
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
