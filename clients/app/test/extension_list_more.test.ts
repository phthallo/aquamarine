// @vitest-environment jsdom
// A ui.crud list longer than its page shows "Show more", and the button the
// person sees, after the app cleans the view's HTML, brings in the rest.
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { ExtensionHost } from "../src/extensions/host";
import { inlineSandbox } from "../src/extensions/sandbox";
import { sanitizeView } from "../src/extensions/view";

vi.mock("../src/platform.js", () => ({ openExternal: vi.fn(), localFs: () => null, inTauri: () => false, clientKind: () => "web" }));

const settle = () => new Promise((r) => setTimeout(r, 0));
const MANIFEST = { id: "probe", name: "Probe", version: "1.0.0", minAppVersion: "0.1.0", main: "main.js", scopes: [],
  collections: { books: { schema: { type: "object", additionalProperties: false, required: ["name"], properties: { name: { type: "string", maxLength: 200 } } } } } };
const CODE = `aquamarine.ui.crud({ id: "books", name: "Books", icon: "book", collection: "books", singular: "book" })`;

describe("a ui.crud list past its first page", () => {
  it("shows Show more, which brings in the rest", async () => {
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
    for (let i = 0; i < 60; i++) server.state.records.push({ id: `b${i}`, extension_id: "probe", collection: "books", data: { name: `Book ${String(i).padStart(2, "0")}` } });
    const page = async () => {
      const el = document.createElement("div");
      el.innerHTML = sanitizeView(await host.renderView("probe", "books", ""));
      return el;
    };

    const first = await page();
    expect(first.querySelectorAll(".ext-rows > li")).toHaveLength(50);
    const more = first.querySelector<HTMLButtonElement>("button.ext-more")!;
    expect(more.textContent).toBe("Show 10 more of 10");
    await host.viewAction("probe", "books", more.dataset.action!, {}, "");
    const all = await page();
    expect(all.querySelectorAll(".ext-rows > li")).toHaveLength(60);
    expect(all.querySelector("button.ext-more")).toBeNull();
  });
});
