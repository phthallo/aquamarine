// @vitest-environment jsdom
// Spring-loading: a drag that rests on a target (a closed folder, a tab)
// for a while lets it open.
import { describe, it, expect, afterEach, vi } from "vitest";
import { begin, dropTarget, end } from "../src/dnd";

afterEach(() => {
  end();
  document.body.replaceChildren();
  vi.useRealTimers();
});

function folder() {
  const el = document.createElement("div");
  document.body.append(el);
  const rest = vi.fn();
  dropTarget(el, { accepts: () => true, over: () => {}, leave: () => {}, drop: () => {}, rest });
  const over = (x: number) => el.dispatchEvent(Object.assign(new MouseEvent("pointermove", { clientX: x, clientY: 10, bubbles: true }), { pointerId: 1 }));
  return { rest, over };
}

async function dragging() {
  begin({ type: "page", page_id: "p1" }, "Note", null, 1);
  // The rest timer lives in the touch layer, which the drag loads.
  await import("../src/ui/press");
  await new Promise((r) => setTimeout(r));
  vi.useFakeTimers();
}

describe("spring-loading", () => {
  it("opens a target the drag rests on for 700 ms", async () => {
    await dragging();
    const { rest, over } = folder();
    over(10);
    vi.advanceTimersByTime(699);
    expect(rest).not.toHaveBeenCalled();
    over(14);
    vi.advanceTimersByTime(1);
    expect(rest).toHaveBeenCalledOnce();
  });

  it("starts over when the drag moves on more than 8 px, and never fires once the drag ends", async () => {
    await dragging();
    const { rest, over } = folder();
    over(10);
    vi.advanceTimersByTime(500);
    over(40);
    vi.advanceTimersByTime(500);
    expect(rest).not.toHaveBeenCalled();
    end();
    vi.advanceTimersByTime(1000);
    expect(rest).not.toHaveBeenCalled();
  });
});
