import { describe, it, expect } from "vitest";
import { pagePathOf } from "../src/screens/path_crumbs";
import type { Page } from "../src/types";

const pages = (list: Partial<Page>[]) => new Map(list.map((p) => [p.id!, { title: "", body: "", parent_id: null, ...p } as Page]));

describe("a note's path in the workspace folder", () => {
  it.each([
    ["a note at the top", [{ id: "n", title: "Plan" }], "Plan.md", []],
    ["a canvas", [{ id: "n", title: "Board", kind: "canvas" }], "Board.canvas", []],
    ["characters a file name can't hold", [{ id: "n", title: "a/b: c?" }], "a-b- c-.md", []],
    ["an untitled note", [{ id: "n", title: "" }], "Untitled.md", []],
    ["folders, with sections left out", [
      { id: "s", title: "Areas", kind: "section" },
      { id: "f", title: "Work", kind: "folder", parent_id: "s" },
      { id: "g", title: "Q1", kind: "folder", parent_id: "f" },
      { id: "n", title: "Plan", parent_id: "g" }
    ], "Work/Q1/Plan.md", ["Work", "Q1"]],
    ["a note inside another note", [{ id: "p", title: "Trip" }, { id: "n", title: "Packing", parent_id: "p" }], "Trip/Packing.md", ["Trip"]]
  ] as const)("%s", (_name, list, rel, folders) => {
    const path = pagePathOf(pages(list as unknown as Partial<Page>[]), "n")!;
    expect(path.rel).toBe(rel);
    expect(path.folders.map((f) => f.name)).toEqual(folders);
  });

  it("has none for a folder, a section or a page it doesn't know", () => {
    const map = pages([{ id: "f", title: "Work", kind: "folder" }, { id: "s", title: "Areas", kind: "section" }]);
    expect([pagePathOf(map, "f"), pagePathOf(map, "s"), pagePathOf(map, "x")]).toEqual([null, null, null]);
  });
});
