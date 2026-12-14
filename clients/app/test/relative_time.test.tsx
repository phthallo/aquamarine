// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render } from "solid-js/web";
import { fmtRelative } from "../src/format";

afterEach(() => vi.useRealTimers());

describe("relative times", () => {
  it("count up while shown, without anything else redrawing", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 13, 15, 0));
    const edited = new Date(2026, 11, 13, 14, 52).toISOString();
    const el = document.createElement("div");
    const dispose = render(() => <span>Edited {fmtRelative(edited)}</span>, el);
    expect(el.textContent).toBe("Edited 8 min ago");
    vi.advanceTimersByTime(3 * 60_000);
    expect(el.textContent).toBe("Edited 11 min ago");
    dispose();
  });
});
