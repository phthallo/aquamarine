// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../src/ui/dropdown-menu";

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
});
