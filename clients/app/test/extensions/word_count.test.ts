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

describe("word count goals", () => {
  it("shows a note's progress to its word_goal and today's added words against the daily goal, starting again the next day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-19T09:00:00"));
    const server = fakeServer({ pages: [{ id: ID, title: "Chapter 1", body: "---\nword_goal: 10\n---\none two three", updated_at: "2026-12-19T08:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const host = new ExtensionHost(store, { fetch: communityFetch as typeof fetch, sandbox: inlineSandbox });
    await host.load();
    await host.install((await host.index()).find((e) => e.id === "word-count")!);
    await host.enable("word-count");
    await settle();
    await settle();
    const write = (body: string) => store.pages.set(ID, { ...store.pages.get(ID)!, body: `---\nword_goal: 10\n---\n${body}` });
    const widget = async () => {
      const el = document.createElement("div");
      el.innerHTML = await host.render("word-count", "count", { route: `page/${ID}`, pageId: ID });
      return [...el.querySelectorAll(".ext-progress")].map((p) => p.textContent);
    };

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
});
