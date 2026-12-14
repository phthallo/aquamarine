// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "solid-js/web";
import { ActionArgs } from "../src/screens/ai_args";
import type { Store } from "../src/store";
import type { AiAction } from "../src/types";

const action = (tool: string, args: Record<string, unknown>): AiAction => ({
  id: "a1", tool, summary: "", arguments: args, status: "proposed", error: null, remote: false, server: null, undoable: true, client: null, created_at: "2026-12-13T09:00:00Z"
});
const daily = { id: "p1", title: "2026-12-13", body: "# 13 December\n\n- Buy milk" };
const store = { pages: new Map([[daily.id, daily]]), pageByTitle: (t: string) => (t === daily.title ? daily : null) } as unknown as Store;

function show(a: AiAction) {
  const el = document.createElement("div");
  render(() => <ActionArgs action={a} store={store} />, el);
  return {
    added: [...el.querySelectorAll("ins")].map((n) => n.textContent),
    removed: [...el.querySelectorAll("del")].map((n) => n.textContent),
    diff: el.querySelector(".ai-diff")?.textContent ?? null,
    names: [...el.querySelectorAll("dt")].map((n) => n.textContent)
  };
}

describe("a proposed change's details", () => {
  it("shows a line added to a daily note as an addition after what the note holds", () => {
    const { added, diff, names } = show(action("notes_append", { date: "2026-12-13", text: "- Call mum about xmas plans" }));
    expect(added.join("")).toContain("- Call mum about xmas plans");
    expect(diff).toContain("- Buy milk");
    expect(names).toEqual(["date"]);
  });

  it("shows an edit to a note as what it removes and adds", () => {
    const { added, removed } = show(action("notes_update", { id: "p1", body: "# 13 December\n\n- Buy bread" }));
    expect(removed.join("")).toContain("milk");
    expect(added.join("")).toContain("bread");
  });

  it("lists the arguments of a change to anything other than a note's text", () => {
    const { diff, names } = show(action("tasks_create", { title: "Call mum", due_on: "2026-12-14" }));
    expect(diff).toBeNull();
    expect(names).toEqual(["title", "due_on"]);
  });
});
