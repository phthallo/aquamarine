// @vitest-environment jsdom
import { describe, it, expect, afterAll, afterEach, beforeAll, beforeEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen, within } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { DayTray } from "../src/screens/today_tray";
import { confirmLeave } from "../src/screens/confirm";
import { todayDraft } from "../src/tray_draft";
import { newPiece } from "../src/capture_kinds";
import { createRoot } from "solid-js";
import { keysFor } from "../src/collection_keys";
import { encryptPages } from "./account_key_fixture";
import { CaptureChat } from "../src/capture";
import { File as NodeFile } from "node:buffer";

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

  it("doesn't mark today's entry at the same time as written when an earlier day's words go to that day's note", async () => {
    const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "## Journal\n", updated_at: "2026-11-03T10:00:00Z" }] });
    let nextDay = false;
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      const path = new URL(String(url)).pathname;
      if (!nextDay && path.endsWith("/pages/p1") && (init.method ?? "GET") === "GET") return new Response(JSON.stringify({ error: "The server is down" }), { status: 500 });
      if (nextDay && path.endsWith("/today")) {
        const today = await (await server.fetch(url, init)).json();
        return new Response(JSON.stringify({ ...today, date: "2026-11-04" }), { status: 200 });
      }
      return server.fetch(url, init);
    };
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const first = new Store(storage, { fetch });
    await first.refresh();
    await first.captureChat.send("lunch with Sam by the river");
    await vi.waitFor(() => expect(first.unsaved).toBe(false));
    const sent = first.captureChat.messages[0].sent;
    first.stop();

    // The next day's note has another device's entry at the same minute.
    const stamp = `${String(sent.getHours()).padStart(2, "0")}:${String(sent.getMinutes()).padStart(2, "0")}`;
    server.state.pages.push({ id: "p2", title: "2026-11-04", body: `## Journal\n**${stamp}** coffee with Alex\n`, updated_at: "2026-11-04T10:00:00Z" });
    nextDay = true;
    const second = new Store(storage, { fetch });
    await second.refresh();
    render(() => <DayTray store={second} nav={nav} date="2026-11-04" offset={0} />);
    const lunch = (await screen.findByText("lunch with Sam by the river")).closest(".tray-entry") as HTMLElement;
    expect(lunch.querySelector(".tray-meta")!.textContent).toMatch(/^Not in the note for Tue 3 Nov: [^]+Try againDiscard$/);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await vi.waitFor(() => expect(screen.queryByText("lunch with Sam by the river")).toBeNull());
    await second.flush();
    expect(server.state.pages.find((p: { id: string }) => p.id === "p1").body).toContain("lunch with Sam by the river");
    const coffee = screen.getByText("coffee with Alex").closest(".tray-entry") as HTMLElement;
    expect(coffee.querySelector(".tray-meta")!.textContent).toBe("");
    second.stop();
  });

  it("keeps the written mark and Undo of an entry in a daily note made offline once the note is sent", async () => {
    const server = fakeServer({ today: "2026-11-03", pages: [] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    server.state.down = true;
    await store.captureChat.send("lunch with Sam");
    const local = store.captureChat.messages[0].pageId!;
    server.state.down = false;
    await store.sync();
    await store.flush();
    expect(store.serverId(local)).not.toBe(local);

    render(() => <DayTray store={store} nav={nav} date="2026-11-03" offset={0} />);
    fireEvent.click(await screen.findByRole("button", { name: "In today's note" }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await vi.waitFor(() => expect(screen.queryByRole("button", { name: "In today's note" })).toBeNull());
    await store.flush();
    const note = server.state.pages.find((p: { title: string }) => p.title === "2026-11-03");
    expect(note.body).not.toContain("lunch with Sam");
    expect(server.state.pages.filter((p: { title: string }) => p.title === "2026-11-03")).toHaveLength(1);
    store.stop();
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

  it("writes an entry once for two quick presses of Try again, and not at all when discarded while it waits", async () => {
    const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "## Journal\n", updated_at: "2026-11-03T10:00:00Z" }] });
    let noteOpens = false;
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) =>
      !noteOpens && new URL(String(url)).pathname.endsWith("/pages/p1") && (init.method ?? "GET") === "GET"
        ? new Response(JSON.stringify({ error: "The server had a problem." }), { status: 500 })
        : server.fetch(url, init);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const chat = store.captureChat;
    await chat.send("lunch with Sam");
    await chat.send("a walk by the river");
    await vi.waitFor(() => expect(store.unsaved).toBe(false));
    noteOpens = true;
    const [lunch, walk] = chat.messages.map((m) => m.id);

    render(() => <DayTray store={store} nav={nav} date="2026-11-03" offset={0} />);
    const tryLunch = (await screen.findAllByRole("button", { name: "Try again" }))[0];
    // A note write that waits holds the queue, as a slow network would.
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const dailyPage = store.dailyPage.bind(store);
    store.dailyPage = async () => { await gate; return dailyPage(); };
    fireEvent.click(tryLunch);
    fireEvent.click(tryLunch);
    chat.retry(lunch);
    chat.retry(walk);
    chat.discard(walk);
    open();
    await vi.waitFor(() => expect(chat.messages.map((m) => [m.text, !!m.written])).toEqual([["lunch with Sam", true]]));
    await store.flush();
    const body = server.state.pages.find((p: { id: string }) => p.id === "p1").body as string;
    expect(body.split("lunch with Sam").length - 1).toBe(1);
    expect(body).not.toContain("a walk by the river");
    store.stop();
  });

  it("keeps nothing in the next workspace, and leaves the last one's list, when the workspace changes while a message is being kept", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"], shouldAdvanceTime: true });
    try {
      const server = fakeServer({});
      const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
      const store = new Store(storage, { fetch: server.fetch });
      await store.refresh();
      store.dailyPage = async () => { throw new Error("The daily note couldn't be opened."); };
      await store.captureChat.send("kept earlier");
      await store.captureChat.keeping;
      // The keys answer only after the switch, with the next workspace's state.
      const keys = keysFor(store);
      const waiting: (() => void)[] = [];
      keys.ready = () => new Promise<void>((r) => waiting.push(r));
      const answer = () => { for (const r of waiting.splice(0)) r(); };
      keys.encrypted = () => false;

      await store.captureChat.send("a private thought");
      const switching = store.switchWorkspace("a2");
      await vi.advanceTimersByTimeAsync(3000);
      await switching;
      expect(store.accountId).toBe("a2");
      // Queued behind the late keep, which must not take it to the first workspace.
      await store.captureChat.send("in the second workspace");
      // Each keep waits for its own answer.
      await vi.waitFor(() => { answer(); expect(store.captureChat.keepsPending).toBe(false); });
      const kept = Object.fromEntries([...Array(storage.length).keys()].map((i) => storage.key(i)!).filter((key) => key.endsWith("capture_unwritten"))
        .map((key) => [key.split("|")[1], storage.getItem(key)]));
      expect(Object.keys(kept).sort()).toEqual(["a1", "a2"]);
      expect(kept.a1).toContain("kept earlier");
      expect(kept.a1).not.toContain("a private thought");
      expect(kept.a1).not.toContain("in the second workspace");
      expect(kept.a2).toContain("in the second workspace");
      expect(kept.a2).not.toContain("a private thought");
      store.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("writes nothing into the next workspace when Try again is still writing at a switch, and keeps the words for the first", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"], shouldAdvanceTime: true });
    try {
      const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "## Journal\n", updated_at: "2026-11-03T10:00:00Z" }] });
      let gate: Promise<void> | null = null;
      let opens = 0;
      const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
        if (new URL(String(url)).pathname.endsWith("/pages/p1") && (init.method ?? "GET") === "GET") {
          if (!gate) return new Response(JSON.stringify({ error: "The server had a problem." }), { status: 500 });
          opens++;
          await gate;
        }
        return server.fetch(url, init);
      };
      const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
      const store = new Store(storage, { fetch });
      await store.refresh();
      const chat = store.captureChat;
      await chat.restore();
      await chat.send("lunch with Sam");
      await vi.waitFor(() => expect(store.unsaved).toBe(false));

      let open!: () => void;
      gate = new Promise((r) => (open = r));
      void chat.retry(chat.messages[0].id);
      // The note is being opened when the person switches.
      await vi.waitFor(() => expect(opens).toBe(1));
      expect(store.unsaved).toBe(true);
      const switching = store.switchWorkspace("a2");
      await vi.advanceTimersByTimeAsync(3000);
      await switching;
      expect(store.accountId).toBe("a2");
      open();
      await vi.advanceTimersByTimeAsync(100);
      await store.flush();

      expect(server.state.pages.filter((p: { body?: string }) => p.body?.includes("lunch with Sam"))).toEqual([]);
      const kept = [...Array(storage.length).keys()].map((i) => storage.key(i)!).find((key) => key.endsWith("capture_unwritten") && key.split("|")[1] === "a1")!;
      expect(storage.getItem(kept)).toContain("lunch with Sam");
      store.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("writes an entry on Try again when it couldn't be kept on this device", async () => {
    const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "## Journal\n", updated_at: "2026-11-03T10:00:00Z" }] });
    let noteOpens = false;
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) =>
      !noteOpens && new URL(String(url)).pathname.endsWith("/pages/p1") && (init.method ?? "GET") === "GET"
        ? new Response(JSON.stringify({ error: "The server had a problem." }), { status: 500 })
        : server.fetch(url, init);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await store.captureChat.restore();
    store.readKept = async () => { throw new Error("unreadable"); };
    await store.captureChat.send("lunch with Sam");
    await store.captureChat.keeping;
    expect(store.unsaved).toBe(true);

    noteOpens = true;
    await store.captureChat.retry(store.captureChat.messages[0].id);
    await store.flush();
    expect(server.state.pages.find((p: { id: string }) => p.id === "p1").body).toContain("lunch with Sam");
    store.stop();
  });

  it("keeps the messages of two tabs side by side, and doesn't bring back one discarded in the other", async () => {
    const server = fakeServer({});
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    store.dailyPage = async () => { throw new Error("The daily note couldn't be opened."); };
    // Two chats over one device's storage stand in for two tabs.
    const one = store.captureChat;
    const two = new CaptureChat(store);
    await one.restore();
    await two.restore();
    await one.send("from the first tab");
    await two.send("from the second tab");
    await vi.waitFor(() => expect(store.unsaved).toBe(false));
    await two.keeping;
    const reload = async () => { const chat = new CaptureChat(store); await chat.restore(); return chat.messages.map((m) => m.text).sort(); };
    expect(await reload()).toEqual(["from the first tab", "from the second tab"]);

    one.discard(one.messages[0].id);
    await one.keeping;
    await two.send("again from the second tab");
    await two.keeping;
    expect(await reload()).toEqual(["again from the second tab", "from the second tab"]);
    expect(two.messages.map((m) => m.text)).toEqual(["from the second tab", "again from the second tab"]);
    store.stop();
  });

  it.each([
    ["written by Try again", (chat: CaptureChat, id: string) => chat.retry(id)],
    ["discarded", (chat: CaptureChat, id: string) => { chat.discard(id); return chat.keeping; }]
  ])("writes nothing on Try again in a second tab for a message %s in the first, and drops its row there", async (_, first) => {
    const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "## Journal\n", updated_at: "2026-11-03T10:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const dailyPage = store.dailyPage.bind(store);
    store.dailyPage = async () => { throw new Error("The daily note couldn't be opened."); };
    const one = store.captureChat;
    await one.restore();
    await one.send("lunch with Sam");
    await vi.waitFor(() => expect(store.unsaved).toBe(false));
    const two = new CaptureChat(store);
    await two.restore();
    expect(two.messages.map((m) => m.text)).toEqual(["lunch with Sam"]);

    store.dailyPage = dailyPage;
    // The second tab still shows the row when the first acts.
    const stale = two.messages[0].id;
    await first(one, one.messages[0].id);
    await two.retry(stale);
    await store.flush();
    const body = server.state.pages.find((p: { id: string }) => p.id === "p1").body as string;
    expect(body.split("lunch with Sam").length - 1).toBe(_ === "discarded" ? 0 : 1);
    await vi.waitFor(() => expect(two.messages).toEqual([]));
    store.stop();
  });

  it("marks a message not kept, and warns before closing, once newer ones from another tab fill the list", async () => {
    const server = fakeServer({});
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    store.dailyPage = async () => { throw new Error("The daily note couldn't be opened."); };
    const one = store.captureChat;
    await one.restore();
    await one.send("the oldest");
    await one.keeping;
    expect(store.unsaved).toBe(false);
    const two = new CaptureChat(store);
    await two.restore();
    for (let i = 0; i < 200; i++) await two.send(`newer ${i}`);
    await two.keeping;

    render(() => <DayTray store={store} nav={nav} date="2026-11-03" offset={0} />);
    const row = () => screen.getByText("the oldest").closest(".tray-entry") as HTMLElement;
    await vi.waitFor(() => expect(row().textContent).toContain("Not kept on this device"));
    expect(store.unsaved).toBe(true);

    // Room again once the other tab discards two of its own.
    for (const text of ["newer 0", "newer 1"]) two.discard(two.messages.find((m) => m.text === text)!.id);
    await two.keeping;
    await one.send("one more");
    await one.keeping;
    await vi.waitFor(() => expect(row().textContent).not.toContain("Not kept on this device"));
    expect(store.unsaved).toBe(false);
    store.stop();
  }, 20_000);

  it("drops a row in a second tab once the first tab wrote it, without Try again there", async () => {
    const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "## Journal\n", updated_at: "2026-11-03T10:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const dailyPage = store.dailyPage.bind(store);
    store.dailyPage = async () => { throw new Error("The daily note couldn't be opened."); };
    const one = store.captureChat;
    await one.restore();
    await one.send("lunch with Sam");
    await vi.waitFor(() => expect(store.unsaved).toBe(false));
    const two = new CaptureChat(store);
    await two.restore();
    store.dailyPage = dailyPage;
    await one.retry(one.messages[0].id);
    await vi.waitFor(() => expect(two.messages).toEqual([]));
    store.stop();
  });

  it("can still keep messages after a read started in the last workspace fails", async () => {
    const server = fakeServer({});
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const store = new Store(storage, { fetch: server.fetch });
    let fail!: () => void;
    const read = store.readKept.bind(store);
    store.readKept = (key) => (key.includes("|a1|") ? new Promise((_, reject) => (fail = () => reject(new Error("unreadable")))) : read(key));
    // A sync reads the kept list too (retryWaiting).
    await store.refresh();
    const reading = store.captureChat.restore();
    await store.switchWorkspace("a2");
    fail();
    await reading;
    store.dailyPage = async () => { throw new Error("The daily note couldn't be opened."); };
    await store.captureChat.send("a thought in the second workspace");
    await vi.waitFor(() => expect(store.unsaved).toBe(false));
    const restored = new CaptureChat(store);
    await restored.restore();
    expect(restored.messages.map((m) => m.text)).toEqual(["a thought in the second workspace"]);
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

  it("seals a list kept in plain text once notes are encrypted", async () => {
    const server = fakeServer({});
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const store = new Store(storage, { fetch: server.fetch });
    await store.refresh();
    store.dailyPage = async () => { throw new Error("The daily note couldn't be opened."); };
    await store.captureChat.send("kept before encrypting");
    await store.captureChat.keeping;
    const saved = () => [...Array(storage.length).keys()].map((i) => storage.getItem(storage.key(i)!)).join("\n");
    expect(saved()).toContain("kept before encrypting");

    await encryptPages(server, store, "");
    const chat = new CaptureChat(store);
    await chat.restore();
    await vi.waitFor(() => expect(saved()).not.toContain("kept before encrypting"));
    expect(saved()).toContain("ciphertext");
    store.stop();
  });
});

describe("another day's tray", () => {
  it("says the day's note is archived and offers no box that would only be refused", async () => {
    const server = fakeServer({ today: "2026-11-03", pages: [
      { id: "p0", title: "2026-11-02", body: "## Journal\n", archived_at: "2026-11-02T20:00:00Z", updated_at: "2026-11-02T20:00:00Z" }
    ] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    render(() => <DayTray store={store} nav={nav} date="2026-11-02" offset={-1} />);
    expect(await screen.findByText("This note is archived.")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    store.stop();
  });
});

describe("today's tray photos and files", () => {
  // Node's File: jsdom's has no arrayBuffer(), which sealing reads.
  const png = (name: string) => new NodeFile([new Uint8Array([137, 80, 78, 71])], name, { type: "image/png" }) as unknown as File;

  // jsdom has no blob URLs. They stay until the last tray is unmounted, which
  // happens after this block's own afterEach.
  beforeAll(() => { Object.assign(URL, { createObjectURL: () => "blob:test/1", revokeObjectURL: () => {} }); });
  afterAll(() => {
    delete (URL as { createObjectURL?: unknown }).createObjectURL;
    delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
  });

  // The fake server's today.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 10, 0));
  });
  afterEach(() => void vi.useRealTimers());

  // `opens`: false when the server can't answer a note's text, or a promise it
  // waits for.
  async function tray({ encrypted = false, date = "2026-11-03", opens = true as boolean | Promise<void> } = {}) {
    const at = "2026-11-03T10:00:00Z";
    const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "## Journal\n", updated_at: at }, { id: "p0", title: "2026-11-02", body: "## Journal\n", updated_at: at }] });
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      if (/\/pages\/p\d$/.test(new URL(String(url)).pathname)) {
        if (!opens) return new Response(JSON.stringify({ error: "The server had a problem." }), { status: 500 });
        await opens;
      }
      return server.fetch(url, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    if (encrypted) await encryptPages(server, store, "");
    render(() => <DayTray store={store} nav={nav} date={date} offset={date === "2026-11-03" ? 0 : -1} />);
    const box = await screen.findByRole("textbox") as HTMLTextAreaElement;
    const entries = () => store.captureChat.messages.map((m) => m.text);
    const body = (id: string) => server.state.pages.find((p: { id: string }) => p.id === id).body as string;
    return { store, server, box, entries, body, opensNow: () => { opens = true; } };
  }
  const opening = () => {
    let open!: () => void;
    return { opened: new Promise<void>((done) => { open = done; }), open: () => open() };
  };
  const undoNotice = (text: string | RegExp) => {
    const note = within(document.getElementById("note")!);
    expect(note.getByText(text)).toBeTruthy();
    fireEvent.click(note.getByRole("button", { name: "Undo" }));
  };
  const waiting = async () => within(await screen.findByRole("list", { name: "Files to send" })).getAllByRole("listitem");
  const send = (box: HTMLElement) => fireEvent.keyDown(box, { key: "Enter" });
  const choose = (label: string, file: File) => {
    const input = document.querySelector<HTMLInputElement>(`input[type=file][aria-label="${label}"]`)!;
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    fireEvent.change(input);
  };

  it("holds chosen files until Send, then writes them and the words as one entry and uploads them", async () => {
    const { store, server, box, entries, body } = await tray();
    choose("Choose photo", png("ridge.png"));
    choose("Add file", png("summit.png"));
    fireEvent.input(box, { target: { value: "the view from the ridge" } });
    expect(await waiting()).toHaveLength(2);
    expect(entries()).toEqual([]);
    expect(server.state.requests.filter((r: { method: string }) => r.method === "POST")).toEqual([]);

    send(box);
    await vi.waitFor(() => expect(entries()).toEqual(["![[ridge.png]]\n![[summit.png]]\nthe view from the ridge"]));
    expect(box.value).toBe("");
    expect(screen.queryByRole("list", { name: "Files to send" })).toBeNull();
    await vi.waitFor(() => expect(server.state.attachments.map((a: { name: string }) => a.name)).toEqual(["ridge.png", "summit.png"]));
    await store.flush();
    expect(body("p1")).toContain("![[ridge.png]]\n![[summit.png]]\nthe view from the ridge");
    expect(await screen.findByRole("button", { name: "Open ridge.png" })).toBeTruthy();
    expect(screen.getByText("the view from the ridge")).toBeTruthy();
    store.stop();
  });

  it("links the files from the notes of a task made with them, and leaves the journal alone", async () => {
    const { store, server, box, body } = await tray();
    choose("Add file", png("lease.png"));
    await waiting();
    fireEvent.input(box, { target: { value: "essay friday, quiz monday" } });
    await screen.findByRole("radio", { name: "2 tasks", checked: true });
    expect(screen.getByRole("radio", { name: "1 task" })).toBeTruthy();
    fireEvent.input(box, { target: { value: "call the landlord tomorrow 5pm" } });
    await screen.findByRole("radio", { name: /^Task/, checked: true });
    expect(screen.queryByRole("radio", { name: /^Event/ })).toBeNull();
    send(box);
    await vi.waitFor(() => expect(server.state.attachments).toHaveLength(1));
    await store.flush();
    expect([...store.tasks.values()].find((t) => t.title === "call the landlord")?.notes).toBe("![[lease.png]]");
    expect(body("p1")).toBe("## Journal\n");
    store.stop();
  });

  it("puts a link in the notes of each task of a split line", async () => {
    const { store, box, body } = await tray();
    fireEvent.paste(box, { clipboardData: { files: [], getData: () => "https://tides.example/moon" } });
    await screen.findByRole("button", { name: "Remove tides.example/moon" });
    fireEvent.input(box, { target: { value: "essay friday, quiz monday" } });
    await screen.findByRole("radio", { name: "2 tasks", checked: true });
    send(box);
    await screen.findByText("2 tasks", { selector: ".landed-title" });
    await store.flush();
    const made = [...store.tasks.values()].filter((t) => ["essay", "quiz"].includes(t.title));
    expect(made.map((t) => t.notes)).toEqual([expect.stringContaining("https://tides.example/moon"), expect.stringContaining("https://tides.example/moon")]);
    expect(body("p1")).toBe("## Journal\n");
    store.stop();
  });

  it("makes several events of one line while offline, and Undo all takes each one out", async () => {
    const { store, server, box, body } = await tray();
    server.state.down = true;
    fireEvent.input(box, { target: { value: "physics exam 12 jan, chem exam 14 jan 3pm" } });
    await screen.findByRole("radio", { name: "2 events", checked: true });
    send(box);
    await screen.findByText("2 events", { selector: ".landed-title" });
    server.state.down = false;
    await store.sync();
    await store.flush();
    expect(server.state.events.map((e: { title: string }) => e.title)).toEqual(["physics exam", "chem exam"]);
    fireEvent.click(screen.getByRole("button", { name: "Undo all" }));
    await vi.waitFor(async () => { await store.flush(); expect(server.state.events).toEqual([]); });
    expect(screen.queryByText("2 events", { selector: ".landed-title" })).toBeNull();
    expect(body("p1")).toBe("## Journal\n");
    store.stop();
  });

  it("keeps the events it made when one of the line can't be saved, and puts only that one's words back", async () => {
    const { store, server, box } = await tray();
    const create = store.createEvent.bind(store);
    vi.spyOn(store, "createEvent").mockImplementation((attrs) => {
      if (attrs.title === "chem exam") throw new Error("This device is full.");
      return create(attrs);
    });
    fireEvent.input(box, { target: { value: "physics exam 12 jan, chem exam 14 jan" } });
    await screen.findByRole("radio", { name: "2 events", checked: true });
    send(box);
    await vi.waitFor(() => expect(box.value).toBe("chem exam 14 jan"));
    expect(within(document.getElementById("note")!).getByText("Couldn't add chem exam. This device is full.")).toBeTruthy();
    await store.flush();
    expect(server.state.events.map((e: { title: string }) => e.title)).toEqual(["physics exam"]);
    store.stop();
  });

  it("writes files to another day's note", async () => {
    const { store, server, box, body } = await tray({ date: "2026-11-02" });
    choose("Choose photo", png("ridge.png"));
    await waiting();
    send(box);
    await vi.waitFor(() => expect(server.state.attachments).toHaveLength(1));
    await store.flush();
    expect(body("p0")).toMatch(/^## Journal\n+\*\*\d\d:\d\d · \d{4}-\d\d-\d\d\*\* !\[\[ridge\.png\]\]\n?$/);
    expect(body("p1")).toBe("## Journal\n");
    store.stop();
  });

  it("puts the words and files back when another day's note can't be opened", async () => {
    const { store, server, box } = await tray({ date: "2026-11-02", opens: false });
    choose("Choose photo", png("ridge.png"));
    fireEvent.paste(box, { clipboardData: { files: [], getData: () => "https://tides.example/moon" } });
    fireEvent.input(box, { target: { value: "the view" } });
    const removes = () => screen.queryAllByRole("button", { name: /^Remove / }).map((b) => b.getAttribute("aria-label"));
    await vi.waitFor(() => expect(removes()).toHaveLength(2));
    send(box);
    expect(removes()).toEqual([]);
    await vi.waitFor(() => expect(box.value).toBe("the view"));
    await vi.waitFor(() => expect(removes()).toEqual(["Remove ridge.png", "Remove tides.example/moon"]));
    expect(server.state.attachments).toEqual([]);
    store.stop();
  });

  it("links the name the server gave a photo sent before today's note existed", async () => {
    const server = fakeServer({ today: "2026-11-03", pages: [] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    // Another device took the name after this one last looked.
    server.state.attachments.push({ id: "x1", name: "ridge.png", content_type: "image/png", byte_size: 4 });
    render(() => <DayTray store={store} nav={nav} date="2026-11-03" offset={0} />);
    const box = await screen.findByRole("textbox");
    choose("Choose photo", png("ridge.png"));
    await waiting();
    send(box);
    await vi.waitFor(() => expect(server.state.attachments).toHaveLength(2));
    await store.flush();
    await vi.waitFor(() => expect(server.state.pages.find((p: { title: string }) => p.title === "2026-11-03")?.body).toContain("![[ridge 1.png]]"));
    store.stop();
  });

  it("says when there is no server for a photo, and removing it takes its entry out of the note", async () => {
    const { store, server, box, body } = await tray();
    server.state.uploadsUnreachable = true;
    fireEvent.paste(box, { clipboardData: { files: [png("image.png")], getData: () => "" } });
    await waiting();
    send(box);
    // There is no IndexedDB here to keep the file in.
    expect(await screen.findByText("Uploads when online · Keep the app open")).toBeTruthy();
    await store.flush();
    expect(body("p1")).toMatch(/!\[\[Pasted image \d{14}\.png\]\]/);
    fireEvent.click(screen.getByRole("button", { name: /^Remove Pasted image/ }));
    await vi.waitFor(() => expect(screen.queryByText("Uploads when online")).toBeNull());
    await store.flush();
    expect(body("p1")).not.toContain("image");

    // The box held the only copy.
    server.state.uploadsUnreachable = false;
    undoNotice(/^Removed Pasted image/);
    await vi.waitFor(() => expect(server.state.attachments).toHaveLength(1));
    await store.flush();
    expect(body("p1")).toMatch(/^## Journal\n+\*\*[\d:]+\*\* !\[\[Pasted image \d{14}\.png\]\]\n?$/);
    store.stop();
  });

  it("puts a file removed from the box back where it was on Undo", async () => {
    const { store, box } = await tray();
    choose("Add file", png("ridge.png"));
    choose("Add file", png("summit.png"));
    await waiting();
    const names = () => [...document.querySelectorAll(".composer-pieces button")].map((b) => b.getAttribute("aria-label")).filter((l) => l?.startsWith("Remove"));
    fireEvent.click(await screen.findByRole("button", { name: "Remove ridge.png" }));
    expect(names()).toEqual(["Remove summit.png"]);
    undoNotice("Removed ridge.png");
    await vi.waitFor(() => expect(names()).toEqual(["Remove ridge.png", "Remove summit.png"]));
    expect(box.value).toBe("");
    store.stop();
  });

  it("makes a task of the words alone, with the files in its notes, and leaves the entry in the note", async () => {
    const { store, server, box, body } = await tray();
    choose("Add file", png("lease.png"));
    await waiting();
    fireEvent.input(box, { target: { value: "ask about the lease" } });
    send(box);
    fireEvent.click(await screen.findByRole("button", { name: "Make it a task" }));
    await vi.waitFor(() => expect(store.openTasks.map((t) => [t.title, t.notes])).toContainEqual(["ask about the lease", "![[lease.png]]"]));
    await vi.waitFor(() => expect(server.state.attachments).toHaveLength(1));
    await store.flush();
    expect(server.state.tasks).toContainEqual(expect.objectContaining({ title: "ask about the lease", notes: "![[lease.png]]" }));
    expect(body("p1")).toMatch(/\*\* !\[\[lease\.png\]\]\nask about the lease/);
    expect(screen.queryByRole("button", { name: "Make it a task" })).toBeNull();
    // The rows' code loads with the first entry that has any.
    fireEvent.click(await screen.findByText("Undo", { selector: ".uc-result-act" }, { timeout: 10_000 }));
    await vi.waitFor(() => expect(server.state.tasks.map((t: { title: string }) => t.title)).not.toContain("ask about the lease"));
    expect(body("p1")).toContain("ask about the lease");
    store.stop();
  });

  it("offers no task for an encrypted entry with files, and one for words alone", async () => {
    const { store, box } = await tray({ encrypted: true });
    choose("Add file", png("lease.png"));
    await waiting();
    fireEvent.input(box, { target: { value: "ask about the lease" } });
    send(box);
    await screen.findByText("ask about the lease");
    fireEvent.input(box, { target: { value: "ask about the rent" } });
    send(box);
    await vi.waitFor(() => expect(screen.getAllByRole("button", { name: "Make it a task" })).toHaveLength(1));
    expect(screen.getByRole("button", { name: "Make it a task" }).closest(".tray-entry")?.textContent).toContain("ask about the rent");
    store.stop();
  });

  it.each(["is still opening", "couldn't be opened"])("writes no link to a file removed while the note %s, and nothing when it was the only one", async (state) => {
    const failed = state === "couldn't be opened";
    const note = opening();
    const { store, server, box, entries, body, opensNow } = await tray({ opens: failed ? false : note.opened });
    server.state.uploadsUnreachable = true;
    choose("Add file", png("ridge.png"));
    choose("Add file", png("summit.png"));
    fireEvent.input(box, { target: { value: "the view" } });
    await waiting();
    send(box);
    fireEvent.click(await screen.findByRole("button", { name: "Remove ridge.png" }));
    choose("Add file", png("map.png"));
    await waiting();
    send(box);
    fireEvent.click(await screen.findByRole("button", { name: "Remove map.png" }));
    await vi.waitFor(() => expect(entries()).toEqual(["![[summit.png]]\nthe view"]));
    note.open();
    if (failed) {
      opensNow();
      void store.captureChat.retry(store.captureChat.messages[0].id);
    }
    await vi.waitFor(() => expect(store.captureChat.messages[0].written).toBeTruthy());
    await store.flush();
    expect(body("p1")).toMatch(/^## Journal\n+\*\*\d\d:\d\d\*\* !\[\[summit\.png\]\]\nthe view\n?$/);
    store.stop();
  });

  it("takes the whole entry out on Undo after one of its files was removed and stops the others, until that is undone", async () => {
    const { store, server, box, body } = await tray();
    server.state.uploadsUnreachable = true;
    choose("Add file", png("ridge.png"));
    choose("Add file", png("summit.png"));
    fireEvent.input(box, { target: { value: "the view" } });
    await waiting();
    send(box);
    await vi.waitFor(() => expect(store.captureChat.messages[0]?.written).toBeTruthy());
    fireEvent.click(await screen.findByRole("button", { name: "Remove ridge.png" }));
    await store.flush();
    expect(body("p1")).toContain("![[summit.png]]\nthe view");
    fireEvent.click(screen.getByRole("button", { name: "In today's note" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Undo" }));
    await vi.waitFor(() => expect(store.attachments.uploads).toEqual([]));
    await store.flush();
    expect(body("p1")).toBe("## Journal\n");

    server.state.uploadsUnreachable = false;
    // Changed on another device, so both entries wait for the note to load.
    server.state.pages.find((p: { id: string }) => p.id === "p1").updated_at = "2026-11-03T12:00:00Z";
    await store.refresh();
    expect(store.pages.get("p1")?.body).toBeUndefined();
    fireEvent.input(box, { target: { value: "the way down" } });
    undoNotice("Entry removed");
    send(box);
    await vi.waitFor(() => expect(server.state.attachments.map((a: { name: string }) => a.name)).toEqual(["summit.png"]));
    await vi.waitFor(() => expect(store.captureChat.messages.map((m) => !!m.written)).toEqual([true, true]));
    await store.flush();
    expect(body("p1")).toMatch(/^## Journal\n+\*\*[\d:]+\*\* !\[\[summit\.png\]\]\nthe view\n+\*\*[\d:]+\*\* the way down\n?$/);
    store.stop();
  });

  it("stops the uploads of a discarded entry, and Undo starts them again", async () => {
    const { store, server, box, entries } = await tray({ opens: false });
    server.state.uploadsUnreachable = true;
    choose("Add file", png("ridge.png"));
    await waiting();
    send(box);
    await vi.waitFor(() => expect(store.captureChat.messages[0]?.failed).toBeTruthy());
    await vi.waitFor(() => expect(store.attachments.uploads[0]?.error).toBeTruthy());
    store.captureChat.discard(store.captureChat.messages[0].id);
    expect(store.attachments.uploads).toEqual([]);
    server.state.uploadsUnreachable = false;
    undoNotice("Entry discarded");
    await vi.waitFor(() => expect(server.state.attachments).toHaveLength(1));
    expect(entries()).toEqual(["![[ridge.png]]"]);
    store.stop();
  });

  it("says when a file in the note isn't on the server", async () => {
    const at = "2026-11-03T10:00:00Z";
    const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "## Journal\n\n**09:00** ![[ridge.png]]\n[[clip.mp4]]\nthe view\n**09:10** [[Node.js]]\n", updated_at: at }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    render(() => <DayTray store={store} nav={nav} date="2026-11-03" offset={0} />);
    // A link to a note not written yet is no file.
    expect(await screen.findAllByText("Not uploaded yet")).toHaveLength(2);
    expect(screen.getByText("the view")).toBeTruthy();
    expect(screen.getByText("Node.js").className).toBe("tray-said");
    store.stop();
  });

  it("asks before a switch or a sign-out loses files that aren't uploaded", async () => {
    const { store, server } = await tray();
    server.state.uploadsUnreachable = true;
    const draft = createRoot(() => todayDraft(store)());
    draft.pieces[1]([newPiece(png("summit.png"))]);
    // The box keeps its files over a switch, not over a sign-out.
    expect(await confirmLeave(store, "Switch")).toBe(true);
    const answer = async (title: string, action: string, button = action) => {
      const left = confirmLeave(store, action);
      fireEvent.click(within(await screen.findByRole("dialog", { name: title })).getByRole("button", { name: button }));
      return left;
    };
    expect(await answer("1 file hasn't uploaded yet", "Sign out", "Cancel")).toBe(false);

    void store.captureChat.sendFiles([png("ridge.png")]);
    expect(await answer("1 file hasn't uploaded yet", "Switch", "Cancel")).toBe(false);
    expect(await answer("1 file hasn't uploaded yet", "Switch")).toBe(true);
    expect(await answer("2 files haven't uploaded yet", "Sign out")).toBe(true);
    store.stop();
  });

  it("says why the server refused a file", async () => {
    const { store, server, box } = await tray();
    server.state.refuseUploads = "Files can be at most 25 MB";
    choose("Add file", png("ridge.png"));
    await waiting();
    send(box);
    expect(await screen.findByText("Not uploaded: Files can be at most 25 MB")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.getByRole("button", { name: /^Remove / })).toBeTruthy();
    store.stop();
  });

  it("uploads the file sealed while notes are encrypted, and offers no task, which isn't sealed", async () => {
    const { store, server, box } = await tray({ encrypted: true });
    choose("Take photo", png("ridge.png"));
    await waiting();
    fireEvent.input(box, { target: { value: "call the landlord tomorrow 5pm" } });
    await screen.findByRole("radio", { name: /^Journal/, checked: true });
    expect(screen.queryByRole("radio", { name: /^Task/ })).toBeNull();
    send(box);
    await vi.waitFor(() => expect(server.state.attachments).toHaveLength(1));
    expect(server.state.attachments[0]).toMatchObject({ ciphertext: expect.any(String) });
    expect(JSON.stringify(server.state.attachments[0])).not.toContain("ridge");
    store.stop();
  });
});

describe("today's tray entry that the AI filed", () => {
  const at = "2026-11-01T10:00:00Z";
  const PAGES = [
    { id: "p1", title: "2026-11-03", body: "## Journal\n", updated_at: at },
    { id: "f1", kind: "folder", title: "Novel", body: "", updated_at: at },
    { id: "f2", kind: "folder", title: "Drafts", body: "", updated_at: at },
    { id: "n1", kind: "page", title: "Ideas", body: "A lighthouse keeper\n", parent_id: "f1", updated_at: at }
  ];
  const filing = (kind: string, destination_id: string | null, confidence = 0.9) => ({ type: "filing", anchor: null, kind, destination_id, title: "Dragon heist", confidence, reason: "" });

  async function filed(block: unknown) {
    const server = fakeServer({ today: "2026-11-03", pages: PAGES.map((p) => ({ ...p })) });
    server.me.user.ai_enabled = true;
    const ai = fakeAi(server, [], { blocks: [block], reply: "" });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    await store.refresh();
    render(() => <DayTray store={store} nav={nav} date="2026-11-03" offset={0} />);
    await store.captureChat.send("the dragon steals the crown");
    await store.flush();
    const page = (id: string) => server.state.pages.find((p: { id: string }) => p.id === id);
    const line = async (text: string) => (await screen.findByText(text, { selector: "li b" })).closest<HTMLElement>(".uc-results")!;
    return { store, server, page, line };
  }

  it("says which folder a new note went to, and Undo archives the note", async () => {
    const { store, server, line } = await filed(filing("note", "f1"));
    const made = () => server.state.pages.find((p: { title: string }) => p.title === "Dragon heist");
    fireEvent.click(within(await line("Filed to Novel")).getByRole("button", { name: /^Undo Dragon heist/ }));
    await vi.waitFor(() => expect(screen.queryByText("Filed to Novel")).toBeNull());
    await store.flush();
    expect(made().archived_at).toBeTruthy();
    store.stop();
  });

  it.each([
    ["removes exactly the block it added", false],
    ["leaves a block edited since, offering the note", true]
  ])("on Undo of an entry added to a note, %s", async (_, edited) => {
    nav.page.mockClear();
    const { store, page, line } = await filed(filing("append", "n1"));
    const meta = await line("Filed to Novel");
    expect(screen.queryByRole("button", { name: "In today's note" })).toBeNull();
    if (edited) {
      await store.updatePage("n1", { body: page("n1").body.replace("the dragon steals", "the dragon takes") });
      await store.flush();
    }
    const before = page("n1").body;
    fireEvent.click(within(meta).getByRole("button", { name: /^Undo Ideas/ }));
    if (edited) {
      expect(await screen.findByText("Couldn't remove it because it was edited.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Open note" }));
      expect(nav.page).toHaveBeenCalledWith("n1");
      expect(page("n1").body).toBe(before);
    } else {
      await vi.waitFor(() => expect(screen.queryByText("Filed to Novel")).toBeNull());
      await store.flush();
      expect(page("n1").body).toBe("A lighthouse keeper\n");
    }
    store.stop();
  });

  it("labels a guess and moves only the filed note to the folder picked", async () => {
    const { store, server, page, line } = await filed(filing("note", "f1", 0.3));
    const meta = await line("Filed to Novel, a guess");
    const trigger = within(meta).getByRole("button", { name: /^Move/ });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    const item = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent === "Drafts") ?? Promise.reject(new Error("no Drafts")));
    item.focus();
    fireEvent.keyDown(item, { key: "Enter" });
    expect(await screen.findByText("Filed to Drafts", { selector: "li b" })).toBeTruthy();
    await store.flush();
    expect(server.state.pages.find((p: { title: string }) => p.title === "Dragon heist").parent_id).toBe("f2");
    expect(page("p1").body).toContain("the dragon steals the crown");
    store.stop();
  });
});

describe("today's tray entries written as a list item", () => {
  it.each([
    ["outside code only", "- [ ] try this\n```md\n- [ ] in code\n~~~\n```\n- [x] tried\n~~~\n- [ ] in code", "☐try this```md\n- [ ] in code\n~~~\n```☑tried~~~\n- [ ] in code"],
    ["in words that only look like one", "[ ] milk or -[ ] eggs", "[ ] milk or -[ ] eggs"]
  ])("draws a checkbox line %s as a box", async (_name, said, shown) => {
    const body = `## Journal\n\n**09:00** ${said}\n`;
    const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body, updated_at: "2026-11-03T10:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    render(() => <DayTray store={store} nav={nav} date="2026-11-03" offset={0} />);
    const words = await vi.waitFor(() => document.querySelector(".tray-said") ?? Promise.reject(new Error("no entry")));
    const boxes = screen.queryAllByRole<HTMLInputElement>("checkbox");
    // Named by its line for a screen reader.
    for (const box of boxes) {
      expect(box.disabled).toBe(false);
      expect(box.labels).toHaveLength(1);
      box.before(box.checked ? "☑" : "☐");
    }
    expect(words.textContent).toBe(shown);
    store.stop();
  });
});
