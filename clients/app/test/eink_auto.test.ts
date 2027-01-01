// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/app", () => ({ onBackButtonPress: vi.fn() }));

import { einkOn, motionSettingOff, saveEink, saveMotionOff } from "../src/eink";
import { startEink } from "../src/eink_auto";
import { einkReader } from "../src/android";

const slowScreen = (slow: boolean) => vi.stubGlobal("matchMedia", (q: string) => ({ matches: slow && q === "(update: slow)" }));
const noteButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("#note button")].find((b) => b.textContent === label);
const noteText = () => (document.getElementById("note")?.hidden ? "" : document.getElementById("note")?.firstChild?.textContent ?? "");

afterEach(() => {
  saveEink(false);
  saveMotionOff(false);
  localStorage.clear();
  document.getElementById("note")?.remove();
  vi.unstubAllGlobals();
});

describe("turning the e-ink look on at start", () => {
  it("turns the look on once on an e-ink reader without changing the stored motion setting, and Undo keeps it off", async () => {
    slowScreen(false);
    startEink(true);
    expect([einkOn(), motionSettingOff()]).toEqual([true, false]);
    expect(noteText()).toBe("E-ink look turned on for this device");

    noteButton("Undo")!.click();
    await Promise.resolve();
    expect([einkOn(), motionSettingOff()]).toEqual([false, false]);

    startEink(true);
    expect([einkOn(), motionSettingOff()]).toEqual([false, false]);
  });

  it("offers the look once on another screen with slow updates", () => {
    slowScreen(true);
    startEink(false);
    expect(einkOn()).toBe(false);
    expect(noteText()).toBe("This looks like an e-ink screen");
    noteButton("Use e-ink look")!.click();
    expect([einkOn(), motionSettingOff()]).toEqual([true, false]);

    saveEink(false);
    document.getElementById("note")!.hidden = true;
    startEink(false);
    expect(noteText()).toBe("");
  });

  it("leaves an ordinary screen alone", () => {
    slowScreen(false);
    startEink(false);
    expect(einkOn()).toBe(false);
    expect(noteText()).toBe("");
  });
});

describe("recognising an e-ink reader from Android's Build fields", () => {
  it.each([
    [{ manufacturer: "ratta", brand: "Nomad" }, true],
    [{ manufacturer: "Rockchip", brand: "SUPERNOTE" }, true],
    [{ manufacturer: "Google", brand: "google" }, false],
    [{}, false]
  ])("%o is a reader: %s", (build, reader) => {
    expect(einkReader(JSON.stringify(build))).toBe(reader);
  });

  it("treats a missing or broken answer as not a reader", () => {
    expect(einkReader(undefined)).toBe(false);
    expect(einkReader("{not json")).toBe(false);
  });
});
