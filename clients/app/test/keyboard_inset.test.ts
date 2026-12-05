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

afterEach(() => vi.unstubAllGlobals());

describe("watchKeyboardInset", () => {
  it("sets the covered height as a length and returns to 0px when the keyboard closes", () => {
    const view = new FakeViewport();
    vi.stubGlobal("visualViewport", view);
    const stop = watchKeyboardInset();
    expect(inset()).toBe("0px");
    view.resize(window.innerHeight - 300);
    expect(inset()).toBe("300px");
    view.resize(window.innerHeight);
    expect(inset()).toBe("0px");
    stop();
    expect(inset()).toBe("");
    view.resize(window.innerHeight - 300);
    expect(inset()).toBe("");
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
