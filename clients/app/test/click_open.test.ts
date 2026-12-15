import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clickOpener, type OpenTarget } from "../src/click_open";

// Wired as the shell wires it: `track` in the window's capture phase, the
// feature's handler on the target, `release` in the window's bubble phase.
function setup(enabled: boolean) {
  const current: string[] = [];
  const tabs: string[] = [];
  const otherwise: string[] = [];
  const opener = clickOpener({
    enabled: () => enabled,
    delay: () => 225,
    current: (t: OpenTarget) => current.push(t.path),
    newTab: (t: OpenTarget) => tabs.push(t.path)
  });
  const button = document.createElement("button");
  document.body.append(button);
  const track = (e: MouseEvent) => opener.track(e);
  const release = (e: MouseEvent) => opener.release(e);
  window.addEventListener("click", track, true);
  window.addEventListener("click", release);
  button.addEventListener("click", () => opener.open({ path: "calendar" }, () => otherwise.push("calendar")));
  const click = (detail: number) => button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail }));
  const dispose = () => {
    window.removeEventListener("click", track, true);
    window.removeEventListener("click", release);
    opener.dispose();
    button.remove();
  };
  return { opener, current, tabs, otherwise, click, dispose };
}

describe("a click that opens a route", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("opens at once in the current tab with double-click new tab off, and a double click opens nothing more", () => {
    const s = setup(false);
    s.click(1);
    expect(s.current).toEqual(["calendar"]);
    s.click(2);
    vi.advanceTimersByTime(1000);
    expect(s.current).toEqual(["calendar"]);
    expect(s.tabs).toEqual([]);
    expect(s.otherwise).toEqual([]);
    s.dispose();
  });

  it("waits out the double-click window before the current tab with it on, and a double click opens a new tab", () => {
    const s = setup(true);
    s.click(1);
    expect(s.current).toEqual([]);
    vi.advanceTimersByTime(225);
    expect(s.current).toEqual(["calendar"]);

    s.click(1);
    s.click(2);
    vi.advanceTimersByTime(1000);
    expect(s.current).toEqual(["calendar"]);
    expect(s.tabs).toEqual(["calendar"]);
    expect(s.otherwise).toEqual([]);
    s.dispose();
  });

  it.each([["off", false], ["on", true]])("leaves keyboard activation and calls outside a click to the caller with it %s", (_name, on) => {
    const s = setup(on);
    s.click(0);
    expect(s.opener.open({ path: "calendar" }, () => s.otherwise.push("outside"))).toBe(false);
    expect(s.otherwise).toEqual(["calendar", "outside"]);
    expect(s.current).toEqual([]);
    expect(s.tabs).toEqual([]);
    s.dispose();
  });
});
