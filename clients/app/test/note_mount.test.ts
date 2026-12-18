import { afterEach, describe, it, expect, vi } from "vitest";
import { clearNote, notice } from "../src/notify";

afterEach(() => {
  clearNote();
  vi.unstubAllGlobals();
});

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

  it("pushes the app down by its height only on a narrow window, and stops when the window widens or it hides", () => {
    let resized = () => {};
    vi.stubGlobal("ResizeObserver", class { constructor(fn: () => void) { resized = fn; } observe() {} unobserve() {} disconnect() {} });
    const changes: (() => void)[] = [];
    const narrow = { matches: false, addEventListener: (_: string, fn: () => void) => changes.push(fn) };
    vi.stubGlobal("matchMedia", () => narrow);
    const height = () => document.documentElement.style.getPropertyValue("--note-h");

    notice({ text: "Task done", action: { label: "Undo", run() {} } });
    const el = document.getElementById("note")!;
    let tall = 40;
    el.getBoundingClientRect = () => ({ height: tall }) as DOMRect;
    resized();
    expect(height()).toBe("");

    narrow.matches = true;
    for (const fn of changes) fn();
    expect(height()).toBe("40px");

    narrow.matches = false;
    for (const fn of changes) fn();
    expect(height()).toBe("");

    narrow.matches = true;
    for (const fn of changes) fn();
    tall = 0;
    resized();
    expect(height()).toBe("");
  });
});
