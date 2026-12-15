// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { begin, end } from "../src/dnd";

afterEach(() => {
  end();
  vi.restoreAllMocks();
});

// jsdom lays nothing out: the window is 800 by 600 and the label 200 by 24.
function window800x600() {
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(24);
}
const move = (x: number, y: number) => window.dispatchEvent(new MouseEvent("pointermove", { clientX: x, clientY: y }));
const ghost = () => document.querySelector<HTMLElement>(".drag-ghost")!.style.transform;

describe("drag preview", () => {
  it("follows the pointer and moves to its other side near the window's edges", () => {
    window800x600();
    begin({ type: "route", route: "today" }, "Today");
    move(100, 100);
    expect(ghost()).toBe("translate(112px, 112px)");
    move(780, 590);
    expect(ghost()).toBe("translate(568px, 554px)");
  });
});
