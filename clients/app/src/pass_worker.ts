// Runs a rule pass (device_passes.ts) beside the page, which one over some
// thousand notes would hold up for many seconds.
import init, { note_pass } from "./wasm_runs/aquamarine_wasm_runs.js";

self.onmessage = async ({ data }: MessageEvent<{ wasm: string; tool: string; opened: string }>) => {
  try {
    await init({ module_or_path: data.wasm });
    self.postMessage({ found: note_pass(data.tool, data.opened) });
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
