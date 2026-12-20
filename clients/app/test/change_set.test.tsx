// @vitest-environment jsdom
import { describe, it, expect, onTestFinished } from "vitest";
import { render } from "solid-js/web";
import { ChangeSet } from "../src/ui/change-set";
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
});
