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
});
