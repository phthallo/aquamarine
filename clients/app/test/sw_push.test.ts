import { describe, expect, it, vi } from "vitest";
import { openClicked, shownFor } from "../src/sw/notify";

const ORIGIN = "https://aq.test";
const data = (value: unknown) => ({ json: () => value });

describe("the notification shown for a push", () => {
  it("carries the server's title, body and path, tagged with the id so a repeat replaces it", () => {
    const sent = { id: "n1", title: "Call the bank", body: "Starts at 20:00", path: "/a1/tasks/t1" };
    expect(shownFor(data(sent))).toEqual({
      title: "Call the bank",
      options: { tag: "n1", body: "Starts at 20:00", data: { path: "/a1/tasks/t1" }, icon: "/icon.png" }
    });
  });

  it.each([
    ["no data", null],
    ["data that is not JSON", { json: () => { throw new SyntaxError("bad"); } }],
    ["JSON null", data(null)],
    ["fields of another type", data({ id: 1, title: {}, body: [], path: 2 })]
  ])("still has a title for %s", (_, sent) => {
    expect(shownFor(sent)).toEqual({ title: "Aquamarine", options: { data: { path: null }, icon: "/icon.png" } });
  });
});

describe("a click on a notification", () => {
  const windowAt = (path: string, focus = async () => {}) => ({ url: `${ORIGIN}${path}`, focus: vi.fn(focus), postMessage: vi.fn() });
  async function click(path: unknown, ...open: ReturnType<typeof windowAt>[]) {
    const openWindow = vi.fn(async (_url: string) => null);
    await openClicked(path, { matchAll: async () => open, openWindow }, ORIGIN);
    return openWindow.mock.calls.map(([url]) => url);
  }

  it("focuses the window with the notification's workspace and sends it the path", async () => {
    const [site, other, app] = [windowAt("/accounts"), windowAt("/a2/app"), windowAt("/a1/app?x=1#/today")];
    expect(await click("/a1/tasks/t1", site, other, app)).toEqual([]);
    expect(app.focus).toHaveBeenCalled();
    expect(app.postMessage).toHaveBeenCalledWith({ type: "open-notification", path: "/a1/tasks/t1" });
    expect(other.focus).not.toHaveBeenCalled();
  });

  it("opens a window on the workspace when none has it, or the one that did can't be focused", async () => {
    const opened = ["/a1/app?notification=%2Fa1%2Fsettings%2Fai%3Fworkflow%3Dw1"];
    expect(await click("/a1/settings/ai?workflow=w1", windowAt("/a2/app"))).toEqual(opened);
    const closed = windowAt("/a1/app", async () => { throw new Error("closed"); });
    expect(await click("/a1/settings/ai?workflow=w1", closed)).toEqual(opened);
  });

  it.each(["https://evil.test/a1/today", "//evil.test/a1/today", "/\\evil.test/a1/today", "javascript:alert(1)", null])("opens only the app for %s", async (path) => {
    expect(await click(path)).toEqual(["/app"]);
    const app = windowAt("/a1/app");
    expect(await click(path, app)).toEqual([]);
    expect(app.postMessage).not.toHaveBeenCalled();
  });
});
