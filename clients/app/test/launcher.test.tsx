// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen, within } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { Launcher, SAVED_MS, type LauncherBridge, type LauncherTab } from "../src/screens/launcher";
import { runLauncherTarget } from "../src/screens/launcher_target";
import { trayStatus } from "../src/tray_status";
import { accelerator, LauncherKey } from "../src/screens/settings/shortcuts";
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import type { CalendarEvent, Task } from "../src/types";
import type { Sealing } from "../src/sealing";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
});

function fakeBridge(clipboard: string | null = null) {
  let shown: ((tab: LauncherTab | null) => void) | null = null;
  const bridge = {
    open: vi.fn(),
    hide: vi.fn(),
    clipboardUrl: vi.fn(async () => clipboard),
    onShow: (fn: (tab: LauncherTab | null) => void) => { shown = fn; return () => { shown = null; }; }
  } satisfies LauncherBridge;
  return { bridge, show: (tab: LauncherTab | null = null) => shown?.(tab) };
}

// `aiReply`: the AI is on, and its run answers once this settles.
async function boot(options: { signedIn?: boolean; clipboard?: string | null; tab?: LauncherTab; aiReply?: Promise<void> } = {}) {
  const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "Trip plans", body: "## Journal\n", updated_at: "2026-11-03T10:00:00Z" }] });
  const storage = memoryStorage(options.signedIn === false ? { server: "https://s" } : { server: "https://s", token: "tok", account: "a1" });
  let fetch = server.fetch;
  if (options.aiReply) {
    const ai = fakeAi(server, [], { reply: "Noted." });
    server.me.user.ai_enabled = true;
    fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (new URL(String(input)).pathname.endsWith("/ai/runs") && init.method === "POST") await options.aiReply;
      return ai.fetch(input, init);
    };
  }
  const store = new Store(storage, { fetch });
  if (options.signedIn !== false) await store.refresh();
  const { bridge, show } = fakeBridge(options.clipboard ?? null);
  render(() => <Launcher store={store} bridge={bridge} tab={options.tab} />);
  return { server, store, bridge, show };
}

describe("launcher window", () => {
  it("opens a found note in the main window, and starts an empty search each time it is shown", async () => {
    const { bridge, show, store } = await boot();
    const input = await screen.findByRole("combobox");
    fireEvent.input(input, { target: { value: "trip" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(bridge.open).toHaveBeenCalledWith({ page: "p1" });

    show();
    expect((await screen.findByRole<HTMLInputElement>("combobox")).value).toBe("");
    store.stop();
  });

  it("hides on Escape and switches to Write on Ctrl+2 and from the tray's Write", async () => {
    const { bridge, show, store } = await boot();
    fireEvent.keyDown(window, { key: "2", ctrlKey: true });
    expect(await screen.findByRole("textbox", { name: "Write to today's note" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "1", ctrlKey: true });
    show("write");
    expect(await screen.findByRole("textbox", { name: "Write to today's note" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(bridge.hide).toHaveBeenCalled();
    store.stop();
  });

  it("writes to today's note, says Saved, then hides unless the person goes on", async () => {
    const { bridge, server, store } = await boot({ tab: "write" });
    const box = await screen.findByRole("textbox", { name: "Write to today's note" });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.input(box, { target: { value: "call the plumber about the leak" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(await screen.findByRole("status")).toHaveProperty("textContent", "Saved · Open");
    await vi.advanceTimersByTimeAsync(SAVED_MS);
    expect(bridge.hide).toHaveBeenCalledTimes(1);
    await store.flush();
    expect(JSON.stringify(server.state.pages)).toContain("call the plumber about the leak");

    fireEvent.input(box, { target: { value: "and buy milk" } });
    fireEvent.keyDown(box, { key: "Enter" });
    const status = await screen.findByRole("status");
    fireEvent.pointerDown(box);
    await vi.advanceTimersByTimeAsync(SAVED_MS);
    expect(bridge.hide).toHaveBeenCalledTimes(1);
    fireEvent.click(within(status).getByRole("button", { name: "Open" }));
    expect(bridge.open).toHaveBeenCalledWith({ daily: true });
    store.stop();
  });

  it("stays open while the AI is answering, and hides once the answer has had its moment", async () => {
    let answer!: () => void;
    const { bridge, store } = await boot({ tab: "write", aiReply: new Promise<void>((r) => { answer = r; }) });
    const box = await screen.findByRole("textbox", { name: "Write to today's note" });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.input(box, { target: { value: "lunch with Sam about the lease" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await screen.findByRole("status");
    await vi.advanceTimersByTimeAsync(SAVED_MS * 3);
    expect(bridge.hide).not.toHaveBeenCalled();

    answer();
    expect(await screen.findByText("Noted.")).toBeTruthy();
    // The reply shows before the chat has finished with it, so the wait runs a little past SAVED_MS.
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(500);
      expect(bridge.hide).toHaveBeenCalledTimes(1);
    });
    store.stop();
  });

  it("saves a copied link as a task", async () => {
    const { store } = await boot({ tab: "write", clipboard: "https://example.com/article" });
    fireEvent.click(await screen.findByRole("button", { name: /Save link from clipboard/ }));
    await vi.waitFor(() => expect(store.openTasks.map((t: Task) => t.title)).toContain("https://example.com/article"));
    expect(screen.queryByRole("button", { name: /Save link from clipboard/ })).toBeNull();
    store.stop();
  });

  it("asks once in an encrypted workspace before saving a copied link as a plain task", async () => {
    const { store, show } = await boot({ tab: "write", clipboard: "https://example.com/article" });
    store.api.sealing = { encrypts: async () => true, open: async (json: unknown) => json } as unknown as Sealing;
    const titles = () => store.openTasks.filter((t: Task) => t.title === "https://example.com/article").length;
    const save = async () => fireEvent.click(await screen.findByRole("button", { name: /Save link from clipboard/ }));

    await save();
    let dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Tasks aren't end-to-end encrypted.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(titles()).toBe(0);

    // Cancelled, the link is still offered.
    await save();
    dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save anyway" }));
    await vi.waitFor(() => expect(titles()).toBe(1));

    show("write");
    await save();
    await vi.waitFor(() => expect(titles()).toBe(2));
    expect(screen.queryByRole("dialog")).toBeNull();
    store.stop();
  });

  it("sends a signed-out person to the main window", async () => {
    const { bridge } = await boot({ signedIn: false });
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open Aquamarine" }));
    expect(bridge.open).toHaveBeenCalledWith({ go: "today" });
  });
});

describe("what the main window runs for the launcher", () => {
  const cases: [unknown, string | null, unknown[]][] = [
    [{ go: "calendar" }, "go", ["calendar"]],
    [{ page: "p1" }, "page", ["p1"]],
    [{ task: "t1" }, "task", ["t1"]],
    [{ routine: "r1" }, "routine", ["r1"]],
    [{ open: "tasks/list", extra: { filter: { project_id: "x" } } }, "open", ["tasks/list", { filter: { project_id: "x" } }]],
    [{ open: "tasks/list", extra: "nope" }, "open", ["tasks/list", undefined]],
    [{ daily: true }, "daily", []],
    [{ daily: "yes" }, null, []],
    [{ go: "" }, null, []],
    [{ page: 5 }, null, []],
    ["calendar", null, []],
    [null, null, []]
  ];
  it.each(cases)("%j", (payload, method, args) => {
    const nav = { go: vi.fn(), page: vi.fn(), task: vi.fn(), routine: vi.fn(), open: vi.fn(), daily: vi.fn() };
    runLauncherTarget(nav, payload);
    for (const [name, fn] of Object.entries(nav)) {
      if (name === method) expect(fn).toHaveBeenCalledWith(...args);
      else expect(fn).not.toHaveBeenCalled();
    }
  });
});

describe("tray tooltip", () => {
  const now = Date.parse("2026-11-03T09:00:00Z");
  const end = Date.parse("2026-11-04T00:00:00Z");
  const clock = (iso: string) => iso.slice(11, 16);
  const event = (title: string, starts_at: string, more: Partial<CalendarEvent> = {}) => ({ id: title, title, starts_at, ends_at: starts_at, ...more }) as CalendarEvent;
  const task = (title: string, scheduled_at: string | null, more: Partial<Task> = {}) => ({ id: title, title, scheduled_at, status: "inbox", ...more }) as Task;
  const cases: [string, CalendarEvent[], Task[], string][] = [
    ["nothing left today", [event("Lunch", "2026-11-03T08:00:00Z")], [], ""],
    ["an event soon", [event("Standup", "2026-11-03T09:25:00Z")], [], "Standup in 25m"],
    ["a part minute rounds up", [event("Standup", "2026-11-03T09:00:30Z")], [], "Standup in 1m"],
    ["later today gives the time", [event("Review", "2026-11-03T15:00:00Z")], [], "Review at 15:00"],
    ["the sooner of a task and an event", [event("Review", "2026-11-03T15:00:00Z")], [task("Write report", "2026-11-03T10:00:00Z")], "Write report in 60m"],
    ["all-day and locked events don't count", [event("Holiday", "2026-11-03T10:00:00Z", { all_day: true }), event("Secret", "2026-11-03T10:00:00Z", { locked: true })], [], ""],
    ["done tasks and subtasks don't count", [], [task("Done", "2026-11-03T10:00:00Z", { status: "done" }), task("Sub", "2026-11-03T10:00:00Z", { parent_id: "x" })], ""],
    ["tomorrow doesn't count", [event("Tomorrow", "2026-11-04T01:00:00Z")], [], ""]
  ];
  it.each(cases)("%s", (_, events, tasks, want) => {
    expect(trayStatus(now, events, tasks, clock, end)).toBe(want);
  });
});

describe("launcher key field", () => {
  const press = (code: string, mods: Partial<Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>> = {}) =>
    accelerator({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, code, ...mods });
  it.each([
    [press("Space", { altKey: true }), "Alt+Space"],
    [press("KeyK", { ctrlKey: true, shiftKey: true }), "Ctrl+Shift+K"],
    [press("Digit1", { metaKey: true }), "Super+1"],
    [press("F5", { altKey: true }), "Alt+F5"],
    [press("KeyK"), null],
    [press("AltLeft", { altKey: true }), null],
    [press("ShiftRight", { shiftKey: true }), null]
  ])("%s", (got, want) => expect(got).toBe(want));

  // The desktop app's answers: `held` is the key it holds, `startError` why
  // it could not take it at start; "Ctrl+Q" is taken by another app.
  function desktop(startError: string | null = null) {
    let held = "Alt+Space";
    mockIPC((cmd, args) => {
      if (cmd !== "launcher_key") return null;
      const keys = (args as { keys: string | null }).keys;
      if (keys === "Ctrl+Q") throw "Ctrl+Q is taken by another app";
      if (keys != null) { held = keys; startError = null; }
      return { mode: "global", keys: held, error: startError };
    });
  }
  afterEach(() => clearMocks());

  it("says why a new key was refused, and keeps showing the key that still works", async () => {
    desktop();
    render(() => <LauncherKey />);
    const field = await screen.findByLabelText<HTMLInputElement>("Quick search key");
    fireEvent.keyDown(field, { key: "q", code: "KeyQ", ctrlKey: true });
    expect((await screen.findByRole("alert")).textContent).toBe("Ctrl+Q is taken by another app");
    expect(field.value).toBe("Alt+Space");

    fireEvent.keyDown(field, { key: "k", code: "KeyK", metaKey: true });
    await vi.waitFor(() => expect(field.value).toBe("Super+K"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says why the saved key could not be taken when the app started", async () => {
    desktop("Alt+Space is taken by another app");
    render(() => <LauncherKey />);
    expect((await screen.findByRole("alert")).textContent).toBe("Alt+Space is taken by another app");
  });
});
