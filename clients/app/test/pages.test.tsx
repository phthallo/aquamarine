// @vitest-environment jsdom
import { createRoot } from "solid-js";
import { afterEach, beforeAll, describe, it, expect, vi, onTestFinished } from "vitest";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { askAbout } from "../src/note_comments";
import { setDateFormat } from "../src/format";
import { clearNote, clearUndo, notice } from "../src/notify";
import { convertRecord } from "../src/convert";
import { pageScreen, pagesScreen } from "../src/screens/pages";
import type { Nav } from "../src/screens/shell";
import { EditorView } from "@codemirror/view";
import { redo, undo } from "@codemirror/commands";
import { encryptPages } from "./account_key_fixture";
import * as cc from "../src/collection_crypto";
import { CORE, keysFor } from "../src/collection_keys";
import { suggestSource } from "../src/screens/note_suggestions";
import { saveAccepted } from "../src/screens/suggest_records";
import { saveAutonomy, saveSuggestions } from "../src/suggest_setting";
import { askLater, dismissAskLater } from "../src/ask_later";
import { linkedFrom } from "../src/links";
import { needsCount } from "../src/needs";
import type { Autonomy } from "../src/suggest_policy";
import type { AiSuggestionRequest } from "../src/types";

// The editors measure text, which jsdom can't do.
beforeAll(() => {
  Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const q = <T extends HTMLElement = HTMLInputElement>(root: Element, selector: string) => root.querySelector<T>(selector)!;
const type = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const nav = { page: vi.fn(), newPage: vi.fn(), replace: vi.fn() } as unknown as Nav;
// The save state, which the note's status shows in its tooltip after the edited time.
const saveState = (root: Element) => root.querySelector(".note-status")?.getAttribute("title")?.split(" · ").at(-1) ?? "";
// The open suggestion panel, the labels of the buttons it shows, and a
// click on one by its label, opening More options first when it is there.
const panel = () => q<HTMLElement>(document.body, ".suggest-menu");
const dotNamed = (root: Element, label: string) => [...root.querySelectorAll<HTMLButtonElement>(".sg-dots .mark-dot")].find((d) => d.ariaLabel === label)!;
// The words the device found a suggestion in, which the text doesn't show.
const matched = (root: Element) => [...root.querySelectorAll("[data-suggest]")].map((s) => s.textContent);
// Opens the `n`th suggestion named like this from its paragraph's dot, or
// from the list of a dot that has several.
const openDot = async (root: Element, label: RegExp, n = 0) => {
  pressDot(await vi.waitFor(() => [...root.querySelectorAll<HTMLButtonElement>(".sg-dots .mark-dot")].filter((d) => label.test(d.ariaLabel!))[n] ?? Promise.reject(new Error(`no dot ${label}`))), label);
};
const pressDot = (dot: HTMLButtonElement, label: RegExp) => {
  dot.click();
  if (/^\d+ suggestions/.test(dot.ariaLabel!)) [...panel().querySelectorAll<HTMLButtonElement>("button")].find((b) => label.test(b.textContent!))!.click();
};
const shownButtons = () => [...panel().querySelectorAll<HTMLButtonElement>("button")].map((b) => b.textContent || b.getAttribute("aria-label"));
const choose = (label: string) => {
  const find = () => [...panel().querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label);
  if (!find()) q<HTMLButtonElement>(panel(), "[aria-label='More options']").click();
  find()!.click();
};
// The editors load lazily, so a switch into edit or source mode waits for one.
// Until the rich editor loads, a copy of the text is drawn in a .rich-host too.
const showMode = async (screen: { el: Element }, mode: "Read" | "Edit" | "Source") => {
  const button = await vi.waitFor(() => q<HTMLButtonElement>(screen.el, `.mode button[aria-label=${mode}]`) ?? Promise.reject(new Error("no mode buttons")));
  button.click();
  if (mode === "Read") return;
  const host = mode === "Edit" ? ".rich-host .ProseMirror" : ".source-host .cm-editor";
  await vi.waitFor(() => expect(screen.el.querySelector(host)).not.toBeNull(), { timeout: 10000 });
};
// Opens the note's ⋯ menu and then each submenu on `path`, by the start of
// its label; returns the menu opened last.
const menus = () => [...document.querySelectorAll<HTMLElement>("[role=menu]")];
async function openNoteMenu(root: Element, ...path: string[]) {
  q(root, "[aria-label='Note options']").dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
  let depth = 1;
  await vi.waitFor(() => expect(menus()).toHaveLength(depth));
  for (const label of path) {
    const item = await vi.waitFor(() => [...menus().at(-1)!.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent?.startsWith(label)) ?? Promise.reject(new Error(`no ${label}`)));
    item.focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    depth++;
    await vi.waitFor(() => expect(menus()).toHaveLength(depth));
  }
  return menus().at(-1)!;
}
// The source editor's text, and typing that replaces it.
const source = (el: Element) => EditorView.findFromDOM(q(el, ".source-host .cm-editor"))!;
const typeSource = (el: Element, text: string) => {
  const view = source(el);
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
};

// The Links section's list under `heading`, each row as "title|kind|snippet".
const linksIn = (el: Element, heading: string) => {
  const list = [...el.querySelectorAll(".note-links h3")].find((h) => h.textContent === heading)?.nextElementSibling;
  return [...(list?.querySelectorAll("li") ?? [])].map((li) => [li.querySelector("a"), li.querySelector(".kind"), li.querySelector(".snippet")].map((n) => n?.textContent ?? "").join("|"));
};

async function open(pages: Record<string, unknown>[], id: string | null, title?: string) {
  const server = fakeServer({ pages });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const screen = pageScreen(store, nav, id, title);
  document.body.append(screen.el);
  await wait(20);
  return { server, store, screen, el: screen.el };
}

describe("tasks under a note", () => {
  it("shows only Add task while no task links to the note, and a Tasks heading with the count once one does", async () => {
    const pages = [{ id: "p1", title: "Trip", body: "Pack bags\n", updated_at: "2026-11-01T10:00:00Z" }];
    const section = async (tasks: Record<string, unknown>[]) => {
      const server = fakeServer({ pages, tasks });
      const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
      await store.refresh();
      const screen = pageScreen(store, nav, "p1");
      document.body.append(screen.el);
      const el = await vi.waitFor(() => q<HTMLElement>(screen.el, ".linked-records") ?? Promise.reject(new Error("no section")));
      const shown = { heading: el.querySelector("h2")?.textContent ?? null, buttons: [...el.querySelectorAll("header button")].map((b) => b.textContent) };
      screen.dispose!();
      return shown;
    };
    expect(await section([])).toEqual({ heading: null, buttons: ["Add task"] });
    expect(await section([{ id: "t1", title: "Book ferry", status: "inbox", position: 1, tags: [], page_id: "p1" }])).toEqual({ heading: "Tasks1", buttons: ["Add task"] });
  });
});

describe("the note header in a compact pane", () => {
  it("keeps the edit time and ⋯ on one row and moves the mode switch, Writing mode, Publish and Star into ⋯", async () => {
    const server = fakeServer({ pages: [{ id: "p1", title: "Trip", body: "Pack bags\n", updated_at: "2026-11-01T10:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const pane = document.createElement("div");
    pane.dataset.tile = "compact";
    document.body.append(pane);
    const screen = pageScreen(store, nav, "p1");
    pane.append(screen.el);
    document.dispatchEvent(new CustomEvent("tilechange"));
    const toolbar = await vi.waitFor(() => q<HTMLElement>(screen.el, ".toolbar.folded") ?? Promise.reject(new Error("not folded")));
    const labels = [...toolbar.querySelectorAll<HTMLElement>("button")].map((b) => b.getAttribute("aria-label"));
    expect(toolbar.querySelector(".mode")).toBeNull();
    expect(labels).toContain("Note options");
    for (const moved of ["Writing mode", "Star", "Unstar"]) expect(labels).not.toContain(moved);
    const menu = await openNoteMenu(screen.el);
    expect([...menu.querySelectorAll("[role=menuitemradio]")].map((m) => m.textContent)).toEqual(["Read", "Edit", "Source"]);
    const items = [...menu.querySelectorAll("[role=menuitem]")].map((m) => m.textContent);
    expect(items).toEqual(expect.arrayContaining(["Star", "Publish", "Writing mode"]));
    const star = [...menu.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent === "Star")!;
    star.focus();
    star.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    star.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(store.pages.get("p1")?.favorite).toBe(true));
    screen.dispose!();
    pane.remove();
  });

  it("keeps the mode switch and Star on an archived note, which has no ⋯ menu", async () => {
    const server = fakeServer({ pages: [{ id: "p1", title: "Trip", body: "Pack bags\n", archived_at: "2026-11-02T10:00:00Z", updated_at: "2026-11-01T10:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const pane = document.createElement("div");
    pane.dataset.tile = "compact";
    document.body.append(pane);
    const screen = pageScreen(store, nav, "p1");
    pane.append(screen.el);
    document.dispatchEvent(new CustomEvent("tilechange"));
    const toolbar = await vi.waitFor(() => q<HTMLElement>(screen.el, ".toolbar .page-actions")?.closest<HTMLElement>(".toolbar") ?? Promise.reject(new Error("no actions")));
    expect(toolbar.classList.contains("folded")).toBe(false);
    expect(toolbar.querySelector(".mode")).not.toBeNull();
    expect([...toolbar.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"))).toEqual(expect.arrayContaining(["Star", "Restore"]));
    screen.dispose!();
    pane.remove();
  });
});

describe("links at the end of a note", () => {
  it("lists the notes and records the note mentions, and shows no section for a note without links", async () => {
    const pages = [
      { id: "n1", title: "Sponsor call", body: "Call [[Theo]] and [Send the pack](aquamarine:aquamarine/task-t1)\n", links: ["Theo"], updated_at: "2026-11-01T10:00:00Z" },
      { id: "n2", title: "Theo", body: "Prints shirts\n", updated_at: "2026-11-01T10:00:00Z" },
      { id: "n3", title: "Alone", body: "Nothing here\n", updated_at: "2026-11-01T10:00:00Z" }
    ];
    const server = fakeServer({ pages, tasks: [{ id: "t1", title: "Send the pack", status: "inbox", position: 1, tags: [] }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = pageScreen(store, nav, "n1");
    document.body.append(screen.el);
    onTestFinished(() => { screen.dispose!(); screen.el.remove(); });
    await vi.waitFor(() => expect(linksIn(screen.el, "In this note")).toEqual(["Theo|note|", "Send the pack|task|"]));
    expect(linksIn(screen.el, "Links here")).toEqual([]);
    const { screen: alone } = await open(pages, "n3");
    onTestFinished(() => { alone.dispose!(); alone.el.remove(); });
    expect(alone.el.querySelector(".note-links")).toBeNull();
  });
});

describe("a draft answer in a note", () => {
  it("tells the server which question's answer was discarded", async () => {
    const body = "Which tent?\n\n> [!draft|q-0123456789abcdef] The small one\n> It packs smaller.\n";
    const { server, screen, el } = await open([{ id: "p1", title: "Trip", body, updated_at: "2026-11-01T10:00:00Z" }], "p1");
    await showMode(screen, "Edit");
    const discard = await vi.waitFor(() => [...el.querySelectorAll<HTMLButtonElement>(".rich-host .callout-draft button")].find((b) => b.textContent === "Discard") ?? Promise.reject(new Error("no Discard")));
    discard.click();
    await vi.waitFor(() => expect(server.state.discardedQuestions).toEqual([{ page_id: "p1", hash: "0123456789abcdef" }]));
    screen.dispose!();
  });
});

describe("a web clip's own menu", () => {
  it("offers Stop watching while the clip's page is watched", async () => {
    const body = "---\nsource: \"https://www.example.com/tents\"\n---\nTwo-person tents\n";
    const watch = { id: "w1", url: "https://www.example.com/tents", site: "example.com", page_id: "c1", every_hours: 24, checked_at: null, changed_at: null, failures: 0, failing: false };
    const server = fakeServer({ pages: [{ id: "c1", title: "Tents", body, updated_at: "2026-11-01T10:00:00Z" }], webWatches: [watch] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = pageScreen(store, nav, "c1");
    document.body.append(screen.el);
    await vi.waitFor(() => expect(screen.el.querySelector("[aria-label='Note options']")).not.toBeNull());
    const menu = await openNoteMenu(screen.el);
    const stop = await vi.waitFor(() => [...menu.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent === "Stop watching") ?? Promise.reject(new Error("no Stop watching")));
    stop.focus();
    stop.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    stop.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(server.state.webWatches).toEqual([]));
    screen.dispose!();
  });
});

describe("page uploads", () => {
  it("shows a refused upload only on the note it was added to", async () => {
    const pages = [{ id: "p1", title: "Trip", body: "", updated_at: "2026-11-01T10:00:00Z" }, { id: "p2", title: "Kit", body: "", updated_at: "2026-11-01T10:00:00Z" }];
    const { server, store, el } = await open(pages, "p1");
    server.state.refuseUploads = "Files can be at most 25 MB";
    await store.attachments.add(new File(["x"], "map.png", { type: "image/png" }), { insert() {}, replace() {} }, "p2").sent;
    await wait(20);
    expect(el.textContent).not.toContain("map.png not uploaded");
    el.remove();

    const other = pageScreen(store, nav, "p2");
    document.body.append(other.el);
    await wait(20);
    expect(other.el.textContent).toContain("map.png not uploaded");
    // Too large: sending it again cannot help.
    expect([...other.el.querySelectorAll(".upload-summary button")].map((b) => b.textContent)).toEqual(["Discard"]);
    other.el.remove();
  });

  it.each([
    ["a saved note", "p1"],
    ["a new note, saved after the file was added", null]
  ])("marks the embed of a file that could not be sent, without the server's address, in %s", async (_, id) => {
    const { server, screen, el } = await open(id ? [{ id, title: "Trip", body: "", updated_at: "2026-11-01T10:00:00Z" }] : [], id, "Trip");
    await showMode(screen, "Edit");
    server.state.uploadsUnreachable = true;
    const view = el.querySelector(".rich-host .ProseMirror")!;
    const data = { files: [new File(["x"], "map.png", { type: "image/png" })], getData: () => "", types: ["Files"] };
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.assign(paste, { clipboardData: data });
    view.dispatchEvent(paste);
    await vi.waitFor(() => expect(q<HTMLElement>(el, '.rich-host [data-embed][data-upload="failed"]').textContent).toContain("Not uploaded: Can't reach the server. Try again when you're online."));
    expect(el.textContent).not.toContain("https://s");
    // A new note is saved, and given its id, 800 ms after the paste.
    await wait(1000);
    expect(server.state.pages).toHaveLength(1);
    expect([...el.querySelectorAll(".upload-summary button")].map((b) => b.textContent)).toEqual(["Try again", "Discard"]);
    // Later tests read the first route a new note moved to.
    vi.mocked(nav.replace).mockClear();
    el.remove();
  });

  it("downloads an attached file on Ctrl+click in the editor instead of making a note of its name", async () => {
    const { server, store, screen, el } = await open([{ id: "p1", title: "Trip", body: "See [[notes.txt]]\n", updated_at: "2026-11-01T10:00:00Z" }], "p1");
    server.state.attachments.push({ id: "f1", name: "notes.txt", content_type: "text/plain", size: 1, sha256: "x", sealed: false, created_at: "", bytes: new Uint8Array([1]) });
    await store.attachments.load();
    await showMode(screen, "Edit");
    vi.mocked(nav.newPage).mockClear();
    const link = q<HTMLElement>(el, '.rich-host [data-wiki="notes.txt"]');
    // jsdom has no layout; ProseMirror finds the clicked position from it.
    const doc = document as unknown as { elementFromPoint?: () => Element };
    doc.elementFromPoint = () => link;
    const range = Range.prototype as unknown as { getClientRects?: () => DOMRect[]; getBoundingClientRect?: () => DOMRect };
    range.getClientRects = () => [];
    range.getBoundingClientRect = () => new DOMRect();
    onTestFinished(() => { delete doc.elementFromPoint; delete range.getClientRects; delete range.getBoundingClientRect; });
    for (const type of ["mousedown", "mouseup"]) link.dispatchEvent(new MouseEvent(type, { bubbles: true, ctrlKey: true, button: 0 }));
    await vi.waitFor(() => expect(server.state.requests.some((r: { path: string }) => r.path === "/attachments/f1")).toBe(true));
    expect(nav.newPage).not.toHaveBeenCalled();
  });

  it.each(["Edit", "Source"] as const)("puts each file dropped at the end of a line on a line of its own: %s", async (mode) => {
    const { server, screen, el } = await open([{ id: "p1", title: "Trip", body: "Day one\n", updated_at: "2026-11-01T10:00:00Z" }], "p1");
    await showMode(screen, mode);
    // jsdom has no layout: the drop lands at the end of "Day one".
    const range = Range.prototype as unknown as { getClientRects?: () => DOMRect[]; getBoundingClientRect?: () => DOMRect };
    range.getClientRects = () => [];
    range.getBoundingClientRect = () => new DOMRect();
    onTestFinished(() => { delete range.getClientRects; delete range.getBoundingClientRect; });
    if (mode === "Source") source(el).posAtCoords = () => "Day one".length;
    else {
      const text = q<HTMLElement>(el, ".rich-host p").firstChild!;
      const doc = document as unknown as { elementFromPoint?: () => Element; caretRangeFromPoint?: () => Range };
      doc.elementFromPoint = () => text.parentElement!;
      doc.caretRangeFromPoint = () => { const r = document.createRange(); r.setStart(text, "Day one".length); return r; };
      onTestFinished(() => { delete doc.elementFromPoint; delete doc.caretRangeFromPoint; });
    }
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    const files = [new File(["x"], "map.png", { type: "image/png" }), new File(["y"], "notes.txt", { type: "text/plain" })];
    Object.assign(drop, { clientX: 0, clientY: 0, dataTransfer: { files, types: ["Files"], getData: () => "" } });
    q(el, mode === "Edit" ? ".rich-host .ProseMirror" : ".source-host .cm-content").dispatchEvent(drop);
    await vi.waitFor(() => expect(server.state.attachments).toHaveLength(2));
    screen.shortcut!(new KeyboardEvent("keydown", { key: "s", ctrlKey: true }));
    await vi.waitFor(() => expect(server.state.pages[0].body).toBe("Day one\n\n![[map.png]]\n\n[[notes.txt]]\n"));
    screen.dispose!();
  });

  it("adds a photo or a table from the Insert list in the toolbar on a touch screen", async () => {
    const matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query === "(pointer: coarse)", media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    const click = HTMLInputElement.prototype.click;
    const picked: HTMLInputElement[] = [];
    HTMLInputElement.prototype.click = function (this: HTMLInputElement) { if (this.type === "file") picked.push(this); else click.call(this); };
    onTestFinished(() => { window.matchMedia = matchMedia; HTMLInputElement.prototype.click = click; });
    const { server, screen, el } = await open([{ id: "p1", title: "Trip", body: "Day one\n", updated_at: "2026-11-01T10:00:00Z" }], "p1");
    await showMode(screen, "Edit");
    Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
    q<HTMLElement>(el, ".rich-host .ProseMirror").focus();
    const insert = () => q<HTMLButtonElement>(document.body, ".format-menu.docked button[aria-label=Insert]").click();
    const options = () => [...document.querySelectorAll(".ref-picker[aria-label=Insert] .ref-option")];
    await vi.waitFor(insert);
    expect(options().map((o) => o.querySelector(".ref-title")!.textContent).slice(0, 7)).toEqual(["Table", "Photo", "Camera", "Divider", "Code block", "Callout", "Task list"]);

    (options()[2] as HTMLElement).click();
    expect(picked.at(-1)!.getAttribute("capture")).toBe("environment");
    insert();
    (options()[1] as HTMLElement).click();
    const photo = picked.at(-1)!;
    expect([photo.accept, photo.hasAttribute("capture")]).toEqual(["image/*", false]);
    Object.defineProperty(photo, "files", { value: [new File(["x"], "beach.png", { type: "image/png" })] });
    photo.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(server.state.attachments.map((a: { name: string }) => a.name)).toEqual(["beach.png"]));

    insert();
    (options()[0] as HTMLElement).click();
    screen.shortcut!(new KeyboardEvent("keydown", { key: "s", ctrlKey: true }));
    // The caret is at the start of the note: the photo goes in there, and
    // the table after the line.
    const row = "|     |     |     |\n";
    await vi.waitFor(() => expect(server.state.pages[0].body).toBe(`![[beach.png]] Day one\n\n${row}| --- | --- | --- |\n${row}${row}`));
    screen.dispose!();
  });

  it("lifts a message off the formatting toolbar docked above the keyboard on a touch screen", async () => {
    const matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query === "(pointer: coarse)", media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    onTestFinished(() => { window.matchMedia = matchMedia; clearNote(); });
    const { screen, el } = await open([{ id: "p1", title: "Trip", body: "Day one\n", updated_at: "2026-11-01T10:00:00Z" }], "p1");
    await showMode(screen, "Edit");
    Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
    q<HTMLElement>(el, ".rich-host .ProseMirror").focus();
    // jsdom lays nothing out: a tablet's window, 1024x768, with the toolbar
    // along its bottom and the message 24px above it.
    const bar = await vi.waitFor(() => q<HTMLElement>(document.body, ".format-menu.docked"));
    bar.getBoundingClientRect = () => new DOMRect(0, 724, 1024, 44);
    notice({ text: "Task done", action: { label: "Undo", run() {} }, stay: true });
    const shown = document.getElementById("note")!;
    shown.style.bottom = "24px";
    shown.getBoundingClientRect = () => new DOMRect(312, 704 - (Number.parseFloat(shown.style.getPropertyValue("--note-lift")) || 0), 400, 40);
    await vi.waitFor(() => expect(shown.style.getPropertyValue("--note-lift")).toBe("28px"));
    screen.dispose!();
  });

  it("indents and undoes from the toolbar above a phone's keyboard, keeps the rest under More, and hides the keyboard", async () => {
    const matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query === "(pointer: coarse)" || query.startsWith("(max-width: 767.98px)"), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    onTestFinished(() => { window.matchMedia = matchMedia; });
    Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
    const { server, screen, el } = await open([{ id: "p1", title: "Trip", body: "- one\n- two\n", updated_at: "2026-11-01T10:00:00Z" }], "p1");
    // A phone's note row has no mode buttons; a note opens in edit mode.
    const editor = await vi.waitFor(() => q<HTMLElement>(el, ".rich-host .ProseMirror") ?? Promise.reject(new Error("no editor")), { timeout: 10000 });
    editor.focus();
    // The caret in "two".
    const two = [...editor.querySelectorAll("li p")].at(-1)!.firstChild!;
    getSelection()!.collapse(two, 1);
    document.dispatchEvent(new Event("selectionchange"));
    const bar = await vi.waitFor(() => q<HTMLElement>(document.body, ".format-menu.docked"));
    const press = (root: Element, label: string) => [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === label)!.click();
    const saved = async (body: string) => {
      screen.shortcut!(new KeyboardEvent("keydown", { key: "s", ctrlKey: true }));
      await vi.waitFor(() => expect(server.state.pages[0].body).toBe(body));
    };

    await vi.waitFor(() => expect(bar.querySelector("[aria-label=Indent]")!.getAttribute("aria-disabled")).toBe("false"));
    press(bar, "Indent");
    await saved("- one\n  - two\n");
    press(bar, "Undo");
    await saved("- one\n- two\n");

    expect(bar.querySelector("[aria-label=Bold]")).toBeNull();
    press(bar, "More formatting");
    const more = q<HTMLElement>(bar, "[role=group][aria-label='More formatting']");
    press(more, "Bold");
    expect(bar.querySelector("[role=group]")).toBeNull();

    press(bar, "Hide keyboard");
    expect(editor.contains(document.activeElement)).toBe(false);
    await vi.waitFor(() => expect(document.querySelector(".format-menu.docked")).toBeNull());
    screen.dispose!();
  });

  it.each([
    ["an empty note with a title opens with the caret in its body", "Trip", "", ".rich-host .ProseMirror"],
    ["an empty note with no title opens with the caret in its title", "", "", ".title-input"],
    ["a written note opens with nothing focused", "Trip", "Day one\n", null]
  ] as const)("%s", async (_, title, body, focused) => {
    const { screen, el } = await open([{ id: "p1", title, body, updated_at: "2026-11-01T10:00:00Z" }], "p1");
    await vi.waitFor(() => expect(el.querySelector(".rich-host .ProseMirror")).not.toBeNull(), { timeout: 10000 });
    await vi.waitFor(() => expect(document.activeElement).toBe(focused ? q(el, focused) : document.body));
    screen.dispose!();
  });
});

describe("page", () => {
  it("saves what is typed in the agent instructions as typed", async () => {
    const { server, store, screen, el } = await open([{ id: "p1", title: "Rules", body: "Be brief.\n", updated_at: "2026-11-01T10:00:00Z" }], "p1");
    server.me.account.preferences.agent_instructions_note = "p1";
    await store.refresh();
    await showMode(screen, "Source");
    typeSource(el, "Be kind.\n");
    screen.dispose!();
    await wait(20);
    expect(server.state.requests.find((r) => r.method === "PATCH" && r.path === "/pages/p1")?.body).toMatchObject({ body: "Be kind.\n", typed: true });
  });

  it("adds tags, category and date from Add property, writes them into the frontmatter and reads them back from typed frontmatter", async () => {
    const { server, screen, el } = await open([{ id: "p1", title: "Trip", body: "# Trip\n", updated_at: "2026-11-01T10:00:00Z" }], "p1");
    await showMode(screen, "Source");
    const trigger = () => [...el.querySelectorAll<HTMLButtonElement>(".toolbar button")].find((b) => b.textContent === "Add property");
    const items = () => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")];
    expect(el.querySelector(".props-editor")).toBeNull();
    for (const [label, offered] of [["Tags", ["Tags", "Category", "Date"]], ["Category", ["Category", "Date"]], ["Date", ["Date"]]] as const) {
      trigger()!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
      await vi.waitFor(() => expect(items().map((m) => m.textContent)).toEqual(offered));
      const item = items().find((m) => m.textContent === label)!;
      item.focus();
      item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      const id = `#page-${label.toLowerCase()}`;
      await vi.waitFor(() => expect(document.activeElement).toBe(q(el, id)));
    }
    expect(trigger()).toBeUndefined();
    type(q(el, "#page-tags"), "travel, #2026,");
    type(q(el, "#page-category"), "Planning");
    type(q(el, "#page-date"), "2026-11-20");
    expect(source(el).state.doc.toString()).toBe("---\ntags: [travel, 2026]\ncategory: Planning\ndate: 2026-11-20\n---\n# Trip\n");

    typeSource(el, "---\ntags: [food]\n---\n# Trip\n");
    expect([...el.querySelectorAll("#page-tags-field .chip > span")].map((c) => c.textContent)).toEqual(["food"]);
    expect(q(el, "#page-category").value).toBe("");

    screen.dispose!();
    await wait(20);
    const patch = server.state.requests.find((r: { method: string; path: string }) => r.method === "PATCH" && r.path === "/pages/p1")! as { body: { body: string } };
    expect(patch.body.body).toBe("---\ntags: [food]\n---\n# Trip\n");

    // Opened again, only the property it has shows.
    const again = await open([{ id: "p1", title: "Trip", body: "---\ntags: [food]\n---\n# Trip\n", updated_at: "2026-11-01T10:00:00Z" }], "p1");
    await showMode(again.screen, "Source");
    expect(again.el.querySelector("#page-tags")).not.toBeNull();
    expect(again.el.querySelector("#page-category")).toBeNull();
    again.screen.dispose!();
  });

  it("shows when the note was edited in short, spelled out for screen readers, and the save state only while it is not saved", async () => {
    const edited = new Date(Date.now() - 15 * 3600_000).toISOString();
    const { screen, el } = await open([{ id: "p1", title: "Trip", body: "Pack\n", updated_at: edited }], "p1");
    await showMode(screen, "Source");
    const status = q<HTMLElement>(el, ".note-status");
    expect(status.querySelector("[aria-hidden=true]")?.textContent).toBe("15h ago");
    expect(status.querySelector(".sr-only")?.textContent).toBe("Edited 15 hours ago");
    expect(status.title).toBe("Edited 15 hours ago");

    typeSource(el, "Pack bags\n");
    screen.shortcut!(new KeyboardEvent("keydown", { key: "s", ctrlKey: true }));
    await vi.waitFor(() => expect(status.title).toMatch(/^Edited .+ · Saved$/));
    expect(status.textContent).not.toContain("Saved");
    screen.dispose!();
  });

  it("passes a page through edit mode into source mode unchanged and unsaved", async () => {
    const body = "---\ntags: [x]\n---\n# Plan\nline one\nline two\n\n> [!note] Tip\n> body\n\n| a | b |\n|---|---|\n\n+ item\n\n[[Packing|packing list]] ==hl==\n";
    const { server, screen, el } = await open([{ id: "p1", title: "Trip", body, updated_at: "2026-11-01T10:00:00Z" }], "p1");
    await showMode(screen, "Edit");
    expect(el.querySelector(".rich h1")?.textContent).toBe("Plan");
    expect(el.querySelector(".rich .wikilink")?.textContent).toBe("packing list");
    await showMode(screen, "Source");
    expect(source(el).state.doc.toString()).toBe(body);
    screen.dispose!();
    await wait(20);
    expect(server.state.requests.filter((r: { method: string }) => r.method === "PATCH")).toEqual([]);
  });

  it("shows a clipped page's site as a link and the day it was clipped in the workspace's date format, never its untrusted mark", async () => {
    onTestFinished(() => setDateFormat("day_month"));
    const body = "---\nsource: \"https://www.harbour.example/tides?day=1\"\nclipped: 2025-12-18\nuntrusted: true\n---\n\nHigh water at noon.\n";
    const server = fakeServer({ pages: [{ id: "p1", title: "Tides", body, updated_at: "2026-11-01T10:00:00Z" }], preferences: { date_format: "mdy" } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = pageScreen(store, nav, "p1");
    document.body.append(screen.el);
    for (const mode of ["Edit", "Read"] as const) {
      await showMode(screen, mode);
      const row = q<HTMLElement>(screen.el, ".properties");
      const link = q<HTMLAnchorElement>(row, "a.property-link");
      expect([link.textContent, link.getAttribute("href")]).toEqual(["harbour.example", "https://www.harbour.example/tides?day=1"]);
      expect([...row.querySelectorAll("dd")].map((d) => d.textContent)).toEqual(["harbour.example", "Thu 12/18/2025"]);
      expect(screen.el.textContent).not.toContain("untrusted");
    }
    screen.dispose!();
  });

  it("shows a link to a daily note in the workspace's date format", async () => {
    onTestFinished(() => setDateFormat("day_month"));
    const server = fakeServer({ pages: [{ id: "p1", title: "Home", body: "Moved in [[2026-11-21]]\n", updated_at: "2026-11-01T10:00:00Z" }], preferences: { date_format: "mdy" } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = pageScreen(store, nav, "p1");
    document.body.append(screen.el);
    await showMode(screen, "Edit");
    expect(q(screen.el, ".rich .wikilink").textContent).toBe("11/21/2026");
    await showMode(screen, "Read");
    expect(q(screen.el, "a.wikilink").textContent).toBe("11/21/2026");
    screen.dispose!();
  });

  it("renders links and backlinks in read mode and opens a missing page as new", async () => {
    const pages = [
      { id: "p1", title: "Trip", body: "# Plan\n\nSee [[Packing]], [[Nowhere]] and [[Node.js]]\n\nPack [the bags](Packing.md)\n\n## Days", links: ["Packing", "Nowhere", "Node.js"], updated_at: "2026-11-01T00:00:00Z" },
      { id: "p2", title: "Packing", body: "- Before [[Trip]], [buy 2\\*4 wood and fix \\_\\_init\\_\\_.py](aquamarine:aquamarine/task-t1)", links: ["Trip"], updated_at: "2026-11-01T00:00:00Z" }
    ];
    const { el, screen } = await open(pages, "p1");
    // One Links section in edit and read mode; the footer no longer counts backlinks.
    const packing = "Packing|note|Before Trip, buy 2*4 wood and fix __init__.py";
    await vi.waitFor(() => expect(linksIn(el, "Links here")).toEqual([packing]));
    expect(q(el, ".doc-status").textContent).not.toMatch(/backlink/);
    await showMode(screen, "Read");
    expect([...el.querySelectorAll(".page-outline a")].map((a) => a.textContent)).toEqual(["Plan", "Days"]);
    expect(linksIn(el, "In this note")).toEqual(["Packing|note|", "Node.js|not created yet|", "Nowhere|not created yet|"]);
    expect(linksIn(el, "Links here")).toEqual([packing]);
    q<HTMLAnchorElement>(el, 'a.wikilink[data-wiki="Packing"]').click();
    expect(nav.page).toHaveBeenCalledWith("p2");
    // Obsidian's form with wikilinks turned off.
    vi.mocked(nav.page).mockClear();
    [...el.querySelectorAll<HTMLAnchorElement>("a.wikilink")].find((a) => a.textContent === "the bags")!.click();
    expect(nav.page).toHaveBeenCalledWith("p2");
    q<HTMLAnchorElement>(el, 'a.wikilink.missing[data-wiki="Nowhere"]').click();
    expect(nav.newPage).toHaveBeenCalledWith("Nowhere");
    // A dotted title is a note, not a file.
    q<HTMLAnchorElement>(el, 'a.wikilink.missing[data-wiki="Node.js"]').click();
    expect(nav.newPage).toHaveBeenCalledWith("Node.js");
  });

  it("lists the projects, routines and events that link a note under Links here, and says how many a long list leaves out", async () => {
    // This device has no copy of the events, so only the server can count them.
    const events = Array.from({ length: 201 }, (_, i) => ({ id: `ev${i}`, title: `Flight ${i}`, starts_at: "2020-03-01T09:00:00Z", ends_at: "2020-03-01T10:00:00Z", record_refs: ["aquamarine/note-p1"] }));
    const server = fakeServer({
      pages: [{ id: "p1", title: "Trip", body: "Pack bags", updated_at: "2026-11-01T00:00:00Z" }],
      projects: [{ id: "pr1", name: "Japan", color: "gray", page_id: "p1", position: 0 }],
      routines: [{ id: "r1", name: "Sunday", steps: [{ id: "s1", title: "Look at the plan", page_id: "p1" }] }],
      events
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = pageScreen(store, nav, "p1");
    document.body.append(screen.el);
    onTestFinished(() => { screen.dispose!(); screen.el.remove(); });
    const all = await vi.waitFor(() => [...screen.el.querySelectorAll<HTMLButtonElement>(".note-links-toggle")].find((b) => b.textContent === "Show 194 more") ?? Promise.reject(new Error("no button for the other rows")));
    expect(linksIn(screen.el, "Links here")).toHaveLength(8);
    all.click();
    expect(linksIn(screen.el, "Links here")).toEqual(expect.arrayContaining(["Flight 0|event|", "Japan|project|", "Sunday|routine|"]));
    expect([...screen.el.querySelectorAll(".note-links li")].at(-1)!.textContent).toBe("1 more");
  });

  it("sends one request for what links a record when two lists ask at once", async () => {
    const { server, store } = await open([{ id: "p1", title: "Trip", body: "Pack bags", updated_at: "2026-11-01T00:00:00Z" }], null);
    const from = server.state.requests.length;
    const asked = () => server.state.requests.slice(from).filter((r) => r.path === "/about").length;
    await Promise.all([linkedFrom(store, "aquamarine/note-p1"), linkedFrom(store, "aquamarine/note-p1")]);
    expect(asked()).toBe(1);
    await linkedFrom(store, "aquamarine/note-p1");
    expect(asked()).toBe(2);
  });

  it("lists a canvas's open tasks and the notes linking to it behind Linked, counting them, and a task done there drops the count", async () => {
    const board = { id: "c1", title: "Board", kind: "canvas", body: JSON.stringify({ nodes: [], edges: [] }), updated_at: "2026-11-01T00:00:00Z" };
    const server = fakeServer({
      pages: [board, { id: "p2", title: "Week", body: "See [[Board]]", links: ["Board"], updated_at: "2026-11-01T00:00:00Z" }],
      tasks: [
        { id: "t1", title: "Book the venue", status: "inbox", page_id: "c1", position: 1, tags: [] },
        { id: "t2", title: "Old one", status: "done", page_id: "c1", position: 2, tags: [] }
      ]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = pageScreen(store, nav, "c1");
    document.body.append(screen.el);
    onTestFinished(() => { screen.dispose!(); screen.el.remove(); });
    const button = await vi.waitFor(() => q<HTMLButtonElement>(screen.el, ".canvas-linked-button") ?? Promise.reject(new Error("no Linked button")));
    expect(button.getAttribute("aria-label")).toBe("Linked, 2");
    button.click();
    const list = await vi.waitFor(() => q<HTMLElement>(document.body, ".canvas-linked") ?? Promise.reject(new Error("not open")));
    await vi.waitFor(() => expect(linksIn(list, "Links here")).toEqual(["Week|note|See Board"]));
    q<HTMLButtonElement>(list, ".check-btn[aria-label='Mark ‘Book the venue’ done']").click();
    await vi.waitFor(() => expect(button.getAttribute("aria-label")).toBe("Linked, 1"));
  });

  it("shows no count on Linked for a canvas nothing links to", async () => {
    const { screen } = await open([{ id: "c1", title: "Board", kind: "canvas", body: JSON.stringify({ nodes: [], edges: [] }), updated_at: "2026-11-01T00:00:00Z" }], "c1");
    onTestFinished(() => { screen.dispose!(); screen.el.remove(); });
    const button = await vi.waitFor(() => q<HTMLButtonElement>(screen.el, ".canvas-linked-button") ?? Promise.reject(new Error("no Linked button")));
    expect(button.getAttribute("aria-label")).toBe("Linked");
    expect(button.querySelector(".canvas-count")).toBeNull();
  });

  it("puts the Publish globe in a canvas's header, as on a note", async () => {
    const { screen } = await open([{ id: "c1", title: "Board", kind: "canvas", body: JSON.stringify({ nodes: [], edges: [] }), updated_at: "2026-11-01T00:00:00Z" }], "c1");
    onTestFinished(() => { screen.dispose!(); screen.el.remove(); });
    await vi.waitFor(() => q<HTMLButtonElement>(screen.el, '.canvas-head button[aria-label="Publish"]') ?? Promise.reject(new Error("no Publish globe")));
  });

  it("gives a canvas page a level-one heading with the canvas title", async () => {
    const { screen } = await open([{ id: "c1", title: "Board", kind: "canvas", body: JSON.stringify({ nodes: [], edges: [] }), updated_at: "2026-11-01T00:00:00Z" }], "c1");
    onTestFinished(() => { screen.dispose!(); screen.el.remove(); });
    const heading = await vi.waitFor(() => q<HTMLElement>(screen.el, ".canvas-page h1") ?? Promise.reject(new Error("no h1")));
    expect(screen.el.querySelectorAll("h1")).toHaveLength(1);
    expect(heading.querySelector("textarea")!.value).toBe("Board");
  });

  it("makes a canvas, not a note, from a link to a missing .canvas file", async () => {
    const pages = [{ id: "p1", title: "Trip", body: "Plan on [[Board.canvas]]", links: ["Board.canvas"], updated_at: "2026-11-01T00:00:00Z" }];
    const { el, screen, store } = await open(pages, "p1");
    await showMode(screen, "Read");
    vi.mocked(nav.page).mockClear();
    vi.mocked(nav.newPage).mockClear();
    q<HTMLAnchorElement>(el, 'a.wikilink.missing[data-wiki="Board.canvas"]').click();
    const made = [...store.pages.values()].find((p) => p.title === "Board");
    expect(made?.kind).toBe("canvas");
    expect(nav.page).toHaveBeenCalledWith(made!.id);
    expect(nav.newPage).not.toHaveBeenCalled();
    screen.dispose!();
  });

  it("shows a sum's answer in read mode, as the editor does", async () => {
    const pages = [{ id: "p1", title: "Costs", body: "3 * 12.50 =\n\n```\n2 + 2 =\n```", updated_at: "2026-11-01T00:00:00Z" }];
    const { el, screen } = await open(pages, "p1");
    await showMode(screen, "Read");
    expect(q(el, ".prose p").textContent).toBe("3 * 12.50 = 37.5");
    expect(q(el, ".prose pre").textContent).toContain("2 + 2 =\n");
  });

  it("creates a new page once and moves the route to it", async () => {
    const { server, store, screen, el } = await open([], null, "Notes");
    expect(q(el, ".title-input").value).toBe("Notes");
    await showMode(screen, "Source");
    typeSource(el, "first");
    await wait(900);
    typeSource(el, "first and second");
    await wait(900);
    const posts = server.state.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/pages");
    expect(posts).toHaveLength(1);
    const route = (nav.replace as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
    expect(route).toMatch(/^page\/local-/);
    const id = store.serverId(route.slice("page/".length));
    expect([...store.pages.keys()]).toEqual([id]);
    expect(store.pages.get(id)?.body).toBe("first and second");
  });

  it("keeps an edit still on its timer when the window unloads", async () => {
    const { store, screen, el } = await open([{ id: "p1", title: "Home", body: "Hi", updated_at: "2026-11-01T10:00:00Z" }], "p1");
    type(q(el, ".title-input"), "Home base");
    window.dispatchEvent(new Event("pagehide"));
    // A reload never lets the request finish; the outbox is what survives it.
    expect(store.outbox.map((e) => ("attrs" in e ? e.attrs : e.kind))).toEqual([{ title: "Home base" }]);
    screen.dispose!();
  });

  it("gives the note one level 1 heading, its editable title", async () => {
    const { el } = await open([{ id: "plan", title: "Plan", body: "Some text", updated_at: "2026-11-01T10:00:00Z" }], "plan");
    const headings = [...el.querySelectorAll("h1, [role=heading][aria-level='1']")];
    expect(headings).toHaveLength(1);
    expect(headings[0].querySelector<HTMLTextAreaElement>("textarea[aria-label='Title']")!.value).toBe("Plan");
  });

  it("rewrites links to a note renamed from its title once the title field is left, not while it is typed", async () => {
    const { server, screen, el } = await open([
      { id: "plan", title: "Plan", body: "Back to [[Plan]]", links: ["Plan"], updated_at: "2026-11-01T10:00:00Z" },
      { id: "a", title: "A", body: "[[plan#Goals|the plan]] and `[[Plan]]`", links: ["plan"], updated_at: "2026-11-01T10:00:00Z" }
    ], "plan");
    const saved = (id: string) => (server.state.pages as { id: string; title: string; body: string }[]).find((p) => p.id === id)!;
    const title = q<HTMLTextAreaElement>(el, ".title-input");
    type(title, "Road");
    await wait(900);
    expect(saved("plan").title).toBe("Road");
    expect(saved("a").body).toBe("[[plan#Goals|the plan]] and `[[Plan]]`");

    type(title, "Roadmap");
    title.dispatchEvent(new FocusEvent("blur"));
    await vi.waitFor(() => expect(saved("a").body).toBe("[[Roadmap#Goals|the plan]] and `[[Plan]]`"));
    expect(saved("plan").title).toBe("Roadmap");
    screen.dispose!();
    await vi.waitFor(() => expect(saved("plan").body).toBe("Back to [[Roadmap]]"));
  });

  it("offers notes by title after [[, writes the chosen one as a link, and leaves [[ as typed on Escape", async () => {
    const { screen, el } = await open([
      { id: "n1", title: "Met", body: "", updated_at: "2026-11-03T10:00:00Z" },
      { id: "n2", title: "Packing list", body: "", updated_at: "2026-11-02T10:00:00Z" },
      { id: "n3", title: "Pack lunch", body: "", updated_at: "2026-11-01T10:00:00Z" },
      { id: "n4", title: "Trip", body: "", updated_at: "2026-11-01T10:00:00Z" }
    ], "n1");
    await showMode(screen, "Source");
    Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
    const view = source(el);
    view.focus();
    const key = (k: string) => view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    const options = () => [...document.querySelectorAll(".ref-picker .ref-option")].map((o) => o.textContent);
    const typeAtEnd = (text: string) => {
      const end = view.state.doc.length;
      view.dispatch({ changes: { from: end, insert: text }, selection: { anchor: end + text.length } });
    };

    typeAtEnd("See [[pac");
    await vi.waitFor(() => expect(options()).toEqual(["Packing list", "Pack lunch"]));
    key("ArrowDown");
    key("Enter");
    expect(view.state.doc.toString()).toBe("See [[Pack lunch]]");
    expect(document.querySelector(".ref-picker")).toBeNull();

    typeAtEnd(" and [[tr");
    await vi.waitFor(() => expect(options()).toEqual(["Trip"]));
    key("Escape");
    expect(document.querySelector(".ref-picker")).toBeNull();
    expect(view.state.doc.toString()).toBe("See [[Pack lunch]] and [[tr");
    screen.dispose!();
  });

  it("docks the [[ list above the toolbar on a touch screen instead of placing it at the caret", async () => {
    const matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query === "(pointer: coarse)", media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    onTestFinished(() => { window.matchMedia = matchMedia; });
    const { screen, el } = await open([
      { id: "n1", title: "Met", body: "", updated_at: "2026-11-03T10:00:00Z" },
      { id: "n2", title: "Trip", body: "", updated_at: "2026-11-01T10:00:00Z" }
    ], "n1");
    await showMode(screen, "Source");
    Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
    const view = source(el);
    view.focus();
    view.dispatch({ changes: { from: 0, insert: "See [[tr" }, selection: { anchor: 8 } });
    const picker = await vi.waitFor(() => {
      const p = document.querySelector<HTMLElement>(".ref-picker");
      expect(p?.textContent).toBe("Trip");
      return p!;
    });
    expect(picker.classList.contains("docked")).toBe(true);
    expect(picker.style.top).toBe("");
    screen.dispose!();
  });

  it("keeps a rename made elsewhere while the body has an unsaved edit", async () => {
    const { server, store, screen, el } = await open([{ id: "p1", title: "Home", body: "Hi", updated_at: "2026-11-01T10:00:00Z" }], "p1");
    await showMode(screen, "Source");
    typeSource(el, "Hi from here");
    await store.updatePage("p1", { title: "Base" });
    screen.shortcut!(new KeyboardEvent("keydown", { key: "s", ctrlKey: true }));
    await vi.waitFor(() => expect(store.pending).toBe(0));
    expect(server.state.pages.map((p: { title: string; body: string }) => [p.title, p.body])).toEqual([["Base", "Hi from here"]]);
    expect(q(el, ".title-input").value).toBe("Base");
    screen.dispose!();
  });

  it("shows no editor for a note whose text could not be loaded, and loads it on Try again", async () => {
    const server = fakeServer({ pages: [{ id: "p1", title: "Home", body: "Hi", updated_at: "2026-11-01T10:00:00Z" }] });
    let down = false;
    const fetch = (input: RequestInfo | URL, init?: RequestInit) => {
      if (down && /\/pages\/p1$/.test(new URL(String((input as Request).url || input), "https://s").pathname)) return Promise.reject(new TypeError("Failed to fetch"));
      return server.fetch(input, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    down = true;
    const screen = pageScreen(store, nav, "p1");
    document.body.append(screen.el);
    await vi.waitFor(() => expect(screen.el.querySelector(".load-failed")).not.toBeNull());
    expect(screen.el.querySelector(".title-input")).toBeNull();

    down = false;
    q<HTMLButtonElement>(screen.el, ".load-failed button").click();
    await vi.waitFor(() => expect(q(screen.el, ".title-input").value).toBe("Home"));
    expect(store.pages.get("p1")!.body).toBe("Hi");
    expect(store.outbox).toEqual([]);
    screen.dispose!();
  });

  it("keeps a body that arrives from another device mid-edit as a conflict copy", async () => {
    const { server, store, screen, el } = await open([{ id: "p1", title: "Home", body: "Hi", updated_at: "2026-11-01T10:00:00Z" }], "p1");
    await showMode(screen, "Source");
    typeSource(el, "Hi from here");
    const theirs = { ...server.state.pages.find((p: { id: string }) => p.id === "p1"), body: "Hi from there", updated_at: "2026-11-03T12:00:00Z" };
    server.state.pages = [theirs];
    server.change("Page", theirs);
    await store.sync();
    screen.dispose!();
    await vi.waitFor(() => expect(store.pending).toBe(0));
    expect(server.state.pages.map((p: { title: string; body: string }) => [p.title, p.body])).toEqual([["Home", "Hi from here"], ["Home (conflict copy)", "Hi from there"]]);
  });

  it.each([
    ["lines appended elsewhere", "Lunch\n", "Lunch\n\nNews: rain\n", "Lunch with Carl and Bo\n\nNews: rain\n"],
    ["a sentence written elsewhere in the same line", "Soup and bread\n", "Bring cash. Soup and bread\n", "Bring cash. Soup and bread with Carl and Bo\n"]
  ])("adds %s to text typed meanwhile, keeps what is typed next, and makes no conflict copy", async (_, started, elsewhere, merged) => {
    const typed = started.replace("\n", " with Carl\n");
    const { server, store, screen, el } = await open([{ id: "p1", title: "Home", body: started, updated_at: "2026-11-01T10:00:00Z" }], "p1");
    await showMode(screen, "Source");
    typeSource(el, typed);
    const theirs = { ...server.state.pages.find((p: { id: string }) => p.id === "p1"), body: elsewhere, updated_at: "2026-11-03T12:00:00Z" };
    server.state.pages = [theirs];
    server.change("Page", theirs);
    await store.sync();
    // The unsaved text stays as typed.
    expect(source(el).state.doc.toString()).toBe(typed);

    screen.shortcut!(new KeyboardEvent("keydown", { key: "s", ctrlKey: true }));
    await vi.waitFor(() => expect(saveState(el)).toBe("Saved"));
    // A keystroke after "Carl", whether or not the text from elsewhere is shown yet.
    source(el).dispatch({ changes: { from: source(el).state.doc.toString().indexOf("Carl") + "Carl".length, insert: " and Bo" } });
    await vi.waitFor(() => expect(saveState(el)).toBe("Saved"), { timeout: 3000 });
    await vi.waitFor(() => expect(store.pending).toBe(0));

    expect(server.state.pages.map((p: { title: string; body: string }) => [p.title, p.body])).toEqual([["Home", merged]]);
    await vi.waitFor(() => expect(source(el).state.doc.toString()).toBe(merged));
    screen.dispose!();
  });

  it("keeps a floating suggestion card open while its own content scrolls, and closes it when the page scrolls", async () => {
    const { screen, el } = await open([
      { id: "p1", title: "Trip", body: "Met Ada Lovelace.\n", updated_at: "2026-11-01T10:00:00Z" },
      { id: "p2", title: "Ada Lovelace", body: "", updated_at: "2026-11-01T10:00:00Z" }
    ], "p1");
    await showMode(screen, "Edit");
    await openDot(el, /Link Ada Lovelace/);
    const card = () => document.querySelector(".suggest-menu");
    expect(card()).not.toBeNull();

    card()!.firstElementChild!.dispatchEvent(new Event("scroll"));
    expect(card()).not.toBeNull();
    el.dispatchEvent(new Event("scroll"));
    expect(card()).toBeNull();
    screen.dispose!();
  });

  it("offers a known note's name outside code and links from a dot in both editors, and its menu writes the link", async () => {
    const body = "Met Ada Lovelace. See `Ada Lovelace` and [[Ada Lovelace]].\n\nThe party was on december 4th last year.\n";
    const { screen, el } = await open([
      { id: "p1", title: "Trip", body, updated_at: "2026-11-01T10:00:00Z" },
      { id: "p2", title: "Ada Lovelace", body: "", updated_at: "2026-11-01T10:00:00Z" }
    ], "p1");
    // jsdom does no layout; Link scrolls the rich editor to its selection.
    Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
    const unchecked = (host: string) => [...el.querySelectorAll(`${host} [spellcheck="false"]`)].map((s) => s.textContent);

    await showMode(screen, "Edit");
    await vi.waitFor(() => expect(matched(q(el, ".rich-host"))).toEqual(["Ada Lovelace"]));
    // No spell checker's mark on a name or a day phrase.
    expect(unchecked(".rich-host")).toEqual(["Ada Lovelace", "december 4th"]);
    // A press on the words only places the caret.
    q<HTMLElement>(el, ".rich-host [data-suggest]").click();
    expect(document.querySelector(".suggest-menu")).toBeNull();
    await openDot(el, /^Link Ada Lovelace$/);
    expect(q<HTMLElement>(panel(), "[role=group]").getAttribute("aria-label")).toBe("Ada Lovelace");
    expect(shownButtons()).toEqual(["Link", "Dismiss", "More options"]);
    q<HTMLButtonElement>(panel(), "[aria-label='More options']").click();
    expect(shownButtons().slice(3)).toEqual(["Open", "Find related"]);
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    q<HTMLElement>(el, ".rich-host .ProseMirror").dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(document.querySelector(".suggest-menu")).toBeNull();
    await openDot(el, /^Link Ada Lovelace$/);
    choose("Link");

    await showMode(screen, "Source");
    expect(source(el).state.doc.toString()).toBe("Met [[Ada Lovelace]]. See `Ada Lovelace` and [[Ada Lovelace]].\n\nThe party was on december 4th last year.\n");
    await vi.waitFor(() => expect(unchecked(".source-host")).toContain("december 4th"));
    typeSource(el, "See Ada Lovelace again.\n");
    await vi.waitFor(() => expect(matched(q(el, ".source-host"))).toEqual(["Ada Lovelace"]));
    expect(unchecked(".source-host")).toEqual(["Ada Lovelace"]);
    const press = (key: string, altKey = false) => source(el).contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key, altKey, bubbles: true, cancelable: true }));
    source(el).dispatch({ selection: { anchor: 6 } });
    press("Enter", true);
    expect(shownButtons()[0]).toBe("Link");
    press("Enter");
    expect(source(el).state.doc.toString()).toBe("See [[Ada Lovelace]] again.\n");
    screen.dispose!();
  });

  it("works out a sum at the end of its line in both editors, totals its section, counts a checklist's ticks, and Tab writes in the answer offered after =", async () => {
    const { screen, el } = await open([{ id: "p1", title: "Sums", body: "25*18+120\n\nfive apples cost 3\n\nCosts:\n- 2 * $3\n- $4\n\nOther:\n- $5\n- $1\n\n## Packing\n- [x] passport\n- [ ] hat\n", updated_at: "2026-11-01T10:00:00Z" }], "p1");
    // jsdom does no layout; the source editor measures its lines.
    Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
    const answers = (host: string) => [...el.querySelectorAll(`${host} .line-value:not(.line-total, .line-count)`)].map((s) => s.textContent);
    const ticks = (host: string) => [...el.querySelectorAll(`${host} .line-count`)].map((s) => s.textContent);
    const ghost = () => el.querySelector(".source-host .line-value-ghost")?.textContent ?? null;
    await showMode(screen, "Edit");
    await vi.waitFor(() => expect(answers(".rich-host")).toEqual(["= 570", "= $6.00"]));
    expect(ticks(".rich-host")).toEqual(["1/2"]);
    const total = q<HTMLButtonElement>(el, ".rich-host .line-total-button");
    expect(total.textContent).toBe("$10.00");
    total.click();
    expect([...total.parentElement!.querySelectorAll(".line-total-lines li")].map((li) => li.textContent)).toEqual(["2 * $3$6.00", "$4$4.00"]);
    // Amounts in two sections: the note's total sits above its first line.
    const noteRow = (host: string) => el.querySelector(`${host} .line-totals-note`)?.textContent ?? null;
    expect(noteRow(".rich-host")).toBe("$16.00");

    await showMode(screen, "Source");
    const view = source(el);
    await vi.waitFor(() => expect(noteRow(".source-host")).toBe("$16.00"));
    expect(ticks(".source-host")).toEqual(["1/2"]);
    expect([...el.querySelectorAll(".source-host .line-total-button")].map((b) => b.textContent)).toEqual(["$10.00", "$6.00"]);
    view.focus();
    const press = (key: string) => {
      const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      view.contentDOM.dispatchEvent(e);
      return e.defaultPrevented;
    };
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "5 km in mi =" }, selection: { anchor: 12 } });
    await vi.waitFor(() => expect(ghost()).toBe(" 3.11 mi"));
    expect(press("Tab")).toBe(true);
    expect(view.state.doc.toString()).toBe("5 km in mi = 3.11 mi");
    expect(ghost()).toBeNull();

    view.dispatch({ changes: { from: view.state.doc.length, insert: "\n2*3 =" }, selection: { anchor: view.state.doc.length + 6 } });
    await vi.waitFor(() => expect(ghost()).toBe(" 6"));
    press("Escape");
    await vi.waitFor(() => expect(ghost()).toBeNull());
    // Turned down, Tab is the editor's own again.
    press("Tab");
    expect(view.state.doc.toString()).not.toContain("= 6");
    screen.dispose!();
  });

  it("estimates a value per line for a note that asks for them, and counts a value only once it is confirmed", async () => {
    Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
    const server = fakeServer({ pages: [{ id: "p1", title: "Food", body: "---\nvalues: calories\n---\nLunch:\n- eggs\n- toast\n- $4.50\n", updated_at: "2026-11-01T10:00:00Z" }] });
    server.me.user.ai_enabled = true;
    const asked: AiSuggestionRequest[] = [];
    const KCAL: Record<string, number> = { eggs: 150, toast: 80 };
    let dropNextDecision = false;
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      if (dropNextDecision && init.method === "POST" && String(url).endsWith("/suggestion_decisions")) {
        dropNextDecision = false;
        return new Response(JSON.stringify({ error: "unavailable" }), { status: 503, headers: { "Content-Type": "application/json" } });
      }
      if (!String(url).endsWith("/ai/suggestions")) return server.fetch(url, init);
      const body = JSON.parse(String(init.body)) as AiSuggestionRequest;
      asked.push(body);
      const values = body.paragraphs.flatMap((p) => {
        const n = KCAL[p.text.replace(/^- /, "")];
        return n ? [{ paragraph_id: p.id, number: n, unit: "kcal", estimate: true }] : [];
      });
      return new Response(JSON.stringify({ suggestions: [], values }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const screen = pageScreen(store, nav, "p1");
    document.body.append(screen.el);
    await showMode(screen, "Edit");
    const labels = () => [...screen.el.querySelectorAll(".rich-host .line-value-ai")].map((s) => s.textContent);
    const total = () => screen.el.querySelector(".rich-host .line-total-button")?.textContent ?? null;
    // Lines already in the note are asked about; the amount is the note's own.
    await vi.waitFor(() => expect(labels()).toEqual(["~150 kcal", "~80 kcal"]), { timeout: 4000 });
    expect(asked).toHaveLength(1);
    expect(asked[0].values).toEqual({ preset: "calories", prompt: null, goal: null });
    expect(asked[0].paragraphs.map((p) => [p.text, p.context])).toEqual([["eggs", "Lunch:"], ["toast", "Lunch:"]]);
    // Estimates are not added up; the amount on its own line is.
    expect(total()).toBeNull();

    q<HTMLElement>(screen.el, ".rich-host .line-value-ai").click();
    choose("Confirm");
    await vi.waitFor(() => expect(server.state.decisions).toHaveLength(1));
    expect(server.state.decisions[0]).toMatchObject({ page_id: "p1", kind: "value", decision: "confirmed", data: { text: "eggs", number: 150, unit: "kcal" } });
    await vi.waitFor(() => expect(labels()).toEqual(["150 kcal", "~80 kcal"]));

    // A value typed over is kept as typed, in the same row as before.
    q<HTMLElement>(screen.el, ".rich-host .line-value-ai").click();
    type(q(panel(), ".sg-value-input"), "2*90");
    choose("Confirm");
    await vi.waitFor(() => expect(labels()).toEqual(["180 kcal", "~80 kcal"]));
    await vi.waitFor(() => expect(server.state.decisions[0]).toMatchObject({ decision: "typed", data: { number: 180, unit: "kcal" } }));
    expect(server.state.decisions).toHaveLength(1);

    // This one's first save fails; the next change saves it.
    dropNextDecision = true;
    screen.el.querySelectorAll<HTMLElement>(".rich-host .line-value-ai")[1].click();
    choose("Confirm");
    await vi.waitFor(() => expect(total()).toBe("260 kcal · $4.50"));
    // Asked once: answers and decisions are kept.
    expect(asked).toHaveLength(1);
    expect(server.state.decisions).toHaveLength(1);
    screen.el.querySelectorAll<HTMLElement>(".rich-host .line-value-ai")[1].click();
    type(q(panel(), ".sg-value-input"), "100");
    choose("Confirm");
    await vi.waitFor(() => expect(server.state.decisions).toEqual([
      expect.objectContaining({ data: expect.objectContaining({ text: "eggs" }) }),
      expect.objectContaining({ decision: "typed", data: expect.objectContaining({ text: "toast", number: 100 }) })
    ]));
    screen.dispose!();
  });

  it("keeps what was dismissed in a new note before its first save", async () => {
    Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
    vi.mocked(nav.replace).mockClear();
    const { server, screen, el } = await open([{ id: "p2", title: "Ada Lovelace", body: "", updated_at: "2026-11-01T10:00:00Z" }], null, "Trip");
    await showMode(screen, "Source");
    typeSource(el, "Met Ada Lovelace. ");
    await openDot(el, /Link Ada Lovelace/);
    choose("Dismiss");
    expect(matched(el)).toEqual([]);
    const undo = await vi.waitFor(() => q<HTMLButtonElement>(el, ".suggest-line-action") ?? Promise.reject(new Error("no Undo")));
    undo.click();
    await vi.waitFor(() => expect(matched(el)).toEqual(["Ada Lovelace"]));
    await openDot(el, /Link Ada Lovelace/);
    choose("Dismiss");
    expect(server.state.pages).toHaveLength(1);
    expect(matched(el)).toEqual([]);
    await vi.waitFor(() => expect(server.state.decisions).toHaveLength(1), { timeout: 3000 });
    const note = server.state.pages.find((p: { title: string }) => p.title === "Trip")!;
    expect(server.state.decisions[0]).toMatchObject({ page_id: note.id, decision: "dismissed", data: { text: "Ada Lovelace" } });
    typeSource(el, "Then met Ada Lovelace. ");
    await wait(50);
    expect(matched(el)).toEqual([]);
    vi.mocked(nav.replace).mockClear();
    screen.dispose!();
  });

  it("stores a dismissal on the server, and a note opened elsewhere leaves that suggestion out", async () => {
    const pages = [
      { id: "p8", title: "Trip", body: "Met Ada Lovelace.\n", updated_at: "2026-11-01T10:00:00Z" },
      { id: "p9", title: "Plans", body: "Call Ada Lovelace.\n", updated_at: "2026-11-01T10:00:00Z" },
      { id: "p2", title: "Ada Lovelace", body: "", updated_at: "2026-11-01T10:00:00Z" }
    ];
    const server = fakeServer({ pages });
    const device = async (id: string) => {
      const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
      await store.refresh();
      const screen = pageScreen(store, nav, id);
      document.body.append(screen.el);
      await showMode(screen, "Edit");
      return Object.assign(screen, { store });
    };
    const first = await device("p8");
    await openDot(first.el, /Link Ada Lovelace/);
    choose("Dismiss");
    await vi.waitFor(() => expect(server.state.decisions).toHaveLength(1));
    const [dismissal] = server.state.decisions;
    expect(dismissal).toMatchObject({ page_id: "p8", kind: "link", decision: "dismissed", data: { text: "Ada Lovelace" } });
    await wait(50);
    expect(matched(first.el)).toEqual([]);
    // Undo beside the paragraph takes it back, on the server too.
    const line = q<HTMLElement>(first.el, ".suggest-line");
    expect(line.textContent).toBe("Dismissed Undo");
    q<HTMLButtonElement>(line, ".suggest-line-action").click();
    await vi.waitFor(() => expect(matched(first.el)).toEqual(["Ada Lovelace"]));
    await vi.waitFor(() => expect(server.state.requests.some((r: { method: string; path: string }) => r.method === "DELETE" && r.path === `/pages/p8/suggestion_decisions/${dismissal.id}`)).toBe(true));
    await openDot(first.el, /Link Ada Lovelace/);
    choose("Dismiss");
    await vi.waitFor(() => expect(matched(first.el)).toEqual([]));
    // Show again, from the note's suggestion history.
    await openNoteMenu(first.el, "Suggestions", "History");
    const again = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent?.includes("Show again"))!);
    expect(again.textContent).toContain("Ada Lovelace");
    again.focus();
    again.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(matched(first.el)).toEqual(["Ada Lovelace"]));
    await vi.waitFor(() => expect(server.state.requests.some((r: { method: string; path: string }) => r.method === "DELETE" && r.path === `/pages/p8/suggestion_decisions/${dismissal.id}`)).toBe(true));
    first.dispose!();
    // The same words dismissed in another note, as another device left them.
    server.state.decisions.push({ ...dismissal, id: "d2", page_id: "p9" });
    const second = await device("p9");
    await wait(100);
    expect(matched(second.el)).toEqual([]);
    second.dispose!();
  });

  describe("the note's Suggestions choice", () => {
    // A checklist reads as a template, so Automatic keeps its plans quiet.
    const checklist = [{ id: "p1", title: "Release checklist", body: "Book the venue on friday 3pm\n", updated_at: "2026-11-01T10:00:00Z" }];
    const marks = matched;
    afterEach(() => localStorage.clear());

    it("sits in a short menu with no heading, explanation or checkbox, and shows Paused where the note reads as a template", async () => {
      const { screen, el } = await open(checklist, "p1");
      await showMode(screen, "Edit");
      const top = await openNoteMenu(el);
      expect([...top.querySelectorAll("[role=menuitem]")].map((m) => m.textContent)).toEqual(["Find and replaceCtrl+F", "Graph", "History", "Use as template", "Convert to", "Copy as", "Export", "SuggestionsPaused"]);
      expect(top.querySelectorAll("[role=group] > span, p, [role=menuitemcheckbox], [role=menuitemradio]")).toHaveLength(0);
      screen.dispose!();
    });

    it("suggests plans in a template note once Always is picked", async () => {
      const { screen, el } = await open(checklist, "p1");
      await showMode(screen, "Edit");
      await wait(100);
      expect(marks(el)).toEqual([]);
      const sub = await openNoteMenu(el, "Suggestions");
      const always = [...sub.querySelectorAll<HTMLElement>("[role=menuitemradio]")].find((m) => m.textContent === "Always")!;
      always.focus();
      always.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await vi.waitFor(() => expect(marks(el)).toContain("on friday 3pm"));
      screen.dispose!();
    });

    it("reads a note's Suggest anyway from before the menu changed as Always", async () => {
      localStorage.setItem("aquamarine.suggest-anyway.a1", JSON.stringify({ p1: true }));
      const { screen, el } = await open(checklist, "p1");
      await showMode(screen, "Edit");
      await vi.waitFor(() => expect(marks(el)).toContain("on friday 3pm"));
      const sub = await openNoteMenu(el, "Suggestions");
      expect(menus()[0].querySelector("[role=menuitem][aria-expanded=true]")?.textContent).toBe("SuggestionsAlways");
      expect(sub.querySelector("[role=menuitemradio][aria-checked=true]")?.textContent).toBe("Always");
      screen.dispose!();
    });
  });

  it("keeps an answer about words in the note on the server, beside those words, until it is dismissed", async () => {
    Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
    const server = fakeServer({ pages: [{ id: "p1", title: "Trip", body: "Book the ferry to Hydra.\n", updated_at: "2026-11-01T10:00:00Z" }] });
    server.me.user.ai_enabled = true;
    const ai = fakeAi(server, [], { reply: "About two hours." });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    await store.refresh();
    const screen = pageScreen(store, nav, "p1");
    document.body.append(screen.el);
    await showMode(screen, "Edit");

    expect(await askAbout(store, "p1", "ferry to Hydra", "How long is the crossing?")).toBe(true);
    await vi.waitFor(() => expect(server.state.comments[0].data).toMatchObject({ quote: "ferry to Hydra", question: "How long is the crossing?", answer: "About two hours." }), { timeout: 3000 });
    expect(ai.requests.find((r) => r.path === "/ai/runs")!.body).toMatchObject({ prompt: "How long is the crossing?", context: { selection: "ferry to Hydra", page_id: "p1" } });
    screen.dispose!();

    // Another session reads it back from the server.
    const again = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a2" }), { fetch: ai.fetch });
    await again.refresh();
    const reopened = pageScreen(again, nav, "p1");
    document.body.append(reopened.el);
    await showMode(reopened, "Edit");
    const row = await vi.waitFor(() => q<HTMLButtonElement>(reopened.el, ".sg-row[aria-label='How long is the crossing?']") ?? Promise.reject(new Error("no row")));
    row.click();
    expect(panel().textContent).toContain("About two hours.");
    expect(panel().textContent).toContain("ferry to Hydra");
    choose("Dismiss");
    await vi.waitFor(() => expect(server.state.comments).toEqual([]));
    await vi.waitFor(() => expect(reopened.el.querySelector(".sg-row[aria-label='How long is the crossing?']")).toBeNull());
    // A plain answer is kept beside the note, so the run's reply stays.
    expect(ai.requests.filter((r) => r.path.endsWith("/forget_reply"))).toEqual([]);
    reopened.dispose!();
    localStorage.clear();
  });

  it("suggests nothing in an encrypted workspace until suggestions are turned on, and never sends the line to be parsed", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const { id } = await encryptPages(server, store, "Ask Bob about it on Friday 3pm.\n");
    await store.loadPage(id);
    const screen = pageScreen(store, nav, id);
    document.body.append(screen.el);
    await showMode(screen, "Edit");
    await wait(100);
    expect(screen.el.querySelector("[data-suggest], .sg-dots .mark-dot")).toBeNull();
    saveSuggestions(store, true);
    await vi.waitFor(() => expect(matched(screen.el)).toEqual(["Bob", "on Friday 3pm"]));

    // A day opens its card straight away; the other kind is under More
    // options.
    await vi.waitFor(() => expect(screen.el.querySelector(".sg-dots .mark-dot")).not.toBeNull());
    const card = (kind: "event" | "task") => {
      pressDot(screen.el.querySelector<HTMLButtonElement>(".sg-dots .mark-dot")!, /Add (task|event)/);
      const label = `New ${kind}`;
      if (!panel().querySelector(`[aria-label='${label}']`)) choose(kind === "event" ? "Create event…" : "Create task…");
      const el = q<HTMLElement>(panel(), `[aria-label='${label}']`);
      expect(q<HTMLInputElement>(el, "input[aria-label=Title]").value).toBe("Ask Bob about it");
      return el;
    };

    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    q(card("event"), "input[aria-label=Title]").dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(document.querySelector(".suggest-menu")).toBeNull();
    expect(document.querySelector(".event-editor")).toBeNull();

    card("event");
    choose("Add event");
    card("task");
    choose("More…");
    const form = await vi.waitFor(() => {
      const f = document.querySelector<HTMLFormElement>(".task-editor form");
      expect(f).not.toBeNull();
      return f!;
    }, { timeout: 5000 });
    expect(q<HTMLTextAreaElement>(form, "#task-title").value).toBe("Ask Bob about it");
    form.requestSubmit();
    const created = () => server.state.requests.filter((r: { method: string; path: string }) => r.method === "POST" && (r.path === "/calendar_events" || r.path === "/tasks")) as { body: { title: string } }[];
    await vi.waitFor(() => expect(created().map((r) => r.body.title)).toEqual(["Ask Bob about it", "Ask Bob about it"]));
    expect(server.state.requests.filter((r: { path: string }) => r.path === "/parse")).toEqual([]);
    // Add puts a link to the event, by the server's id, in place of the
    // words its title came from; More… leaves the words.
    const event = server.state.events[0] as { id: string };
    await vi.waitFor(() => expect(q<HTMLElement>(screen.el, ".rich-host a.ref").dataset.ref).toBe(`aquamarine/event-${event.id}`));
    // Nothing of the Undo line is in the text.
    const words = () => q<HTMLElement>(screen.el, ".rich-host p").textContent;
    expect(words()).toBe("Ask Bob about it on Friday 3pm.");
    // "Added Undo" removes the event and puts the words back.
    const added = [...screen.el.querySelectorAll<HTMLElement>(".suggest-line")].find((l) => l.textContent?.startsWith("Added"))!;
    q<HTMLButtonElement>(added, ".suggest-line-action").click();
    await vi.waitFor(() => expect(server.state.events).toHaveLength(0));
    expect(screen.el.querySelector(".rich-host a.ref")).toBeNull();
    expect(words()).toBe("Ask Bob about it on Friday 3pm.");
    // What was done with them is sealed too, and opens again when read.
    const sent = server.state.decisions as Record<string, unknown>[];
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.filter((d) => typeof d.ciphertext !== "string" || "data" in d)).toEqual([]);
    const read = await store.api.suggestionDecisions(id);
    expect(read.filter((d) => d.locked || !d.data?.text.includes("Ask Bob"))).toEqual([]);

    saveSuggestions(store, false);
    await vi.waitFor(() => expect(screen.el.querySelector("[data-suggest], .sg-dots .mark-dot")).toBeNull());
    screen.dispose!();
    localStorage.clear();
  });

  // December 2026: Wed 16, Thu 17, Fri 18, Sat 19, Sun 20.
  it.each([
    ["Call Sam about the lease on Friday 19 Dec.", "on Friday 19 Dec", "Sat 19", "Friday", "Fri 18"],
    ["Ship the beta wed 17 dec then rest", "wed 17 dec", "Thu 17", "wed", "Wed 16"],
    ["Book the hall thurs 19 dec", "thurs 19 dec", "Sat 19", "thurs", "Thu 17"],
    ["Pick up the cake sun, dec 19", "sun, dec 19", "Sat 19", "sun", "Sun 20"]
  ])("keeps a written weekday that is not the date's as a second reading on the card: %s", async (line, words, read, wrote, other) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 14, 10, 0));
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const { id } = await encryptPages(server, store, `${line}\n`);
    await store.loadPage(id);
    const screen = pageScreen(store, nav, id);
    document.body.append(screen.el);
    await showMode(screen, "Edit");
    saveSuggestions(store, true);
    await vi.waitFor(() => expect(matched(screen.el)).toContain(words));
    await openDot(screen.el, /Add (task|event)/);
    if (!panel().querySelector("[aria-label='New task']")) choose("Create task…");
    const chips = () => [...q<HTMLElement>(panel(), "[aria-label='New task']").querySelectorAll<HTMLButtonElement>("button.sg-chip")].slice(0, 2).map((b) => b.textContent!.replace(/\s*·\s*/g, " · ").trim());
    // The date is kept as read, and the card says which weekday was written.
    expect(chips()).toEqual([`${read} · you wrote ${wrote}`, `or ${other} Dec`]);
    q<HTMLElement>(panel(), "[aria-label='New task']").querySelectorAll<HTMLButtonElement>("button.sg-chip")[1]!.click();
    await vi.waitFor(() => expect(chips()).toEqual([other, `or ${read} Dec`]));
    screen.dispose!();
    localStorage.clear();
    vi.useRealTimers();
  });

  it("asks the AI about changed paragraphs only, and links words it says are the same as an existing task", async () => {
    const server = fakeServer({
      pages: [{ id: "p1", title: "Trip", body: "Written before today.\n", updated_at: "2026-11-01T10:00:00Z" }],
      tasks: [
        { id: "t9", title: "Weekly review", status: "inbox", position: 1, tags: [] },
        { id: "long", title: "Slides ".repeat(43), status: "inbox", position: 2, tags: [] }
      ],
      // The first accept earns the trust offer.
      preferences: { trust_after: 1 }
    });
    server.me.user.ai_enabled = true;
    const asked: AiSuggestionRequest[] = [];
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      if (!String(url).endsWith("/ai/suggestions")) return server.fetch(url, init);
      const body = JSON.parse(String(init.body)) as AiSuggestionRequest;
      asked.push(body);
      const p = body.paragraphs[0];
      const at = p.text.indexOf("weekly review");
      const suggestion = { paragraph_id: p.id, span: [at, at + 13], kind: "task", fields: { title: "Weekly review" }, blanks: [], confidence: 0.8, label: "Task · Weekly review", same_as: { id: "t9", p: 0.85 } };
      return new Response(JSON.stringify({ suggestions: at < 0 ? [] : [suggestion] }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const screen = pageScreen(store, nav, "p1");
    document.body.append(screen.el);
    await wait(20);
    await showMode(screen, "Source");
    typeSource(screen.el, "Written before today.\nPrep slides for the weekly review.\n");

    const mark = await vi.waitFor(() => {
      const m = screen.el.querySelector<HTMLElement>(".source-host .suggest-ai");
      expect(m).not.toBeNull();
      return m!;
    });
    expect(mark.textContent).toBe("weekly review");
    expect(mark.getAttribute("spellcheck")).toBe("false");
    expect(asked.map((r) => r.paragraphs.map((p) => p.text))).toEqual([["Prep slides for the weekly review."]]);
    // The server refuses the request for a title over 200 characters.
    expect(asked[0].candidates?.map((c) => [c.id, c.title.length])).toEqual([["t9", 13], ["long", 200]]);

    dotNamed(screen.el, "Link to Weekly review").click();
    const card = q<HTMLElement>(panel(), "[aria-label='New task']");
    expect(card.textContent).toContain("Same as Weekly review");
    // Link is the card's primary action.
    expect(q<HTMLButtonElement>(card, ".sg-actions button").textContent).toBe("Link");
    choose("Link");
    expect(source(screen.el).state.doc.toString()).toBe("Written before today.\nPrep slides for the [weekly review](aquamarine:aquamarine/task-t9).\n");
    // Undo after the paragraph puts the words back. The same line offers
    // Auto for links once, which sets the member's tier when taken.
    const line = await vi.waitFor(() => {
      const found = [...screen.el.querySelectorAll<HTMLElement>(".suggest-line")].find((l) => l.textContent?.startsWith("Linked"));
      expect(found?.textContent).toBe("Linked Undo Do this without asking");
      return found!;
    });
    line.querySelectorAll<HTMLButtonElement>(".suggest-line-action")[1].click();
    await store.flush();
    expect((server.me.account.preferences as { suggest_tiers?: Record<string, string> }).suggest_tiers?.link).toBe("auto");
    const undo = await vi.waitFor(() => {
      const found = [...screen.el.querySelectorAll<HTMLElement>(".suggest-line")].find((l) => l.textContent === "Linked Undo");
      expect(found).toBeDefined();
      return q<HTMLButtonElement>(found!, ".suggest-line-action");
    });
    undo.click();
    await vi.waitFor(() => expect(source(screen.el).state.doc.toString()).toBe("Written before today.\nPrep slides for the weekly review.\n"));
    screen.dispose!();
    localStorage.clear();
  });

  it("keeps the create card open when the AI's answer arrives over its words", async () => {
    const server = fakeServer({ pages: [{ id: "p1", title: "Week", body: "", updated_at: "2026-11-01T10:00:00Z" }], tasks: [] });
    server.me.user.ai_enabled = true;
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      if (!String(url).endsWith("/ai/suggestions")) return server.fetch(url, init);
      const p = (JSON.parse(String(init.body)) as AiSuggestionRequest).paragraphs[0];
      await vi.waitFor(() => expect(document.querySelector(".suggest-menu [role=dialog]")).not.toBeNull(), { timeout: 8000 });
      const suggestion = { paragraph_id: p.id, span: [0, p.text.length], kind: "event", fields: { title: "Call the landlord", starts_at: "2026-11-20" }, blanks: ["time"], confidence: 0.8, label: "Event · Fri" };
      return new Response(JSON.stringify({ suggestions: [suggestion] }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    saveAutonomy(store, "task", "suggest");
    const screen = pageScreen(store, nav, "p1");
    document.body.append(screen.el);
    await wait(20);
    await showMode(screen, "Source");
    typeSource(screen.el, "Call the landlord on friday\n");
    await openDot(screen.el, /Add (task|event)/);
    if (!panel().querySelector("[aria-label='New event']")) choose("Create event…");
    await vi.waitFor(() => expect(screen.el.querySelector(".source-host .suggest-ai")).not.toBeNull(), { timeout: 8000 });
    expect(document.querySelector(".suggest-menu [aria-label='New event']")).not.toBeNull();
    screen.dispose!();
    localStorage.clear();
  }, 15000);

  it("names the AI's suggestions kept for Needs you by what Add would do, and leaves out one that is only a date", async () => {
    const page = (id: string, title: string) => ({ id, title, body: "", updated_at: "2026-11-01T10:00:00Z" });
    const server = fakeServer({ pages: [page("ask2", "Week"), page("ask3", "Trip budget")], tasks: [] });
    server.me.user.ai_enabled = true;
    const line = "Dentist 2pm, ask about Trip budget, start Packing list, 17 Jan 2027";
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      if (!String(url).endsWith("/ai/suggestions")) return server.fetch(url, init);
      const p = (JSON.parse(String(init.body)) as AiSuggestionRequest).paragraphs[0];
      const found = (kind: string, words: string, fields: object) => ({ paragraph_id: p.id, span: [p.text.indexOf(words), p.text.indexOf(words) + words.length], kind, fields, blanks: [], confidence: 0.9, owner: 1, label: `${kind} · title ___` });
      const suggestions = p.text === line ? [
        found("event", "Dentist 2pm", { title: "Dentist", starts_at: "2027-01-17T14:00" }),
        found("note", "Trip budget", { title: "Trip budget" }),
        found("note", "Packing list", { title: "Packing list" }),
        found("task", "17 Jan 2027", { title: "17 Jan 2027" })
      ] : [];
      return new Response(JSON.stringify({ suggestions }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    for (const kind of ["task", "event", "note", "link"] as const) saveAutonomy(store, kind, "ask");
    const screen = pageScreen(store, nav, "ask2");
    onTestFinished(() => localStorage.clear());
    document.body.append(screen.el);
    await wait(20);
    await showMode(screen, "Source");
    typeSource(screen.el, `${line}\n`);
    await vi.waitFor(() => expect(screen.el.querySelector(".source-host .suggest-ai")).not.toBeNull(), { timeout: 8000 });
    screen.dispose!();
    expect(askLater(store).map((a) => a.label).sort()).toEqual(["Add event “Dentist”", "Add note “Packing list”", "Link “Trip budget”"]);
  }, 15000);

  it.each([
    ["a task the device read", null, "Call the landlord on friday", "Link “Call the landlord”"],
    ["a task the AI read", "task", "Phone the landlord", "Link “Phone the landlord”"],
    ["an event the AI read", "event", "Phone the landlord", "Link “Phone the landlord”"],
    ["a new task", null, "Water the plants on friday", "Add task “Water the plants”"]
  ])("names %s for Needs you by its card's button", async (_, kind, line, label) => {
    const server = fakeServer({ pages: [{ id: "ask4", title: "Week", body: "", updated_at: "2026-11-01T10:00:00Z" }], tasks: [{ id: "t1", title: "Call the landlord", status: "inbox", position: 1, tags: [] }] });
    server.me.user.ai_enabled = !!kind;
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      if (!String(url).endsWith("/ai/suggestions")) return server.fetch(url, init);
      const p = (JSON.parse(String(init.body)) as AiSuggestionRequest).paragraphs[0];
      const suggestion = { paragraph_id: p.id, span: [0, line.length], kind, fields: { title: line }, blanks: [], confidence: 0.8, owner: 1, label: "", same_as: { id: "t1", p: 0.85 } };
      return new Response(JSON.stringify({ suggestions: p.text === line ? [suggestion] : [] }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    // With links off the card still links first.
    saveAutonomy(store, "link", "off");
    for (const k of ["task", "event"] as const) saveAutonomy(store, k, "ask");
    const screen = pageScreen(store, nav, "ask4");
    onTestFinished(() => localStorage.clear());
    document.body.append(screen.el);
    await wait(20);
    await showMode(screen, "Source");
    typeSource(screen.el, `${line}\n`);
    await openDot(screen.el, /./);
    expect(q<HTMLButtonElement>(panel(), ".sg-actions button").textContent).toBe(label.startsWith("Link") ? "Link" : "Add task");
    screen.dispose!();
    expect(askLater(store).map((a) => a.label)).toEqual([label]);
  }, 15000);

  it("keeps one of two tasks on the same day when the other is dismissed in Needs you, also once its sentence is edited", async () => {
    const server = fakeServer({ pages: [{ id: "ask5", title: "Week", body: "", updated_at: "2026-11-01T10:00:00Z" }], tasks: [] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    for (const kind of ["task", "event"] as const) saveAutonomy(store, kind, "ask");
    onTestFinished(() => localStorage.clear());
    const write = async (text: string, marks: string[]) => {
      const screen = pageScreen(store, nav, "ask5");
      document.body.append(screen.el);
      await wait(20);
      await showMode(screen, "Source");
      typeSource(screen.el, text);
      await vi.waitFor(() => expect(matched(screen.el)).toEqual(marks));
      screen.dispose!();
    };
    await write("Call the landlord on friday\n\nWater the plants on friday\n", ["on friday", "on friday"]);
    const titles = () => askLater(store).map((a) => a.about!.title);
    expect(titles()).toEqual(["Call the landlord", "Water the plants"]);
    dismissAskLater(store, askLater(store)[0]);
    expect(titles()).toEqual(["Water the plants"]);
    await store.flush();
    await write("Please call teh landlord on friday\n\nWater the plants on friday\n", ["on friday"]);
    expect(titles()).toEqual(["Water the plants"]);
  }, 15000);

  it("keeps a suggestion set to Ask that is unanswered when the note closes for Needs you, until dismissed there", async () => {
    // Its own note: a note's decisions are kept for the session, and the
    // dismissal would hide the day in later tests of "p1".
    const server = fakeServer({ pages: [{ id: "ask1", title: "Week", body: "", updated_at: "2026-11-01T10:00:00Z" }], tasks: [] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    saveAutonomy(store, "task", "ask");
    saveAutonomy(store, "event", "ask");
    const screen = pageScreen(store, nav, "ask1");
    onTestFinished(() => localStorage.clear());
    document.body.append(screen.el);
    await wait(20);
    await showMode(screen, "Source");
    typeSource(screen.el, "Call the landlord on friday\n");
    await vi.waitFor(() => expect(matched(screen.el)).toContain("on friday"));
    screen.dispose!();

    const [held, ...more] = askLater(store);
    expect(more).toEqual([]);
    expect(held).toMatchObject({ pageId: "ask1", text: "on friday", label: `Add ${held.kind} “Call the landlord”` });
    expect(needsCount(store)).toBe(1);
    dismissAskLater(store, held);
    await store.flush();
    expect(askLater(store)).toEqual([]);
    expect(server.state.decisions).toEqual([expect.objectContaining({ page_id: "ask1", kind: held.kind, decision: "dismissed" })]);

    // Rewording the sentence keeps it dismissed; another day does not.
    const again = pageScreen(store, nav, "ask1");
    document.body.append(again.el);
    await wait(20);
    await showMode(again, "Source");
    const marks = () => matched(again.el);
    typeSource(again.el, "Please call teh landlord friday\n");
    await wait(100);
    expect(marks()).toEqual([]);
    typeSource(again.el, "Please call teh landlord monday\n");
    await vi.waitFor(() => expect(marks()).toEqual(["monday"]));
    again.dispose!();
  }, 15000);

  it("files what is left of an encrypted note under its own workspace when it closes after a switch to a plain one", async () => {
    localStorage.clear();
    onTestFinished(() => localStorage.clear());
    for (const [k, v] of Object.entries({ server: "https://s", token: "tok", account: "a1" })) localStorage.setItem(k, v);
    const sealed = fakeServer();
    const plain = fakeServer({ pages: [{ id: "plain1", title: "Shopping", body: "", updated_at: "2026-11-01T10:00:00Z" }] });
    const both = [{ id: "a1", name: "Personal", onboarded: true }, { id: "a2", name: "Work", onboarded: true }];
    for (const server of [sealed, plain]) server.me.accounts = both;
    plain.me.account = { ...plain.me.account, ...both[1] };
    const store: Store = new Store(localStorage, { fetch: ((url: string, init?: RequestInit) => (store.accountId === "a2" ? plain : sealed).fetch(url, init)) as typeof fetch });
    onTestFinished(() => store.stop());
    await store.refresh();
    const { id } = await encryptPages(sealed, store, "Call the landlord on friday\n\nWater the plants on friday\n");
    for (const kind of ["task", "event"] as const) saveAutonomy(store, kind, "ask");
    saveSuggestions(store, true);
    await store.flush();
    const screen = pageScreen(store, nav, id);
    document.body.append(screen.el);
    await showMode(screen, "Source");
    await vi.waitFor(() => expect(matched(screen.el)).toEqual(["on friday", "on friday"]));

    const { late, dispose } = createRoot((dispose) => ({ dispose, late: suggestSource(store, nav, { pageId: () => id, self: () => [], open: () => {} }) }));
    onTestFinished(dispose);
    await vi.waitFor(() => expect(late.on()).toBe(true));

    await store.switchWorkspace("a2");
    await store.refresh();
    await keysFor(store).ready();
    for (const kind of ["task", "event"] as const) saveAutonomy(store, kind, "ask");
    screen.dispose!();
    late.count("task", "dismissed", { key: "local|date|landlord", text: "Call the landlord" });
    late.accepted.save([{ quote: "Ring the landlord", made: { type: "task", id: "t1" }, written: { title: "Ring the landlord" } }]);
    const other = pageScreen(store, nav, "plain1");
    document.body.append(other.el);
    await showMode(other, "Source");
    typeSource(other.el, "Buy milk on friday\n");
    await vi.waitFor(() => expect(matched(other.el)).toEqual(["on friday"]));
    other.dispose!();
    saveAccepted(store, "plain1", false, []);
    await wait(50);

    expect(askLater(store).map((a) => a.about!.title)).toEqual(["Buy milk"]);
    expect(localStorage.getItem("aquamarine.ask-later.a2")).toContain("Buy milk");
    expect(plain.state.decisions).toEqual([]);
    expect(Object.values({ ...localStorage }).join("\n")).not.toMatch(/landlord|plants/i);
    await store.switchWorkspace("a1");
    await store.refresh();
    expect(askLater(store).map((a) => [a.pageId, a.about!.title])).toEqual([[id, "Call the landlord"], [id, "Water the plants"]]);
    expect(late.accepted.load().map((a) => a.quote)).toEqual(["Ring the landlord"]);
    await vi.waitFor(() => expect(sealed.state.decisions).toEqual([expect.objectContaining({ page_id: id, decision: "dismissed", ciphertext: expect.any(String) })]));
    expect(JSON.stringify(sealed.state.decisions)).not.toMatch(/landlord/i);
  }, 20000);

  const LEAD_IN_LIST = "Written before today.\nnext week i need to:\n- pay rent\n- call the landlord friday\n- book flights\n";

  const LEAD_IN_TITLES: Record<string, [string, string]> = { "- pay rent": ["Pay rent", ""], "- call the landlord friday": ["Call the landlord", "2026-11-27"], "- book flights": ["Book flights", ""] };

  async function writeLeadInList(tasks: Autonomy, list = LEAD_IN_LIST, titles = LEAD_IN_TITLES) {
    const server = fakeServer({ pages: [{ id: "p1", title: "2026-11-16", body: "Written before today.\n", updated_at: "2026-11-01T10:00:00Z" }], tasks: [] });
    server.me.user.ai_enabled = true;
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      if (!String(url).endsWith("/ai/suggestions")) return server.fetch(url, init);
      const body = JSON.parse(String(init.body)) as AiSuggestionRequest;
      const suggestions = body.paragraphs.filter((p) => titles[p.text]).map((p) => {
        const [title, due_on] = titles[p.text];
        return { paragraph_id: p.id, span: [2, p.text.length], kind: "task", fields: { title, ...(due_on ? { due_on } : {}) }, blanks: due_on ? [] : ["due_on"], confidence: 0.8, label: "Task" };
      });
      return new Response(JSON.stringify({ suggestions }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    saveAutonomy(store, "task", tasks);
    const screen = pageScreen(store, nav, "p1");
    document.body.append(screen.el);
    await wait(20);
    await showMode(screen, "Source");
    typeSource(screen.el, list);
    return { server, store, screen };
  }

  it("on Auto makes a task of every checklist item under a lead-in, titled and linked by the words as typed", async () => {
    const list = "Written before today.\nrelease checklist:\n- [ ] merge the lazy chunk\n- [ ] check the bundle stays under 650kb\n- [ ] ask Sam to try sign in\n";
    // The model capitalises: one title copies the line, one rewords it.
    const { server, screen } = await writeLeadInList("auto", list, {
      "- [ ] merge the lazy chunk": ["Merge the lazy chunk", ""],
      "- [ ] check the bundle stays under 650kb": ["Check the bundle stays under 650 kB", ""]
    });
    await vi.waitFor(() => expect(server.state.tasks).toHaveLength(3), { timeout: 6000 });
    const body = await vi.waitFor(() => {
      const text = source(screen.el).state.doc.toString();
      expect(text.match(/\]\(aquamarine:aquamarine\/task-/g)).toHaveLength(3);
      return text;
    });
    for (const words of ["merge the lazy chunk", "check the bundle stays under 650kb", "ask Sam to try sign in"]) expect(body).toContain(`- [ ] [${words}](aquamarine:aquamarine/task-`);
    expect(server.state.tasks.map((t: { title: string }) => t.title).sort()).toEqual(["ask Sam to try sign in", "check the bundle stays under 650 kB", "merge the lazy chunk"]);
    screen.dispose!();
    localStorage.clear();
  }, 15000);

  it("adds each task under one lead-in on Auto, with one Undo line for them all", async () => {
    const { server, screen } = await writeLeadInList("auto");
    await vi.waitFor(() => expect(server.state.tasks.map((t: { title: string; due_on: string }) => [t.title, t.due_on]).sort()).toEqual([["book flights", "2026-11-23"], ["call the landlord", "2026-11-27"], ["pay rent", "2026-11-23"]]), { timeout: 6000 });
    const line = await vi.waitFor(() => {
      const l = [...screen.el.querySelectorAll<HTMLElement>(".suggest-line")];
      expect(l.map((x) => x.textContent)).toEqual(["Added 3 tasks Undo"]);
      return l[0];
    });
    await vi.waitFor(() => expect(source(screen.el).state.doc.toString()).not.toContain("- pay rent\n"));
    q<HTMLButtonElement>(line, ".suggest-line-action").click();
    await vi.waitFor(() => expect(server.state.tasks).toHaveLength(0));
    expect(source(screen.el).state.doc.toString()).toBe(LEAD_IN_LIST);
    await wait(100);
    expect(server.state.tasks).toHaveLength(0);
    screen.dispose!();
    localStorage.clear();
  }, 15000);

  // Typed one line at a time, each left before the next is written. The
  // model answers only the lines without typos; the device reads the rest.
  it.each([
    ["two items", ["- [ ] merge the lazy chunk", "- [ ] ask Sam to try sign in"], ["Added 2 tasks Undo"]],
    ["four items", ["- [ ] merge the lazy chunk", "- [ ] check the bundle", "- [ ] ask Sam to try sign in", "- [ ] write release notes"], ["Added 4 tasks Undo"]],
    ["a ticked item among them", ["- [x] book the room", "- [ ] merge the lazy chunk", "- [ ] ask Sam to try sign in"], ["Added 2 tasks Undo"]],
    ["a paragraph between two checklists", ["- [ ] merge the lazy chunk", "- [ ] check the bundle", "That's the release.", "- [ ] water the fig", "- [ ] call mum"], ["Added 2 tasks Undo", "Added 2 tasks Undo"]],
    ["typos in the items", ["- [ ] mrege teh lazy chnuk", "- [ ] aks Sma to try sigin", "- [ ] chekc the bundel"], ["Added 3 tasks Undo"]]
  ])("on Auto makes a task of every open box of a checklist typed item by item, under one Undo line per checklist: %s", async (_name, lines, said) => {
    const typo = (text: string) => /mrege|aks|chekc/.test(text);
    const server = fakeServer({ pages: [{ id: "p1", title: "2026-11-16", body: "Written before today.\n", updated_at: "2026-11-01T10:00:00Z" }], tasks: [] });
    server.me.user.ai_enabled = true;
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      if (!String(url).endsWith("/ai/suggestions")) return server.fetch(url, init);
      const body = JSON.parse(String(init.body)) as AiSuggestionRequest;
      const suggestions = body.paragraphs.filter((p) => p.text.startsWith("- [ ] ") && !typo(p.text)).map((p) => ({ paragraph_id: p.id, span: [6, p.text.length], kind: "task", fields: { title: p.text.slice(6) }, blanks: ["due_on"], confidence: 0.8, label: "Task" }));
      return new Response(JSON.stringify({ suggestions }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    saveAutonomy(store, "task", "auto");
    const screen = pageScreen(store, nav, "p1");
    onTestFinished(() => { screen.dispose!(); localStorage.clear(); });
    document.body.append(screen.el);
    await wait(20);
    await showMode(screen, "Source");
    const view = source(screen.el);
    typeSource(screen.el, "Written before today.\n");
    const open = lines.filter((l) => l.startsWith("- [ ] "));
    let made = 0;
    for (const line of lines) {
      view.dispatch({ changes: { from: view.state.doc.length, insert: `${line}\n` }, selection: { anchor: view.state.doc.length + line.length + 1 } });
      if (line.startsWith("- [ ] ")) made++;
      await vi.waitFor(() => expect(server.state.tasks).toHaveLength(made), { timeout: 6000 });
    }
    expect(server.state.tasks.map((t: { title: string }) => t.title).sort()).toEqual(open.map((l) => l.slice(6)).sort());
    await vi.waitFor(() => expect([...screen.el.querySelectorAll<HTMLElement>(".suggest-line")].map((x) => x.textContent).filter((t) => t?.startsWith("Added"))).toEqual(said));
    // The words stay as typed, each now a link to its task.
    const body = view.state.doc.toString();
    for (const line of open) expect(body).toContain(`- [ ] [${line.slice(6)}](aquamarine:aquamarine/task-`);
    expect(body).toContain(lines.find((l) => l.startsWith("- [x]")) ?? "Written before today.");

    q<HTMLButtonElement>(screen.el, ".suggest-line .suggest-line-action").click();
    const first = said.length > 1 ? 2 : open.length;
    await vi.waitFor(() => expect(server.state.tasks).toHaveLength(open.length - first));
    // An Undo of what Auto made sets tasks to Ask.
    expect((store.preferences.suggest_tiers as Record<string, string>).task).toBe("ask");
  }, 60000);

  // Source editor where Auto has made and linked "pay rent" and "book flights".
  async function autoTwoTasks() {
    const server = fakeServer({ pages: [{ id: "p1", title: "2026-11-16", body: "Written before today.\n", updated_at: "2026-11-01T10:00:00Z" }], tasks: [] });
    server.me.user.ai_enabled = true;
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      if (!String(url).endsWith("/ai/suggestions")) return server.fetch(url, init);
      const body = JSON.parse(String(init.body)) as AiSuggestionRequest;
      const suggestions = body.paragraphs.filter((p) => p.text.startsWith("- [ ] ")).map((p) => ({ paragraph_id: p.id, span: [6, p.text.length], kind: "task", fields: { title: p.text.slice(6) }, blanks: ["due_on"], confidence: 0.8, label: "Task" }));
      return new Response(JSON.stringify({ suggestions }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    saveAutonomy(store, "task", "auto");
    const screen = pageScreen(store, nav, "p1");
    onTestFinished(() => { screen.dispose!(); localStorage.clear(); document.getElementById("note")?.remove(); });
    document.body.append(screen.el);
    await wait(20);
    await showMode(screen, "Source");
    const view = source(screen.el);
    const typed = "- [ ] pay rent\n- [ ] book flights\n";
    view.dispatch({ changes: { from: view.state.doc.length, insert: typed }, selection: { anchor: view.state.doc.length + typed.length } });
    for (const words of ["pay rent", "book flights"]) await vi.waitFor(() => expect(view.state.doc.toString()).toContain(`[${words}](aquamarine:aquamarine/task-`), { timeout: 6000 });
    await store.flush();
    expect(server.state.tasks.map((t: { title: string }) => t.title).sort()).toEqual(["book flights", "pay rent"]);
    const linked = () => (view.state.doc.toString().match(/aquamarine:aquamarine\/task-/g) ?? []).length;
    const added = () => [...screen.el.querySelectorAll<HTMLElement>(".suggest-line")].map((x) => x.textContent).filter((t) => t?.startsWith("Added"));

    await vi.waitFor(() => expect(added()).toEqual(["Added 2 tasks Undo"]));
    const undoAll = async () => {
      for (let i = 0; i < 6 && linked(); i++) { undo(view); await wait(50); }
      expect(linked()).toBe(0);
      expect(view.state.doc.toString()).toContain("- [ ] pay rent\n- [ ] book flights");
    };
    return { server, store, screen, view, linked, added, undoAll };
  }

  it.each([
    ["a redo in the editor", "redo"],
    ["Undo on the notice", "notice"]
  ] as const)("removes Auto's tasks when an editor undo takes their links out, and makes them again with %s", async (_name, back) => {
    const { server, store, view, linked, added, undoAll } = await autoTwoTasks();
    await undoAll();
    await vi.waitFor(async () => { await store.flush(); expect(server.state.tasks).toHaveLength(0); });
    await vi.waitFor(() => expect(added()).toEqual([]));
    expect(document.getElementById("note")?.textContent).toMatch(/^Removed \d tasks?/);

    if (back === "redo") for (let i = 0; i < 6 && linked() < 2; i++) { redo(view); await wait(50); }
    else q<HTMLButtonElement>(document.getElementById("note")!, "button").click();
    await vi.waitFor(async () => {
      await store.flush();
      expect(server.state.tasks.map((t: { title: string }) => t.title).sort()).toEqual(["book flights", "pay rent"]);
      const ids = [...view.state.doc.toString().matchAll(/aquamarine:aquamarine\/task-([\w-]+)/g)].map((m) => m[1]).sort();
      expect(ids).toEqual(server.state.tasks.map((t: { id: string }) => t.id).sort());
    }, { timeout: 6000 });
    await vi.waitFor(() => expect(added().length).toBeGreaterThan(0));
  }, 60000);

  it.each([
    ["ticked", (store: Store, id: string) => store.completeTask(id)],
    ["renamed", (store: Store, id: string) => store.updateTask(id, { title: "pay the rent" })],
    ["given notes", (store: Store, id: string) => store.updateTask(id, { notes: "landlord wants cash" })],
    ["not on this device", async (store: Store, id: string) => { store.tasks.delete(id); }],
    ["given a subtask on another device", async (_store: Store, id: string, tasks: unknown[]) => { tasks.push({ id: "s1", title: "Mine", status: "inbox", parent_id: id }); }]
  ] as const)("keeps an Auto task that was %s when an editor undo takes its link out", async (_name, change) => {
    const { server, store, undoAll } = await autoTwoTasks();
    const rent = server.state.tasks.find((t: { title: string }) => t.title === "pay rent").id as string;
    await change(store, rent, server.state.tasks);
    await store.flush();
    const kept = server.state.tasks.map((t: { id: string; title: string }) => t).filter((t: { title: string }) => t.title !== "book flights").map((t: { id: string }) => t.id);

    await undoAll();
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toMatch(/^Removed 1 task(?!s)/));
    await store.flush();
    expect(server.state.tasks.map((t: { id: string }) => t.id)).toEqual(kept);
    expect(kept).toContain(rent);
  }, 60000);

  it("makes no second task when the server refuses to delete Auto's offline and its notice's Undo is pressed", async () => {
    const { server, store, linked, undoAll } = await autoTwoTasks();
    const titles = () => server.state.tasks.map((t: { title: string }) => t.title).sort();
    const rent = server.state.tasks.find((t: { title: string }) => t.title === "pay rent").id as string;
    server.state.down = true;
    await undoAll();
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toMatch(/^Removed 2 tasks/));
    const again = q<HTMLButtonElement>(document.getElementById("note")!, "button");
    server.state.tasks.push({ id: "s1", title: "Mine", status: "inbox", parent_id: rent });
    await store.flush();
    server.state.down = false;
    await store.flush();
    expect(titles()).toEqual(["Mine", "pay rent"]);
    again.click();
    await vi.waitFor(() => expect(linked()).toBe(2), { timeout: 6000 });
    await store.flush();
    expect(titles()).toEqual(["Mine", "book flights", "pay rent"]);
  }, 60000);

  it("keeps an Auto task that another device gave a subtask when Undo on the line takes the others back", async () => {
    const { server, store, screen } = await autoTwoTasks();
    const refused = vi.fn();
    store.addEventListener("refused", (e) => refused((e as CustomEvent<string>).detail));
    const rent = server.state.tasks.find((t: { title: string }) => t.title === "pay rent").id as string;
    server.state.tasks.push({ id: "s1", title: "Mine", status: "inbox", parent_id: rent });
    q<HTMLButtonElement>(screen.el, ".suggest-line-action").click();
    await vi.waitFor(() => expect(refused).toHaveBeenCalledWith("This was edited after the change, so undo would lose that edit."));
    await store.flush();
    expect(server.state.tasks.map((t: { title: string }) => t.title).sort()).toEqual(["Mine", "pay rent"]);
    expect(document.getElementById("note")?.textContent ?? "").not.toContain("Retry");
  }, 60000);

  it("offers the tasks under one lead-in as one card, and adds only the rows left checked", async () => {
    // jsdom lays nothing out, so each line is given its own height.
    const laidOut = vi.spyOn(EditorView.prototype, "coordsAtPos").mockImplementation(function (this: EditorView, pos) {
      const top = this.state.doc.lineAt(pos).number * 40;
      return { left: 10, right: 11, top, bottom: top + 16 };
    });
    onTestFinished(() => laidOut.mockRestore());
    const { server, screen } = await writeLeadInList("suggest");

    await vi.waitFor(() => expect(screen.el.querySelectorAll(".sg-dots .mark-dot")).toHaveLength(3));
    [...screen.el.querySelectorAll<HTMLButtonElement>(".sg-dots .mark-dot")].find((d) => d.ariaLabel!.startsWith("Add task: pay rent, due "))!.click();
    const card = q<HTMLElement>(panel(), "[aria-label='Create 3 tasks for next week']");
    const rows = [...card.querySelectorAll("li")];
    expect(rows.map((r) => q(r, "span[title]").textContent)).toEqual(["pay rent", "call the landlord", "book flights"]);
    q<HTMLInputElement>(rows[2], "input").click();
    expect(shownButtons()).toContain("Add 2");
    choose("Add 2");
    const created = () => server.state.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/tasks") as { body: { title: string; due_on?: string } }[];
    await vi.waitFor(() => expect(created().map((r) => [r.body.title, r.body.due_on])).toEqual([["pay rent", "2026-11-23"], ["call the landlord", "2026-11-27"]]));
    await vi.waitFor(() => expect(screen.el.querySelectorAll(".source-host .suggest-ai")).toHaveLength(1));
    screen.dispose!();
    localStorage.clear();
  });

  it("leaves out of the grouped card's Add a task made elsewhere since it opened, and says so", async () => {
    const { server, store, screen } = await writeLeadInList("suggest");
    await vi.waitFor(() => expect(screen.el.querySelectorAll(".source-host .suggest-ai")).toHaveLength(3));
    q<HTMLButtonElement>(screen.el, ".sg-dots .mark-dot").click();
    if (!shownButtons().includes("Add 3")) choose("Create 3 tasks for next week…");
    await store.createTask({ title: "pay rent" });
    choose("Add 3");
    const titles = () => server.state.tasks.map((t: { title: string }) => t.title.toLowerCase());
    await vi.waitFor(() => expect(titles()).toContain("book flights"));
    expect(titles()).toEqual(["pay rent", "call the landlord", "book flights"]);
    expect(document.body.textContent).toContain("Added 2 of 3. The rest were already added.");
    clearNote();
    screen.dispose!();
    localStorage.clear();
  });

  // Auto only applies away from the paragraph being written, so the caret
  // ends on the empty line after it.
  const write = (el: Element, text: string) => {
    const view = source(el);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: text.length } });
  };

  // Writes `line`, with tasks on Auto. The AI reads a line starting "Call
  // Sam" as a task titled with its words, and "Ring Sam re the lease." as
  // "Call Sam about the lease".
  async function autoWrite(tasks: object[] = [], line = "Call Sam about the lease.") {
    const server = fakeServer({ pages: [{ id: "p1", title: "Trip", body: "", updated_at: "2026-11-01T10:00:00Z" }], tasks });
    server.me.user.ai_enabled = true;
    const asked: string[] = [];
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      if (!String(url).endsWith("/ai/suggestions")) return server.fetch(url, init);
      const body = JSON.parse(String(init.body)) as AiSuggestionRequest;
      asked.push(...body.paragraphs.map((p) => p.text));
      const suggestions = body.paragraphs.filter((p) => p.text.startsWith("Call Sam") || p.text.startsWith("Ring Sam")).map((p) => ({ paragraph_id: p.id, span: [0, p.text.length - 1], kind: "task", fields: { title: p.text.startsWith("Ring Sam") ? "Call Sam about the lease" : p.text.slice(0, -1) }, blanks: [], confidence: 0.97, label: "Task" }));
      return new Response(JSON.stringify({ suggestions }), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    saveAutonomy(store, "task", "auto");
    const screen = pageScreen(store, nav, "p1");
    document.body.append(screen.el);
    await wait(20);
    await showMode(screen, "Source");
    write(screen.el, `${line}\n`);
    return { server, screen, asked, store };
  }

  async function autoTask() {
    const { server, screen, asked, store } = await autoWrite();
    const line = await vi.waitFor(() => {
      const l = screen.el.querySelector<HTMLElement>(".suggest-line");
      expect(l?.textContent).toContain("Added automatically");
      return l!;
    });
    expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(["Call Sam about the lease"]);
    return { server, screen, line, asked, store };
  }

  // Words that name the task without its title's words: nothing to link.
  it("neither adds nor offers a task whose title is already open", async () => {
    const { server, screen, asked } = await autoWrite([{ id: "t1", title: "call sam about the lease ", status: "inbox", position: 1, tags: [] }], "Ring Sam re the lease.");
    await vi.waitFor(() => expect(asked).toContain("Ring Sam re the lease."), { timeout: 6000 });
    await wait(50);
    expect(screen.el.querySelector(".suggest-ai, .suggest-line")).toBeNull();
    expect(server.state.tasks.map((t: { id: string }) => t.id)).toEqual(["t1"]);
    screen.dispose!();
    localStorage.clear();
  }, 15000);

  it("adds a task on Auto once, and an edited sentence offers to update it instead of adding a second", async () => {
    const { server, screen, asked } = await autoTask();
    write(screen.el, "Call Sam about the new lease.\n");
    await vi.waitFor(() => expect(asked).toContain("Call Sam about the new lease."), { timeout: 6000 });
    const dot = await vi.waitFor(() => {
      const d = screen.el.querySelector<HTMLElement>(".sg-dots .mark-dot[data-kind=outdated]");
      expect(d?.ariaLabel).toBe("Update task: Call Sam about the new lease");
      return d!;
    });
    dot.click();
    expect(shownButtons()[0]).toBe("Update task");
    expect(server.state.tasks).toHaveLength(1);
    screen.dispose!();
    localStorage.clear();
  }, 15000);

  it.each([
    ["30 seconds", async () => { vi.advanceTimersByTime(30000); }],
    ["an edit of its paragraph", async (view: EditorView) => {
      const { to } = view.state.doc.line(1);
      view.focus();
      view.dispatch({ changes: { from: to, insert: " Then lunch." }, selection: { anchor: to + 12 } });
    }]
  ])("says what Auto added once, and keeps its Undo behind the paragraph's dot after %s", async (_name, pass) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    onTestFinished(() => { vi.useRealTimers(); localStorage.clear(); });
    const { server, screen, line } = await autoTask();
    const view = source(screen.el);
    await vi.waitFor(() => expect(view.state.doc.toString()).toContain("](aquamarine:"));
    const said = () => [...screen.el.querySelectorAll(".sg-dots ~ [role=status]")].map((s) => s.textContent).filter(Boolean);
    expect(said()).toEqual(["Added automatically: Call Sam about the lease"]);
    // An edit elsewhere leaves it beside its words.
    view.dispatch({ changes: { from: view.state.doc.length, insert: "\nMore walks.\n" } });
    await wait(700);
    expect(line.isConnected).toBe(true);
    expect(screen.el.querySelector(".sg-dots .mark-dot")).toBeNull();

    await pass(view);
    const dot = await vi.waitFor(() => dotNamed(screen.el, "Added automatically: Call Sam about the lease") ?? Promise.reject(new Error("no dot")));
    expect(screen.el.querySelector(".suggest-line-action")).toBeNull();
    dot.click();
    expect(shownButtons()).toEqual(["Undo"]);
    choose("Undo");
    await vi.waitFor(() => expect(server.state.tasks).toHaveLength(0));
    expect(view.state.doc.toString()).toContain("Call Sam about the lease.");
    expect(view.state.doc.toString()).not.toContain("aquamarine:");
    screen.dispose!();
  }, 15000);

  it("links the words to a task added on Auto, and Undo removes the task and puts the words back, for good", async () => {
    const { server, screen, line, store, asked } = await autoTask();
    const task = server.state.tasks[0] as { id: string };
    await vi.waitFor(() => expect(source(screen.el).state.doc.toString()).toBe(`[Call Sam about the lease](aquamarine:aquamarine/task-${task.id}).\n`));
    q<HTMLButtonElement>(line, ".suggest-line-action").click();
    await vi.waitFor(() => expect(server.state.tasks).toHaveLength(0));
    expect(source(screen.el).state.doc.toString()).toBe("Call Sam about the lease.\n");
    screen.dispose!();
    // Opened again: the kept answer is offered, not added a second time.
    await vi.waitFor(() => expect(server.state.pages.find((p: { id: string }) => p.id === "p1").body).toBe("Call Sam about the lease.\n"));
    const sent = asked.length;
    const again = pageScreen(store, nav, "p1");
    document.body.append(again.el);
    await wait(20);
    await showMode(again, "Source");
    await vi.waitFor(() => expect([...again.el.querySelectorAll(".sg-dots .mark-dot")].map((d) => d.ariaLabel)).toEqual(["Add task: Call Sam about the lease"]));
    await wait(100);
    expect(server.state.tasks).toHaveLength(0);
    expect(asked).toHaveLength(sent);
    again.dispose!();
    localStorage.clear();
  });

  it("leaves the words of an open card to the person, so Add makes the only task", async () => {
    const { server, screen } = await autoWrite();
    const view = source(screen.el);
    view.focus();
    view.dispatch({ selection: { anchor: 5 } });
    const dot = await vi.waitFor(() => dotNamed(screen.el, "Add task: Call Sam about the lease") ?? Promise.reject(new Error("no dot")), { timeout: 6000 });
    dot.click();
    // With the focus in the card, the caret has left the line, which is when Auto acts.
    const add = [...panel().querySelectorAll("button")].find((b) => b.textContent === "Add task")!;
    add.focus();
    await wait(100);
    add.click();
    await vi.waitFor(() => expect(view.state.doc.toString()).toContain("](aquamarine:aquamarine/task-"));
    expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(["Call Sam about the lease"]);
    screen.dispose!();
    localStorage.clear();
  }, 15000);

  // A second window with the same note open gets the line this way.
  it.each(["Edit", "Source"] as const)("adds nothing on Auto from a line written elsewhere: %s", async (mode) => {
    const { screen, store } = await writeTodo(undefined, "");
    await showMode(screen, mode);
    await store.flush();
    // The caret is on the first line.
    await store.updatePage("p1", { body: "This week\n\ncall the landlord on friday\n" });
    await vi.waitFor(() => expect(matched(screen.el)).toContain("on friday"));
    await wait(50);
    expect(store.tasks.size).toBe(0);
    screen.dispose!();
    localStorage.clear();
  });

  async function writeTodo(tasks?: Autonomy, line = "call the landlord on friday") {
    // On a real Thursday or Friday, the label for "friday" is "Tomorrow" or "Today".
    if (!vi.isFakeTimers()) {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 11, 14, 10, 0) });
      onTestFinished(() => { vi.useRealTimers(); });
    }
    const server = fakeServer({ pages: [{ id: "p1", title: "Week", body: "", updated_at: "2026-11-01T10:00:00Z" }], tasks: [] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    if (tasks) saveAutonomy(store, "task", tasks);
    const screen = pageScreen(store, nav, "p1");
    document.body.append(screen.el);
    await wait(20);
    await showMode(screen, "Source");
    write(screen.el, `${line}\n`);
    return { server, store, screen };
  }

  // Opens the task card of the first line with a Friday.
  async function openFriday(el: Element) {
    await openDot(el, /Add (task|event).* Fri\b/);
    if (!shownButtons().includes("Add task")) choose("Create task…");
  }

  it("adds a task under the title typed on the card, though one of that title is open", async () => {
    const { server, store, screen } = await writeTodo("suggest");
    await store.createTask({ title: "ring the agent" });
    await openFriday(screen.el);
    type(q(panel(), ".sg-title"), "ring the agent");
    choose("Add task");
    await vi.waitFor(() => expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(["ring the agent", "ring the agent"]));
    screen.dispose!();
    localStorage.clear();
  });

  // Another window with the note open links the words of the card here.
  it.each([
    ["before Add", ["Call the landlord"]],
    ["while Add waits for the server", ["Call the landlord", "ring the agent"]]
  ])("never puts a link inside a link written elsewhere %s", async (when, tasks) => {
    const { server, store, screen } = await writeTodo("suggest");
    await openFriday(screen.el);
    type(q(panel(), ".sg-title"), "ring the agent");
    const first = await store.createTask({ title: "Call the landlord" });
    await store.flush();
    // The note takes no text from elsewhere until its own is saved.
    await vi.waitFor(() => expect(server.state.pages[0].body).toBe("call the landlord on friday\n"));
    const linked = `[call the landlord](aquamarine:aquamarine/task-${store.serverId(first.id)}) on friday\n`;
    let release = () => {};
    if (when !== "before Add") {
      server.state.hold = new Promise<void>((done) => { release = done; });
      choose("Add task");
    }
    void store.updatePage("p1", { body: linked });
    await vi.waitFor(() => expect(source(screen.el).state.doc.toString()).toBe(linked));
    if (when === "before Add") {
      choose("Add task");
      expect(document.body.textContent).toContain("Already in Lists");
    }
    server.state.hold = null;
    release();
    await vi.waitFor(() => expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(tasks));
    await store.flush();
    await wait(50);
    expect(server.state.tasks).toHaveLength(tasks.length);
    expect(source(screen.el).state.doc.toString()).toBe(linked);
    clearNote();
    screen.dispose!();
    localStorage.clear();
  }, 15000);

  it.each([
    ["was finished", ""],
    ["was for an earlier Friday", "2026-01-02"]
  ])("adds a task from words written again after their first task %s", async (_, due_on) => {
    const { server, store, screen } = await writeTodo("suggest", "");
    const first = await store.createTask({ title: "Ring the landlord", ...(due_on ? { due_on } : {}) });
    // Saved by another window, which made the first task.
    saveAccepted(store, "p1", false, [{ quote: "call the landlord on friday", made: { type: "task", id: first.id }, written: { title: "Ring the landlord", due_on } }]);
    window.dispatchEvent(new Event("storage"));
    if (!due_on) await store.completeTask(first.id);
    await store.flush();
    write(screen.el, "call the landlord on friday\n");
    await openFriday(screen.el);
    choose("Add task");
    await vi.waitFor(() => expect(server.state.tasks).toHaveLength(2));
    screen.dispose!();
    localStorage.clear();
  });

  it("adds a task the AI finds in words written again after their first task was finished", async () => {
    const { server, store, screen } = await autoTask();
    await store.flush();
    screen.dispose!();
    await store.completeTask(server.state.tasks[0].id);
    const again = pageScreen(store, nav, "p1");
    document.body.append(again.el);
    await wait(20);
    await showMode(again, "Source");
    write(again.el, "Call Sam about the lease.\n");
    await vi.waitFor(() => expect(server.state.tasks).toHaveLength(2), { timeout: 6000 });
    again.dispose!();
    localStorage.clear();
  }, 15000);

  it("keeps Auto off a line whose card was opened, when the same day is written above it", async () => {
    const { server, screen } = await writeTodo(undefined, "");
    const view = source(screen.el);
    view.focus();
    // With the caret in its line, Auto waits.
    view.dispatch({ changes: { from: 0, insert: "call the landlord on friday\n" }, selection: { anchor: 4 } });
    await openFriday(screen.el);
    panel().querySelector("[role=dialog]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    const text = "pay rent on friday\n\ncall the landlord on friday\n";
    view.dispatch({ changes: { from: 0, insert: text.slice(0, 20) }, selection: { anchor: text.length } });
    await vi.waitFor(() => expect(server.state.tasks).not.toHaveLength(0));
    await wait(100);
    expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(["pay rent"]);
    screen.dispose!();
    localStorage.clear();
  });

  it.each([
    ["under another title", () => type(q(panel(), ".sg-title"), "ring the agent")],
    ["due on another day", () => {
      q<HTMLButtonElement>(panel(), "[aria-label^='Change due date']").click();
      const due = q<HTMLInputElement>(panel(), ".sg-chip-input");
      due.value = "2030-01-01";
      due.dispatchEvent(new Event("change", { bubbles: true }));
    }]
  ])("offers nothing more from a day whose task, %s, waits to be sent", async (_, change) => {
    const { server, store, screen } = await writeTodo("suggest", "call the landlord on friday\n\npay rent on monday");
    await openFriday(screen.el);
    change();
    await store.flush();
    let release!: () => void;
    server.state.hold = new Promise<void>((done) => { release = done; });
    choose("Add task");
    screen.dispose!();
    const again = pageScreen(store, nav, "p1");
    document.body.append(again.el);
    await wait(20);
    await showMode(again, "Source");
    const days = () => matched(again.el);
    await vi.waitFor(() => expect(days()).toContain("on monday"));
    expect(days()).toEqual(["on monday"]);
    server.state.hold = null;
    release();
    again.dispose!();
    localStorage.clear();
  });

  // 17 Dec 2026 is a Thursday.
  it.each([
    ["call the landlord on thu 17 dec", 1],
    ["call the landlord on wed 17 dec", 0],
    ["call the landlord on Wednesday 17 December", 0]
  ])("adds a task on Auto only when the weekday written is the date's: %s", async (line, added) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 14, 10, 0));
    try {
      const { server, screen } = await writeTodo(undefined, line);
      await vi.waitFor(() => expect(screen.el.querySelector(".suggest-line, .sg-dots .mark-dot")).not.toBeNull());
      await wait(100);
      expect(server.state.tasks).toHaveLength(added);
      if (!added) expect(matched(screen.el)).not.toEqual([]);
      screen.dispose!();
    } finally {
      localStorage.clear();
      vi.useRealTimers();
    }
  });

  const paste = (el: Element, text: string) => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files: [], types: ["text/plain"], getData: (t: string) => (t === "text/plain" ? text : "") } });
    el.dispatchEvent(event);
  };

  // A line after the list takes the caret off it.
  const items = "- call the landlord on friday\n1. ring the bank on monday\n- [ ] book the dentist on tuesday\n\npay the rent on thursday\n\nTODO ring the plumber on wednesday\n\nend";
  // (editor, how the lines went in, the tasks Auto adds)
  it.each([
    ["Edit", "pasted", ["book the dentist"]],
    ["Source", "pasted", ["book the dentist"]],
    ["Source", "typed", ["call the landlord", "ring the bank", "book the dentist", "pay the rent", "ring the plumber"]]
  ] as const)("adds tasks on Auto only from pasted checkboxes, not other pasted lines: %s, %s", async (mode, how, titles) => {
    const { server, screen } = await writeTodo(undefined, "");
    await showMode(screen, mode);
    if (how === "typed") write(screen.el, items);
    else paste(q(screen.el, mode === "Edit" ? ".rich-host .ProseMirror" : ".source-host .cm-content"), items);
    await vi.waitFor(() => expect(server.state.tasks).toHaveLength(titles.length));
    await wait(100);
    expect(server.state.tasks.map((t: { title: string }) => t.title).sort()).toEqual([...titles].sort());
    if (how === "pasted") expect(matched(screen.el)).toEqual(expect.arrayContaining(["friday", "monday", "thursday", "wednesday"].map((day) => expect.stringMatching(new RegExp(day, "i")))));
    screen.dispose!();
    localStorage.clear();
  });

  // The words that become the task's link are written <words>.
  it.each([
    ["<call the landlord> on friday", "call the landlord"],
    ["<call the landlord on friday about the lease and the keys>", "call the landlord about the lease and the keys"]
  ])("adds one task for an instruction with a day without AI, and Undo removes it and puts the words back: %s", async (linked, title) => {
    const words = linked.replace(/[<>]/g, "");
    const { server, screen } = await writeTodo(undefined, words);
    const line = await vi.waitFor(() => {
      const l = screen.el.querySelector<HTMLElement>(".suggest-line");
      expect(l?.textContent).toBe("Added automatically Undo");
      return l!;
    });
    const task = server.state.tasks[0] as { id: string; title: string; due_on: string };
    expect(task.title).toBe(title);
    expect(new Date(`${task.due_on}T12:00`).getDay()).toBe(5);
    await vi.waitFor(() => expect(source(screen.el).state.doc.toString()).toBe(`${linked.replace(/<(.*)>/, `[$1](aquamarine:aquamarine/task-${task.id})`)}\n`));
    // The day beside the link makes no second task.
    await wait(400);
    expect(server.state.tasks).toHaveLength(1);
    q<HTMLButtonElement>(line, ".suggest-line-action").click();
    await vi.waitFor(() => expect(server.state.tasks).toHaveLength(0));
    expect(source(screen.el).state.doc.toString()).toBe(`${words}\n`);
    await wait(50);
    expect(server.state.tasks).toHaveLength(0);
    screen.dispose!();
    localStorage.clear();
  });

  it("links an automatic task into the saved note when the note closed before the task was saved", async () => {
    const server = fakeServer({ pages: [{ id: "p1", title: "Week", body: "", updated_at: "2026-11-01T10:00:00Z" }], tasks: [] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = pageScreen(store, nav, "p1");
    document.body.append(screen.el);
    await wait(20);
    await showMode(screen, "Source");
    let release!: () => void;
    server.state.hold = new Promise<void>((done) => { release = done; });
    write(screen.el, "call the landlord on friday\n");
    await vi.waitFor(() => expect(server.state.requests.some((r: any) => r.method === "POST" && r.path === "/tasks")).toBe(true));
    // Its words offer no second task meanwhile.
    expect(matched(screen.el)).toEqual([]);
    screen.dispose!();
    server.state.hold = null;
    release();
    await vi.waitFor(() => expect(server.state.tasks).toHaveLength(1));
    const task = server.state.tasks[0] as { id: string };
    await vi.waitFor(() => expect(server.state.pages[0].body).toBe(`[call the landlord](aquamarine:aquamarine/task-${task.id}) on friday\n`));
    localStorage.clear();
  });

  it("only offers that day when tasks are set to Suggest", async () => {
    const { server, screen } = await writeTodo("suggest");
    await vi.waitFor(() => expect(matched(screen.el)).toEqual(["on friday"]));
    expect(screen.el.querySelector(".suggest-line")).toBeNull();
    expect(server.state.tasks).toEqual([]);
    screen.dispose!();
    localStorage.clear();
  });

  it("shows a note's newest conflict copy and opens it", async () => {
    const { screen, el } = await open([
      { id: "p1", title: "Home", body: "Hi", updated_at: "2026-11-01T10:00:00Z" },
      { id: "p2", title: "Home (conflict copy)", body: "older", updated_at: "2026-11-02T10:00:00Z" },
      { id: "p3", title: "Home (conflict copy)", body: "newer", updated_at: "2026-11-03T10:00:00Z" }
    ], "p1");
    const notice = q<HTMLElement>(el, ".conflict-notice");
    expect(notice.textContent).toContain("Another device changed this note at the same time.");
    q<HTMLButtonElement>(notice, "button").click();
    expect(nav.page).toHaveBeenLastCalledWith("p3");
    screen.dispose!();
  });
});

describe("pages tree", () => {
  const at = "2026-11-01T10:00:00Z";
  const tree = [
    { id: "s1", kind: "section", title: "Work", parent_id: null, updated_at: at },
    { id: "f1", kind: "folder", title: "Specs", parent_id: "s1", updated_at: at },
    { id: "n1", kind: "page", title: "API", parent_id: "f1", updated_at: at },
    { id: "n2", kind: "page", title: "Loose", parent_id: null, updated_at: at }
  ];

  it("shows loose pages, then sections holding closed folders that open on click", async () => {
    const server = fakeServer({ pages: tree });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = pagesScreen(store, nav);
    document.body.append(screen.el);
    await wait(20);
    const titles = () => [...screen.el.querySelectorAll(".page-tree .title")].map((t) => t.textContent);
    expect(titles()).toEqual(["Loose", "Work", "Specs"]);
    q<HTMLElement>(screen.el, ".tree-row.folder").click();
    expect(titles()).toEqual(["Loose", "Work", "Specs", "API"]);
    expect(store.pageList.map((p) => p.id)).toEqual(["n1", "n2"]);
    screen.dispose!();
  });

  it("marks a note the server refused, and sends it again from the note's Try again", async () => {
    const server = fakeServer({ pages: tree });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    server.state.refuse = true;
    const made = store.createPage("Plan", "Typed text");
    await store.flush();
    const list = pagesScreen(store, nav);
    document.body.append(list.el);
    await wait(20);
    const mark = q<HTMLElement>(list.el, ".page-tree .draft-error");
    expect([mark.textContent, mark.title]).toEqual(["Not saved", "Title is too long"]);
    list.dispose!();

    server.state.refuse = false;
    const page = pageScreen(store, nav, made.id);
    document.body.append(page.el);
    await wait(20);
    const notice = q<HTMLElement>(page.el, ".draft-notice");
    expect(notice.textContent).toContain("Not saved: Title is too long");
    [...notice.querySelectorAll("button")].find((b) => b.textContent === "Try again")!.click();
    await vi.waitFor(() => expect(server.state.pages.map((p: { title: string; body?: string }) => [p.title, p.body])).toContainEqual(["Plan", "Typed text"]));
    await wait(20);
    expect(page.el.querySelector(".draft-notice")).toBeNull();
    page.dispose!();
  });

  it("renames a page with F2 but never with a double click, and never a locked one", async () => {
    const server = fakeServer({ pages: tree });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = pagesScreen(store, nav);
    document.body.append(screen.el);
    await wait(20);
    const row = () => q<HTMLElement>(screen.el, ".tree-row.note");
    const editing = () => screen.el.querySelector(".page-tree input");

    for (const double_click_new_tab of [false, true]) {
      await store.updatePreferences({ double_click_new_tab });
      row().dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
      expect(editing()).toBeNull();
    }
    row().dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true }));
    expect(editing()).not.toBeNull();
    editing()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

    // A locked note's title can't be sealed without its body.
    await store.updatePreferences({ double_click_new_tab: false });
    store.pages.set("n2", { ...store.pages.get("n2")!, locked: true });
    store.changed();
    await wait(0);
    row().dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true }));
    row().dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    expect(editing()).toBeNull();
    screen.dispose!();
  });

  it("renaming a note rewrites links to its title in other notes, not links by an alias or in locked notes", async () => {
    const server = fakeServer({ pages: [
      { id: "plan", kind: "page", title: "Plan", body: "---\naliases: P\n---\n", aliases: ["P"], updated_at: at },
      { id: "a", kind: "page", title: "A", body: "[[plan#Goals|the plan]] `[[Plan]]`", links: ["plan"], updated_at: at },
      { id: "c", kind: "page", title: "C", body: "[[P]]", links: ["P"], updated_at: at },
      { id: "l", kind: "page", title: "Locked", locked: true, links: ["Plan"], updated_at: at }
    ] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = pagesScreen(store, nav);
    document.body.append(screen.el);
    await wait(20);
    const row = [...screen.el.querySelectorAll<HTMLElement>(".tree-row.note")].find((r) => r.textContent?.includes("Plan"))!;
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true }));
    const input = q<HTMLInputElement>(screen.el, ".page-tree input");
    input.value = "Roadmap";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await wait(20);

    expect(store.pages.get("plan")?.title).toBe("Roadmap");
    expect(store.pages.get("a")?.body).toBe("[[Roadmap#Goals|the plan]] `[[Plan]]`");
    expect(server.state.requests.filter((r) => r.method === "PATCH").map((r) => r.path).sort()).toEqual(["/pages/a", "/pages/plan"]);
    expect(document.body.textContent).toContain("1 note still links to [[Plan]]");
    screen.dispose!();
  });

  it("keeps sections at the top level and moves a folder's pages up when it is archived", async () => {
    const server = fakeServer({ pages: tree });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    store.movePage("s1", "f1");
    store.movePage("f1", "n2");
    expect(store.pages.get("s1")?.parent_id).toBeNull();
    expect(store.pages.get("f1")?.parent_id).toBe("s1");
    store.movePage("n2", "f1");
    expect(store.pages.get("n2")?.parent_id).toBe("f1");
    await store.archivePage("f1");
    expect(store.pageTree.get("s1")?.map((p) => p.id)).toEqual(["n1", "n2"]);
  });
});

describe("duplicate", () => {
  it("fills placeholders only when copying an encrypted template, with the workspace's date, and sends the copy sealed", async () => {
    const server = fakeServer({ preferences: { timezone: "Pacific/Pago_Pago" } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const { id } = await encryptPages(server, store, "Plan for {{title}} on {{date}}");
    // Still 3 November in the workspace's zone, 4 November on most devices.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-04T05:00:00Z") });
    try {
      const plain = await store.duplicatePage(id);
      expect((await store.loadPage(plain.id)).body).toBe("Plan for {{title}} on {{date}}");
      (server.state.pages as { id: string; template?: boolean }[]).find((p) => p.id === id)!.template = true;
      await store.refresh();
      const filled = await store.duplicatePage(id);
      expect((await store.loadPage(filled.id)).body).toBe("Plan for Diary on 2026-11-03");
    } finally {
      vi.useRealTimers();
      store.stop();
    }
    expect(JSON.stringify(server.state.pages)).not.toContain("Plan for");
  });
});

describe("convert", () => {
  it.each([
    ["brings the note back without the task", false],
    ["changes nothing when another device gave the task a subtask", true],
    ["brings the note back when the page reloads before the task's delete is answered", "reload"]
  ])("converts a note to a task after saying which notes lose their link, and Undo %s", async (_, given) => {
    const pages = [
      { id: "p1", title: "Trip", body: "---\ndate: 2026-11-05\n---\nPack bags\n", updated_at: "2026-11-01T10:00:00Z" },
      { id: "p2", title: "Kit", body: "See [[Trip]]\n", links: ["Trip"], updated_at: "2026-11-01T10:00:00Z" }
    ];
    const server = fakeServer({ pages });
    const fetch: typeof server.fetch = (url: string, init: { method?: string } = {}) =>
      given === "reload" && init.method === "DELETE" ? new Promise(() => {}) : server.fetch(url, init);
    const session = memoryStorage();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch, session });
    await store.refresh();
    const go = vi.fn();
    const screen = pageScreen(store, { ...nav, go } as unknown as Nav, "p1");
    document.body.append(screen.el);
    await vi.waitFor(() => expect(screen.el.querySelector("[aria-label='Note options']")).not.toBeNull());
    q(screen.el, "[aria-label='Note options']").dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    for (const [i, label] of ["Convert to", "Task"].entries()) {
      const item = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((m) => m.textContent?.trim() === label) ?? Promise.reject(new Error(`no ${label}`)));
      item.focus();
      item.dispatchEvent(new KeyboardEvent("keydown", { key: i ? "Enter" : "ArrowRight", bubbles: true }));
    }
    await vi.waitFor(() => expect(document.querySelector(".confirm")?.textContent).toContain("1 note links to it and will lose the link."));
    [...document.querySelectorAll<HTMLButtonElement>(".confirm button")].find((b) => b.textContent === "Convert anyway")!.click();

    await vi.waitFor(() => expect(q(document.body, ".task-editor #task-title").value).toBe("Trip"));
    expect(q(document.body, ".task-editor #task-notes").value).toBe("Pack bags");
    expect(q(document.body, ".task-editor #task-date").value).toBe("2026-11-05");
    expect(store.pages.get("p1")?.archived_at).toBeTruthy();
    expect(go).toHaveBeenCalledWith("pages");

    await store.flush();
    const trip = server.state.tasks.find((t: { title: string }) => t.title === "Trip");
    if (given === true) server.state.tasks.push({ id: "s1", title: "Mine", status: "inbox", parent_id: trip.id });
    document.querySelector<HTMLButtonElement>("#note button")!.click();
    if (given === "reload") {
      await vi.waitFor(() => expect(store.tasks.has(trip.id)).toBe(false));
      await store.saveNow();
      const reloaded = new Store(store.storage, { fetch: server.fetch, session });
      await reloaded.refresh();
      expect(server.state.pages.find((p: { id: string }) => p.id === "p1").archived_at).toBeFalsy();
      expect(server.state.tasks.map((t: { title: string }) => t.title)).not.toContain("Trip");
      reloaded.stop();
    } else if (given) {
      await vi.waitFor(() => expect(document.querySelector("#note")?.textContent).toContain("This was edited after the change, so undo would lose that edit."));
      await store.flush();
      expect(store.pages.get("p1")?.archived_at).toBeTruthy();
      expect(server.state.tasks.filter((t: { id: string; parent_id?: string }) => [t.id, t.parent_id].includes(trip.id)).map((t: { title: string }) => t.title)).toEqual(["Trip", "Mine"]);
    } else {
      await vi.waitFor(() => expect([...store.tasks.values()].map((t) => t.title)).not.toContain("Trip"));
      expect(store.pages.get("p1")?.archived_at).toBeFalsy();
    }
    [...document.querySelectorAll<HTMLButtonElement>(".task-editor button")].find((b) => b.getAttribute("aria-label") === "Close")?.click();
    screen.dispose!();
    store.stop();
  });
});

describe("converting a published note", () => {
  it.each([
    ["puts it back online once the task is gone", null, [true, false, true], ["Kit"]],
    ["puts it back online once the event is gone", "event", [true, false, true], ["Kit"]],
    ["leaves it offline when another device gave the task a subtask", "refused", [true, false], ["Kit", "Trip", "Mine"]],
    ["leaves it offline when the server refuses that later", "later", [true, false], ["Kit", "Trip", "Mine"]],
    ["puts it back online when the page reloads before the task's delete is answered", "reload", [true, false, true], ["Kit"]]
  ])("Undo %s", async (_, how, online, left) => {
    clearUndo();
    const page = { id: "p1", title: "Trip", body: "Pack bags\n", updated_at: "2026-11-01T10:00:00Z", publication: { path: "/p/trip", live: true, stale: false } };
    const server = fakeServer({ pages: [page], tasks: [{ id: "k1", title: "Kit", status: "inbox" }] });
    const now = () => server.state.pages[0];
    const seen: boolean[] = [true];
    let hang = false;
    const fetch: typeof server.fetch = async (url: string, init: { method?: string } = {}) => {
      if (hang && init.method === "DELETE") return new Promise(() => {});
      const answer = await server.fetch(url, init);
      if (seen.at(-1) !== now().publication.live) seen.push(now().publication.live);
      return answer;
    };
    const session = memoryStorage();
    let store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch, session });
    await store.refresh();
    const converted = convertRecord(store, { kind: "note", page: store.pages.get("p1")!, body: page.body }, how === "event" ? "event" : "task", "convert");
    await vi.waitFor(() => expect(document.querySelector(".confirm")).not.toBeNull());
    [...document.querySelectorAll<HTMLButtonElement>(".confirm button")].find((b) => b.textContent === "Archive and unpublish")!.click();
    expect(await converted).toBe(true);
    await store.flush();
    expect([now().publication.live, !!now().archived_at]).toEqual([false, true]);

    if (left.includes("Mine")) server.state.tasks.push({ id: "s1", title: "Mine", status: "inbox", parent_id: server.state.tasks.at(-1).id });
    server.state.down = how === "later";
    hang = how === "reload";
    document.querySelector<HTMLButtonElement>("#note button")!.click();
    if (how === "refused") await vi.waitFor(() => expect(document.querySelector("#note")?.textContent).toContain("This was edited after the change"));
    else if (how === "reload") {
      await vi.waitFor(() => expect(now().archived_at).toBeFalsy());
      await vi.waitFor(() => expect(store.tasks.size).toBe(1));
      expect(seen).toEqual([true, false]);
      await store.saveNow();
      store.stop();
      hang = false;
      store = new Store(store.storage, { fetch, session });
      await store.refresh();
    } else await vi.waitFor(() => expect(document.querySelector("#note")?.textContent).toContain("Undone"));
    server.state.down = false;
    await store.flush();
    await vi.waitFor(() => expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(left));
    await store.flush();
    expect(seen).toEqual(online);
    expect(!!now().archived_at).toBe(how === "refused");
    expect(!!store.pages.get("p1")?.publication?.live).toBe(online.at(-1));
    [...document.querySelectorAll<HTMLButtonElement>(".task-editor button")].find((b) => b.getAttribute("aria-label") === "Close")?.click();
    store.stop();
  });

  it("leaves a note offline on Undo that was offline before, as when its address was taken while it was archived", async () => {
    clearUndo();
    const page = { id: "p1", title: "Trip", body: "Pack bags\n", updated_at: "2026-11-01T10:00:00Z", publication: { path: "/p/trip", live: false, stale: false, archived: true } };
    const server = fakeServer({ pages: [page], tasks: [] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    onTestFinished(() => store.stop());
    await store.refresh();
    expect(await convertRecord(store, { kind: "note", page: store.pages.get("p1")!, body: page.body }, "event", "convert")).toBe(true);
    await store.flush();
    document.querySelector<HTMLButtonElement>("#note button")!.click();
    await vi.waitFor(() => expect(document.querySelector("#note")?.textContent).toContain("Undone"));
    await store.flush();
    expect([server.state.pages[0].publication.live, !!server.state.pages[0].archived_at]).toEqual([false, false]);
  });

  it("leaves a note that a refused Undo left offline as it is when it is converted, or archived and restored, again", async () => {
    clearUndo();
    const page = { id: "p1", title: "Trip", body: "Pack bags\n", updated_at: "2026-11-01T10:00:00Z", publication: { path: "/p/trip", live: true, stale: false } };
    const server = fakeServer({ pages: [page], tasks: [] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    onTestFinished(() => store.stop());
    const now = () => [server.state.pages[0].publication.live, !!server.state.pages[0].archived_at];
    await store.refresh();
    // The same two steps by hand, before anything is refused.
    await store.archivePage("p1", { confirmTakedown: true });
    await store.restorePage("p1");
    await store.flush();
    expect(now()).toEqual([true, false]);
    for (const [round, refused] of [["first", true], ["second", true], ["third", false]] as const) {
      const converted = convertRecord(store, { kind: "note", page: store.pages.get("p1")!, body: page.body }, "task", "convert");
      if (round === "first") {
        await vi.waitFor(() => expect(document.querySelector(".confirm")).not.toBeNull());
        [...document.querySelectorAll<HTMLButtonElement>(".confirm button")].find((b) => b.textContent === "Archive and unpublish")!.click();
      }
      expect(await converted).toBe(true);
      await store.flush();
      expect(now()).toEqual([false, true]);
      if (refused) server.state.tasks.push({ id: `s-${round}`, title: "Mine", status: "inbox", parent_id: server.state.tasks.at(-1).id });
      server.state.down = true;
      document.querySelector<HTMLButtonElement>("#note button")!.click();
      await vi.waitFor(() => expect(document.querySelector("#note")?.textContent).toContain("Undone"));
      server.state.down = false;
      await store.flush();
      await vi.waitFor(() => expect(store.pending).toBe(0));
      expect([round, ...now()]).toEqual([round, false, false]);
      [...document.querySelectorAll<HTMLButtonElement>(".task-editor button")].find((b) => b.getAttribute("aria-label") === "Close")?.click();
    }
    await store.archivePage("p1");
    await store.restorePage("p1");
    await store.flush();
    expect(now()).toEqual([false, false]);
  });
});

describe("a workflow's write to an encrypted note that is open", () => {
  it("waits while the editor has unsaved text, and once applied the next edit saves over it without a conflict copy", async () => {
    const server = fakeServer();
    const ai = fakeAi(server, [], { saved: true });
    // The encrypted notes with their ciphertext, as in ai_sealed_notes.test.tsx.
    const fetch: typeof ai.fetch = (input: unknown, init?: object) => new URL(String(input)).pathname.endsWith("/encryption/pages/records")
      ? Promise.resolve(Response.json(server.state.pages.filter((p: { ciphertext?: string }) => p.ciphertext).map(({ id, updated_at, ciphertext, key_version }: Record<string, unknown>) => ({ id, updated_at, ciphertext, key_version }))))
      : ai.fetch(input, init);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    onTestFinished(() => store.stop());
    await store.refresh();
    const { id } = await encryptPages(server, store, "Lunch with Anna");
    await store.loadPage(id);
    server.me.user.ai_enabled = true;
    await store.refresh();
    const screen = pageScreen(store, nav, id);
    document.body.append(screen.el);
    onTestFinished(() => screen.dispose?.());
    await showMode(screen, "Source");
    const state = () => saveState(screen.el);
    const applies =() => ai.requests.filter((r: { path: string }) => r.path.endsWith("/apply")).length;
    const status = () => store.ai.latest({ id: "w1" } as Parameters<typeof store.ai.latest>[0]).status;
    // One whole pass over the waiting changes, once any pass under way ended.
    const pass = () => vi.waitFor(async () => {
      const asked = () => ai.requests.filter((r: { query: string }) => r.query === "?auto_apply=1").length;
      const before = asked();
      await store.ai.applyWaiting();
      expect(asked()).toBe(before + 1);
    });

    ai.propose({ id: "w1", tool: "notes_append", summary: "Add to a note", arguments: { id, text: "News: rain" }, auto_apply: true, created_at: "2026-12-07T06:00:00Z" });
    typeSource(screen.el, "Lunch with Anna and Carl");
    await pass();
    expect(state()).toBe("Editing");
    expect(applies()).toBe(0);

    await vi.waitFor(() => expect(state()).toBe("Saved"), { timeout: 3000 });
    await vi.waitFor(async () => {
      await store.ai.applyWaiting();
      expect(status()).toBe("applied");
    }, { timeout: 3000 });
    const applied = "Lunch with Anna and Carl\n\nNews: rain\n";
    await vi.waitFor(() => expect(source(screen.el).state.doc.toString()).toBe(applied));

    typeSource(screen.el, `${applied}Dinner with Bo\n`);
    await vi.waitFor(() => expect(state()).toBe("Saved"), { timeout: 3000 });
    await vi.waitFor(() => expect(store.pending).toBe(0));
    expect(store.pageList.map((p) => p.title).sort()).toEqual(["Bob", "Diary"]);
    expect(server.state.pages).toHaveLength(2);
    expect((await store.loadPage(id)).body).toBe(`${applied}Dinner with Bo\n`);
  });
});

describe("a keystroke while an encrypted note is being saved", () => {
  it("stays unsaved, then saves on top of the first save with no line written twice and no conflict copy", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    onTestFinished(() => store.stop());
    await store.refresh();
    const { id } = await encryptPages(server, store, "Lunch with Anna");
    await store.loadPage(id);
    const screen = pageScreen(store, nav, id);
    document.body.append(screen.el);
    onTestFinished(() => screen.dispose?.());
    await showMode(screen, "Source");
    const state = () => saveState(screen.el);

    const first = "Lunch with Anna\n- call Carl\n";
    typeSource(screen.el, first);
    screen.shortcut!(new KeyboardEvent("keydown", { key: "s", ctrlKey: true }));
    // Typed before the save has handed the first text to the store.
    expect(store.pages.get(id)!.body).toBe("Lunch with Anna");
    source(screen.el).dispatch({ changes: { from: first.length, insert: "- call Bo\n" } });
    await vi.waitFor(() => expect(store.pages.get(id)!.body).toBe(first));
    expect(state()).toBe("Editing");

    await vi.waitFor(() => expect(state()).toBe("Saved"), { timeout: 3000 });
    await vi.waitFor(() => expect(store.pending).toBe(0));
    expect(server.state.pages).toHaveLength(2);
    expect((await store.loadPage(id)).body).toBe(`${first}- call Bo\n`);
    expect(source(screen.el).state.doc.toString()).toBe(`${first}- call Bo\n`);
  });
});

describe("a note typed while the keys of an encrypted workspace are still loading", () => {
  it("queues the text, held on this device without its plain text, when the keys then fail to load", async () => {
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const first = new Store(storage, { fetch: server.fetch });
    await first.refresh();
    await encryptPages(server, first, "Lunch with Anna");
    await first.saveNow();
    first.stop();
    // Restarted with no network; the key load takes a while to fail.
    let fail!: () => void;
    const failed = new Promise<void>((r) => { fail = r; });
    const fetch = async (input: unknown) => {
      if (new URL(String(input)).pathname.endsWith("/extensions")) await failed;
      throw new TypeError("fetch failed");
    };
    const store = Store.load(storage, { fetch: fetch as typeof globalThis.fetch });
    onTestFinished(() => store.stop());
    const screen = pageScreen(store, nav, null, "Plans");
    document.body.append(screen.el);
    await showMode(screen, "Source");
    typeSource(screen.el, "Dinner with Bob");
    screen.shortcut!(new KeyboardEvent("keydown", { key: "s", ctrlKey: true }));
    fail();
    await vi.waitFor(() => expect(screen.el.textContent).toContain("Go online to unlock your notes."));
    await vi.waitFor(() => expect(q<HTMLElement>(screen.el, ".save-state").textContent).toBe("Not kept on this device yet"));
    screen.dispose!();
    await store.saveNow();
    expect(store.pending).toBe(1);
    expect(store.unsaved).toBe(true);
    expect(JSON.stringify(Array.from({ length: storage.length }, (_, i) => storage.getItem(storage.key(i)!)))).not.toContain("Dinner");
  });
});

describe("merging repeated sections", () => {
  // Two workflow runs each wrote a December section with a line for 10 December.
  const REPEATED = "## December 2026\n- 10 December: saw Ripe, dinner first [[2026-12-10]]\n- 12 December: Blue Mountains\n\n## December 2026\n- 10 December: dinner, then Ripe [[2026-12-10]]\n- 14 December: swim\n";
  const MERGED = "## December 2026\n- 10 December: saw Ripe, dinner first [[2026-12-10]]\n- 10 December: dinner, then Ripe [[2026-12-10]]\n- 12 December: Blue Mountains\n- 14 December: swim\n";
  const link = (el: Element) => [...el.querySelectorAll<HTMLButtonElement>(".merge-link")];
  const bar = (el: Element, label: string) => [...q(el, ".merge-bar").querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label)!;
  const save = (screen: { shortcut?: (e: KeyboardEvent) => boolean }) => screen.shortcut!(new KeyboardEvent("keydown", { key: "s", ctrlKey: true }));

  it("previews the merge in the note, saves it on Merge, and Undo puts back the exact text", async () => {
    const { server, screen, el } = await open([{ id: "p1", title: "Weekends", body: REPEATED, updated_at: "2026-11-01T10:00:00Z" }], "p1");
    const saved = () => server.state.pages.find((p: { id: string }) => p.id === "p1").body;
    await vi.waitFor(() => expect(link(el)).toHaveLength(1));
    link(el)[0].click();

    await vi.waitFor(() => expect(el.querySelector(".merge-diff")).not.toBeNull());
    expect([...el.querySelectorAll(".merge-diff del h2")].map((d) => d.textContent)).toEqual(["December 2026"]);
    expect([...el.querySelectorAll(".merge-diff ins li")].map((d) => d.textContent)).toContainEqual(expect.stringContaining("10 December: dinner, then Ripe"));
    const kept = q(el, ".merge-diff .merge-note");
    expect(kept.textContent).toBe("Kept beside another line for the same day. Delete one if they say the same thing.");
    expect(kept.previousElementSibling?.textContent).toContain("dinner, then Ripe");
    expect(kept.nextElementSibling?.textContent).toContain("12 December: Blue Mountains");
    expect(document.activeElement).toBe(bar(el, "Merge"));
    expect(el.querySelector(".rich-host, .source-host")).toBeNull();

    // Cancel leaves the note as it was.
    bar(el, "Cancel").click();
    expect(el.querySelector(".merge-bar")).toBeNull();
    link(el)[0].click();
    await vi.waitFor(() => expect(el.querySelector(".merge-bar")).not.toBeNull());
    bar(el, "Merge").click();
    save(screen);
    await vi.waitFor(() => expect(saved()).toBe(MERGED));
    await wait(600);
    expect(link(el)).toEqual([]);

    const undo = [...document.querySelectorAll<HTMLButtonElement>("#note button")].find((b) => b.textContent === "Undo")!;
    expect(q(document.body, "#note").textContent).toContain("Merged repeated sections");
    undo.click();
    save(screen);
    await vi.waitFor(() => expect(saved()).toBe(REPEATED));
    screen.dispose!();
  });

  it("merges an end-to-end encrypted note on this device and sends only the sealed text", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const { id, pagesKey } = await encryptPages(server, store, REPEATED);
    await store.loadPage(id);
    const screen = pageScreen(store, nav, id);
    document.body.append(screen.el);
    await vi.waitFor(() => expect(link(screen.el)).toHaveLength(1));
    link(screen.el)[0].click();
    await vi.waitFor(() => expect(screen.el.querySelector(".merge-bar")).not.toBeNull());
    bar(screen.el, "Merge").click();
    save(screen);

    const stored = () => server.state.pages.find((p: { id: string }) => p.id === id);
    const opened = async () => JSON.parse(await cc.decrypt(pagesKey, stored().ciphertext, cc.recordAad("a1", CORE, "pages", id, 1))).body;
    await vi.waitFor(async () => expect(await opened()).toBe(MERGED));
    expect(stored().body ?? null).toBeNull();
    screen.dispose!();
  });
});
