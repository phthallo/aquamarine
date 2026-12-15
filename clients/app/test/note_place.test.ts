import { afterEach, describe, it, expect, vi } from "vitest";
import { clearNote, note } from "../src/notify";

// jsdom lays nothing out, so the note, the bar and what is under a point are
// given here: a 1024x768 window, the note 40px tall ending 24px above its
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
  it("lifts a note that stays off a bar that appears, without measuring the page on every frame of a pan", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "Date"] });
    let under: Element[] = [];
    const probe = vi.fn((_x: number, _y: number) => under);
    document.elementsFromPoint = probe;
    note("Send crash reports?", "", { label: "Open settings", run() {} }, { stay: true });
    const el = document.getElementById("note")!;
    el.style.bottom = "24px";
    el.getBoundingClientRect = () => rect(312, 704 - (Number.parseFloat(el.style.getPropertyValue("--note-lift")) || 0), 400, 40);
    await frames(2);
    expect(probe).toHaveBeenCalled();

    const tray = document.createElement("div");
    tray.style.position = "fixed";
    tray.getBoundingClientRect = () => rect(0, 700, 1024, 68);
    document.body.append(tray);
    under = [tray];
    await frames(20);
    expect(el.style.getPropertyValue("--note-lift")).toBe("52px");

    // A canvas pan: a transform written every frame for two seconds.
    const world = document.createElement("div");
    document.body.append(world);
    probe.mockClear();
    await frames(125, (i) => { world.style.transform = `translate(${i}px, 0)`; });
    expect(probe).not.toHaveBeenCalled();
    await frames(20);
    expect(probe).toHaveBeenCalled();
    expect(el.style.getPropertyValue("--note-lift")).toBe("52px");
    tray.remove();
    world.remove();
  });

  it.each([
    ["marked as bottom chrome, such as the canvas toolbar or the bottom nav", true, "52px"],
    ["not marked, such as a card on the page", false, "0px"]
  ])("lifts off a bar along the bottom that is neither fixed nor sticky only when %s", async (_, marked, lift) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "Date"] });
    const bar = document.createElement("div");
    bar.style.position = "absolute";
    if (marked) bar.setAttribute("data-bottom-chrome", "");
    bar.getBoundingClientRect = () => rect(312, 700, 400, 44);
    document.body.append(bar);
    document.elementsFromPoint = () => [bar];
    note("Task done", "", { label: "Undo", run() {} }, { stay: true });
    const el = document.getElementById("note")!;
    el.style.bottom = "24px";
    el.getBoundingClientRect = () => rect(312, 704 - (Number.parseFloat(el.style.getPropertyValue("--note-lift")) || 0), 400, 40);
    await frames(20);
    expect(el.style.getPropertyValue("--note-lift") || "0px").toBe(lift);
    bar.remove();
  });

  it("lifts off a marked toolbar narrower than the note that lies between the points it checks", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "Date"] });
    // The note spans 312-712; the toolbar is centred on its pane, not on the window.
    const bar = document.createElement("div");
    bar.style.position = "absolute";
    bar.setAttribute("data-bottom-chrome", "");
    const box = rect(530, 700, 170, 44);
    bar.getBoundingClientRect = () => box;
    document.body.append(bar);
    document.elementsFromPoint = (x, y) => (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom ? [bar] : []);
    note("Send crash reports?", "", { label: "Open settings", run() {} }, { stay: true });
    const el = document.getElementById("note")!;
    el.style.bottom = "24px";
    el.getBoundingClientRect = () => rect(312, 704 - (Number.parseFloat(el.style.getPropertyValue("--note-lift")) || 0), 400, 40);
    await frames(20);
    expect(el.style.getPropertyValue("--note-lift")).toBe("52px");
    bar.remove();
  });
});
