import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cssFiles, declarations, repoRoot as root } from "./css_rules";

// The canvas draws strokes and arrows in SVGs whose paths reach past a small
// box (overflow: visible). An Android WebView applies the device scale as
// zoom, and Chromium rounds such an SVG's box to whole device pixels and
// scales its paths to fit: on a Supernote Nomad (density 300, scale 1.875) a
// 1px box became 2 device px and every stroke drew 1/15 too large, away from
// the pen. A multiple of 160px is whole at every Android density (dpi / 160).
const DENSITIES = [120, 160, 213, 240, 280, 300, 320, 340, 360, 400, 420, 440, 480, 560, 640];

const whole = (px: number) => DENSITIES.every((dpi) => Number.isInteger((px * dpi) / 160));

describe("boxes that draw past their edges", () => {
  it("are a whole number of device pixels at every Android density", () => {
    const rules = new Map<string, string[]>();
    for (const file of cssFiles(join(root, "clients/app/src/styles")))
      for (const { selector, declaration } of declarations(readFileSync(file, "utf8")))
        rules.set(`${file.slice(root.length)}: ${selector}`, [...(rules.get(`${file.slice(root.length)}: ${selector}`) ?? []), declaration]);
    const overflowing = [...rules].filter(([, ds]) => ds.some((d) => /^overflow\s*:\s*visible$/.test(d)));
    expect(overflowing.length).toBeGreaterThan(0);
    const bad = overflowing.flatMap(([rule, ds]) =>
      ds.filter((d) => /^(?:width|height)\s*:\s*[\d.]+px$/.test(d) && !whole(parseFloat(d.split(":")[1]))).map((d) => `${rule} { ${d} }`));
    expect(bad).toEqual([]);
  });
});
