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

const at = (h: number) => new Date(2026, 10, 3, h).toISOString();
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
      { id: "a", title: "Water the plants", status: "inbox", position: 1, tags: [] },
      { id: "d", title: "Pay the rent", status: "done", position: 2, tags: [] }
    ],
    pages: [
      { id: "n1", title: "Plans", body: "", kind: "page", parent_id: null, tags: [] },
      { id: "n2", title: "Weekly review", body: "", kind: "page", parent_id: null, tags: [], favorite: true, template: true }
    ],
    projects: [{ id: "p1", name: "House" }],
    routines: [{ id: "r1", name: "Morning", steps: [{ title: "Stretch", minutes: 5 }] }],
    events: [{ id: "e1", title: "Standup", starts_at: at(10), ends_at: at(11), all_day: false, tags: [] }]
  });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  await store.calendar("2026-11-01", "2026-11-08");
  return store;
}

function element(data: Record<string, string> = {}, text = "") {
  const el = document.createElement("div");
  Object.assign(el.dataset, data);
  el.textContent = text;
  document.body.append(el);
  return el;
}

async function openRecordMenu(store: Store, target: MenuTarget) {
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(() => <RecordMenu store={store} nav={nav} at={{ target, x: 5, y: 5, within: null }} onClose={() => {}} onTag={() => {}} />, root);
  await vi.waitFor(() => expect(document.querySelector("[role=menu]")).not.toBeNull());
  return listed();
}

describe("record menu items", () => {
  it.each<[string, (el: HTMLElement) => MenuTarget, Record<string, string>, string[]]>([
    ["an open task", (el) => ({ kind: "task", id: "a", el }), {}, [
      "Open · file-text", "Mark done · check", "Won't do · x", "Start focus · timer", "History · history", "Automate… · workflow", "---", "!Delete · trash-2"
    ]],
    ["a done task", (el) => ({ kind: "task", id: "d", el }), {}, [
      "Open · file-text", "Reopen · rotate-ccw", "History · history", "Automate… · workflow", "---", "!Delete · trash-2"
    ]],
    ["a task not loaded on this device", (el) => ({ kind: "task", id: "gone", el }), {}, ["Open · file-text", "History · history"]],
    ["a note", (el) => ({ kind: "page", id: "n1", el }), {}, [
      "Open · file-text", "Open in new tab · panel-top", "Add to favorites · star", "Duplicate · copy", "Automate… · workflow", "---", "!Archive · trash-2"
    ]],
    ["a favourite template", (el) => ({ kind: "page", id: "n2", el }), {}, [
      "Open · file-text", "Open in new tab · panel-top", "Remove from favorites · star", "New note from template · copy", "Automate… · workflow", "---", "!Archive · trash-2"
    ]],
    ["an event occurrence", (el) => ({ kind: "event", id: "e1", el }), { starts: at(10) }, [
      "Open · file-text", "History · history", "---", "!Delete · trash-2"
    ]],
    ["a project", (el) => ({ kind: "project", id: "p1", el }), {}, [
      "Open tasks · list-checks", "Open in new tab · panel-top", "History · history"
    ]],
    ["a routine", (el) => ({ kind: "routine", id: "r1", el }), {}, [
      "Open · file-text", "Start · play", "History · history", "---", "!Delete · trash-2"
    ]],
    ["a route", (el) => ({ kind: "route", path: "calendar", el }), {}, [
      "Open · file-text", "Open in new tab · panel-top"
    ]],
    ["a day", (el) => ({ kind: "day", date: "2026-11-05", el }), {}, ["New task due this day · plus"]],
    ["a link to a record", (el) => ({ kind: "link", extensionId: "books", recordId: "b1", el }), {}, ["Open · file-text"]],
    ["a tagged row", (el) => ({ kind: "route", path: "calendar", el }), { tagMenu: "garden" }, [
      "Open · file-text", "Open in new tab · panel-top", "---", "Colour of #garden · palette"
    ]]
  ])("lists %s's actions in order", async (_, target, data, expected) => {
    const store = await storeWith();
    expect(await openRecordMenu(store, target(element(data)))).toEqual(expected);
  });

  it.each([
    [{ kind: "task", id: "a" }, "workflows?automate=task:a"],
    [{ kind: "page", id: "n1" }, "workflows?automate=note:n1"]
  ] as const)("opens Workflows with a new workflow from Automate… on %o", async (record, route) => {
    const store = await storeWith();
    const open = vi.fn();
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(() => <RecordMenu store={store} nav={{ ...nav, open } as unknown as Nav} at={{ target: { ...record, el: element() }, x: 5, y: 5, within: null }} onClose={() => {}} onTag={() => {}} />, root);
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
    await vi.waitFor(() => expect(listed()).toEqual(["Open · file-text", "Reopen · rotate-ccw", "History · history", "Automate… · workflow", "---", "!Delete · trash-2"]));
  });

  it("adds Ask AI about this under anything the AI can read, with AI on", async () => {
    const store = await storeWith(true);
    expect(await openRecordMenu(store, { kind: "page", id: "n1", el: element({ ref: "page:n1" }) })).toEqual([
      "Open · file-text", "Open in new tab · panel-top", "Add to favorites · star", "Duplicate · copy", "Automate… · workflow", "---", "!Archive · trash-2",
      "---", "Ask AI about this · message-circle"
    ]);
  });

  it("leaves Ask AI out with AI off, and on a link", async () => {
    const off = await storeWith(false);
    expect(await openRecordMenu(off, { kind: "project", id: "p1", el: element({ ref: "project:p1" }) })).toEqual([
      "Open tasks · list-checks", "Open in new tab · panel-top", "History · history"
    ]);
    dispose!();
    document.body.innerHTML = "";
    const on = await storeWith(true);
    expect(await openRecordMenu(on, { kind: "link", extensionId: "books", recordId: "b1", el: element({ ref: "books/b1" }) })).toEqual(["Open · file-text"]);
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
      "---", "Ask AI about this · message-circle",
      "---", "Extension settings · puzzle"
    ]);
  });

  it("keeps the separators of an extension record with no frame items, with AI on and a tag", async () => {
    const store = await storeWith(true);
    expect(await openRecordMenu(store, { kind: "record", extensionId: "books", ref: "books/b1", el: element({ ref: "record:books/b1", tagMenu: "garden" }) })).toEqual([
      "---", "Ask AI about this · message-circle",
      "---", "Colour of #garden · palette",
      "---", "Extension settings · puzzle"
    ]);
  });

  it("gives an extension record with no frame items only Extension settings", async () => {
    const store = await storeWith();
    expect(await openRecordMenu(store, { kind: "record", extensionId: "books", ref: "books/b1", el: element() })).toEqual(["Extension settings · puzzle"]);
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
    await vi.waitFor(() => expect(listed()).toEqual([
      "Open · file-text", "Open in new tab · panel-top", "Add to favorites · star", "Duplicate · copy", "Stop watching · eye-off", "Automate… · workflow", "---", "!Archive · trash-2"
    ]));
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
    ["event", true, ["Convert to", "Copy as"], ["Task", "Note"], ["Task", "Note"]],
    ["note", true, ["Convert to", "Copy as"], ["Task", "Event"], ["Task", "Event"]],
    ["task", false, ["Copy as"], ["Task", "Event", "Note"], null],
    ["event", false, ["Copy as"], ["Task", "Event", "Note"], null],
    ["note", false, ["Copy as"], ["Task", "Event", "Note"], null]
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

  it("renders anything else as is", () => {
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(() => <ExtensionMenu extensionId={null} go={() => {}}><p>Plain</p></ExtensionMenu>, root);
    expect(root.innerHTML).toBe("<p>Plain</p>");
  });
});
