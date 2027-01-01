// @vitest-environment node
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { beforeAll, expect, test } from "vitest";
import { Interpreter, LIMITS, loadInterpreter } from "../src/drawing/interpreter";
import { readPicture } from "../src/drawing/read";

// The code of a simulation is a stranger's, so it runs here in the real
// interpreter: it must find nothing of the app, and every limit must stop it.
type Quickjs = Awaited<ReturnType<typeof loadInterpreter>>;
const wasm = new WebAssembly.Module(readFileSync(createRequire(import.meta.url).resolve("@jitl/quickjs-wasmfile-release-sync/wasm")));
let quickjs: Quickjs;
beforeAll(async () => { quickjs = await loadInterpreter(wasm); });

const code = (draw: string, rest = "") => `const start = () => ({ n: 0 }); const step = (s) => { s.n++; }; const draw = (s, i) => { ${draw} }; ${rest}`;
const run = (text: string, inputs = {}) => new Interpreter(quickjs, text).ask({ ask: "start", inputs });
const shows = (value: string) => JSON.parse(run(code(`return ${value};`)));

test("the code sees the language and nothing else", () => {
  expect(shows("Object.getOwnPropertyNames(globalThis).sort()")).toEqual([
    "AggregateError", "Array", "ArrayBuffer", "BigInt", "BigInt64Array", "BigUint64Array", "Boolean", "DataView", "Error", "EvalError", 
    "Float16Array", "Float32Array", "Float64Array", "Function", "Infinity", "Int16Array", "Int32Array", "Int8Array", "InternalError", "Iterator", "JSON", "Map", "Math", "NaN", "Number",
    "Object", "Promise", "Proxy", "RangeError", "ReferenceError", "Reflect", "RegExp", "Set", "SharedArrayBuffer", "String", "Symbol", "SyntaxError",
    "TypeError", "URIError", "Uint16Array", "Uint32Array", "Uint8Array", "Uint8ClampedArray", "WeakMap", "WeakSet",
    "decodeURI", "decodeURIComponent", "encodeURI", "encodeURIComponent", "escape", "eval", "globalThis", "isFinite", "isNaN", "parseFloat", "parseInt", "undefined", "unescape"
  ]);
});

test("no way out through a constructor, eval, an import or a value that it is given", () => {
  const names = '["process", "require", "fetch", "self", "window", "document", "postMessage", "console", "setTimeout", "WebAssembly", "Date", "performance", "navigator", "importScripts", "std", "os"]';
  const found = (global: string) => shows(`${names}.filter((name) => name in ${global})`);
  for (const global of [
    "globalThis", "Function('return this')()", "(0, eval)('this')", "[].constructor.constructor('return this')()", "i.constructor.constructor('return this')()",
    "start.constructor('return this')()", "Object.getPrototypeOf(async () => {}).constructor('return this').call(undefined) && globalThis",
    "Object.getPrototypeOf(function* () {}).constructor('yield this')().next().value", "Reflect.construct(Function, ['return this'])()"
  ]) expect(found(global), global).toEqual([]);
  // Of this app's own calls only the text comes in: no function can be taken from the stack.
  expect(shows("(function f() { return [typeof i, Object.values(i)] })()")).toEqual(["object", []]);
  expect(() => run(code("return {}", 'import x from "https://example.com/a.js";'))).toThrow();
  // An import() is a promise that nothing ever runs.
  expect(JSON.parse(run(code("return s", 'let got = "nothing"; import("https://example.com/a.js").then(() => { got = "module" }, (e) => { got = "error" }); ')))).toEqual({ n: 0 });
  expect(shows("new Error('a').stack").includes("/")).toBe(false);
});

test("each limit stops the code", () => {
  const stops = (text: string, within: number) => {
    const began = performance.now();
    expect(() => run(text), text).toThrow();
    expect(performance.now() - began, text).toBeLessThan(within);
  };
  stops("for (;;);", LIMITS.start + 250);
  stops(code("for (;;) try { for (;;); } catch {} finally { for (;;); }"), LIMITS.call + 250);
  stops(code("const f = () => f() + 1; return f();"), 1_000);
  stops(code("let a = []; for (let n = 0; n < 1e5; n++) a = [a]; return a;"), 1_000);
  stops(code("let a = 'x'; for (;;) a += a;"), 1_000);
  stops(code("const a = []; for (;;) a.push(new Array(1000).fill(1));"), 1_000);
  stops(code("return new Uint8Array(17 * 1024 * 1024).length;"), 1_000);
  stops(code("return 'x'.repeat(70000);"), 1_000);
  stops(code("return 'x'.repeat(2 ** 29);"), 1_000);
  stops(code("return new Proxy({}, { ownKeys() { for (;;); } });"), LIMITS.call + 250);
  stops(code("return { toJSON() { for (;;); } };"), LIMITS.call + 250);
  stops(code("return { get shapes() { throw 1; } };"), 1_000);
  stops(code("const a = {}; a.a = a; return a;"), 1_000);
  stops(code("return undefined;"), 1_000);
  // Promises are never run, so a loop of them doesn't start.
  expect(JSON.parse(run(code("return s", "const loop = () => Promise.resolve().then(loop); loop();")))).toEqual({ n: 0 });
  // One that stopped leaves the interpreter whole for the next.
  expect(JSON.parse(run(code("return s")))).toEqual({ n: 0 });
});

test("the same code and inputs give the same run, and a state that was kept goes on", () => {
  const text = "const start = () => ({ x: [] }); const step = (s, i, dt) => { s.x.push(Math.random() * i.a * dt); }; const draw = (s) => s;";
  const steps = { ask: "step", inputs: { a: 2 }, steps: 5, dt: 1 / 60 } as const;
  const one = new Interpreter(quickjs, text), two = new Interpreter(quickjs, text);
  one.ask({ ask: "start", inputs: { a: 2 } });
  const first = one.ask(steps), kept = one.ask({ ask: "keep" });
  two.ask({ ask: "start", inputs: { a: 2 }, kept });
  expect(two.ask(steps)).toBe(one.ask(steps));
  one.ask({ ask: "start", inputs: { a: 2 } });
  expect(one.ask(steps)).toBe(first);
});

test("the page refuses an answer that isn't a picture", () => {
  const part = { x: { min: 0, max: 10 }, y: { min: 0, max: 5 }, readings: [{ label: "A", unit: "" }] };
  const read = (value: unknown) => readPicture(typeof value === "string" ? value : JSON.stringify(value), part);
  const dot = { type: "circle", x: 5, y: 2, r: 1, color: "blue" };
  expect(read({ shapes: [dot], readings: [3] })).toMatchObject({ paths: [{ colour: "blue", fill: true }], readings: [3] });
  for (const bad of [
    null, [], {}, { shapes: {} }, "{", '{"shapes":[{"type":"circle","x":1e999,"y":0,"r":1}]}', { shapes: Array(201).fill(dot) }, { shapes: [null] },
    { shapes: [{ type: "image", href: "https://example.com" }] }, { shapes: [{ ...dot, x: "1" }] }, { shapes: [{ ...dot, x: null }] }, { shapes: [{ ...dot, color: "#f00" }] },
    { shapes: [{ ...dot, color: "url(https://example.com)" }] }, { shapes: [{ ...dot, color: "constructor" }] }, { shapes: [{ ...dot, width: 99 }] }, { shapes: [{ ...dot, r: -1 }] },
    { shapes: [{ type: "path", points: Array(2001).fill([0, 0]) }] }, { shapes: Array(3).fill({ type: "path", points: Array(700).fill([0, 0]) }) },
    { shapes: [{ type: "text", x: 0, y: 0, text: "x".repeat(61) }] }, { shapes: Array(21).fill({ type: "text", x: 0, y: 0, text: "x" }) }, { shapes: [{ type: "text", x: 0, y: 0, text: { a: 1 } }] },
    { shapes: [], readings: ["<b>"] }, { shapes: [], readings: [1, 2] }, { shapes: [{ ...dot, drag: { a: 1 } }] },
    '{"__proto__":{"shapes":[]}}', JSON.stringify({ shapes: [], more: "x".repeat(64_000) }), "[".repeat(60_000)
  ]) expect(() => read(bad), JSON.stringify(bad)?.slice(0, 80)).toThrow();
  const { texts } = read({ shapes: [{ type: "text", x: 0, y: 0, text: "<b>a</b>\u202e\u200b\u0000\n" }] });
  expect(texts[0]!.text).toBe("<b>a</b>");
});
