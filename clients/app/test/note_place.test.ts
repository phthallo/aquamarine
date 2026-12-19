import { afterEach, describe, it, expect, onTestFinished, vi } from "vitest";
import { render } from "solid-js/web";
import { clearNote, notice } from "../src/notify";
import { PageBar } from "../src/ui/pager";

// jsdom lays nothing out, so the note's and the bars' boxes are given here: a 1024x768 window, the note 40px tall ending 24px above its
// bottom edge.
const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect;
const frames = async (n: number, each?: (i: number) => void) => {
  for (let i = 0; i < n; i++) {
    each?.(i);
    await Promise.resolve();
    vi.advanceTimersByTime(16);
  }
};

afterEach(() => {
  clearNote();
  vi.useRealTimers();
});

describe("note placement", () => {
  it("lifts a note that stays off a bar that appears, and measures nothing while the page changes elsewhere, such as a list or a pan", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "Date"] });
    notice({ text: "Send crash reports?", action: { label: "Open settings", run() {} }, stay: true });
    const el = document.getElementById("note")!;
    el.style.bottom = "24px";
    el.getBoundingClientRect = () => rect(312, 704 - (Number.parseFloat(el.style.getPropertyValue("--note-lift")) || 0), 400, 40);
    await frames(2);

    const tray = document.createElement("div");
    tray.className = "today-tray";
    tray.setAttribute("data-bottom-chrome", "");
    const measured = vi.fn(() => rect(0, 700, 1024, 68));
    tray.getBoundingClientRect = measured;
    document.body.append(tray);
    await frames(20);
    expect(el.style.getPropertyValue("--note-lift")).toBe("52px");

    // A ticked task redrawn in a list, then a canvas pan: a transform
    // written every frame for two seconds.
    const list = document.createElement("ul");
    document.body.append(list);
    measured.mockClear();
    list.append(document.createElement("li"));
    list.firstElementChild!.className = "done";
    const world = document.createElement("div");
    document.body.append(world);
    await frames(125, (i) => { world.style.transform = `translate(${i}px, 0)`; });
    await frames(20);
    expect(measured).not.toHaveBeenCalled();
    expect(el.style.getPropertyValue("--note-lift")).toBe("52px");
    tray.remove();
    list.remove();
    world.remove();
  });

  it.each([
    ["marked as bottom chrome, such as the canvas toolbar or the bottom nav", (bar: HTMLElement) => bar.setAttribute("data-bottom-chrome", ""), "52px"],
    ["a document's status line", (bar: HTMLElement) => { bar.className = "doc-status"; }, "52px"],
    ["a bottom sheet", (bar: HTMLElement) => bar.setAttribute("role", "dialog"), "52px"],
    ["a paged list's Previous and Next, as on e-ink", (bar: HTMLElement) => {
      const pager = render(() => PageBar({ page: 0, pages: 2, onPage() {} }), bar);
      onTestFinished(pager);
      const nav = bar.querySelector<HTMLElement>("nav")!;
      nav.getBoundingClientRect = () => rect(312, 700, 400, 44);
    }, "52px"],
    ["not marked, such as a card on the page", () => {}, "0px"]
  ])("lifts off a bar along the bottom only when it is %s", async (_, mark, lift) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "Date"] });
    const bar = document.createElement("div");
    bar.style.position = "absolute";
    mark(bar);
    bar.getBoundingClientRect = () => rect(312, 700, 400, 44);
    document.body.append(bar);
    notice({ text: "Task done", action: { label: "Undo", run() {} }, stay: true });
    const el = document.getElementById("note")!;
    el.style.bottom = "24px";
    el.getBoundingClientRect = () => rect(312, 704 - (Number.parseFloat(el.style.getPropertyValue("--note-lift")) || 0), 400, 40);
    await frames(20);
    expect(el.style.getPropertyValue("--note-lift") || "0px").toBe(lift);
    bar.remove();
  });

  const show = (text: string) => {
    notice({ text, action: { label: "Undo", run() {} }, stay: true });
    const el = document.getElementById("note")!;
    el.style.bottom = "24px";
    el.getBoundingClientRect = () => rect(312, 704 - (Number.parseFloat(el.style.getPropertyValue("--note-lift")) || 0), 400, 40);
    return el;
  };
  const bottomBar = () => {
    const bar = document.createElement("div");
    bar.getBoundingClientRect = () => rect(312, 700, 400, 44);
    return bar;
  };

  it("lifts the next note off a bar that came while no note was shown", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "Date"] });
    show("Task done");
    await frames(20);
    clearNote();
    await frames(20);
    const bar = bottomBar();
    bar.setAttribute("data-bottom-chrome", "");
    document.body.append(bar);
    await frames(20);
    const el = show("Task done");
    await frames(20);
    expect(el.style.getPropertyValue("--note-lift")).toBe("52px");
    bar.remove();
  });

  it("lifts a note that stays off a toolbar marked as bottom chrome while it is shown, such as the keyboard toolbar", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "Date"] });
    const bar = bottomBar();
    document.body.append(bar);
    const el = show("Send crash reports?");
    await frames(20);
    expect(el.style.getPropertyValue("--note-lift") || "0px").toBe("0px");
    bar.setAttribute("data-bottom-chrome", "");
    await frames(20);
    expect(el.style.getPropertyValue("--note-lift")).toBe("52px");
    bar.remove();
  });

  it("stays put over the page's bars while a modal dialog is open", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "Date"] });
    const bar = bottomBar();
    bar.setAttribute("data-bottom-chrome", "");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.getBoundingClientRect = () => rect(312, 200, 400, 300);
    document.body.append(bar, dialog);
    const el = show("Task done");
    await frames(20);
    expect(el.style.getPropertyValue("--note-lift") || "0px").toBe("0px");
    bar.remove();
    dialog.remove();
  });

  it("lifts off a marked toolbar narrower than the note and off its centre", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "Date"] });
    // The note spans 312-712; the toolbar is centred on its pane, not on the window.
    const bar = document.createElement("div");
    bar.style.position = "absolute";
    bar.setAttribute("data-bottom-chrome", "");
    const box = rect(530, 700, 170, 44);
    bar.getBoundingClientRect = () => box;
    document.body.append(bar);
    notice({ text: "Send crash reports?", action: { label: "Open settings", run() {} }, stay: true });
    const el = document.getElementById("note")!;
    el.style.bottom = "24px";
    el.getBoundingClientRect = () => rect(312, 704 - (Number.parseFloat(el.style.getPropertyValue("--note-lift")) || 0), 400, 40);
    await frames(20);
    expect(el.style.getPropertyValue("--note-lift")).toBe("52px");
    bar.remove();
  });
});
