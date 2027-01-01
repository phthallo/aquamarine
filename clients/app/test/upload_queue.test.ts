// @vitest-environment jsdom
// Files not uploaded yet, kept on the device over a restart, a workspace
// switch and a sign-out. How each one is written is in attachments.test.ts.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { File as NodeFile } from "node:buffer";
import { Store } from "../src/store";
import { confirmSignOut } from "../src/screens/settings_tabs";
import { alsoDeleted, confirmLeave } from "../src/screens/confirm";
import { GateFoot } from "../src/screens/gate";
import { fakeServer, memoryStorage, SIGN_IN_CODE } from "./fake_server.js";
import { memoryIdb } from "./memory_idb";
import { encryptPages, keepDamaged } from "./account_key_fixture";
import { keysFor } from "../src/collection_keys";
import { dropFiles, keepFile } from "../src/upload_queue";
import { newPiece } from "../src/capture_kinds";
import { newTrayDraft } from "../src/tray_draft";

const device = memoryIdb();
const FILES = "aquamarine_uploads";
beforeAll(() => {
  // jsdom's File cannot be read; the browser's can.
  vi.stubGlobal("File", NodeFile);
  vi.stubGlobal("indexedDB", device.indexedDB);
});
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T10:00:00Z") }); });
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  cleanup();
  Object.assign(device.state, { full: "", silent: "", unreadable: false });
  device.empty();
});
afterAll(() => { vi.unstubAllGlobals(); });

const png = (name: string) => new File([new Uint8Array([137, 80, 78, 71])], name, { type: "image/png" });

// The person was told that this damaged file is deleted.
const toldOf = (file: string) => ({ drafts: [], files: [file], entries: [], changes: [], unchecked: [], windows: [] });

async function open(options: Record<string, unknown> = {}) {
  const server = fakeServer({ ...options, today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "## Journal\n", updated_at: "2026-11-03T09:00:00Z" }] });
  const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
  const start = async () => {
    const store = new Store(storage, { fetch: server.fetch });
    await store.refresh();
    return store;
  };
  const uploaded = () => server.state.attachments.map((a: { name: string }) => a.name);
  return { server, storage, start, uploaded, store: await start() };
}

const keptOnDevice = (store: Store, n: number) => vi.waitFor(() => expect(store.attachments.uploads.map((u) => u.kept)).toEqual(Array(n).fill(true)));

describe("files not uploaded yet", () => {
  it("go up after the app was closed, in the order they were added, and closing asks nothing", async () => {
    const { server, start, uploaded, store } = await open();
    server.state.uploadsUnreachable = true;
    void store.captureChat.sendFiles([png("ridge.png"), png("summit.png")]);
    await vi.waitFor(() => expect(store.captureChat.messages[0]?.written).toBeTruthy());
    await keptOnDevice(store, 2);
    await vi.waitFor(() => expect(store.losesOnClose).toBe(false));
    await store.flush();
    store.stop();

    // Still offline: the entry shows both as waiting.
    const offline = await start();
    await vi.waitFor(() => expect(offline.attachments.uploads.map((u) => [u.name, u.unsentAt != null])).toEqual([["ridge.png", true], ["summit.png", true]]));
    expect(uploaded()).toEqual([]);
    server.state.uploadsUnreachable = false;
    vi.setSystemTime(new Date("2026-11-03T10:05:00Z"));
    await offline.sync();
    await vi.waitFor(() => expect(uploaded()).toEqual(["ridge.png", "summit.png"]));
    await vi.waitFor(() => expect(device.stored(FILES)).toBe("[[]]"));
    offline.stop();
  });

  it("belong to their entry again after a restart, so discarding it stops them", async () => {
    const { server, start, uploaded, store } = await open();
    const { fetch } = server;
    let opens = false;
    server.fetch = (url: RequestInfo | URL, init: RequestInit = {}) => !opens && new URL(String(url)).pathname.endsWith("/pages/p1")
      ? Promise.resolve(new Response(JSON.stringify({ error: "The server had a problem." }), { status: 500 })) : fetch(url, init);
    store.stop();
    server.state.uploadsUnreachable = true;
    const first = await start();
    void first.captureChat.sendFiles([png("ridge.png")]);
    await vi.waitFor(() => expect(first.captureChat.messages[0]?.failed).toBeTruthy());
    await keptOnDevice(first, 1);
    await vi.waitFor(() => expect(first.losesOnClose).toBe(false));
    first.stop();

    const second = await start();
    await vi.waitFor(() => expect(second.attachments.uploads).toHaveLength(1));
    await vi.waitFor(() => expect(second.captureChat.messages[0]?.failed).toBeTruthy());
    opens = true;
    second.captureChat.discard(second.captureChat.messages[0].id);
    expect(second.attachments.uploads).toEqual([]);
    await vi.waitFor(() => expect(device.stored(FILES)).toBe("[[]]"));
    expect(uploaded()).toEqual([]);
    second.stop();
  });

  it("leave the entry they belong to when discarded after a restart, and not another one with the same link", async () => {
    const { server, start, store } = await open();
    store.stop();
    const { fetch } = server;
    let opens = false;
    server.fetch = (url: RequestInfo | URL, init: RequestInit = {}) => !opens && new URL(String(url)).pathname.endsWith("/pages/p1")
      ? Promise.resolve(new Response(JSON.stringify({ error: "The server had a problem." }), { status: 500 })) : fetch(url, init);
    server.state.uploadsUnreachable = true;
    const first = await start();
    void first.captureChat.sendFiles([png("ridge.png")]);
    await vi.waitFor(() => expect(first.captureChat.messages[0]?.failed).toBeTruthy());
    await keptOnDevice(first, 1);
    await vi.waitFor(() => expect(first.losesOnClose).toBe(false));
    first.stop();

    const second = await start();
    const chat = second.captureChat;
    await vi.waitFor(() => expect(second.attachments.uploads).toHaveLength(1));
    await vi.waitFor(() => expect(chat.messages[0]?.failed).toBeTruthy());
    opens = true;
    await chat.send("Print ![[ridge.png]] today");
    const quoting = () => chat.messages.find((m) => m.text.startsWith("Print"));
    expect(quoting()?.written).toBeTruthy();
    // The kept entry can come back after one is sent.
    const live = (chat as unknown as { live: Map<string, { failed: string | null }> }).live;
    const [[id, kept]] = live;
    live.delete(id);
    live.set(id, kept);
    second.attachments.discard(second.attachments.uploads[0].id);
    expect(chat.messages.map((m) => m.text)).toEqual(["Print ![[ridge.png]] today"]);
    expect(quoting()?.written).toContain("![[ridge.png]]");
    expect(second.pages.get("p1")?.body).toContain("Print ![[ridge.png]] today");
    second.stop();
  });

  it("find their note after a restart when the app closed before it was saved, or get a new one", async () => {
    const { server, start, store } = await open();
    // The list of notes has no texts, but what each one links.
    Object.assign(server.state.pages[0], { body: "## Journal\n\n![[ridge.png]]\n", links: ["ridge.png"] });
    const dropped = store.createPage("Trip", "![[dropped.png]]");
    store.discardPage(dropped.id);
    await store.flush();
    store.stop();
    const keep = (name: string, page: string | null, added: number) => keepFile("https://s|a1|u1", name, { added, page, size: 4, name: `${name}.png`, type: "image/png" }, new Uint8Array(4));
    await keep("ridge", null, 1);
    await keep("summit", null, 2);
    await keep("valley", "local-gone", 3);
    await keep("dropped", dropped.id, 4);
    server.state.uploadsUnreachable = true;
    const next = await start();
    await vi.waitFor(async () => {
      await next.sync();
      expect(next.attachments.uploads).toHaveLength(3);
    });
    const made = next.pageByTitle("summit")!;
    expect(made.body).toBe("![[summit.png]]\n\n![[valley.png]]");
    expect(next.attachments.uploads.map((u) => [u.name, next.serverId(u.page!)]).sort()).toEqual([["ridge.png", "p1"], ["summit.png", made.id], ["valley.png", made.id]]);
    expect(document.getElementById("note")?.textContent).toContain("2 files are in the new note “summit”");
    await vi.waitFor(() => expect(device.stored(FILES)).not.toContain("dropped.png"));
    next.stop();
  });

  it("wait for their workspace over a switch, without a question", async () => {
    const { server, uploaded, store } = await open();
    server.state.uploadsUnreachable = true;
    void store.captureChat.sendFiles([png("ridge.png")]);
    await vi.waitFor(() => expect(store.captureChat.messages[0]?.written).toBeTruthy());
    await keptOnDevice(store, 1);
    // Losing access would delete it.
    await expect(store.leaveMembership()).rejects.toThrow("1 file hasn't uploaded yet. Try again once it has, or discard it.");
    expect(await confirmLeave(store, "Switch")).toBe(true);
    await store.switchWorkspace("a2");
    expect(store.attachments.uploads).toEqual([]);
    server.state.uploadsUnreachable = false;
    await store.refresh();
    expect(uploaded()).toEqual([]);
    await store.switchWorkspace("a1");
    await vi.waitFor(() => expect(uploaded()).toEqual(["ridge.png"]));
    store.stop();
  });

  it("are lost at sign-out, which asks about those of every workspace first", async () => {
    const { server, store } = await open();
    server.state.uploadsUnreachable = true;
    void store.captureChat.sendFiles([png("ridge.png")]);
    await vi.waitFor(() => expect(store.captureChat.messages[0]?.written).toBeTruthy());
    await keptOnDevice(store, 1);
    await store.switchWorkspace("a2");
    await vi.waitFor(() => expect(store.heldFiles(true)).toBe(0));

    const ask = async (button: string) => {
      const asked = confirmSignOut(store);
      const dialog = await screen.findByRole("dialog", { name: "1 file hasn't uploaded yet" });
      expect(dialog.textContent).toContain("If you sign out now, you lose it.");
      fireEvent.click(within(dialog).getByRole("button", { name: button }));
      await asked;
    };
    await ask("Cancel");
    expect(device.stored(FILES)).toContain("ridge.png");
    await ask("Sign out");
    await vi.waitFor(() => expect(device.stored(FILES)).toBe("[[]]"));
    store.stop();
  });

  it("are asked about at sign-out when the device can't list them", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { server, store } = await open();
    server.state.uploadsUnreachable = true;
    void store.captureChat.sendFiles([png("ridge.png")]);
    await vi.waitFor(() => expect(store.captureChat.messages[0]?.written).toBeTruthy());
    await keptOnDevice(store, 1);
    await store.switchWorkspace("a2");
    await store.flush();
    device.state.unreadable = true;
    const asked = confirmSignOut(store);
    const dialog = await screen.findByRole("dialog", { name: "Waiting files couldn't be checked" });
    expect(dialog.textContent).toContain("If you sign out now, you lose any files that haven't uploaded yet, and any changes that this device couldn't keep.");
    device.state.unreadable = false;
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await asked;
    expect(store.signedIn).toBe(true);
    expect(device.stored(FILES)).toContain("ridge.png");
    store.stop();
  });

  it("of another workspace stop an account deletion, which names the workspace", async () => {
    const { server, store } = await open();
    server.state.uploadsUnreachable = true;
    void store.captureChat.sendFiles([png("ridge.png")]);
    await vi.waitFor(() => expect(store.captureChat.messages[0]?.written).toBeTruthy());
    await keptOnDevice(store, 1);
    await store.switchWorkspace("a2");
    const { pending } = await store.requestCode("ada@example.com");
    await expect(store.deleteAccount(SIGN_IN_CODE, pending)).rejects.toThrow("1 file in Personal hasn't uploaded yet. Open that workspace to upload or discard it.");
    expect(server.state.accountDeleted).toBe(false);
    expect(device.stored(FILES)).toContain("ridge.png");
    store.stop();
  });

  it("in the write box of another workspace stop an account deletion under that workspace's name", async () => {
    const { server, store } = await open();
    const draft = newTrayDraft();
    draft.pieces[1]([newPiece(png("ridge.png"))]);
    store.trayDrafts.set(store.keptKey("draft")!, draft);
    await store.switchWorkspace("a2");
    const { pending } = await store.requestCode("ada@example.com");
    await expect(store.deleteAccount(SIGN_IN_CODE, pending)).rejects.toThrow("1 file in Personal hasn't uploaded yet.");
    expect(server.state.accountDeleted).toBe(false);
    store.stop();
  });

  // A file waits in the encrypted workspace a1, and the app starts again with
  // its keys still loading until `loadKeys`.
  async function restartedWithoutKeys() {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { server, storage, uploaded, store: first } = await open();
    await encryptPages(server, first, "");
    server.state.uploadsUnreachable = true;
    void first.attachments.add(png("ridge.png"), { insert: () => {}, replace: () => {} }, "bob");
    await keptOnDevice(first, 1);
    expect(device.stored(FILES)).not.toContain("ridge.png");
    await first.flush();
    await first.snapshot();
    first.stop();
    let loadKeys = () => {};
    const loaded = new Promise<void>((resolve) => { loadKeys = resolve; });
    const slow = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      if (/\/(collection_keys|identity_key|extensions)$/.test(new URL(String(url)).pathname)) await loaded;
      return server.fetch(url, init);
    };
    const store = Store.load(storage, { fetch: slow });
    // Long enough to look at the file, had it not waited for the keys.
    await new Promise((resolve) => setTimeout(resolve, 200));
    return { server, uploaded, store, loadKeys };
  }

  it("aren't taken for damaged while the keys are loading, so an account deletion keeps them", async () => {
    const { server, uploaded, store, loadKeys } = await restartedWithoutKeys();
    const { pending } = await store.requestCode("ada@example.com");
    await expect(store.deleteAccount(SIGN_IN_CODE, pending, {}, await store.unsendable(true))).rejects.toThrow("1 file hasn't uploaded yet.");
    expect(server.state.accountDeleted).toBe(false);
    server.state.uploadsUnreachable = false;
    loadKeys();
    await vi.waitFor(() => expect(uploaded()).toHaveLength(1));
    store.stop();
  });

  it("aren't taken for damaged after a switch away while the keys were loading", async () => {
    const { server, store, loadKeys } = await restartedWithoutKeys();
    await store.switchWorkspace("a2");
    loadKeys();
    const { pending } = await store.requestCode("ada@example.com");
    await expect(store.deleteAccount(SIGN_IN_CODE, pending, {}, await store.unsendable(true))).rejects.toThrow("1 file in Personal hasn't uploaded yet.");
    expect(server.state.accountDeleted).toBe(false);
    expect(device.stored(FILES)).not.toBe("[[]]");
    store.stop();
  });

  it("stop an account deletion while this device waits for approval, and go up once it is approved", async () => {
    const { server, uploaded, store, loadKeys } = await restartedWithoutKeys();
    const approved = server.state.identity!;
    server.state.identity = { ...approved, grant: null, devices: approved.devices.map((d: object) =>({ ...d, approved: false })) };
    server.state.uploadsUnreachable = false;
    loadKeys();
    await vi.waitFor(() => expect(store.attachments.locked.size).toBe(1));
    const { pending } = await store.requestCode("ada@example.com");
    await expect(store.deleteAccount(SIGN_IN_CODE, pending, {}, await store.unsendable(true))).rejects.toThrow("This device can't open 1 file that hasn't uploaded yet. Check that the device is approved and try again, or sign out to delete the file.");
    expect(server.state.accountDeleted).toBe(false);
    expect((await store.lostBySignOut())!.files).toHaveLength(1);

    server.state.identity = approved;
    await keysFor(store).ready(true);
    vi.setSystemTime(new Date("2026-11-03T10:05:00Z"));
    await store.sync();
    await vi.waitFor(() => expect(uploaded()).toHaveLength(1));
    store.stop();
  });

  it("stop an account deletion while the device is offline without the keys, and go up once it is online", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { server, storage, uploaded, store: first } = await open();
    await encryptPages(server, first, "");
    server.state.uploadsUnreachable = true;
    void first.attachments.add(png("ridge.png"), { insert: () => {}, replace: () => {} }, "bob");
    await keptOnDevice(first, 1);
    await first.flush();
    await first.snapshot();
    const { pending } = await first.requestCode("ada@example.com");
    first.stop();
    storage.removeItem("key_answers");
    server.state.down = true;
    const store = Store.load(storage, { fetch: server.fetch });
    await vi.waitFor(() => expect(store.attachments.locked.size).toBe(1));
    await expect(store.deleteAccount(SIGN_IN_CODE, pending, {}, await store.unsendable(true))).rejects.toThrow("This device can't open 1 file that hasn't uploaded yet. Try again once you're online.");
    expect(server.state.accountDeleted).toBe(false);

    Object.assign(server.state, { down: false, uploadsUnreachable: false });
    vi.setSystemTime(new Date("2026-11-03T10:05:00Z"));
    await store.sync();
    await vi.waitFor(() => expect(uploaded()).toHaveLength(1));
    store.stop();
  });

  it("aren't said to need approval while the server doesn't answer for a newer key", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { server, start, store: first } = await open();
    await encryptPages(server, first, "");
    const { pending } = await first.requestCode("ada@example.com");
    first.stop();
    const { fetch } = server;
    let failing = false;
    server.fetch = (url: RequestInfo | URL, init: RequestInit = {}) => failing && new URL(String(url)).pathname.endsWith("/extensions")
      ? Promise.resolve(new Response(JSON.stringify({ error: "The server had a problem." }), { status: 500 })) : fetch(url, init);
    const store = await start();
    await keysFor(store).ready();
    // Kept by another window, which had the newer key.
    await keepFile("https://s|a1|u1", "newer", { added: 0, page: null, size: 4, ciphertext: "AAAA", key_version: 2 }, new Uint8Array(4));
    failing = true;
    vi.setSystemTime(new Date("2026-11-03T10:05:00Z"));
    await store.sync();
    await vi.waitFor(() => expect(store.attachments.locked.size).toBe(1));
    await expect(store.deleteAccount(SIGN_IN_CODE, pending, {}, await store.unsendable(true))).rejects.toThrow("This device can't open 1 file that hasn't uploaded yet. The server had a problem. Try again in a minute.");
    store.stop();
  });

  it.each([
    ["leaving", "this window"],
    ["leaving", "another window"],
    ["an account deletion", "this window"],
    ["an account deletion", "another window"]
  ])("stop %s when %s adds one and the device keeps it while the other checks run", async (what, where) => {
    const { server, store } = await open();
    server.state.uploadsUnreachable = true;
    const { pending } = await store.requestCode("ada@example.com");
    const checks = store as unknown as { changesWaiting(all: boolean): Promise<unknown> };
    const check = checks.changesWaiting.bind(store);
    vi.spyOn(checks, "changesWaiting").mockImplementationOnce(async (all) => {
      const waiting = await check(all);
      if (where === "this window") {
        void store.attachments.add(png("ridge.png"), { insert: () => {}, replace: () => {} }, "p1");
        await keptOnDevice(store, 1);
      } else await keepFile("https://s|a1|u1", "up1", { added: 1, page: "p1", size: 4, name: "ridge.png", type: "image/png" }, new Uint8Array(4));
      return waiting;
    });
    await expect(what === "leaving" ? store.leaveMembership() : store.deleteAccount(SIGN_IN_CODE, pending)).rejects.toThrow("1 file hasn't uploaded yet. Try again once it has, or discard it.");
    expect(server.state.requests.filter((r: { method: string }) => r.method === "DELETE")).toEqual([]);
    expect(store.accountId).toBe("a1");
    expect(device.stored(FILES)).toContain("ridge.png");
    store.stop();
  });

  it("that a frozen window was uploading stop leaving until the person was told, and another window's still do", async () => {
    const { server, store } = await open();
    server.state.members.find((m: { you: boolean }) => m.you).role = "member";
    const held = [
      { name: "aquamarine:tab:frozen", clientId: "c2" }, { name: "aquamarine:window:frozen|a1", clientId: "c2" }, { name: "aquamarine:upload:up1", clientId: "c2" },
      { name: "aquamarine:upload:up2", clientId: "c3" }
    ];
    const locks = { request: async (_name: string, _options: object, run: (lock: object) => Promise<unknown>) => run({}), query: async () => ({ held }) };
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    try {
      const keep = (id: string) => keepFile("https://s|a1|u1", id, { added: 1, page: "p1", size: 4, name: `${id}.png`, type: "image/png" }, new Uint8Array(4));
      await keep("up1");
      await keep("up2");
      await expect(store.leaveMembership(false, await store.unsendable(false))).rejects.toThrow("Another window with Personal open didn't answer. Close it, then try again,");
      const told = await store.unsendable(false);
      expect(alsoDeleted(told)).toBe("Anything another window with Personal open hasn't synced or uploaded yet is deleted too, as it didn't answer.");
      await expect(store.leaveMembership(false, told)).rejects.toThrow("1 file hasn't uploaded yet. Try again once it has, or discard it.");
      expect(device.stored(FILES)).toContain("up1.png");
      await dropFiles((_server, _account, _user, id) => id === "up2");
      await store.leaveMembership(false, told);
      expect(store.accountId).not.toBe("a1");
      await vi.waitFor(() => expect(device.stored(FILES)).toBe("[[]]"));
    } finally {
      delete (navigator as { locks?: unknown }).locks;
    }
    store.stop();
  });

  it("are asked about again at sign-out only when one was added while the question was open", async () => {
    const { store } = await open();
    const keep = (id: string) => keepFile("https://s|a1|u1", id, { added: 1, page: "p1", size: 4, name: `${id}.png`, type: "image/png" }, new Uint8Array(4));
    const accept = async (title: string) => fireEvent.click(within(await screen.findByRole("dialog", { name: title })).getByRole("button", { name: "Sign out" }));
    const asked = confirmLeave(store, "Sign out", "Sign out of this device?");
    await screen.findByRole("dialog", { name: "Sign out of this device?" });
    await keep("ridge");
    await accept("Sign out of this device?");
    await screen.findByRole("dialog", { name: "1 file hasn't uploaded yet" });
    await keep("summit");
    await accept("1 file hasn't uploaded yet");
    await accept("2 files haven't uploaded yet");
    expect(await asked).toBe(true);
    store.stop();
  });

  it("stop an account deletion when a damaged one isn't among those the person was told of", async () => {
    const { server, store } = await open();
    await keepDamaged(server, store);
    const { pending } = await store.requestCode("ada@example.com");
    await expect(store.deleteAccount(SIGN_IN_CODE, pending, {}, toldOf("another"))).rejects.toThrow("1 file that hasn't uploaded yet is damaged. Try again to delete it too.");
    expect(server.state.accountDeleted).toBe(false);
    expect(device.stored(FILES)).not.toBe("[[]]");

    // It opens at the next look: the person was told of it, but it's a good one.
    server.state.uploadsUnreachable = true;
    await keepFile("https://s|a1|u1", "damaged", { added: 0, page: null, size: 4, name: "ridge.png", type: "image/png" }, new Uint8Array(4));
    vi.setSystemTime(Date.now() + 60_000);
    await store.sync();
    await keptOnDevice(store, 1);
    await expect(store.deleteAccount(SIGN_IN_CODE, pending, {}, toldOf("damaged"))).rejects.toThrow("1 file hasn't uploaded yet.");
    expect(server.state.accountDeleted).toBe(false);
    store.stop();
  });

  it("stop an account deletion when the device can't list them, until the person was told", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { server, storage, store } = await open();
    server.state.uploadsUnreachable = true;
    void store.captureChat.sendFiles([png("ridge.png")]);
    await vi.waitFor(() => expect(store.captureChat.messages[0]?.written).toBeTruthy());
    await keptOnDevice(store, 1);
    const { pending } = await store.requestCode("ada@example.com");
    await store.flush();
    device.state.unreadable = true;
    // This window knows of its own, which can still upload.
    await expect(store.deleteAccount(SIGN_IN_CODE, pending, {}, await store.unsendable(true))).rejects.toThrow("1 file hasn't uploaded yet. Try again once it has, or discard it.");
    device.state.unreadable = false;
    await store.switchWorkspace("a2");
    await store.flush();
    device.state.unreadable = true;
    await expect(store.deleteAccount(SIGN_IN_CODE, pending)).rejects.toThrow("This device couldn't check for files that haven't uploaded yet. Restart Aquamarine to check again, or try again to delete any there are.");
    expect(server.state.accountDeleted).toBe(false);
    const unsendable = await store.unsendable(true);
    expect(alsoDeleted(unsendable)).toContain("Any files that haven't uploaded yet are deleted too, as this device couldn't check for them.");

    // They can be read again: being told doesn't cover one that can upload.
    device.state.unreadable = false;
    await expect(store.deleteAccount(SIGN_IN_CODE, pending, {}, unsendable)).rejects.toThrow("1 file in Personal hasn't uploaded yet.");
    expect(device.stored(FILES)).toContain("ridge.png");
    device.state.unreadable = true;
    await store.deleteAccount(SIGN_IN_CODE, pending, {}, unsendable);
    expect(server.state.accountDeleted).toBe(true);
    device.state.unreadable = false;
    Store.load(storage, { fetch: server.fetch });
    await vi.waitFor(() => expect(device.stored(FILES)).toBe("[[]]"));
  });

  it("are deleted with the account when another tab ends the session first", async () => {
    const { server, storage, start, store: first } = await open();
    await keepDamaged(server, first);
    first.stop();
    const { fetch } = server;
    server.fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      const answer = await fetch(url, init);
      if (new URL(String(url)).pathname.endsWith("/profile")) storage.removeItem("token");
      return answer;
    };
    const store = await start();
    await vi.waitFor(async () => expect((await store.unsendable(true)).files).toEqual(["damaged"]));
    const { pending } = await store.requestCode("ada@example.com");
    await store.deleteAccount(SIGN_IN_CODE, pending, {}, toldOf("damaged"));
    expect(device.stored(FILES)).toBe("[[]]");
  });

  it("no longer stop leaving once discarded, also when the device couldn't delete the copy", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { server, store } = await open({ members: [{ id: "m2", role: "member", user_id: "u1", name: "Ada", email_address: "ada@example.com", you: true, created_at: "2026-11-02T10:00:00Z" }] });
    server.state.uploadsUnreachable = true;
    void store.captureChat.sendFiles([png("ridge.png")]);
    await vi.waitFor(() => expect(store.captureChat.messages[0]?.written).toBeTruthy());
    await keptOnDevice(store, 1);
    await store.flush();
    const [upload] = store.attachments.uploads;
    device.state.unreadable = true;
    store.attachments.stop([upload]);
    await upload.saving;
    device.state.unreadable = false;
    expect(device.stored(FILES)).toContain("ridge.png");
    await store.leaveMembership();
    expect(store.accountId).toBeNull();
    await vi.waitFor(() => expect(device.stored(FILES)).toBe("[[]]"));
    store.stop();
  });

  it("of another person on this device stay when someone leaves the workspace", async () => {
    const { store } = await open({ members: [{ id: "m2", role: "member", user_id: "u1", name: "Ada", email_address: "ada@example.com", you: true, created_at: "2026-11-02T10:00:00Z" }] });
    for (const [person, id] of [["u1", "sent-elsewhere"], ["u2", "theirs"]]) {
      await keepFile(`https://s|a1|${person}`, id, { added: 0, page: null, size: 4, ciphertext: "AAAA", key_version: 1 }, new Uint8Array(4));
    }
    store.attachments.unreadable.add("sent-elsewhere");
    await store.leaveMembership(false, toldOf("sent-elsewhere"));
    await vi.waitFor(() => expect(device.stored(FILES)).not.toContain("sent-elsewhere"));
    expect(device.stored(FILES)).toContain("theirs");
    store.stop();
  });

  // One file from an earlier start, still waiting.
  async function waitingFile() {
    const opened = await open();
    opened.server.state.uploadsUnreachable = true;
    void opened.store.captureChat.sendFiles([png("ridge.png")]);
    await vi.waitFor(() => expect(opened.store.captureChat.messages[0]?.written).toBeTruthy());
    await keptOnDevice(opened.store, 1);
    await opened.store.flush();
    opened.store.stop();
    const { server } = opened;
    const { fetch } = server;
    let closed = false;
    server.fetch = (url: RequestInfo | URL, init: RequestInit = {}) => (closed ? Promise.reject(new TypeError("closed")) : fetch(url, init));
    const store = await opened.start();
    await vi.waitFor(() => expect(store.attachments.uploads.map((u) => [u.kept, u.unsentAt != null])).toEqual([[true, true]]));
    // A stopped store would still send its files.
    const close = () => {
      store.stop();
      closed = true;
      Object.assign(server, { fetch });
      server.state.uploadsUnreachable = false;
      Object.assign(device.state, { silent: "", unreadable: false });
    };
    return { ...opened, store, close, upload: store.attachments.uploads[0] };
  }

  it("never upload once discarded, also when the device couldn't delete the copy before a restart", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { start, storage, uploaded, store, close, upload } = await waitingFile();
    storage.setItem("files_dropped", "null"); // a damaged list
    device.state.unreadable = true;
    store.attachments.stop([upload]);
    await upload.saving;
    close();
    const next = await start();
    await vi.waitFor(() => expect(device.stored(FILES)).toBe("[[]]"));
    expect(next.attachments.uploads).toEqual([]);
    expect(uploaded()).toEqual([]);
    next.stop();
  });

  it.each(["failed", "hasn't finished"])("go up after a restart when their discard was undone and its delete %s", async (how) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { start, uploaded, store, close, upload } = await waitingFile();
    Object.assign(device.state, how === "failed" ? { unreadable: true } : { silent: FILES });
    store.attachments.stop([upload]);
    if (how === "failed") await upload.saving;
    store.attachments.restart(upload);
    // The delete reaches the silent device.
    await new Promise((resolve) => setTimeout(resolve, 20));
    close();
    const next = await start();
    await vi.waitFor(() => expect(uploaded()).toEqual(["ridge.png"]));
    next.stop();
  });

  it("are asked about in the workspace chooser by a session whose sign-in didn't keep the person's id", async () => {
    const { server, storage, store } = await open();
    server.state.uploadsUnreachable = true;
    void store.captureChat.sendFiles([png("ridge.png")]);
    await vi.waitFor(() => expect(store.captureChat.messages[0]?.written).toBeTruthy());
    await keptOnDevice(store, 1);
    await store.flush();
    store.stop();
    storage.removeItem("account");
    const chooser = new Store(storage, { fetch: server.fetch });
    expect(chooser.hasWorkspace).toBe(false);
    expect((await chooser.lostBySignOut())!.files).toHaveLength(1);
  });

  it("stay, without a question, at a sign-out before the server says who is signed in", async () => {
    const { server, storage, store } = await open();
    store.stop();
    await keepFile("https://s|a1|u1", "up1", { added: 1, page: "p1", size: 4, name: "ridge.png", type: "image/png" }, new Uint8Array([137, 80, 78, 71]));
    storage.removeItem("account");
    storage.removeItem("signed_in_user");
    const chooser = new Store(storage, { fetch: server.fetch });
    expect(await confirmLeave(chooser, "Sign out")).toBe(true);
    await chooser.signOut();
    expect(chooser.signedIn).toBe(false);
    expect(device.stored(FILES)).toContain("ridge.png");
  });

  it("are asked about once when Sign out is pressed again while the device doesn't answer", async () => {
    const { server, store } = await open();
    server.state.down = true;
    await store.capture("Call mum");
    render(() => GateFoot({ store }));
    device.state.silent = FILES;
    const button = screen.getByRole("button", { name: "Sign out" });
    fireEvent.click(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    const dialog = await screen.findByRole("dialog", { name: "Waiting files couldn't be checked" }, { timeout: 4000 });
    expect(dialog.textContent).toContain("you lose any files that haven't uploaded yet, and any changes that this device couldn't keep. 1 change hasn't synced yet. It syncs when you sign in again on this device.");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await vi.waitFor(() => expect(button.getAttribute("aria-disabled")).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(store.signedIn).toBe(true);
    store.stop();
  });

  // A sign-out while the device doesn't answer, so the file stays on it.
  async function leftBehind() {
    const opened = await open();
    const { server, store } = opened;
    server.state.uploadsUnreachable = true;
    void store.captureChat.sendFiles([png("ridge.png")]);
    await vi.waitFor(() => expect(store.captureChat.messages[0]?.written).toBeTruthy());
    await keptOnDevice(store, 1);
    await store.flush();
    device.state.silent = FILES;
    await store.signOut();
    device.state.silent = "";
    expect(device.stored(FILES)).toContain("ridge.png");
    server.state.uploadsUnreachable = false;
    return opened;
  }

  it("that sign-out couldn't delete are deleted at the next start", async () => {
    const { server, storage } = await leftBehind();
    Store.load(storage, { fetch: server.fetch });
    await vi.waitFor(() => expect(device.stored(FILES)).toBe("[[]]"));
  });

  it.each(["signs in again", "is signed in at the next start, before the device knows who it is"])("that sign-out couldn't delete upload once the same person %s, and later ones stay over a restart", async (how) => {
    const { server, storage, uploaded, store: left } = await leftBehind();
    let store = left;
    if (how === "signs in again") await store.finishSignIn({ token: "tok-u1", user: { id: "u1", name: "Ada" }, accounts: [{ id: "a1", name: "Personal" }] });
    else {
      storage.setItem("token", "tok-u1");
      storage.setItem("account", "a1");
      store = Store.load(storage, { fetch: server.fetch });
      await store.refresh();
    }
    await vi.waitFor(() => expect(uploaded()).toEqual(["ridge.png"]));
    await vi.waitFor(() => expect(device.stored(FILES)).toBe("[[]]"));
    server.state.uploadsUnreachable = true;
    void store.captureChat.sendFiles([png("summit.png")]);
    await keptOnDevice(store, 1);
    await store.flush();
    store.stop();
    const next = Store.load(storage, { fetch: server.fetch });
    await keptOnDevice(next, 1);
    expect(device.stored(FILES)).toContain("summit.png");
    next.stop();
  });

  // One file waits when the server ends the session.
  async function endedWithFile() {
    const { server, storage, uploaded, store } = await open();
    server.state.uploadsUnreachable = true;
    void store.captureChat.sendFiles([png("ridge.png")]);
    await vi.waitFor(() => expect(store.captureChat.messages[0]?.written).toBeTruthy());
    await keptOnDevice(store, 1);
    await store.flush();
    server.state.unauthorized = true;
    await store.sync();
    await vi.waitFor(() => expect(store.signedIn).toBe(false));
    server.state.unauthorized = false;
    const signIn = (id: string, accounts: string[]) => store.finishSignIn({ token: `tok-${id}`, user: { id, name: id }, accounts: accounts.map((a) => ({ id: a, name: a })) });
    return { server, storage, uploaded, store, signIn };
  }

  it("are asked about and deleted by a sign-out from the workspace chooser, also after a reload", async () => {
    const { server, storage, store, signIn } = await endedWithFile();
    await signIn("u1", ["a1", "a2"]);
    expect(store.hasWorkspace).toBe(false);
    for (const chooser of [store, new Store(storage, { fetch: server.fetch })]) {
      const asked = confirmLeave(chooser, "Sign out");
      fireEvent.click(within(await screen.findByRole("dialog", { name: "1 file hasn't uploaded yet" })).getByRole("button", { name: "Cancel" }));
      expect(await asked).toBe(false);
      cleanup();
    }
    await store.signOut();
    expect(device.stored(FILES)).toBe("[[]]");
  });

  it("stay for the same person when someone else signs in after the session ended", async () => {
    const { server, uploaded, store, signIn } = await endedWithFile();
    server.state.uploadsUnreachable = false;
    await signIn("u2", ["a3", "a4"]);
    expect(await confirmLeave(store, "Sign out")).toBe(true);
    await store.signOut();
    expect(device.stored(FILES)).toContain("ridge.png");
    expect(uploaded()).toEqual([]);
    await signIn("u1", ["a1"]);
    await vi.waitFor(() => expect(uploaded()).toEqual(["ridge.png"]));
    store.stop();
  });

  it("stay in memory when the device is full, and leaving asks", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { server, uploaded, store } = await open();
    device.state.full = FILES;
    server.state.uploadsUnreachable = true;
    void store.captureChat.sendFiles([png("ridge.png")]);
    await vi.waitFor(() => expect(store.attachments.uploads.map((u) => u.kept)).toEqual([false]));
    expect(store.losesOnClose).toBe(true);
    const asked = confirmLeave(store, "Switch");
    fireEvent.click(within(await screen.findByRole("dialog", { name: "1 file hasn't uploaded yet" })).getByRole("button", { name: "Cancel" }));
    expect(await asked).toBe(false);
    await vi.waitFor(() => expect(store.attachments.uploads[0].error).toBeTruthy());
    server.state.uploadsUnreachable = false;
    store.attachments.retry(store.attachments.uploads[0].id);
    await vi.waitFor(() => expect(uploaded()).toEqual(["ridge.png"]));
    store.stop();
    vi.restoreAllMocks();
  });
});
