// The page's side of a simulation: when its code runs, for how long, and what
// of its answers gets through. The code itself runs in a worker of its own
// (simulation_worker.ts), and nothing that comes back is trusted.
import wasmUrl from "@jitl/quickjs-wasmfile-release-sync/wasm?url";
import { inTauri } from "../platform";
import { startWorker } from "../workers";
import type { SimulationPart } from "../types";
import type { Ask, Inputs } from "./interpreter";
import { readPicture, type SimulationPicture } from "./read";
import workerUrl from "./simulation_worker?worker&url";

// The time for an answer, in ms. The code has no part in `ready`, which a slow
// network can hold up.
const WAIT = { ready: 20_000, start: 2_000, step: 1_000 };
const PICTURE = 1000 / 30;
// Seconds, the same on every screen: small enough that a swing keeps its height
// (the tool tells the model how), and a whole number of them in a picture.
const STEP = 1 / 60;
// The steps before one picture. A device that needs more goes slower instead.
const STEPS = 12;
const AT_ONCE = 4;

export const canSimulate = () => typeof Worker === "function" && typeof WebAssembly === "object";

let compiled: Promise<WebAssembly.Module> | undefined;
// Once for all of them: each worker gets the module and fetches nothing.
function interpreter() {
  const load = () => fetch(new URL(wasmUrl, document.baseURI).href);
  compiled ??= WebAssembly.compileStreaming(load())
    // For a server that names another type for the file.
    .catch(async () => WebAssembly.compile(await (await load()).arrayBuffer()))
    .catch((e) => { compiled = undefined; throw e; });
  return compiled;
}

// The desktop app's policy allows a worker only from a blob. Where its engine
// is Chromium (Windows), such a worker can import only a blob too, so there
// the app's own file is handed over as one.
let file: Promise<string> | undefined;
function workerFile() {
  file ??= (inTauri()
    ? fetch(new URL(workerUrl, document.baseURI).href).then(async (r) => URL.createObjectURL(new Blob([await r.text()], { type: "text/javascript" })))
    : Promise.resolve(workerUrl)).catch((e) => { file = undefined; throw e; });
  return file;
}

class Runtime {
  private readonly worker: Worker;
  constructor(url: string) { this.worker = startWorker(url); }
  static async open(code: string) {
    const [wasm, url] = await Promise.all([interpreter(), workerFile()]);
    const runtime = new Runtime(url);
    try { await runtime.send({ wasm, code }, WAIT.ready); } catch (e) { runtime.end(); throw e; }
    return runtime;
  }
  send(message: Ask | { wasm: WebAssembly.Module; code: string }, ms: number): Promise<string> {
    return new Promise((done, failed) => {
      let due = performance.now() + ms;
      const late = () => {
        // A computer that slept: the worker did too.
        if (performance.now() - due > 500) { due = Infinity; timer = setTimeout(late, ms); } else failed(new Error("late"));
      };
      let timer = setTimeout(late, ms);
      this.worker.onerror = () => { clearTimeout(timer); failed(new Error("worker")); };
      this.worker.onmessage = ({ data }: MessageEvent<unknown>) => {
        clearTimeout(timer);
        if (typeof data === "string") done(data); else failed(new Error("code"));
      };
      this.worker.postMessage(message);
    });
  }
  end() { this.worker.terminate(); }
}

// Those that have a runtime, the one that got its last first.
const holders = new Set<Simulation>();
let waiting: (() => void)[] = [];
const changed = () => { const all = waiting; waiting = []; for (const go of all) go(); };

// Those whose code broke a limit in this visit, with the last text of each.
// They don't start by themselves again.
const stopped = new Map<string, string[]>();
const keyOf = (part: SimulationPart) => JSON.stringify([part.code, part.x, part.y, part.sliders, part.switches]);
export const stoppedWith = (part: SimulationPart) => stopped.get(keyOf(part));
export const allowAgain = (part: SimulationPart) => { stopped.delete(keyOf(part)); };
export const stopFor = (part: SimulationPart, lines: string[]) => { stopped.set(keyOf(part), lines); };

interface Shown { picture: (picture: SimulationPicture) => void; paused: () => void; stopped: () => void }

export class Simulation {
  playing = false;
  // Nothing has moved since the start, so a start with other inputs is the same.
  fresh = true;
  private seen = false;
  private held = false;
  private leaving = false;
  private ended = false;
  private want: "start" | "draw" | undefined = "start";
  private pull: { name: string; x: number; y: number } | undefined;
  private runtime: Runtime | undefined;
  private kept: string | undefined;
  private busy: Promise<void> | undefined;
  // When the last picture was asked for, and the time it left over.
  private last = 0;
  private rest = 0;

  constructor(private readonly part: SimulationPart, private inputs: Inputs, private readonly shown: Shown) {}

  // On the screen, in a tab that is looked at.
  see(on: boolean) {
    this.seen = on;
    if (on) this.work(); else if (!this.playing && this.runtime) void this.release();
  }
  set(inputs: Inputs) {
    this.inputs = inputs;
    if (!this.playing || this.held) this.want = this.fresh ? "start" : this.want ?? "draw";
    this.work();
  }
  play() {
    this.playing = true;
    this.fresh = false;
    if (holders.delete(this)) holders.add(this);
    this.work();
  }
  pause() { this.playing = false; }
  restart() {
    this.fresh = !this.playing;
    this.kept = this.pull = undefined;
    this.want = "start";
    this.work();
  }
  // It stands while a shape is held.
  hold(on: boolean) { this.held = on; this.work(); }
  drag(name: string, x: number, y: number) {
    this.fresh = false;
    this.pull = { name, x, y };
    this.work();
  }
  end() {
    this.ended = true;
    this.runtime?.end();
    this.runtime = undefined;
    holders.delete(this);
    changed();
  }

  private get runs() { return this.playing && !this.held; }
  private get idle() { return !this.busy && !this.held; }

  private work() {
    this.busy ??= this.loop().catch(() => {
      if (this.ended) return;
      this.end();
      this.shown.stopped();
    }).finally(() => {
      this.busy = undefined;
      this.last = this.rest = 0;
      changed();
      // What came in between the last look and now.
      if (this.next()) this.work();
    });
  }
  private next() {
    return !this.ended && this.seen && !this.leaving && (this.want ?? (this.pull ? "drag" : this.runs ? "step" : undefined));
  }
  private async loop() {
    for (let next = this.next(); next; next = this.next()) {
      let steps = 0;
      if (next === "step") {
        steps = await this.due();
        if (this.next() !== "step") continue;
        if (!steps) continue;
      } else this.last = 0;
      const { inputs, pull } = this;
      if (!this.runtime) {
        if (!(await this.room())) continue;
        const runtime = await Runtime.open(this.part.code);
        // Gone while it loaded.
        if (this.ended) return runtime.end();
        this.runtime = runtime;
        if (next !== "start" || this.kept !== undefined) {
          await this.ask({ ask: "start", inputs, ...(this.kept === undefined ? {} : { kept: this.kept }) }, WAIT.start);
          this.kept = undefined;
          if (next === "draw" && this.want === "draw") this.want = undefined;
          continue;
        }
      }
      if (next === "drag") this.pull = undefined; else if (next !== "step") this.want = undefined;
      if (next === "start") await this.ask({ ask: "start", inputs }, WAIT.start);
      else await this.ask(next === "step" ? { ask: "step", inputs, steps, dt: STEP } : next === "drag" ? { ask: "drag", inputs, ...pull! } : { ask: "draw", inputs }, WAIT.step);
    }
  }
  private async ask(ask: Ask, ms: number) {
    const answer = await this.runtime!.send(ask, ms);
    if (!this.ended) this.shown.picture(readPicture(answer, this.part));
  }

  // The steps for the time since the last picture, at most 30 pictures a
  // second. The time before it stood or was out of sight never counts.
  private async due() {
    const now = await new Promise<number>(requestAnimationFrame);
    if (!this.last) { this.last = now; return 1; }
    if (now - this.last < PICTURE - 1) return 0;
    const time = this.rest + (now - this.last) / 1000, steps = Math.min(STEPS, Math.floor(time / STEP));
    this.rest = steps === STEPS ? 0 : time - steps * STEP;
    this.last = now;
    return steps;
  }

  // A place among those that may have a runtime. One that stands gives its
  // place to another; where all run, only a press of Play takes one.
  private async room(): Promise<boolean> {
    while (!holders.has(this)) {
      if (holders.size < AT_ONCE) { holders.add(this); break; }
      const all = [...holders];
      const one = all.find((s) => s.idle) ?? (this.playing ? all.find((s) => s.playing) : undefined);
      if (!one) await new Promise<void>((go) => { waiting.push(go); });
      else {
        if (one.playing && !one.idle) { one.pause(); one.shown.paused(); }
        await one.release();
      }
      if (!this.next()) return false;
    }
    return true;
  }
  // Ends the runtime and keeps its state. One whose state can't be kept starts
  // anew the next time.
  private async release() {
    if (this.leaving) return void (await new Promise<void>((go) => { waiting.push(go); }));
    this.leaving = true;
    await this.busy;
    const { runtime } = this;
    if (runtime && !this.ended) {
      const kept = this.fresh ? undefined : await runtime.send({ ask: "keep" }, WAIT.step).catch(() => undefined);
      if (this.want !== "start") this.kept = kept;
      runtime.end();
      this.runtime = undefined;
    }
    holders.delete(this);
    this.leaving = false;
    changed();
    if (this.next()) this.work();
  }
}
