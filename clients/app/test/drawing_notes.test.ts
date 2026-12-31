import { expect, test } from "vitest";
import { fromMarkdown, schema, toMarkdown } from "../src/editor/markdown_doc";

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
