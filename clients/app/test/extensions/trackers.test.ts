// @vitest-environment jsdom
// The community Trackers extension, run by the real host against the fake
// server: values kept one record per month, quick logging with Undo, the
// check-in in Today, goals and streaks, and deleting with Undo.
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { Store } from "../../src/store";
import { fakeServer, memoryStorage } from "../fake_server.js";
import { ExtensionHost } from "../../src/extensions/host";
import { inlineSandbox } from "../../src/extensions/sandbox";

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

// As an MCP client's trackers_add would store it. `seed` runs before the
// extension starts, as for records that synced from another device.
async function trackers(seed: (add: (collection: string, data: Record<string, unknown>) => string) => void = () => {}) {
  const server = fakeServer({});
  const add = (collection: string, data: Record<string, unknown>) => {
    const id = crypto.randomUUID();
    server.state.records.push({ id, extension_id: "trackers", collection, data, tags: [] });
    return id;
  };
  seed(add);
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
  await host.load();
  await host.install((await host.index()).find((e) => e.id === "trackers")!);
  await host.enable("trackers");
  await settle();
  await settle();
  const records = (collection: string) => server.state.records.filter((r: any) => r.extension_id === "trackers" && r.collection === collection);
  const page = async (path: string) => {
    const div = document.createElement("div");
    div.innerHTML = await host.renderView("trackers", "trackers", path);
    return div;
  };
  const act = (name: string, data: Record<string, unknown>, path = "") => host.viewAction("trackers", "trackers", name, data, path);
  return {
    server,
    host,
    records,
    add,
    page,
    act,
    values: (tracker: string) => Object.assign({}, ...records("months").filter((r: any) => r.data.tracker_id === tracker).map((r: any) => Object.fromEntries(Object.entries(r.data.values).map(([d, v]) => [`${r.data.month}-${d}`, v])))),
    undo: (outcome: Awaited<ReturnType<ExtensionHost["viewAction"]>>, path = "") => {
      const undo = (outcome.toast as { undo: { action: string; value: string } }).undo;
      return act(undo.action, { value: undo.value }, path);
    },
    offered: async () => {
      await vi.waitFor(() => settle());
      return host.trayRows("2027-03-10").map((r) => [r.id.split("-").slice(1).join("-"), r.text]);
    },
    answer: async (text: string) => {
      await host.answerTray("trackers", host.trayRows("2027-03-10")[0].id, text);
      await settle();
    }
  };
}

const today = (day: string) => vi.setSystemTime(new Date(`${day}T09:00:00`));

afterEach(() => {
  vi.useRealTimers();
});

describe("trackers extension", () => {
  it("logs with one tap into one record a month, and Undo puts the day back", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2027-03-10");
    const s = await trackers();
    const water = s.add("trackers", { name: "Water", kind: "count", unit: "glasses", goal: 8 });
    const walk = s.add("trackers", { name: "Walk", kind: "check" });

    await s.act("add_one", { value: `${water}|2027-03-10` });
    const second = await s.act("add_one", { value: `${water}|2027-03-10` });
    expect(second.toast).toMatchObject({ text: "Water: 2 glasses" });
    await s.act("toggle", { value: true, item: `${walk}|2027-03-10` });
    await s.act("log", { value: "6" }, `${water}/2027-03-09`);
    await s.act("log", { value: "5" }, `${water}/2027-02-28`);

    expect(s.values(water)).toEqual({ "2027-03-10": 2, "2027-03-09": 6, "2027-02-28": 5 });
    expect(s.values(walk)).toEqual({ "2027-03-10": 1 });
    expect(s.records("months").map((r: any) => r.data.month).sort()).toEqual(["2027-02", "2027-03", "2027-03"]);

    await s.undo(second);
    expect(s.values(water)["2027-03-10"]).toBe(1);
    const cleared = await s.act("log", { value: "" }, `${water}/2027-02-28`);
    expect(s.records("months").filter((r: any) => r.data.tracker_id === water).map((r: any) => r.data.month)).toEqual(["2027-03"]);
    await s.undo(cleared, water);
    expect(s.values(water)["2027-02-28"]).toBe(5);
  });

  it.each([
    ["count", "about 7 glasses", 7],
    ["count", "none today", 0],
    ["count", "-2", null],
    ["number", "7,5 hours", 7.5],
    ["scale", "4/5", 4],
    ["scale", "9", null],
    ["check", "yes, after lunch", 1],
    ["check", "Nope", 0],
    ["check", "maybe", null]
  ])("reads a %s check-in answer of %j as %j", async (kind, answer, expected) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2027-03-10");
    let id = "";
    const s = await trackers((add) => { id = add("trackers", { name: "Thing", kind, ask: true }); });
    expect(await s.offered()).toEqual([["20270310", "Thing today?"]]);
    await s.answer(answer);
    if (expected == null) {
      expect(s.values(id)).toEqual({});
      expect((await s.offered())[0][0]).toBe("20270310-again");
    } else {
      expect(s.values(id)).toEqual({ "2027-03-10": expected });
    }
  });

  it("asks each tracker in turn in Today and stops once today is logged", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2027-03-10");
    let sleep = "";
    let mood = "";
    const s = await trackers((add) => {
      sleep = add("trackers", { name: "Sleep", kind: "number", unit: "hours", ask: true, position: 0 });
      mood = add("trackers", { name: "Mood", kind: "scale", ask: true, question: "How was today?", position: 1 });
      add("trackers", { name: "Steps", kind: "count" });
    });

    expect(await s.offered()).toEqual([["20270310", "Sleep today (hours)?"]]);
    await s.answer("7.5");
    expect(s.values(sleep)).toEqual({ "2027-03-10": 7.5 });
    expect(await s.offered()).toEqual([["20270310", "How was today?"]]);
    await s.act("log", { value: "4" }, `${mood}/2027-03-10`);
    expect(await s.offered()).toEqual([]);
  });

  it("shows a week goal, its streak and today's total on the tracker page", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    today("2027-03-10");
    const s = await trackers();
    const run = s.add("trackers", { name: "Run", kind: "number", unit: "km", goal: 10, period: "week" });
    // Weeks from Monday: 22 Feb 12 km, 1 Mar 10 km, this week 4 km so far.
    s.add("months", { tracker_id: run, month: "2027-02", values: { "22": 6, "24": 6, "15": 3 } });
    s.add("months", { tracker_id: run, month: "2027-03", values: { "01": 5, "06": 5, "09": 4 } });

    const div = await s.page(run);
    expect(div.textContent).toContain("Number · 4 km of 10 km a week");
    const stats = [...div.querySelectorAll(".ext-stat")].map((el) => `${el.querySelector("dt")!.textContent} ${el.querySelector("dd")!.textContent}`);
    expect(stats).toEqual(["This week 4 km", "30-day total 29 km", "Streak 2 weeks"]);
  });

  it("deletes a tracker with its months, and Undo brings both back", async () => {
    const s = await trackers();
    const water = s.add("trackers", { name: "Water", kind: "count" });
    s.add("months", { tracker_id: water, month: "2027-03", values: { "10": 3 } });
    const outcome = await s.act("delete", { value: water }, water);
    expect(s.records("trackers")).toHaveLength(0);
    expect(s.records("months")).toHaveLength(0);
    await s.undo(outcome);
    expect(s.records("trackers").map((r: any) => r.id)).toEqual([water]);
    expect(s.values(water)).toEqual({ "2027-03-10": 3 });
  });
});
