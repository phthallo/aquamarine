// Ask in place (G38): the blocks a selection spans, as the server counts
// them, and where an agent's new text waits.
import { describe, it, expect } from "vitest";
import { selectedBlocks } from "../src/agent_tasks";
import { markBlocks, suggestionActions, type Mark } from "../src/editor/marks";

const NOTE = "---\ntags: trip\n---\n# Venue\n\nWe need a **hall** for\n60 people.\n\n- Hall B: free\n- Hall C: booked\n\nBudget next.";

describe("ask in place", () => {
  it.each([
    ["shown text from the rich editor", "need a hall for 60", { from: 1, to: 1 }],
    ["shown text over two blocks", "60 people.\nHall B: free", { from: 1, to: 2 }],
    ["Markdown from the source editor", "We need a **hall** for\n60 people.\n\n- Hall B: free", { from: 1, to: 2 }],
    ["a heading", "Venue", { from: 0, to: 0 }],
  ])("finds the blocks of %s", (_, text, range) => {
    expect(selectedBlocks(NOTE, text)).toEqual(range);
  });

  it("finds none for text the note no longer has", () => {
    expect(selectedBlocks(NOTE, "Hall D")).toBeNull();
  });

  it("puts new text by the line it goes below, with Insert below", () => {
    const mark: Mark = {
      id: "1", run_id: "r", kind: "suggestion", status: "proposed", tool: "notes_insert_after", summary: "Add to Trip",
      arguments: { id: "p", after: "- Hall B: free", text: "Ask about parking." }, before: null, depends_on: [],
      at: "2026-12-20T02:14:00Z", seen: false, writer: { kind: "agent", name: "Writer" }
    };
    expect(markBlocks(NOTE, [mark]).map((b) => b.text)).toEqual(["Hall B: free Hall C: booked"]);
    expect(suggestionActions(mark).accept).toBe("Insert below");
  });
});
