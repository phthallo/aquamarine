// @vitest-environment jsdom
import { describe, it, expect, onTestFinished, vi } from "vitest";
import { connectFrame, sandboxedFrame } from "../src/extensions/frame_host";
import { runFrame } from "../src/extensions/frame.js";
import { formPage, html, tabs } from "../src/extensions/ui.js";
import { trackPointer } from "../src/point_context";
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

describe("the record under the pointer in a frame", () => {
  const drawn = (inner: string) => {
    const root = document.body.appendChild(document.createElement("div"));
    onTestFinished(() => root.remove());
    const sent: Record<string, unknown>[] = [];
    let toFrame: (m: unknown) => void = () => {};
    runFrame(root, { post: (m: Record<string, unknown>) => sent.push(m), onMessage: (fn: (m: unknown) => void) => { toFrame = fn; } }, document.createElement("div"), false);
    toFrame({ t: "render", path: "", html: inner });
    const over = (selector: string) => {
      sent.length = 0;
      root.querySelector(selector)!.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      return sent.filter((m) => m.t === "point").map((m) => [m.ref, m.label]);
    };
    return { over };
  };

  it("is said again as the pointer comes back to it, and on one record's page is that record", () => {
    const { over } = drawn(`<ul><li data-record="people/1"><strong>Ana</strong></li></ul><p>End</p>`);
    expect(over("li")).toEqual([["people/1", "Ana"]]);
    expect(over("li")).toEqual([]);
    document.documentElement.dispatchEvent(new MouseEvent("pointerleave"));
    expect(over("li")).toEqual([["people/1", "Ana"]]);
    expect(over("p")).toEqual([["", ""]]);

    const page = drawn(`<header class="ext-record-head" data-record="people/2"><h1>Bo Reed</h1></header><p>Gift ideas</p><ul><li data-record="people/1"><strong>Ana</strong></li></ul>`);
    expect(page.over("p")).toEqual([["people/2", "Bo Reed"]]);
    expect(page.over("li")).toEqual([["people/1", "Ana"]]);
  });

  // Chromium sends the document no event of a pointer that goes into a frame.
  it("stands for the pointer until it moves over the app again", () => {
    const pointer = trackPointer();
    onTestFinished(pointer.stop);
    const frame = document.body.appendChild(document.createElement("iframe"));
    onTestFinished(() => frame.remove());
    const original = document.elementsFromPoint;
    document.elementsFromPoint = () => [document.body];
    onTestFinished(() => { document.elementsFromPoint = original; });
    document.dispatchEvent(new MouseEvent("pointermove", { clientX: 5, clientY: 5 }));
    expect(pointer.element()).toBe(document.body);
    frame.dispatchEvent(new Event("frame-pointed", { bubbles: true }));
    expect(pointer.element()).toBe(frame);
    document.dispatchEvent(new MouseEvent("pointermove", { clientX: 6, clientY: 5 }));
    expect(pointer.element()).toBe(document.body);
  });
});

describe("a field of a form page that takes the focus", () => {
  // jsdom lays nothing out, so each element's place is given.
  const place = (el: Element, top: number, bottom: number) => { el.getBoundingClientRect = () => ({ top, bottom, height: bottom - top } as DOMRect); };
  const settled = () => new Promise((done) => setTimeout(done, 5));
  // A form page in a frame, and what the frame has asked the app to show.
  const formFrame = (fields: string) => {
    const root = document.body.appendChild(document.createElement("div"));
    onTestFinished(() => root.remove());
    const sent: Record<string, unknown>[] = [];
    let toFrame: (m: unknown) => void = () => {};
    runFrame(root, { post: (m: Record<string, unknown>) => sent.push(m), onMessage: (fn: (m: unknown) => void) => { toFrame = fn; } }, document.createElement("div"), false);
    const draw = (inner = fields) => toFrame({ t: "render", path: "ana/edit", html: sanitizeView(String(formPage({ title: "Edit Ana", action: "save", fields: [{ html: html([inner] as unknown as TemplateStringsArray) }] } as object))) });
    draw();
    return { root, toFrame, draw, asked: (t = "show") => sent.splice(0).filter((m) => m.t === t) };
  };

  it("has the app show it below the title row, but not when it was pressed or only the window got the focus back", async () => {
    const { root, asked: shown } = formFrame('<input name="full_name"><input name="email">');
    const [name, email] = ["full_name", "email"].map((n) => root.querySelector<HTMLInputElement>(`[name="${n}"]`)!);
    place(root.querySelector(".ext-form-head")!, 543, 633);
    place(name, 550, 586);
    place(email, 610, 646);

    name.focus();
    await settled();
    expect(shown()).toEqual([{ t: "show", top: 460, bottom: 586, height: 36, label: 0 }]);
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

  it("says how far above the field its label starts, also for the on-screen keyboard", async () => {
    const { root, toFrame, asked } = formFrame(`
      <label class="ext-field"><span>Goes by</span><input name="wrapped"></label>
      <label for="writing">Notes</label><textarea id="writing" name="apart"></textarea>
      <label class="ext-check"><input type="checkbox" name="beside"> Two lines</label>
      <div class="ext-field"><span>Photo</span><label class="ext-image-input"><input type="file" name="file"><span>Choose</span></label></div>
      <div class="ext-field"><span id="heading">Other names</span><input type="hidden" name="had"><div class="ext-repeat"><input name="row"></div><div class="ext-repeat"><input name="later"></div></div>`);
    place(root.querySelector(".ext-form-head")!, 0, 90);
    const field = (name: string) => root.querySelector<HTMLElement>(`[name="${name}"]`)!;
    const at = (name: string, label: Element) => { place(label, 300, 360); place(field(name), 320, 350); };
    at("wrapped", field("wrapped").closest("label")!);
    at("apart", root.querySelector('[for="writing"]')!);
    at("beside", field("beside").closest("label")!);
    at("row", root.querySelector("#heading")!);
    at("later", root.querySelector("#heading")!);
    place(field("row").closest(".ext-repeat")!, 315, 355);
    place(field("file").closest(".ext-field")!, 300, 380);
    place(field("file").closest("label")!, 325, 370);
    const said: Record<string, unknown> = {};
    for (const name of ["wrapped", "apart", "beside", "file", "row", "later"]) {
      field(name).focus();
      await settled();
      said[name] = asked().map((m) => [m.top, m.bottom, m.label]);
    }
    expect(said).toEqual({ wrapped: [[230, 350, 20]], apart: [[230, 350, 20]], beside: [[230, 360, 20]], file: [[235, 370, 25]], row: [[230, 350, 20]], later: [[230, 350, 0]] });
    field("wrapped").focus();
    toFrame({ t: "reveal" });
    expect(asked("typing")).toEqual([{ t: "typing", top: 230, bottom: 350, height: 30, label: 20 }]);
  });

  it("asks for a focus the person just moved and for an error, also when a redraw has put it back", async () => {
    const { root, draw, asked } = formFrame('<input name="full_name">');
    root.querySelector<HTMLElement>("[name=full_name]")!.focus();
    draw();
    await settled();
    expect(asked().filter((m) => !m.kept)).toHaveLength(1);
    root.querySelector("form")!.requestSubmit();
    draw(`<label class="ext-field invalid"><span>Name</span><input name="full_name"><small class="ext-field-error">Taken</small></label>`);
    await settled();
    expect(asked().filter((m) => !m.kept)).toHaveLength(1);
  });

  // The form page in a pane 600px high, under a title row of 90px. An
  // element's `title` says where it is in the frame.
  const inPane = () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const [top, bottom] = this.matches(".ext-form-head") ? [0, 90] : (this.getAttribute("title") || "0-0").split("-").map(Number);
      return { top, bottom, height: bottom - top } as DOMRect;
    });
    const frame = sandboxedFrame("view");
    const pane = document.body.appendChild(document.createElement("div"));
    pane.style.overflowY = "auto";
    Object.defineProperties(pane, { scrollHeight: { value: 3000 }, clientHeight: { value: 600 } });
    pane.append(frame.el);
    const root = document.body.appendChild(document.createElement("div"));
    onTestFinished(() => { vi.restoreAllMocks(); frame.destroy(); pane.remove(); root.remove(); });
    place(pane, 0, 600);
    frame.el.getBoundingClientRect = () => ({ top: -pane.scrollTop, bottom: 3000 - pane.scrollTop } as DOMRect);
    let toHost: (m: unknown) => void = () => {};
    frame.onMessage = (fn) => { toHost = fn; };
    connectFrame(frame, {} as never);
    let toFrame: (m: unknown) => void = () => {};
    runFrame(root, { post: (m: unknown) => toHost(m), onMessage: (fn: (m: unknown) => void) => { toFrame = fn; } }, document.createElement("div"), false);
    const draw = (inner: string, path = "ana/edit") => toFrame({ t: "render", path, html: sanitizeView(String(formPage({ title: "Edit", action: "save", fields: [{ html: html([inner] as unknown as TemplateStringsArray) }] } as object))) });
    // Where the page is after the focus went to `focus`, the person scrolled
    // to `from` and the page was drawn again.
    return async (focus: string, before: string, from: number, after: string, path?: string) => {
      draw("", "other");
      draw(before);
      root.querySelector<HTMLElement>(focus)!.focus();
      await settled();
      pane.scrollTop = from;
      draw(after, path);
      await settled();
      return pane.scrollTop;
    };
  };
  const nameAt = (top: number) => `<label class="ext-field" title="${top - 24}-${top + 36}"><span>Name</span><input name="full_name" title="${top}-${top + 36}"></label>`;

  it("shows the control that takes the focus from a row that is gone", async () => {
    const after = inPane();
    const rows = (...tops: number[]) => tops.map((top) => `<button type="button" data-action="del" data-value="${top}" title="${top}-${top + 30}">Delete</button>`).join("");
    expect(await after('[data-value="580"]', rows(500, 540, 580), 480, rows(500, 540))).toBe(434);
    expect(await after('[data-value="580"]', rows(500, 540, 580), 480, rows(500, 540, 580))).toBe(480);
  });

  it("shows a field again that a redraw moved out of view, and otherwise keeps the page still", async () => {
    const after = inPane();
    const moved = (top: number, from: number, to: number) => after("[name=full_name]", nameAt(top), from, nameAt(to));
    expect({
      "content above got shorter": await moved(500, 380, 400),
      "content above got longer": await moved(500, 380, 1200),
      "partly in view, then out of it": await moved(500, 420, 400),
      "still in view": await moved(500, 380, 520),
      "same place, label out of view": await moved(500, 400, 500),
      "same place, partly in view": await moved(500, 420, 500),
      "scrolled away below it": await moved(500, 700, 400),
      "scrolled away above it": await moved(1200, 0, 1400)
    }).toEqual({
      "content above got shorter": 270, "content above got longer": 652, "partly in view, then out of it": 270, "still in view": 380,
      "same place, label out of view": 400, "same place, partly in view": 420, "scrolled away below it": 700, "scrolled away above it": 0
    });
  });

  it("shows the field that keeps the focus on another path", async () => {
    const after = inPane();
    expect(await after("[name=full_name]", nameAt(1200), 0, nameAt(1200), "ben/edit")).toBe(652);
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
      "too tall, with its end in view": [200, 1050], "too tall, and filling the view": [300, 1200],
      "only its label behind the title row": [410, 536, 30], "in view with its label": [440, 536, 30],
      "no room for its label, and in view": [400, 1090, 30], "no room for its label, and its end below": [420, 1110, 30]
    }).map(([where, [top, bottom, label]]) => {
      pane.scrollTop = 400;
      toHost({ t: "show", top, bottom, label });
      return [where, pane.scrollTop - 400];
    });
    expect(Object.fromEntries(scrolls)).toEqual({
      "behind the title row": -39, "just below it": 0, "just above the lower edge": 0, "below that edge": 56,
      "too tall, with its end in view": -50, "too tall, and filling the view": 0,
      "only its label behind the title row": -36, "in view with its label": 0,
      "no room for its label, and in view": 0, "no room for its label, and its end below": 15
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
