import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { CORE, keysFor } from "../src/collection_keys";
import { NOT_SET_UP, OFFLINE, SERVER_ERROR } from "../src/sealing";
import * as cc from "../src/collection_crypto";
import { leftOffItems, needsCount, refreshNeeds } from "../src/needs";
import type { Task } from "../src/types";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages, grant, identityIndex, identityKey, person } from "./account_key_fixture";

const signedIn = { server: "https://s", token: "tok", account: "a1" };

// Workspace a1 with its calendar events end-to-end encrypted, and this
// device approved with their key.
async function sealedCalendar() {
  const server = fakeServer();
  const storage = memoryStorage(signedIn);
  const store = new Store(storage, { fetch: server.fetch });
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
  return { server, storage, store };
}

const patches = (server: ReturnType<typeof fakeServer>, id: string) =>
  server.state.requests.filter((r) => r.method === "PATCH" && r.path === `/calendar_events/${id}`);

// Workspace a1, whose notes are end-to-end encrypted, and workspace a2, a
// plain one, each on a server of its own.
async function twoWorkspaces(hold?: (url: string, init: RequestInit) => Promise<void> | undefined) {
  const sealed = fakeServer();
  const plain = fakeServer();
  const fetch: typeof globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    await hold?.(url, init);
    const account = (init.headers as Record<string, string> | undefined)?.["X-Aquamarine-Account"];
    return (account === "a2" ? plain : sealed).fetch(url, init);
  };
  const storage = memoryStorage(signedIn);
  const store = new Store(storage, { fetch });
  await store.refresh();
  const { id } = await encryptPages(sealed, store, "Lunch with Anna");
  await store.loadPage(id);
  await store.saveNow();
  return { sealed, plain, storage, store, id };
}

const sentTo = (server: ReturnType<typeof fakeServer>, method: string) => server.state.requests.filter((r) => r.method === method);

describe("workspace switch and encryption keys", () => {
  it("keeps a note made offline right after switching back to an encrypted workspace sealed on this device", async () => {
    const { sealed, plain, storage, store } = await twoWorkspaces();
    await store.switchWorkspace("a2");
    await vi.waitFor(() => expect(store.syncedAt).not.toBeNull());
    await keysFor(store).ready();
    sealed.state.down = plain.state.down = true;
    // No key answers kept, so the keys cannot load offline.
    storage.removeItem("key_answers");
    await store.switchWorkspace("a1");
    store.createPage("Plans", "Dinner with Bob on Friday");
    await store.saveNow();
    const kept = Array.from({ length: storage.length }, (_, i) => storage.key(i)!)
      .filter((k) => k === "snapshot" || k.startsWith("outbox:"))
      .map((k) => storage.getItem(k));
    expect(JSON.stringify(kept)).not.toContain("Dinner with Bob");
    // Held in memory until the keys load, not dropped: this device key lives only in memory.
    expect(store.pending).toBe(1);
    expect(store.withheld).toBe(true);
    store.stop();
  });

  it("never sends a note edit to its encrypted workspace plain, or sealed with the next workspace's keys, when a switch comes mid-send", async () => {
    let release: (() => void) | null = null;
    let holdRead = "";
    const { sealed, store, id } = await twoWorkspaces((url, init) => {
      if (!holdRead || (init.method ?? "GET") !== "GET" || new URL(url).pathname !== `/api/v1/pages/${holdRead}`) return undefined;
      holdRead = "";
      return new Promise((r) => { release = r; });
    });
    // A body-only edit reads the note's title first; that read outlasts the switch.
    holdRead = id;
    await store.updatePage(id, { body: "Dinner with Bob" });
    await vi.waitFor(() => expect(release).not.toBeNull());
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const switching = store.switchWorkspace("a2");
      await vi.advanceTimersByTimeAsync(25000);
      await switching;
    } finally {
      vi.useRealTimers();
    }
    release!();
    await new Promise((r) => setTimeout(r, 50));
    const patched = () => sentTo(sealed, "PATCH").filter((r) => r.path === `/pages/${id}`);
    expect(JSON.stringify(patched().map((r) => r.body))).not.toContain("Dinner");

    await store.switchWorkspace("a1");
    await vi.waitFor(() => expect(patched().length).toBeGreaterThan(0));
    await vi.waitFor(() => expect(store.pending).toBe(0));
    expect(JSON.stringify(patched().map((r) => r.body))).not.toContain("Dinner");
    expect(patched().at(-1)!.body.ciphertext).toEqual(expect.any(String));
    store.stop();
  });
});

describe("start without the server", () => {
  // Restarted with no network, so the workspace's keys cannot load.
  // `fromBefore`: the device copy was made by a version that recorded no
  // encryption state for a plain workspace. `failing`: the server answers
  // every request with an error instead of being out of reach.
  // `preferences`: the workspace's, which the device copy holds too.
  async function restartOffline(encrypt: boolean, { fromBefore = false, failing = false, preferences = {} } = {}) {
    const storage = memoryStorage(signedIn);
    const server = fakeServer({ preferences });
    const first = new Store(storage, { fetch: server.fetch });
    await first.refresh();
    if (encrypt) await encryptPages(server, first, "Lunch with Anna");
    // The sync records the workspace's encryption state on this device.
    await vi.waitFor(() => expect(JSON.parse(storage.getItem("encrypted_collections") ?? "{}").a1).toBeDefined());
    await first.saveNow();
    first.stop();
    if (fromBefore) storage.removeItem("encrypted_collections");
    server.state.down = true;
    const fetch = failing ? async () => new Response(JSON.stringify({ error: "Server error" }), { status: 503 }) : server.fetch;
    return Store.load(storage, { fetch });
  }

  it("refuses new note writes up front in a workspace this device saw encrypted, or never saw at all", async () => {
    const unseen = fakeServer();
    unseen.state.down = true;
    const cases = [
      ["encrypted", await restartOffline(true), OFFLINE.pages],
      ["encrypted, copy from an earlier version", await restartOffline(true, { fromBefore: true }), OFFLINE.pages],
      ["encrypted, server failing", await restartOffline(true, { failing: true }), SERVER_ERROR],
      ["never opened online", Store.load(memoryStorage(signedIn), { fetch: unseen.fetch }), NOT_SET_UP],
      ["seen plain", await restartOffline(false), null],
      ["plain, copy from an earlier version", await restartOffline(false, { fromBefore: true }), null],
      ["plain, copy from an earlier version, a preference reading locked", await restartOffline(false, { fromBefore: true, preferences: { reader: { locked: true } } }), null]
    ] as const;
    for (const [name, store, expected] of cases) {
      expect(await store.writeBlocked("pages"), name).toBe(expected);
      expect(store.writeBlockedNow("pages"), name).toBe(expected);
      store.stop();
    }
  });
});

describe("daily note on resume", () => {
  it("finds the day's encrypted note among notes restored sealed instead of making a second one", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    await store.refresh();
    await encryptPages(server, store, "Lunch with Anna");
    const date = store.today!.date;
    await store.dailyPage();
    await store.flush();
    const [daily] = store.pageList.filter((p) => p.title === date);
    await store.saveNow();
    // Read back as a resume does, with the notes as the device copy holds them.
    store.restore();
    expect(store.pages.get(daily.id)?.title).not.toBe(date);

    expect((await store.dailyPage()).id).toBe(daily.id);
    await store.flush();
    expect(server.state.pages.filter((p: { kind?: string }) => p.kind !== "folder")).toHaveLength(3);
    store.stop();
  });

  it("makes no second daily note while the restored notes stay locked, with no keys on this device yet", async () => {
    const server = fakeServer();
    const storage = memoryStorage(signedIn);
    const first = new Store(storage, { fetch: server.fetch });
    await first.refresh();
    await encryptPages(server, first, "Lunch with Anna");
    await first.dailyPage();
    await first.flush();
    await first.saveNow();
    first.stop();

    // A relaunch with no network: jsdom keeps no device key, so nothing opens.
    server.state.down = true;
    const store = Store.load(storage, { fetch: server.fetch });
    expect([...store.pages.values()].some((p) => p.locked)).toBe(true);
    await expect(store.dailyPage()).rejects.toThrow("Can't reach the server");
    expect(store.outbox.filter((e) => e.kind === "page.create")).toEqual([]);
    store.stop();
  });
});

describe("workspace never opened online", () => {
  it("holds a note written past the editor in memory, with a warning, instead of keeping it plain on this device", async () => {
    const server = fakeServer();
    server.state.down = true;
    const storage = memoryStorage(signedIn);
    const store = Store.load(storage, { fetch: server.fetch });
    let warned = 0;
    store.addEventListener("outbox-at-risk", () => warned++);
    // As an extension, a capture or an accepted AI proposal writes it.
    store.createPage("Plans", "Dinner with Bob");
    await store.saveNow();
    expect(JSON.stringify(Array.from({ length: storage.length }, (_, i) => storage.getItem(storage.key(i)!)))).not.toContain("Dinner");
    expect(store.pending).toBe(1);
    expect(store.unsaved).toBe(true);
    expect(warned).toBe(1);
    store.stop();
  });
});

describe("full local storage", () => {
  it("still sends a plain workspace's notes when the encrypted collections cannot be saved on this device", async () => {
    const server = fakeServer();
    const storage = memoryStorage(signedIn);
    const setItem = storage.setItem;
    storage.setItem = (k: string, v: string) => {
      if (k === "encrypted_collections") throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      return setItem(k, v);
    };
    const store = new Store(storage, { fetch: server.fetch });
    await store.refresh();
    store.createPage("Plans", "Dinner with Bob");
    await store.flush();
    expect(server.state.pages.map((p: { title: string }) => p.title)).toContain("Plans");
    expect(store.pending).toBe(0);
    store.stop();
  });
});

describe("sealed note edits", () => {
  it("keeps a body edit as a conflict copy instead of sealing a blank title when the note's current version cannot be opened", async () => {
    const { sealed, store, id } = await twoWorkspaces();
    // Sealed with a key this device does not have.
    sealed.state.pages.find((p: { id: string }) => p.id === id).ciphertext = await cc.encrypt(cc.randomBytes(32), JSON.stringify({ title: "?", body: "?" }), "other");
    await store.updatePage(id, { body: "Dinner with Bob" });
    await store.flush();
    expect(sentTo(sealed, "PATCH").filter((r) => r.path === `/pages/${id}`)).toEqual([]);
    expect([...store.pages.values()].find((p) => p.title.endsWith("(conflict copy)"))?.body).toBe("Dinner with Bob");
    store.stop();
  });

  // No member writes a plain version there, so the server made it up.
  it("shows no name or text of a note's version that the server sends plain", async () => {
    const { sealed, store, id } = await twoWorkspaces();
    const { title, body } = store.pages.get(id)!;
    const own = await store.savePageVersion(id, "Before the trip", { title, body });
    sealed.state.pageVersions[id].push({ id: "forged", name: "Pay Bob $500", title: "Diary", body: "I owe Bob $500", saved_at: "2026-11-01T09:00:00Z" });

    expect((await store.pageVersions(id)).map((v) => v.name)).toEqual(["Before the trip", "Encrypted name"]);
    expect(await store.pageVersion(id, own.id)).toEqual({ title: "Diary", body: "Lunch with Anna" });
    await expect(store.pageVersion(id, "forged")).rejects.toThrow("this device has no key for it");
    expect(JSON.stringify(sentTo(sealed, "POST").map((r) => r.body))).not.toContain("Before the trip");
    store.stop();
  });
});

describe("sealed calendar events", () => {
  // The server can say an event came from a connected calendar, whose text
  // is sent plain; one whose text arrived sealed stays sealed.
  it("seals the next edit of an encrypted event the server relabels as a connected calendar's", async () => {
    const relabel = [
      ["keeping its ciphertext", (_event: Record<string, unknown>) => {}],
      ["sending made-up plain text", (event: Record<string, unknown>) => {
        delete event.ciphertext;
        delete event.key_version;
        event.title = "Imported";
      }]
    ] as const;
    for (const [name, change] of relabel) {
      for (const restart of [false, true]) {
        const { server, storage, store: first } = await sealedCalendar();
        const local = first.createEvent({ title: "Therapy", starts_at: "2026-11-10T10:00:00Z", ends_at: "2026-11-10T11:00:00Z" });
        await first.flush();
        const id = first.serverId(local);
        await first.calendar("2026-11-10", "2026-11-10", "UTC");
        await first.saveNow();
        let store = first;
        if (restart) {
          first.stop();
          store = Store.load(storage, { fetch: server.fetch });
          await keysFor(store).ready();
        }
        const served = server.state.events.find((e: { id: string }) => e.id === id);
        served.source = "google";
        change(served);
        await store.calendar("2026-11-10", "2026-11-10", "UTC");

        store.updateEvent(id, { record_refs: ["people/ada-1"], tags: ["health"] });
        await store.flush();
        const sent = patches(server, id);
        const label = `${name}${restart ? ", after a restart" : ""}`;
        expect(JSON.stringify(sent.map((r) => r.body)), label).not.toContain("ada-1");
        // A browser's device key lives only as long as the page here, so after
        // the restart this device has no key and the edit waits for one instead.
        if (restart) {
          expect(sent, label).toEqual([]);
          expect(store.keyWait(id), label).toBe("waiting for this device's key");
        } else {
          expect(sent[0]?.body.ciphertext, label).toEqual(expect.any(String));
        }
        store.stop();
      }
    }
  });

  it("sends a connected calendar's event plain", async () => {
    const { server, store } = await sealedCalendar();
    server.state.events.push({ id: "g1", title: "Standup", starts_at: "2026-11-10T09:00:00Z", ends_at: "2026-11-10T09:15:00Z", source: "google" });
    await store.calendar("2026-11-10", "2026-11-10", "UTC");
    store.updateEvent("g1", { record_refs: ["people/ada-1"], tags: [] });
    await store.flush();
    expect(patches(server, "g1")[0].body).toEqual({ record_refs: ["people/ada-1"], tags: [] });
    store.stop();
  });
});

describe("a sealed value in what the server answers", () => {
  it("is opened in a change, and stays as it is in what an extension or a model wrote", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    await store.refresh();
    await encryptPages(server, store, "Lunch with Anna");
    const id = crypto.randomUUID();
    const sealing = store.api.sealing!;
    const { ciphertext, key_version } = await sealing.wrapped(id, { summary: "Lunch", arguments: { text: "Anna" }, status: "applied" });
    const sealed = { id, ciphertext, key_version };
    const change = { id: "a1", tool: "notes_append", status: "proposed", summary: "Add to a note", arguments: { id: "n1" } };
    expect(await sealing.open({ ...change, sealed })).toEqual({ ...change, summary: "Lunch", arguments: { id: "n1", text: "Anna" } });
    for (const written of [
      { id: "r1", extension_id: "x", collection: "things", data: { tool: "t", sealed } },
      { ...change, arguments: { data: { tool: "t", sealed } } },
      { id: "s1", settings: { sealed } }
    ]) expect(await sealing.open(structuredClone(written))).toEqual(written);
    store.stop();
  });
});

describe("what a run leaves off", () => {
  const call = (...items: unknown[]) => ({ id: "c1", name: "left_off", arguments: { items } });

  it("goes to the server sealed while notes are encrypted, without what an earlier run left off, and opens again from GET /needs", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    await store.refresh();
    await encryptPages(server, store, "Lunch with Anna");
    const known = [{ data: { title: "Print signs", name: null } }];
    const venue = { title: " Call\u200B the\nvenue ", name: "Mina", reason: "unsure", source: "bob", note: "Lunch" };
    const sent = await store.api.sealedLeftOff(call(venue, { title: "print SIGNS", reason: "done" }, { title: "call the venue", reason: "done" }, { title: " ", reason: "done" }), known);
    const { items } = sent.arguments as { items: Record<string, unknown>[] };
    expect(items).toEqual([{ id: expect.any(String), reason: "unsure", source: "bob", record: undefined, ciphertext: expect.stringMatching(/^v1\./), key_version: 1 }]);
    expect(JSON.stringify(sent)).not.toMatch(/venue|Mina|signs|Lunch/i);

    const { ciphertext, key_version, id } = items[0];
    server.state.leftOff = [{ id, run_id: "r1", workflow_name: null, reason: "unsure", data: null, ciphertext, key_version, source: null, service: null, record: null, outside: false, added_at: null, at: "2026-11-02T08:00:00Z" }];
    await refreshNeeds(store);
    expect(leftOffItems(store).map((i) => i.data)).toEqual([{ title: "Call the venue", name: "Mina" }]);
    expect(needsCount(store)).toBe(0);
    // The server can't compare a sealed title with the member's tasks.
    store.tasks.set("t1", { id: "t1", title: "call the venue", status: "inbox" } as Task);
    expect(leftOffItems(store)).toEqual([]);
    store.stop();
  });

  it("sends nothing of it when this device can't seal, and the call as it is in a plain workspace", async () => {
    const { store } = await sealedCalendar();
    const venue = call({ title: "Call the venue", reason: "unsure" });
    expect(await store.api.sealedLeftOff(venue, [])).toBe(venue);
    vi.spyOn(store.api.sealing!, "encrypts").mockResolvedValue(true);
    expect((await store.api.sealedLeftOff(venue, [])).arguments).toEqual({ items: [] });
    store.stop();
  });

  it("is asked for again when the change feed names one, and an old server that answers none leaves the list empty", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage(signedIn), { fetch: server.fetch });
    await store.refresh();
    const asked = () => server.state.requests.filter((r) => r.path === "/needs").length;
    const before = asked();
    expect(store.apply({ id: 1, type: "LeftOffItem", record_id: "i1", record: null, action: "created" })).toBe(false);
    await vi.waitFor(() => expect(asked()).toBe(before + 1));
    expect(leftOffItems(store)).toEqual([]);
    store.stop();
  });
});
