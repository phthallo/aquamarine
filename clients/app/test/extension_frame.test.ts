// @vitest-environment jsdom
import { describe, it, expect, onTestFinished, vi } from "vitest";
import { connectFrame, sandboxedFrame } from "../src/extensions/frame_host";
import { runFrame } from "../src/extensions/frame.js";
import { formPage, html, tabs } from "../src/extensions/ui.js";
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

describe("a field of a form page that takes the focus", () => {
  // jsdom lays nothing out, so each element's place is given.
  const place = (el: Element, top: number, bottom: number) => { el.getBoundingClientRect = () => ({ top, bottom, height: bottom - top } as DOMRect); };
  const settled = () => new Promise((done) => setTimeout(done, 5));

  it("has the app show it below the title row, but not when it was pressed or only the window got the focus back", async () => {
    const root = document.body.appendChild(document.createElement("div"));
    onTestFinished(() => root.remove());
    const sent: Record<string, unknown>[] = [];
    let toFrame: (m: unknown) => void = () => {};
    runFrame(root, { post: (m: Record<string, unknown>) => sent.push(m), onMessage: (fn: (m: unknown) => void) => { toFrame = fn; } }, document.createElement("div"), false);
    toFrame({ t: "render", path: "ana/edit", html: sanitizeView(String(formPage({ title: "Edit Ana", fields: [{ html: html`<input name="full_name"><input name="email">` }] } as object))) });
    const [name, email] = ["full_name", "email"].map((n) => root.querySelector<HTMLInputElement>(`[name="${n}"]`)!);
    place(root.querySelector(".ext-form-head")!, 543, 633);
    place(name, 550, 586);
    place(email, 610, 646);
    const shown = () => sent.splice(0).filter((m) => m.t === "show");

    name.focus();
    await settled();
    expect(shown()).toEqual([{ t: "show", top: 460, bottom: 586 }]);
    email.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
    email.focus();
    email.click();
    await settled();
    expect(shown()).toEqual([]);
    // As the browser sends them when the window loses the focus and gets it back.
    email.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    email.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    root.querySelector<HTMLElement>("[data-save]")!.focus();
    await settled();
    expect(shown()).toEqual([]);
  });

  it("scrolls the page only as far as the field needs, and not for one in view", () => {
    const frame = sandboxedFrame("view");
    const pane = document.body.appendChild(document.createElement("div"));
    pane.append(frame.el);
    onTestFinished(() => { frame.destroy(); pane.remove(); vi.unstubAllGlobals(); });
    let toHost: (m: unknown) => void = () => {};
    frame.onMessage = (fn) => { toHost = fn; };
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [] });
    pane.style.overflowY = "auto";
    vi.spyOn(pane, "clientHeight", "get").mockReturnValue(700);
    vi.spyOn(pane, "scrollHeight", "get").mockReturnValue(1500);
    vi.stubGlobal("innerHeight", 800);
    // The view shows the frame from 400 to 1100.
    place(pane, 50, 750);
    place(frame.el, -350, 1150);
    const scrolls = Object.entries({
      "behind the title row": [377, 500], "just below it": [400, 536], "just above the lower edge": [1005, 1095], "below that edge": [1050, 1140],
      "too tall, with its end in view": [200, 1050], "too tall, and filling the view": [300, 1200]
    }).map(([where, [top, bottom]]) => {
      pane.scrollTop = 400;
      toHost({ t: "show", top, bottom });
      return [where, pane.scrollTop - 400];
    });
    expect(Object.fromEntries(scrolls)).toEqual({
      "behind the title row": -39, "just below it": 0, "just above the lower edge": 0, "below that edge": 56,
      "too tall, with its end in view": -50, "too tall, and filling the view": 0
    });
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
