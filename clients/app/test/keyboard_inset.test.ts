// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { watchKeyboardInset } from "../src/ui/keyboard-inset";

// jsdom has no visual viewport; the fake one takes whatever size the test sets.
class FakeViewport extends EventTarget {
  height = window.innerHeight;
  offsetTop = 0;
  scale = 1;
  resize(height: number, scale = 1) { this.height = height; this.scale = scale; this.dispatchEvent(new Event("resize")); }
}

const inset = () => document.documentElement.style.getPropertyValue("--kb-inset");
const keyboard = () => document.documentElement.hasAttribute("data-keyboard");

// The window as Android's app resizes it for the keyboard or a rotation.
const START = { width: window.innerWidth, height: window.innerHeight };
function resizeWindow(width: number, height: number, view?: FakeViewport) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
  if (view) view.height = height;
  window.dispatchEvent(new Event("resize"));
  view?.dispatchEvent(new Event("resize"));
}

afterEach(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(window, "innerWidth", { configurable: true, value: START.width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: START.height });
  document.body.replaceChildren();
});

describe("watchKeyboardInset", () => {
  it("sets the covered height as a length and returns to 0px when the keyboard closes", () => {
    const view = new FakeViewport();
    vi.stubGlobal("visualViewport", view);
    const stop = watchKeyboardInset();
    expect(inset()).toBe("0px");
    view.resize(window.innerHeight - 300);
    expect([inset(), keyboard()]).toEqual(["300px", true]);
    view.resize(window.innerHeight);
    expect([inset(), keyboard()]).toEqual(["0px", false]);
    stop();
    expect(inset()).toBe("");
    view.resize(window.innerHeight - 300);
    expect(inset()).toBe("");
  });

  it("marks the keyboard up when the window itself shrinks under it while a field has focus, but not for a rotation", () => {
    resizeWindow(390, 844);
    const view = new FakeViewport();
    vi.stubGlobal("visualViewport", view);
    const stop = watchKeyboardInset();
    const field = document.createElement("textarea");
    document.body.append(field);

    resizeWindow(390, 500, view);
    expect(keyboard()).toBe(false);
    resizeWindow(390, 844, view);
    field.focus();
    resizeWindow(390, 500, view);
    expect([inset(), keyboard()]).toEqual(["0px", true]);
    resizeWindow(390, 844, view);
    expect(keyboard()).toBe(false);

    resizeWindow(844, 390, view);
    expect(keyboard()).toBe(false);
    resizeWindow(844, 200, view);
    expect(keyboard()).toBe(true);
    resizeWindow(844, 390, view);
    stop();
  });

  it("scrolls a focused field in a sheet clear of the keyboard as it opens, but not on a plain scroll or outside a sheet", () => {
    const view = new FakeViewport();
    vi.stubGlobal("visualViewport", view);
    const stop = watchKeyboardInset();
    // jsdom has no layout: record the room each scroll asked to keep below the field.
    const asked: string[] = [];
    const field = (inSheet: boolean) => {
      const input = document.createElement("input");
      input.scrollIntoView = function () { asked.push(this.style.scrollMarginBottom); };
      const holder = document.createElement("div");
      if (inSheet) holder.setAttribute("role", "dialog");
      holder.append(input);
      document.body.append(holder);
      return input;
    };
    const outside = field(false);
    const inSheet = field(true);

    outside.focus();
    view.resize(window.innerHeight - 300);
    expect(asked).toEqual([]);
    view.resize(window.innerHeight);

    inSheet.focus();
    view.resize(window.innerHeight - 300);
    expect(asked).toEqual(["308px"]);
    view.dispatchEvent(new Event("scroll"));
    expect(asked).toEqual(["308px"]);
    stop();
  });

  it("ignores a viewport shrunk by pinch zoom", () => {
    const view = new FakeViewport();
    vi.stubGlobal("visualViewport", view);
    const stop = watchKeyboardInset();
    view.resize(window.innerHeight / 2, 2);
    expect(inset()).toBe("0px");
    stop();
  });

  it("sets 0px when the browser has no visual viewport", () => {
    vi.stubGlobal("visualViewport", undefined);
    const stop = watchKeyboardInset();
    expect(inset()).toBe("0px");
    stop();
  });
});
