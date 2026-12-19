// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { Store } from "../src/store";
import { pageScreen } from "../src/screens/pages";
import { notice } from "../src/notify";
import type { Nav } from "../src/screens/shell";
import { fakeServer, memoryStorage } from "./fake_server.js";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nav = { page: vi.fn(), newPage: vi.fn(), replace: vi.fn() } as unknown as Nav;

type Server = ReturnType<typeof fakeServer>;
interface Setup { server: Server; storage: ReturnType<typeof memoryStorage>; store: Store; gone: { a1: boolean } }

// Every way off workspace a1, as the person or the server takes it.
const paths: [string, (s: Setup) => Promise<unknown>][] = [
  ["switch", ({ store }) => store.switchWorkspace("a2")],
  ["create workspace", ({ store }) => store.createWorkspace("Work")],
  ["accept invitation", ({ store }) => store.acceptInvitation("i1")],
  ["sign-out", ({ store }) => store.signOut()],
  ["401", async ({ server, store }) => {
    server.state.unauthorized = true;
    await store.refresh();
    await vi.waitFor(() => expect(store.signedIn).toBe(false));
  }],
  ["removed from the workspace", async ({ server, store, gone }) => {
    gone.a1 = true;
    server.me.accounts = [{ id: "a2", name: "Work" }];
    await store.refresh();
    await vi.waitFor(() => expect(store.accountId).toBe("a2"));
  }],
  ["another tab signs in as someone else", async ({ server, storage, store }) => {
    storage.setItem("token", "tok2");
    server.me.user = { id: "u2", name: "Bo", ai_enabled: false };
    window.dispatchEvent(Object.assign(new Event("storage"), { key: "token", storageArea: storage }));
    await vi.waitFor(() => expect(store.signedIn).toBe(false));
  }]
];

async function setup(): Promise<Setup> {
  const server = fakeServer({ pages: [{ id: "p1", title: "Trip", body: "Old", updated_at: "2026-11-01T10:00:00Z" }] });
  server.me.accounts.push({ id: "a2", name: "Work" });
  const gone = { a1: false };
  const fetch = async (url: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    if (gone.a1 && headers["X-Aquamarine-Account"] === "a1") return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
    if (new URL(url).pathname.endsWith("/invitations/i1/accept")) return new Response(JSON.stringify({ id: "a2", name: "Work" }), { status: 201 });
    return server.fetch(url, init);
  };
  const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
  const store = await Store.open(storage as never, { fetch: fetch as typeof globalThis.fetch, session: memoryStorage() as never });
  await vi.waitFor(() => expect(store.syncedAt).not.toBeNull());
  return { server, storage, store, gone };
}

async function openNote(store: Store) {
  const screen = pageScreen(store, nav, "p1");
  document.body.append(screen.el);
  await vi.waitFor(() => expect(screen.el.querySelector(".mode button[aria-label=Source]")).not.toBeNull());
  screen.el.querySelector<HTMLButtonElement>(".mode button[aria-label=Source]")!.click();
  await vi.waitFor(() => expect(screen.el.querySelector(".source-host .cm-editor")).not.toBeNull(), { timeout: 10000 });
  return { screen, view: EditorView.findFromDOM(screen.el.querySelector(".source-host .cm-editor")!)! };
}

const keys = (storage: Setup["storage"]) => Array.from({ length: storage.length }, (_, i) => storage.key(i)!);

describe("leaving a workspace", () => {
  it.each(paths)("on %s, keeps the open draft, the held delete and the queued write for the workspace left, and puts none of them in the next", async (_, leave) => {
    const s = await setup();
    const { server, storage, store } = s;
    const { screen, view } = await openNote(store);
    // Typed, and still waiting on the editor's save timer.
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "Draft text" } });
    store.holdDelete("task", "t1", new Promise(() => {}));
    server.state.down = true;
    await store.capture("Call mum");
    server.state.down = false;
    // A capture message still being written to the daily note.
    void store.captureChat.send("Note this");
    const refused: string[] = [];
    store.addEventListener("refused", (e) => refused.push((e as CustomEvent<string>).detail));

    await leave(s);
    // Typed into the editor still open on a1's note, after the workspace changed.
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "Late text" } });
    await wait(900);
    screen.dispose!();
    screen.el.remove();
    await wait(50);
    await store.flush();

    const elsewhere = server.state.requests.filter((r) => r.headers?.["X-Aquamarine-Account"] !== "a1" || r.headers?.Authorization !== "Bearer tok");
    expect(JSON.stringify(elsewhere.map((r) => r.body))).not.toMatch(/Draft text|Late text|Call mum|Note this/);
    expect(elsewhere.filter((r) => r.method === "DELETE" && !r.path.endsWith("/viewing"))).toEqual([]);
    // The fake server gives every workspace the note p1, so the next one
    // opens it again and may end that viewing lease, but not the one the
    // workspace left had.
    const viewing = (method: string) => elsewhere.filter((r) => r.method === method && r.path.endsWith("/viewing")).length;
    expect(viewing("DELETE")).toBeLessThanOrEqual(viewing("PUT"));
    expect(server.state.pages.map((p: { title: string }) => p.title).join()).not.toContain("conflict copy");
    const keptForA1 = keys(storage).filter((k) => k.includes("https://s|a1|")).map((k) => storage.getItem(k)).join();
    // A workspace that is gone keeps nothing on this device, and says so
    // once; any other gets them, sent or kept on this device for it.
    if (s.gone.a1) {
      expect(keptForA1).not.toMatch(/Draft text|Call mum|Note this/);
      expect(refused.filter((r) => r.includes("dropped because you no longer have access"))).toHaveLength(1);
      return store.stop();
    }
    const kept = keys(storage).filter((k) => k.startsWith("outbox:https://s|a1|u1")).map((k) => storage.getItem(k)).join();
    const toA1 = JSON.stringify(server.state.requests.filter((r) => r.headers?.["X-Aquamarine-Account"] === "a1").map((r) => r.body));
    for (const text of ["Draft text", "Call mum", "Note this"]) expect(toA1 + keptForA1, text).toContain(text);
    const deleted = server.state.requests.some((r) => r.method === "DELETE" && r.path === "/tasks/t1" && r.headers?.["X-Aquamarine-Account"] === "a1");
    expect(deleted || /"kind":"task.delete","id":"t1"/.test(kept), "held delete").toBe(true);
    store.stop();
  }, 15000);

  it.each(paths.slice(0, 3))("on %s, takes down a status note from the workspace left", async (_, leave) => {
    const s = await setup();
    notice({ text: "Added to Mon 21 Dec", action: { label: "Show", run: () => {} } });
    expect(document.getElementById("note")!.hidden).toBe(false);
    await leave(s);
    expect(document.getElementById("note")!.hidden).toBe(true);
    s.store.stop();
  });

  it("keeps a note's text whose save was still waiting on the key check when the workspace was left", async () => {
    const { server, storage, store } = await setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const check = store.writeBlocked.bind(store);
    vi.spyOn(store, "writeBlocked").mockImplementation(async (c) => { await gate; return check(c); });
    const { screen, view } = await openNote(store);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "Draft text" } });
    await wait(900);
    await store.switchWorkspace("a2");
    release();
    await wait(50);
    screen.dispose!();
    screen.el.remove();
    await store.flush();
    const toA1 = server.state.requests.filter((r) => r.headers?.["X-Aquamarine-Account"] === "a1").map((r) => JSON.stringify(r.body));
    const keptForA1 = keys(storage).filter((k) => k.startsWith("outbox:https://s|a1|")).map((k) => storage.getItem(k));
    expect([...toA1, ...keptForA1].filter((t) => t?.includes("Draft text"))).toHaveLength(1);
    expect(JSON.stringify(server.state.requests.filter((r) => r.headers?.["X-Aquamarine-Account"] !== "a1").map((r) => r.body))).not.toContain("Draft text");
    store.stop();
  });

  it("keeps a write queued before the person was known, and sends it once on coming back", async () => {
    const server = fakeServer();
    server.me.accounts.push({ id: "a2", name: "Work" });
    server.state.down = true;
    // A first start offline: no copy on this device, so no `me` either.
    const store = await Store.open(memoryStorage({ server: "https://s", token: "tok", account: "a1" }) as never, { fetch: server.fetch, session: memoryStorage() as never });
    await store.capture("Call mum");
    expect(store.me).toBeNull();
    await store.switchWorkspace("a2");
    server.state.down = false;
    await store.refresh();
    expect(server.state.requests.filter((r) => r.path === "/captures")).toEqual([]);
    await store.switchWorkspace("a1");
    await vi.waitFor(() => expect(store.syncedAt).not.toBeNull());
    await store.flush();
    const sends = server.state.requests.filter((r) => r.method === "POST" && r.path === "/captures");
    expect(sends.map((r) => [r.headers?.["X-Aquamarine-Account"], r.body?.text])).toEqual([["a1", "Call mum"]]);
    store.stop();
  });
});
