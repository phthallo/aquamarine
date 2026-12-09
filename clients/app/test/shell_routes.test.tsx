// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { Shell } from "../src/screens/shell";
import { encryptPages } from "./account_key_fixture";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("an old address in the shell", () => {
  it("opens the Tasks list with its filter, again when asked for twice, and leaves the history", async () => {
    const server = fakeServer({ tasks: [{ id: "a", title: "Undated", status: "inbox", position: 1, tags: [] }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    location.hash = "#/today";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    await wait(30);
    const entries = history.length;
    const pressed = () => root.querySelector('.project-bar .chip[aria-pressed="true"]')?.textContent;

    location.hash = "#/inbox";
    await wait(30);
    expect(location.hash).toBe("#/tasks/list");
    expect(pressed()).toContain("Unscheduled");
    expect(history.length).toBe(entries + 1);

    // The old address again while that list is open.
    location.hash = "#/inbox";
    await wait(30);
    expect(location.hash).toBe("#/tasks/list");
    expect(pressed()).toContain("Unscheduled");
    dispose();
  });

  it.each([
    ["another screen", { route: "today" }],
    ["the Tasks list", { route: "tasks/list" }],
    ["a project's tasks", { route: "tasks/list", filter: { project_id: "p1" } }]
  ])("keeps its filter on the tab when the app opened on it before the first sync and the saved tab was %s", async (_name, saved) => {
    const server = fakeServer({
      preferences: { layout: { tabs: [saved], active: 0 } },
      tasks: [{ id: "a", title: "Undated", status: "inbox", position: 1, tags: [] }]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    location.hash = "#/inbox";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    await wait(30);
    await store.refresh();
    await wait(30);
    expect(root.querySelector('.tab[aria-selected="true"]')!.textContent).toContain("Unscheduled");
    expect(root.querySelector('.project-bar .chip[aria-pressed="true"]')?.textContent).toContain("Unscheduled");
    dispose();
  });
});

describe("the Calendar widget", () => {
  it("opens the calendar on the day clicked, and its tab keeps the days shown after", async () => {
    const server = fakeServer({
      preferences: { layout: { tabs: [{ route: "today" }], active: 0, root: { type: "split", dir: "row", sizes: [0.7, 0.3], children: [{ type: "main" }, { type: "leaf", active: 0, widgets: [{ kind: "calendar" }] }] } } }
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    location.hash = "#/today";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    await wait(30);
    const day = [...root.querySelectorAll<HTMLButtonElement>(".cal-grid button")].find((b) => b.textContent === "20")!;
    day.click();
    await wait(30);
    expect(location.hash).toBe("#/calendar");
    expect(root.querySelector('.calendar-page .col[data-date="2026-11-20"]')).not.toBeNull();

    // The tab keeps the days shown since, not the day clicked.
    const shown = () => [...root.querySelectorAll<HTMLElement>(".calendar-page .col[data-date]")].map((c) => c.dataset.date);
    root.querySelector<HTMLButtonElement>('.calendar-page [aria-label^="Next"]')!.click();
    await wait(30);
    const later = shown();
    expect(later).not.toContain("2026-11-20");
    root.querySelector<HTMLButtonElement>('[aria-label="New tab"]')!.click();
    await wait(30);
    [...root.querySelectorAll<HTMLButtonElement>('.tab[role="tab"]')].find((t) => t.textContent === "Calendar")!.click();
    await wait(30);
    expect(location.hash).toBe("#/calendar");
    expect(shown()).toEqual(later);
    dispose();
  });
});

describe("a tag chip in the shell", () => {
  it("opens the tag's page, but not while the tag's delete is held", async () => {
    const server = fakeServer({ tasks: [{ id: "a", title: "Water the plants", status: "inbox", position: 1, tags: ["home"] }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    location.hash = "#/tasks/list";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    await wait(30);
    const chip = () => root.querySelector<HTMLElement>('[data-tag="home"]')!;

    const held = store.holdTagDelete({ id: "tg1", name: "home" }, new Promise(() => {}));
    chip().click();
    await wait(30);
    expect(location.hash).toBe("#/tasks/list");
    expect(document.getElementById("note")!.textContent).toBe("#home was deleted.");

    held.undo();
    chip().click();
    await wait(30);
    expect(location.hash).toBe("#/tag/home");
    dispose();
  });
});

describe("the offline note in the shell", () => {
  it.each([
    ["kept on this device", false, "Can't reach the server. Changes are saved on this device and sync once you're back online."],
    ["held only in memory", true, "Can't reach the server. Some changes aren't saved on this device yet. Keep the app open until you're back online."]
  ])("says what happens to changes %s", async (_name, encrypted, text) => {
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const first = new Store(storage, { fetch: server.fetch });
    await first.refresh();
    if (encrypted) await encryptPages(server, first, "Lunch with Anna");
    await first.saveNow();
    first.stop();
    // Restarted with no network: the keys of an encrypted workspace cannot load.
    server.state.down = true;
    const store = Store.load(storage, { fetch: server.fetch });
    store.createPage("Plans", "Dinner with Bob");
    await store.saveNow();
    location.hash = "#/today";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    await store.sync();
    await wait(30);
    expect(store.offline).toBe(true);
    expect(document.getElementById("note")?.textContent).toBe(text);
    dispose();
    store.stop();
  });
});
