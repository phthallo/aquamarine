// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { canvasSvg, wrap, type Look } from "../src/canvas/export";
import { INK } from "../src/canvas/merge";
import type { Canvas } from "../src/canvas/model";

// Each character 10 px wide, so line breaks are predictable.
const look: Look = {
  bg: "rgb(250, 247, 242)",
  card: { fill: "rgb(243, 239, 232)", border: "rgb(221, 213, 201)", color: "rgb(10, 22, 51)", font: "400 14px sans-serif", size: 14, lineHeight: 20, padX: 12, padY: 10, radius: 6 },
  title: { font: "600 14px sans-serif" },
  presets: { "1": { fill: "rgb(240, 200, 200)", border: "rgb(229, 72, 77)" } },
  group: { fill: "rgba(235, 230, 222, 0.5)", border: "rgb(221, 213, 201)", label: "rgb(60, 60, 60)", labelFont: "600 12px sans-serif" },
  edge: { stroke: "rgb(90, 101, 120)", width: 2, label: "rgb(60, 60, 60)", labelFont: "400 12px sans-serif" },
  ink: (color) => (color === "1" ? "rgb(229, 72, 77)" : "rgb(10, 22, 51)"),
  measure: (text) => text.length * 10
};

const parse = (svg: string) => new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;

describe("canvas export", () => {
  it("draws cards, arrows and ink in the look's colours, framing all of them", async () => {
    const canvas: Canvas = {
      nodes: [
        { id: "a", type: "text", text: "Pack <tent> & stove", x: 0, y: 0, width: 300, height: 100, color: "1" },
        { id: "b", type: "link", url: "https://example.com", x: 400, y: 0, width: 200, height: 60 },
        { id: "g", type: "group", label: "Trip", x: -40, y: -40, width: 700, height: 200 }
      ],
      edges: [{ id: "e", fromNode: "a", toNode: "b", label: "then" }],
      [INK]: [{ id: "s", points: [[100, 500], [300, 520]], size: 8, color: "1" }]
    };
    const doc = parse((await canvasSvg(canvas, look)).svg);

    expect(doc.querySelector("parsererror")).toBeNull();
    const [x, y, w, h] = doc.getAttribute("viewBox")!.split(" ").map(Number);
    // The group's top-left corner and the stroke's bottom both fit inside.
    expect(x).toBeLessThan(-40);
    expect(y).toBeLessThan(-40);
    expect(y + h).toBeGreaterThan(524);
    expect(x + w).toBeGreaterThan(660);

    const rects = [...doc.querySelectorAll(":scope > rect")];
    expect(rects[0].getAttribute("fill")).toBe(look.bg);
    expect(rects.map((r) => r.getAttribute("stroke"))).toEqual([null, "rgb(229, 72, 77)", look.card.border, look.group.border]);
    expect(doc.textContent).toContain("Pack <tent> & stove");
    expect(doc.textContent).toContain("https://example.com");
    expect(doc.textContent).toContain("Trip");

    const line = doc.querySelector("polyline")!;
    expect(line.getAttribute("points")).toBe("300,50 400,30");
    expect(line.getAttribute("stroke")).toBe(look.edge.stroke);
    // One arrowhead, at the target end, and the label.
    const heads = [...doc.querySelectorAll("path")].filter((p) => p.getAttribute("fill") === look.edge.stroke);
    expect(heads).toHaveLength(1);
    expect(heads[0].getAttribute("d")).toMatch(/^M400,30L/);
    expect(doc.textContent).toContain("then");

    const ink = [...doc.querySelectorAll("path")].filter((p) => p.getAttribute("fill") === "rgb(229, 72, 77)");
    expect(ink).toHaveLength(1);
    expect(ink[0].getAttribute("d")).toMatch(/^M[\d.]+,[\d.]+Q/);
  });

  it("wraps a card's text to its width and ends the last line that fits with an ellipsis", () => {
    const measure = (s: string) => s.length * 10;
    expect(wrap("one two three\nfour", 90, 5, measure)).toEqual(["one two", "three", "four"]);
    expect(wrap("one two three four five", 90, 2, measure)).toEqual(["one two", "three…"]);
  });
});
