// @vitest-environment jsdom
// The community People extension's list, run by the real host against the
// fake server.
import { describe, it, expect, vi, afterEach, onTestFinished } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { render } from "solid-js/web";
import { Store } from "../../src/store";
import { encryptRecords } from "../account_key_fixture";
import { fakeAi, fakeServer, memoryStorage } from "../fake_server.js";
import { ExtensionHost } from "../../src/extensions/host";
import { inlineSandbox } from "../../src/extensions/sandbox";
import { connectFrame, inlineFrame } from "../../src/extensions/frame_host";
import { fillHostParts, prepareHtml } from "../../src/extensions/enhance";
import { extensionViewScreen, sanitizeView } from "../../src/extensions/view";
import { placedViews } from "../../src/extensions/placed";
import { clearNote } from "../../src/notify";
import { viewRoute } from "../../src/screens/routes";
import { Answer } from "../../src/screens/ai_bar";
import type { Nav } from "../../src/screens/shell";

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
  it("has search from the first person and the other controls from ten, and lists everyone once by name, favorites first with a star", async () => {
    const few = await people([{ name: "Sam", favorite: true }, { name: "Ana", job: "Nurse" }, { name: "Zoe", favorite: true }]);
    const controls = (el: Element) => [...el.querySelectorAll(".ext-toolbar :is(input, select)")].map((c) => c.getAttribute("aria-label"));
    expect(controls(few)).toEqual(["Search people"]);
    const lines = [...few.querySelectorAll(".people-row")].map((b) => [b.querySelector("strong")!.textContent, !!b.querySelector('[data-icon="star"]'), b.querySelector(".muted")?.textContent]);
    expect(lines).toEqual([["Sam Favorite", true, undefined], ["Zoe Favorite", true, undefined], ["Ana", false, "Nurse"]]);

    // Archived people count: the Show menu is the way to them.
    const many = await people(Array.from({ length: 10 }, (_, i) => ({ name: `Person ${i}`, ...(i ? {} : { archived: true }) })));
    expect(controls(many)).toEqual(["Search people", "Show", "Sort by"]);
    expect(controls(await people([]))).toEqual([]);
  });

  it("finds archived people by search, and lists them when everyone is archived", async () => {
    const { host } = await running([{ name: "Ana" }, { name: "Andy", archived: true }]);
    const rows = async () => {
      const el = document.createElement("div");
      el.innerHTML = await host.renderView("people", "people", "");
      return [...el.querySelectorAll(".people-row")].map((r) => [r.querySelector("strong")!.textContent, r.querySelector(".ext-aside")?.textContent]);
    };
    expect(await rows()).toEqual([["Ana", undefined]]);
    await host.viewAction("people", "people", "list:people:search", { query: "an" }, "");
    expect(await rows()).toEqual([["Ana", undefined], ["Andy", "Archived"]]);

    const gone = await people([{ name: "Sam", archived: true }]);
    expect([...gone.querySelectorAll(".people-row strong")].map((n) => n.textContent)).toEqual(["Sam"]);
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

  it("shows three people under Get in touch until Show all is pressed", async () => {
    const { host } = await running(["Ana", "Ben", "Cat", "Dev"].map((name) => ({ name, stay_in_touch_days: 7 })));
    const due = async () => {
      const el = document.createElement("div");
      el.innerHTML = await host.renderView("people", "people", "");
      return [...el.querySelectorAll("section")].find((s) => s.querySelector("h2")?.textContent === "Get in touch")!;
    };
    const names = (section: Element) => [...section.querySelectorAll("strong")].map((n) => n.textContent);
    const before = await due();
    expect(names(before)).toEqual(["Ana", "Ben", "Cat"]);
    const all = [...before.querySelectorAll<HTMLElement>("[data-action]")].find((b) => b.textContent === "Show all 4")!;
    await host.viewAction("people", "people", all.dataset.action!, { value: all.dataset.value }, "");
    expect(names(await due())).toEqual(["Ana", "Ben", "Cat", "Dev"]);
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
    expect([...overview.querySelectorAll("[role=tab]")].map((b) => b.textContent?.replace(/\d+$/, ""))).toEqual(["Overview", "Timeline", "Gifts", "Money"]);

    await host.viewAction("people", "people", "notes", { notes: "Likes jazz and rain" }, ana);
    await store.refresh();
    const old = await page(host, `${ana}/notes`);
    expect(old.querySelector<HTMLTextAreaElement>('textarea[name="notes"]')!.value).toBe("Likes jazz and rain");
    expect(old.querySelector('[role=tab][aria-selected="true"]')?.textContent).toBe("Overview");
  });

  it("logs a catch-up or a life event from one box, and keeps what to ask next time", async () => {
    const { store, host, ids: [ana] } = await running([{ name: "Ana" }]);
    const overview = await page(host, ana);
    const form = overview.querySelector('form[data-action="log"]')!;
    expect([...form.querySelectorAll('select[name="kind"] option')].map((o) => o.textContent)).toContain("Life event");
    const emptyNext = overview.querySelector("details.people-next-add")!;
    expect([emptyNext.querySelector("summary")?.textContent, !!emptyNext.querySelector('textarea[name="next_time"]')]).toEqual(["Add a note for next time", true]);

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

  it("lists each yearly date with a task button, and names contacts by their label", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T09:00:00"));
    const { host, ids: [ana] } = await running([{
      name: "Ana", birthday: "1990-11-07", food: "Vegetarian",
      dates: [{ label: "Anniversary", date: "2020-11-20", yearly: true }, { label: "Started at work", date: "2024-02-12" }],
      contacts: [{ type: "phone", label: "mobile", value: "+61 412 555 019" }, { type: "email", value: "ana@example.com" }]
    }]);
    const overview = await page(host, ana);
    const rows = (dl: Element) => [...dl.querySelectorAll("dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]);
    const [reach, facts] = [...overview.querySelectorAll("dl")];
    expect(rows(facts)).toEqual([
      ["Birthday", "7 Nov 1990 turns 36 in 4 days Add a task"],
      ["Anniversary", "20 Nov 2020 in 17 days Add a task"],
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
    expect(el.querySelector("[data-entry] time")!.getAttribute("title")).toBe("Sun 11/01/2026");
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

  it("deletes and reminds of the life event or date that was pressed, and refuses once it is gone", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T09:00:00"));
    const { server, host, ids: [ana] } = await running([{
      name: "Ana",
      life_events: [{ label: "Moved to \"Lisbon\"", date: "2026-01-01" }, { label: "New job", date: "2026-02-01" }, { label: "Got a dog", date: "2026-03-01" }],
      dates: [{ label: "Anniversary", date: "2020-11-20", yearly: true }, { label: "Name day", date: "2020-12-06" }, { label: "Name day", date: "2020-12-06", yearly: true }]
    }]);
    const data = () => server.state.records.find((r: { id: string }) => r.id === ana)!.data as Record<string, { label: string }[]>;
    const labels = (field: string) => data()[field].map((row) => row.label);
    const press = async (el: HTMLElement) => (await host.viewAction("people", "people", el.dataset.action!, { value: el.dataset.value }, ana)).toast?.text;

    // The page as it was drawn, so the second press is on a row that is gone.
    const first = (await page(host, `${ana}/timeline`)).querySelectorAll<HTMLElement>('[data-action="event_remove"]')[2];
    expect([await press(first), await press(first), labels("life_events")])
      .toEqual(["Deleted life event", "This life event was changed or deleted.", ["New job", "Got a dog"]]);

    const [anniversary, nameDay] = (await page(host, ana)).querySelectorAll<HTMLElement>('[data-action="remind"]');
    data().dates.shift();
    expect(await press(anniversary)).toBe("This date was changed or deleted.");
    expect(await press(nameDay)).toContain("Ana: Name day");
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

  it("keeps other names once, 20 at most, and shows them", async () => {
    const { host, server, ids: [ana] } = await running([{ name: "Ana Bell" }]);
    const names = async () => [...(await page(host, `${ana}/edit`)).querySelectorAll<HTMLInputElement>('input[name="other_name[]"]')];
    const had = async () => (await page(host, `${ana}/edit`)).querySelector<HTMLInputElement>('input[name="had_names"]')?.value;
    const save = async (data: Record<string, unknown>) => host.viewAction("people", "people", "save", { full_name: "Ana Bell", had_names: await had(), ...data }, `${ana}/edit`);
    expect(await names()).toEqual([]);
    await save({ op: "name_add" });
    expect((await names()).map((i) => [i.value, i.maxLength])).toEqual([["", 120]]);
    await save({ op: "name_remove:0", other_name: ["Ana Ruiz", "Bell, Ana"] });
    expect((await names()).map((i) => i.value)).toEqual(["Bell, Ana"]);
    await save({ op: "name_add", other_name: Array.from({ length: 20 }, (_, i) => `N${i}`) });
    expect([(await names()).length, (await page(host, `${ana}/edit`)).querySelector('button[value="name_add"]')]).toEqual([20, null]);

    await save({ other_name: ["", "ANA bell", "Ana  Ruiz", "ana ruiz", "Bell, Ana", "Ана Белл"] });
    expect(server.state.records[0].data.other_names).toEqual(["Ana Ruiz", "Bell, Ana", "Ана Белл"]);
    const label = [...(await page(host, ana)).querySelectorAll("dt")].find((dt) => dt.textContent === "Other names")!;
    expect(label.nextElementSibling!.textContent).toBe("Ana Ruiz, Bell, Ana, Ана Белл");

    await save({});
    expect(server.state.records[0].data.other_names).toEqual([]);
  });

  it("leaves the other names alone that another device saved, unless they were changed here", async () => {
    const { host, server, ids: [ana] } = await running([{ name: "Ana Bell", other_names: ["Ana Ruiz"] }]);
    const form = await page(host, `${ana}/edit`);
    const had_names = form.querySelector<HTMLInputElement>('input[name="had_names"]')?.value;
    server.state.records[0].data.other_names = ["Ana Ruiz", "Added elsewhere"];
    await host.viewAction("people", "people", "save", { full_name: "Ana Bell", job: "Nurse", other_name: ["Ana Ruiz"], had_names }, `${ana}/edit`);
    expect(server.state.records[0].data).toMatchObject({ job: "Nurse", other_names: ["Ana Ruiz", "Added elsewhere"] });
  });

  it("finds a person by another name in the list and after @, and seals it with the rest of the record", async () => {
    const { host, server, store } = await running([]);
    const [ana] = await encryptRecords(server, store, [{ name: "Ana Bell", other_names: ["Ana Ruiz"] }, { name: "Bo Lind" }], "people", "people");
    const claim = host.references().find((r) => r.prefix === "@")!;
    expect((await host.findReferences(claim, "ruiz")).map((r) => r.id)).toEqual([ana]);
    await host.viewAction("people", "people", "save", { full_name: "Ana Bell", other_name: ["Ana Quill"] }, `${ana}/edit`);
    expect((await host.findReferences(claim, "quill")).map((r) => r.id)).toEqual([ana]);
    await host.viewAction("people", "people", "list:people:search", { query: "quill" }, "");
    expect([...(await page(host, "")).querySelectorAll(".people-row strong")].map((n) => n.textContent)).toEqual(["Ana Bell"]);
    expect(JSON.stringify(server.state.records)).not.toMatch(/ruiz|quill/i);
  });

  it("archives from the More menu and offers Unarchive on the archived page", async () => {
    const { host, ids: [ana] } = await running([{ name: "Ana" }]);
    const before = await page(host, ana);
    expect(before.querySelector('.ext-more [data-action="archive"]')?.textContent).toBe("Archive");

    const { toast } = await host.viewAction("people", "people", "archive", {}, ana);
    const after = await page(host, ana);
    expect(after.querySelector('[role="status"] [data-action="archive"]')?.textContent).toBe("Unarchive");
    expect(after.querySelector('.ext-more [data-action="archive"]')?.textContent).toBe("Unarchive");

    expect(toast?.text).toBe("Archived Ana");
    await host.viewAction("people", "people", toast!.undo!.action, { value: toast!.undo!.value }, ana);
    expect((await page(host, ana)).querySelector('.ext-more [data-action="archive"]')?.textContent).toBe("Archive");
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

describe("The AI's changes to a person's log", () => {
  const log = (id: string, date: string | undefined, kind: string, person_ids: string[], summary = id) =>
    ({ id, tool: "people_log_interaction", summary: `People: log interaction “${date}”`, arguments: { date, kind, person_ids, summary } });

  // Ana's page on `tab`, with her log as `entries` and `actions` waiting.
  async function open(tab: string, actions: (ana: string, ben: string) => Record<string, unknown>[], entries: Record<string, unknown>[] = [], fail: Record<string, string> = {}) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-22T09:00:00"));
    const { store, host, server, ids: [ana, ben] } = await running([{ name: "Ana" }, { name: "Ben" }], true, { timezone: "UTC" });
    for (const { id, ...data } of entries) server.state.records.push({ id: String(id),extension_id: "people", collection: "interactions", tags: [], data: { person_ids: [ana], ...data } });
    const ai = fakeAi(server, actions(ana, ben), { saved: true, fail });
    store.api.fetch = ai.fetch;
    await store.refresh();
    await store.ai.loadProposals(true);
    host.makeFrame = inlineFrame;
    let screen!: ReturnType<typeof extensionViewScreen>;
    const nav = { go: (route: string) => screen.show!(route) } as unknown as Nav;
    screen = extensionViewScreen(store, nav, viewRoute("people", "people", tab ? `${ana}/${tab}` : ana));
    document.body.append(screen.el);
    onTestFinished(() => { screen.dispose?.(); screen.el.remove(); store.stop(); });
    const rows = () => [...screen.el.querySelectorAll<HTMLElement>("li[data-suggested] > div")].map((h) => h.shadowRoot!.firstElementChild as HTMLElement);
    const press = (root: ParentNode, label: string) => {
      const b = [...root.querySelectorAll<HTMLButtonElement>("button")].find((x) => x.textContent === label);
      if (!b) throw new Error(`no ${label} button in ${root.textContent}`);
      b.click();
    };
    // The page's entries in order, a suggestion with a + in front.
    const list = () => [...screen.el.querySelectorAll<HTMLElement>("[data-suggestions] h2, [data-suggestions] li")]
      .filter((n) => n.style.display !== "none")
      .map((n) => {
        if (n.tagName === "H2") return n.textContent;
        const row = n.querySelector("div")!.shadowRoot?.firstElementChild;
        return row ? `+${row.querySelector(".suggested-text")!.textContent}` : n.querySelector("p")?.textContent ?? n.querySelector("strong")!.textContent;
      });
    const above = () => [...screen.el.querySelectorAll(".ai-ext-proposals .name")].map((n) => n.textContent);
    const note = () => document.getElementById("note")!;
    // The line above the entries, for all of the suggestions.
    const bar = () => [...screen.el.querySelectorAll<HTMLElement>("[data-suggested]")].find((n) => n.shadowRoot?.querySelector(".suggested-bar"))!.shadowRoot!;
    return { screen, server, store, ai, ana, ben, rows, press, list, above, note, bar };
  }

  it("puts a suggested entry in its place on the timeline, logs it from there and takes it back on Undo", async () => {
    const { server, rows, press, list, above } = await open("timeline", (ana, ben) => [
      log("Dinner", "2026-12-18", "meal", [ana, ben]),
      log("Concert", "2027-01-09", "met", [ana]),
      log("Old story", undefined, "talked", [ana]),
      log("Not hers", "2026-12-01", "talked", [ben])
    ], [{ id: "i1", date: "2026-12-20", kind: "call", summary: "Newer" }, { id: "i2", date: "2026-12-10", kind: "call", summary: "Older" }]);
    await vi.waitFor(() => expect(list()).toEqual(["Coming up", "+Concert", "2026", "Newer", "+Dinner", "Older", "Undated", "+Old story"]));
    // One that this page has no place for stays above it.
    await vi.waitFor(() => expect(above()).toEqual(["Interaction on 1 Dec"]));
    const dinner = () => rows().find((r) => r.textContent!.includes("Dinner"))!;
    expect(dinner().getAttribute("aria-label")).toBe("Suggested: Meal, 18 Dec");
    expect(dinner().querySelector(".suggested-head")!.textContent).toBe("Meal18 Decwith Ben");

    press(dinner(), "Log meal");
    await vi.waitFor(() => expect(dinner().dataset.mode).toBe("done"));
    expect(server.state.records.filter((r: any) => r.data.summary === "Dinner")).toHaveLength(1);
    expect(list().filter((t) => t?.includes("Dinner"))).toEqual(["+Dinner"]);

    press(dinner(), "Undo");
    await vi.waitFor(() => expect(list().some((t) => t?.includes("Dinner"))).toBe(false));
    expect(server.state.records.some((r: any) => r.data.summary === "Dinner")).toBe(false);
  });

  it("shows the three latest entries on Overview, with suggested ones among them by date", async () => {
    const { rows, press, list } = await open("", (ana) => [log("Dinner", "2026-12-21", "meal", [ana]), log("Between", "2026-12-13", "talked", [ana]), log("To come", "2027-01-20", "met", [ana])], [
      { id: "i1", date: "2026-12-10", kind: "call", summary: "Third" }, { id: "i2", date: "2026-12-15", kind: "call", summary: "First" },
      { id: "i3", date: "2026-12-12", kind: "call", summary: "Second" }, { id: "i4", date: "2026-12-01", kind: "call", summary: "Fourth" },
      { id: "i5", date: "2027-01-09", kind: "met", summary: "Planned" }, { id: "i6", kind: "talked", summary: "Undated" }
    ]);
    await vi.waitFor(() => expect(list()).toEqual(["Latest", "+To come", "+Dinner", "First", "+Between", "Second", "Third"]));

    press(rows()[1], "Log meal");
    await vi.waitFor(() => expect(list()).toEqual(["Latest", "+To come", "+Dinner", "First", "+Between", "Second"]));
  });

  it("offers to add what is still to come, and puts a dismissed suggestion back on Undo", async () => {
    const { rows, press, list, note } = await open("timeline", (ana) => [log("Concert", "2027-01-09", "met", [ana])]);
    await vi.waitFor(() => expect(list()).toEqual(["+Concert"]));
    expect(rows()[0].querySelector(".suggested-head")!.textContent).toBe("Met up9 Jan 2027Suggested");
    expect([...rows()[0].querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Add meetup", "Dismiss"]);

    press(rows()[0], "Dismiss");
    await vi.waitFor(() => expect(rows()).toEqual([]));
    expect(note().textContent).toContain("Dismissed “Met up, 9 Jan 2027”");
    press(note(), "Undo");
    await vi.waitFor(() => expect(list()).toEqual(["+Concert"]));
    expect(rows()[0].dataset.mode).toBe("new");
  });

  it.each([
    { dates: ["2027-01-09", "2027-01-10"], accept: "Add 2" },
    { dates: ["2026-12-18", "2027-01-10"], accept: "Accept 2" }
  ])("says $accept above entries dated $dates", async ({ dates, accept }) => {
    const { rows, bar } = await open("timeline", (ana) => dates.map((date, i) => log(`Dinner ${i}`, date, "meal", [ana])));
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    expect([...bar().querySelectorAll("button")].map((b) => b.textContent)).toEqual([accept, "Dismiss all"]);
  });

  it("shows a correction and a deletion on the entries they change, decides both at once and takes both back", async () => {
    const { server, rows, press, list, note, bar } = await open("timeline", () => [
      // The kind is named again but stays as it was.
      { id: "c1", tool: "people_update_interaction", summary: "People: update interaction “2026-12-20”", arguments: { id: "i1", kind: "meal", date: "2026-12-19", summary: "Lunch by the river" } },
      { id: "c2", tool: "people_delete_interaction", summary: "People: delete interaction “2026-12-10”", arguments: { id: "i2" } }
    ], [{ id: "i1", date: "2026-12-20", kind: "meal", summary: "Lunch" }, { id: "i2", date: "2026-12-10", kind: "call", summary: "Twice" }]);
    await vi.waitFor(() => expect(list()).toEqual(["2026", "+Lunch by the river", "+Twice"]));
    const words = () => rows().map((r) => [...r.querySelectorAll("button")].map((b) => b.textContent));
    expect(words()).toEqual([["Save change", "Dismiss"], ["Delete", "Dismiss"]]);
    const struck = (row: HTMLElement) => [...row.querySelectorAll("s")].map((s) => s.textContent);
    expect(struck(rows()[0])).toEqual(["Was 20 Dec", "Was Lunch"]);
    expect(rows()[0].querySelector(".suggested-head")!.textContent).toBe("MealWas 20 Dec 19 Dec");
    // An entry whose date stays reads as the page's own entries do.
    expect(struck(rows()[1])).toEqual(["Call", "2 weeks ago", "Twice"]);

    expect(bar().textContent).toBe("2 suggested changesAccept 2Dismiss all");
    press(bar(), "Accept 2");
    await vi.waitFor(() => expect(rows().map((r) => r.dataset.mode)).toEqual(["done", "deleted"]));
    const saved = () => server.state.records.filter((r: any) => r.collection === "interactions").map((r: any) => `${r.data.date} ${r.data.summary}`).sort();
    expect(saved()).toEqual(["2026-12-19 Lunch by the river"]);

    press(note(), "Undo");
    await vi.waitFor(() => expect(saved()).toEqual(["2026-12-10 Twice", "2026-12-20 Lunch"]));
    await vi.waitFor(() => expect(list()).toEqual(["2026", "Lunch", "Twice"]));
  });

  it("keeps one row for an entry changed several times, whose Undo takes back the newest change and then the one before", async () => {
    const { ai, store, rows, press } = await open("timeline", (ana) => [log("Dinner", "2026-12-18", "meal", [ana])]);
    const said = () => rows().map((r) => `${r.dataset.mode} ${r.querySelector(".suggested-text")!.textContent}`);
    const suggest = async (action: Record<string, unknown>) => {
      ai.propose(action);
      await store.ai.loadProposals(true);
    };
    await vi.waitFor(() => expect(said()).toEqual(["new Dinner"]));
    press(rows()[0], "Log meal");
    await vi.waitFor(() => expect(said()).toEqual(["done Dinner"]));

    // The change that waits has a row of its own.
    await suggest({ id: "c1", tool: "people_update_interaction", summary: "Update", arguments: { id: "x-Dinner", summary: "Supper" } });
    await vi.waitFor(() => expect(rows().map((r) => r.dataset.mode).sort()).toEqual(["change", "done"]));
    press(rows().find((r) => r.dataset.mode === "change")!, "Save change");
    await vi.waitFor(() => expect(said()).toEqual(["done Supper"]));

    await suggest({ id: "c2", tool: "people_delete_interaction", summary: "Delete", arguments: { id: "x-Dinner" } });
    await vi.waitFor(() => expect(rows().map((r) => r.dataset.mode).sort()).toEqual(["delete", "done"]));
    press(rows().find((r) => r.dataset.mode === "delete")!, "Delete");
    await vi.waitFor(() => expect(said()).toEqual(["deleted Supper"]));

    for (const left of [["done Supper"], ["done Dinner"], []]) {
      press(rows()[0], "Undo");
      await vi.waitFor(() => expect(said()).toEqual(left));
    }
  });

  it("says in the notice and on each row what accepting them all could not save, and keeps focus on the line above", async () => {
    const { rows, press, list, note, bar } = await open("timeline", (ana) => [
      log("Concert", "2026-12-20", "met", [ana]), log("Dinner", "2026-12-18", "meal", [ana]), log("Call", "2026-12-15", "call", [ana])
    ], [], { Dinner: "Try later.", Call: "Not allowed." });
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    press(bar(), "Log 3");
    await vi.waitFor(() => expect(note().textContent).toContain("1 saved, 2 not saved"));
    const said = () => rows().map((r) => [r.dataset.mode, r.querySelector(".suggested-note")?.textContent]);
    await vi.waitFor(() => expect(said()).toEqual([["done", undefined], ["new", "Not saved: Try later."], ["new", "Not saved: Not allowed."]]));
    await vi.waitFor(() => expect(bar().activeElement?.textContent).toBe("Log 2"));

    press(note(), "Undo");
    await vi.waitFor(() => expect(list()).toEqual(["+Dinner", "+Call"]));
  });

  it("says nothing of a set in the workspace switched to while it was decided", async () => {
    const { server, store, rows, press, note, bar } = await open("timeline", (ana) => [log("Concert", "2026-12-20", "met", [ana]), log("Dinner", "2026-12-18", "meal", [ana])]);
    server.me.accounts.push({ id: "a2", name: "Work" });
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const { fetch } = store.api;
    let release = () => {};
    const batch = vi.fn();
    store.api.fetch = async (url, init) => {
      if (String(url).endsWith("/ai/actions/batch")) {
        batch();
        await new Promise<void>((done) => { release = done; });
      }
      return fetch(url, init);
    };
    clearNote();
    press(bar(), "Log 2");
    await vi.waitFor(() => expect(batch).toHaveBeenCalled());
    await store.switchWorkspace("a2");
    release();
    await new Promise((done) => setTimeout(done, 50));
    expect(!note() || note().hidden).toBe(true);
  });

  it("marks the Timeline tab from a tab without the log, and goes to the entry there", async () => {
    const { store, screen, rows, above } = await open("gifts", (ana) => [log("Dinner", "2026-12-18", "meal", [ana])]);
    await vi.waitFor(() => expect(placedViews(store).map((v) => [[...v.rows], [...v.tabs]])).toEqual([[[], ["Dinner"]]]));
    expect([rows(), above()]).toEqual([[], []]);
    const dot = [...screen.el.querySelectorAll("[role=tab] > [data-suggested]")];
    expect(dot.map((d) => [d.parentElement!.textContent, d.shadowRoot!.textContent])).toEqual([["Timeline", ", 1 suggestion"]]);
    placedViews(store)[0].show("Dinner");
    await vi.waitFor(() => expect(rows().map((r) => r === (r.getRootNode() as ShadowRoot).activeElement)).toEqual([true]));
  });

  it("lists every change in the answer card when the page shows only some of them, and accepts them all from there", async () => {
    const { store, server, rows, press, above } = await open("timeline", (ana) => [
      log("Dinner", "2026-12-18", "meal", [ana]), log("Call", "2026-12-15", "call", [ana]),
      { id: "k1", tool: "tasks_create", summary: "Add task “Book the wall”", arguments: { title: "Book the wall" } }
    ]);
    await vi.waitFor(() => expect([rows().length, above()]).toEqual([2, []]));
    const run = await store.api.aiRunStatus("r1");
    const card = document.createElement("div");
    document.body.append(card);
    const close = render(() => Answer({ store, nav: { go() {}, task() {}, page() {} }, route: () => "", run, latest: true, send() {}, other() {} }), card);
    onTestFinished(() => { close(); card.remove(); });

    expect(card.querySelector(".uc-label")!.textContent).toBe("3 changes");
    expect(card.querySelectorAll(".uc-items > li")).toHaveLength(3);
    press(card, "Accept 3");
    await vi.waitFor(() => expect(rows().map((r) => r.dataset.mode)).toEqual(["done", "done"]));
    const saved = server.state.records.filter((r: any) => r.collection === "interactions").map((r: any) => r.data.summary).sort();
    expect(saved).toEqual(["Call", "Dinner"]);
    expect(server.state.tasks.map((t: any) => t.title)).toContain("Book the wall");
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
