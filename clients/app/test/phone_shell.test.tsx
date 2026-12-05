// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { Shell } from "../src/screens/shell";

// jsdom has no matchMedia. This one answers width, height and pointer
// queries for a made-up screen, so the shell's real query decides.
function screen(width: number, height: number, pointer: "fine" | "coarse") {
  const feature = (f: string) => {
    const m = /^\(\s*([\w-]+)\s*:\s*([\d.]+|\w+)(?:px)?\s*\)$/.exec(f.trim());
    if (!m) return false;
    const [, name, value] = m;
    if (name === "max-width") return width <= Number(value);
    if (name === "max-height") return height <= Number(value);
    if (name === "pointer") return pointer === value;
    return false;
  };
  const matches = (query: string) => query.split(",").some((alt) => alt.split(/\band\b/).every(feature));
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: matches(query), media: query, addEventListener() {}, removeEventListener() {} }));
}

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
  it.each([
    ["a phone held upright", 390, 844, "coarse", true],
    ["a phone held sideways", 844, 390, "coarse", true],
    ["a narrow desktop window", 700, 900, "fine", true],
    ["a tablet", 1024, 768, "coarse", false],
    ["a desktop window", 1280, 800, "fine", false]
  ] as const)("on %s shows the bottom bar instead of the status bar: %s", async (_name, width, height, pointer, phone) => {
    screen(width, height, pointer);
    const { root, dispose } = await mount();
    expect(!!root.querySelector(".bottom-nav")).toBe(phone);
    expect(!!root.querySelector("footer.status")).toBe(!phone);
    dispose();
  });

  it("goes to Lists from the bottom bar and marks it current", async () => {
    screen(390, 844, "coarse");
    const { root, dispose } = await mount();
    const item = (label: string) => [...root.querySelectorAll<HTMLElement>(".bottom-nav > *")].find((el) => el.textContent?.includes(label))!;
    expect(item("Today").getAttribute("aria-current")).toBe("page");
    item("Lists").click();
    await vi.waitFor(() => expect(location.hash).toMatch(/^#\/tasks/));
    await vi.waitFor(() => expect(item("Lists").getAttribute("aria-current")).toBe("page"));
    expect(item("Today").getAttribute("aria-current")).toBeNull();
    dispose();
  });

  it("explains a failed sync under the top bar and lists Settings and the reason in More", async () => {
    screen(390, 844, "coarse");
    const { store, root, dispose } = await mount();
    store.error = "Unlock your keychain to sync";
    store.changed();
    await vi.waitFor(() => expect(root.querySelector(".sync-banner")?.textContent).toContain("Sync failed: Unlock your keychain to sync."));

    [...root.querySelectorAll<HTMLElement>(".bottom-nav button")].find((b) => b.textContent?.includes("More"))!.click();
    const sheet = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>("[role=dialog].more-sheet");
      expect(el).not.toBeNull();
      return el!;
    });
    expect([...sheet.querySelectorAll("a")].map((a) => a.textContent)).toContain("Settings");
    expect(sheet.textContent).toContain("Unlock your keychain to sync.");
    dispose();
  });

  it("opens a new tab and adds a widget from More, showing the new widget's pane", async () => {
    screen(390, 844, "coarse");
    const { root, dispose } = await mount();
    const more = () => [...root.querySelectorAll<HTMLElement>(".bottom-nav button")].find((b) => b.textContent?.includes("More"))!;
    const row = (label: string) => [...document.querySelectorAll<HTMLElement>(".more-sheet .more-row")].find((b) => b.textContent === label);
    const tabs = () => [...document.querySelectorAll(".more-tabs > ul:first-of-type .label")].map((l) => l.textContent);

    more().click();
    await vi.waitFor(() => expect(row("New tab")).toBeDefined());
    expect(tabs()).toEqual(["Today"]);
    row("New tab")!.click();
    more().click();
    await vi.waitFor(() => expect(tabs()).toEqual(["Today", "Today"]));

    row("Add widget…")!.click();
    await vi.waitFor(() => expect(row("Calendar")).toBeDefined());
    row("Calendar")!.click();
    await vi.waitFor(() => expect(root.querySelector(".pane-pick")?.textContent).toContain("Calendar"));
    dispose();
  });

  it("leaves the drawer's edit mode on Escape and gives focus back to Edit", async () => {
    screen(390, 844, "coarse");
    const { root, dispose } = await mount();
    root.querySelector<HTMLElement>('[aria-label="Open sidebar"]')!.click();
    const edit = [...root.querySelectorAll<HTMLButtonElement>(".side .head button")].find((b) => b.textContent === "Edit")!;
    edit.click();
    await vi.waitFor(() => expect(root.querySelector(".side .nav-edit")).not.toBeNull());
    expect(edit.textContent).toBe("Done");

    root.querySelector<HTMLElement>(".nav-handle")!.focus();
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(root.querySelector(".side .nav-edit")).toBeNull());
    expect(document.activeElement).toBe(edit);
    expect(edit.textContent).toBe("Edit");
    expect(root.querySelector(".app")!.classList.contains("drawer-open")).toBe(true);
    dispose();
  });
});
