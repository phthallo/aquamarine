// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { newFromTemplate } from "../src/screens/templates";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;

async function setup(pages: object[]) {
  const server = fakeServer({ pages });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  return { server, store };
}

describe("templates", () => {
  it("lists only active templates by title and opens a note made from the picked one", async () => {
    const { server, store } = await setup([
      { id: "p1", title: "Weekly review", body: "## {{date}}", template: true, tags: [], links: [], updated_at: "2026-12-01T10:00:00Z" },
      { id: "p2", title: "Meeting", body: "Attendees:", template: true, tags: [], links: [], updated_at: "2026-12-02T10:00:00Z" },
      { id: "p3", title: "Old", body: "", template: true, archived_at: "2026-12-03T10:00:00Z", tags: [], links: [], updated_at: "2026-12-03T10:00:00Z" },
      { id: "p4", title: "Groceries", body: "", tags: [], links: [], updated_at: "2026-12-04T10:00:00Z" }
    ]);
    const nav = { page: vi.fn() };
    const done = newFromTemplate(store, nav);
    await wait(10);
    expect([...document.querySelectorAll(".template-list button")].map((b) => b.textContent)).toEqual(["Meeting", "Weekly review"]);
    button("Meeting").click();
    await done;
    expect(server.state.requests.some((r: { method: string; path: string }) => r.method === "POST" && r.path === "/pages/p2/duplicate")).toBe(true);
    expect(nav.page).toHaveBeenCalledWith("p5");
  });

  it("says how to make one when there are none, and makes nothing", async () => {
    const { server, store } = await setup([{ id: "p1", title: "Home", body: "", tags: [], links: [], updated_at: "2026-12-01T10:00:00Z" }]);
    const nav = { page: vi.fn() };
    const done = newFromTemplate(store, nav);
    await wait(10);
    expect(document.querySelector(".template-picker")?.textContent).toContain("No templates yet");
    button("Cancel").click();
    await done;
    expect(server.state.requests.some((r: { path: string }) => r.path.endsWith("/duplicate"))).toBe(false);
    expect(nav.page).not.toHaveBeenCalled();
  });
});
