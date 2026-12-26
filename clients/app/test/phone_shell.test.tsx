// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { Shell } from "../src/screens/shell";
import { screen } from "./screen_media";
import { watchKeyboardInset } from "../src/ui/keyboard-inset";
import { preload } from "./preload";
import { saveEink } from "../src/eink";

beforeAll(() => preload("screens/today", "screens/views", "screens/pages", "extensions/view"));

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

async function mount(options = {}) {
  const server = fakeServer(options);
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  location.hash = "#/today";
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Shell store={store} />, root);
  return { server, store, root, dispose };
}

describe("the phone shell", () => {
  it("marks the root as the phone layout on a phone and on the Nomad, and not on a desktop", async () => {
    for (const [width, height, pointer, phone] of [[360, 780, "coarse", "on"], [749, 998, "coarse", "on"], [1280, 800, "fine", "off"]] as const) {
      screen(width, height, pointer);
      const { dispose } = await mount();
      expect(document.documentElement.dataset.phone).toBe(phone);
      dispose();
      expect(document.documentElement.dataset.phone).toBeUndefined();
    }
  });

  it("leaves Back and Forward out of a phone's bar, still numbering the history for the system Back, and keeps Back on e-ink", async () => {
    screen(360, 780, "coarse");
    const { root, dispose } = await mount();
    const bar = () => root.querySelector(".mobile-bar")!;
    const firstButton = () => bar().querySelector("button")!.getAttribute("aria-label");
    expect(firstButton()).toBe("Open sidebar");
    const { canGoBack } = await import("../src/history_nav");
    // The shell loads the history code on its own; it numbers the steps once loaded.
    await import("../src/ui/history-buttons");
    await new Promise((r) => setTimeout(r, 20));
    [...root.querySelectorAll<HTMLElement>(".bottom-nav > *")].find((el) => el.textContent?.includes("Lists"))!.click();
    await vi.waitFor(() => expect(canGoBack()).toBe(true));
    expect(bar().querySelector("[aria-label='Back']")).toBeNull();
    dispose();

    // An e-ink phone has no Back gesture; Forward goes, for the title's room,
    // and stays on the Nomad, which has room for both.
    saveEink(true);
    const eink = await mount();
    await vi.waitFor(() => expect(eink.root.querySelector(".mobile-bar [aria-label='Back']")).not.toBeNull());
    expect(eink.root.querySelector(".mobile-bar [aria-label='Forward']")).toBeNull();
    eink.dispose();

    screen(749, 998, "coarse");
    const nomad = await mount();
    await vi.waitFor(() => expect(nomad.root.querySelector(".mobile-bar [aria-label='Forward']")).not.toBeNull());
    nomad.dispose();

    screen(1280, 800, "fine");
    const wide = await mount();
    await vi.waitFor(() => expect(wide.root.querySelector(".history-buttons [aria-label='Forward']")).not.toBeNull());
    wide.dispose();
    saveEink(false);
  });

  it("shows Back and Forward in a browser tab, in a wide window and in the bar of a narrow one", async () => {
    screen(1280, 800, "fine");
    const wide = await mount();
    await vi.waitFor(() => expect(wide.root.querySelector(".history-buttons [aria-label='Forward']")).not.toBeNull());
    wide.dispose();

    screen(700, 800, "fine");
    const { root, dispose } = await mount();
    await vi.waitFor(() => expect(root.querySelector(".mobile-bar [aria-label='Back']")).not.toBeNull());
    expect(root.querySelector(".mobile-bar [aria-label='Forward']")).not.toBeNull();
    dispose();
  });

  it("starts More with Collections, the shown collections and the other extension tabs", async () => {
    screen(360, 780, "coarse");
    const server = fakeServer({ preferences: { sidebar: { shown: ["ext/plants/garden"] } } });
    const listed = (id: string, view: string, name: string) => ({ extensionId: id, id: view, name: id, icon: "star", listing: { collection: id, name, singular: id, icon: "star", view, title: "name" } });
    const store = new Store(memoryStorage({
      server: "https://s", token: "tok", account: "a1",
      "ext_enabled:a1": '["films","plants","goals"]', "ext_installed:a1": '["films","plants","goals"]',
      "ext_views:a1": JSON.stringify([listed("films", "library", "Films"), listed("plants", "garden", "Plants"), { extensionId: "goals", id: "goals", name: "Goals", icon: "star" }])
    }), { fetch: server.fetch });
    await store.refresh();
    // Films has no row of its own, so Collections stands for it.
    location.hash = "#/ext/films/library";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    root.querySelector<HTMLElement>(".mobile-bar [aria-label='More']")!.click();
    const rows = await vi.waitFor(() => {
      const found = [...document.querySelectorAll(".more-list .more-row")].map((r) => r.textContent?.trim());
      expect(found).toContain("Settings");
      return found;
    });
    expect(rows).toEqual(["Collections", "Plants", "Goals", "Focus", "Activity", "Workflows and agents", "Routines", "Unscheduled", "Settings"]);
    expect([...document.querySelectorAll(".more-list [aria-current]")].map((r) => r.textContent?.trim())).toEqual(["Collections"]);
    await vi.waitFor(() => expect(root.querySelector(".ext-view")).not.toBeNull());
    dispose();
  });

  it("counts waiting changes once, on Today's Needs you tab, with no row above the bottom bar and no count on More", async () => {
    screen(360, 780, "coarse");
    const server = fakeServer({});
    server.me.user.ai_enabled = true;
    const add = (id: string, title: string) => ({ id, tool: "tasks_create", summary: `Add task “${title}”`, arguments: { title } });
    const ai = fakeAi(server, [add("a1", "Call the dentist"), add("a2", "Book a haircut")], { saved: true });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    await store.refresh();
    location.hash = "#/today";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    const tab = await vi.waitFor(() => {
      const el = root.querySelector<HTMLElement>("#today-tab-needs[aria-label='Needs you, 2 waiting']");
      expect(el).not.toBeNull();
      return el!;
    });
    expect(tab.textContent).toBe("Needs you 2");
    expect(tab.querySelector(".presence-dot")).toBeNull();
    expect(root.querySelector(".ai-review-bar")).toBeNull();
    expect(root.querySelector(".mobile-bar .more .badge")).toBeNull();
    dispose();
  });

  it("turns the top bar into the search field with Cancel, lists the results under it, and puts the bar back on Cancel", async () => {
    screen(360, 780, "coarse");
    const { root, dispose } = await mount();
    const bar = () => root.querySelector(".mobile-bar")!;
    bar().querySelector<HTMLElement>("[aria-label='Search and commands']")!.click();
    const field = await vi.waitFor(() => bar().querySelector<HTMLInputElement>(".head-search input") ?? Promise.reject(new Error("no field")));
    await vi.waitFor(() => expect(document.activeElement).toBe(field));
    expect(bar().querySelector("[aria-label='Open sidebar']")).toBeNull();
    expect(bar().querySelector(".head-results [role=listbox]")).not.toBeNull();
    expect(root.querySelector("[role=dialog]")).toBeNull();
    [...bar().querySelectorAll("button")].find((b) => b.textContent === "Cancel")!.click();
    expect(bar().querySelector(".head-search")).toBeNull();
    expect(document.activeElement).toBe(bar().querySelector("[aria-label='Search and commands']"));
    dispose();
  });

  it("names the screen in the bar with one pane, and an open note as Notes", async () => {
    screen(360, 780, "coarse");
    const { root, dispose } = await mount({ pages: [{ id: "p1", kind: "page", title: "Meeting notes: Q1 planning", updated_at: "2026-11-01T10:00:00Z" }] });
    const title = () => root.querySelector(".mobile-bar .pane-title")?.textContent;
    await vi.waitFor(() => expect(title()).toBe("Today"));
    location.hash = "#/page/p1";
    await vi.waitFor(() => expect(title()).toBe("Notes"));
    dispose();
  });

  it("goes to Lists and Notes from the bottom bar and marks each current, Notes also on an open note", async () => {
    screen(390, 844, "coarse");
    const { root, dispose } = await mount();
    const item = (label: string) => [...root.querySelectorAll<HTMLElement>(".bottom-nav > *")].find((el) => el.textContent?.includes(label))!;
    expect(item("Today").getAttribute("aria-current")).toBe("page");
    item("Lists").click();
    await vi.waitFor(() => expect(location.hash).toMatch(/^#\/tasks/));
    await vi.waitFor(() => expect(item("Lists").getAttribute("aria-current")).toBe("page"));
    expect(item("Today").getAttribute("aria-current")).toBeNull();
    item("Notes").click();
    await vi.waitFor(() => expect(location.hash).toMatch(/^#\/pages/));
    await vi.waitFor(() => expect(item("Notes").getAttribute("aria-current")).toBe("page"));
    expect(root.querySelector(".app.drawer-open")).toBeNull();
    item("Today").click();
    await vi.waitFor(() => expect(item("Notes").getAttribute("aria-current")).toBeNull());
    location.hash = "#/page/p1";
    await vi.waitFor(() => expect(item("Notes").getAttribute("aria-current")).toBe("page"));
    dispose();
  });

  it("puts the cursor in today's write box from the bottom bar's capture button, docking the tray off Today", async () => {
    screen(390, 844, "coarse");
    const { root, dispose } = await mount();
    const capture = () => root.querySelector<HTMLElement>(".bottom-nav button[aria-label='Capture']")!;
    const box = await vi.waitFor(() => {
      const el = root.querySelector<HTMLTextAreaElement>(".content .today-tray[data-today] textarea");
      expect(el).not.toBeNull();
      return el!;
    });
    capture().click();
    expect(document.activeElement).toBe(box);
    expect(root.querySelector(".app > .today-tray.docked")).toBeNull();

    location.hash = "#/tasks";
    await vi.waitFor(() => expect(root.querySelector(".content .today-tray")).toBeNull());
    capture().click();
    const docked = root.querySelector<HTMLElement>(".app > .today-tray.docked");
    expect(docked).not.toBeNull();
    expect(document.activeElement).toBe(docked!.querySelector("textarea"));
    expect(root.querySelector<HTMLElement>(".bottom-nav")!.hidden).toBe(false);
    expect(capture().getAttribute("aria-expanded")).toBe("true");
    dispose();
  });

  it("closes the docked tray before the system Back leaves the screen, and from the capture button", async () => {
    screen(390, 844, "coarse");
    const { root, dispose } = await mount();
    const { back } = await import("../src/android");
    location.hash = "#/tasks";
    await vi.waitFor(() => expect(root.querySelector(".content .today-tray")).toBeNull());
    const capture = root.querySelector<HTMLElement>(".bottom-nav button[aria-label='Capture']")!;
    const docked = () => root.querySelector<HTMLElement>(".app > .today-tray.docked");

    for (const focusInside of [true, false]) {
      capture.focus();
      capture.click();
      if (!focusInside) (document.activeElement as HTMLElement).blur();
      expect(back("today", false)).toBe(true);
      expect(docked(), `focus inside: ${focusInside}`).toBeNull();
      expect(location.hash).toBe("#/tasks");
      await vi.waitFor(() => expect(document.activeElement).toBe(capture));
    }

    capture.click();
    root.querySelector<HTMLElement>(".mobile-bar button[aria-label='More']")!.click();
    const more = () => document.querySelector("[role=dialog].more-sheet:not([data-closed])");
    await vi.waitFor(() => expect(more()).not.toBeNull());
    expect(back("today", false)).toBe(true);
    expect(more()).toBeNull();
    expect(docked(), "Back closes only the sheet on top").not.toBeNull();
    capture.click();
    expect(docked()).toBeNull();
    dispose();
  });

  it("does one thing per system Back while the docked tray is open: ends an AI question, ends editing the sidebar, then closes", async () => {
    screen(390, 844, "coarse");
    const { server, store, root, dispose } = await mount();
    server.me.user.ai_enabled = true;
    await store.refresh();
    const { back } = await import("../src/android");
    location.hash = "#/tasks";
    await vi.waitFor(() => expect(root.querySelector(".content .today-tray")).toBeNull());
    root.querySelector<HTMLElement>(".bottom-nav button[aria-label='Capture']")!.click();
    const docked = () => root.querySelector<HTMLElement>(".app > .today-tray.docked");
    const ask = docked()!.querySelector<HTMLElement>("button[aria-label='Ask AI']")!;
    ask.click();
    expect(ask.getAttribute("aria-pressed")).toBe("true");
    (document.activeElement as HTMLElement).blur();
    expect(back("today", false)).toBe(true);
    expect(docked(), "the question ends first").not.toBeNull();
    expect(ask.getAttribute("aria-pressed")).toBe("false");

    root.querySelector<HTMLElement>(".mobile-bar [aria-label='Open sidebar']")!.click();
    const edit = root.querySelector<HTMLElement>(".side-edit")!;
    edit.click();
    expect(edit.textContent).toBe("Done");
    expect(back("today", false)).toBe(true);
    expect(edit.textContent).toBe("Edit");
    expect(docked(), "Back only ends the editing").not.toBeNull();
    expect(back("today", false)).toBe(true);
    expect(root.querySelector(".app.drawer-open")).toBeNull();
    expect(docked(), "Back only closes the sidebar").not.toBeNull();
    expect(back("today", false)).toBe(true);
    expect(docked()).toBeNull();
    dispose();
  });

  it("shows one write box when capture opens over another day's note, and gives that day's box back with its words", async () => {
    screen(390, 844, "coarse");
    const { root, dispose } = await mount();
    const step = await vi.waitFor(() => root.querySelector<HTMLElement>(".day-nav button[aria-label='Previous day']") ?? Promise.reject(new Error("no day steps")));
    step.click();
    const yesterday = await vi.waitFor(() => root.querySelector<HTMLTextAreaElement>(".content .today-tray:not([data-today]) textarea") ?? Promise.reject(new Error("no box")));
    yesterday.value = "forgot the milk";
    yesterday.dispatchEvent(new InputEvent("input", { bubbles: true }));
    const capture = root.querySelector<HTMLElement>(".bottom-nav button[aria-label='Capture']")!;
    const shown = () => [...root.querySelectorAll<HTMLElement>(".today-tray")].filter((el) => !el.hidden).map((el) => el.getAttribute("aria-label"));
    capture.click();
    expect(shown()).toEqual(["Today's note"]);
    capture.click();
    expect(shown()).toEqual(["Yesterday's note"]);
    expect(root.querySelector<HTMLTextAreaElement>(".content .today-tray textarea")!.value).toBe("forgot the milk");
    dispose();
  });

  it("closes the docked tray when its arrow shows the note", async () => {
    screen(390, 844, "coarse");
    const { root, dispose } = await mount();
    location.hash = "#/tasks";
    await vi.waitFor(() => expect(root.querySelector(".bottom-nav [aria-current]")?.textContent).toContain("Lists"));
    root.querySelector<HTMLElement>(".bottom-nav button[aria-label='Capture']")!.click();
    [...root.querySelectorAll<HTMLElement>(".docked .tray-head button")].find((b) => b.getAttribute("aria-label") === "Open today's note")!.click();
    await vi.waitFor(() => expect(location.hash).toMatch(/^#\/page\//));
    expect(root.querySelector(".app > .today-tray.docked")).toBeNull();
    dispose();
  });

  it("moves the docked tray's words and focus to Today's own box when Today comes on screen", async () => {
    screen(390, 844, "coarse");
    const { root, dispose } = await mount();
    const docked = () => root.querySelector<HTMLElement>(".app > .today-tray.docked");
    const todayBox = () => root.querySelector<HTMLTextAreaElement>(".content .today-tray[data-today] textarea");
    await vi.waitFor(() => expect(todayBox()).not.toBeNull());
    location.hash = "#/tasks";
    await vi.waitFor(() => expect(todayBox()).toBeNull());
    root.querySelector<HTMLElement>(".bottom-nav button[aria-label='Capture']")!.click();
    const typed = docked()!.querySelector("textarea")!;
    typed.value = "ring the venue";
    typed.dispatchEvent(new InputEvent("input", { bubbles: true }));

    location.hash = "#/today";
    await vi.waitFor(() => expect(todayBox()).not.toBeNull());
    await vi.waitFor(() => expect(docked()).toBeNull());
    const box = todayBox()!;
    expect(box.value).toBe("ring the venue");
    expect(document.activeElement).toBe(box);
    expect(root.querySelector<HTMLElement>(".bottom-nav")!.hidden).toBe(false);
    dispose();
  });

  it("hides the bottom bar while Android's keyboard shrinks the window under a focused field", async () => {
    screen(390, 844, "coarse");
    const height = window.innerHeight;
    const { root, dispose } = await mount();
    const stop = watchKeyboardInset();
    const nav = () => root.querySelector<HTMLElement>(".bottom-nav")!;
    const box = await vi.waitFor(() => root.querySelector<HTMLTextAreaElement>(".today-tray[data-today] textarea") ?? Promise.reject(new Error("no write box")));
    const resize = (px: number) => { Object.defineProperty(window, "innerHeight", { configurable: true, value: px }); window.dispatchEvent(new Event("resize")); };
    box.focus();
    resize(height - 300);
    await vi.waitFor(() => expect(nav().hidden).toBe(true));
    resize(height);
    await vi.waitFor(() => expect(nav().hidden).toBe(false));
    stop();
    Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
    dispose();
  });

  it("explains a failed sync under the top bar and lists Settings and the reason in More", async () => {
    screen(390, 844, "coarse");
    const { store, root, dispose } = await mount();
    store.error = "Unlock your keychain to sync";
    store.changed();
    await vi.waitFor(() => expect(root.querySelector(".sync-banner")?.textContent).toContain("Sync failed: Unlock your keychain to sync."));
    // Announced once, from outside the row that writing mode hides.
    expect([...root.querySelectorAll("[role=status]")].filter((el) => el.textContent!.includes("Sync failed")).map((el) => el.className)).toEqual(["sr-only"]);

    expect(root.querySelector(".bottom-nav")!.textContent).not.toContain("More");
    root.querySelector<HTMLElement>(".mobile-bar button[aria-label='More']")!.click();
    const sheet = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>("[role=dialog].more-sheet");
      expect(el).not.toBeNull();
      return el!;
    });
    const links = [...sheet.querySelectorAll("a")].map((a) => a.textContent);
    expect(links).toContain("Settings");
    expect(links).toContain("Routines");
    expect(links).not.toContain("Notes");
    expect(sheet.textContent).toContain("Unlock your keychain to sync.");
    dispose();
  });

  it("signs out from the end of the More sheet, after asking", async () => {
    screen(390, 844, "coarse");
    const { store, root, dispose } = await mount();
    const signOut = vi.spyOn(store, "signOut").mockResolvedValue(undefined);
    root.querySelector<HTMLElement>(".mobile-bar button[aria-label='More']")!.click();
    const last = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>("[role=dialog].more-sheet > .more-sync ~ button.more-row");
      expect(el?.textContent).toBe("Sign out");
      return el!;
    });
    last.click();
    const confirm = await vi.waitFor(() => [...document.querySelectorAll<HTMLButtonElement>("[role=alertdialog] button, [role=dialog] button")].find((b) => b.textContent === "Sign out" && b !== last) ?? Promise.reject(new Error("no confirm")));
    expect(signOut).not.toHaveBeenCalled();
    confirm.click();
    await vi.waitFor(() => expect(signOut).toHaveBeenCalled());
    dispose();
  });

  it("counts unread notifications that need the person on the top bar's bell, which opens them in a sheet", async () => {
    screen(390, 844, "coarse");
    const notification = { id: "n1", kind: "workflow_review", title: "Weekly review is waiting", body: null, path: "/a1/tasks/t1", data: null, read_at: null, created_at: new Date().toISOString() };
    const update = { id: "n2", kind: "extension_updated", title: "Updated People to 2.13.3", body: null, path: "/a1/settings/extensions", data: null, read_at: null, created_at: new Date().toISOString() };
    const { root, dispose } = await mount({ notifications: [notification, update] });
    const bell = await vi.waitFor(() => {
      const el = root.querySelector<HTMLElement>(".mobile-bar button[aria-label='Notifications, 1 new']");
      expect(el).not.toBeNull();
      return el!;
    });
    expect(bell.textContent).toBe("");
    bell.click();
    // The panel loads on first open.
    const panel = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>("[role=dialog].notif-sheet [role=tabpanel]");
      expect(el).not.toBeNull();
      return el!;
    });
    expect(panel.textContent).toContain("Weekly review is waiting");
    dispose();
  });

  it("marks a workspace nobody has finished onboarding in as not set up in the workspace sheet", async () => {
    screen(390, 844, "coarse");
    const { server, store, root, dispose } = await mount();
    server.me.accounts.push({ id: "a2", name: "Side project", onboarded: false });
    await store.refresh();
    root.querySelector<HTMLElement>("button.workspace")!.click();
    const names = await vi.waitFor(() => {
      const rows = [...document.querySelectorAll<HTMLElement>("[role=dialog] .workspace-list .name")];
      expect(rows).toHaveLength(2);
      return rows;
    });
    expect(names.map((n) => n.querySelector(".hint")?.textContent ?? null)).toEqual([null, "Not set up"]);
    dispose();
  });

  it("renames the workspace from the workspace sheet, and offers Rename and Delete only to those allowed, Delete only with another workspace", async () => {
    screen(390, 844, "coarse");
    const { server, store, root, dispose } = await mount();
    const actions = () => [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] .workspace-actions button")];
    root.querySelector<HTMLElement>("button.workspace")!.click();
    await vi.waitFor(() => expect(actions().map((b) => b.textContent)).toEqual(["New workspace…", "Workspace settings", "Rename workspace…"]));
    actions().find((b) => b.textContent === "Rename workspace…")!.click();
    const input = await vi.waitFor(() => document.querySelector<HTMLInputElement>("[role=dialog] input[maxlength='100']") ?? Promise.reject(new Error("no dialog yet")));
    expect(input.value).toBe("Personal");
    input.value = "  Home  ";
    input.dispatchEvent(new InputEvent("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(store.workspaceName).toBe("Home"));
    expect(server.state.requests.find((r: any) => r.method === "PATCH" && r.path === "/accounts/a1")?.body).toEqual({ name: "Home" });
    expect(root.querySelector("button.workspace")!.getAttribute("title")).toBe("Switch workspace: Home");
    server.me.accounts.push({ id: "a2", name: "Side project" });
    await store.refresh();
    root.querySelector<HTMLElement>("button.workspace")!.click();
    await vi.waitFor(() => expect(actions().map((b) => b.textContent)).toEqual(["New workspace…", "Workspace settings", "Rename workspace…", "Delete workspace…"]));
    dispose();

    document.body.replaceChildren();
    const member = await mount({ role: "member" });
    member.root.querySelector<HTMLElement>("button.workspace")!.click();
    await vi.waitFor(() => expect(actions().map((b) => b.textContent)).toEqual(["New workspace…", "Workspace settings"]));
    member.dispose();
  });
});
