import { expect, it } from "vitest";
import { renderMessage } from "../src/markdown_render";

// What agents read in a message, people see.
it.each([
  "---\nto: agents\nnote: hidden\n---\n\nDone",
  "Done\n\n[//]: # (hidden)",
  "Done ![hidden](https://pics.test/a.png)",
  "Done %%hidden%%",
  "Done <!-- hidden -->",
  "[Done](https://garden.test \"hidden\")",
  "Done [](https://garden.test/hidden)",
  "Done\n\n[^1]: hidden",
  "| Done |\n|---|\n| a | hidden |",
  "```js hidden\nDone\n```",
  "[[hidden|Done]]",
  `Done ${[..."hidden"].map((c) => String.fromCodePoint(0xe0000 + c.charCodeAt(0))).join("")}`
])("shows all of %j", (text) => {
  const el = document.createElement("div");
  el.innerHTML = renderMessage(text);
  expect(el.textContent).toContain("Done");
  expect(el.textContent).toContain("hidden");
});

it("draws an ordinary message", () => {
  const html = renderMessage("1. Dig\n\n   ```sh\n   dig\n   ```\n2. [Sow](https://garden.test/sow) 👩‍💻\n\n| Bed |\n|---|\n| 1 |");
  expect(html).not.toContain("as-written");
  expect(html).toContain("👩‍💻");
});
