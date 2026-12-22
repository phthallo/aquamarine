// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { hideCutRows } from "../src/eink_rows";

const drawn = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done)));

// jsdom lays nothing out: a pane at the top of the page with its rows one
// under another, moved up by the pane's scroll position.
function widget(height: number, rows: number[], className = "widget-body") {
  const pane = document.createElement("div");
  pane.className = className;
  const total = rows.reduce((sum, h) => sum + h, 0);
  Object.defineProperties(pane, { clientHeight: { value: height }, scrollHeight: { value: total } });
  pane.getBoundingClientRect = () => ({ top: 0, bottom: height, height }) as DOMRect;
  let top = 0;
  for (const h of rows) {
    const row = pane.appendChild(document.createElement("div"));
    const at = top;
    row.getBoundingClientRect = () => ({ top: at - pane.scrollTop, bottom: at - pane.scrollTop + h, height: h }) as DOMRect;
    top += h;
  }
  document.body.append(pane);
  return pane;
}

let stop = () => {};
afterEach(() => { stop(); document.body.replaceChildren(); });

describe("whole rows in a scrolling widget on e-ink", () => {
  it("hides the row at the bottom edge until it is scrolled to, and shows it again when stopped", async () => {
    const pane = widget(100, [40, 40, 40, 40]);
    stop = hideCutRows();
    await drawn();
    expect(pane.style.clipPath).toBe("inset(0 0 20px)");

    pane.scrollTop = 20;
    pane.dispatchEvent(new Event("scroll"));
    await drawn();
    expect(pane.style.clipPath).toBe("");

    pane.scrollTop = 0;
    pane.dispatchEvent(new Event("scroll"));
    await drawn();
    expect(pane.style.clipPath).toBe("inset(0 0 20px)");
    stop();
    expect(pane.style.clipPath).toBe("");
  });

  it("hides the cut row of a list that scrolls inside a widget, and keeps the widget's other rows", async () => {
    const body = widget(200, [80]);
    const list = widget(111, [55, 79, 79], "cal-agenda");
    body.append(list);
    stop = hideCutRows();
    await drawn();
    expect([body.style.clipPath, list.style.clipPath]).toEqual(["", "inset(0 0 56px)"]);
  });

  it("keeps a long text and a row that fills most of the widget", async () => {
    const text = widget(100, [400]);
    const short = widget(50, [10, 80]);
    stop = hideCutRows();
    await drawn();
    expect([text.style.clipPath, short.style.clipPath]).toEqual(["", ""]);
  });
});
