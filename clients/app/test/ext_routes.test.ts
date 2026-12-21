import { describe, it, expect, beforeAll } from "vitest";
import { extensionViewsFrom, parseExtRoute, sameExtView, viewRoute } from "../src/ext_routes";
import { currentRoute } from "../src/merged_routes";

const VIEWS: Record<string, string[]> = {
  recipes: ["recipes"],
  goals: ["goals", "time"],
  // One view, not named after the extension.
  probe: ["books"],
  // Two views, neither named after the extension.
  shelf: ["books", "films"]
};

beforeAll(() => extensionViewsFrom((id) => VIEWS[id] ?? []));

describe("extension view addresses", () => {
  it("leave the main view's id out and keep any other view's", () => {
    const cases: [Parameters<typeof viewRoute>, string][] = [
      [["recipes", "recipes"], "ext/recipes"],
      [["recipes", "recipes", "r1"], "ext/recipes/r1"],
      [["recipes", "recipes", "r1/edit"], "ext/recipes/r1/edit"],
      [["goals", "goals"], "ext/goals"],
      [["goals", "time"], "ext/goals/time"],
      [["goals", "time", "week"], "ext/goals/time/week"],
      // A path that starts with a view's id would read as that view.
      [["goals", "goals", "time"], "ext/goals/goals/time"],
      [["probe", "books", "b1"], "ext/probe/b1"],
      [["shelf", "books"], "ext/shelf/books"],
      [["shelf", "films", "f1"], "ext/shelf/films/f1"]
    ];
    for (const [args, want] of cases) {
      expect(viewRoute(...args), args.join(" ")).toBe(want);
      expect(parseExtRoute(want), want).toEqual({ extensionId: args[0], viewId: args[1], path: args[2] ?? "" });
    }
  });

  it("move old links that repeat the main view to the short form, records and saved tabs included", () => {
    const cases: [string, string][] = [
      ["ext/recipes/recipes", "ext/recipes"],
      ["ext/recipes/recipes/r1", "ext/recipes/r1"],
      ["ext/recipes/recipes/new", "ext/recipes/new"],
      ["ext/probe/books/b1", "ext/probe/b1"],
      ["ext/goals/time", "ext/goals/time"],
      ["ext/shelf/books/b1", "ext/shelf/books/b1"],
      // Before an extension's views are known, the view named after it is its main view.
      ["ext/people/people/p1", "ext/people/p1"]
    ];
    for (const [old, want] of cases) expect(currentRoute(old).route, old).toBe(want);
  });

  it("tell a record of the main view from another view, for the sidebar's active link", () => {
    expect(sameExtView("ext/recipes/r1", "ext/recipes")).toBe(true);
    expect(sameExtView("ext/goals/time", "ext/goals")).toBe(false);
    expect(sameExtView("ext/goals/time/week", "ext/goals/time")).toBe(true);
  });
});
