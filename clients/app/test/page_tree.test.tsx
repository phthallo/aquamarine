// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, onTestFinished, vi } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { PageTree, moveDestinations, type TreeHandle } from "../src/screens/page_tree";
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

  describe("daily notes", () => {
    // The fake server's today. The clock is set to it as well, since a title
    // shows its year when that is not this year.
    beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T12:00:00Z") }); });
    afterEach(() => { vi.useRealTimers(); });
    const item = (id: string, title: string, parent_id: string | null = "d", kind = "page", more = {}) => ({ id, title, kind, parent_id, body: "", tags: [], updated_at: "2026-11-01T00:00:00Z", ...more });
    async function mountDaily(extra: object[] = []) {
      const server = fakeServer({ pages: [
        item("d", "Daily notes", null, "folder"), item("work", "Work", null, "folder"),
        item("a", "2025-04-30"), item("b", "2025-12-31"), item("c", "2026-02-09"), item("e", "2026-10-31"), item("f", "2026-11-02"), item("g", "2026-11-03"),
        ...extra
      ] });
      const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
      await store.refresh();
      let handle: TreeHandle | undefined;
      const mount = () => {
        const root = document.createElement("div");
        document.body.append(root);
        render(() => <PageTree store={store} nav={nav} register={(h) => { handle = h; }} />, root);
        const rows = () => [...root.querySelectorAll<HTMLElement>("[role=treeitem]")];
        const label = (r: Element) => r.querySelector(".title")!.textContent!;
        return { rows, row: (title: string) => rows().find((r) => label(r) === title)!, outline: () => rows().map((r) => `${r.getAttribute("aria-level")} ${label(r)}`) };
      };
      return { store, mount, current: () => handle!.current() };
    }

    it("groups them by year and month, and leaves the folder's other contents directly in it", async () => {
      const { store, mount } = await mountDaily([
        item("s", "Old journals", "d", "folder"), item("s1", "2024-01-01", "s"), item("x", "Ideas"), item("y", "2026-02-31"),
        item("t", "2026-01-01", "d", "page", { template: true }), item("k", "2026-01-02", "d", "canvas"), item("w", "2026-03-01", "work")
      ]);
      const tree = mount();
      tree.row("Daily notes").click();
      expect(tree.outline()).toEqual([
        "1 Daily notes", "2 Old journals", "2 2025", "2 2026", "3 February", "3 October", "3 November", "4 2 Nov", "4 3 Nov",
        "2 1 Jan", "2 2 Jan", "2 2026-02-31", "2 Ideas", "1 Work"
      ]);
      tree.row("2025").click();
      tree.row("April").click();
      expect(tree.outline().slice(2, 6)).toEqual(["2 2025", "3 April", "4 30 Apr 2025", "3 December"]);
      tree.row("Work").click();
      expect(tree.outline().at(-1)).toBe("2 1 Mar");
      store.stop();
    });

    it("leaves the star to the menu on a day's row in the sidebar, where it would cover the date", async () => {
      const { store, mount } = await mountDaily([item("x", "Ideas")]);
      const tree = mount();
      tree.row("Daily notes").click();
      const buttons = (title: string) => [...tree.row(title).querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
      expect(buttons("2 Nov")).toEqual(["2 Nov actions"]);
      expect(buttons("Ideas")).toEqual(["Star Ideas", "Ideas actions"]);
      tree.row("2 Nov").querySelector<HTMLElement>(".tree-menu")!.click();
      await vi.waitFor(() => expect([...document.querySelectorAll("[role=menuitem]")].map((m) => m.textContent)).toContain("Star"), { timeout: 2000 });
      store.stop();
    });

    it("remembers a month closed or opened by hand", async () => {
      const { store, mount } = await mountDaily();
      const tree = mount();
      tree.row("Daily notes").click();
      tree.row("November").click();
      tree.row("October").click();
      const reloaded = mount();
      expect(["2025", "2026", "February", "October", "November"].map((t) => reloaded.row(t).getAttribute("aria-expanded"))).toEqual(["false", "true", "false", "true", "false"]);
      store.stop();
    });

    it("keeps a month's row and its focus when a note is added to it", async () => {
      const { store, mount } = await mountDaily();
      const tree = mount();
      tree.row("Daily notes").click();
      const november = tree.row("November");
      november.focus();
      store.createPage("2026-11-04", "", "d");
      await vi.waitFor(() => expect(tree.row("4 Nov")).toBeDefined());
      expect(document.activeElement).toBe(november);
      expect(tree.row("November")).toBe(november);
      store.stop();
    });

    it("moves through year and month rows with the keyboard, and makes a new note from one in the folder", async () => {
      const { store, mount, current } = await mountDaily();
      const tree = mount();
      const key = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      const at = () => document.activeElement!.querySelector(".title")?.textContent;
      const expanded = () => document.activeElement!.getAttribute("aria-expanded");
      tree.row("Daily notes").focus();
      key("ArrowRight");
      key("ArrowRight");
      expect([at(), expanded()]).toEqual(["2025", "false"]);
      expect(current()).toBe("d");
      await vi.waitFor(() => expect(tree.rows().filter((r) => r.tabIndex === 0)).toEqual([tree.row("2025")]));
      key("ArrowRight");
      key("ArrowRight");
      expect(at()).toBe("April");
      key("Enter");
      expect(expanded()).toBe("true");
      key("ArrowDown");
      expect(at()).toBe("30 Apr 2025");
      key("ArrowLeft");
      expect(at()).toBe("April");
      key("ArrowLeft");
      expect(expanded()).toBe("false");
      key("ArrowLeft");
      expect(at()).toBe("2025");
      key("End");
      expect(at()).toBe("Work");
      store.stop();
    });

    it("moves a note dropped on a month into the folder", async () => {
      const { store, mount } = await mountDaily([item("n", "Plan", "work")]);
      const tree = mount();
      tree.row("Daily notes").click();
      tree.row("Work").click();
      const pointer = (type: string, clientX: number) => new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX });
      tree.row("Plan").dispatchEvent(pointer("pointerdown", 0));
      window.dispatchEvent(pointer("pointermove", 30));
      tree.row("October").dispatchEvent(pointer("pointermove", 10));
      window.dispatchEvent(pointer("pointerup", 10));
      expect(store.pages.get("n")!.parent_id).toBe("d");
      store.stop();
    });

    it("opens no menu on a month, even after another row's menu", async () => {
      const { store, mount } = await mountDaily();
      const tree = mount();
      tree.row("Daily notes").click();
      const rightClick = (row: HTMLElement) => row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
      // A closed menu stays in the page: jsdom never ends its exit animation.
      const openMenu = () => document.querySelector("[role=menu][data-expanded]");
      rightClick(tree.row("Work"));
      await vi.waitFor(() => expect(document.activeElement?.closest("[role=menu]")).not.toBeNull());
      expect(openMenu()).not.toBeNull();
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await vi.waitFor(() => expect(openMenu()).toBeNull());
      rightClick(tree.row("November"));
      await wait(20);
      expect(openMenu()).toBeNull();
      store.stop();
    });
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

  it("marks a note changed elsewhere as soon as its change arrives, and asks for no marks while nothing changes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    onTestFinished(() => { vi.useRealTimers(); });
    const note = { id: "n1", title: "Plan", kind: "page", parent_id: null, body: "", tags: [], updated_at: "2026-11-01T00:00:00Z" };
    const server = fakeServer({ pages: [note] });
    let asked = 0;
    let unseen: { id: string; writer_kind: string }[] = [];
    const fetch: typeof server.fetch = (url: string, init?: RequestInit) => {
      if (!String(url).includes("/records/unseen")) return server.fetch(url, init);
      asked += 1;
      return Promise.resolve(new Response(JSON.stringify({ pages: unseen }), { headers: { "content-type": "application/json" } }));
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const root = document.createElement("div");
    document.body.append(root);
    onTestFinished(render(() => <PageTree store={store} nav={nav} />, root));
    await vi.advanceTimersByTimeAsync(300_000);
    expect(asked).toBe(1);

    unseen = [{ id: "n1", writer_kind: "agent" }];
    server.change("Page", { ...note, updated_at: "2026-11-02T00:00:00Z" });
    await store.sync();
    await vi.advanceTimersByTimeAsync(10);
    expect(root.querySelector('[href="#/page/n1"] .tree-changed')?.getAttribute("data-writer")).toBe("agent");
    store.stop();
  });
});
