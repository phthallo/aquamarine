// The server's live stream: the store syncs on a change notice instead of
// every 5 s, the AI bar takes a run's text from it instead of asking for the
// run, and a run with a local model is driven by this device. The fallback
// to asking when the stream is unavailable is the sync interval test's.
import { describe, it, expect, vi, afterEach } from "vitest";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { Store } from "../src/store";
import { RUN_POLL_MS } from "../src/ai_session";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { needsCount } from "../src/needs";

const signedIn = { server: "https://s", token: "tok", account: "a1" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// A stream the test writes events into.
function liveStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => { controller = c; } });
  const encoder = new TextEncoder();
  return {
    // With `signal`, an abort ends the body, as it does for a real response.
    response: (signal?: AbortSignal) => {
      signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")));
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    },
    send: (event: string, data: unknown) => controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)),
    end: () => controller.close()
  };
}

const pathOf = (url: RequestInfo | URL) => new URL(String(url)).pathname.replace(/^\/api\/v1/, "");

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  clearMocks();
});

describe("live stream", () => {
  it("syncs on a change notice, and leaves out the 5 s sync while it is open", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    const server = fakeServer();
    const live = liveStream();
    let asked = 0;
    const fetch = (url: RequestInfo | URL, init?: RequestInit) => {
      if (pathOf(url) === "/live") return Promise.resolve(live.response());
      if (pathOf(url) === "/changes") asked++;
      return server.fetch(String(url), init);
    };
    const store = await Store.open(memoryStorage(signedIn), { fetch, session: memoryStorage() });
    await store.refresh();
    store.start();
    live.send("ready", {});
    await vi.waitFor(() => expect(store.live.up).toBe(true));
    await vi.waitFor(() => expect(store.syncing).toBe(false));
    asked = 0;

    await vi.advanceTimersByTimeAsync(15000);
    expect(asked).toBe(0);

    live.send("changes", { cursor: store.cursor, types: ["Task"] });
    live.send("changes", { cursor: store.cursor + 1, types: ["Task"] });
    await vi.waitFor(() => expect(asked).toBe(1));
    store.stop();
  });

  it.each([
    ["is closed in a browser", { desktop: false }, false],
    ["stays open in the desktop app's main window", { desktop: true }, true],
    ["is closed in the desktop app's launcher", { desktop: true, ownOutbox: true }, false]
  ])("hidden, the stream %s", async (_, { desktop, ...options }, open) => {
    if (desktop) {
      mockWindows("main");
      mockIPC((cmd) => ({ session_token_get: "tok", first_instance: true })[cmd]);
    }
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const server = fakeServer();
    // Signing in opens the stream again, so each request gets its own.
    let live!: ReturnType<typeof liveStream>;
    let asked = 0;
    const fetch = (url: RequestInfo | URL, init?: RequestInit) => {
      if (pathOf(url) === "/changes") asked++;
      if (pathOf(url) !== "/live") return server.fetch(String(url), init);
      live = liveStream();
      live.send("ready", {});
      return Promise.resolve(live.response(init!.signal!));
    };
    const store = await Store.open(memoryStorage(signedIn), { fetch, session: memoryStorage(), ...options });
    await store.refresh();
    store.start();
    await vi.waitFor(() => expect(store.live.up).toBe(true));
    await vi.waitFor(() => expect(store.syncing).toBe(false));

    hidden.mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    await new Promise((done) => setTimeout(done, 20));

    expect(store.live.up).toBe(open);
    if (open) {
      asked = 0;
      live.send("changes", { cursor: store.cursor + 1, types: ["Notification"] });
      await vi.waitFor(() => expect(asked).toBeGreaterThan(0));
    }
    store.stop();
  });

  it("shows a run's reply from the stream, and asks for the run only once it ends", async () => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const server = fakeServer();
    const ai = fakeAi(server, [], { reply: "Hello" });
    const live = liveStream();
    let polled = 0;
    const fetch = (url: RequestInfo | URL, init?: RequestInit) => {
      if (pathOf(url) === "/live") return Promise.resolve(live.response());
      if (/^\/ai\/runs\/r\d+$/.test(pathOf(url))) polled++;
      return ai.fetch(url, init);
    };
    const store = await Store.open(memoryStorage(signedIn), { fetch, session: memoryStorage() });
    await store.refresh();
    store.start();
    live.send("ready", {});
    await vi.waitFor(() => expect(store.live.up).toBe(true));

    expect(await store.ai.ask("Say hello", {})).toBe(true);
    live.send("run", { id: "r1", status: "running", error: null, actions: 0, at: 0, text: "Hel" });
    await vi.waitFor(() => expect(store.ai.runs.at(-1)?.reply).toBe("Hel"));
    live.send("run", { id: "r1", status: "running", error: null, actions: 0, at: 3, text: "lo" });
    await vi.waitFor(() => expect(store.ai.runs.at(-1)?.reply).toBe("Hello"));
    expect(polled).toBe(0);

    live.send("run", { id: "r1", status: "done", error: null, actions: 0, at: 5, text: "" });
    await vi.waitFor(() => expect(store.ai.runs.at(-1)?.status).toBe("done"));
    expect(polled).toBe(1);
    store.stop();
  });

  it.each([
    ["before it asks for the run", 0],
    ["while its request for the run is out", 1]
  ])("follows a running reply no more once the store stops %s", async (_, asked) => {
    const ai = fakeAi(fakeServer(), []);
    const answers: ((response: Response) => void)[] = [];
    const fetch = (url: RequestInfo | URL, init?: RequestInit) => {
      if (/^\/ai\/runs\/r\d+$/.test(pathOf(url))) return new Promise<Response>((resolve) => answers.push(resolve));
      return ai.fetch(url, init);
    };
    const store = await Store.open(memoryStorage(signedIn), { fetch, session: memoryStorage() });
    await store.refresh();
    expect(await store.ai.ask("Say hello", {})).toBe(true);
    await vi.waitFor(() => expect(answers).toHaveLength(asked));
    store.stop();

    answers[0]?.(json({ ...store.ai.runs.at(-1), reply: "Hello" }));
    await new Promise((r) => setTimeout(r, 2 * RUN_POLL_MS));
    expect(answers).toHaveLength(asked);
    expect(store.ai.runs.at(-1)?.reply).not.toBe("Hello");
  });

  it("counts what a run no thread here follows left for Needs you once it ends", async () => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const server = fakeServer({ aiEnabled: true });
    const ai = fakeAi(server, [], { saved: true });
    const live = liveStream();
    const store = await Store.open(memoryStorage(signedIn), { fetch: (url: RequestInfo | URL, init?: RequestInit) => (pathOf(url) === "/live" ? Promise.resolve(live.response()) : ai.fetch(url, init)), session: memoryStorage() });
    await store.refresh();
    store.start();
    live.send("ready", {});
    await vi.waitFor(() => expect(store.live.up).toBe(true));
    await vi.waitFor(() => expect(store.syncing).toBe(false));
    expect(needsCount(store)).toBe(0);

    ai.propose({ id: "w1", run_id: "wf-run", tool: "tasks_create", arguments: { title: "Follow up: invoice" }, summary: "Create task “Follow up: invoice”" });
    server.state.needs.push({ kind: "question", id: "wf-run-2", at: "2026-12-19T09:00:00Z", workflow_name: "Waiting", question: { text: "Which project?", options: [] }, conversation_id: "c2" });
    live.send("run", { id: "wf-run", status: "done", error: null, actions: 1, at: 0, text: "" });
    await vi.waitFor(() => expect(needsCount(store)).toBe(2));
    store.stop();
  });

  it("drops a question from the AI bar once another device dismissed it", async () => {
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const server = fakeServer({ aiEnabled: true });
    const ai = fakeAi(server, []);
    const live = liveStream();
    const question: { text: string; options: string[]; dismissed?: boolean } = { text: "Which project?", options: [] };
    const fetch = (url: RequestInfo | URL, init?: RequestInit) => {
      if (pathOf(url) === "/live") return Promise.resolve(live.response());
      if (pathOf(url) === "/ai/runs/r1") return Promise.resolve(json({ id: "r1", conversation_id: "r1", prompt: "Plan", reply: "", status: "done", error: null, question, actions: [], created_at: "2026-12-18T00:00:00Z" }));
      return ai.fetch(url, init);
    };
    const store = await Store.open(memoryStorage(signedIn), { fetch, session: memoryStorage() });
    await store.refresh();
    store.start();
    live.send("ready", {});
    await vi.waitFor(() => expect(store.live.up).toBe(true));
    expect(await store.ai.ask("Plan", {})).toBe(true);
    live.send("run", { id: "r1", status: "done", error: null, actions: 0, at: 0, text: "" });
    await vi.waitFor(() => expect(needsCount(store)).toBe(1));

    question.dismissed = true;
    live.send("run", { id: "r1", status: "done", error: null, actions: 0, at: 0, text: "" });
    await vi.waitFor(() => expect(needsCount(store)).toBe(0));
    store.stop();
  });

  it("drives a run with a local model on this device", async () => {
    const server = fakeServer({ providerKey: { kind: "openai", base_url: "http://localhost:11434/v1", model: "llama3.1", api_key: null } });
    const sent: { path: string; body: any }[] = [];
    let finished: any = null;
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      const href = String(url);
      const body = init.body ? JSON.parse(init.body as string) : null;
      if (href.startsWith("http://localhost:11434/")) {
        sent.push({ path: new URL(href).pathname, body });
        return json({ choices: [{ message: { content: "Nothing today." }, finish_reason: "stop" }] });
      }
      const path = pathOf(url);
      if (path === "/live") return json({ error: "not found" }, 404);
      if (path === "/ai/runs" && init.method === "POST") {
        return json({
          id: "r1", conversation_id: "r1", prompt: body.prompt, reply: null, status: "running", error: null, question: null, actions: [], created_at: "2026-12-18T00:00:00Z",
          device_loop: { run_id: "r1", instructions: body.prompt, system_prompt: "You are helpful.", provider_id: "p1", tools: [] }
        }, 202);
      }
      if (path === "/ai/runs/r1/finish") {
        finished = body;
        return json({});
      }
      if (path === "/ai/runs/r1") return json({ id: "r1", conversation_id: "r1", prompt: "", reply: finished?.reply ?? null, status: finished ? "done" : "running", error: null, question: null, actions: [], created_at: "2026-12-18T00:00:00Z" });
      return server.fetch(href, init);
    };
    const store = await Store.open(memoryStorage(signedIn), { fetch, session: memoryStorage() });
    await store.refresh();

    expect(await store.ai.ask("What's on today?", { selection: "Lunch with Sam" })).toBe(true);
    await vi.waitFor(() => expect(finished).toEqual({ reply: "Nothing today.", failed: false, error: null }));
    expect(sent).toHaveLength(1);
    expect(sent[0].path).toBe("/v1/chat/completions");
    expect(sent[0].body.messages[0]).toEqual({ role: "system", content: "You are helpful." });
    expect(sent[0].body.messages[1].content).toMatch(/^What's on today\?\n\nSelected text:\nLunch with Sam\n\nNow is /);
    await vi.waitFor(() => expect(store.ai.runs.at(-1)?.reply).toBe("Nothing today."));
    expect(store.ai.runs.at(-1)?.device_loop).toBeUndefined();
  });

  it("stops a local model's run on this device while its request is still out", async () => {
    const server = fakeServer({ providerKey: { kind: "openai", base_url: "http://localhost:11434/v1", model: "llama3.1", api_key: null } });
    let asked: AbortSignal | null = null;
    let cancelled = false;
    let finished = false;
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      const href = String(url);
      const body = init.body ? JSON.parse(init.body as string) : null;
      if (href.startsWith("http://localhost:11434/")) {
        asked = init.signal ?? null;
        // The model never answers; only the abort ends the request.
        return new Promise<Response>((_, fail) => init.signal?.addEventListener("abort", () => fail(new DOMException("aborted", "AbortError"))));
      }
      const path = pathOf(url);
      const running = { id: "r1", conversation_id: "r1", prompt: "Plan", reply: null, status: cancelled ? "cancelled" : "running", error: null, question: null, actions: [], created_at: "2026-12-18T00:00:00Z" };
      if (path === "/live") return json({ error: "not found" }, 404);
      if (path === "/ai/runs" && init.method === "POST") {
        return json({ ...running, prompt: body.prompt, device_loop: { run_id: "r1", instructions: body.prompt, system_prompt: "You are helpful.", provider_id: "p1", tools: [] } }, 202);
      }
      if (path === "/ai/runs/r1/cancel") {
        cancelled = true;
        return json({ ...running, status: "cancelled" });
      }
      if (path === "/ai/runs/r1/finish") finished = true;
      if (path === "/ai/runs/r1") return json(running);
      return server.fetch(href, init);
    };
    const store = await Store.open(memoryStorage(signedIn), { fetch, session: memoryStorage() });
    await store.refresh();

    expect(await store.ai.ask("Plan the hackathon", {})).toBe(true);
    await vi.waitFor(() => expect(asked).not.toBeNull());
    store.ai.cancel(store.ai.thread.id);
    await vi.waitFor(() => expect(asked!.aborted).toBe(true));
    await new Promise((done) => setTimeout(done, 700));
    // The server ended it; the device neither retries nor finishes it.
    expect(finished).toBe(false);
    store.stop();
  });
});

// A change notice makes the store ask for /me, which carries preferences. A
// preference written while that answer is on its way must not be put back.
describe("an older /me", () => {
  it("keeps a preference the server answered after the /me was asked for", async () => {
    const server = fakeServer({ preferences: { layout: { tabs: [{ route: "today" }], active: 0 } } });
    let holdMe = false;
    let release: (() => void) | null = null;
    const fetch = async (url: RequestInfo | URL, init?: RequestInit) => {
      const answer = await server.fetch(url, init);
      if (holdMe && pathOf(url) === "/me" && (init?.method ?? "GET") === "GET") {
        holdMe = false;
        await new Promise<void>((done) => { release = done; });
      }
      return answer;
    };
    const store = new Store(memoryStorage(signedIn), { fetch });
    await store.refresh();

    holdMe = true;
    const syncing = store.sync({ resume: true });
    await vi.waitFor(() => expect(release).not.toBeNull());
    void store.updatePreferences({ layout: { tabs: [{ route: "calendar" }], active: 0 } });
    await store.flush();
    expect(store.outbox).toHaveLength(0);
    release!();
    await syncing;

    expect(store.preferences.layout).toEqual({ tabs: [{ route: "calendar" }], active: 0 });
    store.stop();
  });
});
