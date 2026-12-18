import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages } from "./account_key_fixture";
import { inkCache } from "../src/ink/cache";
import { inkChanged } from "../src/ink/feed";
import { saveHandwriting } from "../src/ink/setting";
import { Vault } from "../src/vault";
import type { InkData } from "../src/ink/group";

const signedIn = { server: "https://s", token: "tok", account: "a1" };
const DATA: InkData = { v: 1, mode: "text", anchor: { quote: "Lunch", prefix: "", suffix: " with Anna", start: 0 }, strokes: "AQABAgA=", size: 0.15, color: null, pen: true };

describe("ink", () => {
  it("sends ink on an end-to-end encrypted note sealed, and another device opens it", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    await store.refresh();
    const { id: pageId } = await encryptPages(server, store, "Lunch with Anna");
    const target = { kind: "page" as const, id: pageId };

    const groupId = crypto.randomUUID();
    await inkCache(store).add(target, groupId, DATA);

    const sent = server.state.requests.find((r: { method: string; path: string }) => r.method === "POST" && r.path === "/ink")!;
    expect(sent.body.data).toBeUndefined();
    expect(sent.body.ciphertext).toEqual(expect.any(String));
    expect(JSON.stringify(sent.body)).not.toContain("Lunch");
    expect(JSON.stringify(sent.body)).not.toContain(DATA.strokes);

    // The same person on a second device, which holds the pages key too.
    const other = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    await other.refresh();
    other.api.sealing = store.api.sealing;
    const groups = inkCache(other).groups(target);
    await vi.waitFor(() => expect(groups().map((g) => g.data)).toEqual([DATA]));
  });

  it("writes one ink file per note in the workspace folder and removes it with the note's last ink", async () => {
    saveHandwriting(true);
    const server = fakeServer({ pages: [{ id: "p1", title: "Trip", body: "Lunch with Anna\n", tags: [], updated_at: "2026-11-01T10:00:00Z" }] });
    const store = new Store(memoryStorage({ ...signedIn, "vault_path:a1": "/v" }), { fetch: server.fetch });
    await store.refresh();
    const files = new Map<string, string>();
    const fs = {
      readText: async (p: string) => { if (!files.has(p)) throw new Error(`No such file: ${p}`); return files.get(p)!; },
      writeText: async (p: string, t: string) => { files.set(p, t); },
      mkdir: async () => {},
      remove: async (p: string) => { files.delete(p); },
      readDir: async (p: string) => [...new Set([...files.keys()].filter((f) => f.startsWith(p + "/")).map((f) => f.slice(p.length + 1).split("/")[0]))].map((name) => ({ name, isDirectory: false }))
    };
    const vault = new Vault(store, fs);
    server.state.ink = [{ id: "g1", user_id: "u1", target_kind: "page", target_id: "p1", field: "body", data: DATA, ciphertext: null, key_version: null }];

    await vault.run();
    const file = JSON.parse(files.get("/v/.aquamarine/ink/page-p1.json")!);
    expect(file).toEqual({ target_kind: "page", target_id: "p1", groups: [{ id: "g1", user_id: "u1", data: DATA }] });
    // Obsidian opens the note's own file as it did without ink.
    expect(files.get("/v/Trip.md")).not.toContain(DATA.strokes);

    server.state.ink = [];
    inkChanged({ id: 2, type: "PageInk", record_id: "g1", action: "deleted", record: null });
    await vault.run();
    expect(files.has("/v/.aquamarine/ink/page-p1.json")).toBe(false);
    saveHandwriting(false);
  });
});
