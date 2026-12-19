// @vitest-environment jsdom
// The community Studio extension, run by the real host against the fake
// server: planned posts on the calendar, palettes as themes and files, and
// moodboards made from library images.
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import { Store } from "../../src/store";
import { fakeServer, memoryStorage } from "../fake_server.js";
import { ExtensionHost } from "../../src/extensions/host";
import { inlineSandbox } from "../../src/extensions/sandbox";
import { keysFor } from "../../src/collection_keys";
import type { CalendarEvent } from "../../src/types";

const saved: { name: string; bytes: Uint8Array; type: string }[] = [];
vi.mock("../../src/platform.js", () => ({
  openExternal: vi.fn(), localFs: () => null, inTauri: () => false, clientKind: () => "web",
  saveFile: async (name: string, bytes: Uint8Array, type: string) => { saved.push({ name, bytes, type }); return true; }
}));

const COMMUNITY = resolve(fileURLToPath(import.meta.url), "../../../../../community");
const settle = () => new Promise((r) => setTimeout(r, 0));

function communityFetch(url: string) {
  const path = new URL(url).pathname.replace(/^\/extensions\//, "");
  try {
    return Promise.resolve(new Response(readFileSync(resolve(COMMUNITY, path), "utf8"), { status: 200 }));
  } catch {
    return Promise.resolve(new Response("not here", { status: 404 }));
  }
}

async function studio() {
  const server = fakeServer();
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
  await host.load();
  await host.install((await host.index()).find((e) => e.id === "studio")!);
  await host.enable("studio");
  await settle();
  await settle();
  const records = (collection: string) => server.state.records.filter((r: any) => r.extension_id === "studio" && r.collection === collection);
  return {
    server, store, host, records,
    data: (collection: string, id: string) => records(collection).find((r: any) => r.id === id)!.data,
    events: () => server.state.events as CalendarEvent[],
    // As an MCP client's studio_*_add tool would store it.
    add: (collection: string, data: Record<string, unknown>, tags: string[] = []) => {
      const id = crypto.randomUUID();
      server.state.records.push({ id, extension_id: "studio", collection, data, tags });
      return id;
    },
    view: (path: string) => host.renderView("studio", "studio", path),
    act: (name: string, data: Record<string, unknown>, path: string) => host.viewAction("studio", "studio", name, data, path)
  };
}

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const ratio = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("studio extension", () => {
  it("keeps one calendar event per planned post, from the tab or an MCP client, and drops it with the post", async () => {
    const s = await studio();
    const made = await s.act("crud:posts:save", { "f.title": "Harbour print", "f.post_at": "2026-12-20T18:30", "f.where": "Bluesky", "f.status": "ready" }, "posts/new");
    const id = made.path.split("/")[1];
    const fromMcp = s.add("posts", { title: "Studio tour", post_at: "2026-12-22T08:00:00.000Z" });
    await s.view("posts");
    expect(s.events().map((e) => [e.record_id, e.title, e.location, Date.parse(e.ends_at) -Date.parse(e.starts_at)]).sort()).toEqual([
      [id, "Post: Harbour print", "Bluesky", 15 * 60_000],
      [fromMcp, "Post: Studio tour", "", 15 * 60_000]
    ].sort());

    s.data("posts", fromMcp).post_at = "2026-12-23T08:00:00.000Z";
    await s.act("crud:posts:delete", { value: id }, `posts/${id}`);
    await s.view("posts");
    expect(s.events().map((e) => [e.record_id, e.starts_at])).toEqual([[fromMcp, "2026-12-23T08:00:00.000Z"]]);
    // An event opens its post from the bare record id.
    expect(await s.view(fromMcp)).toContain("Studio tour");
  });

  it("tidies typed colours, refuses a line with none, and saves a palette as a theme that stays readable", async () => {
    const s = await studio();
    const bad = await s.act("crud:palettes:save", { "f.name": "Dusk", "f.colors": "#7A8B99 slate\nsomething blue" }, "palettes/new");
    expect(bad.path).toBe("palettes/new");
    expect(await s.view("palettes/new")).toContain("&quot;something blue&quot; has no hex colour");
    const id = (await s.act("crud:palettes:save", { "f.name": "Dusk", "f.colors": "Slate 7A8B99\n#a3b18a, sage\nfa0\nBee f5c518" }, "palettes/new")).path.split("/")[1];
    expect(s.data("palettes", id).colors).toEqual(["#7a8b99 Slate", "#a3b18a sage", "#ffaa00", "#f5c518 Bee"]);
    expect(await s.view(`palettes/${id}`)).toContain("--dusk-slate: #7a8b99;");

    await s.act("studio:theme", { value: id }, `palettes/${id}`);
    const theme = (s.store.preferences.themes as any).Dusk;
    for (const scheme of ["light", "dark"]) {
      const t = theme.tokens[scheme];
      expect(ratio(t.ink, t.bg), scheme).toBeGreaterThanOrEqual(7);
      expect(ratio(t["ink-2"], t.bg), scheme).toBeGreaterThanOrEqual(4.5);
      expect(ratio(t["accent-ink"], t.accent), scheme).toBeGreaterThanOrEqual(4.5);
    }
    const again = await s.act("studio:theme", { value: id }, `palettes/${id}`);
    expect(again.toast).toMatchObject({ text: expect.stringContaining("already have a theme called Dusk"), failed: true });
  });

  it("hands over a palette as CSS and as an Adobe swatch file", async () => {
    const s = await studio();
    const id = s.add("palettes", { name: "Sea glass", colors: ["#1d3557 Navy", "#e63946"] });
    saved.length = 0;
    await s.act("studio:css", { value: id }, `palettes/${id}`);
    await s.act("studio:ase", { value: id }, `palettes/${id}`);
    expect(saved.map((f) => [f.name, f.type])).toEqual([["sea-glass.css", "text/css"], ["sea-glass.ase", "application/octet-stream"]]);
    expect(new TextDecoder().decode(saved[0].bytes)).toBe(":root {\n  --sea-glass-navy: #1d3557;\n  --sea-glass-2: #e63946;\n}\n");
    const ase = new DataView(saved[1].bytes.buffer);
    expect(new TextDecoder().decode(saved[1].bytes.slice(0, 4))).toBe("ASEF");
    expect(ase.getUint32(8)).toBe(2);
    // First block: type, length, then the name "Navy" in UTF-16 with its end mark.
    expect(ase.getUint16(12)).toBe(1);
    expect(ase.getUint16(18)).toBe(5);
    expect(new TextDecoder("utf-16be").decode(saved[1].bytes.slice(20, 28))).toBe("Navy");
    expect(new TextDecoder().decode(saved[1].bytes.slice(30, 34))).toBe("RGB ");
    expect(ase.getFloat32(34)).toBeCloseTo(0x1d / 255, 5);
  });

  it("starts a moodboard canvas from a library image, adds tagged images later, and Undo takes them off", async () => {
    const s = await studio();
    const photo = (text: string) => `data:image/png;base64,${btoa(text)}`;
    vi.stubGlobal("File", NodeFile);
    vi.stubGlobal("Blob", NodeBlob);
    const first = (await s.act("crud:library:save", { "f.title": "Harbour", "f.image": photo("harbour"), "f.tags": ["blue"] }, "library/new")).path.split("/")[1];
    const fog = (await s.act("crud:library:save", { "f.title": "Fog", "f.image": photo("fog"), "f.tags": ["blue"] }, "library/new")).path.split("/")[1];
    await s.act("crud:library:save", { "f.title": "Lemon", "f.image": photo("lemon"), "f.tags": ["yellow"] }, "library/new");
    vi.unstubAllGlobals();
    // Each image's workspace file, which a canvas card names.
    const harbourFile = s.data("references", first).file;
    const fogFile = s.data("references", fog).file;
    expect(s.store.attachments.find(harbourFile)).toBeTruthy();

    const made = await s.act("studio:board-from", { value: first }, `library/${first}`);
    const boardId = made.path.split("/")[1];
    const board = s.data("boards", boardId);
    const canvas = () => s.server.state.pages.find((p: any) => p.id === board.note_id);
    expect(canvas()).toMatchObject({ kind: "canvas", title: "Harbour" });
    const files = () => JSON.parse(canvas().body).nodes.filter((n: any) => n.type === "file").map((n: any) => n.file);
    expect(files()).toEqual([harbourFile]);

    s.data("boards", boardId).tag = "blue";
    const filled = await s.act("studio:board-fill", { value: boardId }, `boards/${boardId}`);
    expect(filled.toast).toMatchObject({ text: "Added 1 image", undo: { label: "Undo" } });
    expect(files()).toEqual([harbourFile, fogFile]);
    await s.act(filled.toast!.undo!.action, { value: filled.toast!.undo!.value }, `boards/${boardId}`);
    expect(files()).toEqual([harbourFile]);

    // Undo on "Made a moodboard" puts the canvas in the trash and drops the board.
    await s.act(made.toast!.undo!.action, { value: made.toast!.undo!.value }, `boards/${boardId}`);
    expect(canvas().archived_at).toBeTruthy();
    expect(s.records("boards")).toEqual([]);
  });

  it("makes the canvas of a board an MCP client created, and a board for the blueprint's canvas", async () => {
    const s = await studio();
    const asked = s.add("boards", { title: "Winter" });
    s.server.state.pages.push({ id: "00000000-0000-4000-8000-0000000000c1", title: "Moodboard", kind: "canvas", body: "{\"nodes\":[],\"edges\":[]}", parent_id: null, archived_at: null, updated_at: "2026-12-19T08:00:00Z" });
    await s.store.refresh();
    await s.view("posts");
    const winter = s.data("boards", asked);
    expect(s.server.state.pages.find((p: any) => p.id === winter.note_id)).toMatchObject({ kind: "canvas", title: "Winter" });
    expect(s.records("boards").map((r: any) => r.data).filter((d: any) => d.title === "Moodboard")).toEqual([{ title: "Moodboard", note_id: "00000000-0000-4000-8000-0000000000c1" }]);
    // A second pass makes nothing more.
    await s.view("posts");
    expect(s.records("boards")).toHaveLength(2);

    // Deleting the blueprint canvas's moodboard keeps the canvas, which is not listed again.
    const adopted = s.records("boards").find((r: any) => r.data.title === "Moodboard")!;
    await s.act("crud:boards:delete", { value: adopted.id }, `boards/${adopted.id}`);
    await s.view("posts");
    expect(s.records("boards").map((r: any) => r.data.title)).toEqual(["Winter"]);

    // Two records naming one canvas, as two devices adopting it at once make: one stays.
    (s.records("boards")[0] as any).created_at = "2026-12-19T08:00:00Z";
    (s.server.state.records as any[]).unshift({ id: crypto.randomUUID(), extension_id: "studio", collection: "boards", data: { title: "Winter", note_id: winter.note_id }, tags: [], created_at: "2026-12-19T08:00:05Z" });
    await s.view("posts");
    expect(s.records("boards").map((r: any) => r.id)).toEqual([asked]);
  });

  it("shows the parts as the one strip of tabs, with the part's Show as choice at its end", async () => {
    const s = await studio();
    const el = document.createElement("div");
    el.innerHTML = await s.view("library/as-table");
    expect(el.querySelectorAll(".ext-tabs")).toHaveLength(1);
    expect([...el.querySelectorAll(".studio-nav .ext-tabs button")].map((b) => b.textContent)).toEqual(["Library", "Moodboards", "Palettes", "Commissions", "Posts", "Characters"]);
    expect([...el.querySelectorAll(".studio-nav .ext-toggle button")].map((b) => [b.textContent, b.getAttribute("data-go"), b.getAttribute("aria-pressed")])).toEqual([
      ["Gallery", "library", "false"], ["Table", "library/as-table", "true"]
    ]);
    el.innerHTML = await s.view("boards");
    expect(el.querySelector(".ext-toggle")).toBeNull();
  });

  it("says which posts wait for a caption while Posts is encrypted", async () => {
    const s = await studio();
    const soon = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
    const ran = soon(-1);
    s.server.state.workflows.push({ id: "w1", name: "Get posts ready", enabled: true, runs_on: "server", extension: { id: "studio", key: "post_prep" }, last_run: { id: "r1", at: ran, status: "done", error: null } });
    const post = (title: string, data: Record<string, unknown>, updated = soon(-2)) =>
      (s.server.state.records as any[]).push({ id: crypto.randomUUID(), extension_id: "studio", collection: "posts", data: { title, ...data }, tags: [], updated_at: updated });
    post("Tomorrow", { post_at: soon(20), status: "ready" });
    post("Tonight", { post_at: soon(5) });
    post("Captioned", { post_at: soon(6), caption: "Out now" });
    post("Done", { post_at: soon(7), status: "posted" });
    post("Next week", { post_at: soon(24 * 7) });
    post("Added after the run", { post_at: soon(8) }, soon(0));
    const plain = await s.view("posts");
    expect(plain).not.toContain("Captions skip");

    const keys = keysFor(s.store);
    keys.encrypted = (ext: string, collection: string) => ext === "studio" && collection === "posts";
    const el = document.createElement("div");
    el.innerHTML = await s.view("posts");
    expect(el.querySelector(".ext-summary")?.textContent).toContain("Captions skip encrypted posts for now (2 posts)");

    // Captions waiting for review came from a run that could read them.
    s.server.state.workflows[0].waiting = 2;
    expect(await s.view("posts")).not.toContain("Captions skip");
  });

  it("takes back a palette copied to a note", async () => {
    const s = await studio();
    const id = s.add("palettes", { name: "Dusk", colors: ["#223344 Night"] });
    const made = await s.act("studio:note", { value: id }, `palettes/${id}`);
    const note = s.server.state.pages.find((p: any) => p.title === "Dusk palette");
    expect(note.body).toContain("`#223344`");
    await s.act(made.toast!.undo!.action, { value: made.toast!.undo!.value }, `palettes/${id}`);
    expect(note.archived_at).toBeTruthy();
  });
});
