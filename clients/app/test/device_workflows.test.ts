import { describe, it, expect } from "vitest";
import { Store } from "../src/store";
import { runDueWorkflows } from "../src/device_workflows";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages } from "./account_key_fixture";

const due = { enabled: true, failures: 0, last_run: null, next_run_at: null, starts: [{ id: "s1", kind: "schedule", days: "daily", run_at: "06:00", every_hours: null, on_record: null, on_action: null }], conditions: null, runs_on: "device", due: true };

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
});
