// @vitest-environment jsdom
// Changes on the device that this window doesn't send, when the person leaves
// the workspace or deletes their account. The files that wait are in upload_queue.test.ts.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CORE, keysFor } from "../src/collection_keys";
import { alsoDeleted } from "../src/screens/confirm";
import { Store } from "../src/store";
import type { Unsendable } from "../src/store/saved";
import { encryptPages } from "./account_key_fixture";
import { fakeServer, memoryStorage, SIGN_IN_CODE } from "./fake_server.js";
import { memoryIdb } from "./memory_idb";

const device = memoryIdb();
const OUTBOXES = "aquamarine_outbox";
beforeAll(() => { vi.stubGlobal("indexedDB", device.indexedDB); });
afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(device.state, { silent: "", unreadable: false });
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

  it("says that a change made while the server answers is lost", async () => {
    const { server, store } = await member();
    const { fetch } = server;
    server.fetch = (async (url: string, init: RequestInit = {}) => {
      if (init.method === "PATCH") return Response.json({ error: "Starting." }, { status: 503 });
      if (init.method === "DELETE") await store.updateTask("t1", { title: "Buy oat milk" });
      return fetch(url, init);
    }) as typeof server.fetch;
    const said: string[] = [];
    store.addEventListener("refused", (e) => said.push((e as CustomEvent<string>).detail));
    await store.leaveMembership();
    expect(said).toEqual(["1 unsent change for Personal was dropped because you no longer have access."]);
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

  it.each(["fails from the start", "fails later"])("goes ahead where IndexedDB %s, once the person was told", async (when) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    device.state.unreadable = when === "fails from the start";
    const { storage, store } = await member();
    await vi.waitFor(() => expect(store.outboxAtRisk).toBe(device.state.unreadable));
    device.state.unreadable = true;
    // Another window's, which had to keep it outside IndexedDB.
    storage.setItem("outbox:https://s|a1|u1|tab-other", task("Call mum"));
    await expect(store.leaveMembership(false, await store.unsendable(false))).rejects.toThrow("1 change hasn't synced yet. Try again once it has.");
    storage.removeItem("outbox:https://s|a1|u1|tab-other");

    await expect(store.leaveMembership()).rejects.toThrow("This device couldn't check for files that haven't uploaded yet. Restart Aquamarine to check again, or try again to delete any there are.");
    const unsendable = await store.unsendable(false);
    await expect(store.leaveMembership(false, { ...unsendable, unchecked: ["files"] })).rejects.toThrow("This device couldn't check for changes that haven't synced yet. Restart Aquamarine to check again, or try again to delete any there are.");
    expect(store.accountId).toBe("a1");
    expect(alsoDeleted(unsendable)).toBe("Any files that haven't uploaded yet are deleted too, as this device couldn't check for them. Any changes that haven't synced yet are deleted too, as this device couldn't check for them.");
    await store.leaveMembership(false, unsendable);
    expect(store.accountId).not.toBe("a1");
    store.stop();
  });

  it("deletes the changes it couldn't check for where IndexedDB has recovered", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { store: before } = await member();
    await before.writeKept("https://s|a1|u1|tab-other", task("Call mum"));
    before.stop();
    device.state.unreadable = true;
    const { store } = await member();
    await vi.waitFor(() => expect(store.outboxAtRisk).toBe(true));
    const unsendable = await store.unsendable(false);
    device.state.unreadable = false;
    await store.leaveMembership(false, unsendable);
    await vi.waitFor(() => expect(device.stored(OUTBOXES)).not.toContain("Call mum"));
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

describe("deleting the account", () => {
  // `made` offline waits in Personal, and Work is open and online.
  async function waitingElsewhere(made?: string) {
    const server = fakeServer();
    server.me.accounts.push({ id: "a2", name: "Work" });
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const store = new Store(storage, { fetch: server.fetch });
    await store.refresh();
    server.state.down = true;
    if (made) await store.capture(made);
    await store.switchWorkspace("a2");
    server.state.down = false;
    await store.refresh();
    const { pending } = await store.requestCode("ada@example.com");
    return { server, storage, store, remove: (told?: Unsendable) => store.deleteAccount(SIGN_IN_CODE, pending, {}, told) };
  }

  it("waits for a change in another workspace, which it names, until that workspace has sent it", async () => {
    const { server, store, remove } = await waitingElsewhere("Call mum");
    await expect(remove()).rejects.toThrow("1 change in Personal hasn't synced yet. Open that workspace to sync it.");
    expect(server.state.accountDeleted).toBe(false);

    await store.switchWorkspace("a1");
    await vi.waitFor(() => expect([...store.tasks.values()].map((t) => t.title)).toContain("Call mum"));
    await store.refresh();
    await remove();
    expect(server.state.accountDeleted).toBe(true);
    store.stop();
  });

  it("deletes damaged changes of another workspace once the person was told", async () => {
    const { server, store, remove } = await waitingElsewhere();
    await store.writeKept("https://s|a1|u1", "{\"outbox\": [");
    await expect(remove()).rejects.toThrow("This device can't open some changes that haven't synced yet. Try again to delete them too.");
    expect(server.state.accountDeleted).toBe(false);
    await remove(await store.unsendable(true));
    expect(server.state.accountDeleted).toBe(true);
    expect(await store.readKept("https://s|a1|u1")).toBeNull();
    store.stop();
  });

  it("deletes the changes it couldn't check for at the first start where IndexedDB has recovered, and no one else's", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { server, storage, store: before } = await waitingElsewhere();
    const gone = ["https://s|a1|u1|tab-other", "https://s|a2|u1|capture_unwritten", "https://s|a1|?|tab-other"];
    // The last ones wait from before the app knew who u2 or u3 was.
    const stay = ["https://s|a1|u2|tab-other", "https://s|a1|u10", "https://other|a1|u1", "https://s|a3|?|tab-other", "https://s|a4|?|tab-other"];
    for (const key of [...gone, ...stay]) await before.writeKept(key, task("Call mum"));
    storage.setItem("last_person:https://s|a1", "u1");
    storage.setItem("last_person:https://s|a3", "u2");
    before.stop();

    device.state.unreadable = true;
    const store = new Store(storage, { fetch: server.fetch });
    await store.refresh();
    await vi.waitFor(() => expect(store.outboxAtRisk).toBe(true));
    const { pending } = await store.requestCode("ada@example.com");
    const unsendable = await store.unsendable(true);
    expect(alsoDeleted(unsendable)).toContain("Any changes that haven't synced yet are deleted too, as this device couldn't check for them.");
    await store.deleteAccount(SIGN_IN_CODE, pending, {}, unsendable);
    expect(server.state.accountDeleted).toBe(true);

    Store.load(storage, { fetch: server.fetch });
    await vi.waitFor(() => expect(console.warn).toHaveBeenLastCalledWith("The changes kept for a deleted account could not be cleared", expect.anything()));
    device.state.unreadable = false;
    // Someone else uses the device by now, in a session of their own.
    storage.setItem("session_mark", "mark");
    storage.setItem("last_person:https://s|a4", "?:mark");
    const next = Store.load(storage, { fetch: server.fetch });
    for (const key of gone) await vi.waitFor(async () => expect(await next.readKept(key)).toBeNull());
    for (const key of stay) expect(await next.readKept(key)).toBe(task("Call mum"));
    await vi.waitFor(() => expect(storage.getItem("changes_to_drop")).toBeNull());
  });

  it("keeps the changes at a sign-out where IndexedDB can't be read, also over a restart", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { server, storage, store } = await waitingElsewhere();
    const key = "https://s|a1|u1|tab-other";
    await store.writeKept(key, task("Call mum"));
    device.state.unreadable = true;
    await store.signOut();
    device.state.unreadable = false;
    const next = Store.load(storage, { fetch: server.fetch });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await next.readKept(key)).toBe(task("Call mum"));
  });

  it("doesn't wait for a workspace the person is no longer in, nor for someone else's changes", async () => {
    const { server, store, remove } = await waitingElsewhere("Call mum");
    server.me.accounts =server.me.accounts.filter((a: { id: string }) => a.id !== "a1");
    await store.writeKept("https://s|a2|u2|tab-other", task("Pack bags"));
    await remove();
    expect(server.state.accountDeleted).toBe(true);
    expect(await store.readKept("https://s|a2|u2|tab-other")).toBe(task("Pack bags"));
    store.stop();
  });
});
