// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { SidebarNav, type NavItem } from "../src/screens/sidebar";

const icon = () => null;
const items: NavItem[] = [
  { route: "today", label: "Today", icon },
  { route: "tasks", label: "Tasks", icon },
  { route: "inbox", label: "Inbox", icon, optional: true },
  { route: "focus", label: "Focus", icon, optional: true }
];

async function mount(sidebar: object = {}, editing = false) {
  const server = fakeServer({ preferences: { sidebar } });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <SidebarNav store={store} items={items} route="today" go={() => {}} openTab={() => {}} editing={editing} />, root);
  const links = () => [...root.querySelectorAll("nav a")].map((a) => a.textContent);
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
});
