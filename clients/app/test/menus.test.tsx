// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { Columns3, List } from "lucide-solid";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../src/ui/dropdown-menu";
import { ViewPicker } from "../src/ui/view-picker";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "../src/ui/context-menu";
import { Popover, PopoverContent, PopoverTrigger } from "../src/ui/popover";

afterEach(cleanup);

describe("menus", () => {
  it("runs an item that keeps the menu open as soon as it is picked", async () => {
    const step = vi.fn();
    render(() => (
      <DropdownMenu>
        <DropdownMenuTrigger>More</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem closeOnSelect={false} onSelect={step}>Next week</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ));
    const trigger = document.querySelector<HTMLElement>("button")!;
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    await new Promise((r) => setTimeout(r, 0));
    const item = document.querySelector<HTMLElement>("[role=menuitem]")!;
    item.focus();
    fireEvent.keyDown(item, { key: "Enter" });
    expect(step).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[role=menu]")).not.toBeNull();
  });

  it("opens a submenu from a trigger at the right edge within the viewport", async () => {
    // jsdom lays nothing out: the page "…" menu sits against the right edge
    // of a 1440x900 window.
    const rect = (left: number, top: number, width: number, height: number) =>
      ({ left, top, width, height, x: left, y: top, right: left + width, bottom: top + height, toJSON: () => ({}) }) as DOMRect;
    const html = document.documentElement;
    const restore = [
      vi.spyOn(html, "clientWidth", "get").mockReturnValue(1440),
      vi.spyOn(html, "clientHeight", "get").mockReturnValue(900),
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(160),
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(80),
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        if (this.matches("[aria-haspopup]") && this.closest("[role=menu]")) return rect(1200, 180, 230, 32);
        if (this.matches("[role=menu]") && this.querySelector("[aria-haspopup]")) return rect(1196, 77, 238, 300);
        if (this.matches("button")) return rect(1405, 51, 22, 22);
        return rect(0, 0, 0, 0);
      }),
    ];
    try {
      render(() => (
        <DropdownMenu placement="bottom-start">
          <DropdownMenuTrigger>Note options</DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>Convert to</DropdownMenuSubTrigger>
              <DropdownMenuSubContent><DropdownMenuItem>Task</DropdownMenuItem></DropdownMenuSubContent>
            </DropdownMenuSub>
          </DropdownMenuContent>
        </DropdownMenu>
      ));
      const trigger = document.querySelector<HTMLElement>("button")!;
      trigger.focus();
      fireEvent.keyDown(trigger, { key: "Enter" });
      await new Promise((r) => setTimeout(r, 0));
      const sub = document.querySelector<HTMLElement>("[role=menuitem][aria-haspopup]")!;
      sub.focus();
      fireEvent.keyDown(sub, { key: "ArrowRight" });
      const task = await vi.waitFor(() => [...document.querySelectorAll("[role=menuitem]")].find((el) => el.textContent === "Task")!);
      const positioner = task.closest<HTMLElement>("[data-popper-positioner]")!;
      // Inside the parent menu's scroll box, a submenu is clipped by it and
      // makes it scroll sideways; jsdom cannot show the clipping itself.
      expect(sub.closest("[role=menu]")!.contains(positioner)).toBe(false);
      // Kobalte places the submenu by translating its positioner.
      const left = await vi.waitFor(() => {
        const x = /translate3d\((-?[\d.]+)px/.exec(positioner.style.transform)?.[1];
        expect(x).toBeDefined();
        return Number(x);
      });
      expect(left).toBeGreaterThanOrEqual(0);
      expect(left + 160).toBeLessThanOrEqual(1440);
      // Flipped to the left of its trigger rather than squeezed against the edge.
      expect(left + 160).toBeLessThanOrEqual(1200);
    } finally {
      restore.forEach((spy) => spy.mockRestore());
    }
  });

  // With a menu open the body ignores the pointer, so the browser hands a
  // second right-click to <html>. jsdom does no hit testing: elementFromPoint
  // stands in for what is under the pointer.
  it("moves to the menu under a second right-click and leaves text fields their own menu", async () => {
    render(() => (
      <>
        <ContextMenu>
          <ContextMenuTrigger>Trip</ContextMenuTrigger>
          <ContextMenuContent><ContextMenuItem>Rename trip</ContextMenuItem></ContextMenuContent>
        </ContextMenu>
        <ContextMenu>
          <ContextMenuTrigger>Packing</ContextMenuTrigger>
          <ContextMenuContent><ContextMenuItem>Rename packing</ContextMenuItem></ContextMenuContent>
        </ContextMenu>
        <p>Blank</p>
        <input aria-label="Title" />
      </>
    ));
    const byText = (text: string) => [...document.querySelectorAll("div")].find((el) => el.textContent === text)!;
    const [trip, packing] = [byText("Trip"), byText("Packing")];
    const blank = document.querySelector("p")!;
    const field = document.querySelector("input")!;
    let under: Element = packing;
    const hit = vi.fn(() => under);
    Object.defineProperty(document, "elementFromPoint", { value: hit, configurable: true });
    // jsdom never ends a closing menu's exit animation, so a closed one stays in the tree.
    const menus = () => [...document.querySelectorAll("[role=menu]:not([data-closed])")].map((m) => m.textContent);
    const tick = () => new Promise((r) => setTimeout(r, 0));
    // What the browser sends for a right-click while a menu is open.
    const rightClickOver = (target: Element) => {
      under = target;
      fireEvent.pointerDown(document.documentElement, { button: 2, pointerType: "mouse" });
      return fireEvent.contextMenu(document.documentElement, { button: 2, clientX: 40, clientY: 40 });
    };
    try {
      fireEvent.contextMenu(trip, { clientX: 10, clientY: 10 });
      await tick();
      expect(menus()).toEqual(["Rename trip"]);

      expect(rightClickOver(packing)).toBe(false);
      await tick();
      expect(menus()).toEqual(["Rename packing"]);

      expect(rightClickOver(blank)).toBe(false);
      await tick();
      expect(menus()).toEqual([]);

      fireEvent.contextMenu(trip, { clientX: 10, clientY: 10 });
      await tick();
      expect(rightClickOver(field)).toBe(true);
    } finally {
      delete (document as { elementFromPoint?: unknown }).elementFromPoint;
    }
  });

  it("closes the view picker once a view is picked", async () => {
    const pick = vi.fn();
    const options = [{ id: "list", name: "List", icon: List }, { id: "kanban", name: "Kanban", icon: Columns3 }] as const;
    render(() => <ViewPicker label="View" options={options} value="list" onChange={pick} />);
    const trigger = document.querySelector<HTMLElement>("button")!;
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    await new Promise((r) => setTimeout(r, 0));
    const item = [...document.querySelectorAll<HTMLElement>("[role=menuitemradio]")].find((el) => el.textContent === "Kanban")!;
    item.focus();
    fireEvent.keyDown(item, { key: "Enter" });
    await new Promise((r) => setTimeout(r, 0));
    expect(pick).toHaveBeenCalledWith("kanban");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("form popover", () => {
  it("keeps Tab and Shift+Tab inside its controls, a radio group counting once", async () => {
    render(() => (
      <Popover>
        <PopoverTrigger>Publish</PopoverTrigger>
        <PopoverContent trapFocus>
          <input aria-label="Address" />
          <input type="radio" name="who" value="all" aria-label="Anyone" />
          <input type="radio" name="who" value="pw" aria-label="Password" checked />
          <button type="button">Save</button>
        </PopoverContent>
      </Popover>
    ));
    fireEvent.click(document.querySelector<HTMLElement>("button")!);
    await new Promise((r) => setTimeout(r, 0));
    const [address, , password] = [...document.querySelectorAll<HTMLElement>("[data-popper-positioner] input, [role=dialog] input")];
    const save = [...document.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent === "Save")!;
    const tab = (from: HTMLElement, shiftKey = false) => {
      from.focus();
      const e = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
      from.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(tab(address)).toBe(false);
    expect(tab(password, true)).toBe(false);
    expect(tab(save)).toBe(true);
    expect(document.activeElement).toBe(address);
    expect(tab(address, true)).toBe(true);
    expect(document.activeElement).toBe(save);
  });
});
