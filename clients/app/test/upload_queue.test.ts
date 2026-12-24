// @vitest-environment jsdom
// Files not uploaded yet, kept on the device over a restart, a workspace
// switch and a sign-out. How each one is written is in attachments.test.ts.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@solidjs/testing-library";
import { File as NodeFile } from "node:buffer";
import { Store } from "../src/store";
import { confirmSignOut } from "../src/screens/settings_tabs";
import { confirmLeave } from "../src/screens/confirm";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { memoryIdb } from "./memory_idb";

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
  cleanup();
  device.state.full = "";
  device.empty();
});
afterAll(() => { vi.unstubAllGlobals(); });

const png = (name: string) => new File([new Uint8Array([137, 80, 78, 71])], name, { type: "image/png" });

async function open() {
  const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "## Journal\n", updated_at: "2026-11-03T09:00:00Z" }] });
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
