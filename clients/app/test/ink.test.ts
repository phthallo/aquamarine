import { afterAll, afterEach, beforeAll, beforeEach, describe, it, expect, vi } from "vitest";
import { createRoot } from "solid-js";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { memoryIdb } from "./memory_idb";
import { encryptPages, grant, identityIndex, identityKey, person } from "./account_key_fixture";
import * as cc from "../src/collection_crypto";
import { CORE, keysFor } from "../src/collection_keys";
import { linkFrameInk } from "../src/extensions/frame_ink";
import { database, request } from "../src/idb";
import { inkCache } from "../src/ink/cache";
import { inkChanged } from "../src/ink/feed";
import { saveHandwriting } from "../src/ink/setting";
import { sendWaiting } from "../src/ink/waiting";
import { clearUndo, redoLast, undoLast, undoNote } from "../src/notify";
import { Vault } from "../src/vault";
import type { InkData } from "../src/ink/group";

const signedIn = { server: "https://s", token: "tok", account: "a1" };
const DATA: InkData = { v: 1, mode: "text", anchor: { quote: "Lunch", prefix: "", suffix: " with Anna", start: 0 }, strokes: "AQABAgA=", size: 0.15, color: null, pen: true };

const inkReads = (server: ReturnType<typeof fakeServer>) => server.state.requests.filter((r: { method: string; path: string }) => r.method === "GET" && r.path === "/ink").length;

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

  it("undoes a stroke, a drawn group and other changes in the order they were made, and redoes ink", async () => {
    clearUndo();
    const server = fakeServer();
    const store = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    await store.refresh();
    const frame = { el: document.createElement("div"), post: () => {}, onMessage: () => {}, destroy: () => {} };
    const link = linkFrameInk(frame, store, "people", ["people"], () => "pen");
    link.message({ t: "ink-boxes", boxes: [{ key: "people/p1/name", x: 0, y: 0, w: 200, h: 40, em: 16, text: "Ada Lovelace" }] });
    const write = (y: number) => {
      link.message({ t: "ink-down" });
      link.message({ t: "ink-stroke", points: [10, y, -1, 150, y, -1], pen: false });
    };
    const groups = inkCache(store).groups({ kind: "record", extension: "people" });
    write(20);
    await vi.waitFor(() => expect(groups()).toHaveLength(1), { timeout: 3000 });
    const task = vi.fn();
    undoNote("Task done", task);
    write(30);

    await undoLast();
    expect([task.mock.calls.length, groups().length]).toEqual([0, 1]);
    await undoLast();
    expect([task.mock.calls.length, groups().length]).toEqual([1, 1]);
    await undoLast();
    expect(groups()).toHaveLength(0);
    expect(link.canUndo()).toBe(false);
    await redoLast();
    expect(groups()).toHaveLength(1);
    expect(link.canUndo()).toBe(true);
    link.dispose();
  });

  it("names where undone ink was, doesn't wait for the server, and keeps the toolbar's Undo in step with erasing and the list's limit", async () => {
    clearUndo();
    const server = fakeServer();
    let stalled = false;
    const fetch: typeof globalThis.fetch = (url, init) => (stalled ? new Promise(() => {}) : server.fetch(url, init));
    const store = new Store(memoryStorage(signedIn), { fetch });
    await store.refresh();
    const frame = { el: document.createElement("div"), post: () => {}, onMessage: () => {}, destroy: () => {} };
    const link = linkFrameInk(frame, store, "people", ["people"], () => "pen");
    link.message({ t: "ink-boxes", boxes: [{ key: "people/p1/name", x: 0, y: 0, w: 200, h: 40, em: 16, text: "Ada Lovelace" }] });
    const groups = inkCache(store).groups({ kind: "record", extension: "people" });
    const said = () => document.getElementById("note")!.textContent;
    link.message({ t: "ink-down" });
    link.message({ t: "ink-stroke", points: [10, 20, -1, 150, 20, -1], pen: false });
    await vi.waitFor(() => expect(groups()).toHaveLength(1), { timeout: 3000 });
    stalled = true;
    link.message({ t: "ink-erase", points: [80, 10, 80, 30] });
    link.message({ t: "ink-erased" });
    expect([groups().length, link.canUndo()]).toEqual([0, false]);
    expect(said()).toContain("Erased ink in Ada Lovelace");

    const states: unknown[] = [];
    for (const step of [undoLast, undoLast, redoLast, redoLast, undoLast]) {
      await step();
      states.push([groups().length, link.canUndo()]);
    }
    expect(states).toEqual([[1, true], [0, false], [1, true], [0, false], [1, true]]);

    await undoLast();
    expect(said()).toContain("Undone: Drew ink in Ada Lovelace");
    await redoLast();
    for (let i = 0; i < 100; i++) undoNote("Task done", () => {});
    expect([groups().length, link.canUndo()]).toEqual([1, false]);
    link.dispose();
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

  it.each(["with a tag's change", "that the server no longer lists"])("brings ink changed elsewhere %s to an open note", async (how) => {
    const server = fakeServer();
    const store = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    const row = (id: string) => ({ id, user_id: "u1", target_kind: "page", target_id: "p1", field: "body", data: DATA, ciphertext: null, key_version: null });
    server.state.ink = [row("erased"), row("kept")];
    await store.refresh();
    const groups = inkCache(store).groups({ kind: "page", id: "p1" });
    await vi.waitFor(() => expect(groups().map((g) => g.id)).toEqual(["erased", "kept"]));

    server.state.ink = [row("kept"), row("new")];
    server.change("PageInk", { id: "erased" }, "deleted");
    server.change("PageInk", row("new"), "created");
    if (how === "with a tag's change") server.change("Tag", { id: "home" });
    else Object.assign(server.state, { prunedBelow: server.state.cursor });
    await store.sync();
    await store.idle();
    await vi.waitFor(() => expect(groups().map((g) => g.id)).toEqual(["kept", "new"]));
  });

  it("keeps a stroke on an encrypted note that was accepted while an older answer was on its way", async () => {
    const server = fakeServer();
    let held: Promise<void> | null = null;
    const store = new Store(memoryStorage(signedIn), { fetch: async (url, init) => {
      const response = await server.fetch(url, init);
      if (new URL(String(url)).pathname.endsWith("/ink") && init?.method === "GET") await held;
      return response;
    } });
    await store.refresh();
    const { id } = await encryptPages(server, store, "Lunch with Anna");
    const target = { kind: "page" as const, id };
    let answer!: () => void;
    held = new Promise((r) => { answer = r; });
    const groups = inkCache(store).groups(target);
    await vi.waitFor(() => expect(inkReads(server)).toBe(1));
    await inkCache(store).add(target, "x", DATA);
    expect(server.state.ink[0].ciphertext).toEqual(expect.any(String));
    answer();
    held = null;
    await new Promise((r) => setTimeout(r, 60));
    expect(groups().map((g) => [g.id, g.data])).toEqual([["x", DATA]]);
    expect(inkReads(server)).toBe(2);
  });

  describe("until the server has it", () => {
    const kept = memoryIdb();
    const open: { store: Store; cache: ReturnType<typeof inkCache> }[] = [];
    // The local storage of the browser that the tabs are in.
    let browser: ReturnType<typeof memoryStorage>;
    beforeAll(() => { vi.stubGlobal("indexedDB", kept.indexedDB); });
    beforeEach(() => { kept.empty(); browser = memoryStorage(signedInHere); });
    afterEach(() => {
      for (const { store, cache } of open.splice(0)) { cache.close(); store.stop(); }
      Object.assign(kept.state, { unreadable: false, silent: "" });
    });
    afterAll(() => { vi.unstubAllGlobals(); });

    // A server of its own: the caches of the tests above still hear `online`,
    // and would send what waits for theirs.
    const signedInHere = { ...signedIn, server: "https://waits" };
    const page = { kind: "page" as const, id: "waits" };
    const row = (id: string) => ({ id, user_id: "u1", target_kind: "page", target_id: page.id, field: "body", data: DATA, ciphertext: null, key_version: null });
    const offline = () => Promise.reject(new TypeError("offline"));
    const settled = () => new Promise((r) => setTimeout(r, 60));

    // One tab of the app. While `link.ink` is set, it answers the tab's ink
    // requests in the server's place.
    function tab(server = fakeServer()) {
      const link: { ink?: ((send: () => Promise<Response>, init: RequestInit) => Promise<Response>) | undefined } = {};
      const fetch: typeof globalThis.fetch = (url, init) => {
        const send = () => server.fetch(url, init);
        return link.ink && new URL(String(url)).pathname.includes("/ink") ? link.ink(send, init ?? {}) : send();
      };
      const store = new Store(browser, { fetch, session: memoryStorage() });
      const opened = { store, cache: inkCache(store), link };
      open.push(opened);
      return opened;
    }
    // What a tab that lost its connection left on the device.
    async function leaveWaiting(id: string) {
      const { cache, link } = tab();
      link.ink = offline;
      await cache.add(page, id, DATA);
      cache.close();
    }
    const writes = (server: ReturnType<typeof fakeServer>) => server.state.requests.filter((r: { method: string; path: string }) => r.path.startsWith("/ink") && r.method !== "GET").map((r: { method: string; path: string; body?: { id: string } }) => `${r.method} ${r.body?.id ?? r.path.slice(5)}`);
    const ids = (groups: { id: string }[]) => groups.map((g) => g.id).sort();

    it("sends new ink while the device copy cannot be read, and what waited in it afterwards", async () => {
      await leaveWaiting("waiting");
      kept.state.unreadable = true;
      const server = fakeServer();
      const { cache } = tab(server);
      const groups = cache.groups(page);
      await cache.add(page, "second", DATA);
      expect(writes(server)).toEqual(["POST second"]);
      kept.state.unreadable = false;
      await cache.add(page, "third", DATA);
      await vi.waitFor(() => expect(writes(server).sort()).toEqual(["POST second", "POST third", "POST waiting"]));
      expect(ids(groups())).toEqual(["second", "third", "waiting"]);
    });

    it("keeps what waited when groups are erased while the device copy cannot be read", async () => {
      await leaveWaiting("waiting");
      kept.state.unreadable = true;
      const server = fakeServer();
      server.state.ink = [row("erased here"), row("erased elsewhere")];
      const { cache } = tab(server);
      const groups = cache.groups(page);
      await vi.waitFor(() => expect(groups()).toHaveLength(2));
      await cache.remove(page, "erased here");
      server.state.ink = [];
      kept.state.unreadable = false;
      inkChanged({ id: 2, type: "PageInk", record_id: "erased elsewhere", action: "deleted", record: null });
      await vi.waitFor(() => expect(ids(server.state.ink)).toEqual(["waiting"]));
      expect(ids(groups())).toEqual(["waiting"]);
    });

    it("sends new ink when the device copy never answers", async () => {
      kept.state.silent = "aquamarine-ink";
      const server = fakeServer();
      void tab(server).cache.add(page, "x", DATA);
      await vi.waitFor(() => expect(writes(server)).toEqual(["POST x"]), 500);
    });

    it("sends ink only to the workspace it was drawn in, also after a switch away and back", async () => {
      const server = fakeServer();
      const { store, cache, link } = tab(server);
      link.ink = offline;
      await cache.add(page, "x", DATA);
      const sent: (string | null)[] = [];
      link.ink = (send, init) => {
        if (init.method !== "GET") sent.push(new Headers(init.headers).get("X-Aquamarine-Account"));
        return send();
      };
      await store.switchWorkspace("a2");
      window.dispatchEvent(new Event("online"));
      await settled();
      expect(sent).toEqual([]);
      await store.switchWorkspace("a1");
      await vi.waitFor(() => expect(sent).toEqual(["a1"]));
      expect(ids(server.state.ink)).toEqual(["x"]);
    });

    it("keeps a stroke still being written at a switch in its own workspace, out of the next one's undo list", async () => {
      const server = fakeServer();
      const { store } = tab(server);
      await store.refresh();
      const frame = { el: document.createElement("div"), post: () => {}, onMessage: () => {}, destroy: () => {} };
      const link = linkFrameInk(frame, store, "people", ["people"], () => "pen");
      const write = () => {
        link.message({ t: "ink-down" });
        link.message({ t: "ink-stroke", points: [10, 20, -1, 150, 20, -1], pen: false });
      };
      link.message({ t: "ink-boxes", boxes: [{ key: "people/p1/name", x: 0, y: 0, w: 200, h: 40, em: 16, text: "Ada" }] });
      write();
      const accounts: (string | null)[] = [];
      const fetch = store.api.fetch;
      const heard: typeof fetch = (url, init) => {
        if (init?.method === "POST" && String(url).endsWith("/ink")) accounts.push(new Headers(init.headers).get("X-Aquamarine-Account"));
        return fetch(url, init);
      };
      store.api.fetch = heard;
      await store.switchWorkspace("a2");
      store.api.fetch = heard;
      link.dispose();
      await settled();
      expect(await undoLast()).toBe(false);
      expect(accounts).not.toContain("a2");
      await store.switchWorkspace("a1");
      await vi.waitFor(() => expect(server.state.ink).toMatchObject([{ target_id: "p1" }]));
    });

    // Holds back the sealing of the next stroke until the returned call.
    function slowSealing(store: Store) {
      let go!: (encrypted: boolean) => void;
      const answer = new Promise<boolean>((r) => { go = r; });
      vi.spyOn(store.api.sealing!, "encrypts").mockReturnValueOnce(answer);
      vi.spyOn(store.api.sealing!, "wrapped").mockResolvedValue({ id: "x", ciphertext: "sealed for a2", key_version: 1 });
      return go;
    }

    it("seals ink again in its own workspace when the workspace changed while it was sealed", async () => {
      const server = fakeServer();
      const { store, cache } = tab(server);
      const go = slowSealing(store);
      const added = cache.add(page, "x", DATA);
      await store.switchWorkspace("a2");
      go(true);
      await added;
      expect(writes(server)).toEqual([]);
      await store.switchWorkspace("a1");
      await vi.waitFor(() => expect(server.state.ink).toMatchObject([{ id: "x", data: DATA }]));
    });

    it("does not send ink that was erased while it was sealed", async () => {
      const server = fakeServer();
      const { store, cache } = tab(server);
      const go = slowSealing(store);
      const added = cache.add(page, "x", DATA);
      await cache.remove(page, "x");
      go(false);
      await added;
      expect(server.state.ink).toEqual([]);
    });

    it("deletes a group erased while its create is being sent", async () => {
      const server = fakeServer();
      const { cache, link } = tab(server);
      cache.groups(page);
      await settled();
      let answer!: () => void;
      const held = new Promise<void>((r) => { answer = r; });
      link.ink = async (send, init) => {
        const response = await send();
        if (init.method === "POST") await held;
        return response;
      };
      const added = cache.add(page, "x", DATA);
      await vi.waitFor(() => expect(writes(server)).toEqual(["POST x"]));
      const removed = cache.remove(page, "x");
      answer();
      await Promise.all([added, removed]);
      expect(server.state.ink).toEqual([]);
    });

    it("deletes a group erased, restored and erased again without a connection", async () => {
      const server = fakeServer();
      server.state.ink = [row("x")];
      const { cache, link } = tab(server);
      const groups = cache.groups(page);
      await vi.waitFor(() => expect(groups()).toHaveLength(1));
      link.ink = offline;
      await cache.remove(page, "x");
      await cache.add(page, "x", DATA);
      await cache.remove(page, "x");
      link.ink = undefined;
      cache.retry();
      await vi.waitFor(() => expect(server.state.ink).toEqual([]));
      expect(groups()).toEqual([]);
    });

    it.each([
      [401, "Sign in again"], [408, "Timeout"], [425, "Too early"], [429, "Too many requests"], [409, "Ink changed meanwhile. Try again."]
    ])("keeps ink that the server answers with %i for the next session", async (status, error) => {
      const first = tab();
      await first.store.refresh();
      first.link.ink = async () => new Response(JSON.stringify({ error }), { status });
      await first.cache.add(page, "x", DATA);
      first.cache.close();
      const server = fakeServer();
      browser = memoryStorage(signedInHere);
      const next = tab(server);
      next.cache.groups(page);
      await next.store.refresh();
      await vi.waitFor(() => expect(writes(server)).toEqual(["POST x"]));
    });

    const FULL = "A page keeps at most 2000 groups of ink; erase some first";
    const refusing = (id: string, error = FULL) => async (send: () => Promise<Response>, init: RequestInit) =>
      init.method === "POST" && JSON.parse(String(init.body)).id === id ? new Response(JSON.stringify({ error }), { status: 422 }) : send();
    const said = () => document.getElementById("note")?.textContent ?? "";

    it("keeps a refused stroke on screen and on the device, says why, and does not send it again", async () => {
      const server = fakeServer();
      const first = tab(server);
      const groups = first.cache.groups(page);
      const second = tab(server).cache.groups(page);
      await settled();
      first.link.ink = offline;
      for (const id of ["a", "b", "c"]) await first.cache.add(page, id, DATA);
      first.link.ink = refusing("b");
      first.cache.retry();
      await vi.waitFor(() => expect(writes(server)).toEqual(["POST a", "POST c"]));
      await settled();
      expect(said()).toContain(`Couldn't save your handwriting: ${FULL}`);
      expect(ids(groups())).toEqual(["a", "b", "c"]);

      // Neither this window, one that was open, nor the next session sends it.
      first.link.ink = undefined;
      first.cache.retry();
      inkChanged({ id: 2, type: "PageInk", record_id: "a", action: "created", record: row("a") });
      await vi.waitFor(() => expect(ids(second())).toEqual(["a", "b", "c"]));
      const next = tab(server);
      const reloaded = next.cache.groups(page);
      await vi.waitFor(() => expect(ids(reloaded())).toEqual(["a", "b", "c"]));
      next.cache.retry();
      await settled();
      expect(writes(server)).toEqual(["POST a", "POST c"]);

      await next.cache.remove(page, "b");
      await settled();
      const last = tab(server).cache.groups(page);
      await vi.waitFor(() => expect(ids(last())).toEqual(["a", "c"]));
    });

    it("leaves no copy of a stroke the server had from an attempt whose answer was lost, or that was erased while it was sent", async () => {
      const server = fakeServer();
      server.state.ink = [row("x")];
      const { cache, link } = tab(server);
      const groups = cache.groups(page);
      link.ink = refusing("x", "Id has already been taken");
      await cache.add(page, "x", DATA);
      await settled();
      server.state.ink = [];
      inkChanged({ id: 2, type: "PageInk", record_id: "x", action: "deleted", record: null });
      await settled();
      expect(groups()).toEqual([]);

      let answer!: () => void;
      const held = new Promise<void>((r) => { answer = r; });
      link.ink = async (send, init) => { if (init.method === "POST") await held; return refusing("y")(send, init); };
      const added = cache.add(page, "y", DATA);
      await settled();
      const removed = cache.remove(page, "y");
      answer();
      await Promise.all([added, removed]);
      await settled();
      expect(groups()).toEqual([]);
    });

    it("opens a refused stroke of an encrypted note again after a reload", async () => {
      const server = fakeServer();
      const first = tab(server);
      await first.store.refresh();
      const { id } = await encryptPages(server, first.store, "Lunch with Anna");
      const target = { kind: "page" as const, id };
      first.link.ink = refusing("x");
      await first.cache.add(target, "x", DATA);
      await settled();
      first.cache.close();
      const next = tab(server);
      await next.store.refresh();
      next.store.api.sealing = first.store.api.sealing;
      const groups = next.cache.groups(target);
      await vi.waitFor(() => expect(groups().map((g) => [g.id, g.data])).toEqual([["x", DATA]]));
    });

    it("keeps ink waiting in one tab when another tab writes the device copy", async () => {
      const server = fakeServer();
      const other = tab(server);
      other.cache.groups(page);
      await settled();
      await leaveWaiting("x");
      await other.cache.add(page, "y", DATA);
      other.cache.close();
      const groups = tab(server).cache.groups(page);
      await vi.waitFor(() => expect(ids(groups())).toEqual(["x", "y"]));
    });

    it("does not send again what another tab sent and then erased", async () => {
      const server = fakeServer();
      const first = tab(server);
      first.link.ink = offline;
      await first.cache.add(page, "x", DATA);
      const other = tab(server);
      other.cache.groups(page);
      await vi.waitFor(() => expect(ids(server.state.ink)).toEqual(["x"]));
      await other.cache.remove(page, "x");
      first.link.ink = undefined;
      first.cache.retry();
      await settled();
      expect(writes(server)).toEqual(["POST x", "DELETE x"]);
    });

    it("keeps a stroke waiting when the browser clears the device copy and another tab writes it anew", async () => {
      const server = fakeServer();
      const first = tab(server);
      const other = tab(server);
      other.cache.groups(page);
      first.link.ink = offline;
      await first.cache.add(page, "x", DATA);
      await settled();
      kept.empty();
      await other.cache.add(page, "y", DATA);
      await settled();
      first.link.ink = undefined;
      first.cache.retry();
      await vi.waitFor(() => expect(ids(server.state.ink)).toEqual(["x", "y"]));
    });

    it("sends a stroke that the server answered with 502 at the next sync", async () => {
      const server = fakeServer();
      const { store, cache, link } = tab(server);
      await store.refresh();
      link.ink = async () => new Response("{}", { status: 502 });
      await cache.add(page, "x", DATA);
      link.ink = undefined;
      await store.sync();
      await vi.waitFor(() => expect(ids(server.state.ink)).toEqual(["x"]));
    });

    it.each([
      ["note", page],
      ["calendar", { kind: "event" as const }],
      ["extension view", { kind: "record" as const, extension: "people" }]
    ])("sends what an earlier session left on a %s that nobody opens", async (_, scope) => {
      const earlier = tab();
      earlier.link.ink = offline;
      await earlier.cache.add({ id: "t1", collection: "people", ...scope }, "x", DATA, scope);
      await settled();
      earlier.cache.close();
      const server = fakeServer();
      tab(server);
      await vi.waitFor(() => expect(writes(server)).toEqual(["POST x"]));
    });

    it("shows a note's ink when the person left the workspace before it was read and came back", async () => {
      const server = fakeServer();
      server.state.ink = [row("x")];
      const { store, cache, link } = tab(server);
      let answer!: () => void;
      const held = new Promise<void>((r) => { answer = r; });
      link.ink = async (send) => { const response = await send(); await held; return response; };
      const groups = cache.groups(page);
      await settled();
      await store.switchWorkspace("a2");
      answer();
      await settled();
      link.ink = undefined;
      await store.switchWorkspace("a1");
      await vi.waitFor(() => expect(ids(groups())).toEqual(["x"]));
    });

    it("sends and shows a stroke that a closed tab left while this one was open", async () => {
      const server = fakeServer();
      const other = tab(server);
      const groups = other.cache.groups(page);
      await settled();
      const closing = tab(server);
      closing.link.ink = offline;
      await closing.cache.add(page, "x", DATA);
      await settled();
      closing.cache.close();
      await other.cache.add(page, "y", DATA);
      await vi.waitFor(() => expect(ids(server.state.ink)).toEqual(["x", "y"]));
      expect(ids(groups())).toEqual(["x", "y"]);
    });

    it("sends at the start what an earlier session left, with its note closed", async () => {
      await leaveWaiting("waiting");
      await settled();
      const server = fakeServer();
      const store = new Store(browser, { fetch: server.fetch });
      await sendWaiting(store);
      await vi.waitFor(() => expect(writes(server)).toEqual(["POST waiting"]));
      open.push({ store, cache: inkCache(store) });
    });

    it("does not send a stroke that another open tab is sending", async () => {
      const last = new Map<string, Promise<unknown>>();
      const queued = (name: string, _options: object, run: () => Promise<unknown>) => {
        const turn = (last.get(name) ?? Promise.resolve()).then(run);
        last.set(name, turn);
        return turn;
      };
      Object.defineProperty(navigator, "locks", { value: { request: queued }, configurable: true });
      try {
        const server = fakeServer();
        const first = tab(server);
        let answer!: () => void;
        const held = new Promise<void>((r) => { answer = r; });
        first.link.ink = async (send, init) => {
          const response = await send();
          if (init.method === "POST") await held;
          return response;
        };
        const added = first.cache.add(page, "x", DATA);
        await vi.waitFor(() => expect(writes(server)).toEqual(["POST x"]));
        await settled();
        const other = tab(server);
        other.cache.groups(page);
        await settled();
        answer();
        await added;
        await other.cache.add(page, "y", DATA);
        expect(writes(server)).toEqual(["POST x", "POST y"]);
      } finally {
        delete (navigator as { locks?: unknown }).locks;
      }
    });

    // Holds back every answer to GET /ink, which the server has read by then.
    // Each call of the returned function lets the next one through.
    function slowReads(link: ReturnType<typeof tab>["link"]) {
      const waiting: (() => void)[] = [];
      link.ink = async (send, init) => {
        const response = await send();
        if (init.method === "GET") await new Promise<void>((r) => waiting.push(r));
        return response;
      };
      return async () => {
        await vi.waitFor(() => expect(waiting).not.toHaveLength(0));
        waiting.shift()!();
        await settled();
      };
    }

    it("shows what was drawn, erased and deleted elsewhere while an older answer was on its way, and stops asking while more is drawn", async () => {
      const server = fakeServer();
      server.state.ink = [row("mine"), row("theirs"), row("kept")];
      const { store, cache, link } = tab(server);
      await store.refresh();
      const groups = cache.groups(page);
      await vi.waitFor(() => expect(groups()).toHaveLength(3));
      const next = slowReads(link);
      server.change("PageInk", row("kept"));
      await store.sync();
      await vi.waitFor(() => expect(inkReads(server)).toBe(2));

      await cache.add(page, "first", DATA);
      await cache.remove(page, "mine");
      server.state.ink = server.state.ink.filter((g) => g.id !== "theirs");
      server.change("PageInk", { id: "theirs" }, "deleted");
      await store.sync();
      await next();
      expect(ids(groups())).toEqual(["first", "kept"]);
      await vi.waitFor(() => expect(inkReads(server)).toBe(3));
      await cache.add(page, "second", DATA);
      await next();
      expect([ids(groups()), inkReads(server)]).toEqual([["first", "kept", "second"], 3]);
    });

    it("keeps a stroke that failed and was sent again while an older answer was on its way", async () => {
      const server = fakeServer();
      const { cache, link } = tab(server);
      const next = slowReads(link);
      const groups = cache.groups(page);
      await vi.waitFor(() => expect(inkReads(server)).toBe(1));
      const online = link.ink;
      link.ink = offline;
      await cache.add(page, "x", DATA);
      link.ink = online;
      cache.retry();
      await vi.waitFor(() => expect(ids(server.state.ink)).toEqual(["x"]));
      await settled();
      await next();
      expect(ids(groups())).toEqual(["x"]);
    });

    it("reads at the next sync what a read that failed after a refresh missed", async () => {
      const server = fakeServer();
      const { store, cache, link } = tab(server);
      await store.refresh();
      const groups = cache.groups(page);
      await settled();
      server.state.ink = [row("x")];
      server.change("PageInk", row("x"), "created");
      link.ink = async () => new Response(JSON.stringify({ error: "Internal server error" }), { status: 500 });
      await store.refresh();
      await settled();
      expect(groups()).toEqual([]);
      link.ink = undefined;
      await store.sync();
      await vi.waitFor(() => expect(ids(groups())).toEqual(["x"]));
    });

    // A surface that shows `scope` until `close` is called.
    const surface = (cache: ReturnType<typeof inkCache>, scope: { kind: "page"; id: string }) => createRoot((close) => ({ groups: cache.groups(scope), close }));

    it("reads only the open notes after a refresh, and a closed one when it opens again, showing what it had until the answer", async () => {
      const server = fakeServer();
      server.state.ink = [row("erased"), row("kept")];
      const { store, cache, link } = tab(server);
      await store.refresh();
      const visited = Array.from({ length: 10 }, (_, i) => surface(cache, { kind: "page", id: `p${i}` }));
      const note = [surface(cache, page), surface(cache, page)];
      const other = surface(cache, { kind: "page", id: "other" });
      await vi.waitFor(() => expect(ids(note[0].groups())).toEqual(["erased", "kept"]));
      await settled();
      for (const s of [...visited, note[0], other]) s.close();
      await settled();

      server.state.ink = [row("kept")];
      server.change("PageInk", { id: "erased" }, "deleted");
      let before = inkReads(server);
      await store.refresh();
      await vi.waitFor(() => expect(ids(note[1].groups())).toEqual(["kept"]));
      await settled();
      expect(inkReads(server) - before).toBe(1);

      note[1].close();
      await settled();
      server.state.ink = [row("new")];
      server.change("PageInk", { id: "kept" }, "deleted");
      server.change("PageInk", row("new"), "created");
      before = inkReads(server);
      await store.refresh();
      await settled();
      expect(inkReads(server)).toBe(before);
      const next = slowReads(link);
      const again = surface(cache, page);
      await settled();
      expect(ids(again.groups())).toEqual(["kept"]);
      await next();
      expect([ids(again.groups()), inkReads(server) - before]).toEqual([["new"], 1]);
      again.close();
      await settled();

      // Without a connection it shows what the device has.
      server.state.ink = [row("new"), row("newer")];
      server.change("PageInk", row("newer"), "created");
      await store.refresh();
      link.ink = offline;
      const last = surface(cache, page);
      await vi.waitFor(() => expect(ids(last.groups())).toEqual(["new"]));
      link.ink = undefined;
      window.dispatchEvent(new Event("online"));
      await vi.waitFor(() => expect(ids(last.groups())).toEqual(["new", "newer"]));
      last.close();
    });

    it("reads again a note that was closed while it was being read and changed meanwhile", async () => {
      const server = fakeServer();
      server.state.ink = [row("erased")];
      const { store, cache, link } = tab(server);
      await store.refresh();
      const next = slowReads(link);
      const first = surface(cache, page);
      await vi.waitFor(() => expect(inkReads(server)).toBe(1));
      first.close();
      await settled();
      server.state.ink = [row("new")];
      server.change("PageInk", { id: "erased" }, "deleted");
      server.change("PageInk", row("new"), "created");
      await store.refresh();
      await next();
      expect(inkReads(server)).toBe(1);
      const again = surface(cache, page);
      expect(ids(again.groups())).toEqual(["erased"]);
      await next();
      expect(ids(again.groups())).toEqual(["new"]);
      again.close();
    });

    it("reads a note's ink once when it is on screen before the first refresh", async () => {
      const server = fakeServer();
      server.state.ink = [row("x")];
      const { store, cache } = tab(server);
      const groups = cache.groups(page);
      await store.refresh();
      await vi.waitFor(() => expect(ids(groups())).toEqual(["x"]));
      await settled();
      expect(inkReads(server)).toBe(1);
    });

    it("keeps a stroke drawn after the person came back to a workspace that they left during the read", async () => {
      const server = fakeServer();
      server.state.ink = [row("old")];
      const { store, cache, link } = tab(server);
      await store.refresh();
      const next = slowReads(link);
      const groups = cache.groups(page);
      await vi.waitFor(() => expect(inkReads(server)).toBe(1));
      await store.switchWorkspace("a2");
      server.state.ink = [row("new")];
      await store.switchWorkspace("a1");
      await settled();
      await cache.add(page, "x", DATA);
      await next();
      expect(ids(groups())).toContain("x");
      await next();
      expect(ids(groups())).toEqual(["new", "x"]);
    });

    // Ada and Ben are members of the one workspace. `sent`: each write that
    // reached the server, with whose session it came in.
    const ADA = { id: "u1", name: "Ada" }, BEN = { id: "u2", name: "Ben" };
    function shared() {
      const server = fakeServer();
      const sent: string[] = [];
      const visit = () => {
        const opened = tab(server);
        opened.link.ink = async (send, init) => {
          const response = await send();
          if (init.method === "POST") sent.push(`${server.me.user.id} ${JSON.parse(String(init.body)).id}`);
          return response;
        };
        return opened;
      };
      const signIn = async (store: Store, user: typeof ADA) => {
        server.me.user = user as never;
        await store.finishSignIn({ token: "tok", user, accounts: server.me.accounts } as never);
        await vi.waitFor(() => expect(store.personId()).toBe(user.id));
      };
      return { server, sent, visit, signIn };
    }
    const keptBefore = (ops: object[]) => database("aquamarine-ink", "targets").transaction("readwrite", (store) => request(store.put({ rows: [], pending: ops, at: 1 }, `${signedInHere.server}|a1|page:${page.id}`)));

    it.each([["in the same window", false], ["after a restart", true]])("keeps a stroke for the person who drew it when someone else signs in %s", async (_when, restart) => {
      const { server, sent, visit, signIn } = shared();
      let app = visit();
      await app.store.refresh();
      const online = app.link.ink;
      app.link.ink = offline;
      await app.cache.add(page, "ada's", DATA);
      await settled();
      app.store.dropSession();
      if (restart) {
        app.cache.close();
        app.store.stop();
        app = visit();
      } else app.link.ink = online;

      await signIn(app.store, BEN);
      const groups = app.cache.groups(page);
      await app.cache.add(page, "ben's", DATA);
      await settled();
      expect(ids(groups())).toEqual(["ben's"]);
      expect(sent).toEqual(["u2 ben's"]);

      await app.store.signOut();
      await signIn(app.store, ADA);
      await vi.waitFor(() => expect(sent).toEqual(["u2 ben's", "u1 ada's"]));
      expect(ids(server.state.ink)).toEqual(["ada's", "ben's"]);
    });

    it("doesn't send a stroke as the next person when its request fails after they signed in", async () => {
      const { sent, visit, signIn } = shared();
      const { store, cache, link } = visit();
      await store.refresh();
      const online = link.ink;
      let fail!: (reason: Error) => void;
      link.ink = (send, init) => (init.method === "POST" ? new Promise((_, reject) => { fail = reject; }) : send());
      void cache.add(page, "ada's", DATA);
      await vi.waitFor(() => expect(fail).toBeTypeOf("function"));
      link.ink = online;
      store.dropSession();
      await signIn(store, BEN);
      fail(new TypeError("offline"));
      await settled();
      await cache.add(page, "ben's", DATA);
      await settled();
      expect(sent).toEqual(["u2 ben's"]);
    });

    it("sends a stroke drawn before the app knew who was signed in, once it knows", async () => {
      const { server, sent, visit } = shared();
      const { store, cache } = visit();
      server.state.down = true;
      await cache.add(page, "x", DATA);
      expect([store.personId(), ids(cache.groups(page)())]).toEqual([null, ["x"]]);
      server.state.down = false;
      await store.refresh();
      await vi.waitFor(() => expect(sent).toEqual(["u1 x"]));
    });

    it("gives no one a stroke whose session ended before the app knew who drew it", async () => {
      const { server, sent, visit, signIn } = shared();
      const { store, cache } = visit();
      server.state.down = true;
      await cache.add(page, "x", DATA);
      await settled();
      store.dropSession();
      server.state.down = false;
      await signIn(store, BEN);
      await settled();
      expect([sent, cache.groups(page)()]).toEqual([[], []]);
      expect(kept.stored("aquamarine-ink")).not.toContain('"method":"POST"');
    });

    it("takes a stroke off the screen for the next person, also when their keys can't be loaded", async () => {
      const { server, visit, signIn } = shared();
      server.state.ink = [row("sent")];
      const { store, cache, link } = visit();
      link.ink = (send, init) => (init.method === "POST" ? offline() : send());
      await cache.add(page, "x", DATA);
      await vi.waitFor(() => expect(ids(cache.groups(page)())).toEqual(["sent", "x"]));
      const sealing = Object.getPrototypeOf(store.api.sealing) as { open(json: unknown): Promise<unknown> };
      const opens = sealing.open;
      const open = vi.spyOn(sealing, "open").mockImplementation(function (this: unknown, json) {
        return Array.isArray(json) && json[0]?.target_kind ? Promise.reject(new Error("no keys")) : opens.call(this, json);
      });
      try {
        store.dropSession();
        await signIn(store, BEN);
        await settled();
        expect(cache.groups(page)()).toEqual([]);
      } finally {
        open.mockRestore();
      }
    });

    it.each([["in the same window", false], ["in a window that never opened that workspace", true]])("keeps a stroke whose maker the app learned in another workspace, %s", async (_where, restart) => {
      const { server, sent, visit, signIn } = shared();
      const { accounts } = server.me;
      server.me.accounts = [...accounts, { id: "a2", name: "Work" }];
      let app = visit();
      const online = app.link.ink;
      app.link.ink = offline;
      await app.cache.add(page, "x", DATA);
      await settled();
      expect(app.store.personId()).toBeNull();
      if (restart) {
        app.cache.close();
        app.store.stop();
        browser.setItem("account", "a2");
        app = visit();
        await app.store.refresh();
      } else {
        await app.store.switchWorkspace("a2");
        app.link.ink = online;
      }
      await vi.waitFor(() => expect(app.store.personId()).toBe("u1"));
      await settled();
      expect([app.store.accountId, sent]).toEqual(["a2", []]);
      await app.store.signOut();
      server.me.accounts = accounts;
      await signIn(app.store, ADA);
      await vi.waitFor(() => expect(sent).toEqual(["u1 x"]));
    });

    it("keeps a stroke that was being sent when the app learned who drew it", async () => {
      const { sent, visit, signIn } = shared();
      const { store, cache, link } = visit();
      const online = link.ink;
      let fail!: (reason: Error) => void;
      link.ink = (send, init) => (init.method === "POST" ? new Promise((_, reject) => { fail = reject; }) : send());
      void cache.add(page, "x", DATA);
      await vi.waitFor(() => expect(fail).toBeTypeOf("function"));
      expect(store.personId()).toBeNull();
      await store.refresh();
      expect(store.personId()).toBe("u1");
      link.ink = offline;
      fail(new TypeError("offline"));
      await settled();
      await store.signOut();
      link.ink = online;
      await signIn(store, ADA);
      await vi.waitFor(() => expect(sent).toEqual(["u1 x"]));
    });

    it("sends a stroke that an earlier version kept without a name as no one, also after a restart", async () => {
      await keptBefore([{ method: "POST", uid: "1", id: "x", body: { target_kind: "page", target_id: page.id, id: "x", data: DATA } }]);
      browser.setItem(`last_person:${signedInHere.server}|a1`, "u1");
      const { server, sent, visit } = shared();
      server.me.user = BEN as never;
      // Ben's first session ends before the handwriting of the workspace is loaded.
      const first = new Store(browser, { fetch: server.fetch, session: memoryStorage() });
      await first.refresh();
      await vi.waitFor(() => expect(browser.getItem(`last_person:${signedInHere.server}|a1`)).toBe("u2"));
      first.stop();
      const { store } = visit();
      await store.refresh();
      await settled();
      expect(sent).toEqual([]);
      expect(kept.stored("aquamarine-ink")).not.toContain('"method":"POST"');
    });

    it("shows a group to the next person while the last person's erase of it waits", async () => {
      const { server, visit, signIn } = shared();
      server.state.ink = [row("x")];
      const { store, cache, link } = visit();
      await store.refresh();
      const groups = cache.groups(page);
      await vi.waitFor(() => expect(ids(groups())).toEqual(["x"]));
      const online = link.ink;
      link.ink = offline;
      await cache.remove(page, "x");
      await settled();
      store.dropSession();
      link.ink = online;
      await signIn(store, BEN);
      await settled();
      expect(ids(groups())).toEqual(["x"]);
      expect(writes(server)).toEqual([]);
      await store.signOut();
      await signIn(store, ADA);
      await vi.waitFor(() => expect(writes(server)).toEqual(["DELETE x"]));
      expect(groups()).toEqual([]);
    });
  });
});
