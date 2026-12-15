// @vitest-environment jsdom
// A task made from a journal entry opens its daily note at that entry, in a
// workspace of one and in a shared one, where the stamp names the writer.
import { describe, it, expect, vi, afterEach } from "vitest";
import { openJournalEntry } from "../src/journal_link";

const frames = () => new Promise((r) => setTimeout(r, 50));

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("opening a task's journal entry", () => {
  it.each([
    ["a stamp with only the time", "09:05", "made bread", true],
    ["a stamp with the writer's name", "09:05 · Ben", "made bread", true],
    ["a later entry whose seconds follow the minute", "09:05:30 · Ben", "fed the cat", false]
  ])("in the rich editor, %s", async (_, stamp, text, found) => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    document.body.innerHTML = `<div class="ProseMirror"><p><strong>${stamp}</strong> ${text}</p></div>`;
    openJournalEntry(() => {}, "p1", "09:05");
    await frames();
    expect(document.querySelector("p")!.classList.contains("entry-flash")).toBe(found);
  });
});
