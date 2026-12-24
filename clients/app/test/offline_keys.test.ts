// @vitest-environment jsdom
import { describe, it, expect, onTestFinished, vi } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { Store } from "../src/store";
import { eventEditor } from "../src/screens/calendar";
import { CORE, keysFor } from "../src/collection_keys";
import * as cc from "../src/collection_crypto";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages, grant } from "./account_key_fixture";

// jsdom has no IndexedDB, where a browser keeps its device key across a
// restart; one key store serves every Store here, and its keys count as
// lasting, as IndexedDB's would.
vi.mock("../src/device_key", async (load) => {
  const actual = await load<typeof import("../src/device_key")>();
  const shared = actual.deviceKeys();
  const keys = shared.keys.bind(shared);
  shared.keys = async () => (await keys()).map((k) => ({ ...k, durable: true }));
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

  const outboxText = (storage: ReturnType<typeof memoryStorage>) =>
    Array.from({ length: storage.length }, (_, i) => storage.key(i)!).filter((k) => k.startsWith("outbox:"));

  // An edit to the synced note after another device moved the notes to a new
  // key (version 2) it has not shared with this one, then the app restarted.
  async function heldEdit() {
    const { storage, server, id, me, key } = await synced();
    const newKey = cc.randomBytes(32);
    server.state.encrypted[CORE] = { pages: 2 };
    // One tab, reloaded: the second start reads the first one's outbox.
    const session = memoryStorage();
    const store = Store.load(storage, { fetch: server.fetch, session });
    try {
      await store.refresh();
      await store.loadPage(id);
      await store.updatePage(id, { body: "Dinner with Carl" });
      await vi.waitFor(() => expect(store.keyWait(id)).toBe("waiting for this device's key"));
      await store.saveNow();
      expect(store.pages.get(id)?.body).toBe("Dinner with Carl");
    } finally {
      store.stop();
    }
    const restart = () => Store.load(storage, { fetch: server.fetch, session });
    const share = async () => { server.state.grants.push(await grant("a1", CORE, "pages", newKey, key, me, key.id, 2)); };
    const read = async (page: { id: string; ciphertext: string }) => JSON.parse(await cc.decrypt(newKey, page.ciphertext, cc.recordAad("a1", CORE, "pages", page.id, 2)));
    return { storage, server, id, newKey, restart, share, read };
  }

  it("keeps an edit this device has no key for sealed to the device key, and sends it once the key arrives", async () => {
    const { storage, server, id, restart, share, read } = await heldEdit();
    expect(server.state.requests.some((r) => r.method === "PATCH" && r.path === `/pages/${id}`)).toBe(false);
    expect(deviceText(storage)).not.toContain("Dinner with Carl");
    expect(outboxText(storage).map((k) => storage.getItem(k)).join()).toContain('"ephemeral_public_key"');

    const again = restart();
    try {
      await again.refresh();
      await again.flush();
      expect(again.keyWait(id)).toBe("waiting for this device's key");
      expect(again.pages.get(id)?.body).toBe("Dinner with Carl");
      await share();
      await again.refresh();
      await vi.waitFor(() => expect(again.pending).toBe(0));
      expect(again.keyWait(id)).toBeNull();
      const stored = server.state.pages.find((p: { id: string }) => p.id === id);
      expect(stored.key_version).toBe(2);
      expect((await read(stored)).body).toBe("Dinner with Carl");
    } finally {
      again.stop();
    }
  });

  it("keeps the other device's text as a conflict copy when a held edit is sent after the note changed", async () => {
    const { server, id, newKey, restart, share, read } = await heldEdit();
    const theirs = server.state.pages.find((p: { id: string }) => p.id === id);
    Object.assign(theirs, {
      ciphertext: await cc.encrypt(newKey, JSON.stringify({ title: "Diary", body: "Lunch moved to Friday" }), cc.recordAad("a1", CORE, "pages", id, 2)),
      key_version: 2, updated_at: "2026-11-05T10:00:00Z"
    });
    await share();
    const again = restart();
    try {
      await again.refresh();
      await vi.waitFor(() => expect(again.pending).toBe(0));
      const bodies = await Promise.all(server.state.pages.filter((p: { ciphertext?: string }) => p.ciphertext).map(async (p: { id: string; ciphertext: string }) => (await read(p)).body));
      expect(bodies.sort()).toEqual(["Dinner with Carl", "Lunch moved to Friday"]);
    } finally {
      again.stop();
    }
  });

  it("sends other writes when a held edit was kept for a device key this device no longer has", async () => {
    const { storage, server, id, restart } = await heldEdit();
    // The held edit now names another device key.
    const other = (await cc.generateKeyPair()).publicKey;
    for (const k of outboxText(storage)) storage.setItem(k, storage.getItem(k)!.replace(/"device":"[^"]+"/, `"device":"${other}"`));
    const again = restart();
    try {
      await again.refresh();
      again.createTask({ title: "Buy milk" });
      await vi.waitFor(() => expect(server.state.tasks.map((t: { title: string }) => t.title)).toContain("Buy milk"));
      expect(again.keyWait(id)).toBe("this device no longer has the key this edit was kept for");
    } finally {
      again.stop();
    }
  });

  it("drops a held edit whose device key is gone when discarded, and sends the note's later edits", async () => {
    const { storage, server, id, restart, share, read } = await heldEdit();
    const other = (await cc.generateKeyPair()).publicKey;
    for (const k of outboxText(storage)) storage.setItem(k, storage.getItem(k)!.replace(/"device":"[^"]+"/, `"device":"${other}"`));
    const again = restart();
    try {
      await again.refresh();
      await again.flush();
      expect(again.keyLost(id)).toBe(true);
      again.discardKeyLost(id);
      await vi.waitFor(() => expect(again.pages.get(id)?.body).toBe("Lunch with Anna"));
      expect(again.keyWait(id)).toBeNull();
      expect(again.pending).toBe(0);

      await share();
      await again.refresh();
      await again.updatePage(id, { body: "Tea with Dana" });
      await vi.waitFor(() => expect(again.pending).toBe(0));
      expect((await read(server.state.pages.find((p: { id: string }) => p.id === id))).body).toBe("Tea with Dana");
    } finally {
      again.stop();
    }
  });

  // A new event made after another device moved the calendar to a key
  // (version 2) it has not shared with this one, then the app restarted.
  async function heldEvent() {
    const { storage, server, me, key } = await synced();
    server.state.grants.push(await grant("a1", CORE, "calendar_events", cc.randomBytes(32), key, me, key.id));
    server.state.encrypted[CORE] = { pages: 1, calendar_events: 2 };
    const session = memoryStorage();
    const day = "2026-11-10";
    const titles = async (s: Store) => (await s.calendar(day, day, "UTC")).days.flatMap((d) => d.events.map((e) => e.title));
    const store = Store.load(storage, { fetch: server.fetch, session });
    let local = "";
    try {
      await store.refresh();
      local = store.createEvent({ title: "Therapy", starts_at: `${day}T10:00:00Z`, ends_at: `${day}T11:00:00Z`, all_day: false });
      await vi.waitFor(() => expect(store.eventNotSent(local)).toBe("waiting for this device's key"));
      await store.saveNow();
    } finally {
      store.stop();
    }
    return { storage, server, me, key, session, local, titles };
  }

  it("offers Discard edit in the sheet of a held new event whose device key is gone, and drops it", async () => {
    const { storage, server, session, local, titles } = await heldEvent();
    const other = (await cc.generateKeyPair()).publicKey;
    for (const k of outboxText(storage)) storage.setItem(k, storage.getItem(k)!.replace(/"device":"[^"]+"/, `"device":"${other}"`));
    const again = Store.load(storage, { fetch: server.fetch, session });
    try {
      await again.refresh();
      await again.flush();
      const event = (await again.calendar("2026-11-10", "2026-11-10", "UTC")).days.flatMap((d) => d.events).find((e) => e.id === local)!;
      const closed = eventEditor(again, { event });
      await vi.waitFor(() => expect(document.querySelector(".event-editor .draft-notice")?.textContent).toContain("Not saved yet: this device no longer has the key this edit was kept for"));
      [...document.querySelectorAll<HTMLButtonElement>(".event-editor .draft-notice button")].find((b) => b.textContent === "Discard edit")!.click();
      await closed;
      await vi.waitFor(() => expect(again.pending).toBe(0));
      expect(again.eventNotSent(local)).toBeNull();
      expect(await titles(again)).toEqual([]);
      expect(server.state.events).toEqual([]);
    } finally {
      again.stop();
    }
  });

  it("keeps a new event this device has no key for, through a restart, and sends it once the key arrives", async () => {
    const { storage, server, me, key, session, local, titles } = await heldEvent();
    const newKey = cc.randomBytes(32);
    expect(server.state.events).toEqual([]);
    expect(deviceText(storage)).not.toContain("Therapy");

    const again = Store.load(storage, { fetch: server.fetch, session });
    try {
      await again.refresh();
      await again.flush();
      expect(again.eventNotSent(local)).toBe("waiting for this device's key");
      expect(await titles(again)).toContain("Therapy");
      server.state.grants.push(await grant("a1", CORE, "calendar_events", newKey, key, me, key.id, 2));
      await again.refresh();
      await vi.waitFor(() => expect(again.pending).toBe(0));
      const [sent] = server.state.events;
      expect(sent.key_version).toBe(2);
      expect(JSON.parse(await cc.decrypt(newKey, sent.ciphertext, cc.recordAad("a1", CORE, "calendar_events", sent.id, 2))).title).toBe("Therapy");
    } finally {
      again.stop();
    }
  });

  it("deletes the cached key answers of another person on this server once this person's session loads", async () => {
    const { storage, server } = await synced();
    const answers = JSON.parse(storage.getItem("key_answers")!);
    const [own] = Object.keys(answers);
    storage.setItem("key_answers", JSON.stringify({ ...answers, "https://s|a1|someone-else": answers[own], "https://elsewhere|a1|someone-else": answers[own] }));
    const store = Store.load(storage, { fetch: server.fetch });
    try {
      await store.refresh();
      expect(Object.keys(JSON.parse(storage.getItem("key_answers")!)).sort()).toEqual(["https://elsewhere|a1|someone-else", own]);
    } finally {
      store.stop();
    }
  });

  describe("on a start with no network and a session still stored", () => {
    it.each([
      ["in a browser", null],
      ["in the desktop app", "tok"],
      ["in the desktop app, with a keychain that can't be read", new Error("no keychain")]
    ] as const)("keeps the cached key answers %s", async (_, keychain) => {
      const { storage, server } = await synced();
      const answers = storage.getItem("key_answers");
      expect(answers).not.toBeNull();
      if (keychain != null) {
        // The desktop app keeps its token in the keychain, not in storage.
        storage.removeItem("token");
        mockIPC((cmd) => {
          if (cmd !== "session_token_get") return null;
          if (keychain instanceof Error) throw keychain;
          return keychain;
        });
      }
      server.state.down = true;
      const store = await Store.open(storage, { fetch: server.fetch });
      try {
        await store.refresh().catch(() => {});
        expect(storage.getItem("key_answers")).toBe(answers);
      } finally {
        store.stop();
      }
    });
  });

  // The desktop app's windows share one key store (src-tauri/src/keys), which
  // answers null both for a row it can't decrypt and for one without a key.
  it("calls a kept file damaged only while the desktop's key store has its key", async () => {
    const { storage, server } = await synced();
    let emptied = true;
    mockIPC((cmd, args) => {
      if (cmd === "keys_load") return { state: "approved", full: true, device_public_key: null, pairing_code: null, held: [{ account_id: "a1", extension_id: CORE, collection: "pages", key_version: 1 }], skipped: 0, members: [], countersign: [], migrate: [] };
      if (cmd === "keys_open") return (args as { records: { ciphertext: string }[] }).records.map((r) => (!emptied && r.ciphertext === "sealed" ? "{}" : null));
      if (cmd !== "keys_seal") return null;
      if (emptied) throw { kind: "no_key", message: "this device has no key" };
      return "sealed";
    });
    const store = new Store(storage, { fetch: server.fetch });
    onTestFinished(() => { store.stop(); clearMocks(); delete window.__TAURI_INTERNALS__; });
    const kept = { id: "f1", extension_id: CORE, collection: "pages", ciphertext: "AAAA", key_version: 1 };
    await expect(keysFor(store).openKept(kept)).rejects.toMatchObject({ message: "this device has no key" });
    emptied = false;
    expect(await keysFor(store).openKept(kept)).toBeNull();
  });

  it("deletes the cached key answers on a start with no session", async () => {
    const { storage } = await synced();
    expect(storage.getItem("key_answers")).not.toBeNull();
    storage.removeItem("token");
    Store.load(storage).stop();
    expect(storage.getItem("key_answers")).toBeNull();
  });

  it("writes a line to today's note in a workspace that encrypts nothing, and sends it once", async () => {
    const storage = memoryStorage(signedIn);
    const server = fakeServer({ today: "2026-12-15", pages: [{ id: "d1", title: "2026-12-15", body: "# Plan\n", updated_at: "2026-12-15T08:00:00Z" }] });
    const first = new Store(storage, { fetch: server.fetch });
    await first.refresh();
    await keysFor(first).ready();
    // The Today tray loads today's note when it shows; lists leave bodies out.
    await first.loadPage("d1");
    await first.snapshot();
    first.stop();
    server.state.down = true;
    const store = Store.load(storage, { fetch: server.fetch });
    try {
      await store.captureChat.send("Buy bread");
      expect(store.captureChat.messages[0].failed).toBeNull();
      expect(store.captureChat.messages[0].pageId).toBe("d1");
      await store.saveNow();
      expect(store.pending).toBe(1);

      server.state.down = false;
      await store.refresh();
      await vi.waitFor(() => expect(store.pending).toBe(0));
      const body = server.state.pages.find((p: { id: string }) => p.id === "d1").body as string;
      expect(body.startsWith("# Plan\n")).toBe(true);
      expect(body.split("Buy bread")).toHaveLength(2);
    } finally {
      store.stop();
    }
  });

  it.each([
    ["with the Today tray open", true],
    ["with another screen open", false]
  ])("keeps a line for today's note whose body this device never loaded, and writes it once after reconnecting %s", async (_, trayOpen) => {
    const storage = memoryStorage(signedIn);
    const server = fakeServer({ today: "2026-12-15", pages: [{ id: "d1", title: "2026-12-15", body: "# Plan\n", updated_at: "2026-12-15T08:00:00Z" }] });
    const first = new Store(storage, { fetch: server.fetch });
    await first.refresh();
    await keysFor(first).ready();
    await first.snapshot();
    first.stop();
    server.state.down = true;
    let store = Store.load(storage, { fetch: server.fetch });
    try {
      await store.captureChat.send("Buy bread");
      expect(store.captureChat.messages[0].failed).toBeTruthy();
      expect(store.pending).toBe(0);
      await vi.waitFor(() => expect(store.unsaved).toBe(false));
      // Reopened, still offline. The tray, when it shows, reads the line back.
      store.stop();
      store = Store.load(storage, { fetch: server.fetch });
      if (trayOpen) {
        await store.captureChat.restore();
        expect(store.captureChat.messages.map((m) => [m.text, !!m.failed])).toEqual([["Buy bread", true]]);
      }

      // Another device adds to the note meanwhile.
      const note = server.state.pages.find((p: { id: string }) => p.id === "d1");
      note.body = "# Plan\nCall Sam\n";
      note.updated_at = "2026-12-15T09:00:00Z";
      server.state.down = false;
      await store.refresh();
      await vi.waitFor(() => {
        expect(note.body.split("Buy bread")).toHaveLength(2);
        expect(store.captureChat.messages.filter((m) => m.failed)).toEqual([]);
        expect(store.pending).toBe(0);
      });
      expect(note.body.startsWith("# Plan\nCall Sam\n")).toBe(true);
    } finally {
      store.stop();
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
