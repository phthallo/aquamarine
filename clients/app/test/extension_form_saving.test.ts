// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { connectFrame, inlineFrame } from "../src/extensions/frame_host";

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("extension form submit", () => {
  it("shows Saving on the submit button until the app answers, and gives it back when nothing renders", async () => {
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    const acts: string[] = [];
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], act: (action) => acts.push(action) });
    frame.post({ t: "render", html: `<form class="ext-form" data-action="save"><input type="text" name="title" value="Netflix"><button type="submit" class="btn-primary">Save</button></form>` });
    await settle();
    const button = () => frame.el.querySelector<HTMLButtonElement>("button[type=submit]")!;

    frame.el.querySelector("form")!.requestSubmit(button());
    await settle();
    expect(acts).toEqual(["save"]);
    expect([button().textContent, button().disabled, button().getAttribute("aria-busy")]).toEqual(["Saving…", true, "true"]);

    // A refused or failed save renders nothing, so the app hands the button back.
    frame.post({ t: "idle" });
    await settle();
    expect([button().textContent, button().disabled, button().getAttribute("aria-busy")]).toEqual(["Save", false, null]);
    frame.destroy();
  });

  it("draws a select as the app's menu button that sends the chosen value and runs its action", async () => {
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    const acts: [string, Record<string, unknown>][] = [];
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], act: (action, data) => acts.push([action, data]) });
    frame.post({ t: "render", html: `<label class="ext-field"><span>Sort</span><select name="sort" data-action="sort"><option value="new">Newest</option><option value="az">Name A to Z</option></select></label>` });
    await settle();
    const button = () => frame.el.querySelector<HTMLButtonElement>(".ext-select-button")!;
    const options = () => [...frame.el.querySelectorAll("[role=option]")].map((o) => o.textContent);
    expect([button().textContent, frame.el.querySelector("select")!.hidden, button().getAttribute("aria-expanded")]).toEqual(["Newest", true, "false"]);

    button().click();
    expect([button().getAttribute("aria-expanded"), options()]).toEqual(["true", ["Newest", "Name A to Z"]]);
    button().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    button().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle();
    expect([button().textContent, acts]).toEqual(["Name A to Z", [["sort", { value: "az" }]]]);
    frame.destroy();
  });
});
