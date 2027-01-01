// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { todayScreen } from "../src/screens/today";
import type { Nav } from "../src/screens/shell";

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("today's note tray", () => {
  it("links to lines written to the note outside the journal, such as a workflow's", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 10, 0));
    const server = fakeServer({
      preferences: { timezone: "UTC" },
      pages: [{ id: "n", title: "2026-11-03", body: "- Call mum about xmas plans\n- Book flights\n\n## Journal\n\n**09:00** slow start\n", updated_at: "2026-11-03T09:00:00Z" }]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { openTab: vi.fn(), go: vi.fn(), open: vi.fn(), task: vi.fn(), page: vi.fn() };
    const screen = todayScreen(store, nav as unknown as Nav);
    document.body.append(screen.el);

    await vi.waitFor(() => expect(screen.el.querySelector(".tray-entry")?.textContent).toContain("slow start"));
    const more = screen.el.querySelector<HTMLButtonElement>(".tray-more")!;
    expect(more.textContent).toBe("2 more lines in the note");
    more.click();
    await vi.waitFor(() => expect(nav.page).toHaveBeenCalledWith("n"));
    screen.dispose!();
  });

  it("shows an entry's Undo while a mouse rests on its check and leaves the focus in the write box", async () => {
    const server = fakeServer({ today: "2026-11-03", preferences: { timezone: "UTC" }, pages: [{ id: "n", title: "2026-11-03", body: "## Journal\n", updated_at: "2026-11-03T09:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    await store.captureChat.send("lunch with Sam");
    const nav = { openTab: vi.fn(), go: vi.fn(), open: vi.fn(), task: vi.fn(), page: vi.fn() };
    const screen = todayScreen(store, nav as unknown as Nav);
    document.body.append(screen.el);

    await vi.waitFor(() => expect(screen.el.querySelector(".tray-check")).not.toBeNull());
    const check = screen.el.querySelector(".tray-check")!;
    const box = screen.el.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
    const undo = () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Undo");
    const mouse = (type: string) => check.dispatchEvent(Object.assign(new Event(type), { pointerType: "mouse" }));
    box.focus();
    mouse("pointerenter");
    await vi.waitFor(() => expect(undo()).toBeDefined());
    // The popover moves the focus a moment after it opens.
    await new Promise((done) => setTimeout(done, 50));
    expect(document.activeElement).toBe(box);
    mouse("pointerleave");
    await vi.waitFor(() => expect(check.getAttribute("aria-expanded")).toBe("false"));
    screen.dispose!();
    store.stop();
  });

  it("marks an entry a task was made from, read from the task after a reload", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 19, 0));
    const server = fakeServer({
      preferences: { timezone: "UTC" },
      pages: [{ id: "n", title: "2026-11-03", body: "## Journal\n\n**18:40** i might go to the station anniversary thing\n\n**18:54** i made pasta instead\n", updated_at: "2026-11-03T18:54:00Z" }],
      tasks: [{ id: "t9", title: "Go to the station anniversary", status: "inbox", position: 1, tags: [], page_id: "n", source_anchor: "18:40" }]
    });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { openTab: vi.fn(), go: vi.fn(), open: vi.fn(), task: vi.fn(), page: vi.fn() };
    const screen = todayScreen(store, nav as unknown as Nav);
    document.body.append(screen.el);

    await vi.waitFor(() => expect(screen.el.querySelectorAll(".tray-entry")).toHaveLength(2));
    const [planned, pasta] = [...screen.el.querySelectorAll<HTMLElement>(".tray-entry")];
    expect(pasta.querySelector(".uc-results")).toBeNull();
    const mark = await vi.waitFor(() => planned.querySelector<HTMLButtonElement>("button.uc-result-name") ?? Promise.reject(new Error("no row")));
    expect(mark.textContent).toBe("Go to the station anniversary");
    mark.click();
    expect(nav.task).toHaveBeenCalledWith("t9");
    // A second task of the same entry can't be made.
    expect(screen.el.querySelectorAll("[aria-label='Make it a task']")).toHaveLength(1);
    expect(pasta.querySelector("[aria-label='Make it a task']")).not.toBeNull();
    screen.dispose!();
  });
});
