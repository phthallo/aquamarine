// @vitest-environment jsdom
import { describe, it, expect, onTestFinished, vi } from "vitest";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Button } from "../src/ui/button";

describe("a disabled Button", () => {
  it("with a title can be focused, shows and describes the reason and does nothing, until it is enabled", () => {
    const [why, setWhy] = createSignal<{ disabled: boolean; title?: string }>({ disabled: true, title: "Save your edits first" });
    const clicked = vi.fn();
    const submitted = vi.fn((e: SubmitEvent) => e.preventDefault());
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <form onSubmit={submitted}><Button type="submit" {...why()} onClick={clicked}>Run now</Button></form>, root);
    onTestFinished(() => { dispose(); root.remove(); });
    const button = root.querySelector("button")!;
    const shown = () => document.querySelector("[role=tooltip]")?.textContent;

    button.focus();
    expect(document.activeElement).toBe(button);
    expect(shown()).toBe("Save your edits first");
    expect([button.getAttribute("aria-disabled"), button.getAttribute("aria-description")]).toEqual(["true", "Save your edits first"]);
    button.click();
    expect([clicked.mock.calls.length, submitted.mock.calls.length]).toEqual([0, 0]);

    // The screen drew again with the same reason.
    setWhy({ disabled: true, title: "Save your edits first" });
    expect(shown()).toBe("Save your edits first");

    setWhy({ disabled: false });
    expect(shown()).toBeUndefined();
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    button.click();
    expect([clicked.mock.calls.length, submitted.mock.calls.length]).toEqual([1, 1]);
  });

  it("shows the reason as a note when a finger taps it, which gets no tooltip", async () => {
    const clicked = vi.fn();
    const root = document.body.appendChild(document.createElement("div"));
    const dispose = render(() => <Button disabled title="Save your edits first" onClick={clicked}>Run now</Button>, root);
    onTestFinished(() => { dispose(); root.remove(); document.getElementById("note")?.remove(); });
    const button = root.querySelector("button")!;
    button.dispatchEvent(Object.assign(new Event("pointerdown", { bubbles: true }), { pointerType: "touch" }));
    button.click();
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toContain("Save your edits first"));
    expect(clicked).not.toHaveBeenCalled();
  });

  it("whose title only repeats its name is out of the Tab order like any other", () => {
    const root = document.createElement("div");
    const dispose = render(() => <Button disabled aria-label="Next week" title="Next week" />, root);
    onTestFinished(dispose);
    expect(root.querySelector("button")!.disabled).toBe(true);
  });
});
