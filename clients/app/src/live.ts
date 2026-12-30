// The server's live stream, `GET /api/v1/live`: notices of the workspace's
// changes and the text of this member's AI runs as they are written. The
// store syncs on a notice instead of asking every few seconds, and the AI
// session takes a run's text from it instead of asking for the run. When
// the stream can't be opened or drops, both go back to asking.
//
// It is read with fetch, not EventSource, which can't send the token.
import { clientKind } from "./platform";
import type { AiRun } from "./types";

// A run's reply from `at` (in UTF-16 units) on: the text before it is
// the text this stream already sent for the run.
export interface RunPiece {
  id: string;
  status: AiRun["status"];
  error: string | null;
  // How many changes the run has proposed or made so far.
  actions: number;
  // What it is doing now, in the server's words; null while it writes.
  step?: string | null;
  at: number;
  text: string;
}

export interface LiveTarget { server: string; token: string; account: string; fetch: typeof globalThis.fetch }

export interface LiveHandlers {
  // The stream opened: anything since the last sync may have been missed.
  up(): void;
  // It closed: whatever waits on it goes back to asking.
  down(): void;
  changes(cursor: number): void;
  run(piece: RunPiece): void;
  // What `GET /working` answers changed.
  working(): void;
  // The member put a card of Needs you off, or took that back.
  needs(): void;
  // Something new in the channel with this id.
  channel(id: string): void;
  // The server may have dropped notices.
  missed(): void;
}

// The server sends a comment line every 15 s; a stream silent for longer
// than this has died without closing.
const SILENT_MS = 45_000;
// Waits before opening again after a failure, doubling to the last.
const BACKOFF_MS = [1_000, 2_000, 5_000, 15_000, 30_000, 60_000];
// A server without the route (an older one), or a session it refuses.
const UNAVAILABLE_MS = 5 * 60_000;
const NO_TARGET_MS = 5_000;

const hasDocument = typeof document !== "undefined";

export class Live {
  // Whether the stream is open now.
  up = false;
  // Whether the open stream sends `working`: an older server doesn't, and
  // no server does for a scoped session.
  tellsWorking = false;
  private controller: AbortController | null = null;
  private running = false;
  private failures = 0;
  private wake: (() => void) | null = null;

  constructor(private target: () => LiveTarget | null, private handlers: LiveHandlers, private openWhenHidden: () => boolean) {}

  // Keeps a stream open until `close`. A hidden browser page holds none, so
  // a few background tabs don't use up the browser's connections to the
  // server.
  open() {
    if (this.running) return;
    this.running = true;
    hasDocument && document.addEventListener("visibilitychange", this.visibility);
    void this.loop();
  }

  close() {
    this.running = false;
    hasDocument && document.removeEventListener("visibilitychange", this.visibility);
    this.controller?.abort();
    this.wake?.();
  }

  private get hidden() { return hasDocument && document.hidden && !this.openWhenHidden(); }

  private visibility = () => {
    if (this.hidden) this.controller?.abort();
    else if (!document.hidden) this.wake?.();
  };

  // Opens a new stream for a new session or workspace.
  restart() {
    if (!this.running) return;
    this.controller?.abort();
    this.failures = 0;
    this.wake?.();
  }

  private async loop() {
    while (this.running) {
      if (this.hidden) {
        await this.until(UNAVAILABLE_MS);
        continue;
      }
      // Signed out or the keychain locked: look again soon, which asks
      // nothing of the server.
      const target = this.target();
      if (!target) {
        await this.until(NO_TARGET_MS);
        continue;
      }
      const wait = await this.read(target);
      if (this.running && wait > 0) await this.until(wait + Math.random() * 1000);
    }
  }

  // Reads one stream to its end, and answers how long to wait before the next.
  private async read(target: LiveTarget): Promise<number> {
    const controller = new AbortController();
    this.controller = controller;
    let silent: ReturnType<typeof setTimeout> | null = null;
    const heard = () => {
      if (silent) clearTimeout(silent);
      silent = setTimeout(() => controller.abort(), SILENT_MS);
    };
    try {
      heard();
      const response = await target.fetch(`${target.server}/api/v1/live`, {
        headers: { Accept: "text/event-stream", Authorization: `Bearer ${target.token}`, "X-Aquamarine-Account": target.account, "X-Aquamarine-Client": clientKind() },
        signal: controller.signal
      });
      if (!response.ok || !response.body?.getReader) {
        // Busy servers answer 429 or 503, and a proxy 502 to 504 while a deploy
        // replaces the server; anything else won't change soon.
        if (response.status === 429 || (response.status >= 502 && response.status <= 504)) return this.backoff();
        return UNAVAILABLE_MS;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let event = "message";
      let data = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        heard();
        buffer += decoder.decode(value, { stream: true });
        let end: number;
        while ((end = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, end).replace(/\r$/, "");
          buffer = buffer.slice(end + 1);
          if (line === "") {
            if (data) this.dispatch(event, data);
            event = "message";
            data = "";
          } else if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data += (data ? "\n" : "") + line.slice(5).replace(/^ /, "");
        }
      }
      // The server ends each stream after a few minutes; open the next at once.
      return this.up ? 0 : this.backoff();
    } catch {
      return this.running && this.controller === controller && !this.up ? this.backoff() : 0;
    } finally {
      if (silent) clearTimeout(silent);
      if (this.controller === controller) this.controller = null;
      if (this.up) {
        this.up = this.tellsWorking = false;
        this.handlers.down();
      }
    }
  }

  private dispatch(event: string, data: string) {
    let body: any;
    try {
      body = JSON.parse(data);
    } catch {
      return;
    }
    if (event === "ready") {
      this.up = true;
      this.tellsWorking = body.working === true;
      this.failures = 0;
      this.handlers.up();
    } else if (event === "changes" && typeof body.cursor === "number") this.handlers.changes(body.cursor);
    else if (event === "run" && typeof body.id === "string") this.handlers.run(body as RunPiece);
    else if (event === "working") this.handlers.working();
    else if (event === "needs") this.handlers.needs();
    else if (event === "channel" && typeof body.id === "string") this.handlers.channel(body.id);
    else if (event === "missed") this.handlers.missed();
  }

  private backoff() {
    return BACKOFF_MS[Math.min(this.failures++, BACKOFF_MS.length - 1)];
  }

  // Waits `ms`; `close`, `restart` and the page showing end it early.
  private until(ms: number) {
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        if (this.wake === done) this.wake = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.wake = done;
    });
  }
}
