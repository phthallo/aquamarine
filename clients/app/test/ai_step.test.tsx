// @vitest-environment jsdom
// What a running answer says it is doing.
import { describe, it, expect, vi, onTestFinished } from "vitest";
import { render } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { ThreadBody } from "../src/screens/ai_answer";
import { todayScreen } from "../src/screens/today";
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

  it("is read out at most once in 4 seconds, with the newest step, and not after the answer", async () => {
    const { send, step, line, said } = await ask();
    await vi.advanceTimersByTimeAsync(0);
    expect(said()).toBe("Working…");
    step("Searching Gmail");
    step("Reading 3 notes");
    await vi.advanceTimersByTimeAsync(3000);
    expect(line()).toBe("Reading 3 notes…");
    expect(said()).toBe("Working…");
    await vi.advanceTimersByTimeAsync(1000);
    expect(said()).toBe("Reading 3 notes…");

    step("Searching the web");
    await vi.advanceTimersByTimeAsync(1000);
    send("run", { id: "r1", status: "done", error: null, actions: 0, step: null, at: 0, text: "" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(line()).toBeUndefined();
    expect(said()).toBe("");
  });

  it("shows in Today's folded reply, which a screen reader hears as Working throughout", async () => {
    const server = fakeServer();
    server.me.user.ai_enabled = true;
    const ai = fakeAi(server, []);
    let step: string | null = null;
    const store = new Store(signedIn(), { fetch: async (url, init) => {
      const answer = await ai.fetch(String(url), init);
      if (!/\/ai\/runs\/r1$/.test(String(url))) return answer;
      return new Response(JSON.stringify({ ...await answer.json(), status: "running", step }), { headers: { "Content-Type": "application/json" } });
    } });
    await store.refresh();
    const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn(), open: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    onTestFinished(() => { screen.dispose!(); screen.el.remove(); store.stop(); });

    void store.captureChat.send("When do the trains run?");
    const fold = () => screen.el.querySelector(".tray-log .tray-ai-toggle");
    const seen = () => fold()?.querySelector('span[aria-hidden="true"]')?.textContent;
    const heard = () => {
      const copy = fold()!.cloneNode(true) as Element;
      copy.querySelectorAll('[aria-hidden="true"]').forEach((hidden) => hidden.remove());
      return copy.textContent;
    };
    await vi.waitFor(() => expect(seen()).toBe("Working…"));
    const before = heard();
    expect(before).toMatch(/^Reply to .+: Working…$/);
    step = "Searching Gmail";
    await vi.waitFor(() => expect(seen()).toBe("Searching Gmail…"), { timeout: 5000 });
    expect(heard()).toBe(before);
  });
});
