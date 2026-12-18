// @vitest-environment node
// fflate takes only this realm's Uint8Array, and jsdom's TextEncoder answers another's.
import { describe, it, expect } from "vitest";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { Store } from "../src/store";
import { markdownExport } from "../src/markdown_export";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages } from "./account_key_fixture";
import { importAll } from "./import_all";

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

const PHOTO = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
const OTHER = new Uint8Array([137, 80, 78, 71, 9, 9]);
const none = { insert() {}, replace() {} };

async function plainStore() {
  const server = fakeServer();
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  return { server, store };
}

describe("attachments in export and import", () => {
  it("puts each file next to the notes, opened on this device when the workspace is encrypted", async () => {
    const { server, store } = await plainStore();
    await encryptPages(server, store, "![[photo.png]]");
    await store.attachments.add(new File([PHOTO], "photo.png", { type: "image/png" }), none).sent;
    expect(server.state.attachments[0].name).toBeNull();

    const files = unzipSync((await markdownExport(store)).bytes);
    expect(strFromU8(files["Diary.md"])).toContain("![[photo.png]]");
    expect([...files["photo.png"]]).toEqual([...PHOTO]);
  });

  it("adds the files to the server's zip of a plain workspace", async () => {
    const { store } = await plainStore();
    await store.attachments.load();
    await store.attachments.add(new File([PHOTO], "photo.png", { type: "image/png" }), none).sent;
    const file = await markdownExport(store);
    expect(file.filename).toBe("ws-notes.zip");
    const files = unzipSync(file.bytes);
    expect(Object.keys(files).sort()).toEqual(["Home.md", "photo.png"]);
    expect([...files["photo.png"]]).toEqual([...PHOTO]);
  });

  it("imports a vault's files under their names, renaming links only to a file whose name was taken", async () => {
    const { server, store } = await plainStore();
    await store.attachments.load();
    await store.attachments.add(new File([PHOTO], "photo.png", { type: "image/png" }), none).sent;
    await store.attachments.add(new File([PHOTO], "same.png", { type: "image/png" }), none).sent;
    const vault = zipSync({
      "Trip.md": strToU8("![[img/photo.png|300]] and ![[same.png]] and [[map.pdf]]"),
      "img/photo.png": OTHER,
      "same.png": PHOTO,
      "map.pdf": strToU8("%PDF"),
      ".obsidian/app.json": strToU8("{}")
    });

    const result = await importAll(store, [new File([vault], "vault.zip", { type: "application/zip" })]);

    expect(result?.files).toBe(2);
    expect(server.state.attachments.map((a: { name: string; content_type: string }) => [a.name, a.content_type])).toEqual([
      ["photo.png", "image/png"], ["same.png", "image/png"], ["photo 1.png", "image/png"], ["map.pdf", "application/pdf"]
    ]);
    expect(store.pageByTitle("Trip")?.body).toBe("![[photo 1.png|300]] and ![[same.png]] and [[map.pdf]]");
  });

  it("renames a link in the stored note when the server renamed the file after the note's editor closed", async () => {
    const { store } = await plainStore();
    await store.attachments.add(new File([PHOTO], "photo.png", { type: "image/png" }), none).sent;
    // Another device's file this one has not heard of.
    store.attachments.clear();
    const page = store.createPage("Trip", "");
    const editor = { insert: (md: string) => { void store.updatePage(page.id, { body: md }); }, replace() {} };
    const closed = store.attachments.editing(page.id, editor);
    const upload = store.attachments.add(new File([OTHER], "photo.png", { type: "image/png" }), editor, page.id);
    closed();
    await upload.sent;
    await expect.poll(() => store.pages.get(store.serverId(page.id))?.body).toBe("![[photo 1.png]]");
  });

  it("points each link at the file Obsidian would open when two folders hold files of one name, leaving code alone", async () => {
    const { server, store } = await plainStore();
    await store.attachments.load();
    await store.attachments.add(new File([PHOTO], "photo.png", { type: "image/png" }), none).sent;
    const code = "`![[photo.png]]`\n```\n![[photo.png]]\n```";
    const vault = zipSync({
      "a/photo.png": OTHER,
      "b/photo.png": strToU8("third"),
      "a/Note.md": strToU8(`![[photo.png]] ![[b/photo.png]] ${code}`),
      "b/Note.md": strToU8("![[photo.png]] ![[a/photo.png]]"),
      "Top.md": strToU8("![[photo.png]]")
    });

    await importAll(store, [new File([vault], "vault.zip", { type: "application/zip" })]);

    const bodies = Object.fromEntries([...store.pages.values()].filter((p) => p.kind === "page").map((p) => [`${p.parent_id ? `${store.pages.get(p.parent_id)!.title}/` : ""}${p.title}.md`, p.body]));
    expect(bodies).toEqual({
      "a/Note.md": `![[photo 1.png]] ![[photo 2.png]] ${code}`,
      "b/Note.md": "![[photo 2.png]] ![[photo 1.png]]",
      "Top.md": "![[photo 1.png]]"
    });
  });
});
