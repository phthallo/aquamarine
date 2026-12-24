// @vitest-environment jsdom
// Changes on the device that this window doesn't send, when the person leaves
// the workspace. The files that wait are in upload_queue.test.ts.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CORE, keysFor } from "../src/collection_keys";
import { alsoDeleted } from "../src/screens/confirm";
import { Store } from "../src/store";
import { encryptPages } from "./account_key_fixture";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { memoryIdb } from "./memory_idb";

const device = memoryIdb();
const OUTBOXES = "aquamarine_outbox";
beforeAll(() => { vi.stubGlobal("indexedDB", device.indexedDB); });
afterEach(() => {
  vi.restoreAllMocks();
  device.state.silent = "";
  device.empty();
});
afterAll(() => { vi.unstubAllGlobals(); });

const task = (title: string) => JSON.stringify({ outbox: [{ kind: "task.create", local: "local-1", attrs: { title } }] });
const captures = (...texts: string[]) => ({ captures: texts.map((text) => ({ id: text, text, sent: "2026-11-03T09:00:00Z", day: null, failed: "This note is archived." })), removed: [] });

describe("leaving a workspace", () => {
  // Ada is a member of Personal, with nothing unsent in this window.
  async function member(more: Record<string, string> = {}) {
    const server = fakeServer();
    server.state.members.find((m: { you: boolean }) => m.you).role = "member";
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1", ...more });
    const store = new Store(storage, { fetch: ((url: string, init?: RequestInit) => server.fetch(url, init)) as typeof fetch });
    await store.refresh();
    return { server, storage, store };
  }

  it("keeps the unsent changes and captures of the other people on the device", async () => {
    const held = JSON.stringify({ count: 1, key: "https://s|a1|u2", workspace: "Personal" });
    const { storage, store } = await member({ held_writes: held });
    // u2 was the last to use the workspace, so the changes kept before the
    // person was known are theirs.
    storage.setItem("last_person:https://s|a1", "u2");
    const theirs = ["https://s|a1|u2", "https://s|a1|u2|tab-other", "https://s|a1|u2|capture_unwritten", "https://s|a1|u10", "https://s|a1|?|tab-other"];
    for (const key of theirs) await store.writeKept(key, task("Pack bags"));
    await store.writeKept("https://s|a1|u1|capture_to_run", "[]");
    await store.leaveMembership();
    await vi.waitFor(async () => expect(await store.readKept("https://s|a1|u1|capture_to_run")).toBeNull());
    for (const key of theirs) expect(await store.readKept(key)).toBe(task("Pack bags"));
    expect(storage.getItem("held_writes")).toBe(held);
    expect(storage.getItem("last_person:https://s|a1")).toBe("u2");
    store.stop();
  });

  it.each([
    ["another window's changes", "u1|tab-other", task("Call mum"), "1 change hasn't synced yet. Try again once it has."],
    ["changes from before the app knew who the person was", "?|tab-other", task("Call mum"), "1 change hasn't synced yet. Try again once it has."],
    ["captures that aren't in a note", "u1|capture_unwritten", JSON.stringify(captures("Call mum", "Pack bags")), "2 entries aren't in your notes yet. Try again once they are, or discard them on Today."]
  ])("waits for %s", async (_, name, kept, refusal) => {
    const { store } = await member();
    await store.writeKept(`https://s|a1|${name}`, kept);
    // Trying again changes nothing while they can still be sent.
    for (let i = 0; i < 2; i++) await expect(store.leaveMembership(false, await store.unsendable(false))).rejects.toThrow(refusal);
    expect(store.accountId).toBe("a1");
    await store.writeKept(`https://s|a1|${name}`, null);
    await store.leaveMembership();
    expect(store.accountId).not.toBe("a1");
    store.stop();
  });

  it("deletes damaged changes once the person was told", async () => {
    const { store } = await member();
    const key = "https://s|a1|u1|tab-other";
    await store.writeKept(key, "{\"outbox\": [");
    await expect(store.leaveMembership()).rejects.toThrow("This device can't open some changes that haven't synced yet. Try again to delete them too.");
    expect(await store.readKept(key)).not.toBeNull();
    const unsendable = await store.unsendable(false);
    expect(alsoDeleted(unsendable)).toBe("This device can't open some changes that haven't synced yet, so they're deleted too.");
    await store.leaveMembership(false, unsendable);
    await vi.waitFor(async () => expect(await store.readKept(key)).toBeNull());
    store.stop();
  });

  it("deletes encrypted captures only once the server has no key for this device and the person was told", async () => {
    const { server, store } = await member();
    const { fetch } = server;
    await encryptPages(server, store, "");
    const keys = keysFor(store);
    const { ciphertext, key_version } = await keys.seal(CORE, "pages", "capture-unwritten", captures("Call mum"));
    const key = "https://s|a1|u1|capture_unwritten";
    await store.writeKept(key, JSON.stringify({ count: 1, sealed: { ciphertext, key_version } }));
    const leave = async () => store.leaveMembership(false, await store.unsendable(false));
    const waits = "1 entry isn't in your notes yet. Try again once it is, or discard it on Today.";
    for (let i = 0; i < 2; i++) await expect(leave()).rejects.toThrow(waits);

    const approved = server.state.identity!;
    server.state.identity = { ...approved, grant: null, devices: approved.devices.map((d: object) => ({ ...d, approved: false })) };
    await keys.ready(true);
    server.fetch = (async (url: string, init?: RequestInit) => {
      if (new URL(url).pathname.endsWith("/extensions")) throw new TypeError("Failed to fetch");
      return fetch(url, init);
    }) as typeof server.fetch;
    for (let i = 0; i < 2; i++) await expect(leave()).rejects.toThrow(waits);

    server.fetch = fetch;
    await expect(store.leaveMembership()).rejects.toThrow("This device can't open some changes that haven't synced yet. Try again to delete them too.");
    expect(await store.readKept(key)).not.toBeNull();
    await leave();
    await vi.waitFor(async () => expect(await store.readKept(key)).toBeNull());
    store.stop();
  });

  it("is refused when the device doesn't answer", async () => {
    const { store } = await member();
    device.state.silent = OUTBOXES;
    await expect(store.leaveMembership()).rejects.toThrow("This device couldn't check for changes that haven't synced yet. Restart Aquamarine, then try again.");
    expect(store.accountId).toBe("a1");
    device.state.silent = "";
    store.stop();
  });
});
