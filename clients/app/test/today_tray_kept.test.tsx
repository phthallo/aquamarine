// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { DayTray } from "../src/screens/today_tray";
import { keysFor } from "../src/collection_keys";
import { encryptPages } from "./account_key_fixture";
import { CaptureChat } from "../src/capture";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const nav = { go: vi.fn(), task: vi.fn(), page: vi.fn() };

describe("today's tray when the daily note can't be written", () => {
  it("keeps the words through a reload, and Try again writes them to the note", async () => {
    const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "## Journal\n", updated_at: "2026-11-03T10:00:00Z" }] });
    let noteOpens = false;
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) =>
      !noteOpens && new URL(String(url)).pathname.endsWith("/pages/p1") && (init.method ?? "GET") === "GET"
        ? new Response(JSON.stringify({ error: "The server had a problem." }), { status: 500 })
        : server.fetch(url, init);
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const body = () => server.state.pages.find((p: { id: string }) => p.id === "p1").body as string;

    const first = new Store(storage, { fetch });
    await first.refresh();
    await first.captureChat.send("lunch with Sam by the river");
    expect(first.captureChat.messages[0].failed).toBeTruthy();
    await vi.waitFor(() => expect(first.unsaved).toBe(false));
    first.stop();

    // A new store over the same device storage, as after a reload.
    noteOpens = true;
    const second = new Store(storage, { fetch });
    await second.refresh();
    render(() => <DayTray store={second} nav={nav} date="2026-11-03" offset={0} />);
    await screen.findByText("lunch with Sam by the river");
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await vi.waitFor(() => expect(screen.queryByRole("button", { name: "Try again" })).toBeNull());
    await second.flush();
    expect(body()).toContain("lunch with Sam by the river");
    second.stop();
    cleanup();

    const third = new Store(storage, { fetch });
    await third.refresh();
    await third.captureChat.restore();
    expect(third.captureChat.messages).toEqual([]);
    third.stop();
  });

  it("keeps nothing in plain text while notes are encrypted and this device can't seal, and warns on close", async () => {
    const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "", updated_at: "2026-11-03T10:00:00Z" }] });
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) =>
      new URL(String(url)).pathname.endsWith("/pages/p1") && (init.method ?? "GET") === "GET"
        ? new Response(JSON.stringify({ error: "The server had a problem." }), { status: 500 })
        : server.fetch(url, init);
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const store = new Store(storage, { fetch });
    await store.refresh();
    const keys = keysFor(store);
    keys.ready = async () => {};
    keys.encrypted = () => true;

    await store.captureChat.send("a private thought");
    expect(store.captureChat.messages[0].failed).toBeTruthy();
    // The keep is not awaited by send; it fails at once here.
    await new Promise((r) => setTimeout(r, 50));
    const kept = [...Array(storage.length).keys()].map((i) => storage.getItem(storage.key(i)!)).join("\n");
    expect(kept).not.toContain("a private thought");
    expect(store.unsaved).toBe(true);
    store.stop();
  });

  it("keeps the words sealed while notes are encrypted, and opens them after a reload", async () => {
    const server = fakeServer({});
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const first = new Store(storage, { fetch: server.fetch });
    await first.refresh();
    await encryptPages(server, first, "");
    first.dailyPage = async () => { throw new Error("The daily note couldn't be opened."); };

    await first.captureChat.send("a private thought");
    await vi.waitFor(() => expect(first.unsaved).toBe(false));
    const kept = [...Array(storage.length).keys()].map((i) => storage.getItem(storage.key(i)!)).join("\n");
    expect(kept).toContain("ciphertext");
    expect(kept).not.toContain("a private thought");

    // A new Store here would get a new in-memory device key (jsdom has no
    // IndexedDB), so a new chat over the same store stands in for the reload.
    const chat = new CaptureChat(first);
    await chat.restore();
    expect(chat.messages.map((m) => [m.text, !!m.failed])).toEqual([["a private thought", true]]);
    first.stop();
  });
});
