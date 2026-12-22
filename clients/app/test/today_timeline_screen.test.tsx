// @vitest-environment jsdom
import { describe, it, expect, vi, onTestFinished } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { todayScreen } from "../src/screens/today";
import { startCards } from "../src/screens/today_timeline";
import { watchWorking, working } from "../src/working";
import type { Nav } from "../src/screens/shell";

const away = { away_since: new Date(Date.now() - 9 * 3_600_000).toISOString(), held: [{ reason: "quiet", count: 2 }], waiting_for_device: 0 };
const run = (id: string, title: string) => ({ kind: "run", id, writer: { kind: "ai", name: null }, title, at: new Date().toISOString(), target: null, ran_on: { kind: "server" }, steps: [], step_count: 0 });

// Today with a server whose answers about the cards wait for `answer()`.
async function open(options: { away?: object; working?: object[] }, waits = /\/(presence\/away|activity|working)$/) {
  const server = fakeServer(options);
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  const fetch = async (url: string, init?: object) => {
    if (waits.test(new URL(url).pathname)) await held;
    return server.fetch(url, init);
  };
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fetch as typeof globalThis.fetch });
  await store.refresh();
  const show = () => {
    const screen = todayScreen(store, { openTab: vi.fn(), go: vi.fn(), open: vi.fn(), task: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    let open = true;
    const close = () => { if (open) { open = false; screen.dispose!(); screen.el.remove(); } };
    onTestFinished(close);
    const find = (selector: string) => screen.el.querySelector<HTMLElement>(selector);
    const line = () => [...screen.el.querySelectorAll("button")].find((b) => /^(Since|Working now)/.test(b.textContent));
    return { find, line, close };
  };
  onTestFinished(() => { answer(); store.stop(); });
  const asked = (path: string) => server.state.requests.filter((r: { path: string }) => r.path === path).length;
  return { server, store, answer, show, asked };
}

describe("Today's cards and timeline", () => {
  it.each([
    ["the welcome-back card", { away }, /^Since (yesterday )?\d\d:\d\d$/, ".welcome-back"],
    ["the work in progress", { working: [run("r1", "Plan the week")] }, /^Working now$/, ".working-now"]
  ])("names %s in a line when it comes after the timeline, and opens it on a press", async (_, options, words, card) => {
    const { answer, show } = await open(options);
    const { find, line } = show();
    expect(find("ol.tl")).not.toBeNull();
    answer();
    await vi.waitFor(() => expect(line()?.textContent).toMatch(words));
    expect(line()!.getAttribute("aria-label")).toMatch(words);
    expect(find(card)).toBeNull();
    line()!.click();
    expect(find(card)).not.toBeNull();
    expect(document.activeElement).toBe(find(card));
    expect(document.getElementById(find(card)!.getAttribute("aria-labelledby")!)?.textContent).toMatch(words);
    expect(line()).toBeUndefined();
  });

  it("names both late cards with the day, and announces them once", async () => {
    const { answer, show } = await open({ away, working: [run("r1", "Plan the week")] });
    const { find, line } = show();
    const said: string[] = [];
    const status = find(".today-tabs-row [role=status]")!;
    new MutationObserver(() => { if (status.textContent) said.push(status.textContent); }).observe(status, { childList: true, characterData: true, subtree: true });
    answer();
    const words = /^Since (yesterday )?\d\d:\d\d, AI working$/;
    await vi.waitFor(() => expect(line()?.textContent).toMatch(words));
    await vi.waitFor(() => expect(said).toEqual([line()!.textContent]), 2000);
    // The button says the words too.
    await vi.waitFor(() => expect(status.textContent).toBe(""), 3000);
  });

  it("moves the focus to the late work when the welcome-back card was already there", async () => {
    const { store, answer, show } = await open({ away, working: [run("r1", "Plan the week")] }, /\/working$/);
    startCards(store);
    await new Promise((r) => setTimeout(r, 50));
    const { find, line } = show();
    expect(find(".welcome-back")).not.toBeNull();
    answer();
    await vi.waitFor(() => expect(line()?.textContent).toBe("Working now"));
    line()!.click();
    expect(document.activeElement).toBe(find(".working-now"));
  });

  it("moves the focus to the Timeline tab when the line goes by itself", async () => {
    const { server, store, answer, show } = await open({ working: [run("r1", "Plan the week")] });
    const { find, line } = show();
    answer();
    await vi.waitFor(() => expect(line()).toBeDefined());
    line()!.focus();
    server.state.working = [];
    store.workWatch!.changed();
    await vi.waitFor(() => expect(line()).toBeUndefined());
    expect(document.activeElement).toBe(find("#today-tab-timeline"));
  });

  it("draws both cards with the timeline when their answers came first", async () => {
    const { store, answer, show, asked } = await open({ away, working: [run("r1", "Plan the week")] });
    startCards(store);
    answer();
    await vi.waitFor(() => expect(asked("/presence/away") + asked("/activity") + asked("/working")).toBe(3));
    await new Promise((r) => setTimeout(r, 50));
    const { find, line } = show();
    expect(find("ol.tl")).not.toBeNull();
    expect(find(".welcome-back")).not.toBeNull();
    expect(find(".working-now")).not.toBeNull();
    expect(line()).toBeUndefined();
    expect(asked("/presence/away")).toBe(1);
  });

  it("adds the row of work that starts later, and keeps the late work in the line", async () => {
    const { server, store, answer, show } = await open({ working: [run("r1", "Plan the week")] });
    const { find, line } = show();
    answer();
    await vi.waitFor(() => expect(line()?.textContent).toBe("Working now"));
    server.state.working = [run("r2", "Sort the inbox"), run("r1", "Plan the week")];
    store.workWatch!.changed();
    await vi.waitFor(() => expect(find(".working-now")?.textContent).toContain("Sort the inbox"));
    expect(find(".working-now")!.textContent).not.toContain("Plan the week");
    expect(line()?.textContent).toBe("Working now");
  });

  it("adds the row of work that starts later when a widget already shows the work", async () => {
    const { server, store, answer, show } = await open({ working: [run("r1", "Plan the week")] });
    const stop = watchWorking(store);
    onTestFinished(stop);
    startCards(store);
    answer();
    await vi.waitFor(() => expect(working(store).status).toBe("loaded"));
    await new Promise((r) => setTimeout(r, 50));
    const { find, line } = show();
    await vi.waitFor(() => expect(find(".working-now")?.textContent).toContain("Plan the week"));
    server.state.working = [run("r2", "Sort the inbox"), run("r1", "Plan the week")];
    store.workWatch!.changed();
    await vi.waitFor(() => expect(find(".working-now")?.textContent).toContain("Sort the inbox"));
    expect(line()).toBeUndefined();
  });

  it("draws the last card at once when Today opens again", async () => {
    const { answer, show } = await open({ away });
    const first = show();
    answer();
    await vi.waitFor(() => expect(first.line()).toBeDefined());
    first.close();
    const { find, line } = show();
    expect(find(".welcome-back")).not.toBeNull();
    expect(line()).toBeUndefined();
  });

  it("asks again when the last answer is from before the member was away", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => { vi.useRealTimers(); });
    const { server, answer, show, asked } = await open({});
    const first = show();
    answer();
    await vi.waitFor(() => expect(asked("/presence/away")).toBe(1));
    await new Promise((r) => setTimeout(r, 20));
    first.close();
    vi.setSystemTime(Date.now() + 9 * 3_600_000);
    server.state.away = away;
    const { find, line } = show();
    await vi.waitFor(() => expect(line()?.textContent).toMatch(/^Since/));
    expect(find(".welcome-back")).toBeNull();
  });
});
