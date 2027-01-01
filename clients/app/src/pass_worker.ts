// Runs the rules that read every note (device_passes.ts, folder_habits.ts)
// beside the page, which some thousand notes would hold up for many seconds.
import init, { filing_places, filing_settled, note_pass } from "./wasm_runs/aquamarine_wasm_runs.js";

const CALLS = { note_pass, filing_places, filing_settled };

self.onmessage = async ({ data }: MessageEvent<{ wasm: string; call: keyof typeof CALLS; args: unknown[] }>) => {
  try {
    await init({ module_or_path: data.wasm });
    self.postMessage({ found: (CALLS[data.call] as (...args: unknown[]) => string)(...data.args) });
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
