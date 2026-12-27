// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { observeTile } from "../src/ui/responsive";
import { OverflowMenu } from "../src/ui/overflow-menu";

// jsdom has no layout: the fake observer reports whatever size the test sets
// on the tile.
const observers = new Set<{ cb: ResizeObserverCallback }>();
class FakeResizeObserver {
  cb: ResizeObserverCallback;
  constructor(cb: ResizeObserverCallback) { this.cb = cb; }
  observe() { observers.add(this); queueMicrotask(() => this.cb([], this as unknown as ResizeObserver)); }
  unobserve() {}
  disconnect() { observers.delete(this); }
}

beforeEach(() => vi.stubGlobal("ResizeObserver", FakeResizeObserver));
afterEach(() => { cleanup(); observers.clear(); vi.unstubAllGlobals(); });

function sized(el: HTMLElement, width: number, height: number) {
  el.getBoundingClientRect = () => ({ width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0, toJSON() {} });
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("tile sizes", () => {
  it("runs an action picked from the menu once", async () => {
    const tile = document.createElement("div");
    document.body.append(tile);
    sized(tile, 300, 600);
    observeTile(tile);
    const run = vi.fn();
    render(() => <OverflowMenu actions={[{ label: "Rename", run }]} />, { container: tile });
    await settle();
    const more = tile.querySelector<HTMLButtonElement>(".overflow-more")!;
    more.focus();
    fireEvent.keyDown(more, { key: "Enter" });
    await settle();
    const item = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === "Rename")!;
    item.focus();
    fireEvent.keyDown(item, { key: "Enter" });
    await new Promise((r) => setTimeout(r, 500));
    expect(run).toHaveBeenCalledTimes(1);
  });
});
