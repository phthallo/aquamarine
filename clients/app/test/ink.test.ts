import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages, grant, identityIndex, identityKey, person } from "./account_key_fixture";
import * as cc from "../src/collection_crypto";
import { CORE, keysFor } from "../src/collection_keys";
import { linkFrameInk } from "../src/extensions/frame_ink";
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

  it("seals event ink under the calendar key while notes, still plain, send theirs plain", async () => {
    const server = fakeServer({ pages: [{ id: "p1", title: "Trip", body: "Lunch with Anna\n", tags: [], updated_at: "2026-11-01T10:00:00Z" }] });
    const store = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    await store.refresh();
    const keys = keysFor(store);
    await keys.ready(true, true);
    const me = await person();
    const key = await identityKey(me, 1);
    server.state.identity = await identityIndex(me, key, server.state.devicePublicKey!, "d1");
    server.state.grants.push(await grant("a1", CORE, "calendar_events", cc.randomBytes(32), key, me, key.id));
    server.state.encrypted[CORE] = { calendar_events: 1 };
    await keys.ready(true);
    await keys.trustApproval();
    await store.refresh();

    const boxed: InkData = { v: 1, mode: "box", anchor: { quote: "Lunch", prefix: "", suffix: "", start: 0 }, scale: "box", strokes: "AQABAgA=", size: 0.125, color: null, pen: false };
    const event = { kind: "event" as const, id: "e1", field: "block@2026-12-20" };
    await inkCache(store).add(event, crypto.randomUUID(), boxed);
    await inkCache(store).add({ kind: "page", id: "p1" }, crypto.randomUUID(), DATA);

    const posts = server.state.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/ink");
    const onEvent = posts.find((r: { body: { target_kind: string } }) => r.body.target_kind === "event")!;
    expect(onEvent.body).toMatchObject({ target_id: "e1", field: "block@2026-12-20", key_version: 1, ciphertext: expect.any(String) });
    expect(JSON.stringify(onEvent.body)).not.toContain("Lunch");
    expect(posts.find((r: { body: { target_kind: string } }) => r.body.target_kind === "page")!.body.data).toEqual(DATA);

    const other = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    await other.refresh();
    other.api.sealing = store.api.sealing;
    const groups = inkCache(other).groups({ kind: "event" });
    await vi.waitFor(() => expect(groups().map((g) => g.data)).toEqual([boxed]));
  });

  it("keeps a view's ink on the record its box names, in the extension's own collections only", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    await store.refresh();
    const sent: unknown[] = [];
    const frame = { el: document.createElement("div"), post: (m: unknown) => sent.push(m), onMessage: () => {}, destroy: () => {} };
    const link = linkFrameInk(frame, store, "people", ["people"], () => "pen");
    link.message({ t: "ink-boxes", boxes: [
      { key: "people/p1/name", x: 0, y: 0, w: 200, h: 40, em: 16, text: "Ada Lovelace" },
      { key: "gifts/g1", x: 0, y: 100, w: 200, h: 40, em: 16, text: "Book" }
    ] });
    const write = (y: number) => {
      link.message({ t: "ink-down" });
      link.message({ t: "ink-stroke", points: [10, y, -1, 150, y, -1], pen: false });
    };
    write(20);
    await vi.waitFor(() => expect(server.state.requests.some((r: { method: string; path: string }) => r.method === "POST" && r.path === "/ink")).toBe(true), { timeout: 3000 });
    write(120);
    link.dispose();
    await new Promise((r) => setTimeout(r, 50));

    const posts = server.state.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/ink");
    expect(posts.map((r: { body: Record<string, unknown> }) => [r.body.target_kind, r.body.target_id, r.body.field, r.body.extension_id, r.body.collection])).toEqual([["record", "p1", "name", "people", "people"]]);
    expect(posts[0].body.data).toMatchObject({ mode: "box", scale: "box", anchor: { quote: "Ada Lovelace" } });
    expect(sent.at(-1)).toEqual({ t: "ink", on: false });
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
