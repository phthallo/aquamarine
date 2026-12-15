import init from "./wasm/aquamarine_wasm.js";
import wasmUrl from "./wasm/aquamarine_wasm_bg.wasm?url";

// The server's rules built as WebAssembly (recurrence.ts, date_phrases.ts,
// crash_report.ts). The app draws before it has loaded: a function that
// reads with it returns nothing until wasmLoaded(), and one that writes
// waits for wasmReady first.
let loaded = false;

export const wasmReady: Promise<void> = init({ module_or_path: wasmUrl }).then(() => {
  loaded = true;
});

export const wasmLoaded = () => loaded;
