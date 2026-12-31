import { afterEach, describe, it, expect, vi } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { Store } from "../src/store";
import type { CalendarEvent, Task } from "../src/types";
import { bulkActions } from "../src/actions/bulk";
import { isGroup, type ActionGroup, type MenuEntry } from "../src/actions/action";
import { exportEvents, exportNote, exportNotes, fileName, recordRows } from "../src/exports";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages } from "./account_key_fixture";

// What reached the system's save dialog.
const saved: { name: string; type: string; text: string; bytes: Uint8Array }[] = [];
vi.mock("../src/platform", async (original) => ({
  ...(await original<typeof import("../src/platform")>()),
  saveFile: async (name: string, bytes: Uint8Array, type: string) => {
    saved.push({ name, type, bytes, text: strFromU8(bytes) });
    return true;
  }
}));

afterEach(() => { saved.length = 0; });

async function signedIn(preferences = {}) {
  const server = fakeServer({ preferences });
  const store = new Store(memoryStorage({ server: "https://notes.example", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  return { server, store };
}

const settle = () => new Promise((r) => setTimeout(r, 50));

describe("exports", () => {
  it("exports an encrypted note from this device as Markdown and HTML", async () => {
    const { server, store } = await signedIn();
    await encryptPages(server, store, "Lunch with **Anna**");
    const note = [...store.pages.values()].find((p) => p.title === "Diary")!;
    const from = server.state.requests.length;

    await exportNote(store, note.id, "md");
    await exportNote(store, note.id, "html");

    expect(saved.map((f) => [f.name, f.type])).toEqual([["Diary.md", "text/markdown"], ["Diary.html", "text/html"]]);
    expect(saved[0].text).toBe("---\ntags:\n  - friends\nupdated: 2026-11-01\n---\nLunch with **Anna**");
    expect(saved[1].text).toContain("<h1>Diary</h1>");
    expect(saved[1].text).toContain("<strong>Anna</strong>");
    // Made from this device's copy: nothing was asked of the server.
    expect(server.state.requests.slice(from).filter((r) => r.method !== "GET")).toEqual([]);
  });

  it("writes the rows of a live list into the HTML as text", async () => {
    const { store } = await signedIn();
    store.createTask({ title: "<img src=x onerror=alert(1)> \"shelves\"", due_on: "2026-11-02" });
    const list = "> [!list] <b>Soon</b>\n> - Tasks\n> - Contains: shelves";
    const note = store.createPage("Fair", `Before\n\n${list}\n\n> [!list] Broken\n> - Tasks\n> - Colour: green\n\nAfter`, null);

    await exportNote(store, note.id, "md");
    await exportNote(store, note.id, "html");

    const page = new DOMParser().parseFromString(saved[1].text, "text/html").body;
    expect([...page.querySelectorAll("strong, li, p")].map((el) => el.textContent)).toEqual(["Before", "<b>Soon</b>", "<b>Soon</b>", "<img src=x onerror=alert(1)> \"shelves\" (due 2 Nov)", "Broken", "Broken", "“Colour: green” is not a filter", "After"]);
    expect(page.querySelectorAll("img, b, button, input")).toHaveLength(0);
    expect(saved[0].text).toContain(list);
  });

  it("leaves out notes this device cannot open, and says so", async () => {
    const { store } = await signedIn();
    const open = store.createPage("Packing list", "- tent", null);
    store.pages.set("px", { id: "px", kind: "page", title: "", tags: [], links: [], locked: true });

    await exportNotes(store, [open.id, "px"]);

    expect(saved).toHaveLength(1);
    expect(saved[0].type).toBe("application/zip");
    expect(Object.keys(unzipSync(saved[0].bytes))).toEqual(["Packing list.md"]);
  });

  it("gives each task export of the selection bar its file type", async () => {
    const { store } = await signedIn();
    const task = (id: string, extra: Partial<Task>): Task => ({ id, title: "Pay rent, water", status: "planned", priority: 0, tags: ["bills"], notes: "", ...extra } as Task);
    store.tasks.set("t1", task("t1", { due_on: "2026-12-24", estimated_minutes: 30 }));
    store.tasks.set("t2", task("t2", { title: "Say \"hi\"", status: "done", completed_at: "2026-12-20T01:30:00Z" }));
    const entries = bulkActions({ store, refs: [{ kind: "task", id: "t1" }, { kind: "task", id: "t2" }], today: "2026-12-21", done: () => {} });
    const group = entries.find((e: MenuEntry) => isGroup(e) && e.label === "Export") as ActionGroup;

    for (const item of group.items) {
      item.run();
      await settle();
    }

    expect(saved.map((f) => [f.name, f.type])).toEqual([["Tasks.csv", "text/csv"], ["Tasks.md", "text/markdown"], ["Tasks.ics", "text/calendar"]]);
    const [csv, md, ics] = saved.map((f) => f.text);
    // A byte order mark first, so Excel reads it as UTF-8.
    expect([...saved[0].bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(csv.split("\r\n")[0]).toBe("Title,Status,Due,Scheduled,Duration,Estimated,Actual,Project,Tags,Priority,Completed,Note");
    expect(csv).toContain("\"Pay rent, water\",planned,2026-12-24,,,30,,");
    expect(csv).toContain("\"Say \"\"hi\"\"\",done,");
    expect(md).toBe("- [ ] Pay rent, water (due 2026-12-24)\n- [x] Say \"hi\"\n");
    // Only the task with a date is an event; its UID names this server.
    expect(ics).toContain("UID:task-t1@notes.example\r\n");
    expect(ics).toContain("SUMMARY:Pay rent\\, water\r\n");
    expect(ics).not.toContain("hi");
  });

  it("exports all-day events on the days they name in their own zone", async () => {
    const { store } = await signedIn({ timezone: "Australia/Sydney" });
    const event = (id: string, timezone: string | null, starts_at: string, ends_at: string) =>
      ({ id, title: id, all_day: true, timezone, starts_at, ends_at, tags: [], updated_at: "2026-12-01T00:00:00Z" }) as unknown as CalendarEvent;
    await exportEvents(store, [
      event("east", "Pacific/Kiritimati", "2026-12-29T21:00:00.000+11:00", "2026-12-30T21:00:00.000+11:00"),
      event("west", "America/New_York", "2026-12-30T05:00:00.000Z", "2027-01-01T05:00:00.000Z"),
      event("bare", null, "2026-12-29T13:00:00.000Z", "2026-12-29T13:00:00.000Z")
    ]);
    const days = [...saved[0].text.matchAll(/UID:event-(\w+)@.*?DTSTART;VALUE=DATE:(\d+)\r\nDTEND;VALUE=DATE:(\d+)/gs)].map((m) => m.slice(1));
    expect(days).toEqual([["east", "20261230", "20261231"], ["west", "20261230", "20270101"], ["bare", "20261230", "20261231"]]);
  });

  it.each([
    ["Diary: 3/4 · ünïcode", "md", "Diary 3 4 unicode.md"],
    ["../../etc/passwd", "csv", "etc passwd.csv"],
    ["   ", "ics", "Export.ics"]
  ])("names the file for %j with letters, digits, spaces and . _ - only", (title, ext, name) => {
    expect(fileName(title, ext)).toBe(name);
  });

  it("puts an extension's declared fields first, then the rest, one per column", () => {
    const rows = recordRows([
      { id: "r1", data: { name: "Anna", tags: ["friend", "work"], extra: { a: 1 } }, tags: ["vip"], created_at: "c", updated_at: "u" }
    ], { properties: { name: {}, birthday: {} } });
    expect(rows).toEqual([
      ["id", "name", "birthday", "tags", "extra", "workspace_tags", "created_at", "updated_at"],
      ["r1", "Anna", "", "friend; work", "{\"a\":1}", "vip", "c", "u"]
    ]);
  });
});
