// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { eventEditor } from "../src/screens/calendar";
import { confirm } from "../src/screens/confirm";
import { projectEditor } from "../src/screens/projects";
import { RichEditor } from "../src/screens/page_editors";
import { screen } from "./screen_media";

afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

async function newStore() {
  const server = fakeServer({});
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  return { server, store };
}

const button = (root: ParentNode, text: string) => [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text);

describe("dialogs on a phone", () => {
  it("open the event editor full screen with Save in its header, which saves the event", async () => {
    screen(390, 844, "coarse");
    const { server, store } = await newStore();
    const closed = eventEditor(store, { start: new Date("2026-11-20T10:00:00Z"), end: new Date("2026-11-20T11:00:00Z"), zone: "UTC" });
    const sheet = await vi.waitFor(() => document.querySelector<HTMLElement>(".event-editor[data-fullscreen]")!);
    const head = sheet.querySelector(".sheet-head")!;
    expect(button(head, "Cancel")).toBeDefined();
    const title = sheet.querySelector<HTMLInputElement>("#event-title")!;
    title.value = "Dentist";
    title.dispatchEvent(new Event("input", { bubbles: true }));
    button(head, "Save")!.click();
    expect(await closed).toBe(true);
    await store.flush();
    expect(server.state.requests.some((r: { method: string; path: string }) => r.method === "POST" && r.path === "/calendar_events")).toBe(true);
    store.stop();
  });

  it("disable the header Save while the form can't be saved", async () => {
    screen(390, 844, "coarse");
    const { store } = await newStore();
    void projectEditor(store);
    const sheet = await vi.waitFor(() => document.querySelector<HTMLElement>(".project-editor[data-fullscreen]")!);
    const save = () => button(sheet.querySelector(".sheet-head")!, "Save")!;
    await vi.waitFor(() => expect(save().disabled).toBe(true));
    const name = sheet.querySelector<HTMLInputElement>("form input")!;
    name.value = "Garden";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(save().disabled).toBe(false));
    store.stop();
  });

  it("keep the event editor a centred dialog with a close button on a desktop", async () => {
    screen(1280, 800, "fine");
    const { store } = await newStore();
    void eventEditor(store, { start: new Date("2026-11-20T10:00:00Z"), end: new Date("2026-11-20T11:00:00Z"), zone: "UTC" });
    const dialog = await vi.waitFor(() => document.querySelector<HTMLElement>(".event-editor form")!.closest<HTMLElement>("[role=dialog]")!);
    expect(dialog.hasAttribute("data-fullscreen")).toBe(false);
    expect(dialog.querySelector(".sheet-head")).toBeNull();
    expect(dialog.querySelector("[aria-label=Close]")).not.toBeNull();
    store.stop();
  });

  it("keep a confirm centred, with only its own buttons", async () => {
    screen(390, 844, "coarse");
    void confirm("Delete this?", { action: "Delete" });
    const dialog = await vi.waitFor(() => document.querySelector<HTMLElement>(".confirm")!);
    expect(dialog.hasAttribute("data-fullscreen")).toBe(false);
    expect(dialog.querySelector(".sheet-head")).toBeNull();
  });
});

describe("the format toolbar", () => {
  function editor() {
    // jsdom has no layout; ProseMirror measures the caret on focus.
    Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
    const root = document.createElement("div");
    document.body.append(root);
    render(() => <RichEditor body="Some words" onBody={() => {}} exists={() => false} onOpen={() => {}} />, root);
    const dom = root.querySelector<HTMLElement>(".ProseMirror")!;
    dom.focus();
    dom.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    return dom;
  }

  it("docks above the keyboard while a touch screen edits, instead of the bubble", async () => {
    screen(390, 844, "coarse");
    editor();
    const bar = await vi.waitFor(() => document.querySelector<HTMLElement>(".format-menu")!);
    expect(bar.classList.contains("docked")).toBe(true);
    expect(bar.getAttribute("style")).toBeNull();
    expect([...bar.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"))).toEqual(["Bold", "Italic", "Strikethrough", "Link", "Task list", "Bulleted list", "Heading 2", "Link to a note"]);
  });

  it("stays away on a mouse screen until text is selected", async () => {
    screen(1280, 800, "fine");
    editor();
    await new Promise((r) => setTimeout(r, 20));
    expect(document.querySelector(".format-menu")).toBeNull();
  });
});
