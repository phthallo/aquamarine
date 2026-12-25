import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import MarkdownIt from "markdown-it";
import { Marked } from "marked";
import { fromMarkdown } from "../src/editor/markdown_doc";

// The texts the server saves for an AI that read outside text, which the
// Rust test `an_ai_adds_no_image_that_loads` checks.
const { cases } = JSON.parse(readFileSync(resolve(__dirname, "../../../crates/aquamarine-core/tests/fixtures/new_images.json"), "utf8"));

function images(text: string) {
  const found: string[] = [];
  fromMarkdown(text).doc.descendants((node) => { if (node.type.name === "image") found.push(node.attrs.src); });
  return found;
}

// An exported file in a viewer that knows nothing of the app's own syntax.
const viewer = MarkdownIt("commonmark", { html: true });
const other = new Marked();
const viewed = (text: string) => [viewer.render(text), other.parse(text) as string].flatMap((page) => page.match(/<img\b[^>]*/gi) ?? []);

describe("images from an AI that read outside text", () => {
  it.each(cases as { name: string; expected: string }[])("$name", ({ expected }) => {
    expect(images(expected).filter((src) => /evil/i.test(src))).toEqual([]);
    expect(viewed(expected).filter((tag) => /evil/i.test(tag))).toEqual([]);
  });

  it("still opens the note's own images", () => {
    const own = cases.find((c: { name: string }) => c.name === "image of the note");
    expect(images(own.expected)).toEqual(["https://pics.example/old.png"]);
  });
});
