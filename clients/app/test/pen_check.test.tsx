// @vitest-environment jsdom
import { describe, it, expect, onTestFinished, vi } from "vitest";
import { render } from "solid-js/web";
import { EinkDisplay } from "../src/screens/settings/eink";
import { PenCheck } from "../src/canvas/pen_check";

describe("Pen check", () => {
  it("shows in E-ink display after five taps on the hint off a Supernote, and opens full screen", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const dispose = render(() => <EinkDisplay />, host);
    onTestFinished(() => { dispose(); host.remove(); });
    const row = () => [...host.querySelectorAll("label")].find((l) => l.textContent === "Pen check");
    const hint = host.querySelector<HTMLElement>(".group-hint")!;
    for (let i = 0; i < 4; i++) hint.click();
    expect(row()).toBeUndefined();
    hint.click();
    expect(row()).toBeDefined();
    [...host.querySelectorAll("button")].find((b) => b.textContent === "Open")!.click();
    const dialog = await vi.waitFor(() => document.querySelector('[role="dialog"][aria-label="Pen check"]') ?? Promise.reject(new Error("not open")));
    [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Close")!.click();
    expect(document.querySelector('[aria-label="Pen check"]')).toBeNull();
  });

  it("shows Android's own pen position, over its density, beside the page's", async () => {
    const diagnostics = {
      density: 1.875,
      pen: { action: "ACTION_MOVE", x: 900, y: 1500, rawX: 900, rawY: 1500 },
      down: { action: "ACTION_DOWN", x: 750, y: 1500, rawX: 750, rawY: 1500 },
      webView: { x: 0, y: 0, width: 1404, height: 1872 },
      contentPadding: "0, 0, 0, 0",
      ime: "0, 0, 0, 0 hidden",
      firmware: { live: true, tx2: "ok, 0 byte reply", enableFullUiAuto: "true: java.lang.SecurityException" }
    };
    window.aquamarineAndroid = { setDarkBars() {}, leave() {}, penDiagnostics: () => JSON.stringify(diagnostics) };
    onTestFinished(() => { delete window.aquamarineAndroid; });
    const dispose = render(() => <PenCheck onClose={() => {}} />, document.body);
    onTestFinished(dispose);
    const layer = document.querySelector('[aria-label="Pen check"]')!;
    layer.dispatchEvent(new FakePointer("pointerdown", { bubbles: true, cancelable: true, pointerType: "pen", clientX: 420, clientY: 830, buttons: 1 }));
    const value = (label: string) => [...layer.querySelectorAll("dt")].find((dt) => dt.textContent === label)?.nextElementSibling?.textContent;
    await vi.waitFor(() => expect(value("Press: page minus Android")).toBe("20, 30"));
    expect(value("Android pen ÷ density")).toBe("480, 800 (move)");
    expect(value("WebView on screen")).toBe("0, 0, 1404 × 1872 px");
    expect(value("Inset ime")).toBe("0, 0, 0, 0 hidden");
    expect(value("Firmware enableFullUiAuto")).toBe("true: java.lang.SecurityException");
  });
});

// jsdom has no PointerEvent; without it the events lose their pointer fields.
class FakePointer extends MouseEvent {
  pointerId: number; pointerType: string;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? "mouse";
  }
}
