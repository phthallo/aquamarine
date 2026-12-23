import { describe, it, expect } from "vitest";
import fixture from "../src/capture_kinds.fixture.json";
import { kindOf, LIMITS, newPiece, overLimit } from "../src/capture_kinds";

const MB = 1024 * 1024;
// Only the size is read, so none of it is made.
const piece = (size: number) => ({ ...newPiece(new File([], "a.bin")), file: { size } as File });

describe("what a capture holds", () => {
  it("has the limits that the Android share screen has", () => {
    expect(LIMITS).toEqual(fixture.limits);
  });

  it.each(fixture.kinds)("reads $type $name as a $kind", ({ type, name, kind }) => {
    expect(kindOf(type, name)).toBe(kind);
  });

  it("keeps back what is over a limit, and lets later files that fit go", () => {
    const large = piece(25 * MB + 1);
    const full = [1, 2, 3, 4].map(() => piece(24 * MB));
    const past = piece(5 * MB);
    const fits = piece(4 * MB);
    expect([...overLimit([large, ...full, past, fits])]).toEqual([[large.id, "Too large to send"], [past.id, "Over 100 MB"]]);
  });

  it("counts only files that can go towards the 10", () => {
    const large = piece(25 * MB + 1);
    const pieces = [large, ...Array.from({ length: 11 }, () => piece(1))];
    expect([...overLimit(pieces)]).toEqual([[large.id, "Too large to send"], [pieces[11].id, "Over 10 files"]]);
  });
});
