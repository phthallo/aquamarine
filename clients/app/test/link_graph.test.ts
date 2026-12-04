import { describe, it, expect } from "vitest";
import { Store } from "../src/store";
import { graphAround, MAX_NODES, type LocalGraph } from "../src/link_graph";
import { memoryStorage } from "./fake_server.js";
import type { Page, Task } from "../src/types";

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
      { id: "n", title: "N", body: "[@Anna](aquamarine:people/p1) and [Call](aquamarine:aquamarine/task-t1) and [x](aquamarine:aquamarine/note-m)" },
      { id: "m", title: "M" }
    ], {
      link_index: JSON.stringify({ account: "a1", sources: { "aquamarine/calendar_events": { e9: { at: "1", refs: ["aquamarine/note-n"], target: "aquamarine/event-e9", label: "Sealed dinner" } } } })
    });
    store.tasks.set("t1", { id: "t1", title: "Call the bank", tags: [] } as unknown as Task);
    store.tasks.set("t2", { id: "t2", title: "Read N", tags: [], record_refs: ["aquamarine/note-n"] } as unknown as Task);
    const g = graphAround(store, "n")!;
    expect(g.nodes.filter((n) => n.side === "out").map((n) => [n.kind, n.label])).toEqual([["note", "M"], ["task", "Call the bank"], ["record", "Anna"]]);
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
