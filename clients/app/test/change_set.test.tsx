// @vitest-environment jsdom
import { describe, it, expect, onTestFinished } from "vitest";
import { render } from "solid-js/web";
import { ChangeSet } from "../src/ui/change-set";
import { countLabel, kindSummary, rowLabel, summaryText } from "../src/ai_session";
import type { AiAction } from "../src/types";

const task = (id: string, title: string) => ({ id, run_id: "r1", tool: "tasks_create", summary: `Add task “${title}”`, arguments: { title }, status: "proposed" }) as unknown as AiAction;

function buttons(actions: AiAction[]) {
  const el = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <ChangeSet label="Changes" actions={actions} decide={() => {}} item={(a, tick) => <li>{tick}{a.summary}</li>} />, el);
  onTestFinished(() => { dispose(); el.remove(); });
  return [...el.querySelectorAll(".uc-decide button")].map((b) => b.textContent);
}

describe("ChangeSet", () => {
  // A set of one read "Dismiss all", as the AI bar showed it.
  it("names its buttons for one change or for all", () => {
    expect(buttons([task("a1", "Call the bank")])).toEqual(["Add", "Dismiss"]);
    expect(buttons([task("a1", "Call the bank"), task("a2", "Pay rent")])).toEqual(["Add all", "Dismiss all"]);
  });

  // One new person read "1 people".
  it("counts an extension's records by what they are", () => {
    const words = (summary: string, n: number) => {
      const actions = Array.from({ length: n }, (_, i) => ({ id: `x${i}`, tool: "x_add", summary, arguments: {}, status: "proposed" }) as unknown as AiAction);
      return [countLabel(actions), kindSummary(actions, true)];
    };
    expect(words("People: add “Ben”", 1)).toEqual(["1 person", "Added a person"]);
    expect(words("People: add “Ben”", 8)).toEqual(["8 people", "Added 8 people"]);
    expect(words("People: log interaction “2026-12-18”", 1)).toEqual(["1 interaction", "Logged an interaction"]);
    expect(words("Study: courses add “Biology”", 2)).toEqual(["2 courses", "Added 2 courses"]);
    expect(words("Organisations and places: add “Corner cafe”", 1)).toEqual(["1 record", "Added a record"]);
    expect(words("People: add (end-to-end encrypted record)", 2)).toEqual(["2 people", "Added 2 people"]);
  });

  // It read "People: update interaction “…”".
  it("says an extension's change as a sentence, and keeps a summary it has no words for", () => {
    const text = (summary: string, more = {}) => summaryText({ id: "x", tool: "x_tool", summary, arguments: {}, status: "proposed", ...more } as unknown as AiAction);
    expect(text("People: update interaction “Priya Raman, 22 Dec: date to 21 Dec”")).toBe("Change interaction “Priya Raman, 22 Dec: date to 21 Dec”");
    expect(text("Study: courses add “Biology: an introduction”")).toBe("Add course “Biology: an introduction”");
    for (const kept of ["Organisations and places: update “Corner cafe: phone”", "People: update (end-to-end encrypted record)"]) expect(text(kept)).toBe(kept);
    expect(text("Linear: update issue “Login”", { remote: true })).toBe("Linear: update issue “Login”");
  });

  // An edit of a daily note read only "18 Dec".
  it("says in a daily note's row what changes, and names other rows by their record", () => {
    const row = (tool: string, summary: string) => rowLabel({ id: "x", tool, summary, arguments: {}, status: "proposed" } as unknown as AiAction);
    expect(row("notes_update", "Edit “2026-12-18”: − 1 line")).toMatch(/^Edit “18 Dec[^”]*”: − 1 line$/);
    expect(row("notes_append", "Add to “2026-12-18”")).toMatch(/^Add to “18 Dec[^”]*”$/);
    expect(row("notes_upsert", "Add entries to “2026-12-18”: “Journal”")).toMatch(/^Add entries to “18 Dec[^”]*”: “Journal”$/);
    expect(row("notes_update", "Edit “Trip”: − 1 line")).toBe("Trip");
    expect(row("notes_update", "Edit “Backup 2026-12-18”: − 1 line")).toBe("Backup 2026-12-18");
    expect(row("people_log_interaction", "People: log interaction “2026-12-18”")).toMatch(/^Interaction on 18 Dec/);
  });
});
