// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { Shell } from "../src/screens/shell";
import { screen } from "./screen_media";
import { preload } from "./preload";

beforeAll(() => preload("screens/today"));

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

const NAMES = ["Zine", "Allotment", "Bakery", "Choir", "Dogfood", "Elm Street", "Finances", "Garden club", "Hiking", "Ironing board", "Jazz band", "Kitchen", "Lab notes", "Moving house", "Novel", "Orchard", "Pottery", "Quilting", "Reading group", "Side project", "Taxes", "Uni", "Volunteering", "Wedding"];

// On a phone the switcher opens from the sidebar drawer, as a sheet.
async function mount(names: string[], before?: (store: Store) => void, phone = false) {
  if (phone) screen(390, 844, "coarse");
  else screen(1440, 900, "fine");
  const server = fakeServer();
  server.me.accounts.push(...names.map((name, i) => ({ id: `a${i + 2}`, name })));
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  before?.(store);
  await store.refresh();
  location.hash = "#/today";
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Shell store={store} />, root);
  if (phone) root.querySelector<HTMLElement>("[aria-label='Open sidebar']")!.click();
  root.querySelector<HTMLElement>(".side button.workspace")!.click();
  await vi.waitFor(() => expect(document.querySelector(phone ? ".workspace-sheet" : ".workspace-menu")).not.toBeNull());
  return { store, dispose, root };
}

const menu = () => document.querySelector<HTMLElement>(".workspace-menu")!;
const labels = () => [...menu().querySelectorAll(".workspace-list .label")].map((el) => el.textContent);
const groups = () => [...menu().querySelectorAll(".workspace-group")].map((el) => el.textContent);

describe("the workspace switcher", () => {
  it("filters a long list as you type, and picks with the arrow keys and Enter", async () => {
    const { store, dispose } = await mount(NAMES);
    const switched = vi.spyOn(store, "switchWorkspace").mockResolvedValue(undefined);
    const filter = menu().querySelector<HTMLInputElement>("input.workspace-filter")!;
    await vi.waitFor(() => expect(document.activeElement).toBe(filter));
    expect(groups()).toEqual(["Recent", "Other workspaces"]);

    const type = (text: string) => { filter.value = text; filter.dispatchEvent(new InputEvent("input", { bubbles: true })); };
    const key = (k: string) => filter.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
    type("GARDEN cl");
    expect(labels()).toEqual(["Garden club"]);
    expect(groups()).toEqual([]);
    type("zzz");
    expect(labels()).toEqual([]);
    expect(menu().textContent).toContain("No workspace matches");

    type("ro");
    expect(labels()).toEqual(["Ironing board", "Reading group", "Side project"]);
    key("ArrowDown");
    key("ArrowDown");
    key("ArrowDown");
    key("ArrowUp");
    key("ArrowDown");
    const active = document.getElementById(filter.getAttribute("aria-activedescendant")!)!;
    expect(active.querySelector(".label")!.textContent).toBe("Side project");
    key("Enter");
    await vi.waitFor(() => expect(switched).toHaveBeenCalledWith(store.accounts.find((a) => a.name === "Side project")!.id));
    // jsdom never ends the closing animation, so the menu stays mounted, marked closed.
    expect(document.querySelector(".workspace-menu")?.hasAttribute("data-closed") ?? true).toBe(true);

    dispose();
  });

  it("lists the five workspaces opened last first, newest first, then the rest by name", async () => {
    const opened = ["Hiking", "Zine", "Taxes", "Bakery", "Novel", "Uni"];
    const id = (name: string) => `a${NAMES.indexOf(name) + 2}`;
    const { dispose } = await mount(NAMES, (store) => {
      for (const name of opened) store.chooseWorkspace(id(name));
      store.chooseWorkspace("a1");
    });
    const recent = ["Personal", "Uni", "Novel", "Bakery", "Taxes"];
    expect(labels().slice(0, 5)).toEqual(recent);
    expect(labels().slice(5)).toEqual([...NAMES, "Personal"].filter((n) => !recent.includes(n)).sort((a, b) => a.localeCompare(b)));
    expect(menu().querySelector("[aria-current='true'] .label")!.textContent).toBe("Personal");
    dispose();
  });

  it("closes only the workspace sheet on Escape on a phone, leaving the sidebar drawer open", async () => {
    const { dispose, root } = await mount(NAMES, undefined, true);
    const drawerOpen = () => root.querySelector("[aria-label='Open sidebar']")!.getAttribute("aria-expanded");
    expect(drawerOpen()).toBe("true");
    (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    // jsdom never ends the closing animation, so the sheet stays mounted, marked closed.
    await vi.waitFor(() => expect(document.querySelector(".workspace-sheet")?.hasAttribute("data-closed") ?? true).toBe(true));
    expect(drawerOpen()).toBe("true");
    dispose();
  });

  it("keeps six or fewer workspaces as a plain list, with no filter or groups", async () => {
    const { dispose } = await mount(NAMES.slice(0, 5));
    expect(menu().querySelector("input")).toBeNull();
    expect(groups()).toEqual([]);
    expect(labels()).toEqual(["Personal", ...NAMES.slice(0, 5)]);
    expect([...menu().querySelectorAll(".workspace-actions button")].map((b) => b.textContent)).toContain("New workspace…");
    dispose();
  });
});
