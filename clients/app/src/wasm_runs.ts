// crates/aquamarine-wasm-runs: the rules of the AI runs that this app drives
// itself where notes are end-to-end encrypted. Loaded by the first one.
import wasmUrl from "./wasm_runs/aquamarine_wasm_runs_bg.wasm?url";

type Runs = typeof import("./wasm_runs/aquamarine_wasm_runs.js");
let loading: Promise<Runs> | null = null;

export function wasmRuns(): Promise<Runs> {
  loading ??= import("./wasm_runs/aquamarine_wasm_runs.js").then(async (m) => {
    await m.default({ module_or_path: wasmUrl });
    return m;
  }).catch((e) => { loading = null; throw e; });
  return loading;
}
