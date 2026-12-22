// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "solid-js/web";
import { ActionArgs } from "../src/screens/ai_args";
import { AiRunView } from "../src/screens/ai_bar";
import type { Store } from "../src/store";
import type { AiAction, AiRun } from "../src/types";

const action = (tool: string, args: Record<string, unknown>, more: Partial<AiAction> = {}): AiAction => ({
  id: "a1", tool, summary: "", arguments: args, status: "proposed", error: null, remote: false, server: null, undoable: true, client: null, created_at: "2026-12-13T09:00:00Z", ...more
});
const daily = { id: "p1", title: "2026-12-13", body: "# 13 December\n\n- Buy milk" };
const store = {
  pages: new Map([[daily.id, daily]]),
  today: { date: "2026-12-13" },
  logContext: (title: string) => ({ today: "2026-12-13", order: "dmy", title })
} as unknown as Store;

function show(a: AiAction) {
  const el = document.createElement("div");
  render(() => <ActionArgs action={a} store={store} />, el);
  return {
    added: [...el.querySelectorAll("ins")].map((n) => n.textContent),
    removed: [...el.querySelectorAll("del")].map((n) => n.textContent),
    diff: el.querySelector(".ai-diff")?.textContent ?? null,
    names: [...el.querySelectorAll("dt")].map((n) => n.textContent),
    values: [...el.querySelectorAll("dd")].map((n) => n.textContent)
  };
}

describe("a proposed change's details", () => {
  it("shows a line added to a note as an addition after what the note holds", () => {
    const { added, diff, names } = show(action("notes_append", { id: "p1", text: "- Call mum about xmas plans" }));
    expect(added.join("")).toContain("- Call mum about xmas plans");
    expect(diff).toContain("- Buy milk");
    expect(names).toEqual([]);
  });

  it("shows only the new text once the note already holds it, or for a section or a daily note by date", () => {
    for (const a of [
      action("notes_append", { id: "p1", text: "- Call mum" }, { status: "applied" }),
      action("notes_replace_section", { id: "p1", heading: "Health", text: "- Call mum" }),
      action("notes_append", { date: "today", text: "- Call mum" })
    ]) {
      const { added, removed, diff } = show(a);
      expect(added.join("")).toBe("- Call mum");
      expect(removed).toEqual([]);
      expect(diff).not.toContain("Buy milk");
    }
  });

  it("shows only the entries a section lacks as added", () => {
    const { added, diff } = show(action("notes_upsert", { id: "p1", section: "13 December", entries: ["Buy milk", "Call mum"] }));
    expect(added.join("")).toContain("- Call mum");
    expect(added.join("")).not.toContain("milk");
    expect(diff).toContain("- Buy milk");
  });

  it("lists a change sent to another server exactly as sent", () => {
    const { diff, names } = show(action("notes_append", { id: "p1", text: "- Call mum" }, { remote: true, server: "Work" }));
    expect(diff).toBeNull();
    expect(names).toEqual(["id", "text"]);
  });

  it("shows an edit to a note as what it removes and adds", () => {
    const { added, removed } = show(action("notes_update", { id: "p1", body: "# 13 December\n\n- Buy bread" }));
    expect(removed.join("")).toContain("milk");
    expect(added.join("")).toContain("bread");
  });

  it("lists the arguments of a change to anything other than a note's text or a task, without ids or ISO dates", () => {
    const { diff, names, values } = show(action("events_create", { title: "Dentist", starts_on: "2026-12-14", calendar_id: "c1" }));
    expect(diff).toBeNull();
    expect(names).toEqual(["title", "starts_on"]);
    expect(values).toEqual(["Dentist", "tomorrow"]);
  });

  it("have a fold in a past run only when there is something in it", () => {
    const actions = [
      action("notes_archive", { id: "p1" }),
      action("tasks_create", { title: "Call mum" }),
      action("notes_create", { title: "Trip", body: "" }),
      action("notes_append", { id: "p1", text: "- Call mum" }),
      action("tasks_update", { id: "t1", due_on: "2026-12-14" }),
      action("notes_archive", { id: "p1" }, { remote: true, server: "Work" })
    ];
    const run: AiRun = { id: "r1", conversation_id: "c1", prompt: "", reply: null, status: "done", error: null, question: null, actions, created_at: "2026-12-13T09:00:00Z" };
    const el = document.createElement("div");
    render(() => <AiRunView run={run} />, el);
    expect([...el.querySelectorAll(".ai-actions > li")].map((li) => li.querySelector("summary")?.textContent ?? null))
      .toEqual([null, null, "Details", "Details", "Details", "Sent to Work"]);
  });
});
