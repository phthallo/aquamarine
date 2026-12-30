// @vitest-environment jsdom
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { render } from "solid-js/web";
import { fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { resultCard } from "../src/browser_task";
import { SuggestedTask } from "../src/screens/browser_task";
import { WorkingWidget } from "../src/screens/working_now";
import NeedsYou from "../src/screens/needs_you";
import { needsCount } from "../src/needs";
import { openExternal } from "../src/platform";
import type { Nav } from "../src/screens/shell";
import type { WidgetProps } from "../src/screens/widgets";
import type { AiRun, BrowserSite, BrowserTask } from "../src/types";

vi.mock("../src/platform", async (original) => ({ ...(await original<object>()), openExternal: vi.fn(async () => {}) }));

const site = (name: string, state: BrowserSite["state"], step: string | null = null): BrowserSite => ({ url: `https://${name}/`, ticked: true, state, step, site: name });
const task = (more: Partial<BrowserTask>): BrowserTask => ({
  state: "running", title: "Laptop prices", sites: [], steps: 0, step_limit: 200, waiting: [], paused_by: null, start_path: "/browser/start/b1", connected: true, ended_reason: null, ...more
});
const pay = { kind: "pay", site: "shop-a.example", label: "Place order", total: "349.00 EUR" };
const results = {
  id: "a1", run_id: "b1", tool: "notes_add_results", summary: "Add 1 result to a new canvas “Laptop prices”",
  arguments: { title: "Laptop prices", cards: ["**Laptop A**\nTotal: **349.00 EUR** (\"349,00 €\")\n\n- Price: 339.00 EUR (\"339,00 €\")\n\n[shop-a.example](<https://shop-a.example/a>), read 2026-12-22 10:00 UTC"] }
};

// The server's browser task, `b1` and `b2` once started again, over the
// usual fake. `refuse` is the status every request for it answers with.
async function setup(options: Record<string, unknown> = {}) {
  localStorage.clear();
  const server = fakeServer(options);
  server.me.user.ai_enabled = true;
  const ai = fakeAi(server, [results], { saved: true });
  const now = { status: "running", reply: "", error: null as string | null, browser: task({ state: "planning", connected: false }), actions: [] as unknown[], refuse: 0 };
  let started = 0;
  const sent: { path: string; body: unknown }[] = [];
  const fetch = async (input: unknown, init: RequestInit = {}) => {
    let id = "";
    const path = new URL(String(input)).pathname.replace(/^\/api\/v1/, "");
    if (!/^\/(browser\/tasks|ai\/runs\/b\d)/.test(path)) return ai.fetch(input as string, init);
    if (now.refuse) return new Response(JSON.stringify({ error: "no" }), { status: now.refuse, headers: { "content-type": "application/json" } });
    id = path === "/browser/tasks" ? `b${++started}` : path.match(/\/(b\d+)/)![1]!;
    if (init.method === "POST") sent.push({ path, body: init.body ? JSON.parse(String(init.body)) : null });
    if (path.endsWith("/pause")) now.browser = { ...now.browser, state: "paused", paused_by: "aquamarine" };
    return new Response(JSON.stringify({ id, conversation_id: id, prompt: "", question: null, ...now }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fetch as typeof globalThis.fetch });
  await store.refresh();
  const el = document.body.appendChild(document.createElement("div"));
  onTestFinished(() => { el.remove(); store.stop(); });
  const nav = { page: vi.fn(), task: vi.fn(), go: vi.fn() } as unknown as Nav;
  // What the event stream does as the run changes.
  const tell = (next: Partial<typeof now>) => {
    Object.assign(now, next);
    for (const told of store.runWatch) told(null);
  };
  return { store, el, nav, sent, tell };
}

const button = (label: string, root: ParentNode = document) => [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label);
const status = (el: Element) => el.querySelector("[role=status]")?.textContent;

describe("a browser task under an answer", () => {
  beforeEach(() => vi.mocked(openExternal).mockClear());

  // The device remembers what each answer's card did, so each has its own run.
  let answers = 0;
  async function suggested() {
    const at = await setup();
    const run = { id: `r${++answers}`, status: "done", actions: [] } as unknown as AiRun;
    const block = { type: "browser_task" as const, title: "Laptop prices", prompt: "Compare two laptops", sites: ["https://www.shop-a.example/x"] };
    const show = () => render(() => <SuggestedTask store={at.store} nav={at.nav} route={() => "today"} run={run} at={0} block={block} />, at.el);
    let dispose = show();
    onTestFinished(() => dispose());
    return { ...at, reopen: () => { dispose(); dispose = show(); } };
  }

  it("starts nothing until Start, and keeps a cancelled one cancelled", async () => {
    const { el, sent, reopen } = await suggested();
    expect(el.textContent).toContain("shop-a.example");
    expect(sent).toEqual([]);
    fireEvent.click(button("Cancel", el)!);
    reopen();
    expect(el.textContent).toBe("Cancelled “Laptop prices”Start again");
    expect(sent).toEqual([]);
    fireEvent.click(button("Start again", el)!);
    await vi.waitFor(() => expect(status(el)).toBe("Finding sites"));
  });

  it("starts the task, opens its tab, follows its sites and adds its results", async () => {
    const { el, sent, tell, reopen, store } = await suggested();
    fireEvent.click(button("Start", el)!);
    await vi.waitFor(() => expect(status(el)).toBe("Finding sites"));
    expect(sent).toEqual([{ path: "/browser/tasks", body: { prompt: "Compare two laptops", sites: ["https://www.shop-a.example/x"] } }]);

    tell({ browser: task({ state: "ready", connected: false, sites: [site("shop-a.example", null)] }) });
    await vi.waitFor(() => expect(button("Open browser", el)).toBeTruthy());
    fireEvent.click(button("Open browser", el)!);
    expect(openExternal).toHaveBeenCalledWith("https://s/browser/start/b1");

    tell({ browser: task({ sites: [site("shop-a.example", "done", "Read the page"), site("shop-b.example", "waiting", "Filled in a field"), { ...site("off.example", null), ticked: false }], waiting: [pay] }) });
    await vi.waitFor(() => expect(status(el)).toBe("Waiting for you in the Task tabPay on shop-a.example: “Place order”, 349.00 EUR"));
    expect(el.textContent).toContain("1 of 2 sites");
    expect([...el.querySelectorAll(".browser-site")].map((r) => r.textContent)).toEqual(["shop-a.exampleRead the pageDone", "shop-b.exampleFilled in a fieldNeeds you"]);
    // The approval belongs to the browser's tab.
    expect([...el.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Pause", "Stop"]);

    fireEvent.click(button("Pause", el)!);
    await vi.waitFor(() => expect(status(el)).toContain("Paused. Resume in the Task tab"));
    expect(button("Open browser", el)).toBeUndefined();
    // The member closed the tab after pausing.
    tell({ browser: task({ state: "paused", paused_by: "aquamarine", connected: false }) });
    await vi.waitFor(() => expect(status(el)).toBe("Paused. The Task tab isn't connected"));
    fireEvent.click(button("Open browser", el)!);
    expect(openExternal).toHaveBeenCalledTimes(2);

    // The started task is found again after a reload of the screen.
    reopen();
    tell({ status: "done", reply: "Laptop A costs the least.", browser: task({ state: "ended", ended_reason: "finished" }), actions: [{ ...results, status: "proposed" }] });
    await vi.waitFor(() => expect(el.querySelector(".browser-result")?.textContent).toBe("Laptop APrice: 339.00 EURshop-a.example349.00 EUR"));
    fireEvent.click(button("Add to canvas", el)!);
    await vi.waitFor(() => expect(el.textContent).toContain("Added to Laptop prices"));
    expect(store.ai.proposals).toEqual([]);
  });

  it("shows why a task failed, and starts it again as a new one", async () => {
    const { el, sent, tell } = await suggested();
    fireEvent.click(button("Start", el)!);
    await vi.waitFor(() => expect(status(el)).toBe("Finding sites"));
    tell({ status: "failed", error: "The model stopped answering", browser: task({ state: "ended", ended_reason: "failed" }) });
    await vi.waitFor(() => expect(el.querySelector("[role=alert]")?.textContent).toBe("The model stopped answering"));
    expect(button("Stop", el)).toBeUndefined();
    tell({ status: "running", error: null, browser: task({ state: "planning", connected: false }) });
    fireEvent.click(button("Start again", el)!);
    await vi.waitFor(() => expect(status(el)).toBe("Finding sites"));
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    tell({ browser: task({}) });
    await vi.waitFor(() => expect(button("Pause", el)).toBeTruthy());
    fireEvent.click(button("Pause", el)!);
    await vi.waitFor(() => expect(sent.at(-1)!.path).toBe("/browser/tasks/b2/pause"));
    tell({ status: "done", reply: "Found nothing.", browser: task({ state: "ended", ended_reason: "finished" }) });
    await vi.waitFor(() => expect(status(el)).toBe("Found nothing."));
    expect(button("Start again", el)).toBeUndefined();
  });

  it("starts a task again when it ran out of time with no results", async () => {
    const { el, sent, tell } = await suggested();
    fireEvent.click(button("Start", el)!);
    await vi.waitFor(() => expect(status(el)).toBe("Finding sites"));
    tell({ status: "done", reply: "Paused for more than a day.", browser: task({ state: "ended", ended_reason: "paused_too_long" }) });
    await vi.waitFor(() => expect(button("Start again", el)).toBeTruthy());
    fireEvent.click(button("Start again", el)!);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
  });

  it("says when the server can't be reached, and when the task was deleted", async () => {
    const { el, store, tell } = await suggested();
    fireEvent.click(button("Start", el)!);
    await vi.waitFor(() => expect(status(el)).toBe("Finding sites"));
    // One failed request says nothing yet.
    const asked = vi.spyOn(store.api, "aiRunStatus");
    tell({ refuse: 503 });
    await vi.waitFor(() => expect(asked.mock.settledResults[0]?.type).toBe("rejected"));
    expect(status(el)).toBe("Finding sites");
    tell({});
    await vi.waitFor(() => expect(status(el)).toBe("Can't reach the server"));
    tell({ refuse: 0 });
    await vi.waitFor(() => expect(status(el)).toBe("Finding sites"));
    tell({ refuse: 404 });
    await vi.waitFor(() => expect(el.textContent).toBe("This task was deleted"));
  });
});

// The Markdown is the server's (aquamarine-core's browser_task/results.rs).
describe("a result card", () => {
  it("reads the name, total, parts and page, without their sources", () => {
    expect(resultCard("**Laptop \\*A\\***\nTotal, added up: **49.90 EUR**\n\n- Price: 45.00 EUR (\"45,00 €\")\n- Shipping: not found. The page \\[old\\] hides it\n\n[shop-a.example](<https://shop-a.example/a>), read 2026-12-22 10:00 UTC")).toEqual({
      name: "Laptop *A*", total: "49.90 EUR", parts: ["Price: 45.00 EUR", "Shipping: not found. The page [old] hides it"], link: { text: "shop-a.example", url: "https://shop-a.example/a" }
    });
  });

  it("links to web pages only", () => {
    expect(resultCard("**A**\n\n[a](<javascript:alert(1)>), read now").link).toBeNull();
  });
});

describe("a browser task elsewhere", () => {
  const waiting = task({ sites: [site("shop-a.example", "done", "Read the page"), site("shop-b.example", "waiting", "Filled in a field")], waiting: [pay] });

  it("shows its site and step in Working now, and opens beside the screen", async () => {
    const { el, store, nav } = await setup({ working: [{
      kind: "run", id: "b1", writer: { kind: "ai", name: null }, title: "Laptop prices", at: new Date().toISOString(), target: null, ran_on: { kind: "server" }, steps: [], step_count: 0, browser: waiting
    }] });
    const props = { store, nav, head: () => undefined, size: () => "full" } as unknown as WidgetProps;
    onTestFinished(render(() => <WorkingWidget {...props} />, el));
    await vi.waitFor(() => expect(el.querySelector(".uc-work-steps li")?.textContent).toBe("shop-b.example: Filled in a field"));
    expect(el.querySelector(".uc-work-meta")!.textContent).toContain("needs you");
    expect(el.querySelector("[role=progressbar]")).toBeNull();
    fireEvent.click(el.querySelector(".uc-work-open")!);
    await vi.waitFor(() => expect(document.querySelector("[role=dialog] .browser-task-view")).not.toBeNull());
    fireEvent.click(document.querySelector("[role=dialog] .uc-sheet-close")!);
    await vi.waitFor(() => expect(document.querySelector("[role=dialog]")).toBeNull());
  });

  it("counts in Needs you, which says what waits and offers no approval", async () => {
    const { el, store, nav } = await setup({ needs: [{ kind: "browser", id: "b1", at: new Date().toISOString(), browser: waiting }] });
    await store.ai.loadProposals();
    onTestFinished(render(() => <NeedsYou store={store} nav={nav} />, el));
    await vi.waitFor(() => expect(el.textContent).toContain("Pay on shop-a.example: “Place order”, 349.00 EUR"));
    // The waiting task, and the results of another.
    expect(needsCount(store)).toBe(2);
    const card = [...el.querySelectorAll("[data-need]")].find((c) => c.textContent!.includes("Pay on"))!;
    expect([...card.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Open task"]);
    // The results a finished task proposes are read before they are added.
    fireEvent.click([...el.querySelectorAll(".needs-row")].at(-1)!);
    await vi.waitFor(() => expect(el.querySelector(".browser-result-name")?.textContent).toBe("Laptop A"));
  });
});
