import { afterEach, describe, expect, it, vi } from "vitest";
import { afterText } from "../src/editor/suggest";

// A paragraph from x 100 to 500 with 20 px lines, whose text and answers are
// drawn at `drawn` ([left, right, line]). jsdom does no layout.
type Drawn = [number, number, number];
function place(drawn: Drawn[], start: [number, number], end: [number, number], width: number, used?: number) {
  const rect = ([left, right, line]: Drawn) => new DOMRect(left, line * 20, right - left, 20);
  const caret = ([x, line]: [number, number]) => new DOMRect(x, line * 20, 0, 20);
  const el = document.createElement("p");
  document.body.append(el);
  el.getBoundingClientRect = () => new DOMRect(100, 0, 400, 40);
  Range.prototype.getClientRects = () => drawn.map(rect) as unknown as DOMRectList;
  return afterText(el, caret(start), caret(end), width, used);
}

describe("the place after a paragraph's last word", () => {
  const before = Range.prototype.getClientRects;
  afterEach(() => { Range.prototype.getClientRects = before; document.body.replaceChildren(); vi.restoreAllMocks(); });

  it.each<[string, Drawn[], [number, number], [number, number], number, number | undefined, { left: number; top: number } | null]>([
    ["stands 12 px after the text", [[100, 200, 0]], [100, 0], [200, 0], 150, undefined, { left: 212, top: 0 }],
    ["has no room on a full line", [[100, 400, 0]], [100, 0], [400, 0], 150, undefined, null],
    ["looks at the last line only", [[100, 490, 0], [100, 180, 1]], [100, 0], [180, 1], 150, undefined, { left: 192, top: 20 }],
    ["leaves an answer at the far end uncovered", [[100, 200, 0], [440, 500, 0]], [100, 0], [200, 0], 150, undefined, { left: 212, top: 0 }],
    ["has no room between the text and an answer", [[100, 200, 0], [340, 500, 0]], [100, 0], [200, 0], 150, undefined, null],
    ["stands after an answer that has room behind it", [[100, 200, 0], [210, 260, 0]], [100, 0], [200, 0], 150, undefined, { left: 272, top: 0 }],
    ["stands after another one on the line", [[100, 200, 0]], [100, 0], [200, 0], 100, 112, { left: 324, top: 0 }],
    ["stands left of right-to-left text", [[400, 500, 0]], [500, 0], [400, 0], 150, undefined, { left: 238, top: 0 }],
    ["has no room left of a full right-to-left line", [[200, 500, 0]], [500, 0], [200, 0], 150, undefined, null]
  ])("%s", (_name, drawn, start, end, width, used, at) => {
    const found = place(drawn, start, end, width, used);
    expect(found && { left: found.left, top: found.top }).toEqual(at);
  });
});
