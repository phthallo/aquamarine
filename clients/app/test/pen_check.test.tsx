// @vitest-environment jsdom
import { describe, it, expect, onTestFinished, vi } from "vitest";
import { render } from "solid-js/web";
import { EinkDisplay } from "../src/screens/settings/eink";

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
});
