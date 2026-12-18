import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { Vault, NOTICE_ACTIONS, pagePath, pageMarkdown, parseTaskLine, taskLine } from "../src/vault";
import { undoLast } from "../src/notify";
import { Blob as NodeBlob, File as NodeFile } from "node:buffer";

// A folder in memory with the shape of platform.js's localFs.
function memoryFs() {
  const files = new Map();
  const dirs = new Set();
  const fs = {
    files,
    readText: async (p) => { if (!files.has(p)) throw new Error(`No such file: ${p}`); return files.get(p); },
    writeText: async (p, t) => { files.set(p, t); },
    mkdir: async (p) => { dirs.add(p); },
    remove: async (p) => { files.delete(p); },
    rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from); },
    readDir: async (p) => {
      const names = new Map();
      for (const f of [...files.keys(), ...dirs]) {
        if (!f.startsWith(p + "/")) continue;
        const rest = f.slice(p.length + 1);
        const name = rest.split("/")[0];
        names.set(name, rest.includes("/") || dirs.has(f));
      }
      return [...names].map(([name, isDirectory]) => ({ name, isDirectory }));
    }
  };
  return fs;
}

const pages = [
  { id: "p1", title: "Trip", body: "# Plan\n", tags: ["travel"], updated_at: "2026-11-01T10:00:00Z" },
  { id: "p2", title: "Packing", body: "---\ntags: [list]\n---\n- socks\n", parent_id: "p1", updated_at: "2026-11-02T10:00:00Z" },
  { id: "p3", title: "A/B test?", body: "", parent_id: "s1", updated_at: "2026-11-02T10:00:00Z" },
  { id: "s1", kind: "section", title: "Reading", body: "", updated_at: "2026-11-02T10:00:00Z" },
  { id: "f1", kind: "folder", title: "Work", body: "", parent_id: "s1", updated_at: "2026-11-02T10:00:00Z" }
];
const tasks = [
  { id: "t1", title: "Buy milk", status: "inbox", position: 1, tags: ["home"], priority: 3, due_on: "2026-11-04" },
  { id: "t2", title: "Call mum", status: "done", position: 2, tags: [], priority: 0, completed_at: "2026-11-01T09:00:00Z" }
];

async function setup(extra = []) {
  // Copies, since the fake server changes the records it is given.
  const server = fakeServer({ tasks: tasks.map((t) => ({ ...t })), pages: [...pages, ...extra].map((p) => ({ ...p })), preferences: { layout: { tabs: [{ route: "today" }], active: 0, root: { type: "main" } }, custom_css: "body { color: red }", theme_tokens: { dark: { bg: "#101010" } } } });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", "vault_path:a1": "/v" }), { fetch: server.fetch });
  await store.refresh();
  const fs = memoryFs();
  const vault = new Vault(store, fs);
  return { server, store, fs, vault };
}

// The run after an interrupted or failed one: it makes, deletes and archives
// nothing, and leaves the folder holding the store's notes and tasks. Only
// that first run may send a folder edit the interrupted one did not apply.
async function expectCleanRun({ server, store, fs, vault, root = "/v" }) {
  const changes = (from) => server.state.requests.slice(from).filter((r) => r.method === "DELETE" || (r.method === "POST" && /^\/(tasks|pages)(\/[^/]+\/archive)?$/.test(r.path)) || (r.method === "PATCH" && /^\/(tasks|pages)\/[^/]+$/.test(r.path))).map((r) => `${r.method} ${r.path}`);
  await store.flush();
  const from = server.state.requests.length;
  await vault.run();
  await store.flush();
  expect(changes(from).filter((c) => !c.startsWith("PATCH"))).toEqual([]);
  const second = server.state.requests.length;
  await vault.run();
  await store.flush();
  expect(vault.error).toBeNull();
  expect(changes(second)).toEqual([]);
  const index = JSON.parse(fs.files.get(`${root}/.aquamarine/index.json`));
  const known = new Set([...Object.values(index.pages).map((e) => e.path), "Tasks/Unscheduled.md", "Tasks/Planned.md", "Tasks/Done.md"]);
  const extra = [...fs.files.keys()].filter((p) => p.startsWith(`${root}/`) && !p.startsWith(`${root}/.aquamarine/`) && !known.has(p.slice(root.length + 1)));
  expect(extra).toEqual([]);
  const byPosition = [...store.tasks.values()].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  for (const [status, list] of [["inbox", "Unscheduled"], ["planned", "Planned"], ["done", "Done"]]) {
    const lines = (fs.files.get(`${root}/Tasks/${list}.md`) ?? "").split("\n").filter((l) => l.startsWith("- ["));
    expect(lines, list).toEqual(byPosition.filter((t) => t.status === status).map(taskLine));
  }
  for (const page of store.pages.values()) {
    if (page.archived_at || page.kind === "section" || page.kind === "folder" || page.body == null) continue;
    expect(fs.files.get(`${root}/${index.pages[page.id]?.path}`), page.title).toContain(page.body.replace(/^---\n[\s\S]*?\n---\n/, ""));
  }
}

describe("vault", () => {
  it("writes each attachment once at the top of the folder and removes it when it is deleted", async () => {
    const { server, store, fs, vault } = await setup();
    fs.writeBytes = async (p, b) => { fs.files.set(p, b); };
    await store.attachments.load();
    // jsdom's File cannot be read.
    const jsdom = { Blob: globalThis.Blob, File: globalThis.File };
    Object.assign(globalThis, { Blob: NodeBlob, File: NodeFile });
    try {
      await store.attachments.add(new NodeFile([new Uint8Array([1, 2, 3])], "map.png", { type: "image/png" }), { insert() {}, replace() {} }).sent;
    } finally {
      Object.assign(globalThis, jsdom);
    }
    await vault.run();
    expect([...fs.files.get("/v/map.png")]).toEqual([1, 2, 3]);

    const downloads = () => server.state.requests.filter((r) => r.path.startsWith("/attachments/")).length;
    const before = downloads();
    await vault.run();
    expect(downloads()).toBe(before);

    const id = server.state.attachments[0].id;
    await store.attachments.apply({ id: 9, type: "Attachment", record_id: id, action: "deleted", record: null });
    await vault.run();
    expect(fs.files.has("/v/map.png")).toBe(false);
  });

  it("leaves a person's own file of the same name, and keeps mirrored files while some cannot be opened", async () => {
    const { server, store, fs, vault } = await setup();
    fs.writeBytes = async (p, b) => { fs.files.set(p, b); };
    fs.files.set("/v/notes.pdf", "mine");
    const jsdom = { Blob: globalThis.Blob, File: globalThis.File };
    Object.assign(globalThis, { Blob: NodeBlob, File: NodeFile });
    try {
      await store.attachments.load();
      await store.attachments.add(new NodeFile([new Uint8Array([1])], "notes.pdf", { type: "application/pdf" }), { insert() {}, replace() {} }).sent;
      await store.attachments.add(new NodeFile([new Uint8Array([1, 2, 3])], "map.png", { type: "image/png" }), { insert() {}, replace() {} }).sent;
    } finally {
      Object.assign(globalThis, jsdom);
    }
    await vault.run();
    expect(fs.files.get("/v/notes.pdf")).toBe("mine");
    expect([...fs.files.get("/v/map.png")]).toEqual([1, 2, 3]);

    // map.png is now sealed under a key this device does not hold.
    const row = server.state.attachments.find((a) => a.name === "map.png");
    Object.assign(row, { name: null, sealed: true, ciphertext: "v1.x", key_version: 1 });
    await store.attachments.load();
    await vault.run();
    await vault.run();
    expect([...fs.files.get("/v/map.png")]).toEqual([1, 2, 3]);
  });

  it("names files as the server's export does and fills in frontmatter", () => {
    const byId = new Map(pages.map((p) => [p.id, p]));
    expect(pagePath(byId.get("p2"), byId)).toBe("Trip/Packing.md");
    expect(pagePath(byId.get("p3"), byId)).toBe("A-B test-.md");
    const used = new Map();
    expect(pagePath({ title: "Dup" }, byId, used)).toBe("Dup.md");
    expect(pagePath({ title: "dup" }, byId, used)).toBe("dup (2).md");
    expect(pagePath({ title: ".." }, byId)).toBe("Untitled.md");
    expect(pagePath({ title: ".env notes" }, byId)).toBe("-env notes.md");
    expect(pageMarkdown(pages[0])).toBe("---\ntags:\n  - travel\nupdated: 2026-11-01\n---\n# Plan\n");
    expect(pageMarkdown(pages[1])).toBe(pages[1].body);
    expect(taskLine(tasks[0])).toBe("- [ ] Buy milk #home ⏫ 📅 2026-11-04");
    expect(taskLine(tasks[1])).toBe("- [x] Call mum ✅ 2026-11-01");
  });

  it("writes snooze and blockers as Obsidian Tasks start dates and dependencies, and reads them back", () => {
    const wakes = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
    const task = { id: "t3", title: "Send invitations", status: "inbox", tags: [], snoozed_until: `${wakes}T00:00:00.000Z`, blocked_by: ["t1", "t2"] };
    const line = taskLine(task, { blocking: true });
    expect(line).toBe(`- [ ] Send invitations 🆔 t3 ⛔ t1,t2 🛫 ${wakes}`);
    expect(parseTaskLine(line)).toMatchObject({ title: "Send invitations", snoozed_on: wakes, blocked_by: ["t1", "t2"] });
    // A snooze that is over is not written.
    expect(taskLine({ ...task, snoozed_until: "2020-01-01T00:00:00.000Z", blocked_by: [] })).toBe("- [ ] Send invitations");
    expect(parseTaskLine("- [ ] Call vet")).toMatchObject({ snoozed_on: null, blocked_by: [] });
  });

  it("mirrors notes, tasks and workspace settings into the folder", async () => {
    const { fs, vault } = await setup();
    await vault.run();
    expect(vault.error).toBeNull();
    expect([...fs.files.keys()].sort()).toEqual([
      "/v/.aquamarine/index.json", "/v/.aquamarine/layout.json", "/v/.aquamarine/sections.json", "/v/.aquamarine/settings.json", "/v/.aquamarine/tasks.json", "/v/.aquamarine/theme.css",
      "/v/A-B test-.md", "/v/Tasks/Done.md", "/v/Tasks/Planned.md", "/v/Tasks/Unscheduled.md", "/v/Trip.md", "/v/Trip/Packing.md"
    ]);
    // Each note names its page in its frontmatter, beside the keys it has.
    expect(fs.files.get("/v/Trip/Packing.md")).toBe("---\naquamarine-id: p2\ntags: [list]\n---\n- socks\n");
    expect(fs.files.get("/v/Trip.md")).toBe("---\naquamarine-id: p1\ntags:\n  - travel\nupdated: 2026-11-01\n---\n# Plan\n");
    expect(fs.files.get("/v/Tasks/Unscheduled.md")).toBe("- [ ] Buy milk #home ⏫ 📅 2026-11-04\n");
    expect(fs.files.get("/v/.aquamarine/theme.css")).toBe("body { color: red }");
    expect(JSON.parse(fs.files.get("/v/.aquamarine/layout.json")).root).toEqual({ type: "main" });
    const settings = JSON.parse(fs.files.get("/v/.aquamarine/settings.json"));
    expect(settings.theme).toBe("system");
    expect(settings.theme_tokens).toEqual({ dark: { bg: "#101010" } });
    expect(JSON.parse(fs.files.get("/v/.aquamarine/tasks.json")).map((t) => t.id)).toEqual(["t1", "t2"]);
    // A section is no directory; its members are kept by path instead.
    expect(JSON.parse(fs.files.get("/v/.aquamarine/sections.json"))).toEqual([{ id: "s1", name: "Reading", items: ["A-B test-.md", "Work"] }]);
  });

  it("never writes a page over a task list", async () => {
    const at = "2026-11-02T10:00:00Z";
    const server = fakeServer({ tasks, pages: [{ id: "q1", title: "Tasks", body: "", updated_at: at }, { id: "q2", title: "Unscheduled", body: "my note", parent_id: "q1", updated_at: at }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", "vault_path:a1": "/v" }), { fetch: server.fetch });
    await store.refresh();
    const fs = memoryFs();
    await new Vault(store, fs).run();
    expect(fs.files.get("/v/Tasks/Unscheduled.md")).toBe("- [ ] Buy milk #home ⏫ 📅 2026-11-04\n");
    expect(fs.files.get("/v/Tasks/Unscheduled (2).md")).toContain("my note");
  });

  it("sends a note edited in the folder to the server and keeps a new one", async () => {
    const { server, store, fs, vault } = await setup();
    await vault.run();
    fs.files.set("/v/Trip/Packing.md", "---\ntags: [list]\n---\n- socks\n- hat\n");
    fs.files.set("/v/Trip/Hotels.md", "# Hotels\n");
    await vault.run();
    expect(store.pages.get("p2").body).toBe("---\ntags: [list]\n---\n- socks\n- hat\n");
    const hotels = [...store.pages.values()].find((p) => p.title === "Hotels");
    expect(hotels.parent_id).toBe("p1");
    expect(hotels.body).toBe("# Hotels\n");
    // This run moves the new note's index entry to its server id; after it
    // nothing changes, and no file is rewritten, since each write would wake
    // the folder watcher.
    await vault.run();
    expect(fs.files.get("/v/Trip/Hotels.md")).toBe(`---\naquamarine-id: ${hotels.id}\n---\n# Hotels\n`);
    const writes = server.state.requests.length;
    const written = [];
    const writeText = fs.writeText;
    fs.writeText = async (p, t) => { written.push(p); await writeText(p, t); };
    await vault.run();
    expect(server.state.requests.length - writes).toBe(0);
    expect(written).toEqual([]);
  });

  it("mirrors a canvas as its .canvas file, reads back edits and new canvases, and leaves a file the server would refuse", async () => {
    const card = (x) => `{\n\t"nodes":[\n\t\t{"id":"a","type":"text","text":"Hi","x":${x},"y":0,"width":100,"height":50}\n\t],\n\t"edges":[]\n}`;
    const { store, fs, vault } = await setup([{ id: "c1", kind: "canvas", title: "Board", body: card(0), tags: ["travel"], parent_id: "p1", updated_at: "2026-11-02T10:00:00Z" }]);
    await vault.run();
    expect(fs.files.get("/v/Trip/Board.canvas")).toBe(card(0));
    expect(fs.files.has("/v/Trip/Board.md")).toBe(false);

    fs.files.set("/v/Trip/Board.canvas", card(40));
    fs.files.set("/v/Ideas.canvas", card(7));
    fs.files.set("/v/Broken.canvas", "{");
    await vault.run();
    await store.flush();
    expect(store.pages.get("c1").body).toBe(card(40));
    const ideas = [...store.pages.values()].find((p) => p.title === "Ideas");
    expect([ideas.kind, ideas.body]).toEqual(["canvas", card(7)]);
    expect([...store.pages.values()].some((p) => p.title === "Broken")).toBe(false);

    fs.files.set("/v/Trip/Board.canvas", card(40).replace('"x":40', '"x":4.5'));
    await vault.run();
    await store.flush();
    expect(store.pages.get("c1").body).toBe(card(40));
    expect(fs.files.get("/v/Trip/Board.canvas")).toContain('"x":4.5');
    expect(fs.files.get("/v/Broken.canvas")).toBe("{");
  });

  it("finds a canvas's file again when the index is lost, and keeps a broken file when the canvas changes elsewhere", async () => {
    const card = (x) => `{\n\t"nodes":[\n\t\t{"id":"a","type":"text","text":"Hi","x":${x},"y":0,"width":100,"height":50}\n\t],\n\t"edges":[]\n}`;
    const { server, store, fs, vault } = await setup([{ id: "c1", kind: "canvas", title: "Board", body: card(0), updated_at: "2026-11-02T10:00:00Z" }]);
    await vault.run();
    fs.files.delete("/v/.aquamarine/index.json");
    await new Vault(store, fs).run();
    await store.flush();
    expect([...store.pages.values()].filter((p) => p.kind === "canvas").map((p) => p.id)).toEqual(["c1"]);
    expect([...fs.files.keys()].filter((p) => p.endsWith(".canvas"))).toEqual(["/v/Board.canvas"]);

    fs.files.set("/v/Board.canvas", "{");
    await vault.run();
    Object.assign(server.state.pages.find((p) => p.id === "c1"), { body: card(9), updated_at: "2026-11-05T10:00:00Z" });
    await store.refresh();
    await vault.run();
    await store.flush();
    expect(fs.files.get("/v/Board.canvas")).toBe("{");
    expect(server.state.pages.find((p) => p.id === "c1").body).toBe(card(9));
  });

  // The server's page changes after the mirror wrote its file, then the file
  // is edited: the folder edit goes on the page, and the server's text is
  // kept as a conflict copy instead of being overwritten.
  async function remoteChangeThenFolderEdit({ watched }) {
    const { server, store, fs, vault } = await setup();
    if (watched) fs.watch = () => () => {};
    vault.watch();
    await vault.run();
    Object.assign(server.state.pages.find((p) => p.id === "p2"), { body: "- boots\n", updated_at: "2026-11-05T10:00:00Z" });
    await store.refresh();
    fs.files.set("/v/Trip/Packing.md", "---\ntags: [list]\n---\n- socks\n- hat\n");
    await vault.run();
    await store.flush();
    return { server, fs, vault };
  }

  it("keeps the server's text as a conflict copy when a folder edit meets a remote change", async () => {
    const { server, vault } = await remoteChangeThenFolderEdit({ watched: false });
    expect(vault.error).toBeNull();
    expect(server.state.pages.find((p) => p.id === "p2").body).toBe("---\ntags: [list]\n---\n- socks\n- hat\n");
    expect(server.state.pages.find((p) => p.title === "Packing (conflict copy)")?.body).toBe("- boots\n");
  });

  it("reads a file edited before the watcher reported it instead of overwriting it", async () => {
    const { server, fs } = await remoteChangeThenFolderEdit({ watched: true });
    expect(fs.files.get("/v/Trip/Packing.md")).toBe("---\naquamarine-id: p2\ntags: [list]\n---\n- socks\n- hat\n");
    expect(server.state.pages.find((p) => p.id === "p2").body).toBe("---\ntags: [list]\n---\n- socks\n- hat\n");
    expect(server.state.pages.find((p) => p.title === "Packing (conflict copy)")?.body).toBe("- boots\n");
  });

  it("takes edits to the task lists in the folder instead of overwriting them", async () => {
    const { store, fs, vault } = await setup();
    await vault.run();
    fs.files.set("/v/Tasks/Unscheduled.md", "# Today\n- [x] Buy oat milk #home ⏫ 📅 2026-11-04\n- [ ] Book dentist 🔼\n");
    await vault.run();
    expect(vault.error).toBeNull();

    expect(store.tasks.get("t1")).toMatchObject({ title: "Buy oat milk", status: "done" });
    const dentist = [...store.tasks.values()].find((t) => t.title === "Book dentist");
    expect(dentist).toMatchObject({ status: "inbox", priority: 2 });
    // The heading stays; the done task moves to Done.md.
    expect(fs.files.get("/v/Tasks/Unscheduled.md")).toBe("# Today\n- [ ] Book dentist 🔼\n");
    expect(fs.files.get("/v/Tasks/Done.md")).toMatch(/^- \[x\] Buy oat milk #home ⏫ 📅 2026-11-04 ✅ /);

    const count = store.tasks.size;
    await vault.run();
    expect(store.tasks.size).toBe(count);
  });

  it("adds a new task line once while this device cannot write notes", async () => {
    const { server, store: first, fs, vault: firstVault } = await setup();
    await firstVault.run();
    first.stop();
    // Never opened online on this device: note writes are refused.
    server.state.down = true;
    const store = Store.load(memoryStorage({ server: "https://s", token: "tok", account: "a1", "vault_path:a1": "/v" }), { fetch: server.fetch });
    expect(await store.writeBlocked("pages")).not.toBeNull();
    fs.files.set("/v/Tasks/Unscheduled.md", fs.files.get("/v/Tasks/Unscheduled.md") + "- [ ] Call vet\n");
    const vault = new Vault(store, fs);
    for (let i = 0; i < 3; i++) await vault.run();
    expect([...store.tasks.values()].filter((t) => t.title === "Call vet")).toHaveLength(1);
    expect(vault.error).toBe(await store.writeBlocked("pages"));
    store.stop();
  });

  it("adds no task from the task lists the app wrote when the folder's index is lost, and keeps a list with unknown lines as a note", async () => {
    const { server, store, fs, vault: first } = await setup();
    await first.run();
    fs.files.delete("/v/.aquamarine/index.json");
    // Written before Buy milk's priority changed elsewhere; "Call vet" was
    // renamed, completed or deleted elsewhere since.
    const old = fs.files.get("/v/Tasks/Unscheduled.md").replace("⏫", "🔼") + "- [ ] Call vet\n";
    fs.files.set("/v/Tasks/Unscheduled.md", old);
    const vault = new Vault(store, fs);
    await vault.run();
    await vault.run();
    await store.flush();
    expect([...store.tasks.values()].map((t) => t.title).sort()).toEqual(["Buy milk", "Call mum"]);
    expect(store.tasks.get("t1").priority).toBe(3);
    expect(fs.files.get("/v/Tasks/Unscheduled.md")).toBe("- [ ] Buy milk #home ⏫ 📅 2026-11-04\n");
    expect(server.state.pages.filter((p) => p.title === "Unscheduled (earlier version)").map((p) => p.body)).toEqual([old]);
    expect(vault.notices.map((n) => n.text)).toEqual(['Task lines that match no task were kept as "Unscheduled (earlier version)".']);
    // A line added once the folder has an index again is a new task.
    fs.files.set("/v/Tasks/Unscheduled.md", fs.files.get("/v/Tasks/Unscheduled.md") + "- [ ] Feed cat\n");
    await vault.run();
    expect([...store.tasks.values()].filter((t) => t.title === "Feed cat")).toHaveLength(1);
  });

  it("adds no task from task lists in a folder with no .aquamarine at all, and keeps lines that no longer match as a note", async () => {
    const { server, store, fs, vault } = await setup();
    // Written by an earlier copy of the app: "Call vet" was renamed or
    // deleted since, and "Buy milk" ticked here while it is still open.
    // "Call mum" was completed since this list was written.
    const unscheduled = "- [x] Buy milk #home ⏫ 📅 2026-11-04\n- [ ] Call vet\n- [ ] Call mum\n";
    fs.files.set("/v/Tasks/Unscheduled.md", unscheduled);
    fs.files.set("/v/Tasks/Done.md", "- [x] Call mum ✅ 2026-11-01\n");
    const before = store.tasks.size;
    await vault.run();
    await vault.run();
    await store.flush();
    expect(store.tasks.size).toBe(before);
    expect(server.state.requests.filter((r) => r.method === "POST" && r.path.startsWith("/tasks"))).toEqual([]);
    expect(store.tasks.get("t1").status).toBe("inbox");
    expect(fs.files.get("/v/Tasks/Unscheduled.md")).toBe("- [ ] Buy milk #home ⏫ 📅 2026-11-04\n");
    expect(server.state.pages.filter((p) => p.title.endsWith("(earlier version)")).map((p) => [p.title, p.body])).toEqual([["Unscheduled (earlier version)", unscheduled]]);
    expect(vault.notices.map((n) => n.text)).toEqual(['Task lines that match no task were kept as "Unscheduled (earlier version)".']);
  });

  it("writes the task lists again before it records them, so a run that stops after adopting them adds no old line later", async () => {
    const { store, fs, vault } = await setup();
    fs.files.set("/v/Tasks/Unscheduled.md", "- [ ] Buy milk #home ⏫ 📅 2026-11-04\n- [ ] Call vet\n");
    // The run stops while it writes the notes, after the lists were adopted.
    const writeText = fs.writeText;
    fs.writeText = async (p, t) => { if (p.includes("/Trip.md")) throw new Error("disk full"); return writeText(p, t); };
    await vault.run().catch(() => {});
    fs.writeText = writeText;
    fs.files.set("/v/Tasks/Unscheduled.md", (fs.files.get("/v/Tasks/Unscheduled.md") ?? "") + "- [ ] Feed cat\n");
    await vault.run();
    await store.flush();
    expect([...store.tasks.values()].map((t) => t.title).sort()).toEqual(["Buy milk", "Call mum", "Feed cat"]);
  });

  // `locked` can't be read, as a link to nothing or a file without
  // permission, while the app changes notes and tasks.
  async function failOnUnreadable(locked, { watched = false, folderEdits = false } = {}) {
    const { server, store, fs, vault } = await setup();
    if (watched) { fs.watch = () => () => {}; vault.watch(); }
    await vault.run();
    if (folderEdits) {
      fs.files.set("/v/Trip/Packing.md", fs.files.get("/v/Trip/Packing.md") + "- hat\n");
      fs.files.set("/v/Tasks/Unscheduled.md", fs.files.get("/v/Tasks/Unscheduled.md").replace("- [ ]", "- [x]"));
    }
    await store.updatePage("p1", { body: "# Plan\nDay one: the coast\n" });
    await store.archivePage("p3");
    await store.createTask({ title: "Water plants" });
    await store.deleteTask("t2");
    const before = new Map(fs.files);
    const readText = fs.readText;
    fs.readText = async (p) => { if (p === locked) throw new Error("Permission denied"); return readText(p); };
    await vault.run();
    expect(vault.error).toBe("Permission denied");
    expect(new Map(fs.files)).toEqual(before);
    expect(store.pages.get("p2").body).toBe(pages[1].body);
    expect(store.tasks.get("t1").status).toBe("inbox");
    fs.readText = readText;
    await expectCleanRun({ server, store, fs, vault });
    return { store };
  }

  it("fails the run on a note file it can't read, changing nothing until it can", async () => {
    const { store } = await failOnUnreadable("/v/Trip.md", { folderEdits: true });
    expect(store.pages.get("p2").body).toBe(`${pages[1].body}- hat\n`);
    expect(store.tasks.get("t1").status).toBe("done");
  });

  it("fails the run on a note file it can't read before writing over it", async () => {
    await failOnUnreadable("/v/Trip.md", { watched: true });
  });

  it("fails the run on a task list it can't read, and applies no line of it once it can", async () => {
    await failOnUnreadable("/v/Tasks/Unscheduled.md");
  });

  it("waits to adopt task lists until notes can be written", async () => {
    const { store, fs, vault } = await setup();
    fs.files.set("/v/Tasks/Unscheduled.md", "- [ ] Call vet\n");
    const blocked = vi.spyOn(store, "writeBlockedNow").mockReturnValue("Unlock your notes to save this.");
    await vault.run();
    expect([...store.pages.values()].filter((p) => p.title.endsWith("(earlier version)"))).toEqual([]);
    expect(fs.files.get("/v/Tasks/Unscheduled.md")).toBe("- [ ] Call vet\n");
    blocked.mockRestore();
    await vault.run();
    expect([...store.pages.values()].filter((p) => p.title === "Unscheduled (earlier version)")).toHaveLength(1);
  });

  it("writes the task lists into a new folder while notes can't be written", async () => {
    const { store, fs, vault } = await setup();
    vi.spyOn(store, "writeBlockedNow").mockReturnValue("Unlock your notes to save this.");
    vi.spyOn(store, "writeBlocked").mockResolvedValue("Unlock your notes to save this.");
    await vault.run();
    expect(fs.files.get("/v/Tasks/Unscheduled.md")).toContain("Buy milk");
    expect(JSON.parse(fs.files.get("/v/.aquamarine/index.json")).tasks).toBe(true);
    expect([...fs.files.keys()].some((p) => p.startsWith("/v/.aquamarine/adopted/"))).toBe(false);
  });

  it("waits to adopt the task lists while one of them can't be read", async () => {
    const { fs, vault } = await setup();
    fs.files.set("/v/Tasks/Unscheduled.md", "- [ ] Call vet\n");
    const readText = fs.readText;
    fs.readText = async (p) => { if (p === "/v/Tasks/Unscheduled.md") throw new Error("Permission denied"); return readText(p); };
    await vault.run();
    expect(vault.error).toBe("Permission denied");
    expect(JSON.parse(fs.files.get("/v/.aquamarine/index.json")).tasks).toBeUndefined();
    fs.readText = readText;
    await vault.run();
    expect(fs.files.get("/v/.aquamarine/adopted/Tasks/Unscheduled.md")).toBe("- [ ] Call vet\n");
  });

  it("deletes a task whose line is gone with Undo, and nothing from an emptied list", async () => {
    const { store, fs, vault } = await setup();
    await vault.run();
    const three = "- [ ] Buy milk #home ⏫ 📅 2026-11-04\n- [ ] Book dentist #health 📅 2026-12-10\n- [ ] Call vet\n";
    fs.files.set("/v/Tasks/Unscheduled.md", three);
    await vault.run();
    await store.flush();
    await vault.run();
    const titles = () => [...store.tasks.values()].map((t) => t.title).sort();
    const before = titles();

    fs.files.set("/v/Tasks/Unscheduled.md", "- [ ] Buy milk #home ⏫ 📅 2026-11-04\n- [ ] Call vet\n");
    await vault.run();
    expect(titles()).not.toContain("Book dentist");
    expect(document.getElementById("note").textContent).toBe("Deleted 1 task from Tasks/Unscheduled.mdUndo");

    expect(await undoLast()).toBe(true);
    expect([...store.tasks.values()].find((t) => t.title === "Book dentist")).toMatchObject({ tags: ["health"], due_on: "2026-12-10", status: "inbox" });
    await vault.run();
    expect(fs.files.get("/v/Tasks/Unscheduled.md")).toBe(three);
    // The restored line maps to the new task: another read changes nothing.
    await store.flush();
    await vault.run();
    await vault.run();
    expect(titles()).toEqual(before);
    expect(fs.files.get("/v/Tasks/Unscheduled.md")).toBe(three);

    fs.files.set("/v/Tasks/Unscheduled.md", "");
    await vault.run();
    expect(titles()).toEqual(before);
    expect(vault.notice).toBe("Tasks/Unscheduled.md looks cut off. No tasks were deleted from it.");
    expect(fs.files.get("/v/Tasks/Unscheduled.md")).toBe(three);
  });

  it("deletes the only task of a list that keeps its heading, and Undo brings it back with its subtask", async () => {
    const { server, store, fs, vault } = await setup();
    Object.assign(server.state.tasks.find((t) => t.id === "t1"), { subtasks_total: 1 });
    server.state.tasks.push({ id: "x1", title: "Plan week", status: "planned", position: 3, tags: [], priority: 0 });
    await store.refresh();
    // Added after the sync, as the server's task list leaves subtasks out.
    // The ids are ones the fake server's next creates won't take.
    server.state.tasks.push({ id: "x9", title: "Oat", status: "inbox", position: 1, tags: [], priority: 0, parent_id: "t1" });
    await vault.run();
    fs.files.set("/v/Tasks/Unscheduled.md", "# Inbox\n");
    await vault.run();
    expect(store.tasks.has("t1")).toBe(false);
    expect(vault.notice).toBeNull();
    expect(document.getElementById("note").textContent).toBe("Deleted 1 task from Tasks/Unscheduled.mdUndo");
    await store.flush();

    expect(await undoLast()).toBe(true);
    await store.flush();
    const milk = server.state.tasks.find((t) => t.title === "Buy milk");
    expect(server.state.tasks.find((t) => t.title === "Oat")).toMatchObject({ parent_id: milk.id });
    await vault.run();
    expect(fs.files.get("/v/Tasks/Unscheduled.md")).toBe("# Inbox\n- [ ] Buy milk #home ⏫ 📅 2026-11-04\n");
  });

  it("doesn't warn when the only task of a list moves to another list", async () => {
    const { store, fs, vault } = await setup();
    await vault.run();
    fs.files.set("/v/Tasks/Unscheduled.md", "");
    fs.files.set("/v/Tasks/Planned.md", "- [ ] Buy milk #home ⏫ 📅 2026-11-04\n");
    await vault.run();
    expect(vault.notice).toBeNull();
    expect(store.tasks.has("t1")).toBe(true);
  });

  // The unscheduled list was written to Tasks/Inbox.md before it was renamed.
  it("deletes no task when a folder still has the old Tasks/Inbox.md list", async () => {
    const { store, fs, vault } = await setup();
    await vault.run();
    const index = JSON.parse(fs.files.get("/v/.aquamarine/index.json"));
    index.taskFiles = { "Tasks/Inbox.md": index.taskFiles["Tasks/Unscheduled.md"], "Tasks/Planned.md": index.taskFiles["Tasks/Planned.md"], "Tasks/Done.md": index.taskFiles["Tasks/Done.md"] };
    fs.files.set("/v/.aquamarine/index.json", JSON.stringify(index));
    fs.files.delete("/v/Tasks/Unscheduled.md");
    // Edited since it was written: Buy milk's line is gone.
    fs.files.set("/v/Tasks/Inbox.md", "- [ ] Call vet\n");
    const reopened = new Vault(store, fs);
    await reopened.run();
    await store.flush();
    await reopened.run();
    expect(reopened.error).toBeNull();
    expect(store.tasks.has("t1")).toBe(true);
    expect([...store.tasks.values()].some((t) => t.title === "Call vet")).toBe(false);
    expect(fs.files.get("/v/Tasks/Unscheduled.md")).toBe("- [ ] Buy milk #home ⏫ 📅 2026-11-04\n");
    expect(fs.files.get("/v/Tasks/Inbox.md")).toContain("- [ ] Call vet");
    const count = store.tasks.size;
    await reopened.run();
    expect(store.tasks.size).toBe(count);
  });

  it("applies an edited sections.json to the sections", async () => {
    const { server, store, fs, vault } = await setup();
    await vault.run();
    const file = "/v/.aquamarine/sections.json";
    fs.files.set(file, JSON.stringify([{ id: "s1", name: "Books", items: ["Work", "Trip/Packing.md"] }, { name: "Later", items: ["A-B test-.md"] }]));
    await vault.run();
    const later = [...store.pages.values()].find((p) => p.title === "Later");
    expect(later.kind).toBe("section");
    expect(store.pages.get("s1").title).toBe("Books");
    expect(store.pages.get("f1").parent_id).toBe("s1");
    expect(store.pages.get("p3").parent_id).toBe(later.id);
    // A path inside a folder stays where its directory puts it.
    expect(store.pages.get("p2").parent_id).toBe("p1");

    fs.files.set(file, JSON.stringify([{ id: later.id, name: "Later", items: ["A-B test-.md"] }]));
    await vault.run();
    expect(store.pages.get("s1").archived_at).toBeTruthy();
    expect(store.pages.get("f1").parent_id).toBeNull();

    // The rewritten file matches what is there, so another run sends nothing.
    await store.flush();
    const writes = server.state.requests.length;
    await vault.run();
    expect(server.state.requests.length - writes).toBe(0);
  });

  it("renames and moves a note whose file was renamed or moved, making the folder it went into", async () => {
    const { store, fs, vault } = await setup();
    await vault.run();
    const pageCount = store.pages.size;
    fs.files.set("/v/Work/Lists/Kit.md", fs.files.get("/v/Trip/Packing.md"));
    fs.files.delete("/v/Trip/Packing.md");
    // Moved under the same name: the file name cannot hold "/" or "?", and
    // the note keeps the title it has.
    fs.files.set("/v/Work/A-B test-.md", fs.files.get("/v/A-B test-.md"));
    fs.files.delete("/v/A-B test-.md");
    await vault.run();
    expect(vault.error).toBeNull();
    expect(store.pages.get("p3")).toMatchObject({ title: "A/B test?", parent_id: "f1" });
    const packing = store.pages.get("p2");
    expect(packing).toMatchObject({ title: "Kit", body: pages[1].body });
    expect(packing.archived_at).toBeFalsy();
    const lists = store.pages.get(packing.parent_id);
    expect(lists).toMatchObject({ title: "Lists", kind: "folder", parent_id: "f1" });
    // The note itself is not made again; only its new folder is added.
    expect(store.pages.size).toBe(pageCount + 1);
    expect(fs.files.get("/v/Work/Lists/Kit.md")).toBe("---\naquamarine-id: p2\ntags: [list]\n---\n- socks\n");
    expect(fs.files.has("/v/Trip/Packing.md")).toBe(false);
  });

  // By the id in its frontmatter; with the id line deleted, by its name and
  // most of its lines.
  it.each([
    ["renamed and rewritten, id kept", "/v/Trip/Kit.md", "Kit", "p1", "---\naquamarine-id: p2\n---\n# Kit for the trip\n- boots\n- tent\n", "# Kit for the trip\n- boots\n- tent\n"],
    ["moved and lightly edited, id line deleted", "/v/Work/Packing.md", "Packing", "f1", "---\ntags: [list]\n---\n- socks\n- hat\n", "---\ntags: [list]\n---\n- socks\n- hat\n"]
  ])("keeps the note of a file %s before it was read", async (_, path, title, parent, text, body) => {
    const { server, store, fs, vault } = await setup();
    await vault.run();
    const pageCount = store.pages.size;
    fs.files.set(path, text);
    fs.files.delete("/v/Trip/Packing.md");
    await vault.run();
    expect(store.pages.get("p2")).toMatchObject({ title, body, parent_id: parent });
    expect(store.pages.get("p2").archived_at).toBeFalsy();
    expect(store.pages.size).toBe(pageCount);
    await store.flush();
    expect(server.state.pages.find((p) => p.id === "p2").body).toBe(body);
  });

  it("takes a daily note made from the same template as a new note, not a rename", async () => {
    const { store, fs, vault } = await setup();
    await vault.run();
    const template = "## Morning\n## Tasks\n## Meetings\n## Food\n## Exercise\n## Mood\n## Gratitude\n## Notes\n";
    fs.files.set("/v/Trip/2026-12-01.md", template);
    await vault.run();
    await store.flush();
    await vault.run();
    const first = [...store.pages.values()].find((p) => p.title === "2026-12-01");
    fs.files.delete("/v/Trip/2026-12-01.md");
    fs.files.set("/v/Trip/2026-12-02.md", `${template}- rain\n`);
    await vault.run();
    expect(store.pages.get(first.id)).toMatchObject({ title: "2026-12-01" });
    expect(store.pages.get(first.id).archived_at).toBeTruthy();
    expect([...store.pages.values()].find((p) => p.title === "2026-12-02")?.body).toBe(`${template}- rain\n`);
  });

  it("keeps a note's own id key and adds the folder's beside it", async () => {
    const { server, store, fs, vault } = await setup();
    await vault.run();
    const zettel = "---\nid: 202612011200\n---\n# Idea\n";
    fs.files.set("/v/Idea.md", zettel);
    await vault.run();
    await store.flush();
    await vault.run();
    const page = server.state.pages.find((p) => p.title === "Idea");
    expect(page.body).toBe(zettel);
    expect(fs.files.get("/v/Idea.md")).toBe(`---\naquamarine-id: ${page.id}\nid: 202612011200\n---\n# Idea\n`);
    fs.files.set("/v/Idea.md", `---\naquamarine-id: ${page.id}\nid: 202612011200\n---\n# Idea\n- more\n`);
    await vault.run();
    await store.flush();
    expect(server.state.pages.find((p) => p.id === page.id).body).toBe(`${zettel}- more\n`);
  });

  it("makes a copied note file a note of its own with its own id", async () => {
    const { store, fs, vault } = await setup();
    await vault.run();
    const pageCount = store.pages.size;
    const original = fs.files.get("/v/Trip.md");
    fs.files.set("/v/Trip copy.md", original);
    await vault.run();
    await store.flush();
    await vault.run();
    expect(store.pages.size).toBe(pageCount + 1);
    const copy =[...store.pages.values()].find((p) => p.title === "Trip copy");
    expect(copy.body).toBe("---\ntags:\n  - travel\nupdated: 2026-11-01\n---\n# Plan\n");
    expect(fs.files.get("/v/Trip.md")).toBe(original);
    expect(fs.files.get("/v/Trip copy.md")).toBe(`---\naquamarine-id: ${copy.id}\ntags:\n  - travel\nupdated: 2026-11-01\n---\n# Plan\n`);
  });

  it("never sends the id line to the server", async () => {
    const { server, store, fs, vault } = await setup();
    await vault.run();
    fs.files.set("/v/Trip/Packing.md", "---\naquamarine-id: p2\ntags: [list]\n---\n- socks\n- hat\n");
    await vault.run();
    // A file that lost only its id line has nothing to send.
    fs.files.set("/v/Trip.md", "---\ntags:\n  - travel\nupdated: 2026-11-01\n---\n# Plan\n");
    await vault.run();
    await store.flush();
    const sent = server.state.requests.filter((r) => r.method === "PATCH" && r.path.startsWith("/pages/"));
    expect(sent.map((r) => [r.path, r.body.body])).toEqual([["/pages/p2", "---\ntags: [list]\n---\n- socks\n- hat\n"]]);
    expect(fs.files.get("/v/Trip.md")).toBe("---\naquamarine-id: p1\ntags:\n  - travel\nupdated: 2026-11-01\n---\n# Plan\n");
  });

  it("puts the note of a deleted file in the trash, unless every note file is gone", async () => {
    const { store, fs, vault } = await setup();
    await vault.run();
    fs.files.delete("/v/Trip.md");
    await vault.run();
    expect(vault.error).toBeNull();
    expect(store.pages.get("p1").archived_at).toBeTruthy();
    expect(fs.files.has("/v/Trip.md")).toBe(false);

    for (const path of ["/v/Trip/Packing.md", "/v/A-B test-.md"]) fs.files.delete(path);
    await vault.run();
    expect(vault.error).toMatch(/no notes in it/);
    expect(store.pages.get("p2").archived_at).toBeFalsy();
    expect(store.pages.get("p3").archived_at).toBeFalsy();
  });

  it("archives nothing, and asks, when more than five notes have no file", async () => {
    const { server, store, fs, vault } = await setup();
    for (let i = 1; i <= 6; i++) server.state.pages.push({ id: `n${i}`, title: `Day ${i}`, body: `Day ${i} notes\n`, updated_at: "2026-11-02T10:00:00Z" });
    await store.refresh();
    await vault.run();
    // A sync tool has brought the index but not these notes yet.
    for (let i = 1; i <= 6; i++) fs.files.delete(`/v/Day ${i}.md`);
    await vault.run();
    await vault.run();
    await store.flush();
    const archived = () => server.state.pages.filter((p) => /^Day \d$/.test(p.title) && p.archived_at).length;
    expect(archived()).toBe(0);
    expect(fs.files.has("/v/Day 1.md")).toBe(false);
    expect(document.getElementById("note").textContent).toBe("Some files in the workspace folder weren't synced.Show");
    // A later toast does not lose it: the notice stays, past a restart.
    document.getElementById("note").textContent = "";
    expect(JSON.parse(fs.files.get("/v/.aquamarine/index.json")).notices.map((n) => n.text)).toEqual(["6 notes have no file in the folder."]);
    const again = new Vault(store, fs);
    await again.run();
    expect(again.notices.map((n) => n.text)).toEqual(["6 notes have no file in the folder."]);
    expect(document.getElementById("note").textContent).toBe("Some files in the workspace folder weren't synced.Show");

    await again.act("missing");
    await vi.waitFor(() => expect([...store.pages.values()].filter((p) => /^Day \d$/.test(p.title) && p.archived_at)).toHaveLength(6));
    expect(again.notices).toEqual([]);
    await store.flush();
    expect(archived()).toBe(6);
  });

  it("keeps the folder by its stored path before the first run of a start reads it, and stops when that is refused", async () => {
    const { fs, vault } = await setup();
    const calls = [];
    const readText = fs.readText;
    fs.readText = async (p) => { calls.push("read"); return readText(p); };
    fs.keepFolder = async (p) => { calls.push(`keep ${p}`); throw new Error("Choose the folder again."); };
    await vault.run();
    expect(calls).toEqual(["keep /v"]);
    expect(vault.error).toBe("Choose the folder again.");
    fs.keepFolder = async (p) => { calls.push(`keep ${p}`); };
    await vault.run();
    await vault.run();
    expect(calls.filter((c) => c.startsWith("keep"))).toEqual(["keep /v", "keep /v"]);
  });

  it("writes nothing and makes no note when the workspace switches while it adopts the task lists", async () => {
    const { server, store, fs, vault } = await setup();
    server.me.accounts.push({ id: "a2", name: "Work" });
    await store.refresh();
    fs.files.set("/v/Tasks/Unscheduled.md", "- [ ] Call vet\n");
    const before = new Map(fs.files);
    const readText = fs.readText;
    let switching;
    fs.readText = async (p) => {
      if (p === "/v/Tasks/Unscheduled.md" && !switching) { switching = store.switchWorkspace("a2"); await switching; }
      return readText(p);
    };
    await vault.run();
    await store.flush();
    const index = "/v/.aquamarine/index.json";
    expect(new Map([...fs.files].filter(([p]) => p !== index))).toEqual(before);
    expect(JSON.parse(fs.files.get(index)).tasks).toBeUndefined();
    expect([...store.pages.values(), ...server.state.pages].filter((p) => p.title.endsWith("(earlier version)"))).toEqual([]);
    vault.follow();
    await store.switchWorkspace("a1");
    vault.follow();
    await store.refresh();
    await vault.run();
    await expectCleanRun({ server, store, fs, vault });
    expect(server.state.pages.filter((p) => p.title === "Unscheduled (earlier version)").map((p) => p.body)).toEqual(["- [ ] Call vet\n"]);
  });

  it("adds no task from the lists of an adoption stopped between two list writes, while notes can't be written", async () => {
    const { server, store, fs, vault } = await setup();
    server.me.accounts.push({ id: "a2", name: "Work" });
    await store.refresh();
    fs.files.set("/v/Tasks/Unscheduled.md", "- [ ] Call vet\n");
    fs.files.set("/v/Tasks/Planned.md", "- [ ] Old plan\n");
    const rename = fs.rename;
    let switching;
    fs.rename = async (from, to) => {
      await rename(from, to);
      if (to === "/v/Tasks/Unscheduled.md") await (switching ??= store.switchWorkspace("a2"));
    };
    await vault.run();
    await switching;
    fs.rename = rename;
    vault.follow();
    await store.switchWorkspace("a1");
    vault.follow();
    await store.refresh();
    const blocked = vi.spyOn(store, "writeBlockedNow").mockReturnValue("Unlock your notes to save this.");
    await vault.run();
    await store.flush();
    expect([...store.tasks.values()].map((t) => t.title).sort()).toEqual(["Buy milk", "Call mum"]);
    blocked.mockRestore();
    await vault.run();
    await expectCleanRun({ server, store, fs, vault });
    expect(server.state.pages.filter((p) => p.title.endsWith("(earlier version)")).map((p) => p.title).sort()).toEqual(["Planned (earlier version)", "Unscheduled (earlier version)"]);
    // Taken over again from the list the stopped run rewrote.
    expect(fs.files.get("/v/.aquamarine/adopted/Tasks/Unscheduled.md")).toBe("- [ ] Call vet\n");
  });

  // Runs with the workspace switched to Work at the point `trigger` hooks,
  // then back on Personal runs clean.
  async function switchDuring(prepare, trigger, between = async () => {}) {
    const ctx = await setup();
    const { server, store, vault } = ctx;
    server.me.accounts.push({ id: "a2", name: "Work" });
    await store.refresh();
    await vault.run();
    await prepare(ctx);
    await store.flush();
    let switching = null;
    trigger({ ...ctx, away: () => (switching ??= store.switchWorkspace("a2")) });
    await vault.run();
    expect(switching).not.toBeNull();
    await switching;
    // As the app's next store change does.
    vault.follow();
    await store.switchWorkspace("a1");
    vault.follow();
    await store.refresh();
    await between(ctx);
    await expectCleanRun(ctx);
    return ctx;
  }

  it("makes no note twice when the workspace switches while it reads the folder", async () => {
    const { server, store } = await switchDuring(({ fs }) => {
      fs.files.set("/v/New idea.md", "Grow basil\n");
      fs.files.set("/v/Trip.md", fs.files.get("/v/Trip.md") + "Day one\n");
      fs.files.set("/v/Trip/Packing.md", fs.files.get("/v/Trip/Packing.md") + "- hat\n");
    }, ({ store, away }) => {
      const update = store.updatePage.bind(store);
      store.updatePage = async (...args) => { const done = await update(...args); await away(); return done; };
    });
    expect(server.state.pages.filter((p) => p.title === "New idea")).toHaveLength(1);
    expect(store.pages.get("p2").body).toBe(`${pages[1].body}- hat\n`);
  });

  it("renames each note whose file was renamed when the workspace switches between two renames", async () => {
    const { store } = await switchDuring(({ fs }) => {
      for (const [from, to] of [["/v/Trip.md", "/v/Journey.md"], ["/v/A-B test-.md", "/v/Results.md"]]) {
        fs.files.set(to, fs.files.get(from));
        fs.files.delete(from);
      }
    }, ({ store, away }) => {
      const update = store.updatePage.bind(store);
      store.updatePage = async (...args) => { const done = await update(...args); await away(); return done; };
    });
    expect([store.pages.get("p1").title, store.pages.get("p3").title]).toEqual(["Journey", "Results"]);
  });

  it("adds and deletes no task when the workspace switches between two task list writes", async () => {
    const { store } = await switchDuring(async ({ store }) => {
      await store.createTask({ title: "Water plants" });
      await store.createTask({ title: "Plan week", status: "planned", scheduled_at: "2026-11-20" });
    }, ({ fs, away }) => {
      const rename = fs.rename;
      fs.rename = async (from, to) => { await rename(from, to); if (to === "/v/Tasks/Unscheduled.md") await away(); };
    });
    expect([...store.tasks.values()].map((t) => t.title).sort()).toEqual(["Buy milk", "Call mum", "Plan week", "Water plants"]);
  });

  // A-B test-.md is written before Trip.md.
  async function editTwoNotes({ store }) {
    await store.updatePage("p3", { body: "Results are in\n" });
    await store.updatePage("p1", { body: "# Plan\nDay one\n" });
  }

  // Changed on another device after the interrupted run.
  async function editElsewhere({ server, store }) {
    Object.assign(server.state.pages.find((p) => p.id === "p3"), { body: "Results are final\n", updated_at: "2026-11-09T10:00:00Z" });
    await store.refresh();
  }

  it("takes no note file it wrote for an edit when the workspace switches between two note writes", async () => {
    const { store } = await switchDuring(editTwoNotes, ({ fs, away }) => {
      const rename = fs.rename;
      fs.rename = async (from, to) => { await rename(from, to); if (to === "/v/A-B test-.md") await away(); };
    }, editElsewhere);
    expect(store.pages.get("p3").body).toBe("Results are final\n");
  });

  it("archives no note when the workspace switches between removing a renamed note's file and writing its new one", async () => {
    const { store } = await switchDuring(async ({ store }) => {
      await store.updatePage("p1", { title: "Journey" });
    }, ({ fs, away }) => {
      const remove = fs.remove;
      fs.remove = async (p) => { await remove(p); if (p === "/v/Trip.md") await away(); };
    });
    expect(store.pages.get("p1").archived_at).toBeFalsy();
  });

  it("puts no note of the last workspace in the next one's store or folder when a body fetch ends after the switch", async () => {
    const { server, store, fs, vault } = await setup();
    server.me.accounts.push({ id: "a2", name: "Work" });
    await store.refresh();
    store.write("vault_path:a2", "/w");
    const page = store.api.page.bind(store.api);
    let switching = null;
    store.api.page = async (id) => {
      const answer = await page(id);
      // The fake server holds one workspace: Work's pages replace Personal's.
      await (switching ??= (async () => {
        server.state.pages = [{ id: "w1", title: "Budget", body: "Rent\n", updated_at: "2026-11-02T10:00:00Z" }];
        await store.switchWorkspace("a2");
        await store.refresh();
      })());
      return answer;
    };
    await vault.run();
    expect(switching).not.toBeNull();
    store.api.page = page;
    vault.follow();
    await vault.run();
    expect([...fs.files.keys()].filter((p) => p.startsWith("/w/") && p.endsWith(".md") && !p.startsWith("/w/Tasks/"))).toEqual(["/w/Budget.md"]);
    expect([...store.pages.keys()]).toEqual(["w1"]);
    await expectCleanRun({ server, store, fs, vault, root: "/w" });
  });

  it("removes the files of ten notes archived at once, and asks nothing", async () => {
    const { server, store, fs, vault } = await setup();
    for (let i = 1; i <= 10; i++) server.state.pages.push({ id: `n${i}`, title: `Day ${i}`, body: `Day ${i} notes\n`, updated_at: "2026-11-02T10:00:00Z" });
    await store.refresh();
    await vault.run();
    for (let i = 1; i <= 10; i++) await store.archivePage(`n${i}`);
    await vault.run();
    expect([...fs.files.keys()].filter((p) => p.startsWith("/v/Day "))).toEqual([]);
    expect(vault.notices).toEqual([]);
  });

  it("removes the files of six notes deleted on this device, and asks nothing", async () => {
    const { server, store, fs, vault } = await setup();
    for (let i = 1; i <= 6; i++) server.state.pages.push({ id: `n${i}`, title: `Day ${i}`, body: `Day ${i} notes\n`, updated_at: "2026-11-02T10:00:00Z" });
    await store.refresh();
    await vault.run();
    for (let i = 1; i <= 6; i++) await store.deletePage(`n${i}`);
    await vault.run();
    expect([...fs.files.keys()].filter((p) => p.startsWith("/v/Day "))).toEqual([]);
    expect(vault.notices).toEqual([]);
  });

  it("does not list again a dismissed notice about the same files of notes that are gone", async () => {
    const { server, store, vault } = await setup();
    for (let i = 1; i <= 6; i++) server.state.pages.push({ id: `n${i}`, title: `Day ${i}`, body: `Day ${i} notes\n`, updated_at: "2026-11-02T10:00:00Z" });
    await store.refresh();
    await vault.run();
    server.state.pages = server.state.pages.filter((p) => !p.id.startsWith("n"));
    await store.refresh();
    await vault.run();
    expect(vault.notices.map((n) => n.kind)).toEqual(["gone"]);
    await vault.dismiss("gone");
    await vault.run();
    expect(vault.notices).toEqual([]);
    const again = new Vault(store, vault.fs);
    await again.run();
    expect(again.notices).toEqual([]);
  });

  it("removes no file, and asks, when more than five notes are gone at once", async () => {
    const { server, store, fs, vault } = await setup();
    for (let i = 1; i <= 6; i++) server.state.pages.push({ id: `n${i}`, title: `Day ${i}`, body: `Day ${i} notes\n`, updated_at: "2026-11-02T10:00:00Z" });
    await store.refresh();
    await vault.run();
    server.state.pages = server.state.pages.filter((p) => !p.id.startsWith("n"));
    await store.refresh();
    await vault.run();
    expect(fs.files.has("/v/Day 1.md")).toBe(true);
    expect(vault.notices.map((n) => n.text)).toEqual(["6 files belong to notes that are gone."]);
    await vault.act("gone");
    expect([1, 2, 3, 4, 5, 6].filter((i) => fs.files.has(`/v/Day ${i}.md`))).toEqual([]);
    expect(vault.notices).toEqual([]);
  });

  // `inside` runs once the store has cleared its records, and the next
  // workspace opens only after it ends, as when the leave's save is slow.
  async function leaveWith(inside) {
    const { server, store, fs, vault } = await setup();
    server.me.accounts.push({ id: "a2", name: "Work" });
    await store.refresh();
    await vault.run();
    const before = new Map(fs.files);
    let during;
    const clear = store.clearRecords.bind(store);
    store.clearRecords = () => { clear(); store.clearRecords = clear; during = inside({ store, fs, vault }); };
    const choose = store.chooseWorkspace.bind(store);
    store.chooseWorkspace = (id) => during.then(() => choose(id));
    await store.switchWorkspace("a2");
    await during;
    return { server, store, fs, vault, before };
  }

  it("writes nothing from the cleared records in a run started while the store leaves the workspace", async () => {
    const { server, store, fs, vault, before } = await leaveWith(({ vault }) => vault.run());
    expect(new Map(fs.files)).toEqual(before);
    vault.follow();
    await store.switchWorkspace("a1");
    vault.follow();
    await store.refresh();
    await expectCleanRun({ server, store, fs, vault });
  });

  it("removes no note file and writes no task list in a workspace switched to before its first sync", async () => {
    const { server, store, fs, vault } = await setup();
    server.me.accounts.push({ id: "a2", name: "Work" });
    await store.refresh();
    await vault.run();
    // Work's folder, written on another device; Work has no copy on this one.
    for (const [p, text] of [...fs.files]) if (p.startsWith("/v/")) fs.files.set(`/w/${p.slice(3)}`, text);
    fs.files.set("/w/.aquamarine/index.json", JSON.stringify({ ...JSON.parse(fs.files.get("/v/.aquamarine/index.json")), account: "a2" }));
    store.write("vault_path:a2", "/w");
    const before = new Map([...fs.files].filter(([p]) => p.startsWith("/w/") && !p.startsWith("/w/.aquamarine/")));
    server.state.down = true;
    await store.switchWorkspace("a2");
    vault.follow();
    await vault.run();
    for (const [path, text] of before) expect(fs.files.get(path), path).toBe(text);
    server.state.down = false;
    await store.refresh();
    await expectCleanRun({ server, store, fs, vault, root: "/w" });
    store.stop();
  });

  it("leaves a note file and the index whole when a write fails part way", async () => {
    const { server, store, fs, vault } = await setup();
    await vault.run();
    const before = { note: fs.files.get("/v/Trip.md"), index: fs.files.get("/v/.aquamarine/index.json") };
    const writeText = fs.writeText;
    fs.writeText = async (p, t) => { fs.files.set(p, t.slice(0, 5)); throw new Error("No space left on device"); };
    await store.updatePage("p1", { body: "# Plan\nDay one: the coast\n" });
    await vault.run();
    expect(vault.error).toMatch(/No space left/);
    expect(fs.files.get("/v/Trip.md")).toBe(before.note);
    expect(fs.files.get("/v/.aquamarine/index.json")).toBe(before.index);

    fs.writeText = writeText;
    await expectCleanRun({ server, store, fs, vault });
    expect(fs.files.get("/v/Trip.md")).toContain("Day one: the coast");
    expect(store.pages.get("p1").body).toBe("# Plan\nDay one: the coast\n");
  });

  it("takes no note file it wrote for an edit when a later write fails", async () => {
    const { server, store, fs, vault } = await setup();
    await vault.run();
    await editTwoNotes({ store });
    const writeText = fs.writeText;
    fs.writeText = async (p, t) => { if (p.startsWith("/v/Trip.md")) throw new Error("No space left on device"); return writeText(p, t); };
    await vault.run();
    expect(vault.error).toMatch(/No space left/);
    fs.writeText = writeText;
    await editElsewhere({ server, store });
    // The app is closed, and the next start reads the index again.
    await expectCleanRun({ server, store, fs, vault: new Vault(store, fs) });
    expect(store.pages.get("p3").body).toBe("Results are final\n");
  });

  it("makes no note or task twice from folder edits applied by a run the app was closed during", async () => {
    const { server, store, fs, vault } = await setup();
    await vault.run();
    fs.files.set("/v/New idea.md", "Grow basil\n");
    fs.files.set("/v/Trip.md", fs.files.get("/v/Trip.md") + "Day one\n");
    fs.files.set("/v/Tasks/Unscheduled.md", fs.files.get("/v/Tasks/Unscheduled.md") + "- [ ] Water plants\n");
    const writeText = fs.writeText;
    let closed;
    const closing = new Promise((resolve) => { closed = resolve; });
    // The first write after the folder was read never ends: the app is closed
    // there, with New idea.md not yet given its id line.
    fs.writeText = (p, t) => {
      if (p.startsWith("/v/.aquamarine/index.json")) return writeText(p, t);
      closed();
      return new Promise(() => {});
    };
    void vault.run();
    await closing;
    fs.writeText = writeText;
    expect(fs.files.get("/v/New idea.md")).toBe("Grow basil\n");
    await expectCleanRun({ server, store, fs, vault: new Vault(store, fs) });
    expect(server.state.pages.filter((p) => p.title === "New idea")).toHaveLength(1);
    expect(server.state.tasks.filter((t) => t.title === "Water plants")).toHaveLength(1);
    expect(store.pages.get("p1").body.match(/Day one/g)).toHaveLength(1);
  });

  it("adds no task from a list line it wrote in a run the app was closed during", async () => {
    const { server, store, fs, vault } = await setup();
    await vault.run();
    await store.createTask({ title: "Water plants" });
    await store.flush();
    const writeText = fs.writeText;
    let closed;
    const closing = new Promise((resolve) => { closed = resolve; });
    fs.writeText = (p, t) => {
      if (!p.startsWith("/v/.aquamarine/tasks.json")) return writeText(p, t);
      closed();
      return new Promise(() => {});
    };
    void vault.run();
    await closing;
    fs.writeText = writeText;
    expect(fs.files.get("/v/Tasks/Unscheduled.md")).toContain("Water plants");
    await expectCleanRun({ server, store, fs, vault: new Vault(store, fs) });
    expect(server.state.tasks.filter((t) => t.title === "Water plants")).toHaveLength(1);
  });

  const writes = (server, from) => server.state.requests.slice(from).filter((r) => ["POST", "PATCH", "DELETE"].includes(r.method) && /^\/(tasks|pages)\b/.test(r.path)).map((r) => `${r.method} ${r.path}`);

  it("applies no task list line from a list another copy of the app wrote, with its index, between two runs", async () => {
    const { server, store, fs, vault } = await setup();
    await vault.run();
    server.state.tasks.find((t) => t.id === "t1").title = "Buy oat milk";
    server.state.tasks.push({ id: "t3", title: "Water plants", status: "inbox", position: 3, tags: [], priority: 0 });
    // Another copy, such as a dev build beside the installed app.
    const other = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", "vault_path:a1": "/v" }), { fetch: server.fetch });
    await other.refresh();
    await new Vault(other, fs).run();
    expect(fs.files.get("/v/Tasks/Unscheduled.md")).toContain("Water plants");
    const from = server.state.requests.length;
    await vault.run();
    await store.flush();
    expect(writes(server, from)).toEqual([]);
    await expectCleanRun({ server, store, fs, vault });
  });

  it("writes nothing when the folder's index and notes vanish between two runs, and runs clean once they are back", async () => {
    const { server, store, fs, vault } = await setup();
    fs.watch = () => () => {};
    vault.watch();
    await vault.run();
    // The drive holding the folder is no longer mounted.
    const mounted = new Map(fs.files);
    fs.files.clear();
    await vault.run();
    expect(vault.error).toBe("The workspace folder has no notes in it. Nothing was changed.");
    expect([...fs.files.keys()]).toEqual([]);
    for (const [p, text] of mounted) fs.files.set(p, text);
    await expectCleanRun({ server, store, fs, vault });
  });

  it("reverts no note and deletes no task when the folder is replaced by an older copy without an index between two runs", async () => {
    const { server, store, fs, vault } = await setup();
    // A watcher on the folder a drive is mounted over reports nothing.
    fs.watch = () => () => {};
    vault.watch();
    await vault.run();
    const older = new Map([...fs.files].filter(([p]) => p !== "/v/.aquamarine/index.json"));
    await store.updatePage("p1", { body: "# Plan\nDay one\n" });
    await store.createTask({ title: "Water plants" });
    await store.flush();
    await vault.run();
    // A drive holding an older copy of the folder is mounted over it.
    fs.files.clear();
    for (const [p, text] of older) fs.files.set(p, text);
    const from = server.state.requests.length;
    await vault.run();
    await store.flush();
    expect(writes(server, from).filter((w) => w !== "POST /pages")).toEqual([]);
    expect(server.state.pages.find((p) => p.id === "p1").body).toBe("# Plan\nDay one\n");
    expect(server.state.pages.find((p) => p.title === "Trip (from folder)")?.body).toBe("# Plan\n");
    expect(server.state.tasks.map((t) => t.title)).toContain("Water plants");
    await expectCleanRun({ server, store, fs, vault });
  });

  // Files with a mode, links that readDir does not follow, and a rename
  // that can be refused, as on a real disk.
  function diskFs({ refuseRename = false } = {}) {
    const fs = memoryFs();
    const { files } = fs;
    const modes = new Map();
    const links = new Map();
    const at = (p) => links.get(p) ?? p;
    const readDir = fs.readDir;
    Object.assign(fs, {
      modes,
      links,
      readText: async (p) => { if (!files.has(at(p))) throw new Error(`No such file: ${p}`); return files.get(at(p)); },
      writeText: async (p, t, mode) => {
        if (!files.has(at(p))) modes.set(at(p), mode ?? 0o644);
        files.set(at(p), t);
      },
      mode: async (p) => modes.get(at(p)) ?? null,
      rename: async (from, to) => {
        if (refuseRename) throw new Error("The process cannot access the file because it is being used by another process.");
        files.set(to, files.get(from));
        modes.set(to, modes.get(from));
        files.delete(from);
        links.delete(to);
      },
      readDir: async (p) => [
        ...(await readDir(p)).filter((e) => !links.has(`${p}/${e.name}`)),
        ...[...links.keys()].filter((l) => l.startsWith(`${p}/`) && !l.slice(p.length + 1).includes("/")).map((l) => ({ name: l.slice(p.length + 1), isDirectory: false, isSymlink: true }))
      ]
    });
    return fs;
  }

  it.each([
    ["keeps the mode of a note file", {}, (fs) => fs.modes.set("/v/Trip.md", 0o600), (fs) => expect(fs.modes.get("/v/Trip.md")).toBe(0o600)],
    ["writes through a link instead of replacing it", {}, (fs) => {
      fs.files.set("/elsewhere/Trip.md", fs.files.get("/v/Trip.md"));
      fs.files.delete("/v/Trip.md");
      fs.links.set("/v/Trip.md", "/elsewhere/Trip.md");
    }, (fs) => {
      expect(fs.links.get("/v/Trip.md")).toBe("/elsewhere/Trip.md");
      expect(fs.files.get("/elsewhere/Trip.md")).toContain("Day one");
    }],
    ["writes in place when the rename is refused", { refuseRename: true }, () => {}, (fs, vault) => {
      expect(vault.error).toBeNull();
      expect([...fs.files.keys()].filter((p) => p.endsWith(".aquamarine-tmp"))).toEqual([]);
    }]
  ])("%s", async (_, options, prepare, check) => {
    const { store, vault } = await setup();
    const fs = diskFs(options);
    vault.fs = fs;
    await vault.run();
    prepare(fs);
    await store.updatePage("p1", { body: "# Plan\nDay one: the coast\n" });
    await vault.run();
    expect(await fs.readText("/v/Trip.md")).toContain("Day one");
    check(fs, vault);
  });

  it("keeps a note's earlier text as a note of its own when its file comes back emptied or cut short", async () => {
    const long = "# Plan\n" + "- walk the coast path, then the ferry\n".repeat(12);
    const variants = [
      ["emptied", () => ""],
      ["cut to its first line", () => "# Plan\n"],
      ["cut part way through a line", (text) => text.slice(0, Math.floor(text.length * 0.15))],
      ["a short note emptied", () => "", "Short\n"]
    ];
    for (const [name, cut, body = long] of variants) {
      const { server, store, fs, vault } = await setup();
      await store.updatePage("p1", { body });
      await store.flush();
      await vault.run();
      fs.files.set("/v/Trip.md", cut(fs.files.get("/v/Trip.md")));
      await vault.run();
      await store.flush();
      expect(server.state.pages.find((p) => p.title === "Trip (earlier version)")?.body, name).toBe(body);
      expect(document.getElementById("note")?.textContent, name).toBe('Trip.md in the workspace folder looks cut off. The note\'s earlier text was kept as "Trip (earlier version)".');
      expect(store.conflictCopiesOf(store.pages.get("p1")), name).toEqual([]);
    }
  });

  it("makes no earlier-version note when a long note is only trimmed", async () => {
    const { store, fs, vault } = await setup();
    const long = "# Plan\n" + "- walk the coast path, then the ferry\n".repeat(12);
    await store.updatePage("p1", { body: long });
    await store.flush();
    await vault.run();
    fs.files.set("/v/Trip.md", fs.files.get("/v/Trip.md").slice(0, -200));
    await vault.run();
    expect([...store.pages.values()].map((p) => p.title)).not.toContain("Trip (earlier version)");
  });

  // With the index lost there is no base to tell a file's edit from an older
  // copy of the note (a backup, a clone), so a file is never applied to its
  // note: it is matched by id, and kept as a note of its own if it differs.
  it("keeps a file older than its note as a note of its own when the folder's index is lost or cut off", async () => {
    for (const [name, damage] of [["deleted", (fs) => fs.files.delete("/v/.aquamarine/index.json")], ["cut off", (fs) => fs.files.set("/v/.aquamarine/index.json", fs.files.get("/v/.aquamarine/index.json").slice(0, 40))]]) {
      const { server, store, fs, vault: first } = await setup();
      await first.run();
      // Changed on another device since the folder was copied.
      await store.updatePage("p1", { body: "# Plan\nFly on Monday\n" });
      await store.flush();
      damage(fs);
      // Names a note this workspace does not have.
      fs.files.set("/v/Stray.md", "---\naquamarine-id: elsewhere\n---\nFrom another workspace\n");
      // The next start reads the index again.
      const vault = new Vault(store, fs);
      await vault.run();
      await store.flush();
      expect(vault.error, name).toBeNull();
      expect(server.state.pages.map((p) => p.title).sort(), name).toEqual(["A/B test?", "Packing", "Reading", "Stray", "Trip", "Trip (from folder)", "Work"]);
      expect(server.state.pages.find((p) => p.id === "p1").body, name).toBe("# Plan\nFly on Monday\n");
      expect(server.state.pages.find((p) => p.title === "Trip (from folder)").body, name).toBe("# Plan\n");
      expect(server.state.pages.find((p) => p.title === "Stray").body, name).toBe("From another workspace\n");
      expect(server.state.pages.find((p) => p.id === "p2").body, name).toBe("---\ntags: [list]\n---\n- socks\n");
      await vault.run();
      expect(JSON.parse(fs.files.get("/v/.aquamarine/index.json")).pages.p1.path, name).toBe("Trip.md");
      expect(fs.files.get("/v/Trip.md"), name).toContain("Fly on Monday");
    }
  });

  it("keeps an edit to a file whose note's text is not on this device yet when the folder's index is lost", async () => {
    const { server, store: first, fs, vault: firstVault } = await setup();
    await firstVault.run();
    fs.files.delete("/v/.aquamarine/index.json");
    fs.files.set("/v/Trip/Packing.md", fs.files.get("/v/Trip/Packing.md") + "- hat\n");
    first.stop();
    // A new start: the note list comes without bodies.
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", "vault_path:a1": "/v" }), { fetch: server.fetch });
    await store.refresh();
    expect(store.pages.get("p2").body).toBeUndefined();
    const vault = new Vault(store, fs);
    await vault.run();
    // Once the bodies are fetched, the run goes again to compare the file.
    await vi.waitFor(() => expect([...store.pages.values()].map((p) => p.title)).toContain("Packing (from folder)"));
    await store.flush();
    expect(vault.error).toBeNull();
    expect(server.state.pages.find((p) => p.id === "p2").body).toBe("---\ntags: [list]\n---\n- socks\n");
    expect(server.state.pages.find((p) => p.title === "Packing (from folder)")?.body).toBe("---\ntags: [list]\n---\n- socks\n- hat\n");
  });

  it("takes a file whose only difference is the front matter the app wrote as its note's file when the folder's index is lost", async () => {
    const { server, store, fs, vault: first } = await setup();
    await first.run();
    fs.files.delete("/v/.aquamarine/index.json");
    fs.files.set("/v/Trip.md", "---\naquamarine-id: p1\ntags:\n  - travel\nupdated: 2026-10-01\n---\n# Plan\r\n\r\n");
    const patches = () => server.state.requests.filter((r) => r.method === "PATCH" && r.path === "/pages/p1");
    const vault = new Vault(store, fs);
    await vault.run();
    await store.flush();
    expect(patches()).toEqual([]);
    expect(server.state.pages.map((p) => p.title)).not.toContain("Trip (from folder)");
    expect(fs.files.get("/v/Trip.md")).toBe("---\naquamarine-id: p1\ntags:\n  - travel\nupdated: 2026-11-01\n---\n# Plan\n");
  });

  it("changes nothing, and asks, when more than five files differ from their notes after the folder's index is lost", async () => {
    const { server, store, fs, vault: first } = await setup();
    for (let i = 1; i <= 6; i++) server.state.pages.push({ id: `n${i}`, title: `Day ${i}`, body: `Day ${i} notes\n`, updated_at: "2026-11-02T10:00:00Z" });
    await store.refresh();
    await first.run();
    fs.files.delete("/v/.aquamarine/index.json");
    const stale = new Map();
    for (let i = 1; i <= 6; i++) {
      const text = fs.files.get(`/v/Day ${i}.md`).replace(`Day ${i} notes`, `Day ${i} notes from a backup`);
      fs.files.set(`/v/Day ${i}.md`, text);
      stale.set(`/v/Day ${i}.md`, text);
    }
    const titles = () => server.state.pages.map((p) => p.title).filter((t) => t.endsWith("(from folder)"));
    const vault = new Vault(store, fs);
    await vault.run();
    await vault.run();
    await store.flush();
    expect(titles()).toEqual([]);
    for (const [path, text] of stale) expect(fs.files.get(path)).toBe(text);
    expect(server.state.pages.find((p) => p.id === "n1").body).toBe("Day 1 notes\n");
    expect(vault.notices.map((n) => n.text)).toEqual(["6 files differ from your notes."]);

    await vault.act("differing");
    await vi.waitFor(() => expect([...store.pages.values()].filter((p) => p.title.endsWith("(from folder)"))).toHaveLength(6));
    await store.flush();
    expect(titles().sort()).toEqual([1, 2, 3, 4, 5, 6].map((i) => `Day ${i} (from folder)`));
    expect(server.state.pages.find((p) => p.title === "Day 1 (from folder)").body).toBe("Day 1 notes from a backup\n");
    await vault.run();
    expect(fs.files.get("/v/Day 1.md")).toContain("Day 1 notes\n");
  });

  // Files with no id line, as another app or a person makes them.
  function dropFiles(fs, count) {
    const dropped = new Map();
    for (let i = 1; i <= count; i++) dropped.set(`/v/${i % 2 ? "Inbox/" : ""}Idea ${i}.md`, `Idea ${i} text\n`);
    for (const [path, text] of dropped) fs.files.set(path, text);
    return dropped;
  }
  const ideas = (pages) => [...pages].filter((p) => /^Idea \d+$/.test(p.title));

  it("makes no note from more than five new files in the folder until asked, and then makes each once", async () => {
    const { server, store, fs, vault } = await setup();
    await vault.run();
    const dropped = dropFiles(fs, 6);
    await vault.run();
    await vault.run();
    await store.flush();
    expect(ideas(server.state.pages)).toEqual([]);
    expect([...store.pages.values()].map((p) => p.title)).not.toContain("Inbox");
    for (const [path, text] of dropped) expect(fs.files.get(path)).toBe(text);
    expect(vault.notices.map((n) => [n.text, NOTICE_ACTIONS[n.kind]])).toEqual([["6 files in the folder aren't notes yet.", "Import as notes"]]);

    await vault.act("new");
    await store.flush();
    await vault.run();
    await store.flush();
    expect(ideas(server.state.pages).map((p) => p.title).sort()).toEqual([1, 2, 3, 4, 5, 6].map((i) => `Idea ${i}`).sort());
    expect(vault.notices).toEqual([]);
    await expectCleanRun({ server, store, fs, vault });
    expect(ideas(server.state.pages)).toHaveLength(6);
  });

  it("makes notes from five new files in the folder without asking", async () => {
    const { server, store, fs, vault } = await setup();
    await vault.run();
    dropFiles(fs, 5);
    await vault.run();
    await store.flush();
    expect(ideas(server.state.pages)).toHaveLength(5);
    expect(vault.notices).toEqual([]);
    await expectCleanRun({ server, store, fs, vault });
  });

  it("matches the files of known notes in a folder with no index and makes no note from twenty other files until asked", async () => {
    const { server, store, fs, vault } = await setup();
    const known = {
      "/v/Trip.md": "---\naquamarine-id: p1\n---\n# Plan\n",
      "/v/Trip/Packing.md": "---\naquamarine-id: p2\ntags: [list]\n---\n- socks\n",
      "/v/A-B test-.md": "---\naquamarine-id: p3\n---\n"
    };
    for (const [path, text] of Object.entries(known)) fs.files.set(path, text);
    const dropped = dropFiles(fs, 20);
    await vault.run();
    await vault.run();
    await store.flush();
    const index = JSON.parse(fs.files.get("/v/.aquamarine/index.json"));
    expect(Object.fromEntries(["p1", "p2", "p3"].map((id) => [id, index.pages[id]?.path]))).toEqual({ p1: "Trip.md", p2: "Trip/Packing.md", p3: "A-B test-.md" });
    expect(ideas(server.state.pages)).toEqual([]);
    for (const [path, text] of dropped) expect(fs.files.get(path)).toBe(text);
    expect(vault.notices.map((n) => n.text)).toEqual(["20 files in the folder aren't notes yet."]);
    await vault.act("new");
    await vi.waitFor(() => expect(ideas(store.pages.values())).toHaveLength(20));
    await store.flush();
    expect(ideas(server.state.pages)).toHaveLength(20);
    await vi.waitFor(() => expect(vault.busy).toBe(false));
    await expectCleanRun({ server, store, fs, vault });
  });

  it("does not list again a dismissed notice about the same new files, and lists it once the files change", async () => {
    const { store, fs, vault } = await setup();
    await vault.run();
    dropFiles(fs, 6);
    await vault.run();
    await vault.dismiss("new");
    await vault.run();
    expect(vault.notices).toEqual([]);
    fs.files.set("/v/Idea 7.md", "Idea 7 text\n");
    await vault.run();
    expect(vault.notices.map((n) => n.text)).toEqual(["7 files in the folder aren't notes yet."]);
    expect(ideas(store.pages.values())).toEqual([]);
  });

  it("imports nothing and keeps each folder's index to its own files when another folder is chosen during a run, after Import was pressed", async () => {
    const { server, store, fs, vault: first } = await setup();
    for (let i = 1; i <= 6; i++) server.state.pages.push({ id: `n${i}`, title: `Day ${i}`, body: `Day ${i} notes\n`, updated_at: "2026-11-02T10:00:00Z" });
    await store.refresh();
    await first.run();
    fs.files.delete("/v/.aquamarine/index.json");
    for (let i = 1; i <= 6; i++) fs.files.set(`/v/Day ${i}.md`, fs.files.get(`/v/Day ${i}.md`).replace(`Day ${i} notes`, `Day ${i} from a backup`));
    const vault = new Vault(store, fs);
    await vault.run();
    fs.files.set("/w/Other.md", "Mine\n");
    const readText = fs.readText;
    let release;
    const held = new Promise((r) => { release = r; });
    fs.readText = async (p) => { await held; return readText(p); };
    const running = vault.run();
    const acting = vault.act("differing");
    const opening = vault.open("/w");
    fs.readText = readText;
    release();
    await Promise.all([running, acting, opening]);
    // The run `open` asked for waits for the one going.
    await vi.waitFor(() => expect(vault.busy || !fs.files.has("/w/.aquamarine/index.json")).toBe(false));
    await store.flush();
    expect(server.state.pages.filter((p) => p.title.endsWith("(from folder)"))).toEqual([]);
    for (const root of ["/v", "/w"]) {
      const paths = Object.values(JSON.parse(fs.files.get(`${root}/.aquamarine/index.json`)).pages).map((e) => e.path);
      for (const path of paths) expect(fs.files.has(`${root}/${path}`), `${root}/${path}`).toBe(true);
    }
    await expectCleanRun({ server, store, fs, vault, root: "/w" });
    expect(fs.files.get("/w/Other.md")).toContain("Mine\n");
  });

  it("archives nothing and imports nothing twice from a run started while the last folder is let go", async () => {
    const { server, store, fs, vault } = await setup();
    await vault.run();
    fs.files.set("/w/Other.md", "Mine\n");
    fs.forgetFolder = async (p) => { if (p === "/v") await vault.run(); };
    await vault.open("/w");
    await expectCleanRun({ server, store, fs, vault, root: "/w" });
    expect(server.state.requests.filter((r) => /\/archive$/.test(r.path))).toEqual([]);
    expect(server.state.pages.filter((p) => p.title === "Other")).toHaveLength(1);
  });

  it("archives nothing and imports nothing twice when another folder is chosen while a run reads the last folder's index", async () => {
    const { server, store, fs, vault: first } = await setup();
    await first.run();
    fs.files.set("/w/Other.md", "Mine\n");
    const vault = new Vault(store, fs);
    const readText = fs.readText;
    let opening;
    fs.readText = async (p) => {
      if (p === "/v/.aquamarine/index.json" && !opening) await (opening = vault.open("/w"));
      return readText(p);
    };
    await vault.run();
    fs.readText = readText;
    await vi.waitFor(() => expect(vault.busy).toBe(false));
    await expectCleanRun({ server, store, fs, vault, root: "/w" });
    expect(server.state.requests.filter((r) => /\/archive$/.test(r.path))).toEqual([]);
    expect(server.state.pages.filter((p) => p.title === "Other")).toHaveLength(1);
  });

  it("leaves the notes of held files alone when those files are deleted or fall to five, and never imports them unasked", async () => {
    for (const change of ["deleted", "five left"]) {
      const { server, store, fs, vault: first } = await setup();
      for (let i = 1; i <= 7; i++) server.state.pages.push({ id: `n${i}`, title: `Day ${i}`, body: `Day ${i} notes\n`, updated_at: "2026-11-02T10:00:00Z" });
      await store.refresh();
      await first.run();
      fs.files.delete("/v/.aquamarine/index.json");
      for (let i = 1; i <= 7; i++) fs.files.set(`/v/Day ${i}.md`, fs.files.get(`/v/Day ${i}.md`).replace(`Day ${i} notes`, "From a backup"));
      const vault = new Vault(store, fs);
      await vault.run();
      expect(vault.notices.map((n) => n.text), change).toEqual(["7 files differ from your notes."]);
      const gone = change === "deleted" ? [1, 2, 3, 4, 5, 6, 7] : [1, 2];
      for (const i of gone) fs.files.delete(`/v/Day ${i}.md`);
      await vault.run();
      await vault.run();
      await store.flush();
      const days = server.state.pages.filter((p) => /^Day \d$/.test(p.title));
      expect(days.map((p) => [p.title, p.archived_at ?? null, p.body]), change).toEqual([1, 2, 3, 4, 5, 6, 7].map((i) => [`Day ${i}`, null, `Day ${i} notes\n`]));
      expect(server.state.pages.filter((p) => p.title.endsWith("(from folder)")), change).toEqual([]);
    }
  });

  it("sends an edit to a file whose index entry, from an earlier version, has no body", async () => {
    const { server, store, fs, vault: first } = await setup();
    await first.run();
    const index = JSON.parse(fs.files.get("/v/.aquamarine/index.json"));
    delete index.pages.p1.base;
    fs.files.set("/v/.aquamarine/index.json", JSON.stringify(index));
    fs.files.set("/v/Trip.md", fs.files.get("/v/Trip.md").replace("# Plan", "# Plan\nBook the hotel"));
    const vault = new Vault(store, fs);
    await vault.run();
    await store.flush();
    expect(server.state.pages.find((p) => p.id === "p1").body).toContain("Book the hotel");
    expect(server.state.pages.map((p) => p.title)).not.toContain("Trip (from folder)");
  });

  // The folder is copied by sync tools, so its index must not be a second
  // copy of every note, also not when an earlier version wrote one.
  it("keeps no note text in the folder's index", async () => {
    const { store, fs, vault: first } = await setup();
    await first.run();
    const index = JSON.parse(fs.files.get("/v/.aquamarine/index.json"));
    index.pages.p2.body = pages[1].body;
    delete index.pages.p2.base;
    fs.files.set("/v/.aquamarine/index.json", JSON.stringify(index));
    await new Vault(store, fs).run();
    const text = fs.files.get("/v/.aquamarine/index.json");
    expect(text).not.toContain("socks");
    expect(text).not.toContain("# Plan");
  });

  // After a restart the text a file was written from is gone, so an edit to
  // a note that changed elsewhere meanwhile can't be merged: neither text is lost.
  it("keeps a folder edit as a note of its own when the note changed elsewhere before a restart", async () => {
    const { server, store, fs, vault: first } = await setup();
    await first.run();
    Object.assign(server.state.pages.find((p) => p.id === "p2"), { body: "- boots\n", updated_at: "2026-11-05T10:00:00Z" });
    await store.refresh();
    fs.files.set("/v/Trip/Packing.md", "---\naquamarine-id: p2\ntags: [list]\n---\n- socks\n- hat\n");
    const vault = new Vault(store, fs);
    await vault.run();
    await store.flush();
    expect(server.state.pages.find((p) => p.id === "p2").body).toBe("- boots\n");
    expect(server.state.pages.find((p) => p.title === "Packing (from folder)")?.body).toContain("- hat\n");
    expect(fs.files.get("/v/Trip/Packing.md")).toContain("- boots\n");
  });

  it("makes no copy of a folder edit after a restart while its note is locked on this device", async () => {
    const { server, store, fs, vault: first } = await setup();
    await first.run();
    // As a sealed note restored from the snapshot before its keys load.
    store.pages.set("p2", { ...store.pages.get("p2"), title: "Packing", body: undefined, locked: true });
    fs.files.set("/v/Trip/Packing.md", "---\naquamarine-id: p2\ntags: [list]\n---\n- socks\n- hat\n");
    await new Vault(store, fs).run();
    await store.flush();
    expect(server.state.pages.map((p) => p.title)).not.toContain("Packing (from folder)");
    expect(server.state.pages.find((p) => p.id === "p2").body).toBe(pages[1].body);
  });

  it("makes one copy of a differing file when the run that made it stopped before the folder's index was written", async () => {
    const { server, store, fs, vault: first } = await setup();
    await first.run();
    fs.files.delete("/v/.aquamarine/index.json");
    fs.files.set("/v/Trip.md", fs.files.get("/v/Trip.md").replace("# Plan", "# Plan\nOld line"));
    // The app closes once the copy is queued, before anything else is written.
    const writeText = fs.writeText;
    fs.writeText = async (path, text) => {
      if ([...store.pages.values()].some((p) => p.title.endsWith("(from folder)"))) throw new Error("The app was closed.");
      return writeText(path, text);
    };
    await new Vault(store, fs).run();
    fs.writeText = writeText;
    expect(fs.files.get("/v/Trip.md")).toContain("Old line");
    expect([...store.pages.values()].filter((p) => p.title === "Trip (from folder)")).toHaveLength(1);
    await new Vault(store, fs).run();
    await store.flush();
    expect(server.state.pages.filter((p) => p.title === "Trip (from folder)")).toHaveLength(1);
  });

  it("keeps a file whose note was deleted elsewhere as a new note when the folder's index is lost", async () => {
    const { server, store, fs, vault: first } = await setup();
    await first.run();
    fs.files.delete("/v/.aquamarine/index.json");
    fs.files.set("/v/Trip.md", fs.files.get("/v/Trip.md").replace("# Plan", "# Plan\nBook the hotel"));
    server.state.pages = server.state.pages.filter((p) => p.id !== "p1");
    await store.refresh();
    const vault = new Vault(store, fs);
    await vault.run();
    await vault.run();
    await store.flush();
    expect(server.state.pages.filter((p) => p.body.includes("Book the hotel")).length).toBe(1);
  });

  it("leaves the file of an archived note alone when the folder's index is lost, and says so once", async () => {
    const { server, store, fs, vault: first } = await setup();
    await first.run();
    fs.files.delete("/v/.aquamarine/index.json");
    const text = fs.files.get("/v/Trip.md").replace("# Plan", "# Plan\nBook the hotel");
    fs.files.set("/v/Trip.md", text);
    server.state.pages.find((p) => p.id === "p1").archived_at = "2026-11-03T10:00:00Z";
    await store.refresh();
    const vault = new Vault(store, fs);
    await vault.run();
    await vault.run();
    await store.flush();
    expect(fs.files.get("/v/Trip.md")).toBe(text);
    expect(server.state.pages.filter((p) => p.body.includes("Book the hotel"))).toEqual([]);
    expect(vault.notices.map((n) => n.text)).toEqual(["1 file belongs to an archived note and was left alone."]);
    expect(server.state.pages.find((p) => p.id === "p1").archived_at).not.toBeNull();
    // Not said again after it was dismissed and the app restarted.
    await vault.dismiss("archived");
    const again = new Vault(store, fs);
    await again.run();
    expect(again.notices).toEqual([]);
  });

  it("makes a file with an `id` line an earlier version wrote for a note that is gone a new note without that line", async () => {
    const { server, store, fs, vault } = await setup();
    await vault.run();
    fs.files.set("/v/Old day.md", "---\nid: 3f2a9c1e-7b4d-4e8f-9a6b-1c2d3e4f5a6b\ntags: [daily]\n---\nOld notes\n");
    await vault.run();
    await store.flush();
    expect(server.state.pages.find((p) => p.title === "Old day")?.body).toBe("---\ntags: [daily]\n---\nOld notes\n");
  });

  it("matches files whose id line an earlier version wrote as `id` to their notes when the folder's index is lost", async () => {
    const { server, store, fs, vault: first } = await setup();
    for (let i = 1; i <= 6; i++) server.state.pages.push({ id: `n${i}`, title: `Day ${i}`, body: `Day ${i} notes\n`, updated_at: "2026-11-02T10:00:00Z" });
    await store.refresh();
    await first.run();
    fs.files.delete("/v/.aquamarine/index.json");
    const notes = [...fs.files.keys()].filter((p) => p.endsWith(".md") && !p.startsWith("/v/Tasks/"));
    for (const path of notes) fs.files.set(path, fs.files.get(path).replace(/^aquamarine-id:/m, "id:"));
    const titles = () => server.state.pages.map((p) => p.title).sort();
    const before = titles();
    const vault = new Vault(store, fs);
    await vault.run();
    await vault.run();
    await store.flush();
    expect(titles()).toEqual(before);
    expect(server.state.requests.filter((r) => r.method === "PATCH" && r.path.startsWith("/pages/"))).toEqual([]);
    expect(document.getElementById("note")?.textContent ?? "").not.toContain("differ from your notes");
    for (const path of notes) {
      expect(fs.files.get(path), path).toMatch(/^---\naquamarine-id: \S+\n/);
      expect(fs.files.get(path), path).not.toMatch(/^id:/m);
    }
  });

  it("reads nothing back from a folder with no index before the workspace's first sync, and writes no note over it", async () => {
    const { server, store: first, fs, vault: firstVault } = await setup();
    await firstVault.run();
    await first.saveNow();
    first.stop();
    // Made on another device and synced into the folder by another tool.
    server.state.pages.push({ id: "p9", title: "New", body: "From the other device\n", updated_at: "2026-11-05T10:00:00Z" });
    fs.files.set("/v/New.md", "---\naquamarine-id: p9\n---\nFrom the other device\n");
    fs.files.delete("/v/.aquamarine/index.json");
    const folder = new Map(fs.files);
    // A restart offline: the store holds this device's copy, without p9.
    server.state.down = true;
    const store = Store.load(first.storage, { fetch: server.fetch });
    const vault = new Vault(store, fs);
    await vault.run();
    expect([...store.pages.values()].filter((p) => p.title === "New")).toEqual([]);
    expect(new Map([...fs.files].filter(([p]) => p.endsWith(".md")))).toEqual(new Map([...folder].filter(([p]) => p.endsWith(".md"))));

    server.state.down = false;
    await store.refresh();
    await vault.run();
    await vault.run();
    await store.flush();
    expect(server.state.pages.filter((p) => p.title === "New").map((p) => p.id)).toEqual(["p9"]);
    expect(server.state.pages.map((p) => p.title)).not.toContain("New (from folder)");
    store.stop();
  });

  it.each([["aquamarine-id", "p9"], ["id an earlier version wrote", "3f2a9c1e-7b4d-4e8f-9a6b-1c2d3e4f5a6b"]])("makes no note before the workspace's first sync from a file whose %s names a note this device has not loaded yet", async (line, p9) => {
    const { server, store: first, fs, vault: firstVault } = await setup();
    await firstVault.run();
    await first.saveNow();
    first.stop();
    server.state.pages.push({ id: p9, title: "New", body: "From the other device\n", updated_at: "2026-11-05T10:00:00Z" });
    fs.files.set("/v/New.md", `---\n${line === "aquamarine-id" ? "aquamarine-id" : "id"}: ${p9}\n---\nFrom the other device\n`);
    // A restart offline with the index in place.
    server.state.down = true;
    const store = Store.load(first.storage, { fetch: server.fetch });
    const vault = new Vault(store, fs);
    await vault.run();
    expect([...store.pages.values()].filter((p) => p.title === "New")).toEqual([]);
    server.state.down = false;
    await store.refresh();
    await vault.run();
    await store.flush();
    expect(server.state.pages.filter((p) => p.title === "New").map((p) => p.id)).toEqual([p9]);
    store.stop();
  });

  it("never writes a note over a file the folder's index does not track", async () => {
    const { store, fs, vault } = await setup();
    fs.watch = () => () => {};
    vault.watch();
    await vault.run();
    // Made in another editor; the watcher has not reported it yet.
    fs.files.set("/v/Ideas.md", "Mine\n");
    store.createPage("Ideas", "From the app\n");
    await vault.run();
    expect(fs.files.get("/v/Ideas.md")).toBe("Mine\n");
    expect(fs.files.get("/v/Ideas (2).md")).toContain("From the app\n");
  });

  it("never writes a new note over the file of a renamed note whose text can't be fetched", async () => {
    const { server, store, fs, vault } = await setup();
    server.state.pages.push({ id: "x1", title: "Meeting", body: "Agenda\n", updated_at: "2026-11-02T10:00:00Z" });
    await store.refresh();
    await vault.run();
    const before = fs.files.get("/v/Meeting.md");
    // On the web: the note is renamed and a new one takes its old title.
    Object.assign(server.state.pages.find((p) => p.id === "x1"), { title: "Meeting 1", updated_at: "2026-11-05T10:00:00Z" });
    server.state.pages.push({ id: "y1", title: "Meeting", body: "Minutes\n", updated_at: "2026-11-05T10:00:00Z" });
    await store.refresh();
    expect([store.pages.get("x1").body ?? null, store.pages.get("y1").body ?? null]).toEqual([null, null]);
    const page = store.api.page.bind(store.api);
    store.api.page = async (id) => { if (id === "x1") throw new TypeError("fetch failed"); return page(id); };
    for (let i = 0; i < 3; i++) {
      await vault.run();
      await store.flush();
    }
    expect(fs.files.get("/v/Meeting.md")).toBe(before);
    expect(fs.files.get("/v/Meeting (2).md")).toContain("Minutes\n");
    expect(server.state.pages.find((p) => p.id === "x1").body).toBe("Agenda\n");
    store.api.page = page;
    await expectCleanRun({ server, store, fs, vault });
    expect(server.state.pages.find((p) => p.id === "x1").body).toBe("Agenda\n");
  });

  it("never writes a new note over the file of a note that is gone while that file is held", async () => {
    const { server, store, fs, vault } = await setup();
    for (let i = 1; i <= 6; i++) server.state.pages.push({ id: `n${i}`, title: `Day ${i}`, body: `Day ${i} notes\n`, updated_at: "2026-11-02T10:00:00Z" });
    await store.refresh();
    await vault.run();
    const before = fs.files.get("/v/Day 1.md");
    server.state.pages = server.state.pages.filter((p) => !p.id.startsWith("n"));
    server.state.pages.push({ id: "y1", title: "Day 1", body: "New day\n", updated_at: "2026-11-05T10:00:00Z" });
    await store.refresh();
    for (let i = 0; i < 3; i++) {
      await vault.run();
      await store.flush();
    }
    expect(fs.files.get("/v/Day 1.md")).toBe(before);
    expect(fs.files.get("/v/Day 1 (2).md")).toContain("New day\n");
    expect(vault.notices.map((n) => n.text)).toEqual(["6 files belong to notes that are gone."]);
    await expectCleanRun({ server, store, fs, vault });
    expect(server.state.pages.find((p) => p.id === "y1").body).toBe("New day\n");
  });

  it("removes the file of a page that is gone", async () => {
    const { store, fs, vault } = await setup();
    await vault.run();
    store.pages.delete("p3");
    await vault.run();
    expect(fs.files.has("/v/A-B test-.md")).toBe(false);
  });

  it("keeps an edit made in the file of a note that is gone as a new note", async () => {
    const { server, store, fs, vault } = await setup();
    await vault.run();
    server.state.pages = server.state.pages.filter((p) => p.id !== "p3");
    await store.refresh();
    fs.files.set("/v/A-B test-.md", fs.files.get("/v/A-B test-.md") + "Results are in\n");
    await vault.run();
    await store.flush();
    await vault.run();
    expect(fs.files.get("/v/A-B test-.md")).toContain("Results are in\n");
    const made = server.state.pages.find((p) => p.title === "A-B test-");
    expect(made?.body).toContain("Results are in\n");
    expect(JSON.parse(fs.files.get("/v/.aquamarine/index.json")).pages[made.id].path).toBe("A-B test-.md");
  });

  it("writes no task list at an offline start from a copy with no tasks, and writes a task added offline once synced", async () => {
    const { server, store: first, fs, vault: firstVault } = await setup();
    await firstVault.run();
    // Saved after a workspace switch, before the refresh brought the tasks.
    first.tasks.clear();
    await first.snapshot();
    first.stop();
    const lists = () => [...fs.files].filter(([p]) => p.startsWith("/v/Tasks/") || p === "/v/.aquamarine/tasks.json");
    const before = lists();
    server.state.down = true;
    const store = new Store(first.storage, { fetch: server.fetch });
    store.restore();
    const vault = new Vault(store, fs);
    await store.createTask({ title: "Water plants" });
    await vault.run();
    expect(lists()).toEqual(before);
    server.state.down = false;
    await store.refresh();
    await expectCleanRun({ server, store, fs, vault });
    expect([...store.tasks.values()].filter((t) => t.title === "Water plants")).toHaveLength(1);
    expect(fs.files.get("/v/Tasks/Unscheduled.md")).toContain("Water plants");
    store.stop();
  });

  it("reads back the file of a note made from the folder and lost before it was sent", async () => {
    const { server, store: first, fs, vault: firstVault } = await setup();
    await firstVault.run();
    server.state.down = true;
    fs.files.set("/v/Lists.md", "Socks\n");
    await firstVault.run();
    first.stop();
    // The next start has neither the note nor its queued create.
    server.state.down = false;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", "vault_path:a1": "/v" }), { fetch: server.fetch });
    await store.refresh();
    const vault = new Vault(store, fs);
    await vault.run();
    await store.flush();
    await vault.run();
    expect(fs.files.get("/v/Lists.md")).toContain("Socks\n");
    expect(server.state.pages.find((p) => p.title === "Lists")?.body).toBe("Socks\n");
  });

  it("finds the note of a file made in the folder when the next start no longer knows the id the server gave it", async () => {
    const { server, store: first, fs, vault: firstVault } = await setup();
    await firstVault.run();
    server.state.down = true;
    fs.files.set("/v/Lists.md", "Socks\n");
    await firstVault.run();
    server.state.down = false;
    await first.flush();
    // The index still names the note by the id it had on this device.
    const local = Object.keys(JSON.parse(fs.files.get("/v/.aquamarine/index.json")).pages).find((id) => !server.state.pages.some((p) => p.id === id));
    expect(local).toBeDefined();
    first.stop();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", "vault_path:a1": "/v" }), { fetch: server.fetch });
    await store.refresh();
    const vault = new Vault(store, fs);
    await vault.run();
    await store.flush();
    await vault.run();
    await store.flush();
    const lists = server.state.pages.filter((p) => p.title === "Lists");
    expect(lists).toHaveLength(1);
    expect(fs.files.get("/v/Lists.md")).toBe(`---\naquamarine-id: ${lists[0].id}\n---\nSocks\n`);
    store.stop();
  });

  it("removes the file of a note made on this device and discarded, and reads it back once as a new note only when it was edited", async () => {
    for (const edited of [false, true]) {
      const { server, store: first, fs, vault: firstVault } = await setup();
      await firstVault.run();
      first.stop();
      // The server refuses the note, which stays as a draft until discarded.
      const fetch = async (url, init = {}) => {
        const body = init.body ? JSON.parse(init.body) : null;
        if (init.method === "POST" && new URL(url).pathname.endsWith("/pages") && body?.body === "Dinner with Bob\n") {
          return new Response(JSON.stringify({ error: "Title is not allowed" }), { status: 422 });
        }
        return server.fetch(url, init);
      };
      const store = new Store(first.storage, { fetch });
      await store.refresh();
      const vault = new Vault(store, fs);
      const page = store.createPage("Plans", "Dinner with Bob\n");
      await store.flush();
      await vault.run();
      expect(fs.files.get("/v/Plans.md")).toContain("Dinner with Bob");
      store.discardDraft(page.id);
      if (edited) fs.files.set("/v/Plans.md", fs.files.get("/v/Plans.md") + "And Ann\n");
      await vault.run();
      await store.flush();
      await vault.run();
      await vault.run();
      await store.flush();
      const label = edited ? "edited" : "unedited";
      const plans = server.state.pages.filter((p) => p.title === "Plans");
      expect(plans.length, label).toBe(edited ? 1 : 0);
      if (edited) expect(plans[0].body).toContain("Dinner with Bob\nAnd Ann\n");
      expect(fs.files.has("/v/Plans.md"), label).toBe(edited);
    }
  });

  it("sends nothing for a note file saved again with other line endings", async () => {
    const { server, store, fs, vault } = await setup();
    await vault.run();
    fs.files.set("/v/Trip.md", fs.files.get("/v/Trip.md").replace(/\n/g, "\r\n") + "\r\n");
    await vault.run();
    await store.flush();
    expect(server.state.requests.filter((r) => r.method === "PATCH" && r.path === "/pages/p1")).toEqual([]);
  });

  it("reads the file of a deleted note back only when its text changed, not its line endings", async () => {
    const { server, store, fs, vault } = await setup();
    await vault.run();
    server.state.pages = server.state.pages.filter((p) => p.id !== "p1");
    await store.refresh();
    fs.files.set("/v/Trip.md", fs.files.get("/v/Trip.md").replace(/\n/g, "\r\n").replace(/\r\n$/, ""));
    await vault.run();
    await store.flush();
    expect(server.state.pages.map((p) => p.title)).not.toContain("Trip");
  });

  it("removes a copy left by a note write cut short", async () => {
    const { fs, vault } = await setup();
    await vault.run();
    fs.files.set("/v/Trip.md.aquamarine-tmp", "# Pl");
    await vault.run();
    expect(fs.files.has("/v/Trip.md.aquamarine-tmp")).toBe(false);
  });

  // Android has no atomic replace: the note's file is deleted before the copy
  // is renamed over it, so a crash between the two leaves only the copy.
  it("puts back a copy whose note file is gone instead of archiving the note", async () => {
    const { store, fs, vault } = await setup();
    await vault.run();
    fs.files.delete("/v/Trip.md");
    fs.files.set("/v/Trip.md.aquamarine-tmp", "# Plan\nDay one: the coast\n");
    await vault.run();
    expect(fs.files.has("/v/Trip.md.aquamarine-tmp")).toBe(false);
    expect(fs.files.get("/v/Trip.md")).toContain("Day one: the coast");
    expect(store.pages.get("p1").archived_at).toBeFalsy();
  });

  // The read drops an index entry whose file is not in the folder before
  // anything is written or removed by its path.
  it("leaves alone a file outside the folder that the index names", async () => {
    const { store, fs, vault } = await setup();
    await vault.run();
    const index = JSON.parse(fs.files.get("/v/.aquamarine/index.json"));
    index.pages.p3.path = "../secret.md";
    fs.files.set("/v/.aquamarine/index.json", JSON.stringify(index));
    fs.files.set("/v/../secret.md", "not a note\n");
    await new Vault(store, fs).run();
    expect(fs.files.get("/v/../secret.md")).toBe("not a note\n");
    expect(JSON.parse(fs.files.get("/v/.aquamarine/index.json")).pages.p3.path).toBe("A-B test-.md");
  });

  it("adopts a folder that already has notes without overwriting or moving them", async () => {
    const { store, fs, vault } = await setup();
    const before = {
      "/v/Trip.md": "My own trip notes\n",
      "/v/Notes/Ideas.md": "- a\n",
      "/v/Tasks/Unscheduled.md": "# Inbox\n- [ ] Water plants #home 📅 2026-11-09\n- [x] Old thing ✅ 2026-10-01\n",
      "/v/Old.md": "from another app\n"
    };
    for (const [path, text] of Object.entries(before)) fs.files.set(path, text);
    // An index another workspace wrote: its pages are not this one's.
    fs.files.set("/v/.aquamarine/index.json", JSON.stringify({ account: "other", pages: { gone: { path: "Old.md", hash: "x" } } }));
    await vault.run();
    expect(vault.error).toBeNull();

    // An adopted note gets only the id line added.
    for (const path of ["/v/Trip.md", "/v/Notes/Ideas.md", "/v/Old.md"]) expect(fs.files.get(path)).toMatch(new RegExp(`^---\\naquamarine-id: \\S+\\n---\\n${before[path]}$`));
    expect(fs.files.get("/v/Trip (2).md")).toBe("---\naquamarine-id: p1\ntags:\n  - travel\nupdated: 2026-11-01\n---\n# Plan\n");
    const titles = [...store.pages.values()].map((p) => p.title);
    expect(titles.filter((t) => t === "Trip")).toHaveLength(2);
    expect(titles).toEqual(expect.arrayContaining(["Ideas", "Old"]));

    // A task list under the app's own name adds no task: its lines are kept
    // as a note, and the list is written from the tasks.
    expect(fs.files.get("/v/.aquamarine/adopted/Tasks/Unscheduled.md")).toBe(before["/v/Tasks/Unscheduled.md"]);
    expect([...store.tasks.values()].map((t) => t.title).sort()).toEqual(["Buy milk", "Call mum"]);
    expect(store.pages.size && [...store.pages.values()].find((p) => p.title === "Unscheduled (earlier version)")?.body).toBe(before["/v/Tasks/Unscheduled.md"]);
    expect(fs.files.get("/v/Tasks/Unscheduled.md")).toBe("# Inbox\n- [ ] Buy milk #home ⏫ 📅 2026-11-04\n");

    // A second run imports nothing twice.
    const count = store.tasks.size + store.pages.size;
    await vault.run();
    expect(store.tasks.size + store.pages.size).toBe(count);
  });

  it("lets a workspace skip its folder only where the folder is optional, until one is chosen", async () => {
    const { store, fs, vault } = await setup();
    store.accounts = [{ id: "a1", name: "Personal" }, { id: "a2", name: "Work" }];
    store.chooseWorkspace("a2");
    vault.follow();
    vault.skip();
    expect(vault.needsFolder).toBe(true);
    fs.optional = true;
    vault.skip();
    expect(vault.needsFolder).toBe(false);
    expect(vault.skipped).toBe(true);
    await vault.open("/w");
    expect(vault.skipped).toBe(false);
    expect(vault.path).toBe("/w");
  });

  it("gives each workspace its own folder", async () => {
    const { store, fs, vault } = await setup();
    store.accounts = [{ id: "a1", name: "Personal" }, { id: "a2", name: "Work" }];
    expect(vault.path).toBe("/v");
    store.chooseWorkspace("a2");
    vault.follow();
    expect(vault.path).toBeNull();
    expect(vault.needsFolder).toBe(true);
    for (const same of ["/v/", "/v\\"]) await expect(vault.open(same), same).rejects.toThrow("belongs to Personal");
    for (const nested of ["/v/Work", "/"]) await expect(vault.open(nested), nested).rejects.toThrow("inside the folder of Personal, or holds it");
    // As the desktop app's scope does, a folder's .aquamarine opens only
    // once the folder is kept.
    const kept = new Set();
    const readText = fs.readText;
    Object.assign(fs, {
      keepFolder: async (p) => { kept.add(p); },
      forgetFolder: async (p) => { kept.delete(p); },
      readText: async (p) => {
        const meta = p.indexOf("/.aquamarine/");
        if (meta >= 0 && !kept.has(p.slice(0, meta))) throw new Error("forbidden path");
        return readText(p);
      }
    });
    // Synced from another device, where Personal wrote it.
    fs.files.set("/synced/.aquamarine/index.json", JSON.stringify({ pages: {}, account: "a1" }));
    await expect(vault.open("/synced")).rejects.toThrow("belongs to Personal");
    expect(vault.path).toBeNull();
    expect(kept.has("/synced")).toBe(false);
    await vault.open("/v2");
    expect(vault.path).toBe("/v2");
    // Written by a workspace this person no longer has.
    fs.files.set("/old/.aquamarine/index.json", JSON.stringify({ pages: {}, account: "a9" }));
    await vault.open("/old");
    expect(vault.path).toBe("/old");
    store.stop();
  });

  it("keeps a note made in the folder while offline under the id the server gives it", async () => {
    const { store, fs, vault, server } = await setup();
    await vault.run();
    server.state.down = true;
    fs.files.set("/v/Lists.md", "Socks\n");
    await vault.run();
    expect(store.pending).toBe(1);
    expect(fs.files.get("/v/Lists.md")).toContain("Socks\n");
    server.state.down = false;
    await store.flush();
    await vault.run();
    const id = server.state.pages.find((p) => p.title === "Lists").id;
    expect(JSON.parse(fs.files.get("/v/.aquamarine/index.json")).pages[id].path).toBe("Lists.md");
    expect(fs.files.get("/v/Lists.md")).toContain("Socks\n");
  });
});
