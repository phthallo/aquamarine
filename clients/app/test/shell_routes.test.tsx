// @vitest-environment jsdom
import { describe, it, expect, beforeAll } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { Shell } from "../src/screens/shell";
import { encryptPages } from "./account_key_fixture";
import { preload } from "./preload";

beforeAll(() => preload("screens/today", "screens/views", "screens/pages", "screens/calendar", "screens/tag", "screens/settings", "extensions/view"));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("an old address in the shell", () => {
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

describe("Settings in the shell", () => {
  it("switches sections inside the open Settings page without taking it off the screen", async () => {
    const server = fakeServer({});
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    location.hash = "#/settings/general";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    await wait(30);
    const page = root.querySelector(".page.settings")!;
    expect(page).not.toBeNull();
    let removed = false;
    const watch = new MutationObserver(() => { removed ||= !page.isConnected; });
    watch.observe(root, { childList: true, subtree: true });
    const tab = [...page.querySelectorAll<HTMLElement>("[role=tab]")].find((t) => t.textContent === "Appearance")!;
    tab.click();
    await wait(30);
    watch.disconnect();
    expect(location.hash).toBe("#/settings/appearance");
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(root.querySelector(".page.settings")).toBe(page);
    expect(removed).toBe(false);
    dispose();
  });
});

describe("an unknown address in the shell", () => {
  it("opens Today, with Today's name on the tab and in the address", async () => {
    const server = fakeServer({});
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    location.hash = "#/lists";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    await wait(30);
    expect(location.hash).toBe("#/today");
    expect(root.querySelector('.tab[aria-selected="true"]')!.textContent).toContain("Today");
    expect(root.querySelector('.side nav a[aria-current="page"]')?.textContent).toContain("Today");
    dispose();
  });

  it("keeps a saved views address", async () => {
    const server = fakeServer({});
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    location.hash = "#/view";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    await wait(30);
    expect(location.hash).toBe("#/view");
    expect(root.querySelector('.tab[aria-selected="true"]')!.textContent).toContain("Saved views");
    dispose();
  });
});

describe("the sidebar in the shell", () => {
  it("comes after a skip link that puts focus on the screen's heading", async () => {
    const server = fakeServer({});
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    location.hash = "#/today";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    await wait(30);
    const first = root.querySelector<HTMLElement>("a[href], button, [tabindex]:not([tabindex='-1'])")!;
    expect(first.textContent).toBe("Skip to main content");
    first.click();
    expect(location.hash).toBe("#/today");
    expect(document.activeElement).toBe(root.querySelector(".main h1"));
    dispose();
  });

  it("is entered by Tab at its first control, with the width handle last", async () => {
    const server = fakeServer({});
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    location.hash = "#/today";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    await wait(30);
    const stops = [...root.querySelectorAll<HTMLElement>("a[href], button, [tabindex]:not([tabindex='-1'])")];
    const inSidebar = stops.filter((el) => el.closest(".side"));
    expect(inSidebar[0]!.getAttribute("aria-label")).not.toBe("Resize sidebar");
    expect(stops[stops.indexOf(inSidebar.at(-1)!) + 1]!.getAttribute("aria-label")).toBe("Resize sidebar");
    dispose();
  });

  // The served page has <base href="/client/">, so a followed "#/…" link
  // would leave the app for /client/.
  it.each([
    ["off", false],
    ["on", true]
  ])("opens a link's route in the app with double-click new tab %s", async (_name, on) => {
    const server = fakeServer({ preferences: { double_click_new_tab: on } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    location.hash = "#/today";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    await wait(30);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, button: 0 });
    root.querySelector<HTMLElement>('.side nav a[href="#/calendar"]')!.dispatchEvent(click);
    await wait(300);
    expect(click.defaultPrevented).toBe(true);
    expect(location.hash).toBe("#/calendar");
    dispose();
  });

  // With the setting off a click shows the link in the current tab at once.
  // A hash change made before that click's hashchange arrives, back to the
  // route the tab had, must still reach the tab.
  it("keeps the tab on a hash changed right after a link click with double-click new tab off", async () => {
    const server = fakeServer({ preferences: { double_click_new_tab: false } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    location.hash = "#/today";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    await wait(30);
    root.querySelector<HTMLElement>('.side nav a[href="#/calendar"]')!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, button: 0 }));
    location.hash = "#/today";
    await wait(30);
    root.querySelector<HTMLElement>('button[aria-label="New tab"]')!.click();
    await wait(30);
    root.querySelector<HTMLElement>(".tab-list [role=tab]")!.click();
    await wait(30);
    expect(location.hash).toBe("#/today");
    dispose();
  });
});

describe("opening what another tab already shows", () => {
  it.each([
    ["off", false],
    ["on", true]
  ])("switches to that tab instead of copying it into the current one, with double-click new tab %s", async (_name, on) => {
    const personal = "ext/personal/home";
    const server = fakeServer({
      preferences: {
        double_click_new_tab: on,
        layout: { tabs: [{ route: "page/p1" }, { route: "calendar" }, { route: personal }], active: 2 }
      },
      pages: [{ id: "p1", title: "memory", icon: null, updated_at: "2026-11-01T10:00:00Z" }]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    location.hash = `#/${personal}`;
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    await wait(30);
    const tabs = () => [...root.querySelectorAll(".tab")].map((t) => `${t.textContent}${t.getAttribute("aria-selected") === "true" ? "*" : ""}`);
    const click = (selector: string) => root.querySelector<HTMLElement>(selector)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1, button: 0 }));
    const third = tabs()[2];
    expect(tabs().slice(0, 2)).toEqual(["memory", "Calendar"]);
    expect(third.endsWith("*")).toBe(true);

    click('.side nav a[href="#/calendar"]');
    await wait(300);
    expect(tabs()).toEqual(["memory", "Calendar*", third.replace("*", "")]);
    click('.side a.tree-row.note[href="#/page/p1"]');
    await wait(300);
    expect(location.hash).toBe("#/page/p1");
    expect(tabs()).toEqual(["memory*", "Calendar", third.replace("*", "")]);
    dispose();
  });

  it.each([
    ["off", false],
    ["on", true]
  ])("switches to that tab when the app opens at its address, with double-click new tab %s", async (_name, on) => {
    const server = fakeServer({
      preferences: { double_click_new_tab: on, layout: { tabs: [{ route: "page/p1" }, { route: "calendar" }, { route: "today" }], active: 2 } },
      pages: [{ id: "p1", title: "memory", icon: null, updated_at: "2026-11-01T10:00:00Z" }]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    location.hash = "#/page/p1";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    await store.refresh();
    await wait(30);
    const tabs = () => [...root.querySelectorAll(".tab")].map((t) => `${t.textContent}${t.getAttribute("aria-selected") === "true" ? "*" : ""}`);
    expect(tabs()).toEqual(["memory*", "Calendar", "Today"]);
    expect(location.hash).toBe("#/page/p1");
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
