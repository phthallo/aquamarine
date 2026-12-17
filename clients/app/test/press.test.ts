// @vitest-environment jsdom
// A finger's press on a draggable row: hold, then drag or open the menu.
import { describe, it, expect, afterEach, vi } from "vitest";
import { HOLD_MS, holdForMenu, press } from "../src/ui/press";
import { menuTarget } from "../src/menu_target";

function ptr(type: string, x = 100, y = 100, pointerId = 1) {
  const e = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true });
  Object.defineProperties(e, { pointerId: { value: pointerId }, pointerType: { value: "touch" } });
  return e as PointerEvent;
}

function pressRow(handlers: { onMenu?: () => void } = {}) {
  const row = document.createElement("div");
  document.body.append(row);
  const onDragStart = vi.fn();
  const down = ptr("pointerdown");
  Object.defineProperty(down, "target", { value: row });
  press(down, row, { onDragStart, ...handlers });
  return { row, onDragStart };
}

afterEach(() => {
  window.dispatchEvent(ptr("pointercancel"));
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("press and hold", () => {
  it("lifts the row once the finger has held still for the hold time", () => {
    vi.useFakeTimers();
    const { row } = pressRow();
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(row.hasAttribute("data-lifted")).toBe(false);
    vi.advanceTimersByTime(1);
    expect(row.hasAttribute("data-lifted")).toBe(true);
  });

  it("gives the gesture back to scrolling when the finger moves 9 px before the hold", () => {
    vi.useFakeTimers();
    const { row, onDragStart } = pressRow();
    window.dispatchEvent(ptr("pointermove", 100, 109));
    vi.advanceTimersByTime(HOLD_MS);
    window.dispatchEvent(ptr("pointermove", 100, 140));
    expect(row.hasAttribute("data-lifted")).toBe(false);
    expect(onDragStart).not.toHaveBeenCalled();
  });

  it("starts the drag when the finger moves after the hold", () => {
    vi.useFakeTimers();
    const { onDragStart } = pressRow();
    vi.advanceTimersByTime(HOLD_MS);
    window.dispatchEvent(ptr("pointermove", 100, 109));
    expect(onDragStart).toHaveBeenCalledOnce();
  });

  it("opens the menu when the finger lifts after the hold without moving, and the row does not also open", () => {
    vi.useFakeTimers();
    const onMenu = vi.fn();
    const { row, onDragStart } = pressRow({ onMenu });
    const opened = vi.fn();
    row.addEventListener("click", opened);
    vi.advanceTimersByTime(HOLD_MS);
    window.dispatchEvent(ptr("pointerup"));
    row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onMenu).toHaveBeenCalledOnce();
    expect(opened).not.toHaveBeenCalled();
    expect(onDragStart).not.toHaveBeenCalled();
  });

  it("opens a row's own menu under the row, which stays lifted until the next press", () => {
    vi.useFakeTimers();
    const { row } = pressRow();
    row.getBoundingClientRect = () => new DOMRect(16, 200, 300, 44);
    const menu = vi.fn();
    row.addEventListener("contextmenu", (e) => { e.preventDefault(); menu(e.clientX, e.clientY); });
    vi.advanceTimersByTime(HOLD_MS);
    window.dispatchEvent(ptr("pointerup", 102, 210));
    expect(menu).toHaveBeenCalledWith(16, 244);
    expect(row.hasAttribute("data-lifted")).toBe(true);
    window.dispatchEvent(ptr("pointerdown", 50, 400, 2));
    expect(row.hasAttribute("data-lifted")).toBe(false);
  });

  it("opens the menu of a record no drag took, with one press per finger", () => {
    vi.useFakeTimers();
    const record = document.createElement("div");
    record.dataset.ref = "event:e1";
    const title = document.createElement("span");
    record.append(title);
    document.body.append(record);
    const menus = vi.fn();
    record.addEventListener("contextmenu", (e) => { e.preventDefault(); menus(); });
    const down = ptr("pointerdown");
    Object.defineProperties(down, { target: { value: title }, isPrimary: { value: true } });
    holdForMenu(down, menuTarget);
    holdForMenu(down, menuTarget);
    expect(record.hasAttribute("data-pressed")).toBe(true);
    vi.advanceTimersByTime(HOLD_MS);
    window.dispatchEvent(ptr("pointerup"));
    expect(menus).toHaveBeenCalledOnce();
  });

  it("lets no contextmenu through while the finger is still down", () => {
    vi.useFakeTimers();
    const { row } = pressRow();
    const menu = vi.fn();
    window.addEventListener("contextmenu", menu);
    vi.advanceTimersByTime(HOLD_MS + 100);
    row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    window.removeEventListener("contextmenu", menu);
    expect(menu).not.toHaveBeenCalled();
  });

  it("treats a lift before the hold as a tap", () => {
    vi.useFakeTimers();
    const onMenu = vi.fn();
    pressRow({ onMenu });
    vi.advanceTimersByTime(HOLD_MS - 50);
    window.dispatchEvent(ptr("pointerup"));
    vi.advanceTimersByTime(100);
    expect(onMenu).not.toHaveBeenCalled();
  });

  it.each([
    ["a second finger", () => window.dispatchEvent(ptr("pointerdown", 200, 200, 2))],
    ["a cancelled pointer", () => window.dispatchEvent(ptr("pointercancel"))],
    ["Escape", () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))]
  ])("cancels on %s: no lift, no menu, no drag", (_, interrupt) => {
    vi.useFakeTimers();
    const onMenu = vi.fn();
    const { row, onDragStart } = pressRow({ onMenu });
    interrupt();
    vi.advanceTimersByTime(HOLD_MS);
    window.dispatchEvent(ptr("pointermove", 100, 140));
    window.dispatchEvent(ptr("pointerup"));
    expect(row.hasAttribute("data-lifted")).toBe(false);
    expect(onMenu).not.toHaveBeenCalled();
    expect(onDragStart).not.toHaveBeenCalled();
  });
});
