// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { PageTree, moveDestinations } from "../src/screens/page_tree";
import { NoteStatus } from "../src/screens/pages";
import { HOLD_MS } from "../src/ui/press";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const nav = { page() {}, newPage() {} };
const pages = [
  { id: "f1", title: "Work", kind: "folder", body: "", tags: [], updated_at: "2026-11-01T00:00:00Z" },
  { id: "f2", title: "Home", kind: "folder", body: "", tags: [], updated_at: "2026-11-01T00:00:00Z" }
];

async function setup() {
  const server = fakeServer({ pages });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const mount = () => {
    const root = document.createElement("div");
    document.body.append(root);
    render(() => <PageTree store={store} nav={nav} />, root);
    const row = (title: string) => [...root.querySelectorAll<HTMLElement>(".tree-row.folder")].find((r) => r.textContent?.includes(title))!;
    return { root, row };
  };
  return { store, mount };
}

describe("page tree", () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.replaceChildren();
  });

  it("is one Tab stop, with arrow keys moving between rows and opening a folder", async () => {
    const server = fakeServer({ pages: [...pages, { id: "n1", title: "Plan", kind: "note", parent_id: "f1", body: "", tags: [], updated_at: "2026-11-01T00:00:00Z" }, { id: "n2", title: "Ideas", kind: "note", body: "", tags: [], updated_at: "2026-11-01T00:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const root = document.createElement("div");
    document.body.append(root);
    render(() => <PageTree store={store} nav={nav} />, root);
    const stops = () => [...root.querySelectorAll<HTMLElement>("a[href], button, [tabindex]")].filter((el) => el.tabIndex >= 0);
    const key = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    const rows = () => [...root.querySelectorAll<HTMLElement>("[data-menu-trigger]")];
    expect(stops()).toEqual([rows()[0]]);

    rows()[0]!.focus();
    key("End");
    expect(document.activeElement).toBe(rows().at(-1));
    key("Home");
    expect(document.activeElement).toBe(rows()[0]);
    const work = rows().find((r) => r.textContent?.includes("Work"))!;
    for (let i = 0; i < rows().length && document.activeElement !== work; i++) key("ArrowDown");
    expect(document.activeElement).toBe(work);
    key("ArrowRight");
    expect(work.getAttribute("aria-expanded")).toBe("true");
    await Promise.resolve();
    key("ArrowDown");
    const plan = document.activeElement!;
    expect(plan.textContent).toContain("Plan");
    expect(stops()).toEqual([plan]);
    // A screen reader hears a tree, with Plan one level inside Work.
    expect(root.querySelector(".page-tree")!.getAttribute("role")).toBe("tree");
    expect([work.getAttribute("role"), work.getAttribute("aria-level"), plan.getAttribute("role"), plan.getAttribute("aria-level")]).toEqual(["treeitem", "1", "treeitem", "2"]);
    key("ArrowLeft");
    expect(document.activeElement).toBe(work);
    expect(work.getAttribute("aria-expanded")).toBe("true");
    key("ArrowRight");
    expect(document.activeElement).toBe(plan);
    key("ArrowUp");
    key("ArrowLeft");
    expect(work.getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps the folders opened in each of two trees across a reload", async () => {
    const { mount } = await setup();
    const sidebar = mount();
    const screen = mount();
    sidebar.row("Work").click();
    screen.row("Home").click();

    const reloaded = mount();
    expect(reloaded.row("Work").getAttribute("aria-expanded")).toBe("true");
    expect(reloaded.row("Home").getAttribute("aria-expanded")).toBe("true");
  });

  it("deletes a folder with Undo, which brings it back with its notes inside", async () => {
    const server = fakeServer({ pages: [...pages, { id: "n1", title: "Plan", kind: "note", parent_id: "f1", body: "", tags: [], updated_at: "2026-11-01T00:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const root = document.createElement("div");
    document.body.append(root);
    render(() => <PageTree store={store} nav={nav} />, root);
    const work = [...root.querySelectorAll<HTMLElement>(".tree-row.folder")].find((r) => r.textContent?.includes("Work"))!;
    work.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    const item = () => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === "Delete");
    await vi.waitFor(() => expect(item()).toBeDefined());
    item()!.focus();
    item()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    item()?.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toContain("Deleted Work"));
    await store.flush();
    const onServer = (id: string) => server.state.pages.find((p: { id: string }) => p.id === id);
    expect(onServer("f1").archived_at).not.toBeNull();
    expect(onServer("n1").parent_id).toBeNull();

    document.querySelector<HTMLButtonElement>("#note button")!.click();
    await vi.waitFor(() => expect(store.pages.get("n1")?.parent_id).toBe("f1"));
    await store.flush();
    expect(onServer("f1").archived_at).toBeNull();
    expect(onServer("n1").parent_id).toBe("f1");
    store.stop();
  });

  it("lists a canvas as a note that opens, not a folder, and offers it nowhere as a place to move notes", async () => {
    const server = fakeServer({ pages: [...pages, { id: "c1", title: "Board", kind: "canvas", body: "", tags: [], updated_at: "2026-11-01T00:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const root = document.createElement("div");
    document.body.append(root);
    render(() => <PageTree store={store} nav={nav} />, root);
    const board = [...root.querySelectorAll<HTMLElement>(".tree-row")].find((r) => r.textContent?.includes("Board"))!;
    expect(board.classList.contains("note")).toBe(true);
    expect(board.getAttribute("href")).toBe("#/page/c1");
    expect(moveDestinations(store, null).map((d) => d.label)).toEqual(["Top level", "Home", "Work"]);
    store.stop();
  });

  it("shows every note as a link in tree order, and a note created later as well", async () => {
    const note = (id: string, title: string, parent_id: string | null = null) => ({ id, title, kind: "page", parent_id, body: "", tags: [], updated_at: "2026-11-01T00:00:00Z" });
    const server = fakeServer({ pages: [...pages, note("n2", "Beta"), note("n1", "Alpha"), note("n3", "Inside", "f1")] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const root = document.createElement("div");
    document.body.append(root);
    render(() => <PageTree store={store} nav={nav} />, root);
    [...root.querySelectorAll<HTMLElement>(".tree-row.folder")].find((r) => r.textContent?.includes("Work"))!.click();
    const links = () => [...root.querySelectorAll<HTMLAnchorElement>("a.tree-row.note")].map((a) => a.getAttribute("href"));
    expect(links()).toEqual(["#/page/n3", "#/page/n1", "#/page/n2"]);

    const made = store.createPage("Gamma", "", null);
    await vi.waitFor(() => expect(links()).toContain(`#/page/${store.serverId(made.id)}`));
    store.stop();
  });

  describe("row menu", () => {
    async function mountNotes() {
      const note = (id: string, title: string) => ({ id, title, kind: "page", parent_id: null, body: "", tags: [], updated_at: "2026-11-01T00:00:00Z" });
      const server = fakeServer({ pages: [note("n1", "Alpha"), note("n2", "Beta")] });
      const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
      await store.refresh();
      const root = document.createElement("div");
      document.body.append(root);
      render(() => <PageTree store={store} nav={nav} />, root);
      const beta = root.querySelector<HTMLElement>('[href="#/page/n2"]')!;
      const item = (label: string) => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent?.startsWith(label));
      return { store, root, beta, item };
    }
    const keydown = (el: Element, init: KeyboardEventInit) => el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
    const touch = (type: string) => Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }), { pointerType: "touch" });
    // A finger holds `row`, once the touch layer that a first touch loads is in.
    async function hold(row: HTMLElement) {
      row.dispatchEvent(touch("pointerdown"));
      window.dispatchEvent(touch("pointercancel"));
      await import("../src/ui/press");
      await Promise.resolve();
      row.dispatchEvent(touch("pointerdown"));
    }
    // The click a lift after a hold brings is dropped for HOLD_MS; waiting
    // that out keeps it from taking a later test's click.
    const lift = () => { window.dispatchEvent(touch("pointerup")); return wait(HOLD_MS); };

    it.each([
      ["right-click", (row: HTMLElement) => row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }))],
      ["the ⋯ button", (row: HTMLElement) => row.querySelector<HTMLButtonElement>(".tree-menu")!.click()],
      ["Shift+F10", (row: HTMLElement) => { row.focus(); keydown(row, { key: "F10", shiftKey: true }); }],
      ["the ContextMenu key", (row: HTMLElement) => { row.focus(); keydown(row, { key: "ContextMenu" }); }],
      ["a finger's hold and lift", async (row: HTMLElement) => { await hold(row); await wait(HOLD_MS + 20); await lift(); }]
    ])("opens for the row it was asked on with %s", async (_, open) => {
      const { store, beta, item } = await mountNotes();
      await open(beta);
      await vi.waitFor(() => expect(item("Rename")).toBeDefined(), { timeout: 2000 });
      item("Rename")!.focus();
      keydown(item("Rename")!, { key: "Enter" });
      item("Rename")?.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true, cancelable: true }));
      await vi.waitFor(() => expect(beta.querySelector("input.rename")).not.toBeNull());
      store.stop();
    });

    it("waits for the finger to lift, however long it holds, and then opens once", async () => {
      const { store, beta } = await mountNotes();
      await hold(beta);
      await wait(1000);
      expect(document.querySelectorAll("[role=menu]")).toHaveLength(0);
      await lift();
      expect(document.querySelectorAll("[role=menu]")).toHaveLength(1);
      store.stop();
    });

    it("gives focus back to its row when it closes", async () => {
      const { store, beta, item } = await mountNotes();
      beta.focus();
      keydown(beta, { key: "F10", shiftKey: true });
      await vi.waitFor(() => expect(document.activeElement?.closest("[role=menu]")).not.toBeNull());
      keydown(document.activeElement!, { key: "Escape" });
      await vi.waitFor(() => expect(document.activeElement).toBe(beta));
      store.stop();
    });
  });

  it("shows a note's edited time in the Notes list as the note header shows it", async () => {
    const edited = new Date(Date.now() - 7 * 3600_000).toISOString();
    const server = fakeServer({ pages: [...pages, { id: "n1", title: "Plan", kind: "page", body: "", tags: [], updated_at: edited }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const root = document.createElement("div");
    document.body.append(root);
    render(() => <><PageTree store={store} nav={nav} detail /><NoteStatus edited={edited} state="" /></>, root);
    const listed = root.querySelector(".tree-row.note .when")!.textContent;
    const header = root.querySelector(".note-status [aria-hidden=true]")!.textContent;
    expect(listed).toBe("7h ago");
    expect(listed).toBe(header);
    store.stop();
  });

  it("stops a rename at the server's 200-character title limit", async () => {
    const { mount } = await setup();
    const tree = mount();
    tree.row("Work").dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true }));
    const input = tree.root.querySelector<HTMLInputElement>("input.rename")!;
    expect(input.maxLength).toBe(200);
  });

  it("never renames on a double click: a folder opens or closes once, and a note opens in a new tab", async () => {
    const server = fakeServer({ pages: [...pages, { id: "n1", title: "Plan", kind: "page", parent_id: null, body: "", tags: [], updated_at: "2026-11-01T00:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const openTab = vi.fn();
    const root = document.createElement("div");
    document.body.append(root);
    render(() => <PageTree store={store} nav={{ ...nav, openTab }} />, root);
    const work = [...root.querySelectorAll<HTMLElement>(".tree-row.folder")].find((r) => r.textContent?.includes("Work"))!;
    for (const detail of [1, 2]) work.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
    work.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 }));
    expect(work.getAttribute("aria-expanded")).toBe("true");

    root.querySelector('[href="#/page/n1"]')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, detail: 2 }));
    expect(openTab).toHaveBeenCalledWith("page/n1");
    expect(root.querySelector("input.rename")).toBeNull();
    store.stop();
  });

  it("lists starred notes above the tree with the same row menu, and stars a note from its row", async () => {
    const note = (id: string, title: string, favorite: boolean) => ({ id, title, kind: "page", parent_id: null, body: "", tags: [], favorite, updated_at: "2026-11-01T00:00:00Z" });
    const server = fakeServer({ pages: [note("n1", "Alpha", true), note("n2", "Beta", false)] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const root = document.createElement("div");
    document.body.append(root);
    render(() => <PageTree store={store} nav={nav} favorites />, root);
    const starred = () => [...root.querySelectorAll<HTMLAnchorElement>('[role=group] a.tree-row')].map((a) => a.getAttribute("href"));
    expect(starred()).toEqual(["#/page/n1"]);

    root.querySelector('[role=group] [href="#/page/n1"]')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    const item = (label: string) => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent?.startsWith(label));
    await vi.waitFor(() => expect(item("Unstar")).toBeDefined(), { timeout: 2000 });
    const top = document.querySelector("[role=menu]")!;
    expect([...top.querySelectorAll(":scope > [role=menuitem], :scope > [role=group] > [role=menuitem]")].map((m) => m.textContent)).toEqual(["Select", "Open", "Rename", "Unstar", "More", "Archive"]);
    // The note is listed twice; renaming opens one field, in the starred row.
    item("Rename")!.focus();
    item("Rename")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    item("Rename")?.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(root.querySelectorAll("input.rename")).toHaveLength(1));
    expect(root.querySelector("input.rename")!.closest("[role=group]")).not.toBeNull();
    root.querySelector<HTMLInputElement>("input.rename")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    root.querySelector<HTMLButtonElement>('.page-tree > [href="#/page/n2"] .tree-star')!.click();
    await vi.waitFor(() => expect(starred()).toEqual(["#/page/n1", "#/page/n2"]));
    store.stop();
  });

  it("keeps a new folder's name field open with what was typed when the server answers its create", async () => {
    const server = fakeServer({ pages });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    let tree: { create(kind: "folder" | "section"): void } | undefined;
    const root = document.createElement("div");
    document.body.append(root);
    render(() => <PageTree store={store} nav={nav} register={(handle) => { tree = handle; }} />, root);
    let release = () => {};
    server.state.hold = new Promise<void>((r) => { release = r; });
    tree!.create("folder");
    const field = () => root.querySelector<HTMLInputElement>("input.rename");
    await vi.waitFor(() => expect(field()).not.toBeNull());
    field()!.value = "Tr";
    field()!.dispatchEvent(new InputEvent("input", { bubbles: true }));

    server.state.hold = null;
    release();
    await store.flush();
    await vi.waitFor(() => expect(document.activeElement).toBe(field()));
    expect(field()!.value).toBe("Tr");
    field()!.value = "Trips";
    field()!.dispatchEvent(new InputEvent("input", { bubbles: true }));
    field()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await store.flush();

    expect(server.state.requests.filter((r: { path: string }) => r.path.includes("local-"))).toEqual([]);
    expect(server.state.pages.filter((p: { kind?: string }) => p.kind === "folder").map((p: { title: string }) => p.title).sort()).toEqual(["Home", "Trips", "Work"]);
    store.stop();
  });

  it("offers Watch page in a listed web clip's row menu, which loads the clip's body", async () => {
    const clip = { id: "c1", title: "Tents", kind: "page", parent_id: null, body: "---\nsource: \"https://www.example.com/tents\"\n---\nText\n", tags: [], updated_at: "2026-11-01T00:00:00Z" };
    const server = fakeServer({ pages: [clip] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const root = document.createElement("div");
    document.body.append(root);
    render(() => <PageTree store={store} nav={nav} />, root);
    const item = (label: string) => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === label);
    expect(store.pages.get("c1")!.body).toBeUndefined();
    root.querySelector('.page-tree > [href="#/page/c1"]')!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    await vi.waitFor(() => expect(item("Watch page")).toBeDefined());
    item("Watch page")!.focus();
    item("Watch page")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    item("Watch page")?.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(server.state.webWatches.map((w: { url: string }) => w.url)).toEqual(["https://www.example.com/tents"]));
    store.stop();
  });
});
