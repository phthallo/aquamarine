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
});
