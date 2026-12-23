// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { Tabs, type TabItem } from "../src/ui/tabs";

afterEach(cleanup);

function boot(items: TabItem[], first: string) {
  const [value, setValue] = createSignal(first);
  const chosen: [string, boolean][] = [];
  render(() => <Tabs id="t" label="Page" items={items} value={value()} onChange={(id, { replace }) => { chosen.push([id, replace]); setValue(id); }} />);
  return chosen;
}

describe("Tabs", () => {
  it("chooses with the arrow keys, Home and End, past disabled tabs, and keeps one tab stop", () => {
    const chosen = boot([{ id: "a", label: "All" }, { id: "b", label: "Books", disabled: true }, { id: "c", label: "Courses" }, { id: "d", label: "Drafts" }], "a");
    const steps: [string, string][] = [["ArrowRight", "Courses"], ["End", "Drafts"], ["ArrowRight", "All"], ["ArrowLeft", "Drafts"], ["Home", "All"]];
    screen.getByRole("tab", { name: "All" }).focus();
    for (const [key, name] of steps) {
      fireEvent.keyDown(document.activeElement!, { key });
      const tab = screen.getByRole("tab", { name, selected: true });
      expect(document.activeElement).toBe(tab);
      expect(screen.getAllByRole("tab").filter((t) => t.tabIndex === 0)).toEqual([tab]);
    }
    // An arrow key replaces the step in the history; a click adds one.
    fireEvent.click(screen.getByRole("tab", { name: "Courses" }));
    expect(chosen).toEqual([["c", true], ["d", true], ["a", true], ["d", true], ["a", true], ["c", false]]);
  });

  it("says what a dot stands for in the tab's name", () => {
    boot([{ id: "w", label: "Waiting", dot: 3 }, { id: "c", label: "Changes", dot: 0 }], "c");
    expect(screen.getAllByRole("tab").map((t) => t.getAttribute("aria-label") ?? t.textContent)).toEqual(["Waiting, 3", "Changes"]);
  });
});
