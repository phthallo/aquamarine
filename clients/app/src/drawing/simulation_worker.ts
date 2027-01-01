// Runs one simulation beside the page (simulation.ts) and nothing else. It is
// given the interpreter, the code and numbers. The server knows this file by
// its name (web_app.rs) and sends it with a policy that refuses requests.
import { Interpreter, loadInterpreter, type Ask } from "./interpreter";

// The interpreter's code can reach no global of this worker. These go anyway,
// as nothing here needs the network or storage.
const GONE = ["fetch", "XMLHttpRequest", "WebSocket", "WebSocketStream", "EventSource", "WebTransport", "RTCPeerConnection", "importScripts", "Worker", "SharedWorker", "indexedDB", "caches", "BroadcastChannel", "navigator", "FontFace", "fonts", "webkitRequestFileSystem", "webkitRequestFileSystemSync"];
for (let at = self as object | null; at; at = Object.getPrototypeOf(at)) for (const name of GONE) Reflect.deleteProperty(at, name);

let interpreter: Interpreter | undefined;
self.onmessage = async ({ data }: MessageEvent<{ wasm: WebAssembly.Module; code: string } | Ask>) => {
  try {
    if ("wasm" in data) {
      interpreter = new Interpreter(await loadInterpreter(data.wasm), data.code);
      self.postMessage("");
    } else self.postMessage(interpreter!.ask(data));
  } catch {
    self.postMessage(null);
  }
};
