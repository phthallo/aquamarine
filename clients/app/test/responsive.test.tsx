// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { Pencil, Plus, Trash2 } from "lucide-solid";
import { observeTile } from "../src/ui/responsive";
import { OverflowMenu, type Action } from "../src/ui/overflow-menu";

// jsdom has no layout: the fake observer reports whatever size the test sets
// on the tile.
const observers = new Set<{ cb: ResizeObserverCallback; target?: Element }>();
class FakeResizeObserver {
  cb: ResizeObserverCallback;
  target?: Element;
  constructor(cb: ResizeObserverCallback) { this.cb = cb; }
  observe(target: Element) { this.target = target; observers.add(this); queueMicrotask(() => this.cb([], this as unknown as ResizeObserver)); }
  unobserve() {}
  disconnect() { observers.delete(this); }
}
// Reports a resize to the observers of `only`, or to every observer.
const notify = (only?: Element) => observers.forEach((o) => (!only || o.target === only) && o.cb([], o as unknown as ResizeObserver));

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

  it("marks a tile short below 420px tall", async () => {
    const { tile } = mountInTile(800, 300);
    await settle();
    expect(tile.dataset.tileShort).toBe("");
    sized(tile, 800, 500);
    notify();
    expect(tile.dataset.tileShort).toBeUndefined();
  });

  it("follows the tile when it is resized", async () => {
    const { tile } = mountInTile(1000);
    await settle();
    sized(tile, 300, 600);
    notify();
    await settle();
    expect(bar(tile)).toEqual(["[New]", "[More actions]"]);
  });

  it.each([
    [1000, ["Edit", "[More actions]", "Add"]],
    [300, ["[More actions]", "[Add]"]]
  ])("at %ipx puts the primary action last and never in the menu, and keeps a full-collapse action in the menu", async (width, shown) => {
    const tile = document.createElement("div");
    document.body.append(tile);
    sized(tile, width, 600);
    observeTile(tile);
    render(() => <OverflowMenu actions={[
      { label: "Add", icon: Plus, run: noop, primary: true },
      { label: "Edit", icon: Pencil, run: noop },
      { label: "Settings", run: noop, collapse: "full" }
    ]} />, { container: tile });
    await settle();
    expect(bar(tile)).toEqual(shown);
  });

  it("keeps everything on the bar outside a tile", async () => {
    const { container } = render(() => <OverflowMenu actions={actions} />);
    await settle();
    expect(bar(container as HTMLElement)).toEqual(["New", "Edit", "Delete", "Export"]);
  });

  it("follows the tile it is moved into", async () => {
    const { tile } = mountInTile(1000);
    const other = document.createElement("div");
    document.body.append(other);
    sized(other, 300, 600);
    observeTile(other);
    await settle();
    // Moving the menu leaves its own size alone; only the new tile reports.
    other.append(tile.querySelector(".overflow-menu")!);
    sized(other, 1000, 600);
    notify(other);
    sized(other, 300, 600);
    notify(other);
    await settle();
    expect(bar(other)).toEqual(["[New]", "[More actions]"]);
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

  it("keeps the last size while the tile has no layout", async () => {
    const { tile } = mountInTile(300);
    await settle();
    sized(tile, 0, 0);
    notify();
    expect(tile.dataset.tile).toBe("compact");
  });
});
