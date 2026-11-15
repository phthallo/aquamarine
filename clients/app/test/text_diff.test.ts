import { describe, it, expect } from "vitest";
import { compose, diffText, hunks } from "../src/text_diff";

const shown = (before: string, after: string) => diffText(before, after).map((p) => (p.op === "eq" ? p.text : `${p.op === "del" ? "-" : "+"}[${p.text}]`)).join("");

describe("note diff", () => {
  it.each([
    ["a moved line as one removal and one addition", "Passport\nCharger\nSocks\n", "Charger\nPassport\nSocks\n", "+[Charger\n]Passport\n-[Charger\n]Socks\n", 2],
    ["the words of a line that is mostly the same", "Pack the bag tonight.\nBuy milk", "Pack the red bag tomorrow.\nBuy milk", "Pack the +[red ]bag -[tonight.]+[tomorrow.]\nBuy milk", 1],
    ["a rewritten line whole", "Buy eggs\n", "Call the vet\n", "-[Buy eggs\n]+[Call the vet\n]", 1],
    ["a line added after a last line without a break", "a\nb", "a\nb\nc", "a\nb+[\nc]", 1]
  ])("shows %s", (_, before, after, expected, count) => {
    expect(shown(before, after)).toBe(expected);
    expect(hunks(diffText(before, after))).toBe(count);
  });

  it("rebuilds the text with any changes left out", () => {
    const before = "one\ntwo\nthree\n", after = "one\nTWO\nthree\nfour\n";
    const parts = diffText(before, after);
    expect(compose(parts, new Set())).toBe(after);
    expect(compose(parts, new Set([0, 1]))).toBe(before);
    expect(compose(parts, new Set([0]))).toBe("one\ntwo\nthree\nfour\n");
  });
});
