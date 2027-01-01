// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { createRoot } from "solid-js";
import { render } from "solid-js/web";
import { createSelection } from "../src/actions/selection";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { undoLast } from "../src/notify";
import { RecordMenu } from "../src/screens/record_menu";
import { ConvertItems } from "../src/screens/convert_menu";
import { ExtensionMenu, frameRecordMenus } from "../src/extensions/menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../src/ui/dropdown-menu";
import type { MenuTarget } from "../src/menu_target";
import type { Nav } from "../src/screens/shell";

// What a menu lists, top to bottom: "---" for a separator, "!" before a
// danger item, " (off)" after a disabled one and the icon's name after "·".
function listed(): string[] {
  const menu = document.querySelector("[role=menu]");
  if (!menu) return [];
  return [...menu.querySelectorAll<HTMLElement>("[role=menuitem], hr")].map((el) => {
    if (el.tagName === "HR") return "---";
    const icon = [...el.querySelector("svg")?.classList ?? []].filter((c) => c.startsWith("lucide-") && c !== "lucide-icon").pop()?.slice(7);
    const danger = el.className.includes("--danger") ? "!" : "";
    const off = el.hasAttribute("data-disabled") ? " (off)" : "";
    return `${danger}${el.textContent?.trim()}${off}${icon ? ` · ${icon}` : ""}`;
  });
}

const nav = new Proxy({}, { get: () => vi.fn() }) as unknown as Nav;

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
});

async function storeWith(aiEnabled = false) {
  const server = fakeServer({
    aiEnabled,
    tasks: [
      { id: "a", title: "Water the plants", status: "inbox", position: 1, tags: [] }
    ],
    pages: [
      { id: "n1", title: "Plans", body: "", kind: "page", parent_id: null, tags: [] }
    ],
    projects: [{ id: "p1", name: "House" }]
  });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  return store;
}

function element(data: Record<string, string> = {}) {
  const el = document.createElement("div");
  Object.assign(el.dataset, data);
  document.body.append(el);
  return el;
}

async function openRecordMenu(store: Store, target: MenuTarget) {
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <RecordMenu store={store} nav={nav} at={{ target, x: 5, y: 5, within: null }} onClose={() => {}} onTag={() => {}} onDay={() => {}} />, root);
  await vi.waitFor(() => expect(document.querySelector("[role=menu]")).not.toBeNull());
  return listed();
}

describe("record menu items", () => {
  it.each([
    [{ kind: "task", id: "a" }, "workflows?automate=task:a"],
    [{ kind: "page", id: "n1" }, "workflows?automate=note:n1"]
  ] as const)("opens Workflows with a new workflow from Automate… on %o", async (record, route) => {
    const store = await storeWith();
    const open = vi.fn();
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(() => <RecordMenu store={store} nav={{ ...nav, open } as unknown as Nav} at={{ target: { ...record, el: element() }, x: 5, y: 5, within: null }} onClose={() => {}} onTag={() => {}} onDay={() => {}} />, root);
    const item = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent?.startsWith("Automate…"))!);
    item.focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    item.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith(route));
  });

  it("follows the task while open, offering Reopen once it is done elsewhere", async () => {
    const store = await storeWith();
    await openRecordMenu(store, { kind: "task", id: "a", el: element() });
    store.completeTask("a");
    await vi.waitFor(() => expect(listed()).toContain("Reopen · rotate-ccw"));
  });

  it("adds Ask AI about this under anything the AI can read, with AI on", async () => {
    const store = await storeWith(true);
    expect(await openRecordMenu(store, { kind: "page", id: "n1", el: element({ ref: "page:n1" }) })).toContain("Ask AI about this · message-square");
  });

  it("leaves Ask AI out with AI off, and on a link", async () => {
    const off = await storeWith(false);
    expect(await openRecordMenu(off, { kind: "project", id: "p1", el: element({ ref: "project:p1" }) })).not.toContain("Ask AI about this · message-square");
    dispose!();
    document.body.innerHTML = "";
    const on = await storeWith(true);
    expect(await openRecordMenu(on, { kind: "link", extensionId: "books", recordId: "b1", el: element({ ref: "books/b1" }) })).not.toContain("Ask AI about this · message-square");
  });

  it("lists an extension record's frame items, danger last, then Ask AI and Extension settings", async () => {
    const store = await storeWith(true);
    const el = element({ ref: "record:books/b1" });
    frameRecordMenus.set(el, {
      items: [{ label: "Delete book", icon: "trash", danger: true }, { label: "Open", icon: "file", danger: false }, { label: "Shelve", icon: "no-such-icon", danger: false }],
      pick: () => {}
    });
    expect(await openRecordMenu(store, { kind: "record", extensionId: "books", ref: "books/b1", el })).toEqual([
      "Open · file-text", "Shelve", "---", "!Delete book · trash-2",
      "---", "Ask AI about this · message-square",
      "---", "Extension settings · puzzle"
    ]);
  });
});

describe("watching a web clip", () => {
  const clip = { id: "c1", title: "Tents", body: "---\nsource: \"https://www.example.com/tents\"\n---\nTwo-person tents\n", kind: "page", parent_id: null, tags: [] };
  async function clipStore(webWatches: object[] = []) {
    const server = fakeServer({ pages: [clip, { id: "n1", title: "Plans", body: "---\nsource: \"http://example.com/old\"\n---\n", kind: "page", parent_id: null, tags: [] }], webWatches });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    return { server, store };
  }
  const pick = async (label: string) => {
    const item = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent?.trim() === label) ?? Promise.reject(new Error(`no ${label}`)));
    item.focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    item.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
  };

  it("offers Watch page on a clip of an https page, which starts watching it until Undo", async () => {
    const { server, store } = await clipStore();
    await openRecordMenu(store, { kind: "page", id: "c1", el: element() });
    await vi.waitFor(() => expect(listed()).toContain("Watch page · eye"));
    await pick("Watch page");
    await vi.waitFor(() => expect(server.state.webWatches.map((w: { url: string }) => w.url)).toEqual(["https://www.example.com/tents"]));
    expect(document.body.textContent).toContain("Watching example.com");
    await undoLast();
    await vi.waitFor(() => expect(server.state.webWatches).toEqual([]));
  });

  it("offers Stop watching on a watched clip, which stops watching it", async () => {
    const watch = { id: "w1", url: "https://www.example.com/tents", site: "example.com", page_id: "c1", every_hours: 24, checked_at: null, changed_at: null, failures: 0, failing: false };
    const { server, store } = await clipStore([watch]);
    await openRecordMenu(store, { kind: "page", id: "c1", el: element() });
    await vi.waitFor(() => expect(listed()).toContain("Stop watching · eye-off"));
    await pick("Stop watching");
    await vi.waitFor(() => expect(server.state.webWatches).toEqual([]));
  });

  it("leaves Watch page off a note whose source is not https", async () => {
    const { store } = await clipStore();
    await openRecordMenu(store, { kind: "page", id: "n1", el: element() });
    await vi.waitFor(() => expect(store.pages.get("n1")!.body).toContain("source:"));
    expect(listed()).not.toContain("Watch page · eye");
  });
});

describe("convert items", () => {
  async function open(from: "task" | "event" | "note", convert: boolean, sub?: string) {
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(() => (
      <DropdownMenu open>
        <DropdownMenuTrigger>More</DropdownMenuTrigger>
        <DropdownMenuContent><ConvertItems from={from} convert={convert} onPick={() => {}} /></DropdownMenuContent>
      </DropdownMenu>
    ), root);
    await vi.waitFor(() => expect(document.querySelector("[role=menu]")).not.toBeNull());
    const top = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].map((m) => m.textContent?.trim());
    if (!sub) return top;
    const trigger = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent?.trim() === sub)!;
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await vi.waitFor(() => expect(document.querySelectorAll("[role=menu]")).toHaveLength(2));
    return [...document.querySelectorAll("[role=menu]")[1].querySelectorAll<HTMLElement>("[role=menuitem]")].map((m) => m.textContent?.trim());
  }

  it.each<["task" | "event" | "note", boolean, string[], string[], string[] | null]>([
    ["task", true, ["Convert to", "Copy as"], ["Event", "Note"], ["Event", "Note"]],
    ["task", false, ["Copy as"], ["Task", "Event", "Note"], null]
  ])("offers a %s (convert %s) the right kinds", async (from, convert, top, copy, to) => {
    expect(await open(from, convert)).toEqual(top);
    dispose!();
    document.body.innerHTML = "";
    expect(await open(from, convert, "Copy as")).toEqual(copy);
    if (!to) return;
    dispose!();
    document.body.innerHTML = "";
    expect(await open(from, convert, "Convert to")).toEqual(to);
  });
});

describe("selection", () => {
  it("holds each record once, by kind and id", () => {
    createRoot((done) => {
      const sel = createSelection([{ kind: "task", id: "a" }]);
      sel.toggle({ kind: "page", id: "a" });
      sel.toggle({ kind: "task", id: "a" });
      expect(sel.refs()).toEqual([{ kind: "page", id: "a" }]);
      expect(sel.has({ kind: "task", id: "a" })).toBe(false);
      sel.set([{ kind: "task", id: "b" }, { kind: "task", id: "b" }]);
      expect(sel.refs()).toEqual([{ kind: "task", id: "b" }]);
      sel.clear();
      expect(sel.refs()).toEqual([]);
      done();
    });
  });
});

describe("extension menu", () => {
  it("wraps what an extension added in a menu leading to its settings", async () => {
    const go = vi.fn();
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(() => <ExtensionMenu extensionId="books" go={go}><p>Shelf</p></ExtensionMenu>, root);
    root.querySelector("p")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
    await vi.waitFor(() => expect(listed()).toEqual(["Extension settings · puzzle"]));
    const item = document.querySelector<HTMLElement>("[role=menuitem]")!;
    item.focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    item.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith("settings/extensions/books"));
  });
});
