// @vitest-environment jsdom
import { describe, it, expect, vi, onTestFinished } from "vitest";
import { render } from "solid-js/web";
import { FilterButton } from "../src/ui/filter-button";

function mount(count: number) {
  const root = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <FilterButton count={count} expanded={false} onClick={() => {}} />, root);
  onTestFinished(() => { dispose(); root.remove(); });
  return root.querySelector<HTMLButtonElement>("button.filter-btn")!;
}

describe("FilterButton", () => {
  it.each([
    [1, "1 filter on"],
    [3, "3 filters on"]
  ])("shows a dot for %i set and gives the number on hover and in its name", (count, words) => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); document.querySelector(".tip")?.remove(); });
    const button = mount(count);
    expect(button.querySelector(".presence-dot")).not.toBeNull();
    expect(button.textContent).toBe("Filter");
    expect(button.getAttribute("aria-label")).toBe(`Filters, ${words}`);
    const enter = new Event("pointerenter");
    Object.defineProperty(enter, "pointerType", { value: "mouse" });
    button.dispatchEvent(enter);
    vi.advanceTimersByTime(300);
    expect(document.querySelector(".tip")?.textContent).toBe(words);
  });

  it("shows no dot and no tooltip with no filter set", () => {
    const button = mount(0);
    expect(button.querySelector(".presence-dot")).toBeNull();
    expect(button.getAttribute("aria-label")).toBe("Filters");
  });
});
