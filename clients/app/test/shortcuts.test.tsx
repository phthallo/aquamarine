// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { App } from "../src/app";
import { clearNote } from "../src/notify";
import { registerHost } from "../src/extensions/hosts";
import { runExtensionShortcut } from "../src/actions/extension";
import type { ExtensionHost } from "../src/extensions/host";
import { settingsScreen } from "../src/screens/settings";
import { pageScreen } from "../src/screens/pages";
import type { Nav } from "../src/screens/shell";
import { appShortcut, keysOf, noteShortcut, refusal, setShortcuts } from "../src/shortcuts";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { preload } from "./preload";

beforeAll(() => preload("screens/today", "screens/pages", "screens/settings"));

const SLOW = { timeout: 5000 };
const setPlatform = (value: string) => Object.defineProperty(navigator, "platform", { value, configurable: true });
const inDesktopApp = () => vi.stubGlobal("__TAURI_INTERNALS__", {});
const key = (init: KeyboardEventInit & { key: string }) => new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });

afterEach(() => {
  cleanup();
  clearNote();
  document.body.replaceChildren();
  location.hash = "";
  setPlatform("");
  setShortcuts({});
  vi.unstubAllGlobals();
});

const makeStore = async (options: Record<string, unknown> = {}) => {
  const server = fakeServer(options);
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  return { server, store };
};

const row = (label: string) => [...document.querySelectorAll<HTMLElement>(".shortcut-list .row")].find((r) => r.querySelector("label")!.textContent === label)!;
const shown = (label: string) => row(label).querySelector(".shortcut-key")!.lastChild!.textContent;
const button = (within: ParentNode, name: string) => [...within.querySelectorAll<HTMLButtonElement>("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name);
const ask = (label: string) => { fireEvent.click(row(label).querySelector(".shortcut-key")!); return row(label).querySelector("input")!; };
const sent = (server: ReturnType<typeof fakeServer>) => server.state.requests.filter((r: any) => r.path === "/me" && r.method === "PATCH").at(-1)?.body.preferences.shortcuts;
const problem = (label: string) => row(label).querySelector("[role=alert]")?.textContent;

async function openSettings(options: Record<string, unknown> = {}) {
  const made = await makeStore(options);
  document.body.append(settingsScreen(made.store, "general/keyboard-shortcuts").el);
  return made;
}

describe("the Keyboard shortcuts page", () => {
  it("gives a shortcut new keys that work at once, in place of the old ones", async () => {
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    render(() => <App store={store} />);
    await store.refresh();
    location.hash = "#/settings/general/keyboard-shortcuts";
    await waitFor(() => expect(row("Calendar")).toBeTruthy(), SLOW);
    const field = ask("Calendar");
    await waitFor(() => expect(document.activeElement).toBe(field));
    fireEvent.keyDown(field, { key: "u", code: "KeyU", altKey: true });
    expect(shown("Calendar")).toBe("Alt+U");
    await waitFor(() => expect(sent(server)).toEqual({ calendar: "Alt+U" }));

    fireEvent.keyDown(document.body, { key: "2", code: "Digit2", altKey: true });
    expect(location.hash).toBe("#/settings/general/keyboard-shortcuts");
    fireEvent.keyDown(document.body, { key: "u", code: "KeyU", altKey: true });
    expect(location.hash).toBe("#/calendar");
  });

  it("asks before it takes keys from another shortcut, and turns that one off", async () => {
    const { store } = await makeStore();
    document.body.append(settingsScreen(store, "general").el);
    fireEvent.click([...document.querySelectorAll<HTMLElement>(".settings a, .settings button")].find((el) => el.textContent === "Keyboard shortcuts")!);
    fireEvent.keyDown(ask("Capture"), { key: "2", code: "Digit2", altKey: true });
    expect(problem("Capture")).toBe("Alt+2 is used by Calendar.");
    fireEvent.click(button(row("Capture"), "Cancel")!);
    expect([shown("Capture"), shown("Calendar")]).toEqual(["Alt+N", "Alt+2"]);

    fireEvent.keyDown(ask("Capture"), { key: "2", code: "Digit2", altKey: true });
    fireEvent.click(button(row("Capture"), "Replace")!);
    expect([shown("Capture"), shown("Calendar")]).toEqual(["Alt+2", "Off"]);

    // Calendar's own keys are taken now, so putting them back asks too.
    fireEvent.click(button(row("Calendar"), "Reset Calendar")!);
    expect(problem("Calendar")).toBe("Alt+2 is used by Capture.");
    fireEvent.click(button(row("Calendar"), "Replace")!);
    expect([shown("Capture"), shown("Calendar")]).toEqual(["Off", "Alt+2"]);
  });

  it("takes default keys only where they are used: a desktop's own keep working, and a reset gives them back", async () => {
    const { server } = await openSettings();
    fireEvent.keyDown(ask("Capture"), { key: "2", code: "Digit2", altKey: true });
    fireEvent.click(button(row("Capture"), "Replace")!);
    await waitFor(() => expect(sent(server)).toEqual({ capture: "Alt+2" }));
    inDesktopApp();
    expect([keysOf("capture"), keysOf("calendar")]).toEqual(["Alt+2", "Mod+2"]);
    vi.unstubAllGlobals();
    fireEvent.click(button(row("Capture"), "Reset Capture")!);
    expect([shown("Capture"), shown("Calendar")]).toEqual(["Alt+N", "Alt+2"]);
  });

  it("takes the keys of Ask AI without asking when AI is off", async () => {
    await openSettings();
    expect(row("Ask AI")).toBeUndefined();
    fireEvent.keyDown(ask("Capture"), { key: "j", code: "KeyJ", ctrlKey: true });
    expect(problem("Capture")).toBeUndefined();
    expect(shown("Capture")).toBe("Ctrl+J");
  });

  it("keeps Search reachable: it can't be turned off or lose its keys", async () => {
    await openSettings();
    ask("Search and commands");
    expect(button(row("Search and commands"), "Turn off")).toBeUndefined();
    fireEvent.keyDown(ask("Capture"), { key: "k", code: "KeyK", altKey: true });
    expect(problem("Capture")).toBe("Alt+K is used by Search and commands.");
    expect(button(row("Capture"), "Replace")).toBeUndefined();
  });

  it("keeps asking for keys until a press or focus goes elsewhere", async () => {
    await openSettings();
    const asking = (label: string) => !!row(label).querySelector("input");
    const field = ask("Capture");
    await waitFor(() => expect(document.activeElement).toBe(field));
    // As Chromium does when the focused control is removed or the window loses focus.
    fireEvent.focusOut(field, { relatedTarget: null });
    expect(asking("Capture")).toBe(true);
    fireEvent.pointerDown(button(row("Capture"), "Turn off")!);
    expect(asking("Capture")).toBe(true);
    fireEvent.pointerDown(document.body);
    expect(asking("Capture")).toBe(false);
    fireEvent.focusOut(ask("Capture"), { relatedTarget: button(document, "Reset all")! });
    expect(asking("Capture")).toBe(false);
  });

  it("resets every shortcut, and Undo brings the member's keys back", async () => {
    const own = { capture: "Alt+U", today: "" };
    const { server } = await openSettings({ preferences: { shortcuts: own } });
    const saved = () => sent(server);
    fireEvent.click(button(document, "Reset all")!);
    await waitFor(() => expect(saved()).toEqual({}));
    expect([shown("Capture"), shown("Today")]).toEqual(["Alt+N", "Alt+1"]);
    expect(button(document, "Reset all")!.disabled).toBe(true);
    expect(document.activeElement).toBe(document.querySelector(".shortcut-key"));
    const note = await waitFor(() => document.getElementById("note")!);
    expect(note.textContent).toContain("Reset 2 shortcuts");
    fireEvent.click(button(note, "Undo")!);
    await waitFor(() => expect(saved()).toEqual(own));
    expect([shown("Capture"), shown("Today")]).toEqual(["Alt+U", "Off"]);
  });

  it("gives an extension's command keys that run it", async () => {
    const { store } = await makeStore();
    const runCommand = vi.fn(async () => {});
    registerHost(store, { commands: () => [{ extensionId: "probe", extensionName: "Probe", id: "count", name: "Count" }], views: () => [], states: () => [], runCommand } as unknown as ExtensionHost);
    document.body.append(settingsScreen(store, "general/keyboard-shortcuts").el);
    expect(shown("Probe: Count")).toBe("Off");
    fireEvent.keyDown(ask("Probe: Count"), { key: "u", code: "KeyU", altKey: true });
    const asked = appShortcut(key({ key: "u", code: "KeyU", altKey: true }));
    expect(runExtensionShortcut(store, asked!)).toBe(true);
    expect(runCommand).toHaveBeenCalledWith("probe", "count");
  });
});

describe("which keys a shortcut can have", () => {
  it.each([
    ["a browser's tab key", "", false, "capture", "Mod+T", "The browser uses Ctrl+T. Press other keys."],
    ["the same in the desktop app", "", true, "capture", "Mod+T", null],
    ["copy", "", true, "capture", "Mod+C", "Ctrl+C has a fixed use. Press other keys."],
    ["Escape", "", false, "capture", "Escape", "Escape has a fixed use. Press other keys."],
    ["a Mac's Control+A", "MacIntel", false, "capture", "Ctrl+A", "⌃A has a fixed use. Press other keys."],
    ["a letter that would type in a note", "", false, "bold", "B", "Shortcuts in notes need Ctrl or Alt."],
    ["a letter outside text", "", false, "capture", "C", null],
    ["Redo's other default", "", false, "redo", "Mod+Y", null]
  ])("%s", (_, platform, desktopApp, id, keys, expected) => {
    setPlatform(platform);
    if (desktopApp) inDesktopApp();
    expect(refusal(id, keys)).toBe(expected);
  });

  it("uses the default in a browser when the account's keys are the browser's own", () => {
    setShortcuts({ capture: "Mod+T" });
    expect(keysOf("capture")).toBe("Alt+N");
    inDesktopApp();
    expect(keysOf("capture")).toBe("Mod+T");
    // New tab has the same keys by default, and gives way.
    expect(keysOf("new-tab")).toBeUndefined();
  });

  it("reads digits and punctuation by their place, so Shift and other layouts don't change them", () => {
    expect(noteShortcut(key({ key: "*", code: "Digit8", ctrlKey: true, shiftKey: true }))).toBe("bullet");
    expect(appShortcut(key({ key: "é", code: "Digit2", altKey: true }))).toBe("calendar");
    // Punctuation on a letter's place, on AZERTY and Dvorak.
    expect(appShortcut(key({ key: "?", code: "KeyM", shiftKey: true }))).toBe("shortcuts");
    expect(noteShortcut(key({ key: ">", code: "KeyE", ctrlKey: true, shiftKey: true }))).toBe("quote");
    // Another alphabet goes by the letter's place.
    expect(noteShortcut(key({ key: "и", code: "KeyB", ctrlKey: true }))).toBe("bold");
    // AltGr arrives as Ctrl+Alt and types a character.
    expect(noteShortcut(key({ key: "³", code: "Digit3", ctrlKey: true, altKey: true, modifierAltGraph: true }))).toBeUndefined();
  });
});

describe("the editor's shortcuts", () => {
  it.each([["Edit", ".ProseMirror"], ["Source", ".cm-content"]])("follow the member's keys in %s, and the old keys do nothing", async (mode, editor) => {
    const { store } = await makeStore({ pages: [{ id: "p1", title: "Fair", body: "Hall", updated_at: "2026-11-01T10:00:00Z" }], preferences: { shortcuts: { h1: "Alt+U" } } });
    const screen = pageScreen(store, { page: vi.fn(), newPage: vi.fn(), replace: vi.fn() } as unknown as Nav, "p1");
    document.body.append(screen.el);
    (await waitFor(() => screen.el.querySelector<HTMLButtonElement>(`.mode button[aria-label=${mode}]`) ?? Promise.reject(new Error("no mode buttons")))).click();
    const el = await waitFor(() => screen.el.querySelector<HTMLElement>(editor) ?? Promise.reject(new Error("no editor")), SLOW);
    const heading = () => (mode === "Edit" ? !!el.querySelector("h1") : el.textContent!.startsWith("# "));
    el.dispatchEvent(key({ key: "1", code: "Digit1", ctrlKey: true, altKey: true }));
    expect(heading()).toBe(false);
    el.dispatchEvent(key({ key: "u", code: "KeyU", altKey: true }));
    expect(heading()).toBe(true);
    screen.dispose?.();
  });
});
