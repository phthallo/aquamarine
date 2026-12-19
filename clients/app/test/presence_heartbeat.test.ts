// Presence: a sync after the member used this device says `active=1` on
// GET /changes, at most once a minute, and no sync without use says it.
import { describe, it, expect, vi, afterEach } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";

const signedIn = { server: "https://s", token: "tok", account: "a1" };

afterEach(() => {
  vi.useRealTimers();
});

describe("presence heartbeat", () => {
  it("reports use on the next sync, once a minute at most", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const server = fakeServer();
    const active: boolean[] = [];
    const fetch = (url: RequestInfo | URL, init?: RequestInit) => {
      const u = new URL(String(url));
      if (u.pathname === "/api/v1/changes") active.push(u.searchParams.get("active") === "1");
      return server.fetch(String(url), init);
    };
    const store = await Store.open(memoryStorage(signedIn), { fetch, session: memoryStorage() });
    await store.refresh();
    const synced = async () => {
      active.length = 0;
      await store.sync();
      return active[0];
    };

    expect(await synced()).toBe(false);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    expect(await synced()).toBe(true);
    // Used again within the minute: not reported yet.
    vi.advanceTimersByTime(20_000);
    document.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(await synced()).toBe(false);
    vi.advanceTimersByTime(45_000);
    expect(await synced()).toBe(true);
    // No use since that report.
    vi.advanceTimersByTime(120_000);
    expect(await synced()).toBe(false);
  });
});
