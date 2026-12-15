// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { sandboxedFrame } from "../src/extensions/frame_host";

const frameDoc = (kind: "view" | "widget") => {
  const frame = sandboxedFrame(kind);
  const doc = new DOMParser().parseFromString((frame.el as HTMLIFrameElement).srcdoc, "text/html");
  frame.destroy();
  return doc;
};

describe("an extension's frame document", () => {
  it("has the app's language and puts a view's content in a main landmark, as its own document needs", () => {
    document.documentElement.lang = "en";
    const view = frameDoc("view");
    expect(view.documentElement.lang).toBe("en");
    expect(view.querySelector("main.ext-view-body > .ext-html")).not.toBeNull();
    // A widget sits inside a page that has its own main.
    expect(frameDoc("widget").querySelector("main")).toBeNull();
  });

  it("falls back to English when the app's language is not a language tag", () => {
    document.documentElement.lang = '"><script>';
    expect(frameDoc("view").documentElement.lang).toBe("en");
    document.documentElement.lang = "en";
  });
});
