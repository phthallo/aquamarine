// @vitest-environment jsdom
import { beforeAll, expect, it } from "vitest";
import { catchStrayDrops } from "../src/stray_drops";

beforeAll(catchStrayDrops);

// What the page does with a drag of `types` over, then dropped on, `html`.
function drag(html: string, types: string[], taken = false) {
  document.body.innerHTML = html;
  const at = document.body.firstElementChild!;
  if (taken) at.addEventListener("drop", (e) => e.preventDefault());
  return ["dragover", "drop"].map((type) => {
    const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer: { types, dropEffect: "copy" } });
    at.dispatchEvent(event);
    return [event.defaultPrevented, event.dataTransfer.dropEffect];
  });
}

it.each([
  ["a file over a part of the page that takes none", "<p>Today</p>", ["Files"], [[true, "none"], [true, "copy"]]],
  ["a file over a note, which still shows that it takes it", '<div contenteditable="true"></div>', ["Files"], [[true, "copy"], [true, "copy"]]],
  ["a file over a file field, which is the browser's", '<input type="file">', ["Files"], [[false, "copy"], [false, "copy"]]],
  ["dragged text, which is the browser's", "<p>Today</p>", ["text/plain"], [[false, "copy"], [false, "copy"]]]
])("%s", (_, html, types, expected) => {
  expect(drag(html, types)).toEqual(expected);
});
