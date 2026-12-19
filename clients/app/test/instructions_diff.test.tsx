// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "solid-js/web";
import { InstructionsDiff } from "../src/ui/instructions-diff";

const shown = (before: string, after: string) => {
  const root = document.createElement("div");
  const dispose = render(() => <InstructionsDiff before={before} after={after} />, root);
  const lines = [...root.querySelectorAll(".uc-idiff-line")].map((line) => line.textContent);
  dispose();
  return lines;
};

describe("InstructionsDiff", () => {
  it("shows kept lines plain, a replaced line removed then added, and an added rule last", () => {
    expect(shown(
      "Sort the inbox.\nAdd a task for each email.\nTag by sender.",
      "Sort the inbox.\nAdd a task only when asked.\nTag by sender.\n\nPropose fewer of these; 5 were dismissed: new tasks (5).",
    )).toEqual([
      " Sort the inbox.",
      "−Add a task for each email.",
      "+Add a task only when asked.",
      " Tag by sender.",
      "+ ",
      "+Propose fewer of these; 5 were dismissed: new tasks (5).",
    ]);
  });

  it("marks every line of a rewrite", () => {
    expect(shown("Sort.", "Sort mail.")).toEqual(["−Sort.", "+Sort mail."]);
  });
});
