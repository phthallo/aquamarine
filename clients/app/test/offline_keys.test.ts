import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { CORE, keysFor } from "../src/collection_keys";
import * as cc from "../src/collection_crypto";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages, grant } from "./account_key_fixture";

// jsdom has no IndexedDB, where a browser keeps its device key across a
// restart; one key store serves every Store here, as IndexedDB would.
vi.mock("../src/device_key", async (load) => {
  const actual = await load<typeof import("../src/device_key")>();
  const shared = actual.deviceKeys();
  return { ...actual, deviceKeys: () => shared };
});

const signedIn = { server: "https://s", token: "tok", account: "a1" };

// Workspace a1 with its notes end-to-end encrypted, synced once on this
// device and then closed.
async function synced() {
  const storage = memoryStorage(signedIn);
  const server = fakeServer();
  const first = new Store(storage, { fetch: server.fetch });
  await first.refresh();
  const { id, pagesKey, me, key } = await encryptPages(server, first, "Lunch with Anna");
  await first.loadPage(id);
  await first.snapshot();
  first.stop();
  return { storage, server, first, id, pagesKey, me, key };
}

const deviceText = (storage: ReturnType<typeof memoryStorage>) => JSON.stringify(Array.from({ length: storage.length }, (_, i) => storage.getItem(storage.key(i)!)));

describe("encryption keys after a restart with no network", () => {
  it("opens an existing note and keeps an edit sealed until it is sent", async () => {
    const { storage, server, id, pagesKey } = await synced();
    server.state.down = true;
    const store = Store.load(storage, { fetch: server.fetch });
    try {
      await keysFor(store).ready();
      expect(keysFor(store).holds(CORE, "pages")).toBe(true);
      const page = await store.loadPage(id);
      expect(page?.body).toBe("Lunch with Anna");

      await store.updatePage(id, { body: "Dinner with Carl" });
      await store.saveNow();
      expect(store.withheld).toBe(false);
      expect(deviceText(storage)).not.toContain("Dinner with Carl");

      server.state.down = false;
      await store.refresh();
      await vi.waitFor(() => expect(store.pending).toBe(0));
      const sent = server.state.requests.filter((r) => r.method === "PATCH" && r.path === `/pages/${id}`);
      expect(sent).toHaveLength(1);
      expect(JSON.stringify(sent[0].body)).not.toContain("Dinner");
      const stored = server.state.pages.find((p: { id: string }) => p.id === id);
      expect(JSON.parse(await cc.decrypt(pagesKey, stored.ciphertext, cc.recordAad("a1", CORE, "pages", id, 1))).body).toBe("Dinner with Carl");
    } finally {
      store.stop();
    }
  });

  it("closes the keys once the server answers without this device's grant", async () => {
    const { storage, server } = await synced();
    server.state.down = true;
    const store = Store.load(storage, { fetch: server.fetch });
    try {
      await keysFor(store).ready();
      expect(keysFor(store).holds(CORE, "pages")).toBe(true);
      // Revoked while this device was away.
      server.state.grants = [];
      server.state.down = false;
      await store.refresh();
      await keysFor(store).ready();
      expect(keysFor(store).holds(CORE, "pages")).toBe(false);
    } finally {
      store.stop();
    }
    server.state.down = true;
    const again = Store.load(storage, { fetch: server.fetch });
    try {
      await keysFor(again).ready().catch(() => {});
      expect(keysFor(again).holds(CORE, "pages")).toBe(false);
    } finally {
      again.stop();
    }
  });

  it("keeps an edit this device has no key for sealed to the device key, and sends it once the key arrives", async () => {
    const { storage, server, id, me, key } = await synced();
    // Another device moved the notes to a new key and has not shared it with this one.
    const newKey = cc.randomBytes(32);
    server.state.encrypted[CORE] = { pages: 2 };
    // One tab, reloaded: the second start reads the first one's outbox.
    const session = memoryStorage();
    const store = Store.load(storage, { fetch: server.fetch, session });
    let again: Store | null = null;
    try {
      await store.refresh();
      await store.loadPage(id);
      await store.updatePage(id, { body: "Dinner with Carl" });
      await vi.waitFor(() => expect(store.keyWait(id)).toBe("waiting for this device's key"));
      await store.saveNow();
      expect(store.pages.get(id)?.body).toBe("Dinner with Carl");
      expect(server.state.requests.some((r) => r.method === "PATCH" && r.path === `/pages/${id}`)).toBe(false);
      expect(deviceText(storage)).not.toContain("Dinner with Carl");
      const outbox = Array.from({ length: storage.length }, (_, i) => storage.key(i)!).filter((k) => k.startsWith("outbox:")).map((k) => storage.getItem(k)!);
      expect(outbox.join()).toContain('"ephemeral_public_key"');
      store.stop();

      again = Store.load(storage, { fetch: server.fetch, session });
      await again.refresh();
      await again.flush();
      expect(again.keyWait(id)).toBe("waiting for this device's key");
      server.state.grants.push(await grant("a1", CORE, "pages", newKey, key, me, key.id, 2));
      await again.refresh();
      await vi.waitFor(() => expect(again!.pending).toBe(0));
      expect(again.keyWait(id)).toBeNull();
      const stored = server.state.pages.find((p: { id: string }) => p.id === id);
      expect(stored.key_version).toBe(2);
      expect(JSON.parse(await cc.decrypt(newKey, stored.ciphertext, cc.recordAad("a1", CORE, "pages", id, 2))).body).toBe("Dinner with Carl");
    } finally {
      store.stop();
      again?.stop();
    }
  });

  it("deletes the cached key answers on sign-out", async () => {
    const { storage, server } = await synced();
    const store = Store.load(storage, { fetch: server.fetch });
    await store.refresh();
    expect(storage.getItem("key_answers")).not.toBeNull();
    await store.signOut();
    expect(storage.getItem("key_answers")).toBeNull();
    store.stop();
  });
});
