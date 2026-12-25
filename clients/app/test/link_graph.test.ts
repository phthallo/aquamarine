import { describe, it, expect, vi, afterEach, onTestFinished } from "vitest";
import { render, cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { LinkGraphWidget } from "../src/screens/link_graph_widget";
import { NoteLinks } from "../src/screens/note_links";
import { showGraph } from "../src/link_open";
import type { Nav } from "../src/screens/shell";
import type { Widget } from "../src/layout";
import { Store } from "../src/store";
import { graphAround, MAX_NODES, type LocalGraph } from "../src/link_graph";
import { createSim, foldDaily, placeLabels, settle, type LabelCandidate } from "../src/link_graph_layout";
import { firstRows, linkRows } from "../src/link_list";
import { linkIndexFor, type IndexSource } from "../src/link_index";
import { fakeServer, memoryStorage } from "./fake_server.js";
import type { Page, Project, Task } from "../src/types";

function workspace(pages: Partial<Page>[]) {
  const store = new Store(memoryStorage({ account: "a1" }));
  for (const p of pages) store.pages.set(p.id!, { title: p.id!, tags: [], links: [], body: "", ...p } as Page);
  return store;
}

const ids = (g: LocalGraph | null, side: string, step = 1) => g!.nodes.filter((n) => n.side === side && n.step === step).map((n) => n.id);

describe("graphAround", () => {
  it("puts links out on one side, links in on the other, and a missing note as its own node", () => {
    const store = workspace([
      { id: "trip", title: "Trip", body: "See [[Packing]], [[packing]], [[Trip]] and [[Visa]]" },
      { id: "packing", title: "Packing", body: "Back to [[Trip]]" },
      { id: "japan", title: "Japan", body: "---\naliases: [Nihon]\n---\nPlanning a [[trip]]" },
      { id: "budget", title: "Budget", body: "[[Nihon]] costs" }
    ]);
    const g = graphAround(store, "trip");
    expect(ids(g, "out")).toEqual(["packing", "missing:visa"]);
    expect(g!.nodes.find((n) => n.id === "packing")!.both).toBe(true);
    expect(ids(g, "in")).toEqual(["japan"]);
    expect([g!.out, g!.in]).toEqual([2, 2]);

    const deeper = graphAround(store, "trip", { depth: 2 });
    expect(deeper!.nodes.find((n) => n.id === "budget")).toMatchObject({ step: 2, side: "in", parent: "japan" });
    expect(deeper!.edges).toContainEqual({ from: "budget", to: "japan" });
  });

  it("shows a canvas a note links by its .canvas name, and the note of the bare name", () => {
    const store = workspace([
      { id: "trip", title: "Trip", body: "[[Board]] and [b](Plans/Board.canvas)" },
      { id: "note", title: "Board" },
      { id: "canvas", title: "Board", kind: "canvas" },
      { id: "map", title: "Map", kind: "canvas", body: JSON.stringify({ nodes: [{ id: "f", type: "file", file: "Trip.md", x: 0, y: 0, width: 9, height: 9 }], edges: [] }) }
    ]);
    const g = graphAround(store, "trip");
    expect(ids(g, "out")).toEqual(["note", "canvas"]);
    expect(ids(g, "in")).toEqual(["map"]);
  });

  it("leaves out archived notes, templates and conflict copies", () => {
    const store = workspace([
      { id: "a", title: "A", body: "[[Old]] [[Form]]" },
      { id: "old", title: "Old", archived_at: "2026-11-01T00:00:00Z" },
      { id: "form", title: "Form", template: true },
      { id: "copy", title: "B (conflict copy)", body: "[[A]]" },
      { id: "b", title: "B", body: "[[A]]" }
    ]);
    const g = graphAround(store, "a");
    expect(g!.nodes.map((n) => n.id)).toEqual(["a", "b"]);
  });

  it("draws tasks, events and records it links, and those that link it, as leaves", async () => {
    const store = workspace([
      { id: "n", title: "N", body: "[@Anna](aquamarine:people/p1) and [Call](aquamarine:aquamarine/task-t1) and [x](aquamarine:aquamarine/note-m) and [Yard](aquamarine:aquamarine/project-pr1) and [Old](aquamarine:aquamarine/task-gone)" },
      { id: "m", title: "M" }
    ]);
    await linkIndexFor(store).linking(sealedEvents("e9", "Sealed dinner"), "aquamarine/note-n");
    store.tasks.set("t1", { id: "t1", title: "Call the bank", tags: [] } as unknown as Task);
    store.tasks.set("t2", { id: "t2", title: "Read N", tags: [], record_refs: ["aquamarine/note-n"] } as unknown as Task);
    store.projects.set("pr1", { id: "pr1", name: "Garden" } as unknown as Project);
    const g = graphAround(store, "n")!;
    expect(g.nodes.filter((n) => n.side === "out").map((n) => [n.kind, n.label, !!n.gone])).toEqual([
      ["note", "M", false], ["task", "Call the bank", false], ["task", "Old", true], ["record", "Anna", false], ["record", "Garden", false]
    ]);
    expect(g.nodes.filter((n) => n.side === "in").map((n) => [n.kind, n.label])).toEqual([["task", "Read N"], ["event", "Sealed dinner"]]);
  });

  it("hides daily notes and notes not created yet when filtered, adds tags as nodes when asked, and drops what only hung off a hidden note", () => {
    const store = workspace([
      { id: "c", title: "C", body: "[[2026-12-01]] [[Hub]] [[Nowhere]]", tags: ["trip"] },
      { id: "day", title: "2026-12-01", body: "[[Only via day]]" },
      { id: "via", title: "Only via day" },
      { id: "hub", title: "Hub", tags: ["trip", "work"] }
    ]);
    const all = graphAround(store, "c", { depth: 2 })!;
    expect(all.nodes.map((n) => n.id).sort()).toEqual(["c", "day", "hub", "missing:nowhere", "via"]);
    expect(all.nodes.find((n) => n.id === "day")!.date).toBe("2026-12-01");

    const filtered = graphAround(store, "c", { depth: 2, daily: false, unresolved: false })!;
    expect(filtered.nodes.map((n) => n.id)).toEqual(["c", "hub"]);

    const tagged = graphAround(store, "c", { tags: true, daily: false, unresolved: false })!;
    expect(tagged.nodes.filter((n) => n.kind === "tag").map((n) => n.label)).toEqual(["#trip", "#work"]);
    expect(tagged.edges).toEqual(expect.arrayContaining([{ from: "c", to: "tag:trip" }, { from: "hub", to: "tag:trip" }, { from: "hub", to: "tag:work" }]));
  });

  it("caps the graph with a +N more node per side", () => {
    const fans = Array.from({ length: 200 }, (_, i) => ({ id: `f${i}`, title: `Fan ${i}`, body: "[[C]]" }));
    const big = graphAround(workspace([{ id: "c", title: "C", body: "[[Hub]]" }, { id: "hub", title: "Hub" }, ...fans]), "c")!;
    expect(big.nodes).toHaveLength(MAX_NODES);
    expect(big.nodes.at(-1)).toMatchObject({ kind: "more", side: "in", label: `+${200 - (MAX_NODES - 3)} more` });
    expect(big.in).toBe(200);
  });

  it("answers two steps out of 5,000 notes in under 5 ms once the index is built", () => {
    const pages = Array.from({ length: 5000 }, (_, i) => ({ id: `p${i}`, title: `Note ${i}`, body: `[[Note ${(i * 7) % 5000}]] [[Note ${(i * 13 + 1) % 5000}]] [[Note ${(i + 1) % 5000}]]` }));
    const store = workspace(pages);
    graphAround(store, "p0", { depth: 2 });
    let best = Infinity;
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      graphAround(store, `p${i * 10}`, { depth: 2 });
      best = Math.min(best, performance.now() - start);
    }
    expect(best).toBeLessThan(5);
  });
});

// The centre, `out` notes it links and `ins` notes linking it, the first
// `days` of each side being daily notes.
function star(out: number, ins: number, days = 0): LocalGraph {
  const nodes: LocalGraph["nodes"] = [{ id: "c", kind: "note", label: "Centre", side: "centre", step: 0, parent: null }];
  for (let i = 0; i < out + ins; i++) {
    const side = i < out ? "out" : "in";
    const day = i < days ? `2026-11-${String(i + 1).padStart(2, "0")}` : undefined;
    nodes.push({ id: `n${i}`, kind: "note", label: day ?? `A note with a longish title ${i}`, side, step: 1, parent: null, date: day });
  }
  const edges = nodes.slice(1).map((n) => (n.side === "out" ? { from: "c", to: n.id } : { from: n.id, to: "c" }));
  return { nodes, edges, out, in: ins };
}

describe("foldDaily", () => {
  it("folds more than five daily notes into one node, newest first, and leaves five or an expanded group alone", () => {
    const g = foldDaily(star(8, 2, 7), false);
    const group = g.nodes.find((n) => n.kind === "daily")!;
    expect(group.label).toBe("7 daily notes");
    expect(group.members!.map((m) => m.date)).toEqual(["2026-11-07", "2026-11-06", "2026-11-05", "2026-11-04", "2026-11-03", "2026-11-02", "2026-11-01"]);
    expect(g.nodes).toHaveLength(1 + 3 + 1);
    expect(g.edges.filter((e) => e.to === group.id)).toEqual([{ from: "c", to: group.id }]);

    expect(foldDaily(star(8, 2, 5), false).nodes.some((n) => n.kind === "daily")).toBe(false);
    expect(foldDaily(star(8, 2, 7), true).nodes).toHaveLength(11);
  });
});

describe("force layout", () => {
  const positions = (g: LocalGraph, seed: number) => settle(createSim(g, seed)).nodes.map((n) => [n.id, n.x, n.y]);

  it("lays out the same graph the same way for the same seed, and differently for another", () => {
    const g = star(14, 9);
    expect(positions(g, 7)).toEqual(positions(g, 7));
    expect(positions(g, 7)).not.toEqual(positions(g, 8));
  });

  it("settles with the note in the middle, no two nodes touching, links out to its right and links in to its left", () => {
    const sim = settle(createSim(star(14, 9), 3));
    expect(sim.alpha).toBeLessThan(0.001);
    expect([sim.nodes[0].x, sim.nodes[0].y]).toEqual([0, 0]);
    for (const [i, a] of sim.nodes.entries()) for (const b of sim.nodes.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(a.r + b.r);
    const meanX = (pull: number) => { const xs = sim.nodes.filter((n) => n.pull === pull).map((n) => n.x); return xs.reduce((s, x) => s + x, 0) / xs.length; };
    expect(meanX(1)).toBeGreaterThan(0);
    expect(meanX(-1)).toBeLessThan(0);
  });

  it("keeps nodes where they were when the graph changes", () => {
    const before = settle(createSim(star(5, 3), 1));
    const was = new Map(before.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
    const after = settle(createSim(star(5, 3), 1, was));
    for (const n of after.nodes) expect(Math.hypot(n.x - was.get(n.id)!.x, n.y - was.get(n.id)!.y)).toBeLessThan(15);
  });
});

describe("placeLabels", () => {
  const measure = (text: string) => text.length * 6.6;
  const overlap = (a: { left: number; right: number; top: number; bottom: number }, b: typeof a) =>
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  // A crowded grid of nodes 30 px apart, with long titles.
  const crowd: LabelCandidate[] = Array.from({ length: 48 }, (_, i) => ({ id: `n${i}`, x: 20 + (i % 8) * 30, y: 20 + Math.floor(i / 8) * 30, r: 5, text: `A long title for note ${i}`, rank: i % 5 }));

  it("never overlaps two labels or a label and another node, and always labels the forced nodes", () => {
    const placed = placeLabels([...crowd.slice(0, 47), { ...crowd[47], forced: true }], { zoom: 1, width: 260, height: 200, measure });
    expect(placed.length).toBeGreaterThan(3);
    expect(placed.map((p) => p.id)).toContain("n47");
    for (const [i, a] of placed.entries()) {
      for (const b of placed.slice(i + 1)) expect(overlap(a, b)).toBe(false);
      for (const c of crowd) if (c.id !== a.id) expect(Math.hypot(Math.max(a.left - c.x, 0, c.x - a.right), Math.max(a.top - c.y, 0, c.y - a.bottom))).toBeGreaterThanOrEqual(c.r);
    }
  });

  it("keeps only the forced labels when zoomed out, and cuts long titles", () => {
    const few = [{ id: "a", x: 50, y: 50, r: 5, text: "Short", rank: 9 }, { id: "b", x: 150, y: 50, r: 5, text: "A title that goes on far longer than any label should", rank: 1, forced: true }];
    expect(placeLabels(few, { zoom: 0.5, width: 400, height: 200, measure }).map((p) => p.id)).toEqual(["b"]);
    const both = placeLabels(few.map((c) => ({ ...c, forced: false })), { zoom: 1, width: 400, height: 200, measure });
    expect(both.find((p) => p.id === "b")!.text).toBe("A title that goes on fa…");
  });
});

describe("link rows", () => {
  const item = (label: string, date?: string) => ({ label, date });
  const dateOf = (i: { date?: string | undefined }) => i.date;

  it("sorts daily notes by date, newest first, after the other links, and folds more than three into one row", () => {
    const days = ["2026-12-10", "2026-12-02", "2026-12-19", "2026-11-21", "2026-12-09"].map((d) => item(d, d));
    const rows = linkRows([item("Trip"), ...days, item("Budget")], dateOf);
    expect(rows.slice(0, 2)).toEqual([{ kind: "item", item: item("Trip") }, { kind: "item", item: item("Budget") }]);
    expect(rows[2]).toEqual({ kind: "days", items: ["2026-12-19", "2026-12-10", "2026-12-09", "2026-12-02", "2026-11-21"].map((d) => item(d, d)) });

    const few = linkRows([item("2026-12-02", "2026-12-02"), item("2026-12-19", "2026-12-19")], dateOf);
    expect(few.map((r) => r.kind === "item" && r.item.label)).toEqual(["2026-12-19", "2026-12-02"]);
  });

  it("shows the first eight rows and counts the rest, unless one is left or all are asked for", () => {
    const rows = Array.from({ length: 19 }, (_, i) => i);
    expect(firstRows(rows, false)).toEqual({ shown: rows.slice(0, 8), more: 11 });
    expect(firstRows(rows.slice(0, 9), false)).toEqual({ shown: rows.slice(0, 9), more: 0 });
    expect(firstRows(rows, true).more).toBe(0);
  });
});

// jsdom has no layout: every observed element reports `width` × `height`.
function sizedTo(width: number, height: number) {
  vi.stubGlobal("ResizeObserver", class {
    constructor(private cb: (entries: unknown[]) => void) {}
    observe(el: HTMLElement) { el.getBoundingClientRect = () => ({ width, height, left: 0, top: 0 }) as DOMRect; queueMicrotask(() => this.cb([])); }
    disconnect() {}
  });
}

describe("Links widget", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

  function mount(width: number, height: number, config: Widget = { kind: "links" }) {
    sizedTo(width, height);
    const store = workspace([
      { id: "trip", title: "Trip", body: "See [[Packing]] and [[Visa]]" },
      { id: "packing", title: "Packing", body: "[[Gear]]" },
      { id: "gear", title: "Gear" }
    ]);
    const nav = { page: vi.fn(), newPage: vi.fn(), openTab: vi.fn(), go: vi.fn() } as unknown as Nav;
    const save = vi.fn();
    const head = document.body.appendChild(document.createElement("header"));
    const view = render(() => LinkGraphWidget({ store, nav, page: () => store.pages.get("trip")!, config, tools: { save }, head: () => head }));
    return { view, nav, config, save, head };
  }

  it("draws the graph, opens a note on click and in a new tab with Ctrl or the middle button", async () => {
    const { view, nav } = mount(600, 500);
    const packing = await view.findByLabelText("Packing, linked from this note");
    fireEvent.click(packing);
    expect(nav.page).toHaveBeenCalledWith("packing");
    fireEvent.click(packing, { ctrlKey: true });
    expect(nav.openTab).toHaveBeenCalledWith("page/packing");
    fireEvent(packing, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(nav.openTab).toHaveBeenCalledTimes(2);
    fireEvent.click(view.getByLabelText("Visa, not created yet"));
    expect(nav.newPage).toHaveBeenCalledWith("Visa");
    expect(view.queryByLabelText(/^Gear/)).toBeNull();
    expect(view.getByText("Trip", { selector: ".lg-label" })).toBeTruthy();
  });

  it("reads two steps and the filters from its saved settings", async () => {
    const { view } = mount(600, 500, { kind: "links", depth: 2, unresolved: false } as Widget);
    expect(await view.findByLabelText("Gear, linked from this note, 2 steps")).toBeTruthy();
    expect(view.queryByLabelText("Visa, not created yet")).toBeNull();
  });

  it("switches to the lists from the pane's settings menu, which holds the graph's settings, and keeps the choice", async () => {
    const { view, config, save, head } = mount(600, 500);
    await view.findByLabelText("Packing, linked from this note");
    expect(view.queryByRole("button", { name: "Graph options" })).toBeNull();
    const trigger = head.querySelector<HTMLElement>('[aria-label="View settings"]')!;
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    const items = await vi.waitFor(() => { const all = [...document.querySelectorAll<HTMLElement>("[role=menu] [role^=menuitem]")]; expect(all.length).toBeGreaterThan(0); return all; });
    expect(items.map((el) => el.textContent!.trim())).toEqual(["Graph", "List", "1 step out", "2 steps out", "Daily notes", "Tags", "Notes not created yet", "Arrows"]);
    const list = items.find((el) => el.textContent!.trim() === "List")!;
    list.focus();
    fireEvent.keyDown(list, { key: "Enter" });
    await new Promise((r) => setTimeout(r));
    expect((config as Widget & { mode?: string }).mode).toBe("list");
    expect(save).toHaveBeenCalled();
    expect(view.getByRole("heading", { name: "In this note" })).toBeTruthy();
    expect(view.queryByLabelText("Packing, linked from this note")).toBeNull();
  });

  it("shows the lists in a tile too small to draw in", async () => {
    const { view } = mount(130, 300);
    expect(await view.findByRole("heading", { name: "In this note" })).toBeTruthy();
    expect(view.getByRole("link", { name: "Packing" })).toBeTruthy();
  });

  it("opens as a sheet on a phone and closes when a node opens", async () => {
    sizedTo(360, 400);
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    const store = workspace([{ id: "trip", title: "Trip", body: "[[Packing]]" }, { id: "packing", title: "Packing" }]);
    const nav = { page: vi.fn(), newPage: vi.fn(), go: vi.fn(), widget: vi.fn() };
    const closed = showGraph(store, nav, "trip");
    const sheet = await screen.findByRole("dialog");
    expect(sheet.classList.contains("phone")).toBe(true);
    expect(nav.widget).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByLabelText(/^Packing/));
    await closed;
    expect(nav.page).toHaveBeenCalledWith("packing");
  });
});

describe("note footer links", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("lists the first eight links, folds the daily notes newest first, and opens the graph widget", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    const days = ["2026-12-10", "2026-12-02", "2026-12-19", "2026-11-21"];
    const notes = Array.from({ length: 10 }, (_, i) => `Note ${String(i).padStart(2, "0")}`);
    const store = workspace([
      { id: "hub", title: "Hub", body: [...days, ...notes].map((t) => `[[${t}]]`).join(" ") },
      ...days.map((d) => ({ id: d, title: d })),
      ...notes.map((t) => ({ id: t, title: t }))
    ]);
    const nav = { page: vi.fn(), newPage: vi.fn(), go: vi.fn(), widget: vi.fn() };
    const view = render(() => NoteLinks({ store, nav, pageId: "hub" }));
    const list = () => [...view.container.querySelectorAll(".note-links-lists > div > ul > li > :is(a, button)")].map((el) => el.textContent);
    expect(list()).toEqual(notes.slice(0, 8));
    fireEvent.click(view.getByRole("button", { name: "Show 3 more" }));
    expect(list()).toEqual([...notes, "4 daily notes"]);
    fireEvent.click(view.getByRole("button", { name: "4 daily notes" }));
    expect([...view.container.querySelectorAll(".note-links-days li > a")].map((a) => a.getAttribute("href"))).toEqual(
      ["2026-12-19", "2026-12-10", "2026-12-02", "2026-11-21"].map((d) => `#/page/${d}`));
    expect(view.queryByRole("group", { name: "Show links as" })).toBeNull();
    fireEvent.click(view.getByRole("link", { name: "Open graph" }));
    expect(nav.widget).toHaveBeenCalledWith("links");
  });
});

// One encrypted event that links the note "n".
const sealedEvents = (id: string, title: string, stamped?: Promise<void>) => ({
  key: "aquamarine/calendar_events", path: "/records", extensionId: "aquamarine", collection: "calendar_events",
  api: { get: vi.fn(async (_: string, query: Record<string, string>) => query.stamps ? (await stamped, [{ id, updated_at: "1" }]) : [{ id, ciphertext: "x", key_version: 1 }]) },
  keys: { openAll: async (rows: object[]) => rows.map((r) => ({ ...r, data: { title } })) },
  entry: (_: string, data: Record<string, unknown>) => ({ refs: ["aquamarine/note-n"], target: `aquamarine/event-${id}`, label: String(data.title) })
}) as unknown as IndexSource;

describe("link index", () => {
  it("keeps the titles of encrypted events in memory only, also through a switch and back", async () => {
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const store = new Store(storage, { fetch: fakeServer().fetch });
    await store.refresh();
    const source = sealedEvents("e1", "Secret dinner");
    expect((await linkIndexFor(store).linking(source, "aquamarine/note-n")).map((e) => e.label)).toEqual(["Secret dinner"]);
    await store.switchWorkspace("a2");
    expect(linkIndexFor(store).known("aquamarine/note-n")).toEqual([]);
    await store.switchWorkspace("a1");
    expect(linkIndexFor(store).known("aquamarine/note-n")).toHaveLength(1);
    await linkIndexFor(store).linking(source, "aquamarine/note-n");
    // The second look read the stamps alone.
    expect(source.api.get).toHaveBeenCalledTimes(3);
    expect(Array.from({ length: storage.length }, (_, i) => storage.getItem(storage.key(i)!)).join()).not.toContain("Secret dinner");
  });

  it("deletes the index an earlier version stored, of every workspace, as the app loads", async () => {
    onTestFinished(() => localStorage.clear());
    localStorage.setItem("link_index:https://s|a1", "{}");
    localStorage.setItem("link_index:https://s|a2", "{}");
    vi.resetModules();
    await import("../src/note_words");
    expect(Object.keys({ ...localStorage })).toEqual([]);
  });

  it("keeps nothing a catch-up still running at sign-out opened", async () => {
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const store = new Store(storage, { fetch: server.fetch });
    await store.refresh();
    let answer!: () => void;
    const stamped = new Promise<void>((r) => { answer = r; });
    const source = sealedEvents("e1", "Dinner", stamped);
    const looking = linkIndexFor(store).linking(source, "aquamarine/note-n");
    await store.signOut();
    answer();
    await looking;
    expect(linkIndexFor(store).known("aquamarine/note-n")).toEqual([]);
  });
});
