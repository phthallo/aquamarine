import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { clearMocks } from "@tauri-apps/api/mocks";
import { afterAll, afterEach, vi } from "vitest";

// The date parser loads its WebAssembly with fetch, which Node has no URL
// for. Every copy of the module, including ones a test gets after
// vi.resetModules, is loaded from the file instead.
vi.mock("../src/wasm/aquamarine_wasm.js", async (original) => {
  const wasm = await original<typeof import("../src/wasm/aquamarine_wasm.js")>();
  wasm.initSync({ module: readFileSync(resolve(__dirname, "../src/wasm/aquamarine_wasm_bg.wasm")) });
  return { ...wasm, default: async () => undefined };
});
vi.mock("../src/wasm_runs/aquamarine_wasm_runs.js", async (original) => {
  const wasm = await original<typeof import("../src/wasm_runs/aquamarine_wasm_runs.js")>();
  wasm.initSync({ module: readFileSync(resolve(__dirname, "../src/wasm_runs/aquamarine_wasm_runs_bg.wasm")) });
  return { ...wasm, default: async () => undefined };
});

// A server that a test takes down stays down, so no request waits out a deploy.
vi.mock("../src/api", async (original) => {
  const api = await original<typeof import("../src/api")>();
  api.Api.gap = 0;
  return api;
});

// A store's timers outlive the test that made it, and one that fires after the
// file has ended finds no `window`: every store is stopped at the end.
const stores = new Set<{ stop(): void }>();
vi.mock("../src/store", async (original) => {
  const store = await original<typeof import("../src/store")>();
  const kept = <T extends { stop(): void }>(made: T) => { stores.add(made); return made; };
  class Store extends store.Store {
    static override load(...args: Parameters<typeof store.Store.load>) { return kept(super.load(...args)); }
    static override async open(...args: Parameters<typeof store.Store.open>) { return kept(await super.open(...args)); }
    constructor(...args: ConstructorParameters<typeof store.Store>) {
      super(...args);
      kept(this);
    }
  }
  return { ...store, Store };
});

// The same goes for every other timer, such as those of a screen left mounted.
const { setTimeout: startTimeout, setInterval: startInterval } = globalThis;
const timers = new Set<ReturnType<typeof setTimeout>>();
globalThis.setTimeout = Object.assign((run: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  const timer = startTimeout(() => { timers.delete(timer); run(...args); }, ms);
  timers.add(timer);
  return timer;
}, startTimeout) as typeof setTimeout;
globalThis.setInterval = ((run: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
  const timer = startInterval(run, ms, ...args);
  timers.add(timer);
  return timer;
}) as typeof setInterval;

// Vitest gives up after 1 s, which a busy machine can take to load a screen.
// Vitest has no setting for it. testTimeout (vite.config.ts) stays above it,
// so a wait that fails reports its own assertion.
const waitFor = vi.waitFor;
vi.waitFor = (callback, options) => waitFor(callback, typeof options === "number" ? options : { timeout: 5000, ...options });

// The shell imports some modules without waiting for them. One that runs after
// the file has ended finds no `window`, and that error fails the whole run.
afterAll(async () => {
  await vi.dynamicImportSettled();
  for (const store of stores) store.stop();
  for (const timer of timers) clearTimeout(timer);
  Object.assign(globalThis, { setTimeout: startTimeout, setInterval: startInterval });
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
// Kobalte's stack of open menus and dialogs is shared too: one left open
// after its elements are removed keeps later pages aria-hidden and their
// body unclickable, so Escape closes each first, and Discard answers a
// sheet that asks before closing.
afterEach(async () => {
  activation.isActive = true;
  // clearMocks leaves the object behind, which still reads as the desktop
  // app (platform.ts inTauri) in the next test, or the next file.
  if (typeof window !== "undefined") {
    clearMocks();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  }
  if (typeof document === "undefined") return;
  for (let i = 0; i < 6 && document.querySelector("[role=dialog], [role=alertdialog], [role=menu]"); i++) {
    const discard = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Discard");
    if (discard) discard.click();
    else document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
  }
  document.body.replaceChildren();
  document.head.replaceChildren();
  document.documentElement.removeAttribute("style");
});
