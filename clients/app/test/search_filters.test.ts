import { describe, it, expect } from "vitest";
import { filterParams, filterWords, flipped, passes, type SearchFilters } from "../src/search_filters";

// The device answers searches offline with the same rules the server uses
// (crates/aquamarine-contract/tests/cases/workspace.rs, search_filters).
describe("search filters on this device", () => {
  const now = Date.parse("2026-12-03T12:00:00Z");
  const task = (over: object) => ({ tags: ["home"], status: "inbox", updated_at: "2026-12-03T09:00:00Z", ...over });

  it.each<[string, SearchFilters, "pages" | "tasks" | "projects", object, boolean]>([
    ["tag matches any case", { tag: { name: "HOME", not: false } }, "tasks", task({}), true],
    ["not tagged leaves out the tag", { tag: { name: "home", not: true } }, "tasks", task({}), false],
    ["tag leaves out projects", { tag: { name: "home", not: false } }, "projects", {}, false],
    ["open leaves out done tasks", { status: "open" }, "tasks", task({ status: "done" }), false],
    ["status leaves out pages", { status: "done" }, "pages", { tags: [] }, false],
    ["changed today keeps this morning", { updated: "day" }, "tasks", task({}), true],
    ["changed today leaves out last week", { updated: "day" }, "tasks", task({ updated_at: "2026-11-26T09:00:00Z" }), false],
    ["kind leaves out other families", { kind: "pages" }, "tasks", task({}), false],
    ["no filter leaves out archived notes", {}, "pages", { archived_at: "2026-12-01T09:00:00Z" }, false],
    ["archived keeps archived notes", { archived: true }, "pages", { archived_at: "2026-12-01T09:00:00Z" }, true],
    ["archived leaves out tasks", { archived: true }, "tasks", task({}), false]
  ])("%s", (_name, filters, family, record, expected) => {
    expect(passes(filters, family, record, now)).toBe(expected);
  });

  it("asks the server with the parameters it reads", () => {
    expect(filterParams({ kind: "tasks", tag: { name: "work", not: true }, updated: "week", status: "done" }))
      .toEqual({ kind: "tasks", not_tag: "work", updated: "week", status: "done" });
  });

  it("says each filter in words and turns tag and status to their opposite", () => {
    const f: SearchFilters = { tag: { name: "work", not: false }, status: "open", kind: "pages" };
    expect(filterWords(f, "tag")).toBe("Tagged #work");
    expect(filterWords(flipped(f, "tag")!, "tag")).toBe("Not tagged #work");
    expect(filterWords(flipped(f, "status")!, "status")).toBe("Done tasks");
    expect(flipped(f, "kind")).toBeNull();
  });
});
