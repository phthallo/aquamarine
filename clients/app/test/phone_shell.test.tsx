// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { Shell } from "../src/screens/shell";
import { screen } from "./screen_media";
import { watchKeyboardInset } from "../src/ui/keyboard-inset";
import { preload } from "./preload";

beforeAll(() => preload("screens/today", "screens/views", "screens/pages"));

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
    expect(root.querySelector<HTMLElement>(".bottom-nav")!.hidden).toBe(true);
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
    expect(bell.querySelector(".badge")!.textContent).toBe("1");
    bell.click();
    // The panel loads on first open.
    const row = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>("[role=dialog].notif-sheet button.notif");
      expect(el).not.toBeNull();
      return el!;
    });
    expect(row.textContent).toContain("Weekly review is waiting");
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
