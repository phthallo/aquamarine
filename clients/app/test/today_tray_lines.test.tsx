// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { todayScreen } from "../src/screens/today";
import type { Nav } from "../src/screens/shell";
import { createRoot } from "solid-js";
import { wholeLines } from "../src/lib/keep_end";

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
    expect(pasta.querySelector(".tray-meta")!.textContent).not.toContain("Task added");
    const mark = [...planned.querySelectorAll<HTMLButtonElement>(".tray-meta button")].find((b) => b.textContent === "Task added")!;
    mark.click();
    expect(nav.task).toHaveBeenCalledWith("t9");
    screen.dispose!();
  });

  // jsdom has no layout: a log from 100 to 300 px, whose first entry has ten
  // 21px lines, the seventh cut by the log's top, and a second entry at 173.
  it("cuts a long older entry at a whole line where the log could grow, and hides all of it at the log's highest", () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const rect = (top: number, bottom: number) => ({ top, bottom, height: bottom - top }) as DOMRect;
    const log = document.createElement("div");
    log.innerHTML = '<div><p class="tray-said" style="line-height: 21px">long</p></div><div><p class="tray-said">short</p></div>';
    document.body.append(log);
    for (const [key, value] of Object.entries({ scrollTop: 137, scrollHeight: 337, clientHeight: 200, offsetHeight: 200 })) Object.defineProperty(log, key, { value });
    log.getBoundingClientRect = () => rect(100, 300);
    log.children[0].getBoundingClientRect = () => rect(-37, 173);
    log.children[1].getBoundingClientRect = () => rect(173, 300);
    const lines = vi.fn(() => Array.from({ length: 10 }, (_, i) => rect(-37 + i * 21, -16 + i * 21)));
    vi.spyOn(document, "createRange").mockReturnValue({ selectNodeContents() {}, getClientRects: lines } as unknown as Range);
    const stop = createRoot((dispose) => { wholeLines(log); return dispose; });
    log.dispatchEvent(new Event("scroll"));
    expect(log.style.clipPath).toMatch(/^inset\(12px 0(px)? 0(px)?\)$/);
    log.style.maxHeight = "200px";
    log.dispatchEvent(new Event("scroll"));
    expect(log.style.clipPath).toMatch(/^inset\(73px 0(px)? 0(px)?\)$/);
    stop();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});
