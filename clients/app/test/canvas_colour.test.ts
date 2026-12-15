import { describe, expect, it } from "vitest";
import { customLine } from "../src/canvas/colour";
import { contrast } from "../src/theme";

const light = { ink: "#0a1633", surface: "#f3efe8" };
const dark = { ink: "#f4ede4", surface: "#1b1f27" };

describe("custom colour line", () => {
  it.each([
    ["white on the light surface", "#ffffff", light],
    ["a pale yellow on the light surface", "#ffe680", light],
    ["black on the dark surface", "#000000", dark],
    ["a deep navy on the dark surface", "#1a237e", dark],
  ])("darkens or lightens %s until it stands at 3:1", (_, color, theme) => {
    expect(contrast(color, theme.surface)).toBeLessThan(3);
    const line = customLine(color, theme.ink, theme.surface);
    expect(contrast(line, theme.surface)).toBeGreaterThanOrEqual(3);
  });

  it("keeps a colour that already stands at 3:1, in either theme", () => {
    expect(customLine("#3366ff", light.ink, light.surface)).toBe("#3366ff");
    expect(customLine("#ffca16", dark.ink, dark.surface)).toBe("#ffca16");
  });

  it("reads the rgb() colours a computed style gives, as the export passes them", () => {
    expect(customLine("#ffffff", "rgb(10, 22, 51)", "rgb(243, 239, 232)")).toBe(customLine("#ffffff", light.ink, light.surface));
  });

  it("returns a colour it cannot read unchanged", () => {
    expect(customLine("rebeccapurple", light.ink, light.surface)).toBe("rebeccapurple");
  });
});
