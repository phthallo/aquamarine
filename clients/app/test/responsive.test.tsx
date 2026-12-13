// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { Pencil, Plus, Trash2 } from "lucide-solid";
import { observeTile } from "../src/ui/responsive";
import { OverflowMenu, type Action } from "../src/ui/overflow-menu";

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

const noop = () => {};
const actions: Action[] = [
  { label: "New", icon: Plus, run: noop, collapse: "never" },
  { label: "Edit", icon: Pencil, run: noop },
  { label: "Delete", icon: Trash2, run: noop, collapse: "medium" },
  { label: "Export", run: noop }
];

function mountInTile(width: number, height = 600) {
  const tile = document.createElement("div");
  document.body.append(tile);
  sized(tile, width, height);
  const stop = observeTile(tile);
  render(() => <OverflowMenu actions={actions} />, { container: tile });
  return { tile, stop };
}

// What the bar shows: each button's visible label, or its accessible name
// in brackets when only the icon shows.
function bar(tile: HTMLElement) {
  return [...tile.querySelectorAll<HTMLButtonElement>(".overflow-menu > button")].map((b) => b.textContent?.trim() || `[${b.getAttribute("aria-label")}]`);
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("tile sizes", () => {
  it.each([
    [1000, "full", ["New", "Edit", "Delete", "Export"]],
    [640, "full", ["New", "Edit", "Delete", "Export"]],
    [639, "medium", ["[New]", "[Edit]", "Export", "[More actions]"]],
    [420, "medium", ["[New]", "[Edit]", "Export", "[More actions]"]],
    [419, "compact", ["[New]", "[More actions]"]],
    [280, "compact", ["[New]", "[More actions]"]]
  ])("a %ipx tile is %s and its bar shows %j", async (width, size, shown) => {
    const { tile } = mountInTile(width);
    await settle();
    expect(tile.dataset.tile).toBe(size);
    expect(bar(tile)).toEqual(shown);
  });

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
