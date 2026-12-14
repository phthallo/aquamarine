import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { CORE, keysFor } from "../src/collection_keys";
import * as cc from "../src/collection_crypto";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages } from "./account_key_fixture";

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
  const { id, pagesKey } = await encryptPages(server, first, "Lunch with Anna");
  await first.loadPage(id);
  await first.snapshot();
  first.stop();
  return { storage, server, first, id, pagesKey };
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
