// @vitest-environment jsdom
// The community People extension's list, run by the real host against the
// fake server.
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { Store } from "../../src/store";
import { fakeServer, memoryStorage } from "../fake_server.js";
import { ExtensionHost } from "../../src/extensions/host";
import { inlineSandbox } from "../../src/extensions/sandbox";
import { connectFrame, inlineFrame } from "../../src/extensions/frame_host";
import { fillHostParts, prepareHtml } from "../../src/extensions/enhance";
import { sanitizeView } from "../../src/extensions/view";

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

afterEach(() => vi.useRealTimers());

async function running(list: Record<string, unknown>[], ai = false, preferences: Record<string, string> = {}) {
  const server = fakeServer({ preferences });
  for (const data of list) server.state.records.push({ id: crypto.randomUUID(), extension_id: "people", collection: "people", data, tags: [] });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  server.me.user.ai_enabled = ai;
  await store.refresh();
  const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
  await host.load();
  await host.install((await host.index()).find((e) => e.id === "people")!);
  await host.enable("people");
  await settle();
  return { server, store, host, ids: server.state.records.map((r: { id: string }) => r.id) as string[] };
}

async function people(list: Record<string, unknown>[]) {
  const { host } = await running(list);
  const el = document.createElement("div");
  el.innerHTML = await host.renderView("people", "people", "");
  return el;
}

describe("People list", () => {
  it("leaves out search below ten people and shows one fact per person", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T09:00:00"));
    const few = await people([{ name: "Sam", birthday: "1990-11-07" }, { name: "Ana", job: "Nurse" }]);
    expect(few.querySelector('input[type="search"], [placeholder="Search people"]')).toBeNull();
    const everyone = [...few.querySelectorAll("section")].find((s) => s.querySelector("h2")?.textContent?.startsWith("Everyone"))!;
    const lines = [...everyone.querySelectorAll(".people-row")].map((b) => b.querySelector(".muted")?.textContent ?? "");
    expect(lines).toEqual(["Nurse", "Birthday in 4 days"]);

    const many = await people(Array.from({ length: 10 }, (_, i) => ({ name: `Person ${i}` })));
    expect(many.querySelector('[placeholder="Search people"]')).not.toBeNull();
  });

  it("lists each person once under Coming up, at their soonest date", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T09:00:00"));
    const list = await people([{ name: "Sam", birthday: "1990-11-07", dates: [{ label: "Anniversary", date: "2020-11-20", yearly: true }] }]);
    const soon = [...list.querySelectorAll("section")].find((s) => s.querySelector("h2")?.textContent === "Coming up")!;
    const rows = [...soon.querySelectorAll(".people-row")];
    expect(rows).toHaveLength(1);
    expect(rows[0].querySelector(".muted")?.textContent).toBe("Birthday, turns 36, anniversary in 17 days");
    expect(rows[0].querySelector(".ext-aside")?.textContent).toBe("In 4 days");
  });
});

describe("asking the AI about a person", () => {
  const shown = async (store: Store, host: ExtensionHost, path: string) =>
    fillHostParts(prepareHtml(sanitizeView(await host.renderView("people", "people", path)), store), store, "people");

  it("tells the app which person is under the pointer, and the profile's menu asks about that person only while the AI is on", async () => {
    const { store, host, ids: [ana] } = await running([{ name: "Ana", job: "Nurse" }], true);
    const frame = inlineFrame("view");
    document.body.append(frame.el);
    const pointed: (string | null)[][] = [];
    const asked: string[][] = [];
    connectFrame(frame, { note: () => {}, url: () => {}, command: () => {}, suggest: () => [], point: (ref, label) => pointed.push([ref, label]), ask: (ref, label) => asked.push([ref, label]) });

    frame.post({ t: "render", html: await shown(store, host, "") });
    await settle();
    await settle();
    const row = frame.el.querySelector(".people-row")!;
    row.dispatchEvent(new Event("pointerover", { bubbles: true }));
    row.querySelector("strong")!.dispatchEvent(new Event("pointerover", { bubbles: true }));
    await settle();
    expect(pointed).toEqual([[`people/${ana}`, "Ana"]]);

    frame.post({ t: "render", html: await shown(store, host, ana) });
    await settle();
    await settle();
    frame.el.querySelector<HTMLElement>("[data-ask]")!.click();
    await settle();
    expect(asked).toEqual([[`people/${ana}`, "Ana"]]);
    frame.destroy();

    const off = await running([{ name: "Ana" }]);
    expect(await shown(off.store, off.host, off.ids[0])).not.toContain("data-ask");
  });
});

describe("A person's overview", () => {
  const page = async (host: ExtensionHost, path: string) => {
    const el = document.createElement("div");
    el.innerHTML = await host.renderView("people", "people", path);
    return el;
  };

  it("holds the notes, which save from their box, and an older notes link lands on it", async () => {
    const { store, host, ids: [ana] } = await running([{ name: "Ana", notes: "Likes jazz" }]);
    const overview = await page(host, ana);
    expect(overview.querySelector<HTMLTextAreaElement>('textarea[name="notes"]')!.value).toBe("Likes jazz");
    expect([...overview.querySelectorAll(".ext-tabs button")].map((b) => b.textContent?.replace(/\d+$/, ""))).toEqual(["Overview", "Timeline", "Gifts", "Money"]);

    await host.viewAction("people", "people", "notes", { notes: "Likes jazz and rain" }, ana);
    await store.refresh();
    const old = await page(host, `${ana}/notes`);
    expect(old.querySelector<HTMLTextAreaElement>('textarea[name="notes"]')!.value).toBe("Likes jazz and rain");
    expect(old.querySelector('.ext-tabs [aria-current="page"], .ext-tabs [aria-selected="true"]')?.textContent).toBe("Overview");
  });

  it("logs a catch-up or a life event from one box, and keeps what to ask next time", async () => {
    const { store, host, ids: [ana] } = await running([{ name: "Ana" }]);
    const overview = await page(host, ana);
    const form = overview.querySelector('form[data-action="log"]')!;
    expect([...form.querySelectorAll('select[name="kind"] option')].map((o) => o.textContent)).toContain("Life event");
    const emptyNext = overview.querySelector("details.people-next-add")!;
    expect([emptyNext.querySelector("summary")?.textContent, !!emptyNext.querySelector('textarea[name="next_time"]')]).toEqual(["Add next time", true]);

    await host.viewAction("people", "people", "log", { kind: "meal", date: "2026-03-01", summary: "Dumplings" }, ana);
    await host.viewAction("people", "people", "log", { kind: "life_event", date: "2026-02-01", summary: "Moved to Lisbon" }, ana);
    await host.viewAction("people", "people", "next_time", { next_time: "Ask about the flat" }, ana);
    await store.refresh();

    const timeline = await page(host, `${ana}/timeline`);
    const entries = [...timeline.querySelectorAll(".people-log-list > li")].map((li) => li.textContent);
    expect(entries.some((t) => t?.includes("Meal") && t.includes("Dumplings"))).toBe(true);
    expect(entries.some((t) => t?.includes("Moved to Lisbon") && t.includes("Life event"))).toBe(true);
    const after = await page(host, ana);
    expect([after.querySelector<HTMLTextAreaElement>('textarea[name="next_time"]')!.value, after.querySelector("details.people-next-add")]).toEqual(["Ask about the flat", null]);
  });

  it("lists dates first, each yearly one with a task button, and names contacts by their label", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T09:00:00"));
    const { host, ids: [ana] } = await running([{
      name: "Ana", birthday: "1990-11-07", food: "Vegetarian",
      dates: [{ label: "Anniversary", date: "2020-11-20", yearly: true }, { label: "Started at work", date: "2024-02-12" }],
      contacts: [{ type: "phone", label: "mobile", value: "+61 412 555 019" }, { type: "email", value: "ana@example.com" }]
    }]);
    const overview = await page(host, ana);
    const rows = (dl: Element) => [...dl.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]);
    const [facts, reach] = [...overview.querySelectorAll("dl")];
    expect(rows(facts)).toEqual([
      ["Birthday", "7 Nov 1990 turns 36 in 4 daysAdd a task"],
      ["Anniversary", "20 Nov 2020 in 17 daysAdd a task"],
      ["Started at work", "12 Feb 2024"],
      ["Food", "Vegetarian"]
    ]);
    expect(rows(reach).map(([label]) => label)).toEqual(["Mobile", "Email"]);
  });

  it("writes dates in the workspace's date format, a day with no year included", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T09:00:00"));
    const { store, host, ids: [ana] } = await running([{ name: "Ana", birthday: "--11-07", dates: [{ label: "Started at work", date: "2024-02-12" }] }], false, { date_format: "mdy" });
    await host.viewAction("people", "people", "log", { kind: "call", date: "2026-11-01", summary: "Rang" }, ana);
    const el = document.createElement("div");
    el.innerHTML = prepareHtml(sanitizeView(await host.renderView("people", "people", ana)), store);
    const dates = [...el.querySelectorAll("dl")[0].querySelectorAll("dd time")].map((t) => [t.textContent, t.getAttribute("title")]);
    expect(dates).toEqual([["Nov 7", "Nov 7"], ["02/12/2024", "Mon 02/12/2024"]]);
    // A relative date keeps its words and shows the date on hover.
    expect(el.querySelector(".people-quicklog-last time")!.getAttribute("title")).toBe("Sun 11/01/2026");
  });

  it("has no filled button, shows Favorite as a pressed star, and keeps Edit in the header row", async () => {
    const { host, ids: [ana] } = await running([{ name: "Ana", favorite: true, job: "Nurse" }]);
    for (const path of [ana, `${ana}/timeline`, `${ana}/gifts`, `${ana}/money`]) expect((await page(host, path)).querySelector(".btn-primary")).toBeNull();
    const head = (await page(host, ana)).querySelector(".ext-record-head")!;
    expect(head.querySelector("h1")!.textContent).toBe("Ana");
    expect(head.querySelector('[data-action="favorite"]')!.getAttribute("aria-pressed")).toBe("true");
    const edits = [...head.querySelectorAll(`[data-go="${ana}/edit"]`)];
    expect(edits.some((b) => !b.closest("details"))).toBe(true);
  });

  it("takes a deleted gift, debt or log entry back with Undo", async () => {
    const { store, host, ids: [ana] } = await running([{ name: "Ana" }]);
    await host.viewAction("people", "people", "gift", { gift_status: "idea", gift_title: "Book" }, ana);
    await host.viewAction("people", "people", "debt", { debt_direction: "they_owe", debt_amount: "20" }, ana);
    await host.viewAction("people", "people", "log", { kind: "call", date: "2026-03-01", summary: "Rang about the flat" }, ana);
    await store.refresh();
    const shown = async () => [
      (await page(host, `${ana}/gifts`)).textContent!.includes("Book"),
      (await page(host, `${ana}/money`)).textContent!.includes("They owe you"),
      (await page(host, `${ana}/timeline`)).textContent!.includes("Rang about the flat")
    ];
    const value = async (tab: string, action: string) => (await page(host, `${ana}/${tab}`)).querySelector<HTMLElement>(`[data-action="${action}"]`)!.dataset.value;
    const undos = [];
    for (const [tab, action] of [["gifts", "gift_remove"], ["money", "debt_remove"], ["timeline", "forget"]]) {
      const done = await host.viewAction("people", "people", action, { value: await value(tab, action) }, `${ana}/${tab}`);
      undos.push(done.toast!.undo!);
    }
    await store.refresh();
    expect(await shown()).toEqual([false, false, false]);
    for (const undo of undos) await host.viewAction("people", "people", undo.action, { value: undo.value }, ana);
    await store.refresh();
    expect(await shown()).toEqual([true, true, true]);
  });

  it("keeps empty optional parts of the form behind Add details, and shows a missing name under its field", async () => {
    const { host, ids: [ana] } = await running([{ name: "Ana" }, { name: "Ben", food: "Vegan" }]);
    const legends = async (path: string) => [...(await page(host, path)).querySelectorAll("legend")].map((l) => l.textContent);
    const addDetails = async (path: string) => [...(await page(host, path)).querySelectorAll('.people-add-menu button[name="op"]')].map((b) => b.textContent);
    expect(await legends("new")).toEqual(["Basics", "Reach", "Relationship to you", "People they know"]);
    expect(await addDetails("new")).toContain("Food");

    await host.viewAction("people", "people", "save", { full_name: "Cleo", op: "show:food" }, "new");
    const shown = await page(host, "new");
    expect(shown.querySelector<HTMLInputElement>('input[name="full_name"]')!.value).toBe("Cleo");
    expect([...shown.querySelectorAll("legend")].map((l) => l.textContent)).toContain("Food");

    await host.viewAction("people", "people", "save", { full_name: "  " }, `${ana}/edit`);
    const invalid = await page(host, `${ana}/edit`);
    expect(invalid.querySelector('input[name="full_name"]')!.closest(".ext-field")!.querySelector(".ext-field-error")!.textContent).toBe("Give them a name.");
  });

  it("archives from the More menu and offers Unarchive on the archived page", async () => {
    const { host, ids: [ana] } = await running([{ name: "Ana" }]);
    const before = await page(host, ana);
    expect(before.querySelector('.ext-more [data-action="archive"]')?.textContent).toBe("Archive");

    await host.viewAction("people", "people", "archive", {}, ana);
    const after = await page(host, ana);
    expect(after.querySelector('[role="status"] [data-action="archive"]')?.textContent).toBe("Unarchive");
    expect(after.querySelector('.ext-more [data-action="archive"]')?.textContent).toBe("Unarchive");
  });

  it("archives and deletes the person whose list row menu was used, not the page's", async () => {
    const { host, server, ids: [ana, sam] } = await running([{ name: "Ana" }, { name: "Sam" }]);
    const el = document.createElement("div");
    el.innerHTML = await host.renderView("people", "people", "");
    const samRow = el.querySelector(`li[data-record="people/${sam}"]`)!;
    const items = (row: Element) => [...row.querySelectorAll(".ext-row-menu .ext-more-items > button")].map((b) => [b.textContent, b.getAttribute("data-value")]);
    expect(items(samRow)).toEqual([["Edit", null], ["Archive", sam], ["Delete person", sam]]);

    await host.viewAction("people", "people", "archive", { value: sam }, "");
    const result = await host.viewAction("people", "people", "delete", { value: ana }, "");
    const left = (server.state.records as { id: string; collection: string; data: { archived?: boolean } }[]).filter((r) => r.collection === "people");
    expect([left.map((r) => [r.id, r.data.archived ?? null]), result]).toEqual([
      [[sam, true]],
      { path: "", toast: { text: "Deleted Ana", undo: { action: result.toast!.undo!.action, label: "Undo", value: "" } } }
    ]);
  });
});

describe("Deleting a person", () => {
  it("removes them with their log, gifts, money and birthday, leaves shared entries with the others, and Undo brings all of it back", async () => {
    const server = fakeServer({});
    const record = (collection: string, data: Record<string, unknown>) => {
      const id = crypto.randomUUID();
      server.state.records.push({ id, extension_id: "people", collection, data, tags: [] });
      return id;
    };
    const ana = record("people", { name: "Ana", birthday: "1990-04-12" });
    const ben = record("people", { name: "Ben" });
    record("interactions", { person_ids: [ana], date: "2026-01-02", kind: "call" });
    const shared = record("interactions", { person_ids: [ana, ben], date: "2026-01-03", kind: "meal", event_id: "hangout" });
    record("gifts", { person_id: ana, title: "Book", status: "idea" });
    const sharedGift = record("gifts", { person_id: ana, person_ids: [ana, ben], title: "Tickets", status: "given" });
    record("debts", { person_id: ana, direction: "they_owe", amount: 20 });
    server.state.events.push(
      { id: "birthday", extension_id: "people", record_id: ana, title: "Ana's birthday", starts_at: "1990-04-12T00:00:00.000Z", ends_at: "1990-04-13T00:00:00.000Z", all_day: true, recurrence: "yearly" },
      { id: "hangout", extension_id: "people", record_id: ana, title: "Meal with Ana and Ben", starts_at: "2026-01-03T00:00:00.000Z", ends_at: "2026-01-04T00:00:00.000Z", all_day: true }
    );
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await host.load();
    await host.install((await host.index()).find((e) => e.id === "people")!);
    await host.enable("people");
    await settle();
    type Row = { id: string; collection: string; data: Record<string, unknown> };
    const state = () => ({
      records: (server.state.records as Row[]).map((r) => [r.collection, r.id, r.data]).sort(),
      events: (server.state.events as { title: string; record_id: string }[]).map((e) => [e.title, e.record_id]).sort()
    });
    const before = state();

    const done = await host.viewAction("people", "people", "delete", {}, ana);
    expect(done.toast).toMatchObject({ text: "Deleted Ana", undo: { label: "Undo" } });
    const rows = server.state.records as Row[];
    expect(rows.map((r) => r.collection).sort()).toEqual(["gifts", "interactions", "people"]);
    expect(rows.find((r) => r.id === shared)!.data.person_ids).toEqual([ben]);
    expect(rows.find((r) => r.id === sharedGift)!.data).toMatchObject({ person_id: ben });
    expect(state().events).toEqual([["Meal with Ana and Ben", ben]]);

    await host.viewAction("people", "people", done.toast!.undo!.action, { value: done.toast!.undo!.value }, "");
    expect(state()).toEqual(before);
  });
});
