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
import { EditorView } from "@codemirror/view";

beforeAll(() => preload("screens/today", "screens/pages", "screens/pane_widgets"));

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

const linkName = (a: Element) => a.querySelector(".label")?.textContent;
const labels = (el: Element | null) => [...(el?.querySelectorAll("button, a") ?? [])].map((b) => b.getAttribute("aria-label") || b.getAttribute("title") || b.textContent);

describe("the desktop sidebar", () => {
  it("shows the screens as a column of icons with tooltips and Notes in the panel beside it, the column first in Tab order, under a header row with the workspace and search, over a status bar with sync and Settings", async () => {
    const { root, side, dispose } = await mount();
    const head = root.querySelector(".app > .app-head")!;
    expect(head.compareDocumentPosition(side) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(labels(head.querySelector("nav[aria-label=Path]"))).toEqual(["Switch workspace: Personal"]);
    expect(head.querySelector('.sync, [aria-label="Settings"]')).toBeNull();
    expect(head.querySelector(".head-search input")!.getAttribute("aria-label")).toBe("Search or run a command");
    const status = root.querySelector(".app > footer.status")!;
    expect(side.compareDocumentPosition(status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(status.querySelector(".sync")!.textContent).toMatch(/^Sync/);
    expect(labels(status).at(-1)).toBe("Settings");
    expect(labels(head).slice(-2)).toEqual(["Widgets", "Notifications"]);
    const below = [side, root.querySelector(".workspace"), status].flatMap(labels);
    expect(below).not.toContain("Widgets");
    expect(below).not.toContain("Notifications");
    const nav = side.querySelector(".rail-nav")!;
    const links = [...nav.querySelectorAll<HTMLAnchorElement>("nav a")];
    expect(links.map(linkName)).toEqual(expect.arrayContaining(["Today", "Calendar", "Lists"]));
    const today = links.find((a) => linkName(a) === "Today")!;
    expect(today.getAttribute("aria-current")).toBe("page");
    // The name shows in a tooltip, not a second, native one from a title.
    expect(links.filter((a) => a.title)).toEqual([]);
    const hover = new Event("pointerenter");
    Object.defineProperty(hover, "pointerType", { value: "mouse" });
    today.dispatchEvent(hover);
    await vi.waitFor(() => expect(document.querySelector(".tip")?.textContent).toBe("Today"));
    today.dispatchEvent(new Event("pointerdown"));

    const panel = side.querySelector(".side-panel")!;
    expect(panel.firstElementChild!.classList.contains("note-actions")).toBe(true);
    expect(labels(panel.querySelector(".note-actions"))).toEqual(["New note", "More new items", "New folder"]);
    expect(panel.querySelector("nav")).toBeNull();
    expect(nav.compareDocumentPosition(panel.querySelector(".note-actions button")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    dispose();
  });

  it("writes an open note's path in the header as the workspace folder names it, and a folder in it opens the Notes panel at that folder", async () => {
    const pages = [
      { id: "s1", title: "Areas", kind: "section", parent_id: null },
      { id: "f1", title: "Work", kind: "folder", parent_id: "s1" },
      { id: "f2", title: "Clients", kind: "folder", parent_id: "f1" },
      { id: "n1", title: "Q1: plan", kind: "page", parent_id: "f2", body: "" }
    ];
    screen(1440, 900, "fine");
    localStorage.setItem("aquamarine.sidebar-collapsed", "1");
    localStorage.removeItem("aquamarine.page-tree.open");
    const server = fakeServer({ pages });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    location.hash = "#/page/n1";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    const path = () => [...root.querySelectorAll(".app-head nav[aria-label=Path] button")].map((b) => b.textContent);
    await vi.waitFor(() => expect(path()).toEqual(["Personal", "Work", "Clients", "Q1- plan.md"]));
    expect(root.querySelector(".app-head [aria-current=page]")!.textContent).toBe("Q1- plan.md");

    [...root.querySelectorAll<HTMLElement>(".app-head nav[aria-label=Path] button")].find((b) => b.textContent === "Clients")!.click();
    const row = await vi.waitFor(() => root.querySelector<HTMLElement>('.side-panel .tree-row.folder[data-page-id="f2"]') ?? Promise.reject(new Error("folder not shown")));
    await vi.waitFor(() => expect(document.activeElement).toBe(row));

    location.hash = "#/today";
    await vi.waitFor(() => expect(path()).toEqual(["Personal"]));
    dispose();
  });

  describe("New note and New folder in the Notes panel", () => {
    const pages = [
      { id: "f1", title: "Work", kind: "folder", parent_id: null },
      { id: "n1", title: "Plan", kind: "page", parent_id: "f1", body: "" },
      { id: "n0", title: "Loose", kind: "page", parent_id: null, body: "" }
    ];
    async function open(hash: string, focus: string | null) {
      screen(1440, 900, "fine");
      localStorage.removeItem("aquamarine.page-tree.open");
      // The fake server adds new pages to the array it was given.
      const server = fakeServer({ pages: pages.map((p) => ({ ...p })) });
      const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
      await store.refresh();
      location.hash = hash;
      const root = document.createElement("div");
      document.body.append(root);
      const dispose = render(() => <Shell store={store} />, root);
      const actions = await vi.waitFor(() => root.querySelector<HTMLElement>(".side-panel .note-actions") ?? Promise.reject(new Error("no note actions")));
      if (focus) (await vi.waitFor(() => root.querySelector<HTMLElement>(`.side-panel .tree-row[data-page-id="${focus}"]`) ?? Promise.reject(new Error("no row")))).focus();
      const press = (label: string) => {
        const button = [...actions.querySelectorAll<HTMLElement>("button")].find((b) => (b.getAttribute("aria-label") || b.textContent) === label)!;
        button.focus();
        button.click();
      };
      return { root, store, dispose, press };
    }
    // The note open, the row focused in the tree, and where the new item goes.
    const CASES: [string, string, string | null, string | null][] = [
      ["a note in a folder open", "#/page/n1", null, "f1"],
      ["a folder focused in the tree, with a top-level note open", "#/page/n0", "f1", "f1"],
      ["nothing open or focused", "#/today", null, null]
    ];

    it.each(CASES)("puts a new note in its place with %s", async (_name, hash, focus, parent) => {
      const { root, store, dispose, press } = await open(hash, focus);
      press("New note");
      await vi.waitFor(() => expect(location.hash).toBe("#/page/new"));
      const mode = await vi.waitFor(() => root.querySelector<HTMLButtonElement>(".main .mode button[aria-label=Source]") ?? Promise.reject(new Error("no mode buttons")));
      mode.click();
      const editor = await vi.waitFor(() => root.querySelector(".main .source-host .cm-editor") ?? Promise.reject(new Error("no editor")), { timeout: 10000 });
      const view = EditorView.findFromDOM(editor as HTMLElement)!;
      view.dispatch({ changes: { from: 0, insert: "Fresh note" } });
      const made = await vi.waitFor(() => store.pageList.find((p) => p.body === "Fresh note") ?? Promise.reject(new Error("not saved")), { timeout: 3000 });
      expect(made.parent_id ?? null).toBe(parent);
      if (parent) expect(root.querySelector(`.side-panel .tree-row.folder[data-page-id="${parent}"]`)!.getAttribute("aria-expanded")).toBe("true");
      dispose();
    });

    it("puts focus in the new note's title, again when a new note is already open", async () => {
      const { root, dispose, press } = await open("#/page/n1", null);
      const title = () => root.querySelector<HTMLTextAreaElement>(".main .title-input");
      const focused = () => vi.waitFor(() => { expect(title()?.placeholder).toBe("Untitled"); expect(title()!.value).toBe(""); expect(document.activeElement).toBe(title()); });
      press("New note");
      await focused();
      const first = title();
      press("New note");
      await vi.waitFor(() => expect(title()).not.toBe(first));
      await focused();
      dispose();
    });

    it.each(CASES)("puts a new folder in its place with %s, open and named for typing", async (_name, hash, focus, parent) => {
      const { root, store, dispose, press } = await open(hash, focus);
      press("New folder");
      const made = await vi.waitFor(() => [...store.pages.values()].find((p) => p.kind === "folder" && p.id !== "f1") ?? Promise.reject(new Error("no folder")));
      expect(made.parent_id ?? null).toBe(parent);
      const field = await vi.waitFor(() => root.querySelector<HTMLInputElement>(".side-panel .tree input") ?? Promise.reject(new Error("no name field")));
      await vi.waitFor(() => expect(document.activeElement).toBe(field));
      if (parent) expect(root.querySelector(`.side-panel .tree-row.folder[data-page-id="${parent}"]`)!.getAttribute("aria-expanded")).toBe("true");
      dispose();
    });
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
      const notesLink = () => [...side.querySelectorAll<HTMLAnchorElement>(".rail-nav nav a")].find((a) => linkName(a) === "Notes");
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

  it("keeps the column and drops the Notes panel when the sidebar was collapsed on this device, search staying in the header", async () => {
    const { root, side, dispose } = await mount({}, { collapsed: true });
    expect(side.querySelector(".side-panel")).toBeNull();
    expect(root.querySelector(".app-head .head-search input")).not.toBeNull();
    expect(side.querySelectorAll(".rail-nav nav a").length).toBeGreaterThan(0);
    expect(root.querySelector<HTMLElement>(".app")!.style.getPropertyValue("--sidebar")).toBe("56px");
    dispose();
  });

  it("collapses and expands from the button at the start of the tab strip, which keeps focus and says whether the panel is open", async () => {
    const { side, root, dispose } = await mount();
    const button = root.querySelector<HTMLButtonElement>(".workspace .tabs .sidebar-toggle")!;
    expect(button.closest(".tabs")!.querySelector("button")).toBe(button);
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

  it("puts the button in the icon column when a widget pane, not the tab strip, is at the left edge", async () => {
    const layout = { tabs: [{ route: "today" }], active: 0, root: { type: "split", dir: "row", children: [{ type: "leaf", widgets: [{ kind: "recent" }] }, { type: "main" }], sizes: [1, 2] } };
    const { side, root, dispose } = await mount({}, { layout });
    await vi.waitFor(() => expect(labels(side.querySelector(".side-rail > .rail-end"))).toEqual(["Back", "Forward", "Collapse sidebar"]));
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
