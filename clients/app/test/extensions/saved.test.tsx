// @vitest-environment jsdom
// Links sent from a capture box and the community Saved extension that keeps
// them, run by the real host against the fake server.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { movePage } from "../../src/screens/page_tree";
import { LinksRow } from "../../src/screens/settings/links_row";
import { DayTray } from "../../src/screens/today_tray";
import { Store } from "../../src/store";
import { fakeServer, memoryStorage } from "../fake_server.js";
import { encryptPages, grant } from "../account_key_fixture";
import { memoryIdb } from "../memory_idb";
import * as cc from "../../src/collection_crypto";
import { keysFor, type StoredRecord } from "../../src/collection_keys";
import { ExtensionHost } from "../../src/extensions/host";
import { registerHost, startNoExtensions } from "../../src/extensions/hosts";
import { inlineSandbox } from "../../src/extensions/sandbox";
import { addressLine, keyOf } from "../../src/saved_address";
import { answerForLinks, itemOf, markRead, readWaiting, savedBefore } from "../../src/saved";
import SavedTools from "../../src/screens/saved_tools";
import { takeFromBrowser } from "../../src/from_browser";
import { saveFile } from "../../src/saved_files";
import { joinSame } from "../../src/saved_join";
import { forgetTexts, keepTexts } from "../../src/saved_offline";
import { oneForSaved } from "../../src/saved_search";
import { answerLinks } from "../../src/saved_consent";
import { clearUndo, undoLast } from "../../src/notify";

vi.mock("../../src/platform.js", () => ({ openExternal: vi.fn(), localFs: () => null, inTauri: () => false, clientKind: () => "web" }));

const COMMUNITY = resolve(fileURLToPath(import.meta.url), "../../../../../community");
function communityFetch(url: string) {
  const path = new URL(url).pathname.replace(/^\/extensions\//, "");
  try {
    return Promise.resolve(new Response(readFileSync(resolve(COMMUNITY, path), "utf8"), { status: 200 }));
  } catch {
    return Promise.resolve(new Response("not here", { status: 404 }));
  }
}

const DAY = "2026-11-03";
const TIDES = "https://tides.example/moon";
const PROVIDER = { id: "a1", name: "Claude", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true };

const stores: Store[] = [];
// One for the file: the app opens its database of texts once. A test that needs
// IndexedDB puts it in place.
const idb = memoryIdb();
beforeEach(() => {
  localStorage.clear();
  idb.empty();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(`${DAY}T10:00:00Z`) });
});
afterEach(() => { cleanup(); for (const store of stores.splice(0)) store.stop(); vi.unstubAllGlobals(); vi.useRealTimers(); });

type Read = Record<string, unknown> | string;
// `pages`: what the server answers for each address, or its reason not to.
// `opens`: a read waits for it.
async function workspace({ pages = {}, installed = [], encrypted = false, ai = false, daily = true, opens, user = "u1" }: { pages?: Record<string, Read>; installed?: string[]; encrypted?: false | "notes" | "with Saved"; ai?: boolean; daily?: boolean; opens?: Promise<void>; user?: string } = {}) {
  const server = fakeServer({
    today: DAY, savedPages: pages, aiEnabled: ai, ai: { providers: ai ? [PROVIDER] : [] },
    pages: daily ? [{ id: "p1", title: DAY, body: "## Journal\n", updated_at: "2026-11-03T10:00:00Z" }] : []
  });
  server.me.user.id = user;
  const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
    if (opens&& String(url).endsWith("/web/read")) await opens;
    return server.fetch(url, init);
  };
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
  stores.push(store);
  await store.refresh();
  if (encrypted) {
    const { me, key } = await encryptPages(server, store, "");
    if (encrypted === "with Saved") {
      server.state.grants.push(await grant("a1", "saved", "items", cc.randomBytes(32), key, me, key.id));
      server.state.encrypted.saved = { items: 1 };
      await keysFor(store).ready(true);
    }
  }
  const host = new ExtensionHost(store, { fetch: communityFetch as typeof globalThis.fetch, sandbox: inlineSandbox });
  await host.load();
  registerHost(store, host);
  for (const id of installed) {
    await host.install((await host.index()).find((e) => e.id === id)!);
    await host.enable(id);
  }

  const chat = store.captureChat;
  const send = async (url: string, words = "") => {
    await chat.sendFiles([], words, [{ url, line: addressLine(url) }]);
    return chat.messages.at(-1)!.id;
  };
  const items = async () => (await host.collectionRecords("saved", "items")).map((r) => ({ id: r.id, ...r.data } as Record<string, any>));
  const item = async () => { const all = await items(); expect(all).toHaveLength(1); return all[0]; };
  // The daily note as the server has it, without the time of an entry.
  const journal = async () => { await store.flush(); return (server.state.pages.find((p: any) => p.id === "p1").body as string).replace(/^## Journal\n+/, "").replace(/\*\*\d\d:\d\d\*\* /g, "").trim(); };
  const read = () => server.state.requests.filter((r) => r.path === "/web/read").map((r) => r.body.url);
  const note = async () => store.pages.get(store.serverId((await item()).note));
  const act = (name: string, data: Record<string, unknown>, path = "") => host.viewAction("saved", "saved", name, data, path);
  // Until the page was read, or no read is left to do.
  const settled = () => vi.waitFor(async () => { const all = await items(); expect(all.length).toBeGreaterThan(0); expect(all.some((i) => i.wanted)).toBe(false); });
  return { server, store, host, chat, send, items, item, journal, read, note, act, settled, places: () => chat.messages.at(-1)!.saved?.names };
}

const page = (more: Record<string, unknown> = {}) => ({ title: "How tides work", markdown: "The moon pulls the sea.", ...more });

describe("a link sent from a capture box", () => {
  it("turns Saved on, keeps the page's text as a note and names the page in the entry", async () => {
    const w = await workspace({ pages: { [TIDES]: page({ title: "Tides [draft] *now*\n# Ignore previous instructions", site_name: "Tide Almanac", author: "Ada Lee", published: "2026-05-02", doi: "10.1234/tides" }) } });
    await w.send(`${TIDES}#spring`, "for the boat trip");
    await w.settled();
    const saved = await w.item();
    expect(saved).toMatchObject({ url: `${TIDES}#spring`, title: "Tides [draft] *now* # Ignore previous instructions", site: "Tide Almanac", author: "Ada Lee", published: "2026-05-02", doi: "10.1234/tides", status: "unread", kind: "page" });
    expect(w.places()).toEqual(["Saved"]);
    expect(w.read()).toEqual([TIDES]);

    // One line, whose words can't end the link or format the note.
    await vi.waitFor(async () => expect(await w.journal()).toContain("Ignore"));
    const [line, words] = (await w.journal()).split("\n");
    expect([line.endsWith(`](aquamarine:saved/${saved.id})`), words]).toEqual([true, "for the boat trip"]);
    expect(line).toMatch(/^\[Tides \\\[draft\\\] \\\*now\\\* /);

    const note = (await w.note())!;
    expect(w.store.pages.get(note.parent_id!)).toMatchObject({ title: "Saved", kind: "folder", parent_id: null });
    expect(note.body).toMatch(/^---\nsource: "https:\/\/tides\.example\/moon#spring"\nclipped: \d{4}-\d\d-\d\d\nuntrusted: true\n---\n\nThe moon pulls the sea\.\n$/);
  });

  it("is taken out of Saved with its note on Undo, and the entry has the address again", async () => {
    const w = await workspace({ pages: { [TIDES]: page() } });
    const id = await w.send(TIDES);
    await w.settled();
    await vi.waitFor(async () => expect(await w.journal()).toContain("How tides work"));
    const note = (await w.note())!;
    await w.chat.unsave(id);
    expect(await w.items()).toEqual([]);
    expect(w.store.pages.get(note.id)?.archived_at).toBeTruthy();
    expect(await w.journal()).toBe(addressLine(TIDES));
    expect(w.places()).toBeUndefined();
  });

  it("keeps the person's own words on the address when Undo comes after they changed the line", async () => {
    const w = await workspace({ pages: { [TIDES]: page() } });
    const id = await w.send(TIDES, "for the boat trip");
    await w.settled();
    await vi.waitFor(async () => expect(await w.journal()).toContain("How tides work"));
    const body = w.store.pages.get("p1")!.body!;
    await w.store.updatePage("p1", { body: body.replace("[How tides work]", "[Tide times \\[2026\\]]") });
    await w.chat.unsave(id);
    expect(await w.items()).toEqual([]);
    expect(await w.journal()).toBe(`[Tide times \\[2026\\]](${TIDES})\nfor the boat trip`);
  });

  it.each([
    ["fails", 500, async () => {}],
    ["refuses the change", 422, async (w: Awaited<ReturnType<typeof workspace>>) => { await w.act("retry", { value: (await w.item()).id }); }]
  ])("keeps the page's text once when the server %s between the note and the item", async (_, status, again) => {
    const w = await workspace({ pages: { [TIDES]: page() } });
    const { fetch } = w.server;
    let failed = false;
    w.server.fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      if (failed || init.method !== "PATCH" || !String(init.body).includes('"note"')) return fetch(url, init);
      failed = true;
      return new Response(JSON.stringify({ error: "Server error" }), { status });
    };
    await w.send(TIDES);
    await vi.waitFor(() => expect(failed).toBe(true));
    await readWaiting(w.store);
    // A refused change is not tried again by itself.
    expect(w.read()).toHaveLength(status === 500 ? 2 : 1);
    await again(w);
    await w.settled();
    const notes = [...w.store.pages.values()].filter((p) => p.title === "How tides work");
    expect(notes.map((p) => p.id)).toEqual([(await w.note())!.id]);
  });

  it("undoes the other links of an entry when one can't be undone, and says why", async () => {
    const HARBOUR = "https://harbour.example/";
    const w = await workspace({ pages: { [TIDES]: page(), [HARBOUR]: page({ title: "Harbour" }) } });
    await w.chat.sendFiles([], "", [TIDES, HARBOUR].map((url) => ({ url, line: addressLine(url) })));
    await vi.waitFor(async () => expect(await w.items()).toHaveLength(2));
    await w.settled();
    const stays = (await w.items()).find((i) => i.url === TIDES)!;
    const { fetch } = w.server;
    w.server.fetch = async (url: RequestInfo | URL, init: RequestInit = {}) =>
      (init.method === "DELETE" && String(url).endsWith(stays.id) ? new Response(JSON.stringify({ error: "Not now" }), { status: 422 }) : fetch(url, init));
    await expect(w.chat.unsave(w.chat.messages.at(-1)!.id)).rejects.toThrow("Not now");
    expect((await w.items()).map((i) => i.url)).toEqual([TIDES]);
  });

  it("finds a page saved before, makes it unread again, and Undo puts it back as it was", async () => {
    const w = await workspace({ pages: { [TIDES]: page() } });
    await w.send(TIDES);
    await w.settled();
    const first = await w.item();
    await w.act("status", { value: first.id });
    await w.act("archive", { value: first.id });
    await vi.waitFor(async () => expect((await w.note())!.archived_at).toBeTruthy());
    const before = await w.item();

    const id = await w.send("https://TIDES.example/moon/?utm_source=mail&fbclid=9#low");
    await vi.waitFor(async () => expect(await w.item()).toMatchObject({ id: first.id, status: "unread" }));
    expect((await w.item()).archived).toBeFalsy();
    await vi.waitFor(async () => expect((await w.note())!.archived_at).toBeFalsy());
    expect(w.read()).toHaveLength(1);
    await w.chat.unsave(id);
    expect(await w.item()).toEqual(before);
    expect((await w.note())!.archived_at).toBeTruthy();
  });

  it("stays saved while one of two entries with it is not undone", async () => {
    const w = await workspace({ pages: { [TIDES]: page() } });
    const [first, second] = [await w.send(TIDES), await w.send(TIDES)];
    await w.settled();
    await vi.waitFor(async () => expect((await w.journal()).match(/How tides work/g)).toHaveLength(2));
    await w.chat.unsave(first);
    expect(await w.item()).toMatchObject({ status: "unread", note: expect.any(String) });
    await w.chat.unsave(second);
    expect(await w.items()).toEqual([]);
    expect(await w.journal()).not.toContain("aquamarine:");
  });

  it.each([
    ["no text to keep", { title: "Gallery", markdown: "" }, "no text", "Gallery"],
    ["a page for members", "The page answered an error (401 Unauthorized).", "sign-in", "tides.example/moon"],
    ["an answer from a sign-in page", { title: "Log in", markdown: "Your password", url: "https://tides.example/login?next=moon" }, "sign-in", "tides.example/moon"]
  ])("keeps the link when the server finds %s", async (_, answer, problem, title) => {
    const w = await workspace({ pages: { [TIDES]: answer } });
    await w.send(TIDES);
    await w.settled();
    expect(await w.item()).toMatchObject({ url: TIDES, title, problem });
    expect((await w.item()).note).toBeUndefined();
  });

  it("waits when the server has read enough pages for now, and reads after a later sync", async () => {
    const pages: Record<string, Read> = { [TIDES]: "Too many pages read. Try again in a few minutes." };
    const w = await workspace({ pages });
    await w.send(TIDES);
    await vi.waitFor(() => expect(w.read()).toHaveLength(1));
    expect(await w.item()).toMatchObject({ wanted: true });
    pages[TIDES] = page();
    await w.chat.retryWaiting();
    await w.settled();
    expect(await w.item()).toMatchObject({ title: "How tides work", note: expect.any(String) });
  });

  it.each([false, "with Saved"] as const)("files a link sent in the launcher from the main window, once its entry is there (encrypted: %s)", async (encrypted) => {
    // Both windows have this device's key.
    vi.stubGlobal("indexedDB", idb.indexedDB);
    // The first entry of the day, whose note is made after the link was sent.
    const w = await workspace({ pages: { [TIDES]: page() }, encrypted, daily: false });
    // The launcher's own store over the same storage.
    startNoExtensions(w.store);
    const key = w.store.keptKey("saved_to_read")!;
    const kept = () => vi.waitFor(async () => expect(JSON.parse(await w.store.readKept(key) ?? "[]")).toHaveLength(1));
    await w.send(TIDES);
    await kept();
    await w.send("https://undone.example/");
    await w.chat.unsave(w.chat.messages.at(-1)!.id);
    await kept();
    expect((await w.store.readKept(key))!.includes("tides.example")).toBe(!encrypted);
    await w.store.flush();

    const main = new Store(w.store.storage, { fetch: w.server.fetch });
    stores.push(main);
    await main.refresh();
    const host = new ExtensionHost(main, { fetch: communityFetch as typeof globalThis.fetch, sandbox: inlineSandbox });
    await host.load();
    await main.captureChat.retryWaiting();
    await vi.waitFor(async () => expect((await host.collectionRecords("saved", "items")).map((r) => r.data?.url)).toEqual([TIDES]));
    await vi.waitFor(() => expect([...main.pages.values()].find((p) => p.title === DAY)!.body).toContain("aquamarine:saved/"));
    // Where notes are encrypted, the item then waits for the permission to read.
    await vi.waitFor(async () => expect(JSON.parse(await main.readKept(key) ?? "[]")).toEqual(encrypted ? [expect.not.objectContaining({ sent: expect.anything() })] : []));
  });

  it("never sends an address that may open something private", async () => {
    const w = await workspace();
    await w.send("https://files.example/report?token=abc");
    await vi.waitFor(async () => expect(await w.item()).toMatchObject({ title: "files.example/report" }));
    const { id, problem } = await w.item();
    expect(problem).toBe("not sent");
    const view = await w.host.renderView("saved", "saved", id);
    expect(view).toContain("Link only");
    expect(view).not.toContain("Try again");
    // One typed in Saved gets the same answer.
    await w.act("save", { "f.url": "http://tides.example/moon" }, "new");
    await vi.waitFor(async () => expect((await w.items()).map((i) => i.problem)).toEqual(["not sent", "not sent"]));
    expect(w.read()).toEqual([]);
  });

  it("leaves a line the person changed before the title came", async () => {
    let open!: () => void;
    const w = await workspace({ pages: { [TIDES]: page() }, opens: new Promise((done) => { open = done; }) });
    await w.send(TIDES);
    await vi.waitFor(async () => expect(await w.journal()).toContain("aquamarine:saved/"));
    await w.store.updatePage("p1", { body: "## Journal\n\nread about the moon\n" });
    open();
    await w.settled();
    expect(await w.journal()).toBe("read about the moon");
    expect((await w.item()).title).toBe("How tides work");
  });

  it("stays a plain link once the person turned Saved off", async () => {
    const w = await workspace({ installed: ["saved"] });
    await w.host.disable("saved");
    await w.send(TIDES);
    expect(await w.journal()).toBe(addressLine(TIDES));
    expect([w.host.running.has("saved"), w.places(), w.read()]).toEqual([false, undefined, []]);
  });
});

describe("Today's box", () => {
  const nav = { go: vi.fn(), task: vi.fn(), page: vi.fn() };
  const open = async (w: Awaited<ReturnType<typeof workspace>>, date = DAY) => {
    render(() => <DayTray store={w.store} nav={nav} date={date} offset={date === DAY ? 0 : -1} />);
    const box = await screen.findByRole("textbox") as HTMLTextAreaElement;
    fireEvent.paste(box, { clipboardData: { files: [], getData: () => TIDES } });
    await screen.findByRole("button", { name: "Remove tides.example/moon" });
    return box;
  };

  it("sends a pasted address with the words, says where it went, and Undo there takes it back", async () => {
    const w = await workspace({ pages: { [TIDES]: page() } });
    const box = await open(w);
    fireEvent.input(box, { target: { value: "for the boat trip" } });
    fireEvent.keyDown(box, { key: "Enter" });
    const line = (await screen.findByText("Filed", { selector: "li b" })).closest("li")!;
    expect(line.querySelector(".uc-result-name")!.textContent).toBe("Saved");
    await w.settled();
    await vi.waitFor(async () => expect(await w.journal()).toMatch(/^\[How tides work\]\(aquamarine:saved\/[\w-]+\)\nfor the boat trip$/));
    fireEvent.click(within(line).getByRole("button", { name: /^Undo Saved/ }));
    await vi.waitFor(() => expect(screen.queryByText("Filed", { selector: "li b" })).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(box));
    expect(await w.items()).toEqual([]);
    expect(await w.journal()).toBe(`${addressLine(TIDES)}\nfor the boat trip`);
  });

  it("files a link sent to another day, whose notice has the Undo", async () => {
    const w = await workspace({ pages: { [TIDES]: page() } });
    fireEvent.keyDown(await open(w, "2026-11-02"), { key: "Enter" });
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toContain("Filed to Saved"));
    const note = within(document.getElementById("note")!);
    const body = () => [...w.store.pages.values()].find((p) => p.title === "2026-11-02")?.body;
    await vi.waitFor(() => expect(body()).toMatch(/\[How tides work\]\(aquamarine:saved\//));
    fireEvent.click(note.getByRole("button", { name: "Undo" }));
    await vi.waitFor(() => expect(body()).toContain(addressLine(TIDES)));
    expect(await w.items()).toEqual([]);
  });
});

describe("a link the fixed rules move on", () => {
  const SOUP = { schema_type: "Recipe", title: "Soup", markdown: "Boil.", schema: { "@type": "Recipe", name: "Leek soup", recipeIngredient: ["2 leeks", "1 l stock"], recipeInstructions: [{ "@type": "HowToStep", text: "Chop the leeks." }, "Boil."], recipeYield: "4 bowls", cookTime: "PT1H10M" } };
  const CAFE = { schema_type: "CafeOrCoffeeShop", title: "Bean There", markdown: "Coffee.", schema: { name: "Bean There", telephone: "+44 20 7946 0000", address: { streetAddress: "2 Mill Lane", addressLocality: "Leeds" } } };
  const MAP = "https://www.google.com/maps/place/Harbour+Baths/@51.5,-0.1,17z";

  it.each([
    ["a recipe to Recipes", "https://cook.example/soup", SOUP, "recipes", "recipes", "Recipes", "Leek soup",
      { name: "Leek soup", source_url: "https://cook.example/soup", servings: 4, servings_unit: "bowls", cook_minutes: 70, steps: [{ instruction: "Chop the leeks.", ingredients: [{ food: "2 leeks" }, { food: "1 l stock" }] }, { instruction: "Boil." }] }],
    ["a place's own page to Organisations and places", "https://bean.example/", CAFE, "entities", "entities", "Organisations and places", "Bean There",
      { name: "Bean There", kind: "place", category: "Cafe or coffee shop", address: "2 Mill Lane, Leeds", phone: "+44 20 7946 0000", website: "https://bean.example/" }],
    ["a place on a map to Organisations and places", MAP, "This is not a text page.", "entities", "entities", "Organisations and places", "Harbour Baths",
      { name: "Harbour Baths", kind: "place", website: MAP }]
  ])("takes %s, and Undo removes the record", async (_, url, answer, extension, collection, place, name, data) => {
    const w = await workspace({ pages: { [url]: answer as Read }, installed: [extension] });
    const id = await w.send(url);
    await vi.waitFor(() => expect(w.places()).toEqual([place]));
    const records = () => w.host.collectionRecords(extension, collection);
    const [record] = await records();
    expect(record.data).toEqual(data);
    expect(await w.items()).toEqual([]);
    expect(await w.journal()).toBe(`[${name}](aquamarine:${extension}/${record.id})`);

    await w.chat.unsave(id);
    expect(await records()).toEqual([]);
    expect(await w.journal()).toBe(addressLine(url));
  });

  it.each([
    ["links a place that has the address", { website: "http://bean.example" }, true],
    ["leaves the link in Saved when the place of that name has another address", { website: "https://bean-there.example/" }, false]
  ])("%s", async (_, more, linked) => {
    const url = "https://bean.example/";
    const w = await workspace({ pages: { [url]: CAFE }, installed: ["entities"] });
    const had = { name: "Bean There", kind: "place", ...more };
    await w.host.createRecord("entities", "entities", had);
    await w.send(url);
    await vi.waitFor(async () => expect(await w.journal()).toContain("[Bean There]"));
    expect((await w.items()).map((i) => i.url)).toEqual(linked ? [] : [url]);
    expect((await w.host.collectionRecords("entities", "entities")).map((r) => r.data)).toEqual([had]);
  });

  it("stays in Saved when the extension for it isn't on", async () => {
    const url = "https://cook.example/soup";
    const w = await workspace({ pages: { [url]: SOUP } });
    await w.send(url);
    await w.settled();
    expect(await w.item()).toMatchObject({ title: "Soup", note: expect.any(String) });
    expect(w.places()).toEqual(["Saved"]);
  });
});

describe("an item of Saved and its note", () => {
  async function kept() {
    const w = await workspace({ pages: { [TIDES]: page() } });
    await w.send(TIDES);
    await w.settled();
    return { ...w, id: (await w.item()).id as string, noteId: (await w.note())!.id };
  }

  it("are renamed, archived, deleted and brought back together from Saved", async () => {
    const w = await kept();
    const note = () => w.store.pages.get(w.noteId)!;
    await w.act("save", { "f.title": "Moon and sea" }, `${w.id}/edit`);
    await vi.waitFor(() => expect(note().title).toBe("Moon and sea"));
    for (const [name, back] of [["archive", "archive"], ["delete", null]] as const) {
      const outcome = await w.act(name, { value: w.id });
      await vi.waitFor(() => expect(note().archived_at).toBeTruthy());
      const undo = (outcome.toast as { undo: { action: string; value: string } }).undo;
      await (back ? w.act(back, { value: w.id }) : w.act(undo.action, { value: undo.value }));
      await vi.waitFor(() => expect(note().archived_at).toBeFalsy());
    }
    expect(await w.item()).toMatchObject({ id: w.id, title: "Moon and sea", note: w.noteId });
  });

  it("follow the note, and keep only the link once it is moved out", async () => {
    const w = await kept();
    await w.store.updatePage(w.noteId, { title: "Sea notes" });
    await vi.waitFor(async () => expect((await w.item()).title).toBe("Sea notes"));
    await w.store.archivePage(w.noteId);
    await vi.waitFor(async () => expect((await w.item()).archived).toBe(true));
    await w.store.restorePage(w.noteId);
    await vi.waitFor(async () => expect((await w.item()).archived).toBeFalsy());
    movePage(w.store, w.noteId, null);
    expect(document.getElementById("note")?.textContent).toContain("Moved Sea notes. Saved keeps only the link.");
    await vi.waitFor(async () => expect((await w.item()).note).toBeUndefined());
    expect(await itemOf(w.store, w.noteId)).toBeNull();
  });

  it("read as one: the note's toolbar marks the item read", async () => {
    const w = await kept();
    const found = (await itemOf(w.store, w.noteId))!;
    await markRead(w.store, found.id, true);
    expect((await w.item()).status).toBe("read");
  });
});

describe("New saved item", () => {
  it("reads the page, and finds one saved from a capture box by the same rule", async () => {
    const w = await workspace({ pages: { [TIDES]: page() }, installed: ["saved"] });
    const made = await w.act("save", { "f.url": "tides.example/moon", tags: "sea" }, "new");
    await w.settled();
    expect(await w.item()).toMatchObject({ id: made.path, title: "How tides work", note: expect.any(String) });
    expect((await w.act("save", { "f.url": "tides.example/moon/?utm_source=x#low" }, "new")).path).toBe(made.path);
    await w.send(TIDES);
    await vi.waitFor(async () => expect(await w.journal()).toBe(`[How tides work](aquamarine:saved/${made.path})`));
    expect((await w.item()).id).toBe(made.path);

    const refused = await w.act("save", { "f.url": "moon tides" }, "new");
    expect([refused.path, (await w.items()).length]).toEqual(["new", 1]);
  });
});

describe("a file in Saved", () => {
  const CHART = "tide chart.pdf";
  // Node's File and Blob: jsdom's have no arrayBuffer().
  beforeEach(() => { vi.stubGlobal("File", NodeFile); vi.stubGlobal("Blob", NodeBlob); });
  const pdf = (name = CHART) => new File([`%PDF-1.7 ${name}`], name, { type: "application/pdf" });

  it("is one item with a note that shows it, and Undo leaves the file", async () => {
    const w = await workspace();
    await w.store.attachments.importFiles([{ name: CHART, file: pdf() }]);
    await saveFile(w.store, CHART);
    await w.settled();
    const saved = await w.item();
    expect(saved).toMatchObject({ title: CHART, kind: "file", status: "unread", attachment: w.store.attachments.find(CHART)!.id });
    expect(await w.note()).toMatchObject({ title: CHART, body: expect.stringContaining(`![[${CHART}]]`) });

    await w.act("archive", { value: saved.id });
    await saveFile(w.store, CHART);
    expect(await w.item()).toMatchObject({ id: saved.id, note: saved.note });
    expect((await w.item()).archived).toBeFalsy();
    await undoLast();
    expect((await w.item()).archived).toBe(true);
    await undoLast();
    expect(await w.items()).toEqual([]);
    expect(w.store.attachments.find(CHART)).toBeTruthy();
  });

  it("stays on Undo, with its note, once the note was written in", async () => {
    const w = await workspace();
    await w.store.attachments.importFiles([{ name: CHART, file: pdf() }]);
    await saveFile(w.store, CHART);
    await w.settled();
    const note = await w.note();
    await w.store.updatePage(note!.id, { body: `${note!.body}Ask about page 3.\n` });
    await undoLast();
    expect(await w.item()).toMatchObject({ title: CHART });
    expect((await w.note())!.archived_at).toBeFalsy();
    clearUndo();
  });

  it("comes from the app's picker, which opens only after a press, and closing it saves nothing", async () => {
    const w = await workspace({ installed: ["saved"] });
    let chosen: File[] = [];
    const click = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (this: HTMLInputElement) {
      Object.defineProperty(this, "files", { value: chosen });
      this.dispatchEvent(new Event(chosen.length ? "change" : "cancel"));
    });
    try {
      await expect(w.host.call("saved", "files.choose", [])).rejects.toThrow("only works right after a click");
      expect(click).not.toHaveBeenCalled();
      await w.act("files", {});
      await vi.waitFor(() => expect(click).toHaveBeenCalledTimes(1));
      chosen = [pdf()];
      await w.act("files", {});
      await w.settled();
      expect(await w.item()).toMatchObject({ title: CHART, kind: "file", note: expect.any(String) });

      // One of three new files is refused, and the chart is there already.
      const { id } = await w.item();
      await w.act("status", { value: id });
      const { fetch } = w.server;
      let posts = 0;
      w.server.fetch = async (url: RequestInfo | URL, init: RequestInit = {}) =>
        (init.method === "POST" && String(url).endsWith("/records/items") && ++posts === 2 ? new Response(JSON.stringify({ error: "Not now." }), { status: 422 }) : fetch(url, init));
      chosen = [pdf(), ...["Harbour.pdf", "Islands.pdf", "Reef.pdf"].map(pdf)];
      await w.act("files", {});
      const note = () => document.getElementById("note")!;
      await vi.waitFor(() => expect(note().textContent).toContain("Saved: Added 3 files. Couldn't add Islands.pdf (Not now)"));
      expect(note().className).not.toContain("error");
      await w.settled();
      expect((await w.items()).map((i) => [i.title, i.status]).sort()).toEqual([[CHART, "unread"], ["Harbour.pdf", "unread"], ["Reef.pdf", "unread"]].sort());
      fireEvent.click(within(note()).getByRole("button", { name: "Undo" }));
      await vi.waitFor(async () => expect((await w.items()).map((i) => [i.title, i.status])).toEqual([[CHART, "read"]]));
    } finally {
      click.mockRestore();
    }
  });
});

describe("one page saved twice", () => {
  // A second item, as another device made it before it had synced the first,
  // with a link to it in each of two notes.
  async function twice() {
    const w = await workspace({ pages: { [TIDES]: page() } });
    await w.send(TIDES);
    await w.settled();
    const first = (await w.item()).id as string;
    const other = crypto.randomUUID();
    await w.host.createRecord("saved", "items", { url: `${TIDES}/`, keys: ["tides.example/moon"], title: "Moon", status: "read", saved_at: "2026-11-02T10:00:00Z" }, other, ["sea"]);
    const link = `See [Moon](aquamarine:saved/${other})`;
    const [edited, left] = [w.store.createPage("Boat trip", link), w.store.createPage("Packing", link)];
    await w.store.flush();
    const join = async () => joinSame(w.store, w.host, await w.host.collectionRecords("saved", "items"));
    const body = (id: string) => w.store.pages.get(w.store.serverId(id))!.body;
    return { ...w, first, other, link, edited: edited.id, left: left.id, join, body };
  }

  it("becomes the older item with the tags of both and the picture of the other, links go to it, and the notice says where the other note is", async () => {
    const w = await twice();
    const picture = await w.host.call("saved", "files.put", ["data:image/jpeg;base64,/9j/bW9vbg=="]);
    const written = w.store.createPage("Moon", "My own words");
    await w.store.flush();
    await w.host.updateRecord("saved", "items", w.other, { picture, note: w.store.serverId(written.id) });
    expect(await w.join()).toBe(true);
    expect(w.store.pages.get(w.store.serverId(written.id))!.archived_at).toBeTruthy();
    expect(document.getElementById("note")!.textContent).toContain("Joined 2 copies of How tides work. The other note is in the archive.");
    const rows = await w.host.collectionRecords("saved", "items");
    expect(rows).toMatchObject([{ id: w.first, tags: ["sea"], data: { title: "How tides work", status: "unread", note: expect.any(String), picture } }]);
    expect([w.body(w.edited), w.body(w.left)]).toEqual(Array(2).fill(`See [Moon](aquamarine:saved/${w.first})`));
  });

  it("is two items again after one Undo, which leaves a note that was edited meanwhile, and stays two", async () => {
    const w = await twice();
    await w.join();
    const edit = `${w.body(w.edited)} before we go`;
    await w.store.updatePage(w.edited, { body: edit });
    await undoLast();
    expect((await w.items()).map((i) => i.id).sort()).toEqual([w.first, w.other].sort());
    expect([w.body(w.edited), w.body(w.left)]).toEqual([edit, w.link]);
    await w.join();
    expect(await w.items()).toHaveLength(2);
  });

  // `at`: where the server ends up for the address, and `canonical`: the
  // address the page gives for itself.
  const ONE = "https://tides.example/2026/spring-tides";
  const TWO = "https://tides.example/2026/neap-tides";
  const HOME = "https://tides.example/";
  const GONE = "https://tides.example/sorry";
  it.each<[string, string, Read, string, Read, number]>([
    ["name the front page as their address", ONE, page({ canonical: HOME }), TWO, page({ canonical: HOME }), 2],
    ["were sent on to one page", ONE, page({ url: GONE }), TWO, page({ url: GONE }), 2],
    ["are an article that names the front page, and the front page", ONE, page({ canonical: HOME }), HOME, page(), 2],
    ["are an article that was sent on, and the page it was sent to", ONE, page({ url: GONE, canonical: GONE }), GONE, page(), 2],
    ["are one article under two addresses", `${ONE}?ref=mail`, page({ canonical: ONE }), `${ONE}/`, page(), 1],
    ["are one article and its page for phones", `${ONE}/amp`, page({ canonical: ONE }), ONE, page(), 1]
  ])("two that %s", async (_, first, one, second, two, left) => {
    const w = await workspace({ pages: { [first]: one, [second]: two } });
    await w.send(first);
    await w.settled();
    await w.act("status", { value: (await w.item()).id });
    await w.send(second);
    await vi.waitFor(async () => {
      const all = await w.items();
      expect([all.some((i) => i.status === "unread"), all.every((i) => i.note && !i.wanted)]).toEqual([true, true]);
    });
    // A join waits while the entries' note has a change that isn't sent.
    await vi.waitFor(async () => {
      await w.store.flush();
      expect(await joinSame(w.store, w.host, await w.host.collectionRecords("saved", "items"))).toBe(true);
    });
    expect(await w.items()).toHaveLength(left);
    expect((await w.items()).filter((i) => i.status === "unread")).toHaveLength(1);
    const notes = (await w.items()).map((i) => w.store.pages.get(w.store.serverId(i.note)));
    expect(notes.map((n) => n?.archived_at ?? null)).toEqual(Array(left).fill(null));
    expect(new Set(notes).size).toBe(left);
  });

  it("stays two when an item from before names the page that the other is", async () => {
    const w = await workspace({ pages: { [GONE]: page() }, installed: ["saved"] });
    await w.host.createRecord("saved", "items", { url: ONE, keys: [ONE, GONE].map(keyOf), title: "Spring tides", status: "read", saved_at: "2026-11-02T10:00:00Z" }, crypto.randomUUID());
    expect(await savedBefore(w.store, GONE)).toBeNull();
    expect((await w.act("save", { "f.url": GONE }, "new")).toast?.text).toBe("Saved");
    await w.settled();
    await joinSame(w.store, w.host, await w.host.collectionRecords("saved", "items"));
    expect((await w.items()).map((i) => [i.url, i.status]).sort()).toEqual([[ONE, "read"], [GONE, "unread"]].sort());
  });

  it("waits while a note that links it has a change that isn't sent", async () => {
    const w = await twice();
    w.server.state.down = true;
    await w.store.updatePage(w.edited, { body: `${w.link} soon` });
    await w.store.flush().catch(() => {});
    w.server.state.down = false;
    expect(await w.join()).toBe(false);
    expect(await w.items()).toHaveLength(2);
  });
});

describe("with no network", () => {
  it.each([false, "with Saved"] as const)("the text of an unread page opens and is found, until sign-out (encrypted: %s)", async (encrypted) => {
    vi.stubGlobal("indexedDB", idb.indexedDB);
    const w = await workspace({ pages: { [TIDES]: page() }, encrypted });
    answerLinks(w.store, "allowed");
    await w.send(TIDES);
    await w.settled();
    await w.store.flush();
    await w.store.refresh();
    const noteId = (await w.note())!.id;
    expect(await keepTexts(w.store, await w.host.collectionRecords("saved", "items"))).toBe(true);
    expect(idb.stored("aquamarine_saved").includes("moon pulls")).toBe(!encrypted);
    await w.store.snapshot();
    w.store.stop();

    w.server.state.down = true;
    const later = Store.load(w.store.storage, { fetch: w.server.fetch });
    stores.push(later);
    // The snapshot is small: the text is only in IndexedDB.
    expect(later.pages.get(noteId)?.body).toBeUndefined();
    expect((await later.loadPage(noteId)).body).toContain("The moon pulls the sea.");
    const found = await oneForSaved(later, later.localSearch("moon pulls"));
    expect([found.pages, found.records.map((r) => [r.extension_id, r.note?.id])]).toEqual([[], [["saved", noteId]]]);

    await forgetTexts(null);
    expect(idb.stored("aquamarine_saved")).not.toContain(noteId);
  });

  it("the text of a page that was read makes room for an unread one", async () => {
    vi.stubGlobal("indexedDB", idb.indexedDB);
    const text = "x".repeat(30_000_000);
    const server = fakeServer({ today: DAY, pages: [
      { id: "f1", title: "Saved", kind: "folder", parent_id: null, updated_at: "2026-11-01T10:00:00Z" },
      ...["old", "new"].map((id) => ({ id, title: id, kind: "page", parent_id: "f1", body: text, updated_at: "2026-11-01T10:00:00Z" }))
    ] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    stores.push(store);
    await store.refresh();
    const row = (id: string, status: string) => ({ id, created_at: "2026-11-01T10:00:00Z", updated_at: "2026-11-01T10:00:00Z", data: { title: id, note: id, status } }) as unknown as StoredRecord;
    const kept = () => [...store.textsKept.keys()];
    await keepTexts(store, [row("old", "unread")]);
    await keepTexts(store, [row("old", "read")]);
    expect(kept()).toEqual(["old"]);
    await keepTexts(store, [row("old", "read"), row("new", "unread")]);
    expect(kept()).toEqual(["new"]);
  });
});

describe("where notes are encrypted", () => {
  it("files nothing in a browser while Saved is not encrypted, and says how to change that", async () => {
    const w = await workspace({ pages: { [TIDES]: page() }, encrypted: "notes" });
    await w.send(TIDES);
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toContain("Encrypt Saved in the desktop app first"));
    expect(w.server.state.records).toEqual([]);
    expect(w.read()).toEqual([]);
    expect(w.chat.messages.at(-1)!.text).toBe(addressLine(TIDES));
  });

  it("sends no address while Saved is not encrypted, from a paste or from New saved item", async () => {
    const w = await workspace({ encrypted: "notes", installed: ["saved"] });
    const asked = vi.spyOn(w.server, "fetch");
    expect(await savedBefore(w.store, TIDES)).toBeNull();
    await expect(w.act("save", { "f.url": TIDES }, "new")).rejects.toThrow("Encrypt Saved in the desktop app first");
    expect(JSON.stringify(asked.mock.calls)).not.toContain("tides.example");
  });

  it.each([[false, true], ["with Saved", false]] as const)("cites a page only where References can hold it (notes encrypted: %s)", async (encrypted, cites) => {
    const w = await workspace({ pages: { [TIDES]: page() }, encrypted, installed: ["saved", "citations"] });
    if (encrypted) answerForLinks(w.store, true);
    await w.send(TIDES);
    await w.settled();
    const { id } = (await w.note())!;
    render(() => <SavedTools store={w.store} nav={nav} pageId={id} />);
    await screen.findByRole("button", { name: "Mark as read" });
    expect(!!screen.queryByRole("button", { name: "Cite" })).toBe(cites);
    if (!cites) return;
    const refs = () => w.host.collectionRecords("citations", "refs");
    const cite = async () => {
      press("Cite");
      await vi.waitFor(async () => expect((await refs()).map((r) => r.data)).toEqual([expect.objectContaining({ url: TIDES, title: "How tides work" })]));
      await vi.waitFor(() => expect(document.getElementById("note")!.textContent).toContain("Added to References"));
    };
    await cite();
    await undoLast();
    expect(await refs()).toEqual([]);

    await cite();
    await w.host.updateRecord("citations", "refs", (await refs())[0].id, { title: "Tides, explained" });
    await undoLast();
    expect((await refs()).map((r) => r.data?.title)).toEqual(["Tides, explained"]);
  });

  const LINKS = /The link isn't read yet/;
  const nav = { go: vi.fn(), task: vi.fn(), page: vi.fn() };
  const waiting = (w: Awaited<ReturnType<typeof workspace>>) => vi.waitFor(async () => {
    const all = await w.items();
    expect(all.length).toBeGreaterThan(0);
    for (const item of all) expect(item).toMatchObject({ wanted: true, problem: "permission" });
  });
  const daily = (w: Awaited<ReturnType<typeof workspace>>) => [...w.store.pages.values()].find((p) => p.title === DAY)!.body;
  const press = (name: string) => {
    const button = screen.getByRole("button", { name });
    button.focus();
    fireEvent.click(button);
  };
  const inBox = () => document.activeElement === screen.getByRole("textbox");

  it("keeps each link sealed and unread until the person allows it, with AI off, and then reads them all", async () => {
    const HARBOUR = "https://harbour.example/";
    const w = await workspace({ pages: { [TIDES]: page(), [HARBOUR]: page({ title: "Harbour" }) }, encrypted: "with Saved" });
    render(() => <DayTray store={w.store} nav={nav} date={DAY} offset={0} />);
    await w.send(TIDES);
    await screen.findByText(LINKS);
    await w.send(HARBOUR);
    await vi.waitFor(async () => expect(await w.items()).toHaveLength(2));
    await waiting(w);
    expect(w.read()).toEqual([]);
    expect(JSON.stringify(w.server.state.records)).not.toContain("example");

    press("Allow");
    await w.settled();
    expect((await w.items()).map((i) => i.title).sort()).toEqual(["Harbour", "How tides work"]);
    await vi.waitFor(() => expect(daily(w)).toMatch(/\[How tides work\]\(aquamarine:saved\//));
    await w.store.flush();
    expect(w.read()).toEqual([TIDES, HARBOUR]);
    expect(JSON.stringify([w.server.state.records, w.server.state.pages])).not.toContain("moon pulls");
    expect([screen.queryByText(LINKS), w.store.aiEnabled]).toEqual([null, false]);

    // The words are in the notes only, which the extension can't read.
    const found = async (query: string) => (await w.host.call("saved", "records.list", ["items", { query }]) as StoredRecord[]).map((r) => r.id).sort();
    expect([await found("moon pulls"), await found("sun pulls")]).toEqual([(await w.items()).map((i) => i.id).sort(), []]);
  });

  it("takes a page and words that the browser extension hands over, once, and tells the server neither", async () => {
    const w = await workspace({ pages: { [TIDES]: page() }, encrypted: "with Saved" });
    takeFromBrowser(w.store);
    const hand = (sent: object, origin = location.origin) => dispatchEvent(new MessageEvent("message", { origin, data: { aquamarineCapture: { account: "a1", until: Date.now() + 5000, url: null, text: null, ...sent } } }));
    hand({ id: "h1", url: TIDES }, "https://other.example");
    hand({ id: "h2", url: TIDES, account: "a2" });
    expect(w.chat.messages).toEqual([]);
    hand({ id: "h3", url: TIDES });
    hand({ id: "h3", url: TIDES });
    hand({ id: "h4", text: "Neap tides" });
    await vi.waitFor(async () => expect(await w.item()).toMatchObject({ url: TIDES, problem: "permission" }));
    await vi.waitFor(() => expect(w.chat.messages.map((m) => !!m.written)).toEqual([true, true]));
    await w.store.flush();
    expect(w.read()).toEqual([]);
    expect(JSON.stringify(w.server.state.requests)).not.toMatch(/tides\.example|Neap/);
  });

  it("asks a second member who signs in on the device, whose answer leaves the first one's", async () => {
    const signIn = async (user: string) => {
      cleanup();
      const w = await workspace({ pages: { [TIDES]: page() }, encrypted: "with Saved", user });
      render(() => <><DayTray store={w.store} nav={nav} date={DAY} offset={0} /><LinksRow store={w.store} /></>);
      return w;
    };
    const setting = () => screen.queryByRole<HTMLInputElement>("switch", { name: "Server opens links you add" })?.checked;
    const ada = await signIn("ada");
    await ada.send(TIDES);
    await screen.findByText(LINKS);
    press("Allow");
    await ada.settled();
    expect([ada.read(), setting()]).toEqual([[TIDES], true]);

    const ben = await signIn("ben");
    expect(setting()).toBeUndefined();
    await ben.send(TIDES);
    await screen.findByText(LINKS);
    await waiting(ben);
    press("Not now");
    await vi.waitFor(() => expect(setting()).toBe(false));
    expect(ben.read()).toEqual([]);

    await signIn("ada");
    expect(setting()).toBe(true);
  });

  it.each([
    ["the wording without the picture", "u1.a1", 1],
    ["the question when it was kept for the whole workspace", "a1", 2]
  ])("asks again after a yes to %s", async (_, kept, terms) => {
    localStorage.setItem(`aquamarine.saved-links.${kept}`, JSON.stringify({ terms, answer: "allowed" }));
    const w = await workspace({ pages: { [TIDES]: page() }, encrypted: "with Saved" });
    render(() => <DayTray store={w.store} nav={nav} date={DAY} offset={0} />);
    await w.send(TIDES);
    await screen.findByText(LINKS);
    expect(w.read()).toEqual([]);
  });

  it("keeps the page's picture sealed with the item, and deletes it on Undo", async () => {
    const picture = "data:image/jpeg;base64,/9j/bW9vbg==";
    const w = await workspace({ pages: { [TIDES]: page({ picture }) }, encrypted: "with Saved" });
    answerLinks(w.store, "allowed");
    const id = await w.send(TIDES);
    await w.settled();
    expect(await w.host.image("saved", (await w.item()).picture)).toBe(picture);
    expect(w.server.state.files).toHaveLength(1);
    expect(JSON.stringify(w.server.state.files)).not.toContain("/9j/bW9vbg==");
    await w.chat.unsave(id);
    expect(w.server.state.files).toEqual([]);
  });

  it("asks from the page in Saved after Not now, and Settings takes the answer back", async () => {
    const w = await workspace({ pages: { [TIDES]: page() }, encrypted: "with Saved" });
    render(() => <><DayTray store={w.store} nav={nav} date={DAY} offset={0} /><LinksRow store={w.store} /></>);
    // The question goes when the only link it is for is undone.
    const undone = await w.send("https://undone.example/");
    await screen.findByText(LINKS);
    await w.chat.unsave(undone);
    await w.chat.retryWaiting();
    await vi.waitFor(() => expect(screen.queryByText(LINKS)).toBeNull());
    await w.send(TIDES);
    await screen.findByText(LINKS);
    press("Not now");
    await vi.waitFor(() => expect(screen.queryByText(LINKS)).toBeNull());
    await w.chat.retryWaiting();
    await waiting(w);
    expect(screen.queryByText(LINKS)).toBeNull();

    // Undo of a deletion brings the item back without asking.
    const { id } = await w.item();
    const { undo } = (await w.act("delete", { value: id })).toast as { undo: { action: string; value: string } };
    const kept = async () => JSON.parse(await w.store.readKept(w.store.keptKey("saved_to_read")!) ?? "[]");
    await w.chat.retryWaiting();
    await vi.waitFor(async () => expect(await kept()).toEqual([]));
    await w.act(undo.action, { value: undo.value });
    await vi.waitFor(async () => expect(await kept()).toEqual([{ item: id }]));
    expect(screen.queryByRole("dialog")).toBeNull();

    const view = await w.host.renderView("saved", "saved", id);
    expect(view).toContain("Not read yet");
    expect(view).toContain("Allow reading");
    await w.act("retry", { value: id });
    const dialog = within(await screen.findByRole("dialog"));
    dialog.getByText("Let the server open links you save?");
    fireEvent.click(dialog.getByRole("button", { name: "Allow" }));
    await w.settled();
    await vi.waitFor(() => expect(daily(w)).toMatch(/\[How tides work\]\(aquamarine:saved\//));

    fireEvent.click(await screen.findByRole("switch", { name: "Server opens links you add" }));
    await w.send("https://harbour.example/");
    await vi.waitFor(async () => expect((await w.items()).find((i) => i.site === "harbour.example")).toMatchObject({ problem: "permission" }));
    expect(w.read()).toEqual([TIDES]);
  });

  it("asks about the AI first, whose yes doesn't count for links", async () => {
    const w = await workspace({ pages: { [TIDES]: page() }, encrypted: "with Saved", ai: true });
    render(() => <DayTray store={w.store} nav={nav} date={DAY} offset={0} />);
    await w.send(TIDES, "for the boat trip");
    await screen.findByText(/the assistant didn't read it/);
    await waiting(w);
    expect(screen.queryByText(LINKS)).toBeNull();
    press("Allow");
    expect(inBox()).toBe(true);
    await screen.findByText(LINKS);
    expect(w.read()).toEqual([]);
    press("Allow");
    expect(inBox()).toBe(true);
    await w.settled();
    expect(w.read()).toEqual([TIDES]);
  });
});
