// @vitest-environment jsdom
// What a running answer says it is doing.
import { describe, it, expect, vi, onTestFinished } from "vitest";
import { render } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { ThreadBody } from "../src/screens/ai_answer";
import type { Nav } from "../src/screens/shell";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";

const signedIn = () => memoryStorage({ server: "https://s", token: "tok", account: "a1" });

async function ask() {
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const server = fakeServer();
  const ai = fakeAi(server, [], { reply: "Two trains run." });
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => { controller = c; } });
  const send = (event: string, data: object) => controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  const fetch = (url: RequestInfo | URL, init?: RequestInit) =>
    new URL(String(url)).pathname.endsWith("/live")
      ? Promise.resolve(new Response(body, { headers: { "Content-Type": "text/event-stream" } }))
      : ai.fetch(url, init);
  const store = new Store(signedIn(), { fetch });
  await store.refresh();
  store.live.open();
  send("ready", {});
  await vi.waitFor(() => expect(store.live.up).toBe(true));
  const thread = store.ai.branch();
  const nav = {} as Nav;
  const { container, unmount } = render(() => <ThreadBody store={store} nav={nav} route={() => "today"} thread={thread} said={false} send={() => {}} other={() => {}} />);
  onTestFinished(() => {
    unmount();
    store.live.close();
    store.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  await store.ai.ask("When do the trains run?", {}, thread.id);
  const step = (step: string | null, text = "") => send("run", { id: "r1", status: "running", error: null, actions: 0, step, at: 0, text });
  return {
    send, step,
    line: () => container.querySelector(".ai-busy")?.firstChild?.textContent,
    said: () => container.querySelector('[role="status"]')!.textContent
  };
}

describe("the step of a running answer", () => {
  it("changes one line with each step, and goes back to Working once the model writes", async () => {
    const { step, line } = await ask();
    expect(line()).toBe("Working…");
    step("Searching Gmail");
    await vi.waitFor(() => expect(line()).toBe("Searching Gmail…"));
    step("Reading 3 notes");
    await vi.waitFor(() => expect(line()).toBe("Reading 3 notes…"));
    step(null, "Two");
    await vi.waitFor(() => expect(line()).toBe("Working…"));
  });
});
