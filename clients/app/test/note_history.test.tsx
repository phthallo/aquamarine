// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { openNoteHistory } from "../src/screens/note_history";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;

async function open(pageVersions: Record<string, unknown[]>) {
  const pages = [{ id: "p1", title: "Plan", body: "Beans and peas", tags: [], links: [], updated_at: "2026-12-11T10:00:00Z" }];
  const server = fakeServer({ pages, pageVersions, preferences: { timezone: "UTC" } });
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
    expect(patch?.body).toMatchObject({ title: "Garden", body: "Grow beans" });
    expect(document.querySelector(".note-history")).toBeNull();
  });

  it("shows record links by their labels, and the current text with nothing to restore", async () => {
    const { store } = await open({ p1: [{ id: "v1", saved_at: "2026-12-11T09:40:00.000Z", title: "Plan", body: "Call [Priya](aquamarine:people/0b7c-41) about [Book the venue](aquamarine:aquamarine/task-9f2e)" }] });
    const preview = document.querySelector(".note-history-preview")!;
    expect([...preview.querySelectorAll(".note-history-diff ins")].map((n) => n.textContent).join("")).not.toContain("aquamarine:");
    expect(preview.querySelector(".note-history-diff")!.textContent).toContain("Call Priya about Book the venue");

    button("Current").click();
    await wait(10);
    expect(preview.querySelector(".note-history-diff")!.textContent).toBe(store.pages.get("p1")!.body);
    expect(button("Restore this version").disabled).toBe(true);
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
