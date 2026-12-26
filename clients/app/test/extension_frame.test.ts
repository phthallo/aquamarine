// @vitest-environment jsdom
import { describe, it, expect, onTestFinished } from "vitest";
import { sandboxedFrame } from "../src/extensions/frame_host";
import { runFrame } from "../src/extensions/frame.js";
import { html, tabs } from "../src/extensions/ui.js";
import { sanitizeView } from "../src/extensions/view";

const frameDoc = (kind: "view" | "widget") => {
  const frame = sandboxedFrame(kind);
  const doc = new DOMParser().parseFromString((frame.el as HTMLIFrameElement).srcdoc, "text/html");
  frame.destroy();
  return doc;
};

describe("an extension's frame document", () => {
  it("has the app's language, as its own document needs, and no second main landmark", () => {
    document.documentElement.lang = "en";
    const view = frameDoc("view");
    expect(view.documentElement.lang).toBe("en");
    expect(view.querySelector(".ext-view-body > .ext-html")).not.toBeNull();
    // The frame sits inside the app's own main.
    expect(view.querySelector("main")).toBeNull();
  });

  it("falls back to English when the app's language is not a language tag", () => {
    document.documentElement.lang = '"><script>';
    expect(frameDoc("view").documentElement.lang).toBe("en");
    document.documentElement.lang = "en";
  });
});

describe("a frame in a scrolled page", () => {
  it("is told how much of it is out of sight, so that a form page keeps its Save in view", () => {
    const frame = sandboxedFrame("view");
    const pane = document.body.appendChild(document.createElement("div"));
    pane.append(frame.el);
    onTestFinished(() => { frame.destroy(); pane.remove(); });
    const sent: unknown[] = [];
    frame.post = (m) => { sent.push(m); };
    const box = (top: number) => () => ({ top } as DOMRect);
    pane.getBoundingClientRect = box(50);
    for (const top of [-150, 80]) {
      frame.el.getBoundingClientRect = box(top);
      pane.dispatchEvent(new Event("scroll"));
    }
    expect(sent).toEqual([{ t: "scrolled", top: 200 }, { t: "scrolled", top: 0 }]);
  });
});

describe("ui.tabs in a frame", () => {
  it("names the panel after the chosen tab, and an arrow key goes to the next tab and keeps the focus there", () => {
    const page = (path: string) => sanitizeView(String(html`${tabs([{ label: "About", go: "ana" }, { label: "Gifts", go: "ana/gifts", count: 3 }], path, { label: "Ana", panel: "ana-page" })}<section id="ana-page">${path}</section>`));
    const root = document.createElement("div");
    document.body.append(root);
    const sent: Record<string, unknown>[] = [];
    let toFrame: (m: unknown) => void = () => {};
    runFrame(root, { post: (m: Record<string, unknown>) => sent.push(m), onMessage: (fn: (m: unknown) => void) => { toFrame = fn; } }, document.createElement("div"), false);
    const chosen = () => {
      const tab = root.querySelector<HTMLElement>('[role="tablist"] > [role="tab"][aria-selected="true"]')!;
      const panel = root.querySelector('[role="tabpanel"]')!;
      expect([panel.id, panel.getAttribute("aria-labelledby")]).toEqual([tab.getAttribute("aria-controls"), tab.id]);
      return tab;
    };

    toFrame({ t: "render", path: "ana", html: page("ana") });
    expect(chosen().textContent).toBe("About");
    chosen().focus();
    chosen().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    expect(sent.filter((m) => m.t === "go")).toEqual([{ t: "go", path: "ana/gifts", replace: true, confirm: null }]);

    toFrame({ t: "render", path: "ana/gifts", html: page("ana/gifts") });
    expect(chosen().textContent).toBe("Gifts 3");
    expect(document.activeElement).toBe(chosen());
    root.remove();
  });
});
