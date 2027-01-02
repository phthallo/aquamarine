// @vitest-environment jsdom
import { describe, it, expect, onTestFinished, vi } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { Store } from "../src/store";
import { eventEditor } from "../src/screens/calendar";
import { CORE, keysFor } from "../src/collection_keys";
import * as cc from "../src/collection_crypto";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages, grant } from "./account_key_fixture";
import { deviceKeys } from "../src/device_key";
import { dropUnanswered, noteSearched, noteUnanswered, searchedRecently, unansweredQuestions } from "../src/searches";
import type { AiAction } from "../src/types";

// jsdom has no IndexedDB, where a browser keeps its device key across a
// restart; one key store serves every Store here, and its keys count as
// lasting, as IndexedDB's would.
const device = vi.hoisted(() => ({ keys: null as unknown, lasting: true, locked: false }));
vi.mock("../src/device_key", async (load) => {
  const actual = await load<typeof import("../src/device_key")>();
  const made = actual.deviceKeys();
  const keys = made.keys.bind(made);
  made.keys = async () => {
    if (device.locked) throw new Error("locked");
    return (await keys()).map((k) => ({ ...k, durable: device.lasting }));
  };
  const shared = (device.keys ??= made) as typeof made;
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

describe("words from notes in this device's plain storage", () => {
  const PINNED = "encrypted_collections";
  const pages = { [`${CORE}|pages`]: 1 };
  const snapshot = (words: string) => JSON.stringify({ me: null, tasks: [{ id: "t1", title: "Task" }], pages: [{ id: "n1", title: words, body: words, updated_at: "1" }, { id: "n2", sealed: { id: "n2", ciphertext: "x", key_version: 1 } }] });
  // Workspaces a1 and a2 were encrypted since; a3 is plain.
  const KEPT: [string, (account: string, words: string) => [string, string]][] = [
    ["searches", (a, words) => [`aquamarine.searches:https://old|${a}`, JSON.stringify([words])]],
    ["unanswered questions", (a, words) => [`aquamarine.unanswered:https://old|${a}`, JSON.stringify([words])]],
    ["answers about people", (a, words) => [`people-proposals.${a}`, JSON.stringify([{ extensionId: "personal", id: "people", text: words, day: "2026-12-25" }])]],
    ["extension settings", (a, words) => [`ext_settings:${a}:probe`, JSON.stringify({ last: words })]],
    ["snapshots", (a, words) => [`snapshot:https://s|${a}`, snapshot(words)]]
  ];
  const DRAFTS = "aquamarine.reply-drafts";
  const all = () => Object.entries({ ...localStorage }).map(([k, v]) => `${k}=${v}`).join("\n");
  const reply = (id: string) => ({ id, arguments: {}, reply: { text: "Hi", field: "text" } }) as unknown as AiAction;

  function begin() {
    localStorage.clear();
    Object.assign(device, { lasting: true, locked: false });
    onTestFinished(() => { localStorage.clear(); Object.assign(device, { lasting: true, locked: false }); });
    return deviceKeys().create();
  }
  const pinnedElsewhere = (pins: object) => {
    localStorage.setItem(PINNED, JSON.stringify(pins));
    window.dispatchEvent(new StorageEvent("storage", { key: PINNED, storageArea: localStorage }));
  };
  const signedInHere = async (server: ReturnType<typeof fakeServer>, more: Record<string, string> = {}) => {
    for (const [k, v] of Object.entries({ ...signedIn, ...more })) localStorage.setItem(k, v);
    const store = new Store(localStorage, { fetch: server.fetch });
    onTestFinished(() => store.stop());
    await store.refresh();
    await keysFor(store).ready();
    return store;
  };

  describe.each([
    ["as the app loads, signed out", async () => { vi.resetModules(); await import("../src/collection_keys"); }],
    ["when another window recorded the encryption", async () => { window.dispatchEvent(new StorageEvent("storage", { key: PINNED })); }]
  ])("%s", (_, learn) => {
    it.each(KEPT)("takes %s out for every workspace recorded as encrypted, and no other", async (_name, at) => {
      await begin();
      for (const account of ["a1", "a2", "a3"]) localStorage.setItem(...at(account, `secret-${account}`));
      localStorage.setItem(PINNED, JSON.stringify({ a1: pages, a2: pages, a3: {} }));
      await learn();
      await vi.waitFor(() => expect(all()).not.toMatch(/secret-a[12]/));
      expect(localStorage.getItem(at("a3", "")[0])).toBe(at("a3", "secret-a3")[1]);
    });

    it("seals reply drafts, those with no workspace too, and opens them again after a restart", async () => {
      await begin();
      const at = Date.now();
      localStorage.setItem(DRAFTS, JSON.stringify({ old: { text: "secret old", at }, r1: { text: "secret one", account: "a1", at }, r3: { text: "plain three", account: "a3", at } }));
      localStorage.setItem(PINNED, JSON.stringify({ a1: pages, a3: {} }));
      await learn();
      await vi.waitFor(() => expect(all()).not.toContain("secret"));
      expect(all()).toContain("plain three");
      vi.resetModules();
      const { draftOf } = await import("../src/reply_send");
      await vi.waitFor(() => expect(["old", "r1", "r3"].map((id) => draftOf(reply(id)))).toEqual(["secret old", "secret one", "plain three"]));
    });
  });

  it("leaves settings and drafts as they are on a device with no lasting key", async () => {
    await begin();
    device.lasting = false;
    const drafts = JSON.stringify({ r1: { text: "secret", account: "a1", at: Date.now() } });
    localStorage.setItem(DRAFTS, drafts);
    localStorage.setItem("ext_settings:a1:probe", "{\"last\":\"secret\"}");
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warned.mockRestore());
    pinnedElsewhere({ a1: pages });
    await vi.waitFor(() => { for (const key of [DRAFTS, "ext_settings:a1:probe"]) expect(warned).toHaveBeenCalledWith(`${key} could not be sealed`, expect.anything()); });
    expect(localStorage.getItem(DRAFTS)).toBe(drafts);
    expect(localStorage.getItem("ext_settings:a1:probe")).toBe("{\"last\":\"secret\"}");
  });

  it("starts when local storage can't be read", async () => {
    const broken = vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("denied"); });
    onTestFinished(() => broken.mockRestore());
    vi.resetModules();
    await import("../src/reply_send");
    const { noteSearched, searchedRecently } = await import("../src/searches");
    const store = { server: "https://s", accountId: "a1", read: () => null } as unknown as Store;
    noteSearched(store, "secret");
    expect(searchedRecently(store)).toEqual(["secret"]);
  });

  it.each([
    ["searches", noteSearched, searchedRecently],
    ["unanswered", noteUnanswered, unansweredQuestions]
  ] as const)("keeps %s for the session, newest first, through a switch and back, and stores none", async (list, add, listed) => {
    await begin();
    const store = await signedInHere(fakeServer());
    add(store, "first secret");
    add(store, "second secret");
    expect(all()).toContain("second secret");
    pinnedElsewhere({ a1: pages, a2: {} });
    add(store, "third secret");
    expect(listed(store)).toEqual(["third secret", "second secret", "first secret"]);
    await store.switchWorkspace("a2");
    expect(listed(store)).toEqual([]);
    add(store, "plain");
    await store.switchWorkspace("a1");
    expect(listed(store)).toEqual(["third secret", "second secret", "first secret"]);
    expect(all()).not.toContain("secret");
    expect(localStorage.getItem(`aquamarine.${list}:https://s|a2`)).toBe('["plain"]');
  });

  it("keeps the 20 newest unanswered questions, one for each wording in any case", async () => {
    await begin();
    const store = await signedInHere(fakeServer());
    for (let i = 1; i <= 22; i++) noteUnanswered(store, `Question ${i}?`);
    noteUnanswered(store, "QUESTION 5?");
    const kept = unansweredQuestions(store);
    expect(kept).toHaveLength(20);
    expect(kept.slice(0, 2)).toEqual(["QUESTION 5?", "Question 22?"]);
    expect(kept).not.toContain("Question 5?");
  });

  it("takes a removed question off storage before it is known whether the notes are encrypted", async () => {
    await begin();
    const store = new Store(memoryStorage(signedIn), { fetch: fakeServer().fetch });
    localStorage.setItem("aquamarine.unanswered:https://s|a1", '["secret one","two"]');
    expect(keysFor(store).notesPlainIn("a1")).toBe(false);
    dropUnanswered(store, "SECRET one");
    expect(all()).not.toContain("secret");
    expect(unansweredQuestions(store)).toEqual(["two"]);
  });

  it("seals a reply draft as it is typed, and drops it once it is the saved text again", async () => {
    await begin();
    const { draftOf, setDraft } = await import("../src/reply_send");
    const store = await signedInHere(fakeServer());
    setDraft(store, reply("r1"), "first secret");
    expect(all()).toContain("first secret");
    pinnedElsewhere({ a1: pages });
    setDraft(store, reply("r1"), "second secret");
    setDraft(store, reply("r1"), "third secret");
    expect(draftOf(reply("r1"))).toBe("third secret");
    await vi.waitFor(() => expect(all()).not.toContain("secret"));
    vi.resetModules();
    const restarted = await import("../src/reply_send");
    await vi.waitFor(() => expect(restarted.draftOf(reply("r1"))).toBe("third secret"));
    setDraft(store, reply("r1"), "fourth secret");
    setDraft(store, reply("r1"), "Hi");
    await new Promise((done) => setTimeout(done, 50));
    expect(JSON.parse(localStorage.getItem(DRAFTS)!)).toEqual({ r1: { at: expect.any(Number) } });
  });

  // The modules as after a restart: nothing of the last run in memory.
  async function startedAgain() {
    vi.resetModules();
    // The store test/setup.ts mocks outlives a reset. One import after the
    // other: together they wait for each other.
    vi.doUnmock("../src/store");
    const { Store } = await import("../src/store");
    const { keysFor } = await import("../src/collection_keys");
    const replies = await import("../src/reply_send");
    const searches = await import("../src/searches");
    for (const [k, v] of Object.entries(signedIn)) localStorage.setItem(k, v);
    const store = new Store(localStorage, { fetch: fakeServer().fetch });
    onTestFinished(() => store.stop());
    return { store, keys: keysFor(store), ...replies, ...searches };
  }
  type App = Awaited<ReturnType<typeof startedAgain>>;
  const quiet = () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warned.mockRestore());
    return warned;
  };

  it.each<[string, (app: App) => unknown]>([
    ["at the next sync", (app) => app.store.sync()],
    ["once the keys load", (app) => app.keys.ready(true)],
    ["at the next change", (app) => app.setDraft(app.store, reply("r2"), "other secret")]
  ])("stores a draft typed while the device key could not be read, %s", async (_, chance) => {
    await begin();
    const warned = quiet();
    const app = await startedAgain();
    await app.store.refresh();
    await app.keys.ready();
    pinnedElsewhere({ a1: pages });
    app.setDraft(app.store, reply("r1"), "old secret");
    await vi.waitFor(() => expect(all()).toContain("sealed:"));
    const before = localStorage.getItem(DRAFTS)!;
    device.locked = true;
    app.setDraft(app.store, reply("r1"), "new secret");
    await vi.waitFor(() => expect(warned).toHaveBeenCalledWith(expect.stringContaining("r1 is in memory only")));
    expect(localStorage.getItem(DRAFTS)).toBe(before);
    device.locked = false;
    await chance(app);
    await vi.waitFor(() => expect(JSON.parse(localStorage.getItem(DRAFTS)!).r1).not.toEqual(JSON.parse(before).r1));
    expect(all()).not.toContain("secret");
    const { draftOf } = await startedAgain();
    await vi.waitFor(() => expect(draftOf(reply("r1"))).toBe("new secret"));
  });

  it("stores a search and a draft made before the keys loaded once the notes are known to be plain", async () => {
    await begin();
    quiet();
    device.lasting = false;
    const searches = "aquamarine.searches:https://s|a1";
    localStorage.setItem(searches, '["older"]');
    const app = await startedAgain();
    app.noteSearched(app.store, "lunch");
    app.setDraft(app.store, reply("r1"), "typed early");
    await new Promise((done) => setTimeout(done));
    await app.store.switchWorkspace("a2");
    await app.keys.ready();
    expect(all()).not.toMatch(/lunch|typed early/);
    await app.store.switchWorkspace("a1");
    await app.keys.ready();
    expect(localStorage.getItem(searches)).toBe('["lunch","older"]');
    expect(localStorage.getItem("aquamarine.searches:https://s|a2")).toBeNull();
    expect(JSON.parse(localStorage.getItem(DRAFTS)!).r1).toMatchObject({ text: "typed early", account: "a1" });
    const again = await startedAgain();
    expect(again.searchedRecently(again.store)).toEqual(["lunch", "older"]);
    expect(again.draftOf(reply("r1"))).toBe("typed early");
  });

  it("stores no early search or draft in plain text when the notes turn out to be encrypted", async () => {
    await begin();
    quiet();
    device.lasting = false;
    const app = await startedAgain();
    app.noteSearched(app.store, "secret lunch");
    app.setDraft(app.store, reply("r1"), "secret draft");
    // Its storage event has not arrived yet.
    localStorage.setItem(PINNED, JSON.stringify({ a1: pages }));
    await app.store.refresh();
    await app.keys.ready();
    expect(all()).not.toContain("secret");
    expect(app.searchedRecently(app.store)).toEqual(["secret lunch"]);
    expect(app.draftOf(reply("r1"))).toBe("secret draft");
  });

  it("opens a draft whose key could not be read at start once it can, but not over one typed since", async () => {
    await begin();
    quiet();
    localStorage.setItem(PINNED, JSON.stringify({ a1: pages }));
    const first = await startedAgain();
    first.setDraft(first.store, reply("r1"), "secret one");
    first.setDraft(first.store, reply("r2"), "secret two");
    await vi.waitFor(() => expect(Object.keys(JSON.parse(localStorage.getItem(DRAFTS)!))).toHaveLength(2));
    device.locked = true;
    const app = await startedAgain();
    app.setDraft(app.store, reply("r2"), "typed since");
    await new Promise((done) => setTimeout(done, 20));
    expect(app.draftOf(reply("r1"))).toBe("Hi");
    device.locked = false;
    await app.store.sync();
    await vi.waitFor(() => expect(app.draftOf(reply("r1"))).toBe("secret one"));
    expect(app.draftOf(reply("r2"))).toBe("typed since");
    const again = await startedAgain();
    await vi.waitFor(() => expect(["r1", "r2"].map((id) => again.draftOf(reply(id)))).toEqual(["secret one", "typed since"]));
  });

  it.each([
    ["with an older one stored", true, 0],
    ["with none stored", false, 0],
    ["by a clock that ran ahead", false, 60_000]
  ])("does not bring back a draft another window cleared while the device key could not be read, %s", async (_, stored, ahead) => {
    await begin();
    const warned = quiet();
    localStorage.setItem(PINNED, JSON.stringify({ a1: pages }));
    const later = () => new Promise((done) => setTimeout(done, 5));
    const app = await startedAgain();
    if (stored) {
      app.setDraft(app.store, reply("r1"), "old secret");
      await vi.waitFor(() => expect(all()).toContain("sealed:"));
    }
    const other = await startedAgain();
    device.locked = true;
    app.setDraft(app.store, reply("r1"), "late secret");
    app.setDraft(app.store, reply("r2"), "kept secret");
    await vi.waitFor(() => expect(warned).toHaveBeenCalledWith(expect.stringContaining("r2 is in memory only")));
    await later();
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + ahead);
    other.setDraft(other.store, reply("r1"), "Hi");
    clock.mockRestore();
    device.locked = false;
    await app.store.sync();
    await vi.waitFor(() => expect(JSON.parse(localStorage.getItem(DRAFTS)!).r2).toBeDefined());
    const again = await startedAgain();
    await vi.waitFor(() => expect(again.draftOf(reply("r2"))).toBe("kept secret"));
    expect(again.draftOf(reply("r1"))).toBe("Hi");
    expect(JSON.parse(localStorage.getItem(DRAFTS)!).r1).not.toHaveProperty("sealed");
    // Typed since the clearing, it is stored again.
    await later();
    app.setDraft(app.store, reply("r1"), "newest secret");
    await vi.waitFor(() => expect(JSON.parse(localStorage.getItem(DRAFTS)!).r1).toHaveProperty("sealed"));
  });

  it("seals and opens the other drafts when one entry is null", async () => {
    await begin();
    quiet();
    localStorage.setItem(DRAFTS, JSON.stringify({ bad: null, r1: { text: "secret one", account: "a1", at: Date.now() } }));
    pinnedElsewhere({ a1: pages });
    await vi.waitFor(() => expect(all()).not.toContain("secret"));
    const app = await startedAgain();
    await vi.waitFor(() => expect(app.draftOf(reply("r1"))).toBe("secret one"));
    app.setDraft(app.store, reply("r2"), "secret two");
    await vi.waitFor(() => expect(JSON.parse(localStorage.getItem(DRAFTS)!)).toMatchObject({ r1: { sealed: expect.any(String) }, r2: { sealed: expect.any(String) } }));
  });

  function noRoomForDrafts() {
    const set = Storage.prototype.setItem;
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key === DRAFTS) throw new DOMException("full", "QuotaExceededError");
      set.call(this, key, value);
    });
    onTestFinished(() => full.mockRestore());
    return full;
  }

  it("does not bring back a draft another window cleared while storage was full", async () => {
    await begin();
    localStorage.setItem(PINNED, JSON.stringify({ a1: pages }));
    const app = await startedAgain();
    const other = await startedAgain();
    const full = noRoomForDrafts();
    app.setDraft(app.store, reply("r1"), "late secret");
    await vi.waitFor(() => expect(full).toHaveBeenCalledWith(DRAFTS, expect.anything()));
    await new Promise((done) => setTimeout(done, 5));
    other.setDraft(other.store, reply("r1"), "Hi");
    await new Promise((done) => setTimeout(done, 5));
    full.mockRestore();
    await app.store.sync();
    await new Promise((done) => setTimeout(done, 20));
    expect(JSON.parse(localStorage.getItem(DRAFTS) ?? "{}")).not.toHaveProperty("r1.sealed");
    await other.store.sync();
    expect(JSON.parse(localStorage.getItem(DRAFTS)!)).toEqual({ r1: { at: expect.any(Number) } });
  });

  it.each<[string, (app: App) => unknown]>([
    ["at the next sync", (app) => app.store.sync()],
    ["at the next change", (app) => app.setDraft(app.store, reply("r2"), "other secret")]
  ])("stores a draft that did not fit in storage once there is room, %s", async (_, chance) => {
    await begin();
    localStorage.setItem(PINNED, JSON.stringify({ a1: pages }));
    const app = await startedAgain();
    const full = noRoomForDrafts();
    app.setDraft(app.store, reply("r1"), "secret");
    await vi.waitFor(() => expect(full).toHaveBeenCalledWith(DRAFTS, expect.anything()));
    await new Promise((done) => setTimeout(done));
    expect(localStorage.getItem(DRAFTS)).toBeNull();
    full.mockRestore();
    await chance(app);
    await vi.waitFor(() => expect(JSON.parse(localStorage.getItem(DRAFTS) ?? "{}")).toHaveProperty("r1.sealed"));
    expect(all()).not.toContain("secret");
    const again = await startedAgain();
    await vi.waitFor(() => expect(again.draftOf(reply("r1"))).toBe("secret"));
  });

  it("writes no plain snapshot that was waiting when another window recorded the encryption", async () => {
    await begin();
    const store = await signedInHere(fakeServer({ pages: [{ id: "n1", title: "lunch", body: "" }] }));
    await store.saveNow();
    store.pages.set("n1", { ...store.pages.get("n1")!, title: "roast dinner" });
    await store.snapshot();
    // Its storage event has not arrived yet.
    localStorage.setItem(PINNED, JSON.stringify({ a1: pages }));
    const refreshed = "refreshed_at:https://s|a1";
    await vi.waitFor(() => expect(localStorage.getItem(refreshed) == null || all().includes("roast")).toBe(true));
    expect(all()).not.toContain("roast");
  });

  it("writes no plain snapshot over a sealed one while another window has recorded the encryption", async () => {
    await begin();
    const server = fakeServer({ pages: [{ id: "n1", title: "secret lunch", body: "" }] });
    const store = await signedInHere(server);
    await store.saveNow();
    expect(all()).toContain("secret lunch");
    pinnedElsewhere({ a1: pages });
    store.pages.set("n1", { ...store.pages.get("n1")!, title: "secret dinner" });
    await store.snapshot();
    await store.saveNow();
    expect(all()).not.toContain("secret");
    expect(store.pages.get("n1")!.title).toBe("secret dinner");
  });
});
