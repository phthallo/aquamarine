import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { CORE, keysFor } from "../src/collection_keys";
import { NOT_SET_UP, OFFLINE, SERVER_ERROR } from "../src/sealing";
import * as cc from "../src/collection_crypto";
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
    await store.switchWorkspace("a1");
    store.createPage("Plans", "Dinner with Bob on Friday");
    await store.saveNow();
    const kept = Array.from({ length: storage.length }, (_, i) => storage.key(i)!)
      .filter((k) => k === "snapshot" || k.startsWith("outbox:"))
      .map((k) => storage.getItem(k));
    expect(JSON.stringify(kept)).not.toContain("Dinner with Bob");
    // Held in memory until the keys load, not dropped.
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
  async function restartOffline(encrypt: boolean, { fromBefore = false, failing = false } = {}) {
    const storage = memoryStorage(signedIn);
    const server = fakeServer();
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
      ["plain, copy from an earlier version", await restartOffline(false, { fromBefore: true }), null]
    ] as const;
    for (const [name, store, expected] of cases) {
      expect(await store.writeBlocked("pages"), name).toBe(expected);
      expect(store.writeBlockedNow("pages"), name).toBe(expected);
      store.stop();
    }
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

describe("two tabs", () => {
  it("never records one workspace's encryption under another, or sends an edit plain, when another tab opens another workspace", async () => {
    const { sealed, plain, storage, store, id } = await twoWorkspaces();
    await keysFor(store).ready();
    // The other tab opens the plain workspace; this tab hears of it a moment later.
    storage.setItem("account", "a2");
    await store.updatePage(id, { body: "Dinner with Bob" });
    await store.flush();
    await keysFor(store).ready(true).catch(() => {});
    await store.saveNow();
    const pinned = JSON.parse(storage.getItem("encrypted_collections") ?? "{}");
    expect(pinned.a2?.["aquamarine|pages"]).toBeUndefined();
    const sent = [...sentTo(sealed, "PATCH"), ...sentTo(plain, "PATCH"), ...sentTo(plain, "POST")];
    expect(JSON.stringify(sent.map((r) => r.body))).not.toContain("Dinner");
    expect(JSON.stringify(Array.from({ length: storage.length }, (_, i) => storage.getItem(storage.key(i)!)))).not.toContain("Dinner");

    store.otherTabChanged({ key: "account", newValue: "a2", storageArea: storage } as unknown as StorageEvent);
    await vi.waitFor(() => expect(store.api.account).toBe("a2"));
    await store.switchWorkspace("a1");
    const patched = () => sentTo(sealed, "PATCH").filter((r) => r.path === `/pages/${id}`);
    await vi.waitFor(() => expect(patched().length).toBeGreaterThan(0));
    expect(JSON.stringify(patched().map((r) => r.body))).not.toContain("Dinner");
    expect(patched().at(-1)!.body.ciphertext).toEqual(expect.any(String));
    store.stop();
  });

  // Another tab writes the shared "account" key; this tab hears of it.
  type Shared = Pick<Storage, "getItem" | "setItem" | "removeItem">;
  const otherTab = (storage: Shared, store: Store, account: string | null) => {
    if (account) storage.setItem("account", account);
    else for (const key of ["token", "account"]) storage.removeItem(key);
    store.otherTabChanged({ key: "account", newValue: account, storageArea: storage } as unknown as StorageEvent);
  };
  const kept = (storage: Shared, key: string) => JSON.parse(storage.getItem(key) ?? "null")?.outbox;

  it("keeps a plain workspace's unsent note on this device, plain, when another tab opens another workspace", async () => {
    const { sealed, plain, storage, store } = await twoWorkspaces();
    await store.switchWorkspace("a2");
    await vi.waitFor(() => expect(store.syncedAt).not.toBeNull());
    plain.state.down = sealed.state.down = true;
    store.createPage("Plans", "Dinner with Bob");
    otherTab(storage, store, "a1");
    await vi.waitFor(() => expect(store.api.account).toBe("a1"));
    expect(kept(storage, "outbox:https://s|a2|u1")).toEqual([expect.objectContaining({ kind: "page.create", title: "Plans", body: "Dinner with Bob" })]);
    expect(store.withheld).toBe(false);
    expect(storage.getItem("account")).toBe("a1");
    store.stop();
  });

  it("keeps an encrypted workspace's unsent note sealed on this device when another tab opens another workspace", async () => {
    const { sealed, storage, store, id } = await twoWorkspaces();
    await keysFor(store).ready();
    sealed.state.down = true;
    await store.updatePage(id, { body: "Dinner with Bob" });
    otherTab(storage, store, "a2");
    await vi.waitFor(() => expect(store.api.account).toBe("a2"));
    const outbox = kept(storage, "outbox:https://s|a1|u1");
    expect(JSON.stringify(outbox)).not.toContain("Dinner");
    expect(outbox).toEqual([expect.objectContaining({ kind: "page.update", id, sealed: expect.any(Object) })]);
    store.stop();
  });

  it("holds the unsent writes for the next sign-in and leaves the workspace when another tab signs out", async () => {
    const { sealed, plain, storage, store } = await twoWorkspaces();
    await store.switchWorkspace("a2");
    await vi.waitFor(() => expect(store.syncedAt).not.toBeNull());
    plain.state.down = sealed.state.down = true;
    store.createPage("Plans", "Dinner with Bob");
    otherTab(storage, store, null);
    await vi.waitFor(() => expect(store.me).toBeNull());
    expect(kept(storage, "outbox:https://s|a2|u1")).toEqual([expect.objectContaining({ title: "Plans" })]);
    expect(JSON.parse(storage.getItem("held_writes")!)).toMatchObject({ count: 1, key: "https://s|a2|u1" });
    expect(store.pending).toBe(0);
    store.stop();
  });

  it("leaves the workspace when another tab signs out even if this tab's writes could not be kept", async () => {
    const { sealed, plain, storage, store } = await twoWorkspaces();
    await store.switchWorkspace("a2");
    await vi.waitFor(() => expect(store.syncedAt).not.toBeNull());
    plain.state.down = sealed.state.down = true;
    store.createPage("Plans", "Dinner with Bob");
    const setItem = storage.setItem.bind(storage);
    storage.setItem = (key: string, value: string) => {
      if (key === "held_writes") throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      return setItem(key, value);
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    otherTab(storage, store, null);
    await vi.waitFor(() => expect(store.me).toBeNull());
    expect(store.accountId).toBeNull();
    warn.mockRestore();
    store.stop();
  });

  it("opens the workspace another tab chose last, without writing it back, when tabs switch twice in a row", async () => {
    const { storage, store } = await twoWorkspaces();
    store.createPage("Plans", "Dinner with Bob");
    otherTab(storage, store, "a2");
    // The second switch lands before this tab has heard of it.
    storage.setItem("account", "a3");
    await vi.waitFor(() => expect(store.api.account).toBe("a3"));
    expect(storage.getItem("account")).toBe("a3");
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
        // the restart this device has no key and the edit is refused instead.
        if (restart) {
          expect(sent, label).toEqual([]);
          expect(String(store.error), label).toContain("This device doesn't have the key");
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
