import { describe, expect, it } from "vitest";
import { answerCardText, cardsContext } from "../src/canvas/ai";
import type { Canvas, CanvasNode } from "../src/canvas/model";

const at = { x: 0, y: 0, width: 240, height: 120 };
const canvas = (...nodes: Array<Omit<CanvasNode, "x" | "y" | "width" | "height">>): Canvas =>
  ({ nodes: nodes.map((n) => ({ ...at, ...n })) as CanvasNode[], edges: [] });

describe("cardsContext", () => {
  it.each([
    ["a task card", { id: "a", type: "text", text: "[Water the fig](aquamarine:aquamarine/task-t1)" }, { task_ids: ["t1"] }, "Water the fig"],
    ["an event card", { id: "a", type: "text", text: " [Dentist](aquamarine:aquamarine/event-e1)\n" }, { event_ids: ["e1"] }, "Dentist"],
    ["a project card", { id: "a", type: "text", text: "[Garden](aquamarine:aquamarine/project-p1)" }, { project_ids: ["p1"] }, "Garden"],
    ["a note card by its page id", { id: "a", type: "file", file: "Plans/Trip.md", x_aquamarine_page: "n1" }, { page_ids: ["n1"] }, "Trip"],
    ["a note card by its path", { id: "a", type: "file", file: "Plans/Found.md" }, { page_ids: ["n2"] }, "Found"],
    ["a routine card, which has no context list", { id: "a", type: "text", text: "[Morning](aquamarine:aquamarine/routine-r1)" }, { selection: "Morning" }, "Morning"],
    ["a person card as its record, by the collection its extension's claim names", { id: "a", type: "text", text: "[@Anna \\[work\\]](aquamarine:people/abc)" }, { records: ["people/people/abc"], labels: { "people/people/abc": "@Anna [work]" } }, "@Anna [work]"],
    ["a record of an extension that is off, as its label", { id: "a", type: "text", text: "[Fig tree](aquamarine:garden/g1)" }, { selection: "Fig tree" }, "Fig tree"],
    ["text with a link among other words", { id: "a", type: "text", text: "Ask  [Anna](aquamarine:people/abc)\nabout it" }, { selection: "Ask [Anna](aquamarine:people/abc) about it" }, "Ask [Anna](aquamarine:people/abc) about it"],
    ["a group", { id: "a", type: "group", label: "Autumn" }, { selection: "Autumn" }, "Autumn"],
    ["a web link", { id: "a", type: "link", url: "https://example.com/a" }, { selection: "https://example.com/a" }, "https://example.com/a"],
    ["an attachment", { id: "a", type: "file", file: "files/photo.png" }, { selection: "files/photo.png" }, "files/photo.png"]
  ] as const)("sends %s", (_name, node, context, label) => {
    const found = cardsContext(canvas(node as never), ["a"], {
      pageIdFor: (path) => (path === "Plans/Found.md" ? "n2" : null),
      collectionOf: (extensionId) => (extensionId === "people" ? "people" : null)
    });
    expect(found).toEqual({ context, label });
  });

  it("cuts a long text card to its first 200 characters", () => {
    const { context } = cardsContext(canvas({ id: "a", type: "text", text: "word ".repeat(100) }), ["a"]);
    expect(context.selection).toHaveLength(200);
    expect(context.selection!.endsWith("…")).toBe(true);
  });

  it("sends picked cards in the order picked, each record once, and names the first with a count", () => {
    const board = canvas(
      { id: "a", type: "text", text: "[Water the fig](aquamarine:aquamarine/task-t1)" },
      { id: "b", type: "text", text: "Bring the hose" },
      { id: "c", type: "text", text: "[Fig again](aquamarine:aquamarine/task-t1)" },
      { id: "d", type: "text", text: "[Weed](aquamarine:aquamarine/task-t2)" },
      { id: "e", type: "group", label: "Unpicked" }
    );
    expect(cardsContext(board, ["b", "d", "a", "c", "gone"])).toEqual({
      context: { selection: "Bring the hose", task_ids: ["t2", "t1"] },
      label: "Bring the hose and 3 more"
    });
  });

  it("sends nothing for cards with nothing to say", () => {
    expect(cardsContext(canvas({ id: "a", type: "group" }, { id: "b", type: "text", text: "  " }), ["a", "b"])).toEqual({ context: {}, label: "Canvas" });
  });
});

describe("answerCardText", () => {
  it.each([
    ["puts the question in bold above the answer", "When is the fair?", "On *Saturday*.\n", "**When is the fair?**\n\nOn *Saturday*."],
    ["keeps the question's Markdown characters as text", "Is 2*3 [x] _ok_?", "Yes.", "**Is 2\\*3 \\[x\\] \\_ok\\_?**\n\nYes."],
    ["leaves the bold line out with no question", "  ", "Yes.", "Yes."]
  ])("%s", (_name, question, answer, text) => {
    expect(answerCardText(question, answer)).toBe(text);
  });
});
