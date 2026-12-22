import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noteLinkMarkdown, notePathTitle, proseDates, setLinkStyle } from "../src/note_links";

describe("noteLinkMarkdown", () => {
  const folders: Record<string, string[]> = { "Trip plan": ["Projects", "Japan 2026"], "Q4: plan": ["Work/Old"] };
  afterEach(() => setLinkStyle("wikilink", () => []));

  it("writes wikilinks by default", () => {
    setLinkStyle(undefined, (t) => folders[t] ?? []);
    expect(noteLinkMarkdown("Trip plan")).toBe("[[Trip plan]]");
    expect(noteLinkMarkdown("Trip plan", "the plan")).toBe("[[Trip plan|the plan]]");
    expect(noteLinkMarkdown("Trip plan", "TRIP PLAN")).toBe("[[Trip plan]]");
  });

  it("writes Markdown links to the note's file, which read back as the note", () => {
    setLinkStyle("markdown", (t) => folders[t] ?? []);
    // [title, words, written, the name read back]
    const cases: [string, string | undefined, string, string][] = [
      ["Trip plan", undefined, "[Trip plan](Projects/Japan%202026/Trip%20plan.md)", "Trip plan"],
      ["Trip plan", "the plan", "[the plan](Projects/Japan%202026/Trip%20plan.md)", "Trip plan"],
      ["Report (2)", undefined, "[Report (2)](Report%20%282%29.md)", "Report (2)"],
      ["50% off", "a [b] | c", "[a \\[b\\] \\| c](50%25%20off.md)", "50% off"],
      ["C#", undefined, "[C#](C%23.md)", "C#"],
      ["Q4: plan", undefined, "[Q4: plan](Work-Old/Q4-%20plan.md)", "Q4- plan"],
      ["2026-11-21", undefined, "[2026-11-21](2026-11-21.md)", "2026-11-21"]
    ];
    for (const [title, words, written, name] of cases) {
      expect(noteLinkMarkdown(title, words), title).toBe(written);
      expect(notePathTitle(written.slice(written.lastIndexOf("](") + 2, -1)), title).toBe(name);
    }
  });
});

describe("proseDates", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(2026, 11, 14, 12)); });
  afterEach(() => vi.useRealTimers());

  it.each([
    ["Moved on 2026-11-21.", "Moved on 21 Nov."],
    ["From 2025-12-30 to 2026-01-02", "From 30 Dec 2025 to 2 Jan"],
    ["Run `ls 2026-11-21` first, then 2026-11-21", "Run `ls 2026-11-21` first, then 21 Nov"],
    ["2026-11-21: exam, and 2026-11-21:09", "21 Nov: exam, and 2026-11-21:09"],
    ["See notes/2026-11-21 and 2026-11-21.md", "See notes/2026-11-21 and 2026-11-21.md"],
    ["Stamp 2026-11-21T09:00 and 12026-11-21", "Stamp 2026-11-21T09:00 and 12026-11-21"],
    ["Not a day: 2026-13-01", "Not a day: 2026-13-01"]
  ])("shows %j as %j", (text, shown) => {
    expect(proseDates(text)).toBe(shown);
  });
});
