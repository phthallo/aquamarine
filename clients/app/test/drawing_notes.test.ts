import { expect, test } from "vitest";
import { fromMarkdown, openFence, schema, toMarkdown } from "../src/editor/markdown_doc";
import { withBlock, withoutBlock } from "../src/drawing/block";

const DRAWING = "```drawing\ntimeline: The cell theory\n- 1665 | Hooke names cells\n```";

test("a drawing in a note, also one that can't be read, stays as it is written", () => {
  for (const block of [
    `${DRAWING}\n`,
    `${DRAWING}\n${DRAWING}\n`,
    `> ${DRAWING.replaceAll("\n", "\n> ")}\n`,
    `- a\n\n  ${DRAWING.replaceAll("\n", "\n  ")}\n- b\n`,
    DRAWING.slice(0, -3),
    DRAWING.slice(0, 30),
    "~~~~drawing\nsimulation: Of a later version\n  run()\n~~~~\n",
    DRAWING.replace("Hooke", "x".repeat(60_000))
  ]) {
    const note = `Before\n\n${block}`;
    const parsed = fromMarkdown(note);
    expect(toMarkdown(parsed.doc, parsed)).toBe(note);
    const typed = schema.nodes.paragraph.create(null, schema.text("After an edit"));
    expect(toMarkdown(parsed.doc.copy(parsed.doc.content.replaceChild(0, typed)), parsed)).toBe(`After an edit\n\n${block}`);
  }
});

test("code that was never closed doesn't take in what is put after it", () => {
  for (const [body, closed] of [["A\n\n```js\ncode", "A\n\n```js\ncode\n```\n\n"], ["~~~~\ncode\n", "~~~~\ncode\n~~~~\n"]]) {
    const parsed = fromMarkdown(body);
    expect(toMarkdown(parsed.doc.copy(parsed.doc.content.addToEnd(fromMarkdown(DRAWING).doc.firstChild!)), parsed).trimEnd()).toBe(closed + DRAWING);
    expect(withBlock(body, DRAWING, openFence(body))).toBe(`${closed.trimEnd()}\n\n${DRAWING}\n`);
  }
  for (const body of ["```js\ncode\n```", "- a\n  ```\n  code", "> ```\n> code", "A"]) expect(openFence(body)).toBe("");
});

test("Undo takes a drawing out of a note and leaves every other line", () => {
  expect(withoutBlock(`A\n\n${DRAWING}\n\n\n\nB\n`, DRAWING)).toBe("A\n\n\n\nB\n");
  expect(withoutBlock(`A\n\n${DRAWING}\n`, DRAWING)).toBe("A\n");
});
