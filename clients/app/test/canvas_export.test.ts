// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { canvasSvg, wrap, type ExportOptions, type Look } from "../src/canvas/export";
import { INK } from "../src/canvas/merge";
import type { Canvas, CanvasNode } from "../src/canvas/model";

// Each character 10 px wide, so line breaks are predictable.
const look: Look = {
  bg: "rgb(250, 247, 242)",
  card: { fill: "rgb(243, 239, 232)", border: "rgb(221, 213, 201)", color: "rgb(10, 22, 51)", font: "400 14px sans-serif", bold: "600 14px sans-serif", size: 14, lineHeight: 20, padX: 12, padY: 10, radius: 6 },
  title: { font: "600 14px sans-serif" },
  url: { color: "rgb(120, 120, 120)", font: "400 12px sans-serif" },
  missing: { border: "rgb(180, 170, 160)", color: "rgb(120, 120, 120)" },
  presets: { "1": { fill: "rgb(240, 200, 200)", border: "rgb(229, 72, 77)" } },
  group: { fill: "rgba(235, 230, 222, 0.5)", border: "rgb(221, 213, 201)", label: "rgb(60, 60, 60)", labelFont: "600 12px sans-serif" },
  edge: { stroke: "rgb(90, 101, 120)", width: 2, label: "rgb(60, 60, 60)", labelFont: "400 12px sans-serif" },
  ink: (color) => (color === "1" ? "rgb(229, 72, 77)" : "rgb(10, 22, 51)"),
  measure: (text) => text.length * 10
};

const parse = (svg: string) => new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
const one = (node: CanvasNode, opts?: ExportOptions) => canvasSvg({ nodes: [node], edges: [] }, look, opts).then((r) => parse(r.svg));
// Each drawn line of the card's text, as the viewer shows it.
const lines = (doc: Element) => [...doc.querySelectorAll("g[clip-path] text")].flatMap((t) => {
  const rows = [...t.children].filter((c) => c.hasAttribute("y"));
  return rows.length ? rows.map((r) => r.textContent) : [t.textContent];
});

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

  it("draws a free arrow to its point and frames the point", async () => {
    const canvas: Canvas = {
      nodes: [{ id: "a", type: "text", text: "", x: 0, y: 0, width: 100, height: 100 }],
      edges: [],
      x_aquamarine_arrows: [{ id: "f", fromNode: "a", fromSide: "right", to: [400, 50] }]
    };
    const doc = parse((await canvasSvg(canvas, look)).svg);
    expect(doc.querySelector("polyline")!.getAttribute("points")).toBe("100,50 400,50");
    const [x, , w] = doc.getAttribute("viewBox")!.split(" ").map(Number);
    expect(x + w).toBeGreaterThan(400);
  });

  it("draws a text card's Markdown as the card shows it: bold headings and runs, bullets, tick boxes and link text", async () => {
    const text = "# Plan\nSome **bold** and *soft* words\n- one\n- [ ] todo\n- [x] done\n1. first\nSee [the site](https://example.com) and `code`";
    const doc = await one({ id: "t", type: "text", text, x: 0, y: 0, width: 600, height: 200 });
    expect(lines(doc)).toEqual(["Plan", "Some bold and soft words", "• one", "☐ todo", "☑ done", "1. first", "See the site and code"]);
    expect([...doc.querySelectorAll('tspan[font-weight="600"]')].map((t) => t.textContent)).toEqual(["Plan", "bold"]);
  });

  it("draws a task card as a tick box and the task's name, not its link", async () => {
    const doc = await one({ id: "r", type: "text", text: "[Buy milk](aquamarine:aquamarine/task-123)", x: 0, y: 0, width: 260, height: 60 });
    expect(lines(doc)).toEqual(["☐ Buy milk"]);
  });

  it("draws a link card as its host name with the full address under it", async () => {
    const doc = await one({ id: "l", type: "link", url: "https://example.com/some/path", x: 0, y: 0, width: 400, height: 120 });
    expect(lines(doc)).toEqual(["example.com", "https://example.com/some/path"]);
  });

  it("draws a file card whose note is gone with a dashed border in muted ink", async () => {
    const node: CanvasNode = { id: "f", type: "file", file: "Gone.md", x: 0, y: 0, width: 260, height: 120 };
    const gone = await one(node, { missing: () => true });
    const card = gone.querySelectorAll("rect")[1];
    expect([card.getAttribute("stroke"), card.getAttribute("stroke-dasharray")]).toEqual([look.missing.border, "6 4"]);
    expect(gone.querySelector("g[clip-path] text")!.getAttribute("fill")).toBe(look.missing.color);
    const found = (await one(node, { missing: () => false })).querySelectorAll("rect")[1];
    expect(found.getAttribute("stroke-dasharray")).toBeNull();
  });

  it("wraps a card's text to its width and ends the last line that fits with an ellipsis", () => {
    const measure = (s: string) => s.length * 10;
    expect(wrap("one two three\nfour", 90, 5, measure)).toEqual(["one two", "three", "four"]);
    expect(wrap("one two three four five", 90, 2, measure)).toEqual(["one two", "three…"]);
  });
});
