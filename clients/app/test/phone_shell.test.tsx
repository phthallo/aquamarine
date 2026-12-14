// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { Shell } from "../src/screens/shell";
import { screen } from "./screen_media";

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

async function mount() {
  const server = fakeServer({});
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  location.hash = "#/today";
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Shell store={store} />, root);
  return { store, root, dispose };
}

describe("the phone shell", () => {
  it("goes to Lists and Notes from the bottom bar and marks each current, Notes also on an open note", async () => {
    screen(390, 844, "coarse");
    const { root, dispose } = await mount();
    const item = (label: string) => [...root.querySelectorAll<HTMLElement>(".bottom-nav > *")].find((el) => el.textContent?.includes(label))!;
    expect(item("Today").getAttribute("aria-current")).toBe("page");
    item("Lists").click();
    await vi.waitFor(() => expect(location.hash).toMatch(/^#\/tasks/));
    await vi.waitFor(() => expect(item("Lists").getAttribute("aria-current")).toBe("page"));
    expect(item("Today").getAttribute("aria-current")).toBeNull();
    item("Notes").click();
    await vi.waitFor(() => expect(location.hash).toMatch(/^#\/pages/));
    await vi.waitFor(() => expect(item("Notes").getAttribute("aria-current")).toBe("page"));
    expect(root.querySelector(".app.drawer-open")).toBeNull();
    item("Today").click();
    await vi.waitFor(() => expect(item("Notes").getAttribute("aria-current")).toBeNull());
    location.hash = "#/page/p1";
    await vi.waitFor(() => expect(item("Notes").getAttribute("aria-current")).toBe("page"));
    dispose();
  });

  it("puts the cursor in today's write box from the bottom bar's capture button, docking the tray off Today", async () => {
    screen(390, 844, "coarse");
    const { root, dispose } = await mount();
    const capture = () => root.querySelector<HTMLElement>(".bottom-nav button[aria-label='Capture']")!;
    const box = await vi.waitFor(() => {
      const el = root.querySelector<HTMLTextAreaElement>(".content .today-tray[data-today] textarea");
      expect(el).not.toBeNull();
      return el!;
    });
    capture().click();
    expect(document.activeElement).toBe(box);
    expect(root.querySelector(".app > .today-tray.docked")).toBeNull();

    location.hash = "#/tasks";
    await vi.waitFor(() => expect(root.querySelector(".content .today-tray")).toBeNull());
    capture().click();
    const docked = root.querySelector<HTMLElement>(".app > .today-tray.docked");
    expect(docked).not.toBeNull();
    expect(document.activeElement).toBe(docked!.querySelector("textarea"));
    expect(root.querySelector<HTMLElement>(".bottom-nav")!.hidden).toBe(true);
    dispose();
  });

  it("explains a failed sync under the top bar and lists Settings and the reason in More", async () => {
    screen(390, 844, "coarse");
    const { store, root, dispose } = await mount();
    store.error = "Unlock your keychain to sync";
    store.changed();
    await vi.waitFor(() => expect(root.querySelector(".sync-banner")?.textContent).toContain("Sync failed: Unlock your keychain to sync."));

    expect(root.querySelector(".bottom-nav")!.textContent).not.toContain("More");
    root.querySelector<HTMLElement>(".mobile-bar button[aria-label='More']")!.click();
    const sheet = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>("[role=dialog].more-sheet");
      expect(el).not.toBeNull();
      return el!;
    });
    expect([...sheet.querySelectorAll("a")].map((a) => a.textContent)).toContain("Settings");
    expect(sheet.textContent).toContain("Unlock your keychain to sync.");
    dispose();
  });
});
