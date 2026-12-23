// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../src/ui/dropdown-menu";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute("style");
});

it("opens a menu clear of the edges that the system's bars cover", async () => {
  // jsdom lays nothing out: a 160x80 menu whose button is near the bottom
  // right corner of a 1440x900 window.
  const html = document.documentElement;
  vi.spyOn(html, "clientWidth", "get").mockReturnValue(1440);
  vi.spyOn(html, "clientHeight", "get").mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(160);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(80);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return this.matches("button") ? new DOMRect(1405, 770, 22, 22) : new DOMRect(0, 0, 0, 0);
  });
  html.style.setProperty("--safe-right", "max(0px, 48px)");
  html.style.setProperty("--safe-bottom", "max(0px, 47.62px)");
  render(() => (
    <DropdownMenu placement="bottom-start">
      <DropdownMenuTrigger>More</DropdownMenuTrigger>
      <DropdownMenuContent><DropdownMenuItem>Rename</DropdownMenuItem></DropdownMenuContent>
    </DropdownMenu>
  ));
  const trigger = document.querySelector<HTMLElement>("button")!;
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
  // Kobalte places the menu by translating its positioner. There is room for it
  // under the button until the bar is counted, so it opens above.
  await vi.waitFor(() => {
    const [x, y] = [.../translate3d\(([\d.]+)px, ([\d.]+)px/.exec(document.querySelector<HTMLElement>("[data-popper-positioner]")!.style.transform)!].slice(1).map(Number);
    expect(x + 160).toBeLessThanOrEqual(1440 - 48);
    expect(y + 80).toBeLessThanOrEqual(770);
  });
});
