// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { Shell } from "../src/screens/shell";
import { screen } from "./screen_media";
import { preload } from "./preload";

beforeAll(() => preload("screens/today", "ui/history-buttons"));

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

const LANDMARKS = "aside, nav, main, header, footer, form[aria-label], section[aria-label], [role=complementary], [role=navigation], [role=main], [role=banner], [role=contentinfo], [role=region][aria-label]";

describe("the shell's landmarks", () => {
  it("keeps the sidebar's resize handle inside a landmark and no complementary landmark inside main", async () => {
    screen(1440, 900, "fine");
    const server = fakeServer({});
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    location.hash = "#/today";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    const main = root.querySelector("main")!;
    await vi.waitFor(() => main.querySelector(".today-tray") ?? Promise.reject(new Error("no tray")));
    // The shell loads these on its own, and draws them even after dispose().
    await vi.waitFor(() => expect(root.querySelector(".history-buttons [aria-label='Back']")).not.toBeNull());

    expect(main.querySelectorAll("aside, [role=complementary]")).toHaveLength(0);
    expect(main.querySelector(".today-tray")!.getAttribute("aria-label")).toBeTruthy();
    const resizer = root.querySelector(".side-resizer")!;
    expect(resizer.parentElement!.closest(LANDMARKS)).not.toBeNull();
    dispose();
  });
});
