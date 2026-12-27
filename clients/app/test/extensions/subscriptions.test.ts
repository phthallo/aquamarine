// @vitest-environment jsdom
// The community Subscriptions extension, run by the real host against the
// fake server: what it puts on the calendar and in tasks, and the totals it
// shows.
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { Store } from "../../src/store";
import { fakeServer, memoryStorage } from "../fake_server.js";
import { ExtensionHost } from "../../src/extensions/host";
import { inlineSandbox } from "../../src/extensions/sandbox";
import { linkPill } from "../../src/links";
import type { CalendarEvent, Task } from "../../src/types";

vi.mock("../../src/platform.js", () => ({ openExternal: vi.fn(), localFs: () => null, inTauri: () => false, clientKind: () => "web" }));

const COMMUNITY = resolve(fileURLToPath(import.meta.url), "../../../../../community");
const settle = () => new Promise((r) => setTimeout(r, 0));

function communityFetch(url: string) {
  const path = new URL(url).pathname.replace(/^\/extensions\//, "");
  try {
    return Promise.resolve(new Response(readFileSync(resolve(COMMUNITY, path), "utf8"), { status: 200 }));
  } catch {
    return Promise.resolve(new Response("not here", { status: 404 }));
  }
}

async function subscriptions(preferences: Record<string, unknown> = {}) {
  const server = fakeServer({ preferences });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
  await host.load();
  await host.install((await host.index()).find((e) => e.id === "subscriptions")!);
  await host.enable("subscriptions");
  await settle();
  await settle();
  const records = () => server.state.records.filter((r: any) => r.extension_id === "subscriptions");
  return {
    server,
    store,
    host,
    records,
    data: (id: string) => records().find((r: any) => r.id === id)!.data,
    events: () => server.state.events as CalendarEvent[],
    // The fake server starts with a task of its own.
    openTasks: () => (server.state.tasks as Task[]).filter((t) => t.status !== "done" && t.title.startsWith("Cancel or keep")),
    // As an MCP client's `subscriptions_add` would store it.
    add: (data: Record<string, unknown>) => {
      const id = crypto.randomUUID();
      server.state.records.push({ id, extension_id: "subscriptions", collection: "subscriptions", data, tags: [] });
      return id;
    },
    list: () => host.renderView("subscriptions", "subscriptions", ""),
    view: (path: string) => host.renderView("subscriptions", "subscriptions", path),
    outcome: (name: string, data: Record<string, unknown>, path = "") => host.viewAction("subscriptions", "subscriptions", name, data, path),
    act: async (name: string, data: Record<string, unknown>, path = "") => (await host.viewAction("subscriptions", "subscriptions", name, data, path)).path
  };
}

const today = (day: string) => vi.setSystemTime(new Date(`${day}T09:00:00`));

afterEach(() => {
  vi.useRealTimers();
});

describe("subscriptions extension", () => {
  it("keeps one renewal event and one reminder task per subscription", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2026-03-10");
    const s = await subscriptions();
    const id = await s.act("save", { sub_name: "Netflix", amount: "15.99", currency: "USD", cycle: "quarterly", next_renewal: "2026-03-20", remind_days: "3", active: "1" }, "new");

    // The renewals follow the save, while the record's page is already open.
    await vi.waitFor(() => expect(s.data(id)).toMatchObject({ name: "Netflix", amount: 15.99, currency: "USD", cycle: "quarterly", next_renewal: "2026-03-20", reminder_for: "2026-03-20" }));
    expect(s.events()).toEqual([expect.objectContaining({ record_id: id, extension_id: "subscriptions", all_day: true, recurrence: "FREQ=MONTHLY;INTERVAL=3", title: expect.stringMatching(/^Netflix renews · .*15\.99/) })]);
    expect(s.openTasks()).toEqual([expect.objectContaining({
      id: s.data(id).reminder_task_id, title: "Cancel or keep Netflix?", due_on: "2026-03-17",
      notes: expect.stringMatching(/^Renews Fri 20 Mar 2026 for .*15\.99\.$/), record_refs: [`subscriptions/${id}`]
    })]);

    // Rendering again finds everything in place and changes nothing.
    const before = JSON.stringify([s.records(), s.events(), s.server.state.tasks]);
    await s.list();
    expect(JSON.stringify([s.records(), s.events(), s.server.state.tasks])).toBe(before);
  });

  it("names a subscription where a task links it, and no trigger typed in a note picks one", async () => {
    const s = await subscriptions();
    const id = s.add({ name: "Netflix", amount: 16.99, currency: "AUD", cycle: "monthly", next_renewal: "2030-01-20" });
    expect(await linkPill(s.store, `subscriptions/${id}`)).toEqual({ text: "Netflix", icon: "star" });
    expect(s.host.references().map((r) => r.extensionId)).not.toContain("subscriptions");

    // The saved copy loads again when the app starts.
    const relaunched = new ExtensionHost(s.store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await relaunched.load();
    expect([relaunched.states().map((e) => [e.id, e.error]), relaunched.folderErrors()]).toEqual([[["subscriptions", null]], []]);
  });

  it("says once that renewals can't reach the calendar, through redraws of the page that shows it, until the person leaves it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2026-03-10");
    const s = await subscriptions();
    const id = s.add({ name: "Netflix", amount: 15, currency: "USD", cycle: "monthly", next_renewal: "2026-03-20" });
    // An own property, so the copy of the API made for each extension has it.
    Object.assign(s.store.api, { createEvent: async () => { throw new Error("the calendar is full"); } });
    const warned = async (path: string) => (await s.view(path)).includes("go on your calendar");

    expect([await warned(""), await warned("")]).toEqual([true, true]);
    expect([await warned(id), await warned("")]).toEqual([false, false]);
  });

  it("keeps one event each past the 200 events a calendar list returns", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2026-03-10");
    const s = await subscriptions();
    for (let i = 0; i < 205; i++) s.add({ name: `Service ${i}`, amount: 1, currency: "USD", cycle: "monthly", next_renewal: "2026-03-20", remind_days: 0 });
    await s.list();
    await s.list();
    const perRecord = new Map<string, number>();
    for (const e of s.events()) perRecord.set(e.record_id!, (perRecord.get(e.record_id!) ?? 0) + 1);
    expect(perRecord.size).toBe(205);
    expect([...perRecord.values()].every((n) => n === 1)).toBe(true);
  });

  it.each([
    ["a month after the 31st, on the last day of February", "monthly", "2026-01-31", "2026-02-10", "2026-02-28"],
    ["a missed weekly renewal", "weekly", "2026-01-05", "2026-01-20", "2026-01-26"],
    ["every 2 weeks", { every: 2, unit: "week" }, "2026-01-05", "2026-01-20", "2026-02-02"],
    ["a quarter, months later", "quarterly", "2025-11-30", "2026-06-01", "2026-08-30"],
    ["a year from a leap day", "yearly", "2024-02-29", "2025-03-01", "2026-02-28"],
    ["a renewal still ahead", "yearly", "2027-01-15", "2026-12-11", "2027-01-15"]
  ])("moves next_renewal on after %s", async (_label, cycle, next, day, expected) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today(day);
    const s = await subscriptions();
    const id = s.add({ name: "Rent", amount: 100, currency: "USD", cycle, next_renewal: next, remind_days: 0 });
    await s.list();
    expect(s.data(id).next_renewal).toBe(expected);
    expect(s.openTasks()).toEqual([]);
  });

  it("counts renewals from the first date, so a renewal on the 31st comes back after a short month", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2026-02-10");
    const s = await subscriptions();
    const id = s.add({ name: "Gym", amount: 40, currency: "USD", cycle: "monthly", next_renewal: "2026-01-31" });
    await s.list();
    expect(s.data(id)).toMatchObject({ next_renewal: "2026-02-28", anchor: "2026-01-31" });
    const first = s.openTasks();
    expect(first).toEqual([expect.objectContaining({ due_on: "2026-02-25" })]);

    // The reminder for February was never answered: it moves to March.
    today("2026-03-01");
    await s.list();
    expect(s.data(id).next_renewal).toBe("2026-03-31");
    expect(s.openTasks()).toEqual([expect.objectContaining({ id: first[0].id, due_on: "2026-03-28" })]);
    expect(s.events()).toHaveLength(1);
  });

  it("puts the renewal at midnight in the workspace's zone, so devices in other zones plan the same event", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2026-03-10");
    // UTC+14: no device running the tests is in it.
    const s = await subscriptions({ timezone: "Pacific/Kiritimati" });
    const id = s.add({ name: "Rent", amount: 100, currency: "USD", cycle: "monthly", next_renewal: "2026-03-20", remind_days: 0 });
    await s.list();
    expect(s.events()).toEqual([expect.objectContaining({ record_id: id })]);
    const [event] = s.events();
    expect([Date.parse(event.starts_at), Date.parse(event.ends_at)]).toEqual([Date.parse("2026-03-19T10:00:00Z"), Date.parse("2026-03-20T10:00:00Z")]);
  });

  it("keeps a reminder the person retitled when its due date moves", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2026-02-10");
    const s = await subscriptions();
    const id = s.add({ name: "Gym", amount: 40, currency: "USD", cycle: "monthly", next_renewal: "2026-01-31" });
    await s.list();
    const task = s.data(id).reminder_task_id;
    await s.server.fetch(`https://s/api/v1/tasks/${task}`, { method: "PATCH", body: JSON.stringify({ title: "Call the gym" }) });
    await s.store.refresh();

    today("2026-03-01");
    await s.list();
    expect(s.openTasks()).toEqual([]);
    expect((s.server.state.tasks as Task[]).find((t) => t.id === task)).toMatchObject({ title: "Call the gym", due_on: "2026-03-28" });
  });

  it("keeps the day a person moved the reminder to until the reminder setting or the renewal changes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2026-05-01");
    const s = await subscriptions();
    const id = s.add({ name: "Hulu", amount: 8, currency: "USD", cycle: "monthly", next_renewal: "2026-05-20" });
    await s.list();
    const task = s.data(id).reminder_task_id;
    const due = () => (s.server.state.tasks as Task[]).find((t) => t.id === task)?.due_on;
    const move = async (day: string) => {
      await s.server.fetch(`https://s/api/v1/tasks/${task}`, { method: "PATCH", body: JSON.stringify({ due_on: day }) });
      await s.store.refresh();
      await s.list();
    };
    expect(due()).toBe("2026-05-17");
    await move("2026-05-10");
    expect(due()).toBe("2026-05-10");

    s.data(id).remind_days = 5;
    await s.list();
    expect(due()).toBe("2026-05-15");

    await move("2026-05-12");
    today("2026-05-21");
    await s.list();
    expect(due()).toBe("2026-06-15");
  });

  it("keeps the reminder's price and renewal date current, without its due date or what a person wrote", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2026-05-01");
    const s = await subscriptions();
    const id = s.add({ name: "Hulu", amount: 8, currency: "USD", cycle: "monthly", next_renewal: "2026-05-20" });
    await s.list();
    const write = async (attrs: Partial<Task>) => {
      await s.server.fetch(`https://s/api/v1/tasks/${s.data(id).reminder_task_id}`, { method: "PATCH", body: JSON.stringify(attrs) });
      await s.store.refresh();
    };
    const change = async (data: object) => { Object.assign(s.data(id), data); await s.list(); };
    const task = () => { const [{ notes, due_on }] = s.openTasks(); return [notes, due_on]; };
    expect(task()).toEqual(["Renews Wed 20 May 2026 for $8.00.", "2026-05-17"]);

    await write({ due_on: "2026-05-10", notes: "Renews Wed 20 May 2026 for $8.00. Ask Ana first." });
    await change({ amount: 12 });
    expect(task()).toEqual(["Renews Wed 20 May 2026 for $12.00. Ask Ana first.", "2026-05-10"]);
    // The renewal moves, but the day planned for the task doesn't.
    await write({ due_on: "2026-05-17" });
    await change({ next_renewal: "2026-05-22", remind_days: 5 });
    expect(task()).toEqual(["Renews Fri 22 May 2026 for $12.00. Ask Ana first.", "2026-05-17"]);

    await write({ notes: "Renews for less with the student plan." });
    await change({ amount: 15, remind_days: 7 });
    expect(task()).toEqual(["Renews for less with the student plan.", "2026-05-15"]);

    const now = "Renews Fri 22 May 2026 for $15.00.";
    for (const [notes, kept] of [
      ["Renews Wed 20 May 2026 for $8.00, ask Ana first.", "Renews Wed 20 May 2026 for $8.00, ask Ana first."],
      ["Ask Ana.\nRenews Wed 20 May 2026 for $8.00.\nShe pays.", `Ask Ana.\n${now}\nShe pays.`],
      ["Renews 2026-05-20 for CHF\u00a01,234.50.", now],
      ["Renews 2026-05-20 for 1.234,56\u00a0€.", now]
    ]) {
      await write({ notes });
      await s.list();
      expect(task()[0]).toBe(kept);
    }
  });

  it("writes a reminder with a real date when the saved renewal is not one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2026-12-31");
    const s = await subscriptions();
    s.add({ name: "Hulu", amount: 8, currency: "USD", cycle: "yearly", next_renewal: "2027-13-01" });
    await s.list();
    expect(s.openTasks()).toEqual([expect.objectContaining({ notes: "Renews Sat 1 Jan 2028 for $8.00." })]);
  });

  it("leaves an unanswered reminder on its day instead of moving it to today each day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2026-05-18");
    const s = await subscriptions();
    // Added after its reminder day, so the task starts today.
    s.add({ name: "Hulu", amount: 8, currency: "USD", cycle: "monthly", next_renewal: "2026-05-20" });
    await s.list();
    expect(s.openTasks()).toEqual([expect.objectContaining({ due_on: "2026-05-18" })]);
    today("2026-05-19");
    await s.list();
    expect(s.openTasks()).toEqual([expect.objectContaining({ due_on: "2026-05-18" })]);
  });

  it("keeps a moved reminder on a subscription saved before the app stored its planned day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2026-05-01");
    const s = await subscriptions();
    const id = s.add({ name: "Hulu", amount: 8, currency: "USD", cycle: "monthly", next_renewal: "2026-05-20" });
    await s.list();
    delete s.data(id).reminder_due;
    await s.server.fetch(`https://s/api/v1/tasks/${s.data(id).reminder_task_id}`, { method: "PATCH", body: JSON.stringify({ due_on: "2026-05-10" }) });
    await s.store.refresh();
    await s.list();
    expect(s.openTasks()).toEqual([expect.objectContaining({ due_on: "2026-05-10" })]);
  });

  it("asks once per renewal: a done reminder stays done until the next one", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2026-05-01");
    const s = await subscriptions();
    const id = s.add({ name: "Spotify", amount: 11.99, currency: "USD", cycle: "monthly", next_renewal: "2026-05-15" });
    await s.list();
    const first = s.data(id).reminder_task_id;
    await s.server.fetch(`https://s/api/v1/tasks/${first}/complete`, { method: "POST" });
    await s.store.refresh();
    await s.list();
    expect(s.openTasks()).toEqual([]);

    today("2026-05-16");
    await s.list();
    expect(s.openTasks()).toEqual([expect.objectContaining({ title: "Cancel or keep Spotify?", due_on: "2026-06-12" })]);
    expect(s.data(id).reminder_task_id).not.toBe(first);
  });

  it("moves a reminder reopened after the reminder setting changed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2026-05-01");
    const s = await subscriptions();
    const id = s.add({ name: "Hulu", amount: 8, currency: "USD", cycle: "monthly", next_renewal: "2026-05-20" });
    await s.list();
    const task = s.data(id).reminder_task_id;
    const mark = async (action: "complete" | "reopen") => {
      await s.server.fetch(`https://s/api/v1/tasks/${task}/${action}`, { method: "POST" });
      await s.store.refresh();
      await s.list();
    };
    await mark("complete");
    s.data(id).remind_days = 7;
    await s.list();
    expect(s.openTasks()).toEqual([]);
    await mark("reopen");
    expect(s.openTasks()).toEqual([expect.objectContaining({ id: task, due_on: "2026-05-13" })]);
  });

  it("starts the first subscription in the currency of the workspace's time zone, not the device's locale", async () => {
    const s = await subscriptions({ timezone: "Asia/Tokyo" });
    const page = document.createElement("div");
    page.innerHTML = await s.view("new");
    expect(page.querySelector<HTMLSelectElement>("select[name=currency]")!.value).toBe("JPY");
  });

  it("repairs a currency the old text box cut to three letters, and marks one it can't tell until it is changed", async () => {
    const s = await subscriptions({ timezone: "Australia/Sydney" });
    const dol = s.add({ name: "Spotify", amount: 19.99, currency: "DOL", cycle: "monthly", next_renewal: "2030-01-20", remind_days: 0 });
    const yen = s.add({ name: "Nikkei", amount: 4277, currency: "YEN", cycle: "monthly", next_renewal: "2030-01-20", remind_days: 0 });
    const kro = s.add({ name: "Svenska Dagbladet", amount: 99, currency: "KRO", cycle: "monthly", next_renewal: "2030-01-20", remind_days: 0 });
    const list = new DOMParser().parseFromString(await s.list(), "text/html");
    expect([s.data(dol).currency, s.data(yen).currency, s.data(kro).currency]).toEqual(["AUD", "JPY", "KRO"]);
    const flagged = [...list.querySelectorAll(".ext-rows li")].filter((li) => li.textContent!.includes("Unknown currency")).map((li) => li.querySelector("strong")!.textContent);
    expect(flagged).toEqual(["Svenska Dagbladet"]);
    // KRO stays out of the totals, which say how many they leave out and link to them.
    const totals = [...list.querySelectorAll(".ext-figures p")].map((p) => p.textContent);
    expect(totals.some((t) => t!.includes("KRO"))).toBe(false);
    const uncounted = list.querySelector<HTMLElement>(".ext-figures [data-go]")!;
    expect([uncounted.textContent, uncounted.dataset.go]).toEqual(["1 not counted: unknown currency", "unknown"]);
    const only = new DOMParser().parseFromString(await s.view("unknown"), "text/html");
    expect([...only.querySelectorAll(".ext-item-text strong")].map((b) => b.textContent)).toEqual(["Svenska Dagbladet"]);

    const edit = new DOMParser().parseFromString(await s.view(`${kro}/edit`), "text/html");
    const select = edit.querySelector<HTMLSelectElement>("select[name=currency]")!;
    expect(select.selectedOptions[0].textContent).toBe("KRO (not a currency)");
    const form = { sub_name: "Svenska Dagbladet", amount: "99", cycle: "monthly", next_renewal: "2030-01-20", remind_days: "0", active: "1" };
    expect(await s.act("save", { ...form, currency: "KRO" }, `${kro}/edit`)).toBe(`${kro}/edit`);
    const refused = new DOMParser().parseFromString(await s.view(`${kro}/edit`), "text/html");
    expect(refused.querySelector("select[name=currency]")!.closest("label")!.querySelector(".ext-field-error")!.textContent).toBe("Choose a currency from the list.");
    await s.act("save", { ...form, currency: "SEK" }, `${kro}/edit`);
    expect(s.data(kro).currency).toBe("SEK");
    expect(new DOMParser().parseFromString(await s.list(), "text/html").querySelector(".ext-figures [data-go]")).toBeNull();
  });

  it("shares with people only: the form offers no other record, and says so when one is chosen", async () => {
    const s = await subscriptions();
    const typed = { sub_name: "Cloud disk", amount: "10", currency: "EUR", cycle: "monthly", next_renewal: "2027-04-01", active: "1", shared_with: ["people/p1", "aquamarine/note-x"] };
    await s.act("save", typed, "new");
    expect(s.records()).toEqual([]);
    const form = document.createElement("div");
    form.innerHTML = await s.view("new");
    const box = form.querySelector<HTMLInputElement>("[name=shared_with]")!;
    expect([box.value, box.dataset.kinds]).toEqual(["people/p1,aquamarine/note-x", "people/people"]);
    expect(box.closest(".ext-field")!.querySelector("[role=alert]")!.textContent).toBe("Only people can be chosen here.");
    await s.act("save", { ...typed, shared_with: ["people/p1"] }, "new");
    expect(s.records()[0].data.shared_with).toEqual(["people/p1"]);
  });

  it("groups active subscriptions by when they renew, or by category once switched, with paused ones last", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2026-03-10");
    const s = await subscriptions();
    for (const [name, next_renewal, category] of [
      ["Newspaper", "2027-01-05", "News"], ["Phone", "2026-05-01", null], ["Cloud", "2026-04-02", null], ["Music", "2026-03-25", "Streaming"],
      ["Video", "2026-03-12", "Streaming"], ["Gym", "2026-03-16", null]
    ] as const) s.add({ name, amount: 5, currency: "USD", cycle: "yearly", next_renewal, remind_days: 0, ...(category ? { category } : {}) });
    s.add({ name: "Old gym", amount: 5, currency: "USD", cycle: "monthly", next_renewal: "2026-03-11", remind_days: 0, active: false });
    const groups = async () => {
      const page = new DOMParser().parseFromString(await s.list(), "text/html");
      return [...page.querySelectorAll("section")].map((sec) => `${sec.querySelector("h2")!.textContent}: ${[...sec.querySelectorAll(".ext-item-text strong")].map((b) => b.textContent).join(", ")}`);
    };

    expect(await groups()).toEqual(["Next 7 days: Video, Gym", "Later in March: Music", "April: Cloud", "Later: Phone, Newspaper", "Paused: Old gym"]);
    await s.act("group", { value: "category" });
    expect(await groups()).toEqual(["News: Newspaper", "Streaming: Music, Video", "Other: Cloud, Gym, Phone", "Paused: Old gym"]);
  });

  it("shows only the matching rows in a search, with no groups or totals, and says which are paused", async () => {
    const s = await subscriptions();
    s.add({ name: "Netflix", amount: 16.99, currency: "USD", cycle: "monthly", next_renewal: "2030-01-20", category: "Streaming" });
    s.add({ name: "Mubi", amount: 9, currency: "USD", cycle: "monthly", next_renewal: "2030-01-10", notes: "Better than most streaming", active: false });
    s.add({ name: "Rent", amount: 900, currency: "USD", cycle: "monthly", next_renewal: "2030-01-01" });
    const page = async () => new DOMParser().parseFromString(await s.list(), "text/html");
    expect((await page()).querySelector("header + .ext-toolbar input")!.getAttribute("aria-label")).toBe("Search subscriptions");

    await s.act("list:subscriptions:search", { query: "stream", op: "search" });
    const found = await page();
    const rows = [...found.querySelectorAll(".ext-item-text")].map((t) => [t.querySelector("strong")!.textContent, t.querySelector(".muted")!.textContent!.startsWith("Paused")]);
    expect(rows).toEqual([["Mubi", true], ["Netflix", false]]);
    // A button here would take its own row on a phone and move the list.
    expect(found.querySelector(".ext-summary, h2, .ext-toolbar button")).toBeNull();

    await s.act("list:subscriptions:clear", {});
    expect((await page()).querySelector(".ext-summary")).not.toBeNull();
  });

  it("marks a paused subscription by its name with Resume beside Edit, and keeps a reminder saved outside the menu", async () => {
    const s = await subscriptions();
    const id = s.add({ name: "Netflix", amount: 15.99, currency: "USD", cycle: "monthly", next_renewal: "2030-03-20", remind_days: 5, active: false });
    const page = new DOMParser().parseFromString(await s.view(id), "text/html");
    expect(page.querySelector("h1")!.textContent).toBe("Netflix Paused");
    expect([...page.querySelectorAll(".ext-overflow > button:not([data-collapse=always])")].map((b) => b.textContent)).toEqual(["Edit", "Resume"]);
    expect(page.querySelector(".ext-facts-list")!.textContent).not.toContain("Paused");

    const edit = new DOMParser().parseFromString(await s.view(`${id}/edit`), "text/html");
    const remind = edit.querySelector<HTMLSelectElement>("select[name=remind_days]")!;
    expect([...remind.options].map((o) => o.textContent)).toEqual(["Off", "1 day before", "3 days before", "5 days before", "7 days before", "14 days before"]);
    expect(remind.value).toBe("5");
  });

  it("adds up active subscriptions a month and a year per currency, leaving out inactive ones, and lists each as a row", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2026-03-01");
    const s = await subscriptions();
    for (const [name, amount, currency, cycle, active] of [
      ["Netflix", 10, "USD", "monthly"], ["Lunch box", 12, "USD", "weekly"], ["Domain", 120, "USD", "yearly"],
      ["Backup", 30, "USD", "quarterly"], ["Old gym", 100, "USD", "monthly", false], ["Zeitung", 5, "EUR", "monthly"]
    ] as const) s.add({ name, amount, currency, cycle, next_renewal: "2026-04-01", remind_days: 0, ...(active === false ? { active } : {}) });

    const page = document.createElement("div");
    page.innerHTML = await s.list();
    const totals = [...page.querySelectorAll(".ext-figures p")].map((p) => p.textContent);
    // 10 + 12 × 52 / 12 + 120 / 12 + 30 / 3 = 82 a month, the one large figure.
    expect(page.querySelector(".ext-figure")!.textContent).toMatch(/^\D*82\.00$/);
    expect(totals[0]).toMatch(/82\.00 a month, about \D*984 a year$/);
    expect(totals[1]).toMatch(/^and \D*5\.00 a month, about \D*60 a year$/);
    expect([...page.querySelectorAll("h2")].map((h) => h.textContent)).toEqual(["April", "Paused"]);
    // Rows are markup, not escaped text, each with what one renewal costs at the right.
    expect([...page.querySelectorAll(".ext-rows button.ext-item .ext-item-text strong")].map((b) => b.textContent))
      .toEqual(["Backup", "Domain", "Lunch box", "Netflix", "Zeitung", "Old gym"]);
    expect([...page.querySelectorAll(".ext-rows .ext-aside strong")].map((b) => b.textContent!.replace(/[^\d.]/g, "")))
      .toEqual(["30.00", "120.00", "12.00", "10.00", "5.00", "100.00"]);
    expect(page.textContent).not.toContain("<");
    expect(s.events().map((e) => e.title).some((t) => t.startsWith("Old gym"))).toBe(false);
  });

  it("takes a paused subscription off the calendar and its tasks, and puts it back", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2026-03-10");
    const s = await subscriptions();
    const id = s.add({ name: "Netflix", amount: 15.99, currency: "USD", cycle: "monthly", next_renewal: "2026-03-20" });
    await s.list();
    const task = s.data(id).reminder_task_id;

    await s.act("active", { value: id });
    expect([s.events(), s.openTasks()]).toEqual([[], []]);
    expect((s.server.state.tasks as Task[]).some((t) => t.id === task)).toBe(false);

    await s.act("active", { value: id });
    expect(s.events()).toHaveLength(1);
    expect(s.openTasks()).toEqual([expect.objectContaining({ title: "Cancel or keep Netflix?", due_on: "2026-03-17" })]);
  });

  it("gives each list row a menu whose Pause and Delete act on that row's subscription", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2026-03-10");
    const s = await subscriptions();
    s.add({ name: "Netflix", amount: 15.99, currency: "USD", cycle: "monthly", next_renewal: "2026-03-20" });
    const spotify = s.add({ name: "Spotify", amount: 12.99, currency: "USD", cycle: "monthly", next_renewal: "2026-03-25" });
    const el = document.createElement("div");
    el.innerHTML = await s.list();
    const row = el.querySelector(`li[data-record="subscriptions/${spotify}"]`)!;
    const items = [...row.querySelectorAll(".ext-row-menu .ext-more-items > button")].map((b) => [b.textContent, b.getAttribute("data-action"), b.getAttribute("data-value")]);
    expect(items).toEqual([["Edit", null, null], ["Pause", "active", spotify], ["Delete subscription", "delete", spotify]]);

    await s.outcome("delete", { value: spotify });
    expect(s.records().map((r: any) => r.data.name)).toEqual(["Netflix"]);
  });

  it("deletes a subscription with its renewals, and Undo brings all of it back", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2026-03-10");
    const s = await subscriptions();
    const id = s.add({ name: "Netflix", amount: 15.99, currency: "USD", cycle: "monthly", next_renewal: "2026-03-20" });
    await s.list();
    const task = s.data(id).reminder_task_id;

    const done = await s.outcome("delete", { value: id }, id);
    expect(done.toast).toMatchObject({ text: "Deleted Netflix", undo: { label: "Undo" } });
    expect([s.records(), s.events(), s.openTasks()]).toEqual([[], [], []]);
    expect((s.server.state.tasks as Task[]).some((t) => t.id === task)).toBe(false);

    await s.act(done.toast!.undo!.action, { value: done.toast!.undo!.value });
    expect(s.data(id)).toMatchObject({ name: "Netflix" });
    expect(s.events()).toEqual([expect.objectContaining({ record_id: id })]);
    expect(s.openTasks()).toEqual([expect.objectContaining({ id: s.data(id).reminder_task_id, title: "Cancel or keep Netflix?", due_on: "2026-03-17" })]);
  });
});
