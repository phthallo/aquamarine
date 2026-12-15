import { describe, expect, it } from "vitest";
import { edgePoints } from "../src/canvas/edges";
import { cull, DOM_CAP, keepMounted, drawnRect, fit, levelFor, openingView, readingOrder, toCanvas, toScreen, wheelFactor, zoomAt, type Box } from "../src/canvas/viewport";

describe("canvas viewport", () => {
  // (zoom before, factor, zoom after)
  it.each([
    [1, 2, 2],
    [1, 0.5, 0.5],
    [3, 2, 4],
    [0.06, 0.5, 0.05]
  ])("zooms %s by %s to %s and keeps the point under the pointer in place", (before, factor, after) => {
    const view = { x: 120, y: -40, zoom: before };
    const under = toCanvas(view, 300, 200);
    const next = zoomAt(view, 300, 200, factor);
    expect(next.zoom).toBe(after);
    const back = toScreen(next, under.x, under.y);
    expect(back.x).toBeCloseTo(300);
    expect(back.y).toBeCloseTo(200);
  });

  it("zooms in on a wheel turned up and out on one turned down, a mouse notch by about 1.2×", () => {
    expect(wheelFactor(-100, 0)).toBeCloseTo(1.2, 1);
    expect(wheelFactor(100, 0)).toBeCloseTo(1 / 1.2, 1);
    expect(wheelFactor(-3, 1)).toBeCloseTo(wheelFactor(-100, 0), 1);
  });

  it("fits every card in the surface without zooming in past 1, and centres an empty canvas on its origin", () => {
    const cards = [{ x: -500, y: 0, width: 200, height: 100 }, { x: 1500, y: 900, width: 200, height: 100 }];
    const view = fit(cards, 1000, 600, 50);
    for (const c of cards) {
      const a = toScreen(view, c.x, c.y), b = toScreen(view, c.x + c.width, c.y + c.height);
      expect(Math.min(a.x, a.y)).toBeGreaterThanOrEqual(49.9);
      expect(b.x).toBeLessThanOrEqual(950.1);
      expect(b.y).toBeLessThanOrEqual(550.1);
    }
    expect(fit([{ x: 0, y: 0, width: 100, height: 50 }], 1000, 600).zoom).toBe(1);
    expect(fit([], 1000, 600)).toEqual({ x: 500, y: 300, zoom: 1 });
  });

  it("draws the cards in view and a quarter screen around it, and no others", () => {
    const view = { x: 0, y: 0, zoom: 2 };
    // 800×400 on screen at zoom 2 is 400×200 of canvas; a quarter screen is 100 by 50 more on each side.
    const rect = drawnRect(view, 800, 400);
    expect(rect).toEqual({ x: -100, y: -50, width: 600, height: 300 });
    const cards: Box[] = [
      { x: 10, y: 10, width: 20, height: 20 },
      { x: -95, y: -45, width: 10, height: 10 },
      { x: -130, y: 0, width: 20, height: 20 },
      { x: 490, y: 240, width: 50, height: 50 },
      { x: 0, y: 260, width: 10, height: 10 }
    ];
    expect(cull(cards, rect)).toEqual([0, 1, 3]);
  });

  // (zoom, cards drawn, cap, level)
  it.each([
    [1, 10, DOM_CAP.desktop, "full"],
    [0.5, 300, DOM_CAP.desktop, "full"],
    [0.5, 301, DOM_CAP.desktop, "title"],
    [0.49, 10, DOM_CAP.desktop, "title"],
    [0.3, 151, DOM_CAP.phone, "rects"],
    [0.2, 150, DOM_CAP.phone, "title"],
    [0.19, 1, DOM_CAP.desktop, "rects"]
  ] as const)("draws cards at zoom %s with %s of them and a cap of %s as %s", (zoom, drawn, cap, level) => {
    expect(levelFor(zoom, drawn, cap)).toBe(level);
  });

  it("orders cards for Tab by rows, left to right in a row even when their tops differ a little", () => {
    const cards: Box[] = [
      { x: 400, y: 10, width: 100, height: 80 },
      { x: 0, y: 200, width: 100, height: 80 },
      { x: 0, y: 30, width: 100, height: 80 },
      { x: 200, y: 0, width: 100, height: 80 }
    ];
    expect(readingOrder(cards)).toEqual([2, 3, 0, 1]);
  });
});

describe("canvas mounted cards", () => {
  it("keeps cards that left the view, and past the cap unmounts the least recently visible first", () => {
    let seen = keepMounted(new Map(), ["a", "b", "c"], 3, 1);
    seen = keepMounted(seen, ["b", "c"], 3, 2);
    seen = keepMounted(seen, ["c"], 3, 3);
    expect([...seen.keys()].sort()).toEqual(["a", "b", "c"]);
    seen = keepMounted(seen, ["d", "e"], 3, 4);
    expect([...seen.keys()].sort()).toEqual(["c", "d", "e"]);
  });

  it("never unmounts a visible card, even past the cap", () => {
    const seen = keepMounted(new Map([["old", 1]]), ["a", "b", "c"], 2, 2);
    expect([...seen.keys()].sort()).toEqual(["a", "b", "c"]);
  });
});

describe("canvas opening view", () => {
  const wide: Box[] = [{ x: 600, y: 0, width: 240, height: 160 }, { x: 0, y: 40, width: 240, height: 160 }, { x: 6000, y: 0, width: 240, height: 160 }];
  it("fits everything on a desktop, and on a phone when that stays at the title level", () => {
    expect(openingView(wide, wide, 390, 700, false)).toEqual(fit(wide, 390, 700));
    expect(openingView(wide.slice(0, 2), wide.slice(0, 2), 390, 700, true)).toEqual(fit(wide.slice(0, 2), 390, 700));
  });

  it("opens a wide canvas on a phone at the title level with the first card in reading order at the top left", () => {
    expect(fit(wide, 390, 700).zoom).toBeLessThan(0.2);
    expect(openingView(wide, wide, 390, 700, true)).toEqual({ zoom: 0.2, x: 16, y: 16 - 40 * 0.2 });
  });
});

describe("canvas edge points", () => {
  const card = (id: string, x: number, y: number) => ({ id, type: "text" as const, text: "", x, y, width: 100, height: 50 });
  const a = card("a", 0, 0);
  // (to, fromSide, toSide, points)
  it.each([
    ["below and right, from the right side", card("b", 300, 200), "right", undefined, [[100, 25], [350, 25], [350, 200]]],
    ["below and right, from the bottom", card("b", 300, 200), "bottom", "left", [[50, 50], [50, 225], [300, 225]]],
    ["beside it, sides facing", card("b", 300, 10), undefined, undefined, [[100, 25], [300, 35]]],
    ["beside it, from the right side", card("b", 300, 10), "right", undefined, [[100, 25], [300, 35]]],
    ["above, from the right side into its bottom", card("b", 300, -200), "right", "top", [[100, 25], [350, -200]]]
  ] as const)("goes to a card %s", (_, to, fromSide, toSide, points) => {
    const edge = { id: "e", fromNode: "a", toNode: "b", ...(fromSide ? { fromSide } : {}), ...(toSide ? { toSide } : {}) };
    expect(edgePoints(edge, a, to).map((p) => [p.x, p.y])).toEqual(points);
  });
});
