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

function mount(saved: Record<string, string> = {}) {
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", ...saved }), { fetch: fakeServer().fetch });
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <SidebarNav store={store} items={items} route="today" badge={() => 0} go={() => {}} openTab={() => {}} />, root);
  const links = () => [...root.querySelectorAll("nav a")].map((a) => a.textContent);
  return { store, root, links, dispose };
}

describe("sidebar links", () => {
  it("leaves optional links out until they are shown, and keeps that choice on the device", async () => {
    const first = mount();
    expect(first.links()).toEqual(["Today", "Tasks"]);
    first.dispose();

    const second = mount({ sidebar_shown: JSON.stringify(["inbox"]), sidebar_hidden: JSON.stringify(["tasks"]) });
    expect(second.links()).toEqual(["Today", "Inbox"]);

    const inbox = [...second.root.querySelectorAll("nav a")].find((a) => a.textContent === "Inbox")!;
    inbox.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    await vi.waitFor(() => expect(document.querySelector("[role=menu]")).not.toBeNull());
    const hide = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === "Hide")!;
    hide.focus();
    hide.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    hide.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(second.links()).toEqual(["Today"]));
    expect(second.store.read("sidebar_shown")).toBeNull();
    expect(second.store.read("sidebar_hidden")).toBe(JSON.stringify(["tasks"]));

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
    expect(second.store.read("sidebar_shown")).toBe(JSON.stringify(["focus"]));
    second.dispose();
  });
});
