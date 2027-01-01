// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { render } from "solid-js/web";
import { openNoteHistory } from "../src/screens/note_history";
import { Shell } from "../src/screens/shell";
import { clearNote, clearUndo, silentUndo, undoLast, undoNote } from "../src/notify";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
const rows = () => [...document.querySelectorAll(".note-history-list button")].map((b) => b.textContent);
const type = (name: string) => {
  const field = document.querySelector<HTMLInputElement>(".note-history input")!;
  field.value = name;
  field.dispatchEvent(new InputEvent("input", { bubbles: true }));
};

async function open(pageVersions: Record<string, unknown[]>, preferences = {}) {
  const pages = [{ id: "p1", title: "Plan", body: "Beans and peas", tags: [], links: [], updated_at: "2026-12-11T10:00:00Z" }];
  const server = fakeServer({ pages, pageVersions, preferences: { timezone: "UTC", ...preferences } });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  await store.loadPage("p1");
  const closed = openNoteHistory(store, "p1");
  await wait(10);
  return { server, store, closed };
}

describe("note history", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-11T12:00:00Z"));
  });
  afterEach(() => { vi.useRealTimers(); });

  it("shows a picked version against the note and saves it as the note's text", async () => {
    const { server } = await open({ p1: [
      { id: "v2", saved_at: "2026-12-11T09:40:00.000Z", title: "Plan", body: "Beans" },
      { id: "v1", saved_at: "2026-12-10T08:05:00.000Z", title: "Garden", body: "Grow beans" }
    ] });
    expect([...document.querySelectorAll(".note-history-list button")].map((b) => b.textContent)).toEqual(["Current", "Today 09:40", "Yesterday 08:05"]);
    button("Yesterday 08:05").click();
    await wait(10);
    const preview = document.querySelector(".note-history-preview")!;
    expect(preview.querySelector(".note-history-title ins")?.textContent).toBe("Garden");
    expect([...preview.querySelectorAll(".note-history-diff ins")].map((n) => n.textContent).join("")).toContain("Grow");
    button("Restore this version").click();
    await wait(20);
    const patch = server.state.requests.find((r: { method: string; path: string }) => r.method === "PATCH" && r.path === "/pages/p1");
    expect(patch?.body).toMatchObject({ title: "Garden", body: "Grow beans", keep_version: true });
    expect(document.querySelector(".note-history")).toBeNull();
  });

  // The list leaves a changed note's text out; its own request brings it.
  it.each(["list", "note"])("restores nothing over a text the member hasn't seen, once the %s is loaded again, and shows that text", async (loaded) => {
    const { server, store } = await open({ p1: [{ id: "v1", saved_at: "2026-12-10T08:05:00.000Z", title: "Plan", body: "Beans" }] });
    const patches = () => server.state.requests.filter((r: { method: string }) => r.method === "PATCH").map((r: { body: unknown }) => r.body);
    const note = document.querySelector(".note-history-diff")!;
    expect(note.textContent).not.toContain("corn");
    Object.assign(server.state.pages[0], { body: "Beans, peas and corn", updated_at: "2026-12-11T11:00:00Z" });
    await (loaded === "list" ? store.refresh() : store.loadPage("p1"));

    button("Restore this version").click();
    await wait(20);
    expect(patches()).toEqual([]);
    expect(document.getElementById("note")!.textContent).toContain("Not restored: this note changed on another device. Check the comparison, then restore again.");
    expect(document.querySelector(".note-history-diff")!.textContent).toContain("corn");

    button("Restore this version").click();
    await wait(20);
    expect(patches()).toMatchObject([{ title: "Plan", body: "Beans" }]);
    button("Undo").click();
    expect(store.pages.get("p1")!.body).toBe("Beans, peas and corn");
  });

  it("keeps text typed after a restore when the restore is undone, and says why", async () => {
    const { store } = await open({ p1: [{ id: "v1", saved_at: "2026-12-10T08:05:00.000Z", title: "Plan", body: "Beans" }] });
    button("Restore this version").click();
    await wait(20);
    await store.updatePage("p1", { body: "Beans\n\nBuy string too" });
    button("Undo").click();
    await wait(20);
    expect(store.pages.get("p1")!.body).toBe("Beans\n\nBuy string too");
    expect(document.getElementById("note")!.textContent).toContain("This was edited after the change, so undo would lose that edit. The text from before the restore is in History.");
  });

  it("says that the text from before a restore is in History only once the server replaced that text", async () => {
    const versions = { p1: [{ id: "v1", saved_at: "2026-12-10T08:05:00.000Z", title: "Plan", body: "Beans" }] };
    const note = () => document.getElementById("note")!.textContent;
    // Still waiting to be sent.
    const waiting = await open(versions);
    waiting.server.state.down = true;
    button("Restore this version").click();
    await wait(20);
    await waiting.store.updatePage("p1", { body: "Beans\n\nBuy string too" });
    button("Undo").click();
    await wait(20);
    expect(note()).toContain("This was edited after the change, so undo would lose that edit.");
    expect(note()).not.toContain("History");

    // Another device saved first, and its lines were merged in.
    const { server, store } = await open(versions);
    Object.assign(server.state.pages[0], { body: "Beans and peas\n\nCorn", updated_at: "2026-12-11T11:00:00Z" });
    button("Restore this version").click();
    await wait(50);
    expect(store.pages.get("p1")!.body).toContain("Corn");
    button("Undo").click();
    await wait(20);
    expect(store.pages.get("p1")!.body).toContain("Corn");
    expect(note()).toContain("Another device changed this note before the restore was saved, so undo would lose that change.");

    // The server refused it.
    const refused = await open(versions);
    const fetch = refused.store.api.fetch;
    refused.store.api.fetch = async (input, init) => (init?.method === "PATCH" ? new Response(JSON.stringify({ error: "Body is too long" }), { status: 422 }) : fetch(input, init));
    button("Restore this version").click();
    await wait(50);
    await undoLast();
    expect(note()).toContain("The restore wasn't saved, so there is nothing to undo.");
  });

  it("says that the device has no key when a restore can't be undone for want of it", async () => {
    const { store } = await open({ p1: [{ id: "v1", saved_at: "2026-12-10T08:05:00.000Z", title: "Plan", body: "Beans" }] });
    button("Restore this version").click();
    await wait(20);
    const { body: _, ...page } = store.pages.get("p1")!;
    store.pages.set("p1", page);
    store.api.page = async () => ({ ...page, title: "Encrypted note", locked: true });
    await undoLast();
    expect(document.getElementById("note")!.textContent).toContain("This note is end-to-end encrypted and this device has no key for it.");
  });

  it("says that the note was deleted when its restore is undone, and the next Undo reaches the change before", async () => {
    clearUndo();
    const { server, store } = await open({ p1: [{ id: "v1", saved_at: "2026-12-10T08:05:00.000Z", title: "Plan", body: "Beans" }] });
    const earlier = vi.fn();
    undoNote("Task done", earlier);
    button("Restore this version").click();
    await wait(20);
    server.state.pages.length = 0;
    await store.refresh();
    await undoLast();
    expect(document.getElementById("note")!.textContent).toContain("This note was deleted.");
    expect(earlier).not.toHaveBeenCalled();
    await undoLast();
    expect(earlier).toHaveBeenCalledTimes(1);
  });

  it("offers no change to a name this device can't open", async () => {
    const sealed = { ciphertext: "sealed", key_version: 1 };
    await open({ p1: [{ id: "v1", saved_at: "2026-12-11T09:40:00.000Z", ...sealed, sealed_name: sealed }] });
    expect(rows()[1]).toContain("Encrypted name");
    expect(document.querySelector(".note-history-head")!.textContent).toContain("Encrypted name");
    expect(document.querySelector(".note-history-head button")).toBeNull();
    expect(button("Restore this version").disabled).toBe(true);
  });

  const ctrlZ = { key: "z", code: "KeyZ", ctrlKey: true }, altU = { key: "u", code: "KeyU", altKey: true };
  it.each([
    ["Ctrl+Z", {}, ctrlZ, altU],
    ["the member's own Undo key", { shortcuts: { undo: "Alt+U" } }, altU, ctrlZ]
  ])("undoes the change on the notice with %s while the dialog is open, but not from a field, and no earlier one", async (_, preferences, keys, others) => {
    const { store } = await open({ p1: [{ id: "v1", name: "Outline", saved_at: "2026-12-11T09:40:00.000Z", title: "Plan", body: "Beans" }] }, preferences);
    const root = document.body.appendChild(document.createElement("div"));
    const dispose = render(() => <Shell store={store} />, root);
    const press = async (at: string, init: KeyboardEventInit) => {
      document.querySelector(at)!.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }));
      await wait(20);
    };
    const undoKey = () => press(".note-history", keys);
    const earlier = vi.fn();
    undoNote("Task done", earlier);
    clearNote();
    await undoKey();
    expect(earlier).not.toHaveBeenCalled();

    document.querySelector<HTMLButtonElement>('.note-history [aria-label="Rename"]')!.click();
    button("Remove name").click();
    await wait(20);
    await press(".note-history", others);
    button("Add name").click();
    await wait(20);
    await press(".note-history input", keys);
    expect(rows()[1]).not.toContain("Outline");
    await press(".note-history", { ...keys, repeat: true });
    expect(rows()[1]).not.toContain("Outline");
    await undoKey();
    expect(rows()[1]).toContain("Outline");
    expect(earlier).not.toHaveBeenCalled();

    // As the ink on a surface in the dialog does.
    const stroke = vi.fn(), elsewhere = vi.fn();
    silentUndo("Drew ink", stroke, undefined, { within: () => document.querySelector(".note-history-list")! });
    silentUndo("Drew ink", elsewhere, undefined, { within: () => root });
    clearNote();
    await undoKey();
    await undoKey();
    expect([stroke.mock.calls.length, elsewhere.mock.calls.length]).toEqual([1, 0]);
    dispose();
  });

  it("shows record links by their labels, and the current text with nothing to restore", async () => {
    const { store } = await open({ p1: [{ id: "v1", saved_at: "2026-12-11T09:40:00.000Z", title: "Plan", body: "Call [Priya](aquamarine:people/0b7c-41) about [Book the \\[main\\] venue](aquamarine:aquamarine/task-9f2e)" }] });
    const preview = document.querySelector(".note-history-preview")!;
    expect([...preview.querySelectorAll(".note-history-diff ins")].map((n) => n.textContent).join("")).not.toContain("aquamarine:");
    expect(preview.querySelector(".note-history-diff")!.textContent).toContain("Call Priya about Book the [main] venue");

    button("Current").click();
    await wait(10);
    expect(preview.querySelector(".note-history-diff")!.textContent).toBe(store.pages.get("p1")!.body);
    expect(button("Restore this version")).toBeUndefined();
  });

  it("saves the current text as a named version, renames it and removes its name", async () => {
    const { server } = await open({ p1: [] });
    const name = async (text: string) => {
      type(text);
      button("Save").click();
      await wait(20);
    };
    button("Save version").click();
    await name(" First draft ");
    expect(server.state.pageVersions.p1).toMatchObject([{ name: "First draft", title: "Plan", body: "Beans and peas" }]);
    expect(rows()[1]).toContain("First draft");

    document.querySelectorAll<HTMLButtonElement>(".note-history-list button")[1].click();
    document.querySelector<HTMLButtonElement>('.note-history [aria-label="Rename"]')!.click();
    await name("Outline");
    expect(rows()[1]).toContain("Outline");
    // The version stays picked, with the focus on its name's button.
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Rename");

    (document.activeElement as HTMLButtonElement).click();
    button("Remove name").click();
    await wait(20);
    expect(rows()).toHaveLength(2);
    expect(rows()[1]).not.toContain("Outline");
    expect(button("Add name")).toBeTruthy();

    button("Undo").click();
    await wait(20);
    expect(rows()[1]).toContain("Outline");
    expect(document.querySelector(".note-history")).not.toBeNull();
  });

  it("keeps the version and name being typed when the save of another version's name ends", async () => {
    const { server, store } = await open({ p1: [
      { id: "v2", saved_at: "2026-12-11T09:40:00.000Z", title: "Plan", body: "Beans" },
      { id: "v1", saved_at: "2026-12-10T08:05:00.000Z", title: "Garden", body: "Grow beans" }
    ] });
    let answer!: () => void;
    const held = new Promise<void>((done) => (answer = done));
    const fetch = store.api.fetch;
    store.api.fetch = async (input, init) => { if (init?.method === "PATCH") await held; return fetch(input, init); };
    button("Add name").click();
    type("Short");
    button("Save").click();
    // Cancel would close the field while the save goes on.
    expect(button("Cancel").disabled).toBe(true);
    button("Yesterday 08:05").click();
    button("Add name").click();
    type("Long");
    answer();
    await wait(20);
    expect(server.state.pageVersions.p1.map((v) => v.name)).toEqual(["Short", undefined]);
    expect(rows()[1]).toContain("Short");
    expect(document.querySelector(".note-history-list [aria-current]")!.textContent).toBe("Yesterday 08:05");
    expect(document.querySelector<HTMLInputElement>(".note-history input")?.value).toBe("Long");
  });

  it("saves no version of a text the member hasn't seen, and shows that text", async () => {
    const { server } = await open({ p1: [] });
    Object.assign(server.state.pages[0], { body: "Beans, peas and corn", updated_at: "2026-12-11T11:00:00Z" });
    button("Save version").click();
    type("Final");
    button("Save").click();
    await wait(20);
    expect(server.state.pageVersions.p1).toEqual([]);
    expect(document.getElementById("note")!.textContent).toContain("Not saved: this note changed on another device. Check its text, then save again.");
    expect(document.querySelector(".note-history-diff")!.textContent).toBe("Beans, peas and corn");

    expect(document.querySelector<HTMLInputElement>(".note-history input")!.value).toBe("Final");
    button("Save").click();
    await wait(20);
    expect(server.state.pageVersions.p1).toMatchObject([{ name: "Final", body: "Beans, peas and corn" }]);
  });

  it("moves the focus to Current in the list when its save was the last one allowed", async () => {
    await open({ p1: Array.from({ length: 19 }, (_, n) => ({ id: `v${n}`, name: `Draft ${n}`, saved_at: "2026-12-11T09:40:00.000Z", title: "Plan", body: "Beans" })) });
    button("Current").click();
    button("Save version").click();
    type("Final");
    button("Save").click();
    await wait(20);
    expect(button("Save version").disabled).toBe(true);
    expect(document.activeElement).toBe(button("Current"));
  });

  it("names no more versions at the limit until one loses its name", async () => {
    const version = (n: number, name?: string) => ({ id: `v${n}`, name, saved_at: "2026-12-11T09:40:00.000Z", title: "Plan", body: "Beans" });
    await open({ p1: [version(0), ...Array.from({ length: 20 }, (_, n) => version(n + 1, `Draft ${n + 1}`))] });
    const limit = "This note has 20 named versions. Remove a name to save another.";
    expect(document.querySelector(".note-history-head")!.textContent).toContain(limit);
    expect(button("Add name")).toBeUndefined();
    button("Current").click();
    expect(button("Save version").disabled).toBe(true);
    expect(document.querySelector(".note-history-head")!.textContent).toContain(limit);

    button("Draft 1Today 09:40").click();
    document.querySelector<HTMLButtonElement>('.note-history [aria-label="Rename"]')!.click();
    button("Remove name").click();
    await wait(20);
    button("Current").click();
    expect(button("Save version").disabled).toBe(false);
  });

  // The server names the text it holds, which is not yet the note's.
  it("saves no version while an edit waits to sync", async () => {
    const { server, store } = await open({ p1: [] });
    server.state.down = true;
    await store.updatePage("p1", { body: "Beans, peas and corn" });
    await expect(store.savePageVersion("p1", "Final", { title: "Plan", body: "Beans, peas and corn" })).rejects.toThrow("Not saved: this note has edits that haven't synced yet.");
    expect(server.state.requests.some((r: { method: string; path: string }) => r.method === "POST" && r.path.endsWith("/versions"))).toBe(false);
  });

  it("opens the note's Activity from the foot, also with no earlier versions", async () => {
    await open({ p1: [] });
    expect(document.querySelector(".note-history")!.textContent).toContain("No earlier versions yet");
    button("Activity for this note").click();
    await wait(10);
    expect(location.hash).toBe("#/activity/page/p1");
    expect(document.querySelector(".note-history")).toBeNull();
  });
});
