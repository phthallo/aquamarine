// Runs a browser task from this app where notes are end-to-end encrypted. The
// server and the extension's Task tab do as in any task, but what the two say
// of pages goes through the server encrypted with a key made here, which the
// start link's fragment gives to the Task tab. The rules are the server's own
// (crates/aquamarine-core/src/browser_task), the model is asked by
// device_loop.ts, and what the member's devices show is sealed with the
// notes' key. Kept in memory only: when the app closes, the task ends.
import { ApiError, Superseded } from "./api";
import { decrypt, encode, encrypt, randomBytes } from "./collection_crypto";
import { errorText, modelFor, ProviderError, toolResultMessages, type Message, type Turn } from "./device_loop";
import { nowLine } from "./device_time";
import { providerUsable } from "./device_workflows";
import type { Store } from "./store";
import { webLocks } from "./store/shared";
import type { AiRun, BrowserTask, DeviceTool } from "./types";
import { wasmRuns } from "./wasm_runs";

interface Sealed { id: string; ciphertext: string; key_version: number }
interface Event { name: string; id?: string; sealed?: string }
// What the app has yet to tell the server.
interface Pending {
  events: Event[];
  unanswered?: string[];
  drop_pauses?: boolean;
  panel?: Sealed;
  waiting?: number;
  cards?: Sealed;
  end?: { reason: string; error?: string | undefined; reply?: Sealed };
}
interface Heard {
  messages?: { seq: number; sealed: string }[];
  pause?: boolean;
  connected?: boolean;
  started?: boolean;
  ended?: boolean;
  title?: string;
  sites?: unknown[];
  own?: string[];
  key_version?: number;
}
// `Driver::step`.
interface Step {
  events: { name: string; data: { id?: string } }[];
  unanswered: string[];
  drop_pauses: boolean;
  results: { id: unknown; content: unknown; error: boolean }[];
  think: boolean;
  cards: string[];
  task: BrowserTask;
  end: { reason: string; said: string | null } | null;
}

const RETRY_MS = [1_000, 2_000, 5_000, 15_000, 30_000];
// `RETRIES` in routes/ai/browser/turn.rs.
const MODEL_RETRY_MS = [4_000, 8_000];
type Happened = { messages?: unknown[]; pause?: boolean; answer?: { text: string; calls: Turn["calls"] } };
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
// Bound to the task and to who reads it.
const toTab = (run: string) => `browser-task|${run}|tab`;
const toApp = (run: string) => `browser-task|${run}|app`;
const passes = (e: unknown) => e instanceof ProviderError && (e.failure.cause === "unreachable" || [408, 409, 429].includes(e.failure.status ?? 0) || (e.failure.status ?? 0) >= 500);

// Starts the task and runs it on. Answers its run and the fragment for its
// start link.
export async function startSealedTask(store: Store, attrs: { prompt: string; sites?: string[]; canvas_id?: string }): Promise<{ run: AiRun; fragment: string }> {
  const problem = await store.writeBlocked("pages");
  if (problem) throw new ApiError(403, problem);
  if (!(await providerUsable(store))) throw new ApiError(422, "This app can't reach your AI model. Start it from the desktop app.");
  await wasmRuns();
  const settings = await store.api.aiSettings();
  const provider = settings.providers.find((p) => p.selected) ?? settings.providers[0];
  const run = await store.api.post<AiRun>("/browser/tasks", { ...attrs, runs_in_app: true });
  const key = randomBytes(32);
  const drive = () => new Drive(store, run.id, attrs.prompt, provider!.id, key, attrs.canvas_id).go();
  const locks = webLocks();
  // The lock also keeps a browser from freezing this tab in the background.
  void (locks ? locks.request(`aquamarine:run:${run.id}`, {}, drive) : drive());
  return { run, fragment: `#${encode(key)}` };
}

class Drive {
  private api: Store["api"];
  private sealing: NonNullable<Store["api"]["sealing"]>;
  private zone: string | undefined;
  private after = 0;
  private pending: Pending = { events: [] };
  private sending: Promise<void> = Promise.resolve();
  private stop = new AbortController();
  private driver: InstanceType<Awaited<ReturnType<typeof wasmRuns>>["BrowserTaskDriver"]> | null = null;
  private transcript: Message[] = [];
  private title = "";
  private connected = false;
  private keyVersion: number | undefined;
  private task: BrowserTask | null = null;
  private cards: string[] = [];
  private cardsId = crypto.randomUUID();
  private end: Step["end"] = null;
  // What of the three was last sealed.
  private panelSealed = "";
  private cardsSealed = "[]";
  // Steps run one after the other.
  private steps: Promise<void> = Promise.resolve();

  constructor(store: Store, private run: string, private prompt: string, private provider: string, private key: Uint8Array, private canvas: string | undefined) {
    // This workspace's, also once another one is open.
    this.api = store.api;
    this.sealing = store.api.sealing!;
    this.zone = store.timezone;
  }

  async go() {
    try {
      for (let failed = 0; !this.stop.signal.aborted;) {
        let heard: Heard;
        try {
          heard = await this.api.post<Heard>(`/browser/tasks/${this.run}/drive`, { after: this.after, wait: true, events: [] });
          failed = 0;
        } catch (e) {
          if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 429) return;
          await sleep(RETRY_MS[Math.min(failed++, RETRY_MS.length - 1)]!);
          continue;
        }
        await this.heard(heard);
      }
    } catch (e) {
      await this.fail(e);
    } finally {
      this.stop.abort();
      this.driver?.free();
      this.driver = null;
    }
  }

  private async heard(heard: Heard) {
    if (heard.ended) { this.stop.abort(); return; }
    this.connected = !!heard.connected;
    if (heard.title) this.title = heard.title;
    if (!this.driver) {
      if (!heard.started) return;
      const { BrowserTaskDriver } = await wasmRuns();
      this.driver = new BrowserTaskDriver(JSON.stringify({ run: this.run, title: heard.title, sites: heard.sites, own: heard.own }), Date.now());
    }
    // A key that was changed meanwhile: what the server keeps has to be
    // sealed again.
    if (heard.key_version !== this.keyVersion) {
      if (this.keyVersion !== undefined) {
        await this.sealing.reload().catch(() => {});
        this.panelSealed = "";
        this.cardsSealed = "[]";
      }
      this.keyVersion = heard.key_version;
    }
    const messages: unknown[] = [];
    for (const { seq, sealed } of heard.messages ?? []) {
      messages.push(JSON.parse(await decrypt(this.key, sealed, toApp(this.run))));
      this.after = seq;
    }
    await this.step({ messages, pause: !!heard.pause });
  }

  private step(happened: Happened): Promise<void> {
    const done = this.steps.then(() => this.stepOnce(happened));
    this.steps = done.catch(() => {});
    return done;
  }

  private async stepOnce(happened: Happened) {
    if (!this.driver) return;
    const step: Step = JSON.parse(this.driver.step(JSON.stringify({ ...happened, connected: this.connected }), Date.now()));
    const { pending } = this;
    for (const { name, data } of step.events) {
      pending.events.push(name === "pause" ? { name } : { name, ...(data.id && { id: data.id }), sealed: await encrypt(this.key, JSON.stringify(data), toTab(this.run)) });
    }
    pending.unanswered = step.unanswered;
    pending.drop_pauses ||= step.drop_pauses;
    this.task = step.task;
    this.cards = step.cards;
    this.end ??= step.end;
    if (step.results.length) this.transcript.push({ results: step.results });
    if (step.think) void this.think().catch((e) => this.fail(e));
    await this.seal();
    await this.send();
  }

  // Seals what the member's devices show, where it has changed. While
  // another workspace is open, or the key can't be had, it stays to be
  // sealed at the next step, and the task's end waits for its cards.
  private async seal() {
    const { pending } = this;
    const { state, sites, steps, waiting, paused_by } = this.task!;
    const panel = { state, sites, steps, waiting, paused_by };
    const [panelText, cardsText] = [JSON.stringify(panel), JSON.stringify(this.cards)];
    try {
      if (panelText !== this.panelSealed) {
        pending.panel = await this.sealed(this.run, panel);
        pending.waiting = waiting.length;
        this.panelSealed = panelText;
      }
      if (cardsText !== this.cardsSealed) {
        const count = this.cards.length === 1 ? "1 result" : `${this.cards.length} results`;
        const summary = `Add ${count} to ${this.canvas ? "a canvas" : `a new canvas “${this.title}”`}`;
        pending.cards = await this.sealed(this.cardsId, { arguments: { title: this.title, cards: this.cards }, summary });
        this.cardsSealed = cardsText;
      }
      if (this.end) {
        const { reason, said } = this.end;
        pending.end = { reason, ...(reason === "failed" ? { error: said ?? undefined } : said ? { reply: await this.sealed(this.run, { reply: said }) } : {}) };
      }
    } catch (e) {
      if (!(e instanceof Superseded) && !(e instanceof ApiError)) throw e;
    }
  }

  private async sealed(id: string, data: unknown): Promise<Sealed> {
    const { ciphertext, key_version } = await this.sealing.wrapped(id, data);
    return { id, ciphertext, key_version };
  }

  // Tells the server what is pending, in order. What it didn't take is sent
  // again with the next.
  private send(): Promise<void> {
    const sent = this.sending.then(async () => {
      const { pending } = this;
      if (!pending.events.length && !pending.panel && !pending.cards && !pending.end && !pending.drop_pauses) return;
      this.pending = { events: [] };
      try {
        const heard = await this.api.post<Heard>(`/browser/tasks/${this.run}/drive`, { after: this.after, ...pending });
        if (heard.ended || pending.end) this.stop.abort();
      } catch (e) {
        if (!(e instanceof ApiError) || (e.status >= 400 && e.status < 500 && ![409, 429].includes(e.status))) throw e;
        // The notes moved to a new key: both are sealed again.
        if (e.status === 409) {
          delete pending.panel;
          delete pending.cards;
          delete pending.end;
          this.keyVersion = -1;
        }
        const { events, ...newer } = this.pending;
        this.pending = { ...pending, ...newer, events: [...pending.events, ...events] };
        await sleep(RETRY_MS[0]!);
        void this.send().catch((again) => this.fail(again));
      }
    });
    this.sending = sent.catch(() => {});
    return sent;
  }

  private model: ReturnType<typeof modelFor> | null = null;
  // One request to the model for the next actions.
  private async think() {
    const { browser_task_offer, browser_task_shorten } = await wasmRuns();
    const { signal } = this.stop;
    this.model ??= modelFor(this.api, this.provider, this.run, signal);
    const { key, ask } = await this.model;
    if (!this.transcript.length) {
      const zone = this.zone ? `\n\nTheir time zone is ${this.zone}.` : "";
      this.transcript.push({ role: "user", content: `The member asks: ${this.prompt}${zone}${nowLine(this.zone)}\n\n${this.driver!.choices()}` });
    }
    // The tool results wait in the form the driver gave them, which is the
    // same for each kind of provider.
    this.transcript = this.transcript.flatMap((m) => ("results" in m ? toolResultMessages(key.kind, m.results as Step["results"]) : [m]));
    const { system, tools }: { system: string; tools: DeviceTool[] } = JSON.parse(browser_task_offer());
    for (let failed = 0; ; failed++) {
      const sent: Message[] = JSON.parse(browser_task_shorten(JSON.stringify(this.transcript)));
      const before = JSON.stringify(sent).length;
      try {
        const { turn, transcript } = await ask(system, tools, sent);
        if (signal.aborted) return;
        // Its thinking was refused, and would be again.
        if (JSON.stringify(transcript).length !== before) this.transcript = transcript;
        if (turn.calls.length) this.transcript.push(turn.message);
        await this.step({ answer: { text: turn.text, calls: turn.calls } });
        return;
      } catch (e) {
        if (signal.aborted) return;
        if (failed >= MODEL_RETRY_MS.length || !passes(e)) throw e;
        await sleep(MODEL_RETRY_MS[failed]!);
      }
    }
  }

  // Ends the task as failed. The error never holds text of a page.
  private async fail(e: unknown) {
    if (this.stop.signal.aborted) return;
    this.stop.abort();
    const error = e instanceof ProviderError || e instanceof ApiError ? errorText(e) : "The task stopped in the app.";
    await this.api.post(`/browser/tasks/${this.run}/drive`, { after: this.after, ...(this.pending.cards && { cards: this.pending.cards }), end: { reason: "failed", error } }).catch(() => {
      // The server ends it once it has not heard from the app for a while.
    });
  }
}

