import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { pageScreen } from "../src/screens/pages";
import type { Nav } from "../src/screens/shell";

// A tab opened before a deploy asks for an editor file the server has since
// replaced.
vi.mock("../src/screens/page_editors", () => Promise.reject(new TypeError("Failed to fetch dynamically imported module: https://s/client/assets/page_editors-old.js")));

const nav = { page: vi.fn(), newPage: vi.fn(), replace: vi.fn() } as unknown as Nav;

describe("a note whose editor can't load", () => {
  it("keeps the note's text on screen with a way to reload", async () => {
    const server = fakeServer({ pages: [{ id: "p1", title: "2026-12-13", body: "- Call mum about xmas plans\n", updated_at: "2026-12-13T01:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = pageScreen(store, nav, "p1");
    document.body.append(screen.el);

    const failed = await vi.waitFor(() => screen.el.querySelector<HTMLElement>(".editor-failed") ?? Promise.reject(new Error("no fallback")), { timeout: 5000 });
    expect(failed.querySelector(".editor-failed-body")!.textContent).toBe("- Call mum about xmas plans\n");
    expect([...failed.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Reload"]);
    screen.el.remove();
  });
});
