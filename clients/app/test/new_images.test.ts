import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fromMarkdown } from "../src/editor/markdown_doc";

// The texts the server saves for an AI that read outside text, which the
// Rust test `an_ai_adds_no_image_that_loads` checks.
const { cases } = JSON.parse(readFileSync(resolve(__dirname, "../../../crates/aquamarine-core/tests/fixtures/new_images.json"), "utf8"));

function images(text: string) {
  const found: string[] = [];
  fromMarkdown(text).doc.descendants((node) => { if (node.type.name === "image") found.push(node.attrs.src); });
  return found;
}

describe("images from an AI that read outside text", () => {
  it.each(cases as { name: string; expected: string }[])("$name", ({ expected }) => {
    expect(images(expected).filter((src) => /evil/i.test(src))).toEqual([]);
  });

  it("still opens the note's own images", () => {
    const own = cases.find((c: { name: string }) => c.name === "image of the note");
    expect(images(own.expected)).toEqual(["https://pics.example/old.png"]);
  });
});
