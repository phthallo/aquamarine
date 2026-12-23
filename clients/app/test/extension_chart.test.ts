// @vitest-environment jsdom
import { expect, it, onTestFinished, vi } from "vitest";
import { drawCharts } from "../src/extensions/frame.js";

// jsdom lays out no text, so each character here is `px` wide.
function draw(px: number, points: [string, number][], axis: string[], width = 240) {
  const measure = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return { width: this.tagName === "text" ? this.textContent!.length * px : 0 } as DOMRect;
  });
  const root = document.createElement("div");
  const figure = document.createElement("figure");
  Object.assign(figure.dataset, { chart: "bar", points: JSON.stringify(points), axis: JSON.stringify(axis) });
  Object.defineProperty(figure, "clientWidth", { value: width });
  root.append(figure);
  document.body.append(root);
  onTestFinished(() => { root.remove(); measure.mockRestore(); });
  drawCharts(root);
  return [...root.querySelectorAll("text")].map((t) => ({ text: t.textContent, x: Number(t.getAttribute("x")), width: t.textContent!.length * px }));
}

it("leaves room beside a chart for its widest axis label", () => {
  const label = draw(12, [["Mon", 60], ["Tue", 200]], ["0", "二百五十公里"]).find((t) => t.text === "二百五十公里")!;
  expect(label.x).toBeGreaterThan(label.width);
});

it.each([
  ["all that fit", 5, ["1", "2", "3", "4", "5", "6", "7", "8"]],
  ["every second one, with the newest", 30, ["2", "4", "6", "8"]],
  ["every third one, with the newest", 50, ["2", "5", "8"]]
])("labels the points of a chart: %s", (_name, px, shown) => {
  const labels = draw(px, Array.from({ length: 8 }, (_, i) => [String(i + 1), i]), ["", ""]);
  expect(labels.map((t) => t.text).filter(Boolean)).toEqual(shown);
});

it("shows only the newest of two labels that would overlap, inside the chart", () => {
  const labels = draw(8, [["Wed 23 December", 5], ["Thu 24 December", 9]], ["", ""]).filter((t) => t.text);
  expect(labels.map((t) => t.text)).toEqual(["Thu 24 December"]);
  expect(labels[0].x + labels[0].width / 2).toBeLessThanOrEqual(240);
});

it("shortens a label that is wider than the chart", () => {
  const [label] = draw(8, [["Reading for the marine ecology exam", 5]], ["", ""]).filter((t) => t.text);
  expect(label.text).toMatch(/^Reading for the marine.*…$/);
  expect(label.x - label.width / 2).toBeGreaterThanOrEqual(0);
  expect(label.x + label.width / 2).toBeLessThanOrEqual(240);
});

it("leaves the axis values out of a chart too narrow for them, instead of scaling its text down", () => {
  const labels = draw(8, [["Mon", 60], ["Tue", 200]], ["0m", "3h 20m"], 80);
  expect(labels.map((t) => t.text)).toEqual(["Mon", "Tue"]);
  expect(document.querySelector("svg")!.getAttribute("viewBox")).toBe("0 0 80 160");
});
