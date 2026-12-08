import { describe, it, expect } from "vitest";
import { Store } from "../src/store";
import { notesSince, runDueWorkflows } from "../src/device_workflows";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages } from "./account_key_fixture";

const due = { enabled: true, failures: 0, last_run: null, next_run_at: null, starts: [{ id: "s1", kind: "schedule", days: "daily", run_at: "06:00", every_hours: null, on_record: null, on_action: null }], conditions: null, runs_on: "device", due: true };

describe("device workflows", () => {
  it("claims a due workflow and runs it with the encrypted notes this device decrypts and its extension's tagged notes, sends no changed notes to an extension without read:notes, and skips one another device claimed", async () => {
    const server = fakeServer({
      workflows: [
        {
          ...due, id: "d1", name: "Brief", instructions: "Summarise", since: "2026-10-01T00:00:00Z",
          device_context: { extension: "friends", notes: true, people: false, changed_notes: true }
        },
        { ...due, id: "d2", name: "Taken", instructions: "Other", claimed: true },
        {
          ...due, id: "d3", name: "Tally", instructions: "Count", since: "2026-10-01T00:00:00Z",
          device_context: { extension: "tally", notes: false, people: false, changed_notes: false }
        }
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
    expect(sent("POST", "/workflows/d3/run")).toEqual([{ notes: [], since: "2026-10-01T00:00:00Z", through: null, more: false }]);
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
