// Runs the code of a simulation, which an AI wrote or someone put in a note, in
// QuickJS compiled to WebAssembly. The code has the language itself and nothing
// else: no function of this app is given to it, and only JSON text goes in and
// out. Used in a worker of its own (simulation_worker.ts).
import QuickJSRaw from "@jitl/quickjs-wasmfile-release-sync/emscripten-module";
import { QuickJSFFI } from "@jitl/quickjs-wasmfile-release-sync/ffi";
import releaseSync from "@jitl/quickjs-wasmfile-release-sync";
import { newQuickJSWASMModuleFromVariant, newVariant, type QuickJSContext, type QuickJSHandle, type QuickJSRuntime, type QuickJSWASMModule } from "quickjs-emscripten-core";

export const LIMITS = { memory: 16 * 1024 * 1024, stack: 256 * 1024, start: 500, call: 50, answer: 64_000 };
// What the whole interpreter may grow to, in pages of 64 kB: 16 MB to begin
// with, the 16 MB of the code and room for both to be handed out.
const PAGES = { initial: 256, maximum: 768 };

export type Inputs = Record<string, number>;
// `kept`: the state of an earlier runtime to go on from.
export type Ask =
  | { ask: "start"; inputs: Inputs; kept?: string }
  | { ask: "step"; inputs: Inputs; steps: number; dt: number }
  | { ask: "drag"; inputs: Inputs; x: number; y: number; name: string }
  | { ask: "draw"; inputs: Inputs }
  | { ask: "keep" };

// Runs in the interpreter before the code does, and keeps what it needs to
// itself. Its Math.random gives the same numbers in each run.
const PRELUDE = `(() => {
  "use strict";
  const { parse, stringify } = JSON, { imul } = Math;
  let seed = 1, state;
  Math.random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = imul(seed ^ (seed >>> 15), 1 | seed);
    t ^= t + imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return ([start, step, draw, drag]) => (text) => {
    const { ask, inputs, dt, x, y, name, kept } = parse(text);
    if (ask === "keep") return stringify([seed, state]);
    if (ask === "draw") return stringify(draw(state, inputs));
    if (ask === "start" && kept) { [seed, state] = parse(kept); return ""; }
    const next = ask === "start" ? start(inputs) : ask === "step" ? step(state, inputs, dt) : drag(state, inputs, x, y, name);
    if (next !== undefined) state = next;
    return "";
  };
})()`;
const FUNCTIONS = ["start", "step", "draw", "drag"].map((name) => `typeof ${name} === "function" ? ${name} : undefined`).join(", ");

export function loadInterpreter(wasmModule: WebAssembly.Module): Promise<QuickJSWASMModule> {
  const quiet = () => {};
  return newQuickJSWASMModuleFromVariant(newVariant(
    { ...releaseSync, importFFI: async () => QuickJSFFI, importModuleLoader: async () => QuickJSRaw },
    { wasmModule, wasmMemory: new WebAssembly.Memory(PAGES), log: quiet, emscriptenModule: { print: quiet, printErr: quiet } as object }
  ));
}

export class Interpreter {
  private runtime: QuickJSRuntime | undefined;
  private context: QuickJSContext | undefined;
  private handle: QuickJSHandle | undefined;
  private until = 0;
  constructor(private readonly quickjs: QuickJSWASMModule, private readonly code: string) {}

  // The answer as JSON text. Throws when the code does or goes past a limit,
  // and is of no use from then on.
  ask(asked: Ask): string {
    if (asked.ask === "start") {
      this.start();
      this.call(asked);
    } else if (asked.ask === "step") {
      for (let n = 0; n < asked.steps; n++) this.within(LIMITS.call, () => this.call({ ask: "step", inputs: asked.inputs, dt: asked.dt }));
    } else if (asked.ask !== "draw") {
      const kept = this.within(LIMITS.call, () => this.call(asked));
      if (asked.ask === "keep") return kept;
    }
    return this.within(LIMITS.call, () => this.call({ ask: "draw", inputs: asked.inputs }));
  }

  // A new runtime, so that nothing is left of the run before. The time for
  // the code itself goes on for its start().
  private start() {
    this.handle?.dispose();
    this.context?.dispose();
    this.runtime?.dispose();
    const runtime = this.runtime = this.quickjs.newRuntime();
    runtime.setMemoryLimit(LIMITS.memory);
    runtime.setMaxStackSize(LIMITS.stack);
    runtime.setInterruptHandler(() => performance.now() > this.until);
    const context = this.context = runtime.newContext({ intrinsics: { BaseObjects: true, Eval: true, StringNormalize: true, RegExpCompiler: true, RegExp: true, JSON: true, Proxy: true, MapSet: true, TypedArrays: true, Promise: true, BigInt: true } });
    this.until = performance.now() + LIMITS.start;
    const host = this.taken(context.evalCode(PRELUDE));
    const made = this.taken(context.evalCode(`${this.code}\n;[${FUNCTIONS}]`, "simulation.js", { type: "global" }));
    this.handle = this.taken(context.callFunction(host, context.undefined, made));
    host.dispose();
    made.dispose();
  }

  private within<T>(ms: number, run: () => T): T {
    this.until = performance.now() + ms;
    return run();
  }

  private call(asked: object): string {
    const context = this.context!;
    const text = context.newString(JSON.stringify(asked));
    const answer = this.taken(context.callFunction(this.handle!, context.undefined, text));
    text.dispose();
    // The length first, so that a long one is never copied out.
    const long = context.typeof(answer) === "string" ? context.getProp(answer, "length").consume((length) => context.getNumber(length)) : Infinity;
    if (!(long <= LIMITS.answer)) throw new Error("answer");
    const said = context.getString(answer);
    answer.dispose();
    return said;
  }

  // What went wrong stays in here: its words are the code's own.
  private taken(result: ReturnType<QuickJSContext["evalCode"]>): QuickJSHandle {
    if (result.error) throw new Error("code");
    return result.value;
  }
}
