import { describe, it, expect } from "vitest";
import { matchTitles } from "../src/editor/note_titles";

describe("matchTitles", () => {
  const notes = [{ title: "Trip" }, { title: "2026-11-21" }, { title: "Nov plans" }];

  // A daily note is found by its ISO title and by the date as rows show it.
  it.each([
    ["2026-11", ["2026-11-21"]],
    ["21 nov", ["2026-11-21"]],
    ["nov", ["Nov plans", "2026-11-21"]]
  ])("finds %j", (query, titles) => {
    expect(matchTitles(notes, query).map((n) => n.title)).toEqual(titles);
  });
});
