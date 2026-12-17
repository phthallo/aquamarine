// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { render } from "solid-js/web";
import { fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { Shell } from "../src/screens/shell";
import { screen } from "./screen_media";
import { preload } from "./preload";
import { createSource } from "../src/editor/source";
import { saveEink } from "../src/eink";

beforeAll(() => preload("screens/today", "screens/pages"));

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); localStorage.removeItem("aquamarine.sidebar-collapsed"); });

async function mount(sidebar: object = {}, { collapsed = false, layout }: { collapsed?: boolean; layout?: object } = {}) {
  screen(1440, 900, "fine");
  if (collapsed) localStorage.setItem("aquamarine.sidebar-collapsed", "1");
  const server = fakeServer({ preferences: { sidebar, ...(layout && { layout }) } });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  location.hash = "#/today";
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Shell store={store} />, root);
  const side = await vi.waitFor(() => root.querySelector<HTMLElement>(".app .side") ?? Promise.reject(new Error("no sidebar")));
  // The preferences the app sent to the server.
  const sent = () => server.state.requests.filter((r) => r.method === "PATCH" && r.path === "/me").map((r) => r.body.preferences ?? {});
  return { root, side, dispose, sent };
}

const labels = (el: Element | null) => [...(el?.querySelectorAll("button, a") ?? [])].map((b) => b.getAttribute("aria-label") || b.getAttribute("title") || b.textContent);

describe("the desktop sidebar", () => {
  it("shows the screens as a column of icons with tooltips, and the workspace, search and Notes in the panel beside it, the column first in Tab order", async () => {
    const { side, dispose } = await mount();
    const [top, bottom] = side.querySelectorAll(".side-rail > .rail-end");
    expect(labels(top)).toEqual(["Switch workspace: Personal"]);
    expect(labels(bottom)).toEqual(["Notifications"]);
    const links = [...side.querySelectorAll<HTMLAnchorElement>(".rail-nav nav a")];
    expect(links.map((a) => a.title)).toEqual(expect.arrayContaining(["Today", "Calendar", "Lists"]));
    expect(links.every((a) => a.title)).toBe(true);
    expect(links.find((a) => a.title === "Today")!.getAttribute("aria-current")).toBe("page");

    const panel = side.querySelector(".side-panel")!;
    expect(labels(panel.querySelector(".panel-head"))).toEqual(["Switch workspace: Personal", "Search and commands"]);
    expect(labels(panel.querySelector(".note-actions"))).toEqual(["New note", "More new items", "New folder"]);
    expect(panel.querySelector("nav")).toBeNull();
    expect(bottom.compareDocumentPosition(panel.querySelector(".note-actions button")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    dispose();
  });

  it("opens today's note from the New note menu by keyboard", async () => {
    const { side, dispose } = await mount();
    const trigger = side.querySelector<HTMLElement>(".note-actions button[aria-label='More new items']")!;
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    const items = await vi.waitFor(() => {
      const found = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")];
      return found.length ? found : Promise.reject(new Error("no menu"));
    });
    expect(items.map((m) => m.textContent?.trim())).toEqual(["Note", "Daily note", "Canvas", "Section"]);
    const daily = items[1];
    daily.focus();
    fireEvent.keyDown(daily, { key: "Enter" });
    await vi.waitFor(() => expect(location.hash).toMatch(/^#\/page\//));
    dispose();
  });

  it("on an e-ink display closes the Notes panel on the Notes screen and shows the Notes link in the column, without saving either", async () => {
    saveEink(true);
    try {
      const { root, side, dispose, sent } = await mount();
      const notesLink = () => [...side.querySelectorAll<HTMLAnchorElement>(".rail-nav nav a")].find((a) => a.title === "Notes");
      expect(side.querySelector(".side-panel")).not.toBeNull();
      expect(notesLink()).toBeDefined();
      location.hash = "#/pages";
      await vi.waitFor(() => expect(side.querySelector(".side-panel")).toBeNull());
      expect(root.querySelector<HTMLElement>(".app")!.style.getPropertyValue("--sidebar")).toBe("56px");
      expect(notesLink()!.getAttribute("aria-current")).toBe("page");
      expect(root.querySelector(".sidebar-toggle")).toBeNull();
      location.hash = "#/today";
      await vi.waitFor(() => expect(side.querySelector(".side-panel")).not.toBeNull());
      expect(root.querySelectorAll(".sidebar-toggle")).toHaveLength(1);
      expect(root.querySelector<HTMLElement>(".app")!.style.getPropertyValue("--sidebar")).not.toBe("56px");
      expect(sent().filter((body) => "sidebar" in body)).toEqual([]);
      dispose();
    } finally {
      saveEink(false);
    }
  });

  it("keeps the column, with search moved into it, and drops the Notes panel when the sidebar was collapsed on this device", async () => {
    const { root, side, dispose } = await mount({}, { collapsed: true });
    expect(side.querySelector(".side-panel")).toBeNull();
    expect(labels(side.querySelector(".side-rail > .rail-end"))).toEqual(["Switch workspace: Personal", "Search and commands"]);
    expect(side.querySelectorAll(".rail-nav nav a").length).toBeGreaterThan(0);
    expect(root.querySelector<HTMLElement>(".app")!.style.getPropertyValue("--sidebar")).toBe("56px");
    dispose();
  });

  it("collapses and expands from the button at the start of the tab strip, which keeps focus and says whether the panel is open", async () => {
    const { side, root, dispose } = await mount();
    const button = root.querySelector<HTMLButtonElement>(".workspace .tabs .sidebar-toggle")!;
    expect(button.nextElementSibling?.getAttribute("role")).toBe("tablist");
    expect(root.querySelectorAll(".sidebar-toggle")).toHaveLength(1);
    expect([button.getAttribute("aria-label"), button.getAttribute("aria-expanded")]).toEqual(["Collapse sidebar", "true"]);
    button.focus();
    fireEvent.click(button);
    await vi.waitFor(() => expect(side.querySelector(".side-panel")).toBeNull());
    expect([button.getAttribute("aria-label"), button.getAttribute("aria-expanded")]).toEqual(["Expand sidebar", "false"]);
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    await vi.waitFor(() => expect(side.querySelector(".side-panel")).not.toBeNull());
    expect(button.getAttribute("aria-expanded")).toBe("true");
    dispose();
  });

  it("puts the button above the bell when a widget pane, not the tab strip, is at the left edge", async () => {
    const layout = { tabs: [{ route: "today" }], active: 0, root: { type: "split", dir: "row", children: [{ type: "leaf", widgets: [{ kind: "recent" }] }, { type: "main" }], sizes: [1, 2] } };
    const { side, root, dispose } = await mount({}, { layout });
    const bottom = side.querySelectorAll(".side-rail > .rail-end")[1];
    expect(labels(bottom)).toEqual(["Collapse sidebar", "Notifications"]);
    expect(root.querySelector(".workspace .tabs .sidebar-toggle")).toBeNull();
    dispose();
  });

  it("toggles on Ctrl+\\ with focus in the source editor, and leaves Shift+Ctrl+\\ to the editor's matching bracket", async () => {
    const { side, root, dispose } = await mount();
    const host = document.createElement("div");
    root.querySelector(".main")!.append(host);
    const view = createSource(host, "(a)", { placeholder: "", onChange: () => {} });
    view.focus();
    const press = (shiftKey: boolean) => view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: shiftKey ? "|" : "\\", code: "Backslash", keyCode: 220, ctrlKey: true, shiftKey, bubbles: true, cancelable: true }));
    press(false);
    await vi.waitFor(() => expect(side.querySelector(".side-panel")).toBeNull());
    press(true);
    expect(view.state.selection.main.head).toBe(3);
    expect(side.querySelector(".side-panel")).toBeNull();
    press(false);
    await vi.waitFor(() => expect(side.querySelector(".side-panel")).not.toBeNull());
    view.destroy();
    dispose();
  });
});
