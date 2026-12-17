// @vitest-environment jsdom
// A drag held at the edge of a scrolling list scrolls it; on e-ink a page
// at a time with a wait between, as each frame would cost a refresh.
import { describe, it, expect, afterEach, vi } from "vitest";
import { begin, end } from "../src/dnd";
import { PAGE_MS } from "../src/ui/press";

afterEach(() => {
  end();
  document.body.replaceChildren();
  delete document.documentElement.dataset.eink;
  vi.useRealTimers();
});

// A list 400 px tall, the only thing under the pointer, as jsdom has no layout.
function list() {
  const el = document.createElement("div");
  el.style.overflowY = "auto";
  document.body.append(el);
  let top = 0;
  Object.defineProperty(el, "scrollTop", { get: () => top, configurable: true });
  el.scrollBy = ((o: ScrollToOptions) => { top += o.top ?? 0; }) as typeof el.scrollBy;
  el.getBoundingClientRect = () => ({ top: 0, bottom: 400, left: 0, right: 300, width: 300, height: 400, x: 0, y: 0, toJSON() {} });
  document.elementFromPoint = () => el;
  return el;
}

async function dragging() {
  begin({ type: "page", page_id: "p1" }, "Note", null, 1);
  await import("../src/ui/press");
  await new Promise((r) => setTimeout(r));
  vi.useFakeTimers();
}

const toBottomEdge = () => window.dispatchEvent(Object.assign(new MouseEvent("pointermove", { clientX: 150, clientY: 396, bubbles: true }), { pointerId: 1 }));

describe("edge scrolling on e-ink", () => {
  it("turns a page at the edge, waits before the next, and stops when the drag ends", async () => {
    document.documentElement.dataset.eink = "on";
    const el = list();
    await dragging();
    toBottomEdge();
    vi.advanceTimersByTime(20);
    expect(el.scrollTop).toBe(352);
    vi.advanceTimersByTime(PAGE_MS - 100);
    expect(el.scrollTop).toBe(352);
    vi.advanceTimersByTime(100);
    expect(el.scrollTop).toBe(704);
    end();
    vi.advanceTimersByTime(PAGE_MS * 3);
    expect(el.scrollTop).toBe(704);
  });

  it("scrolls a little every frame without e-ink", async () => {
    const el = list();
    await dragging();
    toBottomEdge();
    vi.advanceTimersByTime(20);
    const first = el.scrollTop;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThanOrEqual(16);
    vi.advanceTimersByTime(100);
    expect(el.scrollTop).toBeGreaterThan(first);
  });
});
