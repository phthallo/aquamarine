import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, vi } from "vitest";

// The date parser loads its WebAssembly with fetch, which Node has no URL
// for. Every copy of the module, including ones a test gets after
// vi.resetModules, is loaded from the file instead.
vi.mock("../src/wasm/aquamarine_wasm.js", async (original) => {
  const wasm = await original<typeof import("../src/wasm/aquamarine_wasm.js")>();
  wasm.initSync({ module: readFileSync(resolve(__dirname, "../src/wasm/aquamarine_wasm_bg.wasm")) });
  return { ...wasm, default: async () => undefined };
});

// jsdom has no user activation; tests run as if the person just pressed
// something, and a test turns it off to check a refusal.
const activation = { isActive: true };
if (typeof navigator !== "undefined") Object.defineProperty(navigator, "userActivation", { configurable: true, value: activation });

// jsdom lays nothing out, so there is no size to observe.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// A single-fork run shares one document across test files, so what one
// test appends would show up in the next one's queries.
afterEach(() => {
  activation.isActive = true;
  if (typeof document === "undefined") return;
  document.body.replaceChildren();
  document.head.replaceChildren();
  document.documentElement.removeAttribute("style");
});
