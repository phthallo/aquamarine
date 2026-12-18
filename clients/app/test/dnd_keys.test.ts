// @vitest-environment jsdom
// The keyboard's drag (src/ui/drag-keys.ts): M picks up the focused
// draggable, arrows step through the places it can land, Space drops it
// there and Escape puts it back, each step said in a live region.
import { afterEach, describe, expect, it, vi } from "vitest";
import { draggable, dropTarget, end, type Payload } from "../src/dnd";

afterEach(() => {
  end();
  document.body.replaceChildren();
});

// jsdom has no layout: each element gets the box a list of 40 px rows would.
function box(el: Element, top: number, height = 40) {
  const rect = { left: 0, top, width: 200, height, right: 200, bottom: top + height, x: 0, y: top, toJSON() {} } as DOMRect;
  el.getBoundingClientRect = () => rect;
  el.getClientRects = () => [rect] as unknown as DOMRectList;
}

// Wires the attributes `draggable` gives a Solid element onto a plain one.
function row(list: HTMLElement, payload: Payload, name: string, top: number) {
  const el = document.createElement("li");
  el.tabIndex = 0;
  el.textContent = name;
  const attrs = draggable(payload, name);
  el.dataset.drag = attrs["data-drag"];
  el.addEventListener("keydown", attrs["on:keydown"]);
  list.append(el);
  box(el, top);
  return el;
}

function list(drop = vi.fn(), leave = vi.fn()) {
  const ul = document.createElement("ul");
  document.body.append(ul);
  box(ul, 0, 120);
  dropTarget(ul, { accepts: (p) => p.type === "task", over: () => {}, leave, drop });
  const rows = ["A", "B", "C"].map((name, i) => row(ul, { type: "task", task_id: name }, name, i * 40));
  return { rows, drop, leave };
}

const said = () => document.querySelector(".drag-keys-live")?.textContent;
const key = (k: string, target: EventTarget = document.activeElement!) => {
  const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
};
// The keyboard drag loads on the first M.
const loaded = () => vi.waitFor(() => expect(said()).toMatch(/^Moving|^Nowhere/));

describe("keyboard drag", () => {
  it("picks up with M, steps through the places, and drops on Space where it points", async () => {
    const { rows, drop } = list();
    rows[0].focus();
    expect(key("m").defaultPrevented).toBe(true);
    await loaded();
    expect(said()).toBe("Moving A. 3 places: arrow keys pick one, Space drops, Escape cancels.");
    key("ArrowDown");
    expect(said()).toBe("Before B, 1 of 3");
    key("End");
    expect(said()).toBe("After C, 3 of 3");
    const space = key(" ");
    expect(drop).toHaveBeenCalledOnce();
    expect(drop.mock.calls[0][0]).toEqual({ type: "task", task_id: "A" });
    // After C: below the middle of the last row.
    expect(drop.mock.calls[0][1].clientY).toBeGreaterThan(80 + 20);
    expect(space.defaultPrevented).toBe(true);
    expect(said()).toBe("Dropped A: After C.");
    // The release of that Space must not also click the focused row.
    const up = new KeyboardEvent("keyup", { key: " ", bubbles: true, cancelable: true });
    rows[0].dispatchEvent(up);
    expect(up.defaultPrevented).toBe(true);
  });

  it("puts the item back on Escape with nothing dropped", async () => {
    const { rows, drop, leave } = list();
    rows[1].focus();
    key("m");
    await loaded();
    key("ArrowUp");
    expect(said()).toBe("After C, 3 of 3");
    key("Escape");
    expect(drop).not.toHaveBeenCalled();
    expect(leave).toHaveBeenCalled();
    expect(said()).toBe("B put back. Nothing moved.");
    // The drag is over: arrows reach the page again.
    expect(key("ArrowDown").defaultPrevented).toBe(false);
  });

  it("says so when nothing on screen takes the item", async () => {
    const ul = document.createElement("ul");
    document.body.append(ul);
    const lone = row(ul, { type: "routine", routine_id: "r1" }, "Morning", 0);
    lone.focus();
    key("m");
    await loaded();
    expect(said()).toBe("Nowhere to move Morning on this screen.");
    expect(key("ArrowDown").defaultPrevented).toBe(false);
  });

  it("leaves M alone with a modifier, or when it comes from inside the row", () => {
    const { rows } = list();
    const inner = document.createElement("span");
    rows[1].append(inner);
    expect(key("m", inner).defaultPrevented).toBe(false);
    rows[2].focus();
    const ctrl = new KeyboardEvent("keydown", { key: "m", ctrlKey: true, bubbles: true, cancelable: true });
    rows[2].dispatchEvent(ctrl);
    expect(ctrl.defaultPrevented).toBe(false);
  });
});
