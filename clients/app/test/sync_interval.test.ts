// How often the app asks the server for changes: every 5 s while its window
// is visible and focused, every 30 s otherwise.
import { describe, it, expect, vi, afterEach } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";

const signedIn = { server: "https://s", token: "tok", account: "a1" };

async function started(focused: boolean, visible = true) {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  vi.spyOn(document, "hasFocus").mockReturnValue(focused);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(visible ? "visible" : "hidden");
  const server = fakeServer();
  let asked = 0;
  const fetch = (url: RequestInfo | URL, init?: RequestInit) => {
    if (new URL(String(url)).pathname === "/api/v1/changes") asked++;
    return server.fetch(String(url), init);
  };
  const store = await Store.open(memoryStorage(signedIn), { fetch, session: memoryStorage() });
  await store.refresh();
  store.start();
  await vi.waitFor(() => expect(store.syncing).toBe(false));
  asked = 0;
  return { store, asked: () => asked };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("sync interval", () => {
  it("asks for changes every 5 s while the window is visible and focused", async () => {
    const { store, asked } = await started(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(asked()).toBe(1);
    await vi.advanceTimersByTimeAsync(10000);
    expect(asked()).toBe(3);
    store.stop();
  });

  it.each([
    ["a visible window without focus", false, true],
    ["a hidden window", true, false]
  ])("asks every 30 s in %s", async (_, focused, visible) => {
    const { store, asked } = await started(focused, visible);
    await vi.advanceTimersByTimeAsync(25000);
    expect(asked()).toBe(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(asked()).toBe(1);
    await vi.advanceTimersByTimeAsync(30000);
    expect(asked()).toBe(2);
    store.stop();
  });
});
