// @vitest-environment jsdom
import { describe, it, expect, vi, onTestFinished } from "vitest";
import { render } from "solid-js/web";
import { fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { WorkingNow, WorkingWidget } from "../src/screens/working_now";
import { todayTab } from "../src/needs";
import { workingMeta } from "../src/views/task_meta";
import type { Nav } from "../src/screens/shell";
import type { WidgetProps } from "../src/screens/widgets";

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const run = (id: string, title: string, more: object = {}) => ({
  kind: "run", id, writer: { kind: "ai", name: null }, title, at: minutesAgo(2), target: null, ran_on: { kind: "server" }, steps: [], step_count: 0, ...more
});

async function open(working: object[]) {
  const server = fakeServer({ working });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const el = document.body.appendChild(document.createElement("div"));
  const nav = { task: vi.fn(), page: vi.fn() };
  const dispose = render(() => <WorkingNow store={store} nav={nav as unknown as Nav} />, el);
  onTestFinished(() => { dispose(); el.remove(); store.stop(); });
  const rows = () => [...el.querySelectorAll<HTMLElement>(".uc-work")];
  return { server, el, rows, nav };
}

describe("Working now", () => {
  it("shows nothing while nothing runs", async () => {
    const { el, server } = await open([]);
    await vi.waitFor(() => expect(server.state.requests.some((r: { path: string }) => r.path === "/working")).toBe(true));
    expect(el.textContent).toBe("");
  });

  it("lists three rows with their latest steps, the rest behind +N more, and marks the task a run is on", async () => {
    const { rows, el, nav } = await open([
      run("r1", "Plan the hackathon schedule", { target: { kind: "task", id: "t1" }, steps: ["Create note “Agenda”", "Create note “Run of show”"], step_count: 5 }),
      { ...run("r2", "Lecture recap"), kind: "waiting", writer: { kind: "workflow", name: "Lecture recap" }, at: new Date(Date.now() + 60_000).toISOString(), next_at: new Date(Date.now() + 60_000).toISOString(), run_number: 2 },
      run("r3", "Third"),
      run("r4", "Fourth")
    ]);
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    const first = rows()[0];
    const texts = (el: Element) => [...el.children].map((c) => c.textContent);
    expect(texts(first.querySelector(".uc-work-what")!)).toEqual(["AI", "Plan the hackathon schedule"]);
    expect(texts(first.querySelector(".uc-work-meta")!)).toEqual(["Running", "5 changes", "2 min"]);
    expect(first.querySelector(".uc-work-earlier")!.textContent).toBe("3 earlier");
    expect([...first.querySelectorAll(".uc-work-steps li")].map((li) => li.getAttribute("aria-current"))).toEqual([null, "step"]);
    expect(workingMeta("t1")).toBe("AI is on it");
    fireEvent.click(first.querySelector(".uc-work-open")!);
    expect(nav.task).toHaveBeenCalledWith("t1");
    // A waiting session has no moving bar and says when its next run is.
    expect(rows()[1].querySelector("[role=progressbar]")).toBeNull();
    expect(rows()[1].querySelector(".uc-work-meta")!.textContent).toMatch(/^next run \d\d:\d\d$/);
    expect(el.querySelector(".working-now-more")!.textContent).toBe("+1 more");
  });

  it("stops a run on the server, drops its row and moves the focus to the next one", async () => {
    const { rows, server } = await open([run("r1", "Plan the hackathon schedule", { target: { kind: "task", id: "t1" } }), run("r2", "Second"), run("r3", "Third")]);
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    const second = rows()[1];
    const stop = rows()[0].querySelector<HTMLButtonElement>(".uc-work-stop")!;
    stop.focus();
    fireEvent.click(stop);
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    expect(server.state.working.map((r: { id: string }) => r.id)).toEqual(["r2", "r3"]);
    expect(workingMeta("t1")).toBeNull();
    // The row, not its Stop, which a second press would set off.
    expect(document.activeElement).toBe(second);
  });
});

const finished = (id: string, title: string, more: object = {}) => ({
  id, writer: { kind: "ai", name: null }, title, status: "done", at: minutesAgo(5), workflow_id: null, made: 0, waiting: 0, summary: "", ...more
});

// The widget over a server whose `/working` answer the test sets, and whose
// live stream says `ready`.
async function openWidget(ready: object, page: { items: object[]; finished: object[]; fails?: boolean }) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const server = fakeServer();
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let streams = 0;
  const asked = vi.fn();
  const send = (event: string, data: object) => controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  const fetch = (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname.replace(/^\/api\/v1/, "");
    if (path === "/live") {
      // Only the first opens.
      if (streams++) return Promise.resolve(new Response("", { status: 503 }));
      const body = new ReadableStream<Uint8Array>({ start: (c) => { controller = c; } });
      send("ready", ready);
      return Promise.resolve(new Response(body, { headers: { "Content-Type": "text/event-stream" } }));
    }
    if (path === "/working") {
      asked();
      if (page.fails) return Promise.resolve(new Response("{}", { status: 500 }));
      return Promise.resolve(new Response(JSON.stringify({ count: page.items.length, next: null, ...page }), { headers: { "Content-Type": "application/json" } }));
    }
    return server.fetch(String(url), init);
  };
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
  await store.refresh();
  store.live.open();
  const el = document.body.appendChild(document.createElement("div"));
  const nav = { go: vi.fn(), open: vi.fn() };
  const props = { store, nav, head: () => undefined, size: () => "medium" } as unknown as WidgetProps;
  const dispose = render(() => <WorkingWidget {...props} />, el);
  onTestFinished(() => {
    dispose();
    el.remove();
    store.live.close();
    store.stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  await vi.advanceTimersByTimeAsync(1000);
  expect(store.live.up).toBe(true);
  asked.mockClear();
  return { el, nav, page, asked, send, drop: () => controller.close() };
}

describe("Working now widget", () => {
  it("asks again when the stream tells of a change and at no other time, and on a timer once the stream drops", async () => {
    const { el, page, asked, send, drop } = await openWidget({ working: true }, { items: [run("r1", "First")], finished: [] });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).not.toHaveBeenCalled();

    page.items = [run("r2", "Second")];
    send("working", {});
    send("working", {});
    await vi.advanceTimersByTimeAsync(1000);
    expect(el.querySelector(".uc-work")!.textContent).toContain("Second");
    expect(asked).toHaveBeenCalledTimes(1);

    drop();
    page.items = [run("r3", "Third")];
    await vi.advanceTimersByTimeAsync(5000);
    expect(el.querySelector(".uc-work")!.textContent).toContain("Third");
  });

  it("keeps its timer when the stream doesn't send changes to running work", async () => {
    const { asked } = await openWidget({}, { items: [run("r1", "First")], finished: [] });
    await vi.advanceTimersByTimeAsync(5000);
    expect(asked).toHaveBeenCalled();
  });

  it("says that a first load failed, and keeps the last rows when a later one does", async () => {
    const { el, page, send } = await openWidget({ working: true }, { items: [], finished: [], fails: true });
    expect(el.textContent).toBe("Working now didn't load");

    page.fails = false;
    page.items = [run("r1", "First")];
    await vi.advanceTimersByTimeAsync(30_000);
    expect(el.querySelector(".uc-work")!.textContent).toContain("First");

    page.fails = true;
    send("working", {});
    await vi.advanceTimersByTimeAsync(1000);
    expect(el.querySelector(".uc-work")!.textContent).toContain("First");
  });

  it("keeps the focus in a row while its facts change", async () => {
    const { el, page, send } = await openWidget({ working: true }, { items: [run("r1", "First")], finished: [finished("f1", "Earlier")] });
    const [stop, ended] = [".uc-work-stop", ".uc-work-ended"].map((s) => el.querySelector<HTMLElement>(s)!);
    for (const [focused, count] of [[stop, 1], [ended, 2]] as const) {
      focused.focus();
      page.items = [run("r1", "First", { step_count: count })];
      page.finished = [finished("f1", "Earlier", { made: count })];
      send("working", {});
      await vi.advanceTimersByTimeAsync(1000);
      expect(el.querySelector(".uc-work-meta")!.textContent).toContain(`${count} change`);
      expect(el.querySelector(".uc-work-outcome")!.textContent).toContain(`${count} change`);
      expect(document.activeElement).toBe(focused);
    }
  });

  it("lists the runs that ended with what came of each, and opens the run or its review", async () => {
    const { el, nav } = await openWidget({ working: true }, {
      items: [],
      finished: [
        finished("f1", "Plan the week", { made: 1, waiting: 2, summary: "Planned it." }),
        finished("f2", "Lecture recap", { writer: { kind: "workflow", name: "Lecture recap" }, workflow_id: "w1", status: "failed", summary: "No model." }),
        finished("f3", "", { made: 3, summary: "Planned **four** days." })
      ]
    });
    const rows = [...el.querySelectorAll<HTMLButtonElement>(".uc-work-ended")];
    expect(rows.map((r) => [...r.children].map((c) => c.textContent))).toEqual([
      ["Plan the week", "5 min ago", "2 changes to review"],
      ["Lecture recap", "5 min ago", "Failed: No model."],
      ["AI", "5 min ago", "Planned four days."]
    ]);
    expect(el.textContent).not.toContain("Nothing running");
    fireEvent.click(rows[0]);
    expect(nav.open).toHaveBeenCalledWith("today");
    expect(todayTab()).toBe("needs");
    fireEvent.click(rows[1]);
    expect(nav.go).toHaveBeenLastCalledWith("workflows?workflow=w1");
    fireEvent.click(rows[2]);
    expect(nav.go).toHaveBeenLastCalledWith("settings/history");
  });

  it("says that a run failed even with changes to review, and names an agent its title doesn't", async () => {
    const { el } = await openWidget({ working: true }, {
      items: [],
      finished: [
        finished("f1", "Tidy tags", { status: "failed", waiting: 2, summary: "No model." }),
        finished("f2", "Weekly tidy", { writer: { kind: "agent", name: "Scout" }, workflow_id: "w1", made: 1 })
      ]
    });
    expect([...el.querySelectorAll(".uc-work-result")].map((r) => [...r.children].map((c) => c.textContent))).toEqual([
      ["Failed, 2 changes to review"],
      ["Scout", "1 change made"]
    ]);
    expect(el.querySelector(".uc-work-outcome")!.classList).toContain("failed");
  });
});
