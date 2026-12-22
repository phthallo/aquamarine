// @vitest-environment jsdom
// The community Word count extension's goals: a note's `word_goal` and the
// words written today against a daily goal.
import { describe, it, expect, vi } from "vitest";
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
const communityFetch = (url: string) => {
  try {
    return Promise.resolve(new Response(readFileSync(resolve(COMMUNITY, new URL(url).pathname.replace(/^\/extensions\//, "")), "utf8"), { status: 200 }));
  } catch {
    return Promise.resolve(new Response("not here", { status: 404 }));
  }
};
const ID = "00000000-0000-4000-8000-000000000001";

async function setUp() {
  const server = fakeServer({ pages: [{ id: ID, title: "Chapter 1", body: "---\nword_goal: 10\n---\none two three", updated_at: "2026-12-19T08:00:00Z" }] });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
  await host.load();
  await host.install((await host.index()).find((e) => e.id === "word-count")!);
  await host.enable("word-count");
  await settle();
  await settle();
  const texts = async (selector: string, pageId: string | null = ID) => {
    const el = document.createElement("div");
    el.innerHTML = await host.render("word-count", "count", { route: pageId ? `page/${pageId}` : "today", pageId });
    return [...el.querySelectorAll(selector)].map((p) => p.textContent);
  };
  return { store, host, texts };
}

describe("word count goals", () => {
  it("shows a note's progress to its word_goal and today's added words against the daily goal, starting again the next day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-19T09:00:00"));
    const { store, host, texts } = await setUp();
    const write = (body: string) => store.pages.set(ID, { ...store.pages.get(ID)!, body: `---\nword_goal: 10\n---\n${body}` });
    const widget = () => texts(".ext-progress");

    write("one two three");
    expect(await widget()).toEqual(["Note goal3 / 10"]);
    await host.runCommand("word-count", "goal");
    write("one two three four five six");
    expect(await widget()).toEqual(["Note goal6 / 10", "Today3 / 250"]);
    // Deleting words takes them off today's count, not below the day's start.
    write("one");
    expect(await widget()).toEqual(["Note goal1 / 10", "Today0 / 250"]);

    vi.setSystemTime(new Date("2026-12-20T09:00:00"));
    write("one two");
    expect(await widget()).toEqual(["Note goal2 / 10", "Today0 / 250"]);
    write("one two three");
    expect(await widget()).toEqual(["Note goal3 / 10", "Today1 / 250"]);
    vi.useRealTimers();
  });

  it("counts words as the note's footer does, in the widget and over every note", async () => {
    const { store, host, texts } = await setUp();
    store.pages.set(ID, { ...store.pages.get(ID)!, body: "---\nword_goal: 10\n---\n# Two words\n\n- [ ] see [[Budget 2026|the budget]]\n- ![[floor plan.png]]" });
    expect(await texts(".ext-figure")).toEqual(["5"]);
    expect(await texts(".ext-progress")).toEqual(["Note goal5 / 10"]);
    await host.runCommand("word-count", "total");
    expect((await texts("p.muted")).at(-1)).toMatch(/^Every note: 5 words/);
  });

  it("keeps the words written today when the day started under version 1.2.0, which counted Markdown signs too", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-19T09:00:00") });
    const { store, texts } = await setUp();
    const write = (body: string) => store.pages.set(ID, { ...store.pages.get(ID)!, body });
    const settings = (latest: number) => store.write("ext_settings:a1:word-count", JSON.stringify({ dailyGoal: 250, day: "2026-12-19", start: { [ID]: 6 }, latest: { [ID]: latest } }));

    // Ten by the old count and five by the new one.
    write("- one\n- two\n- three\n- four\n- five");
    settings(10);
    expect(await texts(".ext-progress")).toEqual(["Today4 / 250"]);
    write("- one\n- two\n- three\n- four\n- five six seven");
    expect(await texts(".ext-progress")).toEqual(["Today6 / 250"]);

    vi.setSystemTime(new Date("2026-12-20T09:00:00"));
    expect(await texts(".ext-progress")).toEqual(["Today0 / 250"]);
    vi.useRealTimers();
  });

  it("says which day every note was counted, on later days too", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-19T09:00:00") });
    const { host, texts } = await setUp();
    await host.runCommand("word-count", "total");
    vi.setSystemTime(new Date("2026-12-23T09:00:00"));
    expect(await texts("p.muted", null)).toContain("Every note: 3 words on 19 Dec");
    vi.useRealTimers();
  });

  it("offers the count of every note and the daily goal in its menu, with and without a note open", async () => {
    const { host, texts } = await setUp();
    expect(await texts(".ext-more-items button")).toEqual(["Count every note", "Daily goal: off"]);
    await host.runCommand("word-count", "goal");
    expect(await texts(".ext-more-items button", null)).toEqual(["Count every note", "Daily goal: 250"]);
  });
});
