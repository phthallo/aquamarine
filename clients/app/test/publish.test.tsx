// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { PublishButton } from "../src/screens/publish";

afterEach(cleanup);

describe("publish panel", () => {
  it("shows a failed load with Try again instead of a blank panel, and loads on retry", async () => {
    const server = fakeServer({ pages: [{ id: "p1", title: "Home", body: "Hi", icon: null, updated_at: "2026-11-01T10:00:00Z" }] });
    let down = true;
    const fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String((input as Request).url || input), "https://s").pathname;
      if (down && /\/publication\/check$/.test(path)) {
        return Promise.resolve(new Response(JSON.stringify({ error: "The server could not be reached" }), { status: 500, headers: { "content-type": "application/json" } }));
      }
      return server.fetch(input, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    let open = () => {};
    render(() => <PublishButton store={store} page={store.pages.get("p1")!} register={(fn) => (open = fn)} />);
    open();

    const panel = () => document.querySelector(".publish-panel");
    await vi.waitFor(() => expect(panel()?.querySelector("[role=alert]")?.textContent).toContain("The server could not be reached"));
    expect(panel()!.textContent).not.toContain("Not published");

    down = false;
    [...panel()!.querySelectorAll("button")].find((b) => b.textContent === "Try again")!.click();
    await vi.waitFor(() => expect(panel()?.textContent).toContain("Not published"));
    store.stop();
  });
});
