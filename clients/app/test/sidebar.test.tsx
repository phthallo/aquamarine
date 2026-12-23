// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { createRoot, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { keptIcons, SidebarNav, sidebarWidth, type NavItem } from "../src/screens/sidebar";
import { screen } from "./screen_media";

const icon = () => null;
const items: NavItem[] = [
  { route: "today", label: "Today", icon },
  { route: "tasks", label: "Tasks", icon },
  { route: "inbox", label: "Inbox", icon, optional: true },
  { route: "focus", label: "Focus", icon, optional: true }
];

async function mount(sidebar: object = {}, editing = false, role = "owner", over: { items?: NavItem[]; route?: string; collapsed?: boolean } = {}) {
  const server = fakeServer({ preferences: { sidebar }, role });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <SidebarNav store={store} items={items} route="today" go={() => {}} openTab={() => {}} editing={editing} {...over} />, root);
  const links = () => [...root.querySelectorAll("nav a:not(.nav-add)")].map((a) => a.textContent);
  return { server, store, root, links, dispose };
}

describe("sidebar links", () => {
  it("leaves optional links out until they are shown, and saves that choice as a preference", async () => {
    const first = await mount();
    expect(first.links()).toEqual(["Today", "Tasks"]);
    first.dispose();

    const second = await mount({ shown: ["inbox"], hidden: ["tasks"] });
    expect(second.links()).toEqual(["Today", "Inbox"]);

    const inbox = [...second.root.querySelectorAll("nav a")].find((a) => a.textContent === "Inbox")!;
    inbox.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    await vi.waitFor(() => expect(document.querySelector("[role=menu]")).not.toBeNull());
    const hide = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === "Hide")!;
    hide.focus();
    hide.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    hide.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(second.links()).toEqual(["Today"]));

    second.root.querySelector("nav a")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    const item = (label: string) => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === label);
    await vi.waitFor(() => expect(item("Show hidden")).toBeDefined());
    item("Show hidden")!.focus();
    item("Show hidden")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(item("Focus")).toBeDefined());
    item("Focus")!.focus();
    item("Focus")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    item("Focus")?.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(second.links()).toEqual(["Today", "Focus"]));
    await second.store.flush();
    expect(second.server.me.account.preferences.sidebar).toEqual({ shown: ["focus"], hidden: ["tasks"] });
    second.dispose();
  });

  it("lists hidden links too while editing, shows one with its switch and moves one with the arrow keys", async () => {
    const { server, store, root, dispose } = await mount({ hidden: ["tasks"] }, true);
    const rows = () => [...root.querySelectorAll(".nav-edit")].map((r) => ({ label: r.querySelector("label")?.textContent, on: r.querySelector<HTMLInputElement>("input")!.checked }));
    expect(rows()).toEqual([
      { label: "Today", on: true },
      { label: "Tasks", on: false },
      { label: "Inbox", on: false },
      { label: "Focus", on: false }
    ]);

    root.querySelectorAll<HTMLInputElement>(".nav-edit input")[2].click();
    await vi.waitFor(() => expect(rows()[2]).toEqual({ label: "Inbox", on: true }));

    const handle = root.querySelector<HTMLButtonElement>('[aria-label="Move Today"]')!;
    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(rows().map((r) => r.label)).toEqual(["Tasks", "Today", "Inbox", "Focus"]));
    await store.flush();
    expect(server.me.account.preferences.sidebar).toEqual({ hidden: ["tasks"], shown: ["inbox"], order: ["tasks", "today", "inbox", "focus"] });
    dispose();
  });

  it("offers Add extensions under an Extensions heading to those who can install, and not while editing", async () => {
    const add = (root: Element) => root.querySelector<HTMLAnchorElement>('nav[aria-labelledby="side-extensions"] a.nav-add');
    const owner = await mount();
    expect(owner.root.querySelector("#side-extensions")?.textContent).toBe("Extensions");
    expect(add(owner.root)?.textContent).toBe("Add extensions");
    expect(add(owner.root)?.getAttribute("href")).toBe("#/settings/extensions");
    owner.dispose();

    for (const [role, editing] of [["member", false], ["owner", true]] as const) {
      const other = await mount({}, editing, role);
      expect(add(other.root)).toBeNull();
      expect(other.root.querySelector("#side-extensions")).toBeNull();
      other.dispose();
    }
  });
});

describe("icons that don't fit the column", () => {
  it("leave one place for More, and the current screen's icon always stays", () => {
    // [places, icons, the current one] and the icons that stay.
    const cases: [number, number, number, number[]][] = [
      [5, 5, 4, [0, 1, 2, 3, 4]],
      [4, 5, 1, [0, 1, 2]],
      [4, 5, 4, [0, 1, 4]],
      [4, 5, 3, [0, 1, 3]],
      [4, 5, -1, [0, 1, 2]],
      [0, 5, 3, [3]]
    ];
    for (const [slots, count, current, kept] of cases) expect(keptIcons(slots, count, current)).toEqual(kept);
  });
});

describe("the More button", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("shows and names what waits in it, and lists its screens as links", async () => {
    // A column with room for two of its three 44px icons.
    vi.stubGlobal("ResizeObserver", class { constructor(private measure: (entries: unknown[]) => void) {} observe() { this.measure([]); } disconnect() {} });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return this.tagName === "NAV" ? 132 : 44; });
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(88);
    const [waiting, setWaiting] = createSignal("2 need you");
    const { root, links, dispose } = await mount({}, false, "owner", { route: "tasks", collapsed: true, items: [{ ...items[0]!, waiting }, ...items.slice(1)] });
    expect(links()).toEqual(["Tasks"]);
    const button = root.querySelector<HTMLElement>("button.nav")!;
    expect(button.getAttribute("aria-label")).toBe("More, Today, 2 need you");
    expect(button.querySelector(".presence-dot")).not.toBeNull();

    button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(document.querySelector("[role=menu]")).not.toBeNull());
    expect([...document.querySelectorAll("[role=menuitem]")].map((i) => [i.textContent, i.getAttribute("href")]))
      .toEqual([["Today, 2 need you", "#/today"], ["Add extensions", "#/settings/extensions"]]);

    setWaiting("");
    expect(button.getAttribute("aria-label")).toBe("More");
    expect(button.querySelector(".presence-dot")).toBeNull();
    dispose();
  });
});

describe("sidebar width", () => {
  afterEach(() => { vi.unstubAllGlobals(); localStorage.removeItem("aquamarine.sidebar-collapsed"); });

  async function widthFor(sidebar: object, pointer: "fine" | "coarse") {
    screen(1180, 820, pointer);
    const server = fakeServer({ preferences: { sidebar } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    return createRoot((dispose) => { const w = sidebarWidth(store); return { w, dispose, server }; });
  }

  it("is wide enough on a touch screen for the Notes heading's 44px buttons, whatever width another device saved", async () => {
    for (const [sidebar, fine, coarse] of [[{}, 284, 312], [{ width: 250 }, 250, 312], [{ width: 340 }, 340, 340]] as const) {
      const a = await widthFor(sidebar, "fine");
      expect(a.w.width()).toBe(fine);
      a.dispose();
      const b = await widthFor(sidebar, "coarse");
      expect(b.w.width()).toBe(coarse);
      b.w.set(170, true);
      expect(b.w.width()).toBe(312);
      b.dispose();
    }
  });

  it("closes the Notes panel and keeps the 56px rail when dragged narrow, and opens it again at the narrowest panel", async () => {
    const a = await widthFor({}, "fine");
    a.w.set(150, false);
    expect([a.w.width(), a.w.collapsed()]).toEqual([56, true]);
    a.w.set(150, true);
    await vi.waitFor(() => expect([a.w.width(), a.w.collapsed()]).toEqual([56, true]));
    a.w.set(160, true);
    await vi.waitFor(() => expect([a.w.width(), a.w.collapsed()]).toEqual([236, false]));
    a.dispose();
  });

  it("keeps collapsed on this device for the drag and the toggle alike, and opens again at the width the member saved", async () => {
    const a = await widthFor({ width: 300 }, "fine");
    a.w.set(150, true);
    a.dispose();
    // Another device's copy of the preference says nothing about collapsing.
    const b = await widthFor({ width: 300 }, "fine");
    expect([b.w.width(), b.w.collapsed()]).toEqual([56, true]);
    b.w.toggle();
    expect([b.w.width(), b.w.collapsed()]).toEqual([300, false]);
    b.w.toggle();
    b.dispose();
    const c = await widthFor({ width: 300 }, "fine");
    expect(c.w.collapsed()).toBe(true);
    c.dispose();
    for (const { server } of [a, b, c]) {
      const sent = server.state.requests.filter((r: { path: string; method: string }) => r.path === "/me" && r.method === "PATCH");
      expect(sent.filter((r: { body: { preferences?: { sidebar?: object } } }) => r.body.preferences?.sidebar && "collapsed" in r.body.preferences.sidebar)).toEqual([]);
    }
  });
});
