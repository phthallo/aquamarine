// @vitest-environment jsdom
// ui.crud with `views` shows one collection as a table, a board and a
// gallery, with a tab for each, after the app cleans the view's HTML.
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { ExtensionHost } from "../src/extensions/host";
import { inlineSandbox } from "../src/extensions/sandbox";
import { sanitizeView } from "../src/extensions/view";

const saved: { name: string; type: string; text: string }[] = [];
vi.mock("../src/platform.js", () => ({ openExternal: vi.fn(), localFs: () => null, inTauri: () => false, clientKind: () => "web",
  saveFile: async (name: string, bytes: Uint8Array, type: string) => { saved.push({ name, type, text: new TextDecoder().decode(bytes) }); return true; } }));

const settle = () => new Promise((r) => setTimeout(r, 0));
const MANIFEST = { id: "probe", name: "Probe", version: "1.0.0", minAppVersion: "0.1.0", main: "main.js", scopes: [],
  collections: { plants: { schema: { type: "object", additionalProperties: false, required: ["name"], properties: {
    name: { type: "string", maxLength: 200 },
    stage: { type: "string", enum: ["seed", "sprout", "grown"], "x-labels": { seed: "Seed", sprout: "Sprout", grown: "Grown" } },
    water: { type: "integer" },
    photo: { type: "string", "x-input": "image" }
  } } } } };
const PLANTS = `aquamarine.ui.crud({ id: "plants", name: "Plants", icon: "leaf", collection: "plants", singular: "plant", views: ["table", "board", "gallery"] })`;

async function setUp(CODE = PLANTS) {
  const server = fakeServer({});
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const fetchFn = ((url: string) => Promise.resolve(new Response(url.endsWith("manifest.json") ? JSON.stringify(MANIFEST) : url.endsWith("index.json") ? JSON.stringify([{ id: "probe", name: "Probe", url: "probe/" }]) : CODE))) as typeof fetch;
  const host = new ExtensionHost(store, { fetch: fetchFn, sandbox: inlineSandbox });
  await host.load();
  await host.install((await host.index())[0]);
  await host.enable("probe");
  await settle();
  await settle();
  const plants = [["p1", "Fern", "grown", 3], ["p2", "Basil", "sprout", 1], ["p3", "Mint", "grown", 2]] as const;
  for (const [id, name, stage, water] of plants) server.state.records.push({ id, extension_id: "probe", collection: "plants", data: { name, stage, water, photo: `img-${id}` } });
  const page = async (path: string) => {
    const el = document.createElement("div");
    el.innerHTML = sanitizeView(await host.renderView("probe", "plants", path));
    return el;
  };
  return Object.assign(page, { store });
}

const texts = (el: Element, sel: string) => [...el.querySelectorAll(sel)].map((n) => n.textContent!.trim().replace(/\s+/g, " "));

describe("ui.crud views", () => {
  it("shows one collection as a table, a board and a gallery", async () => {
    const page = await setUp();

    const table = await page("");
    expect(texts(table, "[aria-label='Show as'] > button")).toEqual(["Table", "Board", "Gallery"]);
    expect(texts(table, "[aria-label='Show as'] > [aria-pressed=true]")).toEqual(["Table"]);
    expect(texts(table, ".ext-table thead th")).toEqual(["Name", "Stage", "Water"]);
    expect(texts(table, ".ext-table tbody tr:first-child td")).toEqual(["Fern", "Grown", "3"]);

    const board = await page("as-board");
    expect(texts(board, ".ext-board-col > h2")).toEqual(["Seed 0", "Sprout 1", "Grown 2"]);
    expect(texts(board.querySelectorAll(".ext-board-col")[2]!, ".ext-rows strong")).toEqual(["Fern", "Mint"]);

    const gallery = await page("as-gallery");
    expect(gallery.querySelectorAll(".ext-gallery > li")).toHaveLength(3);
    expect(gallery.querySelector(".ext-gallery [data-image]")!.getAttribute("data-image")).toBe("img-p1");
    expect(gallery.querySelector(".ext-gallery button")!.getAttribute("data-go")).toBe("p1");
  });

  it("shows one Show as choice in an installed extension that still draws its own", async () => {
    const page = await setUp(`const plants = aquamarine.ui.crud({ id: "plants", name: "Plants", collection: "plants", register: false, switcher: false, views: ["table", "board"] });
      aquamarine.views.register({ id: "plants", name: "Plants", render: async ({ path }) => aquamarine.ui.html\`\${plants.showAs(path)}\${await plants.render({ path })}\` });`);
    const board = await page("as-board");
    expect(board.querySelectorAll("[aria-label='Show as']")).toHaveLength(1);
    expect(texts(board, "[aria-label='Show as'] > [aria-pressed=true]")).toEqual(["Board"]);
  });

  it("offers the collection as a CSV file from the list's More menu", async () => {
    const page = await setUp();
    const item = [...(await page("")).querySelectorAll(".ext-more-items button")].find((b) => b.textContent === "Export as CSV")!;
    expect(item.getAttribute("data-export")).toBe("plants");

    const { exportRecords } = await import("../src/exports");
    await exportRecords(page.store, "probe", item.getAttribute("data-export")!);

    expect(saved.map((f) => [f.name, f.type])).toEqual([["Probe plants.csv", "text/csv"]]);
    const [header, first] = saved[0].text.split("\r\n");
    expect(header).toBe("id,name,stage,water,photo,workspace_tags,created_at,updated_at");
    expect(first.startsWith("p1,Fern,grown,3,img-p1,")).toBe(true);
  });
});
