// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

// jsdom has no layout, so this is one of a phone 390px wide: two tiles to a
// line, or all of them on the one line.
describe("Tiles on a phone", () => {
  const WIDTH = 390, TILE = 150, STEP = 158;
  let touch = true;
  const root = document.documentElement;
  const style = document.createElement("style");
  style.textContent = '[role="tablist"] { display: grid; }';

  beforeEach(() => {
    touch = true;
    root.dataset.phone = "on";
    document.head.append(style);
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(pointer: coarse)" && touch, addEventListener() {}, removeEventListener() {} }));
    const at = (el: HTMLElement) => [...el.parentElement!.children].indexOf(el);
    const isTab = (el: Element) => el.getAttribute("role") === "tab";
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(WIDTH);
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) { return this.children.length * STEP; });
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return isTab(this) ? Math.floor(at(this) / 2) * 52 : 0; });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return isTab(this) ? new DOMRect(at(this) * STEP - this.parentElement!.scrollLeft, 0, TILE, 44) : new DOMRect(0, 0, WIDTH, 44);
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    style.remove();
    delete root.dataset.phone;
    delete root.dataset.eink;
  });

  const tiles = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `t${i}`, label: `Tile ${i}` }));
  const oneLine = () => "oneLine" in screen.getByRole("tablist").parentElement!.dataset;

  it("take one line only past two lines, with a finger, and off e-ink", () => {
    const line = (count: number) => {
      boot(tiles(count), "t0");
      const is = oneLine();
      cleanup();
      return is;
    };
    expect([line(4), line(5)]).toEqual([false, true]);
    touch = false;
    expect(line(5)).toBe(false);
    touch = true;
    root.dataset.eink = "on";
    expect(line(5)).toBe(false);
  });

  it("stay where they were scrolled by hand until another one is chosen", async () => {
    const [items, setItems] = createSignal<TabItem[]>(tiles(9));
    const [value, setValue] = createSignal("t0");
    render(() => <Tabs id="t" label="Scrolled" items={items()} value={value()} onChange={setValue} />);
    const list = screen.getByRole("tablist");
    const last = () => screen.getByRole("tab", { name: /^Tile 8/ }).getBoundingClientRect();
    list.scrollLeft = 300;
    fireEvent.scroll(list);
    setItems((all) => all.map((t) => ({ ...t, count: 2 })));
    await new Promise((r) => setTimeout(r));
    expect([oneLine(), list.scrollLeft]).toEqual([true, 300]);
    expect(last().left).toBeGreaterThan(WIDTH);
    setValue("t8");
    await vi.waitFor(() => expect(last().right).toBeLessThanOrEqual(WIDTH));
  });
});
