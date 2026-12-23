// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { INSETS_EVENT, watchAndroidInsets } from "../src/android_insets";

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute("style");
});

const edges = () => ["top", "right", "bottom", "left"].map((side) => document.documentElement.style.getPropertyValue(`--android-${side}`));

it("sets the edges the phone's bars cover, and again when the phone is turned", () => {
  let covered = '{"top":24,"right":0,"bottom":47.62,"left":0}';
  vi.stubGlobal("aquamarineAndroid", { insets: () => covered });
  watchAndroidInsets();
  expect(edges()).toEqual(["24px", "0px", "47.62px", "0px"]);
  covered = '{"top":24,"right":48,"bottom":0,"left":0}';
  window.dispatchEvent(new Event(INSETS_EVENT));
  expect(edges()).toEqual(["24px", "48px", "0px", "0px"]);
});

it("covers nothing before the phone has measured", () => {
  vi.stubGlobal("aquamarineAndroid", { insets: () => "{}" });
  watchAndroidInsets();
  expect(edges()).toEqual(["0px", "0px", "0px", "0px"]);
});
