import { afterEach, describe, it, expect } from "vitest";
import { clearNote, notice } from "../src/notify";

afterEach(() => clearNote());

describe("the note's element", () => {
  it("uses the one index.html puts first in the body", () => {
    document.body.innerHTML = `<div id="note" role="region" aria-label="Message" hidden></div><div id="app"></div>`;
    const kept = document.getElementById("note");
    notice({ text: "Task done", action: { label: "Undo", run() {} } });
    expect(document.querySelectorAll("#note")).toHaveLength(1);
    expect(document.body.firstElementChild).toBe(kept);
    expect(kept!.hidden).toBe(false);
    expect(kept!.textContent).toContain("Task done");
  });
});
