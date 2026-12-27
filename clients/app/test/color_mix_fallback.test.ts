import { describe, expect, it } from "vitest";
import { colorMixFallback, withoutColorMix } from "../src/color_mix_fallback";

describe("colorMixFallback", () => {
  it.each([
    ["two hex colours mix exactly", "background", "color-mix(in srgb, #ffffff 50%, #000000)", "#808080"],
    ["hex over transparent keeps its share as alpha", "background", "color-mix(in srgb, #000 6%, transparent)", "rgba(0, 0, 0, 0.06)"],
    ["a faint tint over the page becomes the page", "background", "color-mix(in srgb, var(--accent) 14%, var(--bg))", "var(--bg)"],
    ["a faint line keeps its colour", "text-decoration-color", "color-mix(in srgb, var(--link) 35%, transparent)", "var(--link)"],
    ["mixes inside a mix go first", "background", "color-mix(in srgb, var(--ink) 6%, color-mix(in srgb, var(--accent) 7%, var(--bg)))", "var(--bg)"],
    ["each mix in a gradient is replaced", "background", "linear-gradient(color-mix(in srgb, var(--a) 80%, #fff), var(--a))", "linear-gradient(var(--a), var(--a))"]
  ])("%s", (_name, prop, value, expected) => {
    expect(colorMixFallback(prop, value)).toBe(expected);
  });
});

describe("withoutColorMix", () => {
  it("replaces mixes in every declaration of a block and leaves the rest", () => {
    expect(withoutColorMix(".a:hover { color: color-mix(in srgb, var(--ink) 45%, transparent); --ink-2: color-mix(in srgb, var(--ink) 30%, var(--bg)); margin: 0 }"))
      .toBe(".a:hover { color: var(--ink); --ink-2: var(--bg); margin: 0 }");
  });
});
