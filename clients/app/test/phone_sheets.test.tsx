// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { eventEditor } from "../src/screens/calendar";
import { projectEditor } from "../src/screens/projects";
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
});
