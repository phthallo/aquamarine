import { describe, it, expect, onTestFinished, vi } from "vitest";
import { File as NodeFile } from "node:buffer";
import { strToU8, zipSync } from "fflate";
import { applyPlan, previewFiles, toChangeSet, undoApplied } from "../src/importers";
import { Store } from "../src/store";
import type { Attachment } from "../src/attachments";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { emptyPreview, type ImportPreview } from "../src/importers/types";
import { plannedViews } from "../src/importers/blueprint_views";
import { validateManifest } from "../src/extensions/manifest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Synthetic exports in each app's shape, messy on purpose: duplicate titles,
// missing dates, nested pages, nested zips, other encodings.

const ID1 = "0123456789abcdef0123456789abcdef";
const ID2 = "fedcba9876543210fedcba9876543210";
const ID3 = "00112233445566778899aabbccddeeff";
const ID4 = "ffeeddccbbaa99887766554433221100";
const ID5 = "a1a1a1a1b2b2b2b2c3c3c3c3d4d4d4d4";

type Entries = Record<string, string | Uint8Array>;
const bytes = (entries: Entries) => Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, typeof v === "string" ? strToU8(v) : v]));
// jsdom's File has no arrayBuffer().
const zip = (entries: Entries, name = "export.zip") => new NodeFile([new Uint8Array(zipSync(bytes(entries)))], name, { type: "application/zip" }) as unknown as File;
const file = (name: string, text: string | Uint8Array) => new NodeFile([typeof text === "string" ? text : new Uint8Array(text)], name) as unknown as File;

async function read(files: File[]): Promise<ImportPreview> {
  const preview = await previewFiles(files);
  if (!preview) throw new Error("no importer read the files");
  return preview;
}
const note = (p: ImportPreview, title: string) => {
  const found = p.notes.filter((n) => n.title === title);
  expect(found, title).toHaveLength(1);
  return found[0];
};

describe("importers", () => {
  it("reads a Notion export: titles from headings, subpages in their page, links as wikilinks, database rows' properties as frontmatter", async () => {
    // Notion splits a large export into zips inside the zip.
    const part = zipSync(bytes({
      [`Plan ${ID1}.md`]: `# Plan: Q3\n\nSee [the budget](Plan%20${ID1}/Budget%20${ID2}.md) and [site](https://example.com).\n`,
      [`Plan ${ID1}/Budget ${ID2}.md`]: `# Budget\n\nBack to [Plan](../Plan%20${ID1}.md).\n\n![chart](Budget%20${ID2}/chart.png)\n`,
      [`Plan ${ID1}/Budget ${ID2}/chart.png`]: new Uint8Array([137, 80, 78, 71]),
      [`Tasks ${ID3}.csv`]: "Name,Status,Tags\nCall Bo,Done,\"home, big trip\"\n",
      [`Tasks ${ID3}/Call Bo ${ID4}.md`]: "# Call Bo\n\nStatus: Done\nTags: home, big trip\n\nAsk about the hall.\n",
      [`Untitled ${ID5}.md`]: "# Untitled\n\nFirst\n",
      [`Untitled ${ID4}.md`]: "# Untitled\n\nSecond\n"
    }));
    const p = await read([zip({ "Export-Part-1.zip": part })]);
    expect(p.source).toBe("Notion");
    expect(note(p, "Plan: Q3")).toMatchObject({ folders: [], body: "See [[Budget|the budget]] and [site](https://example.com).\n" });
    expect(note(p, "Budget")).toMatchObject({ folders: ["Plan: Q3"], body: `Back to [[Plan: Q3|Plan]].\n\n![[Plan ${ID1}/Budget ${ID2}/chart.png]]\n` });
    expect(p.attachments.map((a) => a.path)).toEqual([`Plan ${ID1}/Budget ${ID2}/chart.png`]);
    const row = note(p, "Call Bo");
    expect(row.folders).toEqual(["Tasks"]);
    expect(row.body).toBe("---\nstatus: Done\ntags: [home, big-trip]\n---\nAsk about the hall.\n");
    // Two pages titled alike both come in; the change set names the second a copy.
    expect(p.notes.filter((n) => n.title === "Untitled").map((n) => n.body)).toEqual(["First\n", "Second\n"]);
  });

  it("reads a Logseq graph: namespaces as folders, journals as daily notes, markers as checkboxes, block references as their text", async () => {
    const p = await read([zip({
      "graph/logseq/config.edn": "{}",
      "graph/pages/Work___Plans.md": "tags:: [[project]], q3\nalias:: Plans 2024\n\n- TODO call Bo\n- DONE book hall\n  id:: 6578a1b2-0000-4000-8000-000000000001\n  collapsed:: true\n- see #[[big trip]] and [[Work/Plans]]\n",
      "graph/journals/2024_01_15.md": "- met about ((6578a1b2-0000-4000-8000-000000000001))\n- ![photo](../assets/photo.png)\n",
      "graph/assets/photo.png": new Uint8Array([1, 2, 3])
    })]);
    expect(p.source).toBe("Logseq");
    const plans = note(p, "Plans");
    expect(plans.folders).toEqual(["Logseq", "Work"]);
    expect(plans.body).toBe("---\ntags: [project, q3]\naliases: [Plans 2024]\n---\n- [ ] call Bo\n- [x] book hall\n- see #big-trip and [[Plans]]\n");
    expect(note(p, "2024-01-15")).toMatchObject({ daily: true, folders: [], body: "- met about book hall\n- ![[assets/photo.png]]\n" });
    expect(p.attachments.map((a) => a.path)).toEqual(["graph/assets/photo.png"]);
  });

  it("reads Google Keep from Takeout: lists as checkboxes, labels as tags, archived notes apart, trashed ones skipped", async () => {
    const keep = (n: object) => JSON.stringify({ isTrashed: false, isArchived: false, isPinned: false, ...n });
    const p = await read([zip({
      "Takeout/Keep/Groceries.json": keep({ title: "Groceries", listContent: [{ text: "Eggs", isChecked: true }, { text: "Rice", isChecked: false }, { text: " " }], labels: [{ name: "home life" }], createdTimestampUsec: 1718000000000000, userEditedTimestampUsec: 1718000000000000 }),
      "Takeout/Keep/Untitled.json": keep({ title: "", textContent: "Gate code 4411\nleft door", userEditedTimestampUsec: 1 }),
      "Takeout/Keep/Old.json": keep({ title: "Old", textContent: "kept", isArchived: true, userEditedTimestampUsec: 1, attachments: [{ filePath: "pic.jpg", mimetype: "image/jpeg" }] }),
      "Takeout/Keep/Gone.json": keep({ title: "Gone", textContent: "x", isTrashed: true, userEditedTimestampUsec: 1 }),
      "Takeout/Keep/Groceries.html": "<html></html>",
      "Takeout/Keep/pic.jpg": new Uint8Array([255, 216])
    })]);
    expect(p.source).toBe("Google Keep");
    expect(note(p, "Groceries")).toMatchObject({ folders: ["Keep"], body: "---\ntags: [home-life]\ncreated: 2024-06-10\n---\n- [x] Eggs\n- [ ] Rice" });
    // No title: Keep shows the first line, so that becomes the title; no date is left out.
    expect(note(p, "Gate code 4411").body).toBe("left door");
    expect(note(p, "Old")).toMatchObject({ folders: ["Keep", "Archive"], body: "kept\n\n![[Takeout/Keep/pic.jpg]]" });
    expect(p.rejected).toEqual([{ path: "Takeout/Keep/Gone.json", reason: "trashed" }]);
  });

  it("reads Things JSON, as a file or a saved things:/// link: projects, tasks with steps, due dates and snoozes; canceled to-dos skipped", async () => {
    const items = [
      { type: "project", attributes: { title: "Move house", area: "Home", items: [
        { type: "heading", attributes: { title: "Before" } },
        { type: "to-do", attributes: { title: "Book van", deadline: "2026-12-20", "checklist-items": [{ type: "checklist-item", attributes: { title: "Quote", completed: true } }, { type: "checklist-item", attributes: { title: "Pay" } }] } },
        { type: "to-do", attributes: { title: "Old plan", canceled: true } }
      ] } },
      { type: "to-do", attributes: { title: "Renew passport", when: "2027-01-05", tags: ["admin"], notes: "Photo\r\nform" } },
      { type: "to-do", attributes: { title: "Pack books", list: "Move house", completed: true } },
      { type: "to-do", attributes: { title: "  " } }
    ];
    const fromFile = await read([file("things.json", JSON.stringify(items))]);
    const fromLink = await read([file("things.txt", `things:///json?data=${encodeURIComponent(JSON.stringify(items))}`)]);
    for (const p of [fromFile, fromLink]) {
      expect(p.source).toBe("Things");
      expect(p.projects.map((x) => x.name)).toEqual(["Move house"]);
      const [project] = p.projects;
      expect(p.tasks.map(({ key: _k, ...t }) => t)).toEqual([
        { title: "Book van", due_on: "2026-12-20", tags: ["Home"], project: project.key, checklist: [{ title: "Quote", done: true }, { title: "Pay", done: false }] },
        { title: "Renew passport", notes: "Photo\nform", snoozed_until: new Date("2027-01-05T00:00:00").toISOString(), tags: ["admin"], checklist: [] },
        { title: "Pack books", done: true, tags: [], project: project.key, checklist: [] }
      ]);
      expect(p.rejected.map((r) => r.reason)).toEqual(["canceled", "no-title"]);
    }
  });

  it("keeps on Undo a task edited since the import, with its project, and takes back the rest", async () => {
    const server = fakeServer({ tasks: [], projects: [] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const project = (title: string, task: string) => ({ type: "project", attributes: { title, items: [{ type: "to-do", attributes: { title: task } }] } });
    const p = await read([file("things.json", JSON.stringify([project("Move house", "Book van"), project("Garden", "Buy seeds")]))]);
    const plan = await toChangeSet(p, await store.importWorkspace());
    const undo = undoApplied(store, await applyPlan(store, plan, plan.rows.map((r) => r.id)), "Added 2 tasks");
    await store.flush();
    await store.updateTask([...store.tasks.values()].find((t) => t.title === "Book van")!.id, { due_on: "2027-01-05" });
    await undo();
    await store.flush();
    expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(["Book van"]);
    expect([...store.projects.values()].map((x) => x.name)).toEqual(["Move house"]);
    store.stop();
  });

  it("keeps on Undo the notes, projects and routines edited since, with the folders of those notes", async () => {
    const server = fakeServer({ tasks: [], projects: [], routines: [], pages: [] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const ids = Object.fromEntries(["Work", "Plans", "Home", "List", "Garden"].map((t) => [t, crypto.randomUUID()]));
    const page = (title: string, parent: string | null, kind: "page" | "folder") => ({ id: ids[title], title, body: "", kind, parent_id: parent && ids[parent] });
    await store.writePages([page("Work", null, "folder"), page("Home", null, "folder"), page("Plans", "Work", "page"), page("List", "Home", "page"), page("Garden", "Home", "page")]);
    const projects = [await store.createProject({ name: "Move house" }), await store.createProject({ name: "Paint" })];
    const routines = [await store.createRoutine({ name: "Morning", steps_attributes: [{ name: "Tea", estimated_seconds: 300 }] }), await store.createRoutine({ name: "Evening" })];
    const undo = undoApplied(store, { pages: Object.values(ids), notes: [], projects: projects.map((p) => p.id), tasks: [], routines: routines.map((r) => r.id), workflows: [], views: [], files: { added: 0, failed: 0 } }, "Added 7 records");
    await store.flush();
    await store.updatePage(ids.Plans, { body: "Ask Sam" });
    // Put back as it was, which is no edit.
    await store.updatePage(ids.List, { body: "Milk" });
    await store.flush();
    await store.updatePage(ids.List, { body: "" });
    await store.updateProject(store.serverId(projects[0].id), { name: "Move flat" });
    await store.updateRoutine(store.serverId(routines[0].id), { finish_by: "08:00" });
    await store.flush();
    expect(await undo()).toMatchObject({ kept: 3, unit: "record" });
    await store.flush();
    expect([...store.pages.values()].filter((p) => !p.archived_at).map((p) => p.title).sort()).toEqual(["Plans", "Work"]);
    expect([...store.projects.values()].map((p) => p.name)).toEqual(["Move flat"]);
    expect([...store.routines.values()].map((r) => r.name)).toEqual(["Morning"]);
    store.stop();
  });

  it.each([["online", false], ["made offline", true]])("keeps on Undo %s a task that another device gave a subtask, with its steps and project", async (_, offline) => {
    const server = fakeServer({ tasks: [], projects: [] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const project = (title: string, task: string) => ({ type: "project", attributes: { title, items: [{ type: "to-do", attributes: { title: task, "checklist-items": [{ type: "checklist-item", attributes: { title: `${task}: ask`, completed: true } }] } }] } });
    const p = await read([file("things.json", JSON.stringify([project("Move house", "Book van"), project("Garden", "Buy seeds")]))]);
    const plan = await toChangeSet(p, await store.importWorkspace());
    const undo = undoApplied(store, await applyPlan(store, plan, plan.rows.map((r) => r.id)), "Added 2 tasks");
    await store.flush();
    const van = server.state.tasks.find((t: { title: string }) => t.title === "Book van");
    const elsewhere = () => server.state.tasks.push({ id: "s1", title: "Mine", status: "inbox", parent_id: van.id });
    // The person's own task in the project, and one another device moved out since.
    const add = async (title: string) => (await store.createTask({ title, project_id: van.project_id })).id;
    const [own, out] = [await add("Pack boxes"), await add("Call mum")];
    await store.flush();
    server.state.tasks.find((t: { title: string }) => t.title === "Call mum").project_id = null;
    if (offline) server.state.down = true;
    else elsewhere();
    const { kept } = await undo();
    if (offline) {
      elsewhere();
      // The try made offline may still be ending.
      await store.flush();
      server.state.down = false;
    } else expect(kept).toBe(1);
    await store.flush();
    expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(["Book van", "Book van: ask", "Pack boxes", "Call mum", "Mine"]);
    const [house] = server.state.projects;
    expect(server.state.projects.map((x: { name: string }) => x.name)).toEqual(["Move house"]);
    expect([...store.projects.values()].map((x) => x.name)).toEqual(["Move house"]);
    expect(store.tasks.get(van.id)?.project_id).toBe(house.id);
    await store.sync();
    expect(store.tasks.get(store.serverId(own))?.project_id).toBe(house.id);
    if (offline) expect(store.tasks.get(store.serverId(out))?.project_id).toBeNull();
    store.stop();
  });

  it("reads plain Markdown: UTF-16 and byte order marks, macOS file names made NFC, and what is not text skipped", async () => {
    const utf16 = new Uint8Array([0xff, 0xfe, ...[..."Café"].flatMap((c) => [c.charCodeAt(0), 0])]);
    const p = await read([zip({
      "Notes/Cafe\u0301.md": "\uFEFFDecomposed name",
      "Notes/Wide.md": utf16,
      "Notes/Broken.md": new Uint8Array([0xc3, 0x28]),
      "Notes/ .md": "no title",
      "Notes/.obsidian/app.json": "{}",
      "Notes/img.png": new Uint8Array([1])
    })]);
    expect(p.source).toBe("Markdown");
    expect(note(p, "Café")).toMatchObject({ folders: ["Notes"], body: "Decomposed name" });
    expect(note(p, "Wide").body).toBe("Café");
    expect(p.rejected).toEqual([{ path: "Notes/ .md", reason: "no-title" }, { path: "Notes/Broken.md", reason: "not-text" }]);
    expect(p.attachments.map((a) => a.path)).toEqual(["Notes/img.png"]);
  });

  // Pictures were lost when Markdown notes were brought in.
  it("shows each note its own picture from the import, on a second import too, and leaves other links as written", async () => {
    const png = (n: number) => new Uint8Array([137, 80, 78, 71, n]);
    const asIs = "![w](https://x.test/fox.png) ![d](data:image/png;base64,AA) `![c](fox.png)` ![gone](gone.png) [other](Other.md)\n\n```\n![c](fox.png)\n```\n";
    const vault = {
      "vault/a/one.md": `![A fox](fox.png) and ![](<../pics/my cat.png> "Cat")\n${asIs}`,
      "vault/b/two.md": "[![big](./FOX.png)](https://x.test) ![x](pics/my%20cat.png) [the brief](../brief%20\\(1\\).pdf)\n| ![A fox|80](../a/fox.png) | b |",
      "vault/b/Other.md": "x",
      "vault/a/fox.png": png(1), "vault/b/fox.png": png(2), "vault/pics/my cat.png": png(3), "vault/brief (1).pdf": png(4)
    };
    const server = fakeServer({ pages: [] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    // jsdom's File has no arrayBuffer().
    vi.stubGlobal("File", NodeFile);
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const files: Attachment[] = [];
    const add = vi.spyOn(store.attachments as unknown as { store(f: { id: string; file: File; name: string }): Promise<Attachment> }, "store").mockImplementation(async ({ id, file, name }) => {
      const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      files.push({ id, name, content_type: file.type, size: file.size, sealed: false, sha256: Buffer.from(hash).toString("hex") });
      return files.at(-1)!;
    });
    vi.spyOn(store.attachments, "load").mockResolvedValue();
    const plan = async () => toChangeSet(await read([zip(vault)]), await store.importWorkspace());
    const first = await plan();
    expect(first.rejected).toEqual([{ path: "vault/a/gone.png", reason: "not-found" }]);
    await applyPlan(store, first, first.rows.map((r) => r.id));
    const body = (title: string) => [...store.pages.values()].find((p) => p.title === title)!.body;
    expect(body("one")).toBe(`![[fox.png|A fox]] and ![[my cat.png]]\n${asIs}`);
    expect(body("two")).toBe("[![[fox 1.png|big]]](https://x.test) ![[my cat.png|x]] [[brief (1).pdf|the brief]]\n| ![[fox.png\\|A fox\\|80]] | b |");
    expect(await plan()).toMatchObject({ rows: [], unchanged: 3 });
    expect(add).toHaveBeenCalledTimes(4);
    store.stop();
  });

  it("finds a picture chosen beside single notes by its name, but not one that two folders have", async () => {
    const picture = () => file("fox.png", new Uint8Array([1]));
    const p = await read([file("a.md", "![f](pictures/fox.png)"), picture()]);
    expect(note(p, "a")).toMatchObject({ links: [{ path: "fox.png" }] });
    const two = await read([file("a.md", "![f](a/fox.png)"), file("b.md", "![f](b/fox.png)"), picture()]);
    expect(two.notes.map((n) => [n.links, n.missing])).toEqual([[undefined, [{ path: "a/fox.png" }]], [undefined, [{ path: "b/fox.png" }]]]);
  });

  it("plans a note in a path with no page of its own as depending on every imported note above it", async () => {
    // "Trip/Days/Monday.md" with a "Trip.md" but no "Days.md": Days is made
    // as an empty note inside the note Trip, since a folder cannot sit in a note.
    const p = await read([zip({ "Trip.md": "plan", "Trip/Days/Monday.md": "museum" })]);
    const plan = await toChangeSet(p, { pages: [], body: async () => undefined, tasks: [], projects: [], routines: [], workflows: [], dailyFolder: "Daily notes" });
    const rows = new Map(plan.rows.map((r) => [r.arguments.title, r]));
    expect([...plan.folders.values()].map((f) => [f.title, f.kind])).toEqual([["Days", "page"]]);
    expect(rows.get("Monday")!.depends_on).toEqual([rows.get("Trip")!.id]);
  });

  it("checks a blueprint's saved views against their source, leaving out each bad one with a line and one already saved", async () => {
    const manifest = { id: "subs", name: "Subs", collections: { subs: { schema: { properties: { name: { type: "string" }, renews: { type: "string", format: "date" }, amount: { type: "number" }, note: { type: "string" } } } } } };
    const records = { kind: "records", collection: "subs" };
    const cases: [string, Record<string, unknown>, string | null][] = [
      ["calendar of records", { source: records, kind: "calendar", date: "renews", sort: { field: "renews" } }, null],
      ["tasks board with a filter", { source: { kind: "tasks" }, kind: "board", group: "column", filter: { status: "open", when: "this_week", by: "due" } }, null],
      ["events with a tag", { source: { kind: "events" }, tag: "work" }, null],
      ["missing collection", { source: { kind: "records", collection: "gone" } }, "no collection “gone”"],
      ["another extension's", { source: { kind: "records", extension: "people", collection: "subs" } }, "“people” is another extension"],
      ["unknown field", { source: records, columns: ["renews", "price"] }, "unknown field “price”"],
      ["text as a date", { source: records, kind: "calendar", date: "note" }, "“note” is not a date field"],
      ["filter on records", { source: records, filter: { status: "open" } }, "only a tasks view takes a filter"],
      ["unknown filter", { source: { kind: "tasks" }, filter: { colour: "red" } }, "unknown filter “colour”"],
      ["unknown layout", { source: records, kind: "kanban" }, "unknown layout “kanban”"],
      ["unknown key", { source: records, layout: "table" }, "unknown key “layout”"],
      ["no name", { name: " ", source: records }, "no name"]
    ];
    const { views, refused } = plannedViews(manifest, cases.map(([name, v]) => ({ name, ...v })), "subs/b");
    expect(views.map((v) => v.view.name)).toEqual(cases.filter((c) => !c[2]).map((c) => c[0]));
    expect(views[0]).toMatchObject({ view: { source: { kind: "records", extension: "subs", collection: "subs" }, kind: "calendar", date: "renews" }, detail: "Subs, Calendar" });
    // A view without a name is named by its place in the list.
    expect(refused).toEqual(cases.filter((c) => c[2]).map(([name, , why]) => `Saved view ${name === "no name" ? "12" : `“${name}”`} left out: ${why}.`));

    const preview = { ...emptyPreview("B"), views };
    const saved = [{ id: "v1", name: "Calendar of records", source: { kind: "records" as const, extension: "subs", collection: "subs" }, kind: "table" as const, created_at: "" }];
    const plan = await toChangeSet(preview, { pages: [], body: async () => undefined, tasks: [], projects: [], routines: [], workflows: [], dailyFolder: "Daily notes", views: saved });
    expect(plan.rows.map((r) => r.summary)).toEqual(["Add saved view “tasks board with a filter”", "Add saved view “events with a tag”"]);
    expect(plan.unchanged).toBe(1);
  });

  it("leaves out none of the saved views the bundled extensions' blueprints ship", () => {
    const root = resolve(__dirname, "../../../community");
    const index = JSON.parse(readFileSync(resolve(root, "index.json"), "utf8")) as { url: string }[];
    const shipped = index.flatMap(({ url }) => {
      const manifest = validateManifest(JSON.parse(readFileSync(resolve(root, url, "manifest.json"), "utf8")));
      return manifest.blueprints.map((b) => plannedViews(manifest, b.views, b.id));
    });
    expect(shipped.flatMap((p) => p.views).length).toBeGreaterThan(0);
    expect(shipped.flatMap((p) => p.refused)).toEqual([]);
  });

  it("keeps each bundled manifest valid without its blueprints' views, as an app from before views reads it", () => {
    const root = resolve(__dirname, "../../../community");
    const index = JSON.parse(readFileSync(resolve(root, "index.json"), "utf8")) as { url: string }[];
    for (const { url } of index) {
      const raw = JSON.parse(readFileSync(resolve(root, url, "manifest.json"), "utf8"));
      for (const b of raw.blueprints ?? []) delete b.views;
      expect(() => validateManifest(raw), url).not.toThrow();
    }
  });

  it("reads nothing from files no importer knows", async () => {
    expect(await previewFiles([file("photo.png", new Uint8Array([1, 2]))])).toBeNull();
    await expect(previewFiles([file("fake.zip", "not a zip")])).rejects.toThrow("That file is not a zip archive.");
  });
});
