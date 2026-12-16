import { describe, it, expect, vi, afterEach } from "vitest";
import { createSignal } from "solid-js";
import { render, cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { LinkGraphWidget, openGraph } from "../src/screens/link_graph_widget";
import type { Nav } from "../src/screens/shell";
import type { Widget } from "../src/layout";
import { Store } from "../src/store";
import { graphAround, labelBox, layoutLocal, MAX_NODES, type GraphNode, type LocalGraph, type Orientation } from "../src/link_graph";
import { linkIndexFor, type IndexSource } from "../src/link_index";
import { fakeServer, memoryStorage } from "./fake_server.js";
import type { Page, Project, Task } from "../src/types";

function workspace(pages: Partial<Page>[], extra: Record<string, string> = {}) {
  const store = new Store(memoryStorage({ account: "a1", ...extra }));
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

    const deeper = graphAround(store, "trip", 2);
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

  it("draws tasks, events and records it links, and those that link it, as leaves", () => {
    const store = workspace([
      { id: "n", title: "N", body: "[@Anna](aquamarine:people/p1) and [Call](aquamarine:aquamarine/task-t1) and [x](aquamarine:aquamarine/note-m) and [Yard](aquamarine:aquamarine/project-pr1) and [Old](aquamarine:aquamarine/task-gone)" },
      { id: "m", title: "M" }
    ], {
      server: "https://s",
      "link_index:https://s|a1": JSON.stringify({ sources: { "aquamarine/calendar_events": { e9: { at: "1", refs: ["aquamarine/note-n"], target: "aquamarine/event-e9", label: "Sealed dinner" } } } })
    });
    store.tasks.set("t1", { id: "t1", title: "Call the bank", tags: [] } as unknown as Task);
    store.tasks.set("t2", { id: "t2", title: "Read N", tags: [], record_refs: ["aquamarine/note-n"] } as unknown as Task);
    store.projects.set("pr1", { id: "pr1", name: "Garden" } as unknown as Project);
    const g = graphAround(store, "n")!;
    expect(g.nodes.filter((n) => n.side === "out").map((n) => [n.kind, n.label, !!n.gone])).toEqual([
      ["note", "M", false], ["task", "Call the bank", false], ["task", "Old", true], ["record", "Anna", false], ["record", "Garden", false]
    ]);
    expect(g.nodes.filter((n) => n.side === "in").map((n) => [n.kind, n.label])).toEqual([["task", "Read N"], ["event", "Sealed dinner"]]);
  });

  it("folds daily notes at two steps and caps the graph with a +N more node per side", () => {
    const days = Array.from({ length: 3 }, (_, i) => ({ id: `d${i}`, title: `2026-11-0${i + 1}`, body: "[[Hub]]" }));
    const store = workspace([{ id: "c", title: "C", body: "[[Hub]]" }, { id: "hub", title: "Hub" }, ...days]);
    const folded = graphAround(store, "c", 2)!;
    expect(folded.nodes.find((n) => n.kind === "daily")).toMatchObject({ label: "3 daily notes", parent: "hub" });
    expect(folded.nodes).toHaveLength(3);

    const fans = Array.from({ length: 200 }, (_, i) => ({ id: `f${i}`, title: `Fan ${i}`, body: "[[C]]" }));
    const big = graphAround(workspace([{ id: "c", title: "C", body: "[[Hub]]" }, { id: "hub", title: "Hub" }, ...fans]), "c")!;
    expect(big.nodes).toHaveLength(MAX_NODES);
    expect(big.nodes.at(-1)).toMatchObject({ kind: "more", side: "in", label: `+${200 - (MAX_NODES - 3)} more` });
    expect(big.in).toBe(200);
  });

  it("answers two steps out of 5,000 notes in under 5 ms once the index is built", () => {
    const pages = Array.from({ length: 5000 }, (_, i) => ({ id: `p${i}`, title: `Note ${i}`, body: `[[Note ${(i * 7) % 5000}]] [[Note ${(i * 13 + 1) % 5000}]] [[Note ${(i + 1) % 5000}]]` }));
    const store = workspace(pages);
    graphAround(store, "p0", 2);
    let best = Infinity;
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      graphAround(store, `p${i * 10}`, 2);
      best = Math.min(best, performance.now() - start);
    }
    expect(best).toBeLessThan(5);
  });
});

// A graph of `n` nodes: the centre, then first-step nodes split between
// the sides, then (two steps out) second-step nodes hanging off them.
function fixedGraph(n: number, twoSteps: boolean): LocalGraph {
  const node = (i: number, side: "out" | "in", step: 1 | 2, parent: string | null): GraphNode =>
    ({ id: `n${i}`, kind: "note", label: `A fairly long note title number ${i}`, side, step, parent });
  const nodes: GraphNode[] = [{ id: "c", kind: "note", label: "The note in the middle of it all", side: "centre", step: 0, parent: null }];
  const firstCount = twoSteps ? Math.ceil((n - 1) / 2) : n - 1;
  for (let i = 1; i <= firstCount; i++) nodes.push(node(i, i % 3 === 0 ? "in" : "out", 1, null));
  for (let i = firstCount + 1; i < n; i++) {
    const parent = nodes[1 + ((i - firstCount - 1) % firstCount)];
    nodes.push(node(i, parent.side as "out" | "in", 2, parent.id));
  }
  return { nodes, edges: nodes.slice(1).map((n) => ({ from: n.parent ?? "c", to: n.id })), out: 0, in: 0 };
}

const overlaps = (a: { left: number; right: number; top: number; bottom: number }, b: typeof a) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

// Whether the segment a→b passes through the inside of `box`, sampled every
// half pixel.
function crosses(a: { x: number; y: number }, b: typeof a, box: Parameters<typeof overlaps>[0]) {
  const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) * 2);
  for (let i = 0; i <= steps; i++) {
    const x = a.x + ((b.x - a.x) * i) / steps, y = a.y + ((b.y - a.y) * i) / steps;
    if (x > box.left + 0.5 && x < box.right - 0.5 && y > box.top + 0.5 && y < box.bottom - 0.5) return true;
  }
  return false;
}

describe("layoutLocal", () => {
  const sizes: [number, number, Orientation][] = [[280, 300, "across"], [600, 500, "across"], [390, 420, "stacked"]];
  it.each(sizes)("places 1 to 40 nodes at %i×%i (%s) with no node, label or line overlapping another", (width, height, orientation) => {
    for (const twoSteps of [false, true]) for (let n = 1; n <= MAX_NODES; n++) {
      const layout = layoutLocal(fixedGraph(n, twoSteps), width, height, orientation);
      const placed = layout.nodes;
      const where = `${n} nodes${twoSteps ? ", two steps" : ""}`;
      expect(placed, where).toHaveLength(n);
      const circles = placed.map((p) => ({ left: p.x - p.r, right: p.x + p.r, top: p.y - p.r, bottom: p.y + p.r }));
      const labels = placed.flatMap((p) => (p.label ? [labelBox(p.label)] : []));
      for (const c of circles) expect(c.left >= 0 && c.right <= width && c.top >= 0 && c.bottom <= height, where).toBe(true);
      for (const l of labels) expect(l.left >= 0 && l.right <= width, where).toBe(true);
      placed.forEach((a, i) => placed.slice(i + 1).forEach((b) => expect(Math.hypot(a.x - b.x, a.y - b.y), where).toBeGreaterThanOrEqual(a.r + b.r)));
      labels.forEach((a, i) => {
        labels.slice(i + 1).forEach((b) => expect(overlaps(a, b), where).toBe(false));
        circles.forEach((c) => expect(overlaps(a, c), where).toBe(false));
      });
      for (const e of layout.edges) e.points.slice(1).forEach((b, i) => {
        const a = e.points[i];
        for (const l of labels) expect(crosses(a, b, l), `${where}: ${e.from.node.id}→${e.to.node.id}`).toBe(false);
      });
    }
  });

  it("puts links out right of the centre and links in left of it, or above and below when stacked, each labelled when there is room", () => {
    const graph = fixedGraph(4, false);
    const across = layoutLocal(graph, 600, 500).nodes;
    for (const [w, h, o] of sizes) expect(layoutLocal(graph, w, h, o).nodes.map((p) => p.label?.text.length ?? 0).every((n) => n > 3), `${w}×${h}`).toBe(true);
    // Too long for one line between the rings, the whole title takes two.
    expect(across[0].label?.lines).toBe(2);
    expect(across[0].label?.text.replace("\n", " ")).toBe("The note in the middle of it all");
    expect(across.filter((p) => p.node.side === "out").every((p) => p.x > across[0].x)).toBe(true);
    expect(across.filter((p) => p.node.side === "in").every((p) => p.x < across[0].x)).toBe(true);
    const stacked = layoutLocal(graph, 390, 420, "stacked").nodes;
    expect(stacked.filter((p) => p.node.side === "out").every((p) => p.y < stacked[0].y)).toBe(true);
    expect(stacked.filter((p) => p.node.side === "in").every((p) => p.y > stacked[0].y)).toBe(true);
  });

  it.each(sizes)("centres a graph with links on one side only at %i×%i (%s), its labels using the other side's room", (width, height, orientation) => {
    const graph = fixedGraph(5, false);
    graph.nodes = graph.nodes.map((n, i) => (i ? { ...n, side: "out" } : n));
    const placed = layoutLocal(graph, width, height, orientation).nodes;
    const parts = placed.flatMap((p) => [{ left: p.x - p.r, right: p.x + p.r, top: p.y - p.r, bottom: p.y + p.r }, ...(p.label ? [labelBox(p.label)] : [])]);
    const left = Math.min(...parts.map((b) => b.left)), right = Math.max(...parts.map((b) => b.right));
    const top = Math.min(...parts.map((b) => b.top)), bottom = Math.max(...parts.map((b) => b.bottom));
    expect((left + right) / 2).toBeCloseTo(width / 2, 0);
    expect((top + bottom) / 2).toBeCloseTo(height / 2, 0);
    if (orientation === "across" && width >= 600) expect(placed.slice(1).map((p) => p.label?.text)).toEqual(graph.nodes.slice(1).map((n) => n.label));
  });

  it("labels every note of a small two-step graph in a small tile, and in full in a large one", () => {
    const note = (id: string, side: "out" | "in", step: 1 | 2, parent: string | null): GraphNode => ({ id, kind: "note", label: id, side, step, parent });
    const nodes = [
      note("Payments API sync", "out", 1, null), note("Payments runbook", "out", 1, null), note("Queue worker", "out", 1, null), note("Weekly review", "in", 1, null),
      note("Retry policy", "out", 2, "Payments runbook"), note("Pager setup", "out", 2, "Payments runbook"), note("Worker deploys", "out", 2, "Queue worker"), note("Q4 planning", "in", 2, "Weekly review")
    ];
    nodes[0] = { ...nodes[0], side: "centre", step: 0 };
    const graph: LocalGraph = { nodes, edges: nodes.slice(1).map((n) => ({ from: n.parent ?? "Payments API sync", to: n.id })), out: 2, in: 1 };
    for (const [w, h] of [[400, 260], [500, 330]]) expect(layoutLocal(graph, w, h).nodes.every((p) => p.label), `${w}×${h}`).toBe(true);
    expect(layoutLocal(graph, 760, 488).nodes.slice(1).filter((p) => p.label?.text !== p.node.label)).toEqual([]);
  });

  it("keeps short titles whole at the ends of a row on a phone sheet", () => {
    const titles = ["Budget", "Itinerary", "Packing", "Visa"];
    const graph = fixedGraph(5, false);
    graph.nodes = graph.nodes.map((n, i) => (i ? { ...n, side: "out", label: titles[i - 1] } : n));
    const placed = layoutLocal(graph, 358, 480, "stacked").nodes;
    expect(placed.slice(1).map((p) => p.label?.text)).toEqual(titles);
    for (const l of placed.flatMap((p) => (p.label ? [labelBox(p.label)] : []))) expect(l.left >= 0 && l.right <= 358).toBe(true);
  });
});

describe("Links widget", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  // jsdom has no layout: every observed element reports `width` × `height`.
  function sizedTo(width: number, height: number) {
    vi.stubGlobal("ResizeObserver", class {
      constructor(private cb: () => void) {}
      observe(el: HTMLElement) { el.getBoundingClientRect = () => ({ width, height }) as DOMRect; queueMicrotask(this.cb); }
      disconnect() {}
    });
  }

  function mount(width: number, height: number) {
    sizedTo(width, height);
    const store = workspace([
      { id: "trip", title: "Trip", body: "See [[Packing]] and [[Visa]]" },
      { id: "packing", title: "Packing", body: "[[Gear]]" },
      { id: "gear", title: "Gear" }
    ]);
    const nav = { page: vi.fn(), newPage: vi.fn(), openTab: vi.fn() } as unknown as Nav;
    const config: Widget = { kind: "links" };
    const save = vi.fn();
    const view = render(() => LinkGraphWidget({ store, nav, page: () => store.pages.get("trip")!, config, tools: { save } }));
    return { view, nav, config, save };
  }

  it("draws the graph in a wide tile, opens a note on click and keeps two steps in the widget's config", async () => {
    const { view, nav, config, save } = mount(600, 500);
    await view.findByText("Links out 2 · Linked from 0");
    fireEvent.click(view.getByLabelText("Packing, a link out of this note"));
    expect(nav.page).toHaveBeenCalledWith("packing");
    fireEvent.click(view.getByLabelText("Visa, not created yet"), { ctrlKey: true });
    expect(nav.newPage).toHaveBeenCalledWith("Visa");
    expect(view.queryByLabelText(/^Gear/)).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "2 steps" }));
    expect(config.depth).toBe(2);
    expect(save).toHaveBeenCalled();
    expect(view.getByLabelText("Gear, a link out of this note")).toBeTruthy();
  });

  it("lists the drawn nodes as text links by side and step, kept in step with the graph", async () => {
    const { view, nav } = mount(600, 500);
    const canvas = await view.findByRole("group", { name: "Link graph of Trip: Links out 2 · Linked from 0" });
    const text = () => [...canvas.querySelectorAll(".link-graph-text :is(h4, a)")].map((el) => el.textContent);
    expect(text()).toEqual(["This note", "Trip", "Links out", "Packing", "Visa, not created yet"]);
    fireEvent.click(view.getByRole("button", { name: "2 steps" }));
    expect(text()).toEqual(["This note", "Trip", "Links out", "Packing", "Visa, not created yet", "Links out, 2 steps", "Gear"]);
    const link = view.getByRole("link", { name: "Gear" });
    link.focus();
    expect(document.activeElement).toBe(link);
    fireEvent.click(link);
    expect(nav.page).toHaveBeenCalledWith("gear");
  });

  it("keeps the focused node through a store change and leaves a folded list when another note opens", async () => {
    sizedTo(600, 500);
    const fans = Array.from({ length: 50 }, (_, i) => ({ id: `f${i}`, title: `Fan ${i}`, body: "[[Hub]]" }));
    const store = workspace([{ id: "hub", title: "Hub" }, ...fans, { id: "solo", title: "Solo", body: "[[Hub]]" }]);
    const [open, setOpen] = createSignal("hub");
    const nav = { page: vi.fn(), newPage: vi.fn(), openTab: vi.fn() } as unknown as Nav;
    const view = render(() => LinkGraphWidget({ store, nav, page: () => store.pages.get(open())!, config: { kind: "links" }, tools: { save: vi.fn() } }));
    const node = await view.findByLabelText("Fan 0, links to this note");
    node.focus();
    store.changed();
    expect(document.activeElement).toBe(node);
    expect(node.isConnected).toBe(true);

    fireEvent.click(view.getByLabelText(/^\+\d+ more/));
    expect(view.getByRole("button", { name: "Back" })).toBeTruthy();
    setOpen("solo");
    expect(view.queryByRole("button", { name: "Back" })).toBeNull();
    expect(view.getByLabelText("Solo, this note")).toBeTruthy();
  });

  it("lists the tasks a +N more node folds as record chips, a deleted one marked missing", async () => {
    sizedTo(600, 500);
    const links = Array.from({ length: 60 }, (_, i) => `[Task ${String(i).padStart(2, "0")}](aquamarine:aquamarine/task-t${i})`).join(" ");
    const store = workspace([{ id: "hub", title: "Hub", body: links }]);
    for (let i = 0; i < 59; i++) store.tasks.set(`t${i}`, { id: `t${i}`, title: `Task ${String(i).padStart(2, "0")}`, status: "inbox", tags: [] } as unknown as Task);
    const nav = { page: vi.fn(), newPage: vi.fn(), openTab: vi.fn(), go: vi.fn() } as unknown as Nav;
    const view = render(() => LinkGraphWidget({ store, nav, page: () => store.pages.get("hub")!, config: { kind: "links" }, tools: { save: vi.fn() } }));
    fireEvent.click(await view.findByLabelText(/^\+\d+ more/));
    const chips = () => [...document.querySelectorAll<HTMLElement>(".link-graph-folded .record-card")];
    await vi.waitFor(() => expect(chips().find((c) => c.dataset.ref === "aquamarine/task-t59")?.classList.contains("missing")).toBe(true));
    const kept = chips().find((c) => !c.classList.contains("missing"))!;
    expect(kept.querySelector(".ref-icon svg")).not.toBeNull();
    expect(chips().every((c) => c.dataset.ref?.startsWith("aquamarine/task-t"))).toBe(true);
  });

  it("opens as a sheet on a phone, with links out above the note, and closes when a node opens", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    const store = workspace([{ id: "trip", title: "Trip", body: "[[Packing]]" }, { id: "packing", title: "Packing" }]);
    const nav = { page: vi.fn(), newPage: vi.fn(), go: vi.fn() };
    const closed = openGraph(store, nav, "trip");
    const sheet = await screen.findByRole("dialog");
    expect(sheet.classList.contains("phone")).toBe(true);
    const node = (name: RegExp) => parseFloat(screen.getByLabelText(name).style.top);
    expect(node(/^Packing/)).toBeLessThan(node(/^Trip, this note/));
    fireEvent.click(screen.getByLabelText(/^Packing/));
    await closed;
    expect(nav.page).toHaveBeenCalledWith("packing");
  });

  it("shows the lists in a narrow tile", async () => {
    const { view } = mount(200, 500);
    await view.findByText("Links out 2");
    expect(view.getByText("Linked from 0")).toBeTruthy();
  });
});

describe("link index", () => {
  it("keeps nothing a catch-up still running at sign-out opened", async () => {
    const server = fakeServer();
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const store = new Store(storage, { fetch: server.fetch });
    await store.refresh();
    let answer!: () => void;
    const stamped = new Promise<void>((r) => { answer = r; });
    const source = {
      key: "aquamarine/calendar_events", path: "/records", extensionId: "aquamarine", collection: "calendar_events",
      api: { get: async (_: string, query: Record<string, string>) => query.stamps ? (await stamped, [{ id: "e1", updated_at: "1" }]) : [{ id: "e1", ciphertext: "x", key_version: 1 }] },
      keys: { openAll: async (rows: object[]) => rows.map((r) => ({ ...r, data: { title: "Dinner" } })) },
      entry: (_: string, data: Record<string, unknown>) => ({ refs: ["aquamarine/note-n"], target: "aquamarine/event-e1", label: String(data.title) })
    } as unknown as IndexSource;
    const looking = linkIndexFor(store).linking(source, "aquamarine/note-n");
    await store.signOut();
    answer();
    await looking;
    const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i)!);
    expect(keys.filter((k) => k.startsWith("link_index:"))).toEqual([]);
  });
});
