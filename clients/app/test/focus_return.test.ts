import { afterEach, describe, expect, it, vi } from "vitest";
import { focusScreen, watchFocus } from "../src/focus_return";

// Each test's page redraws a heading when it changes; REDRAWS stops a page
// that would otherwise go on for ever, so a loop fails the test, not the run.
const REDRAWS = 50;
const settle = () => new Promise((r) => setTimeout(r, 0));

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function heading(text: string) {
  const h1 = document.createElement("h1");
  h1.textContent = text;
  return h1;
}

describe("focus on a new screen", () => {
  it("leaves a heading in a note's text to the editor, which redraws it when it is marked", async () => {
    const main = document.createElement("main");
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    editor.append(heading("Plan"));
    main.append(editor);
    document.body.append(main);
    // The editor puts back what it drew when something else changes it.
    let redraws = 0;
    new MutationObserver(() => {
      if (redraws++ < REDRAWS) editor.replaceChildren(heading("Plan"));
    }).observe(editor, { attributes: true, subtree: true });
    stop = watchFocus();

    focusScreen(main);
    await settle();
    expect(redraws).toBe(0);
    expect(editor.contains(document.activeElement)).toBe(false);
  });

  it("moves focus once per task when moving it redraws the heading", async () => {
    const main = document.createElement("main");
    const close = document.createElement("button");
    main.append(heading("Lists"), close);
    document.body.append(main);
    // A screen that draws its heading again, with a new class, just after it
    // takes focus, as an editor's own observer does. A browser drops focus to
    // the page with the element; jsdom keeps it, so the blur stands in for that.
    let redraws = 0;
    main.addEventListener("focusin", (e) => {
      if (!(e.target instanceof HTMLHeadingElement) || redraws++ >= REDRAWS) return;
      queueMicrotask(() => {
        (e.target as HTMLElement).blur();
        const next = heading("Lists");
        next.className = `drawn-${redraws}`;
        main.replaceChildren(next);
      });
    });
    stop = watchFocus();
    close.focus();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");

    // The focused control goes, so focus goes to the screen's heading.
    close.blur();
    close.remove();
    await settle();
    expect(focus.mock.calls.length).toBeLessThanOrEqual(2);
    expect(redraws).toBeLessThanOrEqual(2);
  });
});
