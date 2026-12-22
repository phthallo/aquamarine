// A click on a system notification in the desktop app. The plugin reports
// one only for notifications sent while a listener exists.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { OPEN_NOTIFICATION } from "../src/platform";

type Handler = { onmessage: (event: unknown) => void };

let calls: string[];
let sent: Record<string, unknown>[];
let listener: Handler | null;
let refuse: boolean;
let opened: unknown[];
let systemNotify: typeof import("../src/platform").systemNotify;
const onOpen = (e: Event) => opened.push((e as CustomEvent).detail);

beforeEach(async () => {
  calls = [];
  sent = [];
  listener = null;
  refuse = false;
  opened = [];
  mockWindows("main");
  mockIPC((cmd, args) => {
    calls.push(cmd);
    if (cmd === "plugin:notification|is_permission_granted") return true;
    // A refused listener is asked for again under the command's older name.
    if (refuse && /register_?listener$/i.test(cmd)) throw new Error("not allowed");
    if (cmd === "plugin:notification|register_listener") {
      listener = (args as { handler: Handler }).handler;
    }
  });
  // The plugin puts its own Notification on the page, which sends the
  // options to the app.
  vi.stubGlobal("Notification", class {
    static permission = "granted";
    constructor(title: string, options: Record<string, unknown>) {
      calls.push("notify");
      sent.push({ ...options, title });
    }
  });
  window.addEventListener(OPEN_NOTIFICATION, onOpen);
  // The listener is registered once per page load.
  vi.resetModules();
  ({ systemNotify } = await import("../src/platform"));
});

afterEach(() => {
  window.removeEventListener(OPEN_NOTIFICATION, onOpen);
  vi.unstubAllGlobals();
  clearMocks();
});

describe("a system notification in the desktop app", () => {
  it("opens what it points at and brings the window back when clicked", async () => {
    await systemNotify("Call Orpheus", "Starts at 20:00", "/tasks/t1");
    await systemNotify("Water the plants", undefined, "/tasks/t2");

    expect(calls.filter((c) => c === "plugin:notification|register_listener")).toHaveLength(1);
    expect(calls.indexOf("plugin:notification|register_listener")).toBeLessThan(calls.indexOf("notify"));

    calls = [];
    listener!.onmessage({ actionId: "tap", inputValue: null, notification: sent[0] });
    expect(opened).toEqual(["/tasks/t1"]);
    await vi.waitFor(() => expect(calls).toEqual(["plugin:window|show", "plugin:window|unminimize", "plugin:window|set_focus"]));
  });

  it("does nothing when clicked with nowhere to go", async () => {
    await systemNotify("Call Orpheus", undefined, "/tasks/t1");
    await systemNotify("Digest", "Two notifications", null);

    calls = [];
    listener!.onmessage({ actionId: "tap", inputValue: null, notification: sent[1] });
    await new Promise((done) => setTimeout(done, 0));
    expect([opened, calls]).toEqual([[], []]);
  });

  it("still shows when clicks can't be listened for, and listens again with the next", async () => {
    refuse = true;
    await systemNotify("Call Orpheus", undefined, "/tasks/t1");
    expect(sent.map((n) => n.title)).toEqual(["Call Orpheus"]);

    refuse = false;
    await systemNotify("Water the plants", undefined, "/tasks/t2");
    listener!.onmessage({ actionId: "tap", inputValue: null, notification: sent[1] });
    expect(opened).toEqual(["/tasks/t2"]);
  });
});
