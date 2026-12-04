// @vitest-environment node
// fflate takes only this realm's Uint8Array, and jsdom's TextEncoder answers another's.
import { describe, it, expect } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { Store } from "../src/store";
import { markdownExport } from "../src/markdown_export";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages } from "./account_key_fixture";

describe("Markdown export", () => {
  it("builds the zip of an encrypted workspace on this device, at the paths the server's zip uses", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    await encryptPages(server, store, "---\nmood: calm\n---\nLunch with Anna");
    store.createPage("Oslo", "", store.createPage("Trips", "", null, "folder").id);
    store.createPage("bob", "", null);
    // Sealed under a key this device does not hold.
    store.pages.set("px", { id: "px", kind: "page", title: "", tags: [], links: [], locked: true });
    const from = server.state.requests.length;

    const file = await markdownExport(store);

    expect(file.filename).toMatch(/-notes-\d{4}-\d{2}-\d{2}\.zip$/);
    const files = Object.fromEntries(Object.entries(unzipSync(file.bytes)).map(([path, bytes]) => [path, strFromU8(bytes)]));
    const fresh = expect.stringMatching(/^---\nupdated: \d{4}-\d{2}-\d{2}\n---\n$/);
    expect(files).toEqual({
      "Diary.md": "---\nmood: calm\n---\nLunch with Anna",
      "Bob.md": "---\nupdated: 2026-11-01\n---\n",
      "bob (2).md": fresh,
      "Trips/Oslo.md": fresh
    });
    expect(file.skipped).toBe(1);
    expect(server.state.requests.slice(from).map((r) => r.path)).not.toContain("/settings/export");
  });
});
