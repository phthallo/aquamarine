// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { todayScreen } from "../src/screens/today";
import { normalizeDashboard } from "../src/today_dashboard";
import type { Nav } from "../src/screens/shell";
import { encryptPages } from "./account_key_fixture";

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const titles = (root: ParentNode) => [...root.querySelectorAll(".dashboard .card > header h2")].map((h) => h.textContent);
const card = (root: ParentNode, title: string) => [...root.querySelectorAll<HTMLElement>(".dashboard .card")].find((c) => c.querySelector("h2")?.textContent === title)!;
const button = (root: ParentNode, text: string) => [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === text || b.getAttribute("aria-label") === text)!;

const tasks = [
  { id: "t1", title: "Done today", status: "done", due_on: "2026-11-03", completed_at: "2026-11-03T12:00:00Z", tags: [] },
  { id: "t2", title: "Still due", status: "planned", due_on: "2026-11-03", tags: [] },
  { id: "t3", title: "Late", status: "planned", due_on: "2026-11-01", tags: [] }
];

const signedIn = () => memoryStorage({ server: "https://s", token: "tok", account: "a1" });

async function mount(options: Record<string, unknown> = { tasks }, view = "cards", storage = signedIn(), server = fakeServer(options)) {
  localStorage.setItem("today:view", view);
  const store = new Store(storage, { fetch: server.fetch });
  await store.refresh();
  const nav = { openTab: vi.fn(), go: vi.fn(), open: vi.fn(), task: vi.fn() };
  const screen = todayScreen(store, nav as unknown as Nav);
  document.body.append(screen.el);
  await wait();
  return { server, store, screen, nav };
}

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = "";
});

describe("today dashboard", () => {
  it("shows the default cards with a summary of today's tasks", async () => {
    // The fake server's day; completing a task stamps the current time. The
    // workspace zone is set so the day does not depend on the machine's.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T15:00:00Z") });
    const { store, screen } = await mount({ tasks, preferences: { timezone: "UTC" } });
    expect(titles(screen.el)).toEqual(["Task summary", "Next up", "Schedule", "Due today", "Overdue", "Routines", "This week"]);
    const summary = card(screen.el, "Task summary");
    expect(summary.querySelector(".big")!.textContent).toBe("1 of 2 done");
    expect(summary.querySelector(".count.warn b")!.textContent).toBe("1");
    expect(summary.textContent).toContain("Unscheduled");
    expect(summary.textContent).not.toContain("Inbox");

    await store.completeTask("t2");
    await wait();
    expect(summary.querySelector(".big")!.textContent).toBe("2 of 2 done");
    screen.dispose();
    store.stop();
  });

  it("saves cards moved, removed and added in edit mode", async () => {
    const { server, store, screen } = await mount();
    button(screen.el, "Edit").click();
    await wait();
    button(card(screen.el, "Task summary"), "Move later").click();
    await wait();
    button(card(screen.el, "Overdue"), "Remove card").click();
    await wait();
    button(screen.el, "Add card").click();
    await wait();
    button(screen.el.querySelector(".card-picker")!, "Counts").click();
    await wait(50);

    const expected = ["Next up", "Task summary", "Schedule", "Due today", "Routines", "This week", "Counts"];
    expect(titles(screen.el)).toEqual(expected);
    const saved = server.me.account.preferences.today_dashboard as { cards: { kind: string }[] };
    expect(saved.cards.map((c) => c.kind)).toEqual(["next", "summary", "schedule", "due", "routines", "week", "counts"]);
    screen.dispose();
    store.stop();
  });

  it("lists active projects with their open tasks on the Projects card", async () => {
    const { store, screen, nav } = await mount({
      preferences: { today_dashboard: { cards: [{ kind: "projects" }] } },
      projects: [
        { id: "pr1", name: "Garden", color: "green", keyword: null, archived_at: null, position: 1 },
        { id: "pr2", name: "Old", color: "gray", keyword: null, archived_at: "2026-10-01T00:00:00Z", position: 2 }
      ],
      tasks: [
        { id: "t1", title: "Dig", status: "planned", project_id: "pr1", tags: [] },
        { id: "t2", title: "Seed", status: "inbox", project_id: "pr1", tags: [] },
        { id: "t3", title: "Plan", status: "done", project_id: "pr1", completed_at: "2026-11-01T10:00:00Z", tags: [] }
      ]
    });
    const projects = card(screen.el, "Projects");
    const rows = [...projects.querySelectorAll("a")].map((a) => a.textContent);
    expect(rows).toEqual(["Garden2 open"]);
    projects.querySelector("a")!.click();
    expect(nav.open).toHaveBeenCalledWith("project/pr1");
    screen.dispose();
    store.stop();
  });

  it("offers to make a project when the Projects card has none", async () => {
    const { store, screen } = await mount({ preferences: { today_dashboard: { cards: [{ kind: "projects" }] } } });
    const projects = card(screen.el, "Projects");
    expect(projects.querySelector(".empty")?.textContent).toContain("No projects yet");
    button(projects, "New project").click();
    await wait();
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
    screen.dispose();
    store.stop();
  });

  it("opens the event editor from an event on the Schedule card", async () => {
    const server = fakeServer({ tasks });
    const event = { id: "e1", title: "Standup", starts_at: "2026-11-03T09:00:00Z", ends_at: "2026-11-03T09:30:00Z", all_day: false };
    const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await server.fetch(input, init);
      if (!/\/today$/.test(new URL(String((input as Request).url || input), "https://s").pathname)) return response;
      return new Response(JSON.stringify({ ...(await response.json()), events: [event] }), { headers: { "content-type": "application/json" } });
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn(), open: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    await wait();

    card(screen.el, "Schedule").querySelector<HTMLButtonElement>("button.event")!.click();
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>(".event-editor input[type=text]")!.value).toBe("Standup"));
    screen.dispose!();
  });

  it("falls back to the default cards for a missing or malformed saved dashboard", () => {
    const kinds = (raw: unknown) => normalizeDashboard(raw).cards.map((c) => c.kind);
    expect(kinds(undefined)).toContain("summary");
    expect(kinds({ cards: "x" })).toContain("summary");
    expect(kinds({ cards: [{ kind: "toc" }, { nope: 1 }, { kind: "calendar" }] })).toEqual(["calendar"]);
  });
});

describe("today timeline", () => {
  it("leads with one task, suggests others for the free time and asks about a forgotten one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 10, 0));
    const { server, screen } = await mount({
      preferences: { work_start: "09:00", work_end: "17:00" },
      tasks: [
        { id: "t1", title: "Send invoice", status: "planned", due_on: "2026-11-03", duration_minutes: 30, tags: [] },
        { id: "t2", title: "Tidy desk", status: "planned", duration_minutes: 15, tags: [] },
        { id: "t3", title: "Learn Spanish", status: "planned", created_at: "2026-08-01T00:00:00Z", updated_at: "2026-08-01T00:00:00Z", tags: [] }
      ]
    }, "timeline");

    expect(screen.el.querySelector(".tl-now-title")?.textContent).toBe("Send invoice");
    expect([...screen.el.querySelectorAll(".tl-pick span")].map((s) => s.textContent)).toEqual(["Tidy desk"]);
    screen.el.querySelector<HTMLButtonElement>(".q-chip")!.click();
    await vi.waitFor(() => expect(document.querySelector(".q-pop")?.textContent).toContain("Learn Spanish"));

    button(document.body, "Someday").click();
    await vi.waitFor(() => expect(server.state.tasks.find((t: { id: string }) => t.id === "t3").paused_at).toBeTruthy());
    await vi.waitFor(() => expect(screen.el.querySelector(".q-chip")).toBeNull());

    button(screen.el, "Done").click();
    await vi.waitFor(() => expect(server.state.tasks.find((t: { id: string }) => t.id === "t1").status).toBe("done"));
    // Done rows fold into one line before the rest of the day.
    await vi.waitFor(() => expect(screen.el.querySelector(".tl-fold")?.textContent).toBe("Earlier · 1 done"));
    screen.el.querySelector<HTMLButtonElement>(".tl-fold")!.click();
    await vi.waitFor(() => expect(screen.el.querySelector(".tl-row.done")?.textContent).toContain("Send invoice"));
    screen.dispose!();
  });

  it("opens a free-time task on tap, starts it with Do now, and keeps Later today and its undo across a reload", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 10, 0));
    const options = {
      preferences: { work_start: "09:00", work_end: "17:00" },
      tasks: [
        { id: "t1", title: "Send invoice", status: "planned", due_on: "2026-11-03", duration_minutes: 30, tags: [] },
        { id: "t2", title: "Tidy desk", status: "planned", duration_minutes: 15, tags: [] }
      ]
    };
    const storage = signedIn();
    const server = fakeServer(options);
    const nowTitle = (el: Element) => el.querySelector(".tl-now-title")?.textContent;
    const undoLine = (el: Element) => el.querySelector(".tray-undo");

    let { screen, nav, store } = await mount(options, "timeline", storage, server);
    screen.el.querySelector<HTMLButtonElement>(".tl-gap .tl-pick")!.click();
    expect(nav.task).toHaveBeenCalledWith("t2");
    expect(nowTitle(screen.el)).toBe("Send invoice");

    button(screen.el, "Do now").click();
    await vi.waitFor(() => expect(nowTitle(screen.el)).toBe("Tidy desk"));
    button(screen.el, "Later today").click();
    await vi.waitFor(() => expect(nowTitle(screen.el)).toBe("Send invoice"));
    expect(undoLine(screen.el)?.textContent).toContain("Moved “Tidy desk” to later today");
    screen.dispose!();
    store.stop();

    ({ screen, store } = await mount(options, "timeline", storage, server));
    expect(undoLine(screen.el)?.textContent).toContain("Tidy desk");
    button(undoLine(screen.el)!, "Undo").click();
    await vi.waitFor(() => expect(undoLine(screen.el)).toBeNull());
    screen.dispose!();
    store.stop();

    ({ screen, store } = await mount(options, "timeline", storage, server));
    expect(undoLine(screen.el)).toBeNull();
    expect([...screen.el.querySelectorAll(".tl-gap .tl-pick span")].map((s) => s.textContent)).toEqual(["Tidy desk"]);
    screen.dispose!();
    store.stop();
  });

  it("lists tasks that fit no free time and puts one on the timeline from its menu", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 3, 10, 0));
    const { server, screen } = await mount({
      preferences: { work_start: "09:00", work_end: "11:00" },
      tasks: ["a", "b", "c", "d"].map((id) => ({ id, title: `Task ${id}`, status: "planned", duration_minutes: 30, tags: [] }))
    }, "timeline");

    // "a" is Now until 10:30, "b" fits the half hour after it; the rest have no room.
    expect([...screen.el.querySelectorAll(".tl-left .tl-pick span")].map((s) => s.textContent)).toEqual(["Task c", "Task d"]);
    screen.el.querySelector<HTMLElement>(".tl-left-row")!.querySelector<HTMLButtonElement>(".tl-add")!.click();
    await vi.waitFor(() => expect(document.querySelector(".tl-slot")).not.toBeNull());
    document.querySelector<HTMLButtonElement>(".tl-slot")!.click();
    await vi.waitFor(() => expect(server.state.tasks.find((t: { id: string }) => t.id === "c").scheduled_at).toBe(new Date(2026, 10, 3, 10, 30).toISOString()));
    screen.dispose!();
  });

  it("pages to yesterday with its note, and writes there", async () => {
    const { server, screen } = await mount({
      preferences: { timezone: "UTC" },
      tasks: [{ id: "t1", title: "Groceries", status: "done", scheduled_at: "2026-11-02T09:00:00Z", completed_at: "2026-11-02T09:30:00Z", tags: [] }],
      pages: [{ id: "y", title: "2026-11-02", body: "## Journal\n\n**21:00** quiet evening\n", updated_at: "2026-11-02T21:00:00Z" }]
    }, "timeline");

    button(screen.el, "Previous day").click();
    await vi.waitFor(() => expect(screen.el.querySelector(".tray-entry")?.textContent).toContain("quiet evening"));
    expect(screen.el.querySelector(".page > header h1, header h1")?.textContent).toBe("Yesterday");
    expect(screen.el.querySelector(".tl-row.done")?.textContent).toContain("Groceries");

    const box = screen.el.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
    box.value = "forgot the charger";
    box.dispatchEvent(new InputEvent("input", { bubbles: true }));
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(server.state.pages.find((p: { id: string }) => p.id === "y").body).toMatch(/quiet evening\n\n\*\*\d\d:\d\d\*\* forgot the charger/));

    button(screen.el, "Back to today").click();
    await vi.waitFor(() => expect(screen.el.querySelector("header h1")?.textContent).toBe("Today"));
    screen.dispose!();
  });

  it("makes the note for a later day when something is first written to it", async () => {
    const { server, screen } = await mount({ preferences: { timezone: "UTC" } }, "timeline");
    button(screen.el, "Next day").click();
    await vi.waitFor(() => expect(screen.el.querySelector("header h1")?.textContent).toBe("Tomorrow"));
    expect(server.state.pages.some((p: { title: string }) => p.title === "2026-11-04")).toBe(false);

    const box = screen.el.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
    box.value = "dentist at 9";
    box.dispatchEvent(new InputEvent("input", { bubbles: true }));
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(server.state.pages.find((p: { title: string }) => p.title === "2026-11-04")?.body).toMatch(/\*\*\d\d:\d\d\*\* dentist at 9/));
    await vi.waitFor(() => expect(screen.el.querySelector(".tray-entry")?.textContent).toContain("dentist at 9"));
    screen.dispose!();
  });

  it("switches between the timeline and the cards from the More menu and keeps the choice on this device", async () => {
    const { screen } = await mount({ tasks }, "timeline");
    const pick = async (item: string) => {
      const trigger = screen.el.querySelector<HTMLElement>(".overflow-more")!;
      trigger.focus();
      fireEvent.keyDown(trigger, { key: "Enter" });
      await wait();
      const entry = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === item)!;
      entry.focus();
      fireEvent.keyDown(entry, { key: "Enter" });
      await wait(450);
    };
    expect(screen.el.querySelector(".today-timeline")).not.toBeNull();
    await pick("Show as cards");
    await vi.waitFor(() => expect(titles(screen.el).length).toBeGreaterThan(0));
    expect(localStorage.getItem("today:view")).toBe("cards");
    await pick("Show as timeline");
    await vi.waitFor(() => expect(screen.el.querySelector(".today-timeline")).not.toBeNull());
    expect(localStorage.getItem("today:view")).toBe("timeline");
    screen.dispose!();
  });

  it("shows a task due tomorrow on tomorrow, not today", async () => {
    const { screen } = await mount({
      preferences: { timezone: "UTC" },
      tasks: [
        { id: "a", title: "Pots and pans", status: "inbox", due_on: "2026-11-04", tags: [] },
        { id: "b", title: "Water plants", status: "inbox", tags: [] }
      ]
    }, "timeline");
    const timeline = () => screen.el.querySelector(".tl-main")!.textContent;
    expect(timeline()).toContain("Water plants");
    expect(timeline()).not.toContain("Pots and pans");

    button(screen.el, "Next day").click();
    await vi.waitFor(() => expect(timeline()).toContain("Pots and pans"));
    expect(timeline()).not.toContain("Water plants");
    screen.dispose!();
  });

  it("stamps a message left out of the note with its time and answers under it", async () => {
    localStorage.setItem("today:view", "timeline");
    const server = fakeServer({ preferences: { timezone: "UTC" } });
    const ai = fakeAi(server, [], { blocks: [{ type: "not_journal" }, { type: "text", text: "Both are on tomorrow's list." }] });
    server.me.user.ai_enabled = true;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    await store.refresh();
    const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn(), open: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    await wait();

    const box = screen.el.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
    box.value = "plan tomorrow: pots and pans";
    box.dispatchEvent(new InputEvent("input", { bubbles: true }));
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    const entry = () => [...screen.el.querySelectorAll(".tray-entry")].find((e) => e.textContent?.includes("pots and pans"));
    await vi.waitFor(() => expect(entry()?.querySelector(".tray-reply")?.textContent).toContain("Both are on tomorrow's list."));
    expect(store.captureChat.messages[0].written).toBeNull();
    expect(entry()!.querySelector("time")!.textContent).toMatch(/^\d\d:\d\d$/);
    screen.dispose!();
    store.stop();
  });
});

describe("today tray task preview", () => {
  const preview = (root: ParentNode) => root.querySelector<HTMLElement>(".tray-preview")!;
  const parses = (server: ReturnType<typeof fakeServer>) => server.state.requests.filter((r: { path: string }) => r.path === "/parse");
  function type(root: ParentNode, value: string, caret = value.length) {
    const box = root.querySelector<HTMLTextAreaElement>(".today-tray textarea")!;
    box.value = value;
    box.setSelectionRange(caret, caret);
    box.dispatchEvent(new InputEvent("input", { bubbles: true }));
  }

  it.each([
    ["- [ ] call mum tomorrow 3pm #family", "Task · call mum · tomorrow 15:00 · #family", "call mum tomorrow 3pm #family"],
    ["[ ] buy milk !high", "Task · buy milk · High priority", "buy milk !high"],
    ["-[] water plants @ the shed", "Task · water plants · @ the shed", "water plants @ the shed"],
    ["went for a run\n- [ ] book physio tomorrow", "Task · book physio · tomorrow", "book physio tomorrow"]
  ])("shows what the quick parser read from %j", async (typed, shown, sent) => {
    const { server, store, screen } = await mount({ preferences: { timezone: "UTC" } }, "timeline");
    type(screen.el, typed);
    await vi.waitFor(() => expect(preview(screen.el).hidden).toBe(false));
    expect(preview(screen.el).textContent).toBe(shown);
    expect(parses(server).map((r: { body: { text: string } }) => r.body.text)).toEqual([sent]);
    screen.dispose!();
    store.stop();
  });

  it.each([
    ["a plain line", "call mum tomorrow 3pm"],
    ["the caret on a plain line under a task line", "- [ ] call mum\nhad a nap"]
  ])("shows nothing and parses nothing for %s", async (_name, typed) => {
    const { server, store, screen } = await mount({ preferences: { timezone: "UTC" } }, "timeline");
    type(screen.el, typed);
    await wait(250);
    expect(preview(screen.el).hidden).toBe(true);
    expect(parses(server)).toEqual([]);
    screen.dispose!();
    store.stop();
  });

  it("keeps the newest reading when an older answer arrives late, and clears on send", async () => {
    const server = fakeServer({ preferences: { timezone: "UTC" } });
    const fetch = server.fetch;
    let releaseFirst = () => {};
    const held = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let first = true;
    server.fetch = async (url: string, init?: RequestInit) => {
      const late = String(url).endsWith("/parse") && first;
      if (String(url).endsWith("/parse")) first = false;
      const response = await fetch(url, init);
      if (late) await held;
      return response;
    };
    const { store, screen } = await mount(undefined, "timeline", undefined, server);
    type(screen.el, "- [ ] call mum #family");
    await vi.waitFor(() => expect(parses(server)).toHaveLength(1));
    type(screen.el, "- [ ] call dad #home");
    await vi.waitFor(() => expect(preview(screen.el).textContent).toBe("Task · call dad · #home"));
    releaseFirst();
    await wait(50);
    expect(preview(screen.el).textContent).toBe("Task · call dad · #home");

    screen.el.querySelector<HTMLTextAreaElement>(".today-tray textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await wait();
    expect(preview(screen.el).hidden).toBe(true);
    screen.dispose!();
    store.stop();
  });

  it("sends no draft to be parsed while the workspace's notes are encrypted", async () => {
    const server = fakeServer({ preferences: { timezone: "UTC" } });
    const { store, screen } = await mount(undefined, "timeline", undefined, server);
    await encryptPages(server, store, "sealed\n");
    type(screen.el, "- [ ] call mum tomorrow 3pm");
    await wait(250);
    expect(preview(screen.el).hidden).toBe(true);
    expect(parses(server)).toEqual([]);
    screen.dispose!();
    store.stop();
  });
});
