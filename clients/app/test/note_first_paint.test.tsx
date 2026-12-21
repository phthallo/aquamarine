// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { pageScreen } from "../src/screens/pages";
import type { Nav } from "../src/screens/shell";

// The editor's chunk has not arrived, as on a cold reload over a slow link.
vi.mock("../src/screens/rich_editor", () => new Promise(() => {}));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nav = { page: vi.fn(), newPage: vi.fn(), replace: vi.fn() } as unknown as Nav;
const pages = [{ id: "p1", title: "Trip", body: "Pack the **bags**\n", updated_at: "2026-11-01T10:00:00Z" }];

afterEach(() => { document.body.innerHTML = ""; });

describe("a note opened before its editor or its server copy arrives", () => {
  it("draws the text kept on this device while the editor's chunk loads", async () => {
    const server = fakeServer({ pages });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    await store.loadPage("p1");
    const screen = pageScreen(store, nav, "p1");
    document.body.append(screen.el);
    await vi.waitFor(() => expect(screen.el.querySelector(".rich-host .prose strong")?.textContent).toBe("bags"));
    screen.dispose!();
  });

  it("shows a body that opens on this device while the server is still asked", async () => {
    const server = fakeServer({ pages });
    const fetch: typeof server.fetch = (url, init) => (/\/pages\/p1(\?|$)/.test(String(url)) ? new Promise<Response>(() => {}) : server.fetch(url, init));
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    // A sealed copy restored before the keys load has no body yet.
    const { body: _body, ...bare } = store.pages.get("p1")!;
    store.pages.set("p1", bare);
    const screen = pageScreen(store, nav, "p1");
    document.body.append(screen.el);
    await wait(20);
    expect(screen.el.querySelector(".rich-host")).toBeNull();
    store.pages.set("p1", { ...bare, body: "Pack the **bags**\n" });
    store.changed();
    await vi.waitFor(() => expect(screen.el.querySelector(".rich-host .prose strong")?.textContent).toBe("bags"));
    screen.dispose!();
  });
});
