import { describe, expect, it } from "vitest";
import { fieldsOf, groupItems, VIEW_GROUP_LIMIT } from "../src/views/generic/model.js";
import { chartRows } from "../src/views/generic/view_items";
import type { ViewField } from "../src/views/generic/types";

type Item = { id: string; values: Record<string, unknown> };
const get = (item: Item, key: string) => item.values[key];
const item = (id: string, values: Record<string, unknown>): Item => ({ id, values });
const summary = (groups: { label: string; items: Item[] }[]) => groups.map((g) => `${g.label}:${g.items.map((i) => i.id).join("")}`);

describe("groupItems", () => {
  const stage: ViewField = { id: "stage", label: "Stage", type: "choice", options: [{ value: "idea", label: "Idea" }, { value: "doing", label: "Doing" }, { value: "done", label: "Done" }] };

  it("keeps a choice's options in order, empty ones too, then other values by size, then None", () => {
    const items = [item("a", { stage: "doing" }), item("b", { stage: "parked" }), item("c", {}), item("d", { stage: "late" }), item("e", { stage: "late" })];
    expect(summary(groupItems(items, stage, get))).toEqual(["Idea:", "Doing:a", "Done:", "late:de", "parked:b", "None:c"]);
  });

  it("puts an item with several tags in each tag's group", () => {
    const tags: ViewField = { id: "tags", label: "Tags", type: "tags" };
    const items = [item("a", { tags: ["home", "work"] }), item("b", { tags: ["work"] }), item("c", { tags: [] })];
    expect(summary(groupItems(items, tags, get))).toEqual(["work:ab", "home:a", "None:c"]);
  });

  it("gathers groups past the limit into one Other group", () => {
    const text: ViewField = { id: "city", label: "City", type: "text" };
    const items = Array.from({ length: VIEW_GROUP_LIMIT + 5 }, (_, i) => item(`i${i}`, { city: `c${String(i).padStart(2, "0")}` }));
    const groups = groupItems(items, text, get, { keepEmpty: false });
    expect(groups).toHaveLength(VIEW_GROUP_LIMIT);
    expect(groups.at(-1)).toMatchObject({ label: "Other", other: true });
    expect(groups.at(-1)!.items).toHaveLength(6);
  });
});

describe("chartRows", () => {
  it("counts each group, or sums a number field", () => {
    const [ok] = fieldsOf({ properties: { ok: { type: "boolean" } } });
    const items = [item("a", { ok: true, cost: 5 }), item("b", { ok: true, cost: "2.5" }), item("c", { ok: false, cost: null })];
    const groups = groupItems(items, ok!, get);
    expect(chartRows(groups, null, get)).toEqual([{ key: "true", label: "Yes", value: 2 }, { key: "false", label: "No", value: 1 }]);
    expect(chartRows(groups, { id: "cost", label: "Cost", type: "number" }, get).map((r) => r.value)).toEqual([7.5, 0]);
  });
});
