// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, vi } from "vitest";
import { render, cleanup, fireEvent, waitFor } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { App } from "../src/app";
import { finishTask } from "../src/notify";
import { screen } from "./screen_media";
import { preload } from "./preload";

beforeAll(() => preload("screens/today", "screens/views", "screens/pages", "screens/settings", "screens/task_editor"));

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const palette = () => document.querySelector<HTMLElement>(".palette");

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
  vi.unstubAllGlobals();
});

describe("command palette", () => {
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

  it("lists the notes opened on this device first while nothing is typed", async () => {
    localStorage.clear();
    await boot({ pages: [
      { id: "p1", title: "Home", icon: null, updated_at: "2026-11-01T10:00:00Z" },
      { id: "p2", title: "Garden", icon: null, updated_at: "2026-11-01T10:00:00Z" }
    ] });
    await openPage("p2");
    await openPage("p1");
    fireEvent.keyDown(document, { key: "k", altKey: true });
    const options = await waitFor(() => {
      const list = [...palette()!.querySelectorAll('[role="option"]')];
      expect(list.length).toBeGreaterThan(2);
      return list;
    }, { timeout: SLOW });
    expect(options.slice(0, 2).map((li) => li.textContent)).toEqual(["HomeRecent", "GardenRecent"]);
    // The commands follow.
    expect(options.slice(2).some((li) => li.querySelector(".kind")?.textContent !== "Recent")).toBe(true);
  });

  it.each([
    ["dec"],
    ["Dec"],
    [" dec "],
    ["decem"],
    ["DECEMBER"]
  ])("ranks December's notes and tasks above letters-in-order matches on commands: %s", async (query) => {
    await boot({
      pages: [
        { id: "p1", title: "2026-12-14", body: "", icon: null, updated_at: "2026-12-14T10:00:00Z" },
        { id: "p2", title: "Release plan", body: "Ship before 19 Dec.", icon: null, updated_at: "2026-12-01T10:00:00Z" }
      ],
      tasks: [{ id: "t1", title: "Merge widgets branch", status: "inbox", due_on: "2026-12-16", position: 1, tags: [] }]
    });
    fireEvent.keyDown(document, { key: "k", altKey: true });
    const input = await waitFor(() => palette()!.querySelector("input")!, { timeout: SLOW });
    fireEvent.input(input, { target: { value: query } });
    // The server's search answers after the palette's debounce.
    await wait(400);
    const labels = [...palette()!.querySelectorAll('[role="option"]')].map((li) => li.textContent!);
    const at = (label: string) => labels.findIndex((l) => l.startsWith(label));
    const loose = labels.findIndex((l) => /^Settings: /.test(l));
    const wanted = ["14 Dec", "Merge widgets branch", ...(query.trim().length <= 3 ? ["Release plan"] : [])];
    for (const label of wanted) {
      expect(at(label), `${label} in ${labels.join(" | ")}`).toBeGreaterThanOrEqual(0);
      if (loose >= 0) expect(at(label), `${label} before ${labels[loose]}`).toBeLessThan(loose);
    }
  });

  it.each([["export"], ["Import"], ["backup"]])("opens Settings › Data for %s", async (query) => {
    await boot();
    await run(query);
    await waitFor(() => expect(location.hash).toBe("#/settings/data"), { timeout: SLOW });
  });

  it.each([
    ["tag:release", ["Release plan", "Ship list"]],
    ["tag:Release ship", ["Ship list"]]
  ])("finds notes and tasks by a typed %s", async (query, wanted) => {
    await boot({
      pages: [
        { id: "p1", title: "Release plan", body: "Goals", tags: ["release"], icon: null },
        { id: "p2", title: "Release notes draft", body: "", tags: [], icon: null }
      ],
      tasks: [{ id: "t1", title: "Ship list", status: "inbox", position: 1, tags: ["release"] }]
    });
    fireEvent.keyDown(document, { key: "k", altKey: true });
    const input = await waitFor(() => palette()!.querySelector("input")!, { timeout: SLOW });
    fireEvent.input(input, { target: { value: query } });
    await wait(400);
    const labels = [...palette()!.querySelectorAll('[role="option"]')].map((li) => li.textContent!);
    for (const label of wanted) expect(labels.some((l) => l.startsWith(label)), `${label} in ${labels.join(" | ")}`).toBe(true);
    expect(labels.some((l) => l.startsWith("Release notes draft"))).toBe(false);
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

  it("closes a tab, reopens the closed one, and splits the open note into a pane on the right", async () => {
    await boot({ pages: [{ id: "p1", title: "Home", body: "Hi", icon: null, updated_at: "2026-11-01T10:00:00Z" }] });
    await openPage("p1");
    const tabs = () => [...document.querySelectorAll(".tab-list [role=tab]")].map((t) => t.textContent?.trim());
    await run("new tab");
    await run("close tab");
    await run("close tab");
    expect(tabs()).toEqual(["Today"]);

    await run("reopen closed tab");
    expect(tabs()).toEqual(["Today", "Home"]);
    await waitFor(() => expect(location.hash).toBe("#/page/p1"));
    await run("reopen closed tab");
    expect(tabs()).toEqual(["Today", "Home", "Today"]);
    await run("reopen closed tab");
    expect(document.getElementById("note")!.textContent).toContain("No closed tab to reopen");

    await run("close tab");
    await waitFor(() => expect(location.hash).toBe("#/page/p1"));
    await run("split right");
    await waitFor(() => expect(document.querySelector(".workspace .leaf:not(.main-leaf)")?.textContent).toContain("Home"));
    expect(tabs()).toEqual(["Today"]);
  });

  it("keeps the tab rows on a phone but leaves out Split right, since a phone shows one pane", async () => {
    screen(390, 844, "coarse");
    await boot();
    fireEvent.keyDown(document, { key: "k", altKey: true });
    const input = await waitFor(() => palette()!.querySelector("input")!, { timeout: SLOW });
    const labels = async (query: string) => {
      fireEvent.input(input, { target: { value: query } });
      await wait(50);
      return [...palette()!.querySelectorAll('[role="option"]')].map((li) => li.textContent!);
    };
    const tabs = await labels("tab");
    for (const label of ["New tab", "Close tab", "Reopen closed tab"]) expect(tabs.some((l) => l.startsWith(label)), `${label} in ${tabs.join(" | ")}`).toBe(true);
    expect((await labels("split")).some((l) => l.startsWith("Split right"))).toBe(false);
  });

  it("undoes and redoes the last change", async () => {
    const { store } = await boot({ tasks: [{ id: "t1", title: "Water the plants", status: "inbox", position: 1, tags: [] }] });
    await finishTask(store, "t1");
    expect(store.tasks.get("t1")!.status).toBe("done");
    await run("undo");
    await waitFor(() => expect(store.tasks.get("t1")!.status).not.toBe("done"));
    await run("redo");
    await waitFor(() => expect(store.tasks.get("t1")!.status).toBe("done"));
  });

  it("puts focus in a note's body when the note is opened from it", async () => {
    await boot({ pages: [{ id: "p1", title: "Home", body: "Hello", icon: null, updated_at: "2026-11-01T10:00:00Z" }] });
    await run("Home");
    await waitFor(() => expect(document.activeElement?.closest(".rich-host .ProseMirror")).not.toBeNull(), { timeout: SLOW });
  }, SLOW * 2);

  it("starts focus on the task under way until the end time set for it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 23, 54));
    try {
      const { server, store } = await boot({ tasks: [{ id: "t1", title: "Late call", status: "planned", scheduled_at: new Date(2026, 10, 3, 23, 30).toISOString(), scheduled_end: new Date(2026, 10, 4, 0, 30).toISOString(), tags: [] }] });
      await run("start focus session");
      await vi.waitFor(() => expect(store.runningFocus).not.toBeNull());
      await store.flush();
      expect(server.state.focusSessions[0]).toMatchObject({ task_id: "t1", planned_minutes: 36 });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("today's tray on another page", () => {
  it("opens today's capture while Today shows yesterday, and gives focus back on close", async () => {
    await boot();
    location.hash = "#/today";
    await waitFor(() => expect(document.querySelector('[aria-label="Previous day"]')).not.toBeNull(), { timeout: SLOW });
    fireEvent.click(document.querySelector<HTMLElement>('[aria-label="Previous day"]')!);
    await wait();
    expect(document.querySelector(".content .today-tray h2")?.textContent).toContain("Yesterday's note");
    const button = document.querySelector<HTMLElement>('.side [aria-label="Search and commands"]')!;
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
    // The shell mounts once /me has answered or failed.
    await waitFor(() => expect(document.querySelector(".app .side")).not.toBeNull(), { timeout: SLOW });
    expect(store.today).toBeFalsy();
    fireEvent.keyDown(document, { key: "n", code: "KeyN", altKey: true });
    await wait();
    expect(document.querySelector(".app > .today-tray h2")?.textContent).toContain("Today's note");
  });
});
