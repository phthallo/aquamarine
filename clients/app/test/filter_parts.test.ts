import { describe, it, expect } from "vitest";
import { filterChips, pickParts, readChip, taskParts, type FilterPart } from "../src/views/generic/filter_parts";

// A live list keeps its filter as these words, so a choice whose words read
// back as another, or as none, would change what the list shows.
const byField = (all: FilterPart[]) => all.map((part) => [part.key, part] as const);
const tasks = taskParts({ projects: [{ id: "p1", name: "Craft fair" }, { id: "p2", name: "Craft fair 2027" }], tags: ["garden", "Overdue"] });
const records = pickParts([
  { id: "format", label: "Format", type: "choice", options: [{ value: "cd", label: "Disc" }, { value: "lp", label: "Record" }] },
  { id: "owned", label: "Owned", type: "boolean" }
], ["garden"]);

describe("the words of a filter's chips", () => {
  it.each([...byField(tasks), ...byField(records)])("read back as the choice they stand for: %s", (key, part) => {
    if (key === "by") return;
    const parts = records.includes(part) ? records : tasks;
    for (const [value] of part.choices.filter(([v]) => v && v !== "all")) {
      const chips = filterChips(parts, { [key]: value, ...(key === "when" && { by: "due" }) });
      expect(chips.map((c) => readChip(parts, c.words))).toEqual([expect.objectContaining(key === "when" ? { when: value, by: "due" } : { [key]: value })]);
    }
  });

  it("read back dates and typed text", () => {
    for (const days of [{ from: "2027-01-04", to: "2027-01-09" }, { from: "2027-01-04", to: "" }, { from: "", to: "2027-01-09" }]) {
      for (const by of ["", "due"]) {
        const filter = { when: "", ...days, by };
        expect(filterChips(tasks, filter).map((c) => readChip(tasks, c.words))).toEqual([filter]);
      }
    }
    expect(readChip(tasks, "Contains: Tag: garden")).toEqual({ text: "Tag: garden" });
  });

  it("read as nothing when two choices have them, or none does", () => {
    const twins = taskParts({ projects: [{ id: "p1", name: "Garden" }, { id: "p2", name: "Garden" }] });
    expect(["Project: Garden", "Project: Craft fair", "Someday"].map((words) => readChip(twins, words))).toEqual([null, null, null]);
  });
});
