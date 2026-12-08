// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, waitFor } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { App } from "../src/app";

let onReload = () => {};
vi.mock("../src/platform", async (original) => ({
  ...(await original<typeof import("../src/platform")>()),
  reloadApp: () => onReload()
}));

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const palette = () => document.querySelector<HTMLElement>(".palette");
const rows = () => [...(palette()?.querySelectorAll("li") || [])].map((li) => li.textContent);

function setPlatform(value: string) {
  Object.defineProperty(navigator, "platform", { value, configurable: true });
}

async function boot(options: Record<string, unknown> = {}) {
  const server = fakeServer(options);
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
  const view = render(() => <App store={store} />);
  await store.refresh();
  await wait();
  return { server, store, ...view };
}

async function run(query: string) {
  fireEvent.keyDown(document, { key: "k", altKey: true });
  const input = await waitFor(() => palette()!.querySelector("input")!, { timeout: SLOW });
  fireEvent.input(input, { target: { value: query } });
  fireEvent.keyDown(input, { key: "Enter" });
  await wait();
}

// CI runners under load need well over waitFor's 1 s default for lazy screens.
const SLOW = 5000;

async function openPage(id: string) {
  location.hash = `#/page/${id}`;
  await wait(50);
}

afterEach(() => {
  cleanup();
  document.getElementById("note")?.remove();
  location.hash = "";
  setPlatform("");
  onReload = () => {};
});

describe("command palette", () => {
  it.each([
    ["Linux", "Linux x86_64", { altKey: true }, { metaKey: true, altKey: true }],
    ["Linux, not the old Ctrl+K", "Linux x86_64", { altKey: true }, { ctrlKey: true }],
    ["a Mac", "MacIntel", { metaKey: true }, { altKey: true }]
  ])("opens on its shortcut on %s and not on the other chord", async (_name, platform, opens, ignored) => {
    setPlatform(platform);
    await boot();
    fireEvent.keyDown(document, { key: "k", ...ignored });
    await wait();
    expect(palette()).toBeNull();
    fireEvent.keyDown(document, { key: "k", ...opens });
    await wait();
    expect(palette()).not.toBeNull();
  });

  it.each([
    ["Linux", "Linux x86_64", { ctrlKey: true }],
    ["a Mac", "MacIntel", { metaKey: true }]
  ])("opens search with focus in its field on the AI key when AI is off, on %s", async (_name, platform, chord) => {
    setPlatform(platform);
    await boot();
    fireEvent.keyDown(document, { key: "j", ...chord });
    const input = await waitFor(() => palette()!.querySelector("input")!);
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(document.querySelector(".ai-bar")).toBeNull();
  });

  it("leaves the AI key to the AI when AI is on", async () => {
    const { store } = await boot();
    store.setAiEnabled(true);
    fireEvent.keyDown(document, { key: "j", ctrlKey: true });
    await waitFor(() => expect(document.querySelector("[data-ai-ui]")).not.toBeNull());
    expect(palette()).toBeNull();
  });

  it.each([
    ["off", false, ["Search and commandsAlt+K", "Search and commandsCtrl+J"]],
    ["on", true, ["Search and commandsAlt+K"]]
  ])("lists the keys for Search and commands in the shortcut list with AI %s", async (_name, ai, keys) => {
    const { store } = await boot();
    store.setAiEnabled(ai);
    fireEvent.keyDown(document.body, { key: "?" });
    const dialog = await waitFor(() => document.querySelector<HTMLElement>(".shortcuts")!);
    expect([...dialog.querySelectorAll(".row")].map((r) => r.textContent).filter((r) => r!.startsWith("Search and commands"))).toEqual(keys);
  });

  it("finds the Unscheduled list by its old name", async () => {
    await boot({ tasks: [{ id: "a", title: "Undated", status: "inbox", position: 1, tags: [] }] });
    await run("inbox");
    await wait(30);
    expect(location.hash).toBe("#/tasks/list");
    expect(document.querySelector('.project-bar .chip[aria-pressed="true"]')?.textContent).toContain("Unscheduled");
  });

  it("opens from the search button and gives focus back to it on Escape", async () => {
    const { container } = await boot();
    const search = container.querySelector<HTMLButtonElement>("button[aria-label='Search and commands']")!;
    search.focus();
    fireEvent.click(search);
    await wait();
    const input = palette()!.querySelector("input")!;
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "Escape" });
    await wait();
    expect(palette()).toBeNull();
    expect(document.activeElement).toBe(search);
  });

  it("finds pages by scattered letters and hands the query to the full search", async () => {
    await boot({ pages: [{ id: "p1", title: "Garden plans", icon: null, updated_at: "2026-11-01T10:00:00Z" }] });
    fireEvent.keyDown(document, { key: "k", altKey: true });
    await wait();
    fireEvent.input(palette()!.querySelector("input")!, { target: { value: "grdpl" } });
    expect(rows()[0]).toBe("Garden plansNote");
    expect(rows().at(-1)).toContain("Search everything for “grdpl”");
    (palette()!.querySelectorAll("li")[rows().length - 1] as HTMLElement).click();
    await wait();
    expect(location.hash).toBe("#/search/grdpl");
    expect(document.querySelector<HTMLInputElement>(".search-box")!.value).toBe("grdpl");
  });

  it("lists page actions only on a page, and switches modes and opens publishing from there", async () => {
    await boot({ pages: [{ id: "p1", title: "Home", body: "Hello", icon: null, updated_at: "2026-11-01T10:00:00Z" }] });
    fireEvent.keyDown(document, { key: "k", altKey: true });
    await wait();
    fireEvent.input(palette()!.querySelector("input")!, { target: { value: "publish page" } });
    expect(rows().filter((r) => r!.includes("This page"))).toEqual([]);
    fireEvent.keyDown(palette()!.querySelector("input")!, { key: "Escape" });
    await wait();

    const reader = () => document.querySelector(".prose:not([contenteditable])");
    await openPage("p1");
    await run("reader");
    await waitFor(() => expect(reader()?.textContent?.trim()).toBe("Hello"), { timeout: SLOW });
    await run("edit mode");
    await waitFor(() => expect(document.querySelector(".props-editor")).not.toBeNull(), { timeout: SLOW });
    expect(reader()).toBeNull();

    await run("publish page");
    await waitFor(() => expect(document.querySelector(".publish-panel")?.textContent).toContain("Not published"), { timeout: SLOW });
  });

  it("opens from inside the page editor on a Mac, where Cmd+Shift+K inserts a link", async () => {
    await boot({ pages: [{ id: "p1", title: "Home", body: "Hello", icon: null, updated_at: "2026-11-01T10:00:00Z" }] });
    await openPage("p1");
    // The editor is lazy-loaded.
    await waitFor(() => expect(document.querySelector(".rich-host .ProseMirror")).not.toBeNull(), { timeout: 5000 });
    const editor = document.querySelector<HTMLElement>(".rich-host .ProseMirror")!;
    // jsdom does no layout; the Link form is placed at the selection.
    Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
    setPlatform("MacIntel");

    fireEvent.keyDown(editor, { key: "K", metaKey: true, shiftKey: true });
    await wait();
    expect(document.querySelector(".link-form")).not.toBeNull();
    expect(palette()).toBeNull();

    fireEvent.keyDown(editor, { key: "k", metaKey: true });
    await wait();
    expect(palette()).not.toBeNull();
  });

  it("asks before archiving a published page and archives once confirmed", async () => {
    const { store } = await boot({
      pages: [{ id: "p1", title: "Home", body: "Hi", icon: null, updated_at: "2026-11-01T10:00:00Z", publication: { path: "/p/home", live: true, stale: false, published_at: "2026-11-02T10:00:00Z" } }]
    });
    await openPage("p1");
    await run("archive page");
    const dialog = document.querySelector<HTMLElement>(".confirm")!;
    expect(dialog.textContent).toContain("Archive “Home” and unpublish it?");
    expect(store.pages.get("p1")!.archived_at).toBeFalsy();
    fireEvent.click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Archive and unpublish")!);
    await wait(50);
    expect(store.pages.get("p1")!.archived_at).toBeTruthy();
    expect(location.hash).toBe("#/pages");
  });

  it("reloads the app", async () => {
    await boot();
    let reloads = 0;
    onReload = () => { reloads++; };
    await run("reload app");
    expect(reloads).toBe(1);
  });
});

describe("today's tray on another page", () => {
  it("opens under the page on Alt+N with its write box focused, and closes on Escape", async () => {
    await boot();
    location.hash = "#/tasks";
    await wait(50);
    fireEvent.keyDown(document, { key: "n", code: "KeyN", altKey: true });
    await wait();
    const tray = document.querySelector<HTMLElement>(".app > .today-tray");
    expect(tray?.querySelector("h2")?.textContent).toContain("Today's note");
    expect(document.querySelector("[role=dialog], dialog[open]")).toBeNull();
    expect(document.activeElement).toBe(tray!.querySelector("textarea"));

    fireEvent.keyDown(tray!.querySelector("textarea")!, { key: "Escape" });
    await wait();
    expect(document.querySelector(".app > .today-tray")).toBeNull();
  });

  it("opens today's capture while Today shows yesterday, and gives focus back on close", async () => {
    await boot();
    location.hash = "#/today";
    await wait(50);
    fireEvent.click(document.querySelector<HTMLElement>('[aria-label="Previous day"]')!);
    await wait();
    expect(document.querySelector(".content .today-tray h2")?.textContent).toContain("Yesterday's note");
    const button = document.querySelector<HTMLElement>('.side [aria-label="Capture"]')!;
    button.focus();
    fireEvent.keyDown(document, { key: "n", code: "KeyN", altKey: true });
    await wait();
    const tray = document.querySelector<HTMLElement>(".app > .today-tray");
    expect(tray?.querySelector("h2")?.textContent).toContain("Today's note");
    expect(document.activeElement).toBe(tray!.querySelector("textarea"));

    fireEvent.keyDown(tray!.querySelector("textarea")!, { key: "Escape" });
    await wait();
    expect(document.querySelector(".app > .today-tray")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("opens with this device's date before the day has loaded", async () => {
    const server = fakeServer();
    server.state.down = true;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: server.fetch });
    render(() => <App store={store} />);
    await store.refresh();
    location.hash = "#/tasks";
    await wait(50);
    expect(store.today).toBeFalsy();
    fireEvent.keyDown(document, { key: "n", code: "KeyN", altKey: true });
    await wait();
    expect(document.querySelector(".app > .today-tray h2")?.textContent).toContain("Today's note");
  });
});
