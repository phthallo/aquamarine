// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { render } from "solid-js/web";
import { fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { ExtensionHost } from "../src/extensions/host";
import { inlineFrame } from "../src/extensions/frame_host";
import { hostFor, markDemo } from "../src/extensions/hosts";
import { inlineSandbox } from "../src/extensions/sandbox";
import { screenFor } from "../src/screens/routes";
import { Shell, type Nav } from "../src/screens/shell";
import { encryptRecords } from "./account_key_fixture";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { preload } from "./preload";

beforeAll(() => preload("screens/today", "screens/collections", "extensions/view"));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TYPED = 260;
const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

// Two extensions the app has never heard of: each is a manifest and a view.
// The app has no icon called valueOf, but every object has a key of that name.
const FILMS = {
  listing: { name: "Films", singular: "film", icon: "star", view: "library", title: "name", subtitle: "director", filters: ["format", "archived"], new: "new" },
  schema: { type: "object", properties: { name: { type: "string" }, director: { type: "string" }, format: { type: "string", enum: ["reel", "disc"] }, archived: { type: "boolean" } } }
};
const PLANTS = {
  listing: { name: "Plants", singular: "plant", icon: "valueOf", view: "garden", title: "name" },
  schema: { type: "object", properties: { name: { type: "string" } } }
};
const BOTH: Record<string, { listing: { view: string } }> ={ films: FILMS, plants: PLANTS };

let close = () => {};
afterEach(() => close());

const record = (extension: string, updated: string, data: Record<string, unknown>) =>
  ({ id: crypto.randomUUID(), extension_id: extension, collection: extension, data, updated_at: updated });

// The Collections screen with both extensions on. `answer` stands in front of
// the server: it can wait, or give a Response of its own.
async function collections(records: ReturnType<typeof record>[], { answer, before }: {
  answer?: (url: URL) => Promise<Response | void> | Response | void;
  before?: (server: ReturnType<typeof fakeServer>, store: Store) => Promise<unknown>;
} = {}) {
  const server = fakeServer({ records });
  const urls: string[] = [];
  const fetch = (async (url: string, init: RequestInit = {}) => {
    urls.push(url);
    return (await answer?.(new URL(url))) ?? server.fetch(url, init);
  }) as typeof globalThis.fetch;
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch, session: memoryStorage() });
  await store.refresh();
  const files = (async (url: string) => {
    const id = url.split("/").at(-2)!;
    if (url.endsWith("index.json")) return new Response(JSON.stringify(Object.keys(BOTH).map((name) => ({ id: name, name, url: `${name}/` }))));
    if (url.endsWith("manifest.json")) return new Response(JSON.stringify({ id, name: `The ${id} extension`, version: "1.0.0", minAppVersion: "0.1.0", scopes: [], main: "main.js", collections: { [id]: BOTH[id] } }));
    return new Response(`aquamarine.views.register({ id: "stats", name: "Stats", render: () => "" }); aquamarine.views.register({ id: "${BOTH[id]!.listing.view}", name: "${id}", render: ({ path }) => path ? "<h1>" + path + "</h1>" : '<header><h1>${id}</h1><div class="actions"><button data-go="new" data-key="n">New</button><button data-go="map">Map</button></div></header><div class="ext-toolbar"><input type="search" data-key="/"></div>' });`);
  }) as typeof globalThis.fetch;
  const host = new ExtensionHost(store, { fetch: files, sandbox: inlineSandbox });
  host.makeFrame = inlineFrame;
  await host.load();
  for (const entry of await host.index()) { await host.install(entry); await host.enable(entry.id); }
  await vi.waitFor(() => expect(host.collections().filter((c) => c.listing)).toHaveLength(2));
  await before?.(server, store);
  urls.length = 0;
  location.hash = "#/collections";
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Shell store={store} />, root);
  close = () => { dispose(); root.remove(); close = () => {}; };
  await vi.waitFor(() => expect(root.querySelector(".collections-screen")).not.toBeNull());
  // Going away and back draws the screen again.
  const page = () => root.querySelector<HTMLElement>(".collections-screen")!;
  const rows = () => [...root.querySelectorAll(".collections-screen .page-row")].map((r) => r.querySelector(".name")!.textContent);
  const field = () => page().querySelector<HTMLInputElement>("input[type=search]")!;
  const button = (name: string) => [...root.querySelectorAll<HTMLButtonElement>(".main .page > :not(.ext-view-body) button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name)!;
  return {
    server, store, host, page, rows, urls, field, button,
    // Collections' tabs, the chosen one marked.
    tabs: () => [...root.querySelectorAll<HTMLElement>(".main .page [role=tab]")].map((t) => `${t.textContent!.trim()}${t.getAttribute("aria-selected") === "true" ? " (chosen)" : ""}`),
    tab: (name: string) => [...root.querySelectorAll<HTMLElement>(".main .page [role=tab]")].find((t) => t.textContent!.trim() === name)!,
    view: () => root.querySelector<HTMLElement>(".main .ext-view-body")!,
    async leave(go: () => void) { go(); await vi.waitFor(() => expect(page()).toBeNull()); },
    async open(go: () => void) { go(); await vi.waitFor(() => expect(page()).not.toBeNull()); },
    type: (text: string) => { field().value = text; field().dispatchEvent(new InputEvent("input", { bubbles: true })); },
    // Opens the button's menu and picks one entry, by keyboard.
    async pick(name: string, entry: string) {
      const trigger = button(name);
      trigger.focus();
      fireEvent.keyDown(trigger, { key: "Enter" });
      const item = await vi.waitFor(() => { const el = [...document.querySelectorAll<HTMLElement>("[role^=menuitem]")].find((i) => i.textContent === entry); expect(el).toBeTruthy(); return el!; });
      item.focus();
      fireEvent.keyDown(item, { key: "Enter" });
      await wait(20);
    }
  };
}

// The rows that the header's search field lists for these words.
async function commandsFor(words: string) {
  const input = document.querySelector<HTMLInputElement>(".app-head .head-search input")!;
  input.focus();
  fireEvent.input(input, { target: { value: words } });
  return vi.waitFor(() => {
    const rows = [...document.querySelectorAll('.head-results [role="option"]')].map((row) => row.textContent);
    expect(rows).not.toEqual([]);
    return rows;
  });
}

describe("the tab of an extension that isn't installed", () => {
  const named = () => [
    document.querySelector(".tabs .tab .label")?.textContent,
    [...document.querySelectorAll(".path-crumbs > :not(.crumb-head) .crumb")].map((c) => c.textContent)
  ];

  it.each([
    ["the index has its name", "films", ["films", ["films"]]],
    ["the index doesn't have it", "nowhere", ["Extension", []]]
  ])("is named in the tab strip and the header when %s", async (_, id, names) => {
    const { host } = await collections([]);
    await host.uninstall("films");
    // Another index, which this device has not read yet.
    host.setIndexUrl("https://mirror.test/extensions/index.json");
    location.hash = `#/ext/${id}`;
    await vi.waitFor(() => expect(document.querySelector(".main .ext-view-body")?.textContent).toContain("isn't installed"));
    await wait(20);
    expect(named()).toEqual(names);
  });

  // The shell at a layout with Collections open and a tab of a missing
  // extension behind it, and the index at an address of its own.
  async function behind(index: (url: string) => Response | Promise<Response>, { main = true } = {}) {
    const route = "ext/films";
    const layout = main
      ? { tabs: [{ route: "collections" }, { route }], active: 0 }
      : { tabs: [{ route: "collections" }], root: { type: "split", dir: "row", sizes: [1, 1], children: [{ type: "main" }, { type: "leaf", active: 0, widgets: [{ kind: "calendar" }, { kind: "screen", route }] }] } };
    const reads: string[] = [];
    const { host } = await collections([], { before: async (_server, s) => {
      const h = hostFor(s)!;
      await h.uninstall("films");
      h.fetchFn = (async (url: string) => { reads.push(url); return index(url); }) as typeof globalThis.fetch;
      h.setIndexUrl("https://mirror.test/index.json");
      await s.updatePreferences({ layout });
    } });
    const label = () => document.querySelectorAll(main ? ".tabs .tab .label" : ".wtab .title")[1]?.textContent;
    return { host, reads, label };
  }
  const listing = (name: string) => new Response(JSON.stringify([{ id: "films", name, url: "films/" }]));

  it.each([["a tab", true], ["a pane's tab", false]])("has its name from a custom index in %s not opened yet", async (_, main) => {
    const { label, reads } = await behind(() => listing("Film club"), { main });
    await vi.waitFor(() => expect(label()).toBe("Film club"));
    expect(document.querySelector(".ext-view-body")).toBeNull();
    expect(reads).toEqual(["https://mirror.test/index.json"]);
  });

  it("keeps its name while a changed index address is read, then takes the new one", async () => {
    let answer!: (r: Response) => void;
    const { host, label, reads } = await behind((url) => (url.includes("mirror") ? listing("Film club") : new Promise<Response>((done) => { answer = done; })));
    location.hash = "#/ext/films";
    await vi.waitFor(() => expect(label()).toBe("Film club"));
    host.setIndexUrl("https://other.test/index.json");
    expect(label()).toBe("Film club");
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    answer(listing("Cinema"));
    await vi.waitFor(() => expect(label()).toBe("Cinema"));
  });

  it("falls back for a blank name, and gives a long one whole to the parts that cut it off", async () => {
    let name = " ";
    const { host, label, reads } = await behind(() => listing(name));
    location.hash = "#/ext/films";
    const says = () => document.querySelector(".main .ext-view-body")?.textContent;
    await vi.waitFor(() => expect(says()).toContain("isn't installed"));
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    await wait(20);
    expect([label(), says()]).toEqual(["Extension", "This tab's extension isn't installed on this device. Install it"]);
    name = "Film".repeat(60);
    host.setIndexUrl("https://other.test/index.json");
    await vi.waitFor(() => expect(label()).toBe(name));
    expect(document.querySelector(".main .ext-view-body .missing-name")?.textContent).toBe(name);
  });
});

describe("the Collections screen", () => {
  it("gives a collection its tab, rows, search, filters and New from the extension's manifest alone", async () => {
    const reel = record("films", day(1), { name: "Harbour Lights", director: "Ines", format: "reel" });
    const { page, rows, type, pick, button, tabs, tab } = await collections([
      reel,
      record("films", day(3), { name: "Night Bus", director: "Omar", format: "disc" }),
      record("films", day(4), { name: "Old Cut", archived: true }),
      record("plants", day(0), { name: "Fern" }),
      record("plants", day(2), {})
    ]);
    await vi.waitFor(() => expect(rows()).toEqual(["Fern", "Harbour Lights", "Untitled", "Night Bus"]));
    expect(tabs()).toEqual(["All (chosen)", "Films", "Plants"]);
    expect(tab("Plants").querySelector(".lucide-puzzle")).not.toBeNull();
    expect(page().querySelectorAll(".page-row")[1]!.getAttribute("href")).toBe(`#/ext/films/library/${reel.id}`);

    type("harbour");
    await vi.waitFor(() => expect(rows()).toEqual(["Harbour Lights"]));
    expect(tabs()).toHaveLength(3);
    type("");
    await pick("Collection", "Films");
    await vi.waitFor(() => expect(rows()).toEqual(["Harbour Lights", "Night Bus"]));
    await pick("Format", "disc");
    await vi.waitFor(() => expect(rows()).toEqual(["Night Bus"]));
    button("Clear all").click();
    expect(document.activeElement).toBe(button("Collection"));
    await vi.waitFor(() => expect(rows()).toHaveLength(4));

    // Only Films has a form for a new record.
    button("New film").click();
    expect(location.hash).toBe("#/ext/films/library/new");
  });

  it("opens a collection under the same tabs, hides them over its form, and falls back to All when its extension is turned off", async () => {
    const { host, page, button, tabs, tab, view, open } = await collections([]);
    tab("Films").focus();
    tab("Films").click();
    await vi.waitFor(() => expect(page()).toBeNull());
    expect([location.hash, tabs()]).toEqual(["#/ext/films/library", ["All", "Films (chosen)", "Plants"]]);
    await vi.waitFor(() => expect(document.activeElement).toBe(tab("Films")));
    // The heading above has the title and New, so the view's own are hidden.
    // What is left of its header is in the row with the search.
    const shown = () => [...view().querySelectorAll<HTMLElement>("h1, button")].filter((el) => !el.closest("[hidden]")).map((el) => el.textContent);
    await vi.waitFor(() => expect(shown()).toEqual(["Map"]));
    expect(view().querySelector("input")!.parentElement!.textContent).toContain("Map");
    expect(view().querySelector("header")!.hidden).toBe(true);
    fireEvent.keyDown(document.body, { key: "/" });
    await vi.waitFor(() => expect(document.activeElement).toBe(view().querySelector("input")));
    (document.activeElement as HTMLElement).blur();

    // The key of the hidden button still opens the form.
    fireEvent.keyDown(document.body, { key: "n" });
    await vi.waitFor(() => expect(shown()).toEqual(["new"]));
    expect([location.hash, tabs()]).toEqual(["#/ext/films/library/new", []]);
    history.back();
    await vi.waitFor(() => expect(tabs()).toEqual(["All", "Films (chosen)", "Plants"]));
    button("New film").click();
    await vi.waitFor(() => expect(tabs()).toEqual([]));
    history.back();
    await vi.waitFor(() => expect(tabs()).toHaveLength(3));

    // Plants has no form.
    tab("Plants").click();
    await vi.waitFor(() => expect(button("Plants actions")).toBeTruthy());
    await vi.waitFor(() => expect(button("Films actions")).toBeUndefined());
    expect([tabs(), button("New plant")]).toEqual([["All", "Films", "Plants (chosen)"], undefined]);
    await open(() => void host.disable("plants"));
    expect([location.hash, tabs()]).toEqual(["#/collections", ["All (chosen)", "Films"]]);
    expect(page().querySelector("[role=tabpanel]")!.getAttribute("aria-labelledby")).toBe(tab("All").id);

    // Its own address, as after a reload, still has a way to the others.
    location.hash = "#/ext/plants/garden";
    await vi.waitFor(() => expect(document.querySelector(".main .page")!.textContent).toContain("This tab's extension is off."));
    expect(tabs()).toEqual(["All", "Films"]);
  });

  it("opens a collection in a new tab with Ctrl+click, middle-click or the right-click menu", async () => {
    const { tab, leave, open } = await collections([]);
    const appTabs = () => document.querySelectorAll(".tabs .tab").length;
    const ways: ((el: HTMLElement) => unknown)[] = [
      (el) => fireEvent.click(el, { ctrlKey: true }),
      (el) => fireEvent(el, new MouseEvent("auxclick", { button: 1, bubbles: true })),
      async (el) => {
        fireEvent.contextMenu(el);
        const item = await vi.waitFor(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === "Open in new tab") ?? Promise.reject(new Error("no menu")));
        item.focus();
        fireEvent.keyDown(item, { key: "Enter" });
      }
    ];
    for (const [i, way] of ways.entries()) {
      await leave(() => void way(tab("Films")));
      expect([location.hash, appTabs()]).toEqual(["#/ext/films/library", i + 2]);
      await open(() => { location.hash = "#/collections"; });
    }
  });

  it("opens a collection in More the same ways", async () => {
    // Room for one tab of three.
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
    const box = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 60, 20));
    try {
      const { page, leave, open } = await collections([]);
      const appTabs = () => document.querySelectorAll(".tabs .tab").length;
      const entry = (name: string) => vi.waitFor(() => [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent!.trim() === name) ?? Promise.reject(new Error(`no ${name}`)));
      const films = async () => {
        const more = await vi.waitFor(() => page().querySelector<HTMLElement>(".tab-more:not([hidden]) button") ?? Promise.reject(new Error("no More")));
        more.focus();
        fireEvent.keyDown(more, { key: "Enter" });
        return entry("Films");
      };
      const press = (el: HTMLElement, how: MouseEventInit) => {
        el.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, ...how }));
        el.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, cancelable: true, ...how }));
        el.dispatchEvent(new MouseEvent(how.button ? "auxclick" : "click", { bubbles: true, cancelable: true, ...how }));
      };
      const ways: ((el: HTMLElement) => unknown)[] = [
        (el) => press(el, { ctrlKey: true }),
        (el) => press(el, { button: 1 }),
        async (el) => {
          fireEvent.contextMenu(el);
          const item = await entry("Open in new tab");
          item.focus();
          fireEvent.keyDown(item, { key: "Enter" });
        }
      ];
      for (const [i, way] of ways.entries()) {
        const item = await films();
        await leave(() => void way(item));
        expect([location.hash, appTabs()]).toEqual(["#/ext/films/library", i + 2]);
        await open(() => { location.hash = "#/collections"; });
      }
    } finally {
      width.mockRestore();
      box.mockRestore();
    }
  });

  it("waits for a second click where a double click opens a new tab", async () => {
    const { tab, tabs, leave, open } = await collections([], { before: (_server, store) => store.updatePreferences({ double_click_new_tab: true }) });
    const appTabs = () => document.querySelectorAll(".tabs .tab").length;
    fireEvent.click(tab("Films"), { detail: 1 });
    expect([location.hash, tabs()]).toEqual(["#/collections", ["All", "Films (chosen)", "Plants"]]);
    await leave(() => fireEvent.click(tab("Films"), { detail: 2 }));
    expect([location.hash, appTabs()]).toEqual(["#/ext/films/library", 2]);
    // The first app tab still shows All.
    await open(() => document.querySelector<HTMLElement>(".tabs .tab")!.click());
    expect([location.hash, tabs()]).toEqual(["#/collections", ["All (chosen)", "Films", "Plants"]]);
  });

  it("keeps the tab an arrow key chose while Enter opens it", async () => {
    const { tab, tabs, leave } = await collections([]);
    fireEvent.keyDown(tab("All"), { key: "ArrowRight" });
    await leave(() => {
      // What a browser sends for Enter.
      fireEvent.click(tab("Films"), { detail: 0 });
      expect(tabs()).toEqual(["All", "Films (chosen)", "Plants"]);
    });
    expect(location.hash).toBe("#/ext/films/library");
  });

  it("opens a collection in the main view from the tabs of a split pane", async () => {
    const { store } = await collections([]);
    const went: string[] = [];
    const pane = screenFor(store, { go: (route: string) => went.push(route) } as unknown as Nav, "collections");
    document.body.append(pane.el);
    const tab = (name: string) => [...pane.el.querySelectorAll<HTMLElement>("[role=tab]")].find((t) => t.textContent!.trim() === name)!;
    await vi.waitFor(() => expect(tab("Films")).toBeTruthy());
    fireEvent.keyDown(tab("All"), { key: "ArrowRight" });
    tab("All").click();
    expect(went).toEqual([]);
    tab("Films").click();
    expect(went).toEqual(["ext/films/library"]);
    expect(tab("All").getAttribute("aria-selected")).toBe("true");
    pane.dispose?.();
    pane.el.remove();
  });

  it("stands in the sidebar for every listed view, until its menu gives one a link of its own", async () => {
    const { server, store, pick, leave, open, tab } = await collections([]);
    const links = () => [...document.querySelectorAll('nav[aria-labelledby="side-extensions"] a:not(.nav-add)')].map((a) => `${a.textContent!.trim()}${a.hasAttribute("aria-current") ? " (current)" : ""}`);
    const path = () => [...document.querySelectorAll(".path-crumbs .crumb")].map((c) => c.textContent);
    // A view that no listing names keeps its own link.
    await vi.waitFor(() => expect(links()).toEqual(["Collections (current)", "Stats", "Stats"]));
    await leave(() => tab("Films").click());
    expect(links()).toEqual(["Collections (current)", "Stats", "Stats"]);
    expect(path()).toEqual(["Collections", "Films"]);

    await pick("Films actions", "Show in sidebar");
    await vi.waitFor(() => expect(links()).toEqual(["Collections", "Stats", "Films (current)", "Stats"]));
    await store.flush();
    expect(server.me.account.preferences.sidebar).toEqual({ shown: ["ext/films/library"] });
    await pick("Films actions", "Hide from sidebar");
    await vi.waitFor(() => expect(links()).toEqual(["Collections (current)", "Stats", "Stats"]));

    await open(() => document.querySelector<HTMLElement>(".path-crumbs a.crumb")!.click());
    expect(path()).toEqual([]);
    expect(await commandsFor("collections")).toContain("Collections");
  });

  it("says that there are none, with no link or command to it, in the demo without extensions", async () => {
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fakeServer().fetch, session: memoryStorage() });
    await store.refresh();
    markDemo(store);
    await new ExtensionHost(store).load();
    location.hash = "#/collections";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    close = () => { dispose(); root.remove(); close = () => {}; };
    await vi.waitFor(() => expect(root.querySelector(".collections-screen")!.textContent).toContain("No collections yet"));
    expect(root.querySelector('nav a[href="#/collections"]')).toBeNull();
    expect([...root.querySelectorAll("a")].map((a) => a.textContent)).not.toContain("Add extensions");
    expect(await commandsFor("collections")).not.toContain("Collections");
  });

  it("reads on past pages that hold only archived records, and shows more in order", async () => {
    const films = [
      ...Array.from({ length: 130 }, (_, i) => record("films", day(i / 100), { name: `Archived ${i}`, archived: true })),
      ...Array.from({ length: 60 }, (_, i) => record("films", day(10 + i), { name: `Film ${i}` }))
    ];
    const { rows, button } = await collections([...films, record("plants", day(12.5), { name: "Fern" }), record("plants", day(65.5), { name: "Moss" })]);
    await vi.waitFor(() => expect(rows()).toHaveLength(50));
    expect(rows().slice(0, 5)).toEqual(["Film 0", "Film 1", "Film 2", "Fern", "Film 3"]);
    button("Show more").click();
    await vi.waitFor(() => expect(rows()).toHaveLength(62));
    expect(rows().slice(48)).toEqual([...Array.from({ length: 7 }, (_, i) => `Film ${47 + i}`), "Film 54", "Film 55", "Moss", "Film 56", "Film 57", "Film 58", "Film 59"]);
    expect(button("Show more")).toBeUndefined();
  });

  it("finds an encrypted collection's record without sending the words of the search for it", async () => {
    const { rows, type, urls } = await collections([], { before: (server, store) => encryptRecords(server, store, [{ name: "Harbour Lights" }, { name: "Night Bus" }], "films", "films") });
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    type("harbour li");
    await vi.waitFor(() => expect(rows()).toEqual(["Harbour Lights"]));
    expect(urls.filter((u) => /harbour/i.test(u) && u.includes("/extensions/films/"))).toEqual([]);
  });

  it("searches this device's copy, and sends no search, while it can't tell whether a collection is encrypted", async () => {
    const { rows, type, urls } = await collections([record("films", day(1), { name: "Harbour Lights" }), record("plants", day(2), { name: "Fern" })], {
      answer: (url) => (url.pathname === "/api/v1/extensions" ? new Response(JSON.stringify({ error: "Down" }), { status: 503 }) : undefined)
    });
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    type("harbour");
    await vi.waitFor(() => expect(rows()).toEqual(["Harbour Lights"]));
    expect(urls.filter((u) => /harbour/i.test(u))).toEqual([]);
  });

  it("keeps the other collections when one fails, and reads it again on Try again without moving the focus", async () => {
    let down = true;
    const { page, rows, urls, button } = await collections([record("films", day(1), { name: "Night Bus" }), record("plants", day(0), { name: "Fern" })], {
      answer: (url) => (down && url.pathname.includes("/extensions/films/records/") ? new Response(JSON.stringify({ error: "Down" }), { status: 500 }) : undefined)
    });
    await vi.waitFor(() => expect(rows()).toEqual(["Fern"]));
    expect(page().querySelector(".load-failed")!.textContent).toContain("Couldn't load Films.");
    const again = button("Try again");
    again.focus();
    urls.length = 0;
    again.click();
    // A browser takes the focus off a button that is disabled.
    expect(again.matches(":enabled:focus")).toBe(true);
    await vi.waitFor(() => expect([urls.some((u) => u.includes("/extensions/films/records/")), page().querySelector(".collections-rows")!.getAttribute("aria-busy")]).toEqual([true, "false"]));
    expect(document.activeElement).toBe(again);
    down = false;
    const fern = page().querySelector<HTMLElement>(".page-row")!;
    fern.focus();
    button("Try again").click();
    await vi.waitFor(() => expect(rows()).toEqual(["Fern", "Night Bus"]));
    expect(document.activeElement).toBe(fern);
    expect(page().querySelector(".load-failed")).toBeNull();
  });

  it("brings the search and the filters back with Back, and never after a workspace switch", async () => {
    const { server, store, page, rows, type, pick, field, button, leave, open } = await collections([
      record("films", day(1), { name: "Harbour Lights" }),
      record("films", day(2), { name: "Night Bus" }),
      record("plants", day(3), { name: "Harbour Fern" })
    ]);
    server.me.accounts.push({ id: "a2", name: "Work", onboarded: true });
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    type("harbour");
    await pick("Collection", "Films");
    await vi.waitFor(() => expect(rows()).toEqual(["Harbour Lights"]));
    await leave(() => page().querySelector<HTMLElement>(".page-row")!.click());
    await open(() => history.back());
    await vi.waitFor(() => expect(rows()).toEqual(["Harbour Lights"]));
    expect([field().value, button("Collection: Films").getAttribute("aria-pressed")]).toEqual(["harbour", "true"]);
    expect(JSON.stringify(history.state)).not.toContain("harbour");

    // Opened again, not reached with Back: the entry that Back dropped had this place in the history.
    await leave(() => history.back());
    await open(() => { location.hash = "#/collections"; });
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    expect(field().value).toBe("");

    type("harbour");
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    // The other workspace opens on its own tab, and the browser's Back still reaches the entry before it.
    await leave(() => void store.switchWorkspace("a2"));
    await open(() => history.back());
    expect(field().value).toBe("");
  });

  it("keeps the rows until the answer is here, and drops the answer to a search that was typed over", async () => {
    let answer = () => {};
    const held = new Promise<void>((r) => { answer = r; });
    let asked = false;
    const { page, rows, type } = await collections([record("films", day(1), { name: "Night Bus" }), record("films", day(2), { name: "Harbour Lights" })], {
      answer: async (url) => { if (url.searchParams.get("query") === "night") { asked = true; await held; } }
    });
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    type("night");
    await vi.waitFor(() => expect(asked).toBe(true));
    await vi.waitFor(() => expect([...page().querySelectorAll("[role=status]")].map((s) => s.textContent)).toContain("Loading"));
    expect(rows()).toHaveLength(2);
    type("harbour");
    await vi.waitFor(() => expect(rows()).toEqual(["Harbour Lights"]));
    answer();
    await wait(TYPED);
    expect(rows()).toEqual(["Harbour Lights"]);
  });
});
