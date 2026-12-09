import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { notesSince, runDueWorkflows, watchDeviceWorkflows } from "../src/device_workflows";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages } from "./account_key_fixture";

const due = { enabled: true, failures: 0, last_run: null, next_run_at: null, trigger: "schedule", days: "daily", run_at: "06:00", runs_on: "device", due: true };

describe("device workflows", () => {
  it("claims a due workflow and runs it with the encrypted notes this device decrypts and its extension's tagged notes, and skips one another device claimed", async () => {
    const server = fakeServer({
      workflows: [
        {
          ...due, id: "d1", name: "Brief", instructions: "Summarise", since: "2026-10-01T00:00:00Z",
          device_context: { extension: "friends", notes: true, people: false }
        },
        { ...due, id: "d2", name: "Taken", instructions: "Other", claimed: true }
      ]
    });
    const ai = fakeAi(server, [], { saved: true });
    // The app opens encrypted note bodies from their ciphertext.
    const fetch: typeof ai.fetch = (input: unknown, init?: object) => new URL(String(input)).pathname.endsWith("/encryption/pages/records")
      ? Promise.resolve(Response.json(server.state.pages.filter((p: { ciphertext?: string }) => p.ciphertext).map(({ id, updated_at, ciphertext, key_version }: Record<string, unknown>) => ({ id, updated_at, ciphertext, key_version }))))
      : ai.fetch(input, init);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const { id } = await encryptPages(server, store, "Lunch with Anna");
    server.me.user.ai_enabled = true;
    await store.refresh();

    await runDueWorkflows(store, async () => {});

    const sent = (method: string, path: string) => server.state.requests.filter((r: { method: string; path: string }) => r.method === method && r.path === path).map((r: { body: unknown }) => r.body);
    expect(sent("POST", "/workflows/d1/run")).toEqual([{
      notes: [{ id, title: "Diary", body: "Lunch with Anna", updated_at: "2026-11-01T10:00:00Z" }],
      since: "2026-10-01T00:00:00Z", through: "2026-11-01T10:00:00Z", more: false,
      context: { notes: [{ id, title: "Diary", body: "Lunch with Anna", cut: false, updated_at: "2026-11-01T10:00:00Z" }] }
    }]);
    expect(sent("POST", "/workflows/d2/run")).toEqual([]);
    store.stop();
  });

  it("tells the server that a browser runs workflows only while open, and takes runs only once the member's AI is on", async () => {
    vi.useFakeTimers({ toFake: ["setInterval"] });
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    watchDeviceWorkflows(store);
    const reports = async () => {
      await new Promise((done) => setTimeout(done, 0));
      return server.state.requests.filter((r: { path: string }) => r.path === "/session/capabilities").map((r: { body: unknown }) => r.body);
    };
    await store.refresh();
    await store.refresh();
    const off = { runs_workflows: false, background: false, platform: "browser" };
    expect(await reports()).toEqual([off]);
    server.me.user.ai_enabled = true;
    await store.refresh();
    await store.refresh();
    expect(await reports()).toEqual([off, { ...off, runs_workflows: true }]);
    vi.clearAllTimers();
    vi.useRealTimers();
    store.stop();
  });

  it("starts a first run with the most recently changed notes however old they are, and a later run with the notes changed since", async () => {
    const now = Date.parse("2026-12-08T00:00:00Z");
    const day = 86_400_000;
    const at = (daysAgo: number) => new Date(now - daysAgo * day).toISOString();
    // 45 notes changed between 100 and 144 days ago, then one yesterday.
    const ages = [...Array.from({ length: 45 }, (_, i) => 100 + i), 1];
    const pages = new Map(ages.map((age) => [`n${age}`, { id: `n${age}`, title: `Note ${age}`, body: `Body ${age}`, updated_at: at(age) }]));
    const store = { pages, loadPage: async (id: string) => pages.get(id) } as unknown as Store;

    const first = await notesSince(store, null, now);
    expect(first.notes.map((n) => n.id)).toEqual([...ages.slice(0, 45).filter((age) => age < 139).reverse(), 1].map((age) => `n${age}`));
    expect(first).toMatchObject({ since: null, through: at(1), more: false });

    const later = await notesSince(store, at(50), now);
    expect(later.notes.map((n) => n.id)).toEqual(["n1"]);
  });
});
