// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent, screen, within } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { Launcher, SAVED_MS, tauriBridge, type LauncherBridge, type LauncherTab } from "../src/screens/launcher";
import { runLauncherTarget } from "../src/screens/launcher_target";
import { trayStatus } from "../src/tray_status";
import { accelerator, LauncherKeys } from "../src/screens/settings/shortcuts";
import { mockIPC } from "@tauri-apps/api/mocks";
import type { CalendarEvent, Task } from "../src/types";
import type { Sealing } from "../src/sealing";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (navigator as { clipboard?: unknown }).clipboard;
  localStorage.clear();
});

function fakeBridge(clipboard: string | null = null) {
  let shown: ((tab: LauncherTab | null) => void) | null = null;
  let asked: (() => void) | null = null;
  const bridge = {
    open: vi.fn(),
    hide: vi.fn(),
    clipboardUrl: vi.fn(async () => clipboard),
    onShow: (fn: (tab: LauncherTab | null) => void) => { shown = fn; return () => { shown = null; }; },
    onCapture: (fn: () => void) => { asked = fn; return () => { asked = null; }; }
  } satisfies LauncherBridge;
  return { bridge, show: (tab: LauncherTab | null = null) => shown?.(tab), capture: () => asked?.() };
}

// `aiReply`: the AI is on, and its run answers once this settles.
// `slowWrites`: the server answers a write once this settles.
async function boot(options: { signedIn?: boolean; clipboard?: string | null; tab?: LauncherTab; aiReply?: Promise<void>; slowWrites?: Promise<void> } = {}) {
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
  if (options.slowWrites) fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    if (init.method && init.method !== "GET") await options.slowWrites;
    return server.fetch(input, init);
  };
  const store = new Store(storage, { fetch });
  if (options.signedIn !== false) await store.refresh();
  const { bridge, show, capture } = fakeBridge(options.clipboard ?? null);
  render(() => <Launcher store={store} bridge={bridge} tab={options.tab} />);
  return { server, storage, store, bridge, show, capture };
}

// jsdom has no blob URLs.
Object.assign(URL, { createObjectURL: () => "blob:test/1", revokeObjectURL: () => {} });
const photo = new File(["x"], "image.png", { type: "image/png" });

const writeBox = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Write to today's note" });
const savedLine = () => screen.findByText((_, el) => el?.getAttribute("role") === "status" && !!el.textContent?.startsWith("Saved"));
const openTab = () => screen.getByRole("tab", { selected: true }).textContent;

describe("launcher window", () => {
  it("writes to today's note, says Saved, then hides unless the person goes on", async () => {
    const { bridge, server, store } = await boot({ tab: "write" });
    const box = await screen.findByRole("textbox", { name: "Write to today's note" });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.input(box, { target: { value: "call the plumber about the leak" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(await savedLine()).toHaveProperty("textContent", "Saved · Open");
    await vi.advanceTimersByTimeAsync(SAVED_MS);
    expect(bridge.hide).toHaveBeenCalledTimes(1);
    await store.flush();
    expect(JSON.stringify(server.state.pages)).toContain("call the plumber about the leak");

    fireEvent.input(box, { target: { value: "and buy milk" } });
    fireEvent.keyDown(box, { key: "Enter" });
    const status = await savedLine();
    fireEvent.pointerDown(box);
    await vi.advanceTimersByTimeAsync(SAVED_MS);
    expect(bridge.hide).toHaveBeenCalledTimes(1);
    fireEvent.click(within(status).getByRole("button", { name: "Open" }));
    expect(bridge.open).toHaveBeenCalledWith({ daily: true });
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

  it("goes to Write when capture is asked for on Search, and closes when it is asked for on Write", async () => {
    const { bridge, capture, store } = await boot();
    capture();
    const box = await writeBox();
    expect(document.activeElement).toBe(box);
    expect(bridge.hide).not.toHaveBeenCalled();

    fireEvent.input(box, { target: { value: "half a thought" } });
    capture();
    expect(bridge.hide).toHaveBeenCalledTimes(1);
    expect(box.value).toBe("half a thought");
    store.stop();
  });

  it("opens on the tab the person last picked, whatever capture opened", async () => {
    const { show, store } = await boot({ tab: "write" });
    show();
    expect(openTab()).toBe("Search");
    fireEvent.click(screen.getByRole("tab", { name: "Write" }));
    show();
    expect(openTab()).toBe("Write");
    store.stop();
  });

  it("keeps unsent text over tab changes and closing, and not once it is sent", async () => {
    const { show, capture, store } = await boot({ tab: "write" });
    fireEvent.input(await writeBox(), { target: { value: "half a thought" } });
    fireEvent.click(screen.getByRole("tab", { name: "Search" }));
    capture();
    expect((await writeBox()).value).toBe("half a thought");
    show("write");
    const box = await writeBox();
    expect(box.value).toBe("half a thought");
    expect(document.activeElement).toBe(box);

    fireEvent.keyDown(box, { key: "Enter" });
    expect(await savedLine()).toHaveProperty("textContent", "Saved · Open");
    show("write");
    expect((await writeBox()).value).toBe("");
    store.stop();
  });

  it("keeps unsent text with the workspace it was typed in", async () => {
    const { store } = await boot({ tab: "write" });
    fireEvent.input(await writeBox(), { target: { value: "half a thought" } });
    await store.switchWorkspace("a2");
    await vi.waitFor(async () => expect((await writeBox()).value).toBe(""));
    await store.switchWorkspace("a1");
    await vi.waitFor(async () => expect((await writeBox()).value).toBe("half a thought"));
    store.stop();
  });

  it("puts what is typed while it follows the main window's switch in the new workspace, and sends nothing before", async () => {
    let answer!: () => void;
    const slow = new Promise<void>((r) => { answer = r; });
    const { server, storage, store, bridge, show } = await boot({ tab: "write", slowWrites: slow });
    fireEvent.input(await writeBox(), { target: { value: "for the first" } });
    // A write on its way holds the switch up.
    void store.updateTask("t1", { title: "Buy oat milk" });
    storage.setItem("account", "a2");
    show("write");
    const box = await writeBox();
    expect(box.value).toBe("");
    fireEvent.input(box, { target: { value: "call the dentist" } });
    fireEvent.keyDown(box, { key: "Enter" });
    // A picture waits in the box with the words.
    fireEvent.paste(box, { clipboardData: { files: [photo], getData: () => "" } });
    // The box's own handling of pasted text is the browser's, unless stopped.
    expect(fireEvent.paste(box, { clipboardData: { files: [], types: ["text/plain"], getData: () => "a note" } })).toBe(true);
    expect(store.accountId).toBe("a1");
    expect(box.value).toBe("call the dentist");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(bridge.hide).toHaveBeenCalledOnce();

    answer();
    await vi.waitFor(() => expect(store.accountId).toBe("a2"));
    await vi.waitFor(async () => expect((await writeBox()).value).toBe("call the dentist"));
    expect(document.activeElement).toBe(await writeBox());
    expect(await screen.findByRole("list", { name: "Files to send" })).toBeTruthy();
    expect(JSON.stringify(server.state.pages)).not.toContain("call the dentist");
    expect(server.state.attachments).toEqual([]);
    await store.switchWorkspace("a1");
    await vi.waitFor(async () => expect((await writeBox()).value).toBe("for the first"));
    expect(screen.queryByRole("list", { name: "Files to send" })).toBeNull();
    store.stop();
  });

  it("asks before it follows the main window's switch while a file isn't uploaded", async () => {
    const { server, storage, store, show } = await boot({ tab: "write" });
    server.state.uploadsUnreachable = true;
    const box = await writeBox();
    fireEvent.paste(box, { clipboardData: { files: [photo], getData: () => "" } });
    await screen.findByRole("list", { name: "Files to send" });
    fireEvent.keyDown(box, { key: "Enter" });
    await vi.waitFor(() => expect(store.attachments.uploads).toHaveLength(1));
    storage.setItem("account", "a2");
    show("write");
    const ask = () => screen.findByRole("dialog", { name: "1 file hasn't uploaded yet" });
    fireEvent.click(within(await ask()).getByRole("button", { name: "Cancel" }));
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(store.accountId).toBe("a1");
    expect(store.attachments.uploads).toHaveLength(1);
    show("write");
    fireEvent.click(within(await ask()).getByRole("button", { name: "Switch" }));
    await vi.waitFor(() => expect(store.accountId).toBe("a2"));
    store.stop();
  });

  it("keeps a photo that isn't sent over tab changes and closing", async () => {
    const { show, store } = await boot({ tab: "write" });
    fireEvent.paste(await writeBox(), { clipboardData: { files: [photo], getData: () => "" } });
    const waiting = () => screen.findByRole("button", { name: /^Remove Pasted image/ });
    await waiting();
    fireEvent.click(screen.getByRole("tab", { name: "Search" }));
    fireEvent.click(screen.getByRole("tab", { name: "Write" }));
    await waiting();
    show("write");
    await waiting();
    store.stop();
  });

  // The app holds back what it is asked for until it hears this.
  it("tells the app once it listens for both of its keys", async () => {
    const calls: string[] = [];
    mockIPC((cmd, args) => {
      if (cmd.startsWith("plugin:event|")) calls.push(`${cmd.split("|")[1]} ${(args as { event: string }).event}`);
      return cmd === "plugin:event|listen" ? calls.length : null;
    });
    const store = new Store(memoryStorage({ server: "https://s" }), { fetch: fakeServer({}).fetch });
    // As main.tsx renders it.
    render(() => <Launcher store={store} bridge={tauriBridge()} />);
    await vi.waitFor(() => expect(calls).toContain("emit launcher-ready"));
    expect(calls.slice().sort()).toEqual(["emit launcher-ready", "listen launcher-capture", "listen launcher-show"]);
    expect(calls.at(-1)).toBe("emit launcher-ready");
  });

  // The desktop app: the session token is in the keychain, and the main
  // window has a store of its own over the same storage.
  it.each([
    ["ended by itself, and the same person is back", false, "u1", "half a thought", false],
    ["ended by itself, and another person signed in", false, "u2", "", false],
    ["ended by itself, and another person signed in before this window heard", false, "u2", "", true],
    ["ended by a sign-out", true, "u1", "", false]
  ] as const)("learns that the session %s in the main window", async (_, signOut, next, text, late) => {
    let token: string | null = "tok";
    mockIPC((cmd, args) => {
      if (cmd === "session_token_set") token = (args as { token: string | null }).token;
      return cmd === "session_token_get" ? token : null;
    });
    const server = fakeServer({ today: "2026-11-03" });
    const storage = memoryStorage({ server: "https://s", account: "a1" });
    // The browser tells every other window of each write, not the writer.
    const tell = (key: string, newValue: string | null) => window.dispatchEvent(Object.assign(new Event("storage"), { key, newValue, storageArea: storage }));
    const open = () => Store.open(storage as never, { fetch: server.fetch, session: memoryStorage() as never });
    const main = await open(), store = await open();
    await vi.waitFor(() => expect([main.syncedAt, store.syncedAt]).not.toContain(null));
    render(() => <Launcher store={store} bridge={fakeBridge().bridge} tab="write" />);
    fireEvent.input(await writeBox(), { target: { value: "half a thought" } });

    if (signOut) await main.signOut();
    else { main.dropSession(); main.changed(); }
    const ended = storage.getItem("session_ended");
    if (!late) {
      tell("session_ended", ended);
      expect(await screen.findByRole("button", { name: "Open Aquamarine" })).toBeTruthy();
      expect(store.signedIn).toBe(false);
    }

    server.me.user.id = next;
    await main.finishSignIn({ token: "tok", user: { id: next }, accounts: [{ id: "a1", name: "Personal" }] } as never);
    if (late) tell("session_ended", ended);
    tell("account", storage.getItem("account"));
    // A kept draft comes back once the server has said who is signed in.
    await vi.waitFor(() => expect(store.personId()).toBe(next));
    await vi.waitFor(async () => expect((await writeBox()).value).toBe(text));
    expect(token).toContain("tok");
    main.stop();
    store.stop();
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

  // The desktop app's answers: `held` is the key each entry holds,
  // `startError` why it could not take Quick search's at start; "Ctrl+Q" is
  // taken by another app.
  function desktop(startError: string | null = null) {
    const held: Record<string, string | null> = { launcher: "Alt+Space", capture: null };
    mockIPC((cmd, args) => {
      if (cmd !== "launcher_key") return null;
      const { entry, keys } = args as { entry: string; keys: string | null };
      if (keys === "Ctrl+Q") throw "Ctrl+Q is taken by another app";
      if (keys != null) { held[entry] = keys || null; startError = null; }
      return { mode: "global", keys: held[entry], error: entry === "launcher" ? startError : null };
    });
  }

  it("sets each key on its own, and turns one off", async () => {
    desktop();
    render(() => <LauncherKeys />);
    const search = await screen.findByLabelText<HTMLInputElement>("Quick search key");
    const capture = await screen.findByLabelText<HTMLInputElement>("Quick capture key");
    expect(capture.value).toBe("Off");
    fireEvent.keyDown(capture, { key: "c", code: "KeyC", altKey: true });
    await vi.waitFor(() => expect(capture.value).toBe("Alt+C"));
    fireEvent.click(screen.getByRole("button", { name: "Turn off Quick search key" }));
    await vi.waitFor(() => expect(search.value).toBe("Off"));
    expect(capture.value).toBe("Alt+C");
  });

  it("gives the Hyprland lines for both commands and the launcher's window in one copy", async () => {
    mockIPC(() => ({ mode: "command", keys: null }));
    const writeText = vi.fn(async (_: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(() => <LauncherKeys />);
    fireEvent.click(await screen.findByRole("button", { name: "Copy" }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const lines = writeText.mock.calls[0]![0].split("\n");
    expect(lines.filter((l) => l.startsWith("bind = ")).map((l) => l.split("exec, ")[1])).toEqual(["aquamarine --launcher", "aquamarine --capture"]);
    for (const rule of ["float", "center", "pin", "stay_focused"]) expect(lines).toContain(`windowrule = ${rule} on, match:title ^(Aquamarine launcher)$`);
  });

  // Any key set may have made way for the refused one.
  it.each(["Quick search key", "Quick capture key"])("says why a new key was refused until the %s is set, and keeps showing the key that still works", async (next) => {
    desktop();
    render(() => <LauncherKeys />);
    const field = await screen.findByLabelText<HTMLInputElement>("Quick search key");
    fireEvent.keyDown(field, { key: "q", code: "KeyQ", ctrlKey: true });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Ctrl+Q is taken by another app");
    expect(field.getAttribute("aria-describedby")).toBe(alert.id);
    expect(field.value).toBe("Alt+Space");

    const other = await screen.findByLabelText<HTMLInputElement>(next);
    fireEvent.keyDown(other, { key: "k", code: "KeyK", metaKey: true });
    await vi.waitFor(() => expect(other.value).toBe("Super+K"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says why the saved key could not be taken when the app started", async () => {
    desktop("Alt+Space is taken by another app");
    render(() => <LauncherKeys />);
    expect((await screen.findByRole("alert")).textContent).toBe("Alt+Space is taken by another app");
  });
});
