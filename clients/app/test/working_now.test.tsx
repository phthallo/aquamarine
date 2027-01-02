// @vitest-environment jsdom
import { describe, it, expect, vi, onTestFinished } from "vitest";
import { render } from "solid-js/web";
import { fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { WorkingWidget } from "../src/screens/working_now";
import { cardToShow, setCardToShow, setTodayTab, todayTab } from "../src/needs";
import { workingMeta } from "../src/views/task_meta";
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
  const props = { store, nav, head: () => undefined, size: () => "full" } as unknown as WidgetProps;
  const dispose = render(() => <WorkingWidget {...props} />, el);
  onTestFinished(() => { dispose(); el.remove(); store.stop(); });
  const rows = () => [...el.querySelectorAll<HTMLElement>(".uc-work")];
  return { server, rows };
}

describe("Working now", () => {
  it("stops a run on the server, drops its row and moves the focus to the next one", async () => {
    const { rows, server } = await open([run("r1", "Plan the hackathon schedule", { target: { kind: "task", id: "t1" } }), run("r2", "Second")]);
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const second = rows()[1];
    const stop = rows()[0].querySelector<HTMLButtonElement>(".uc-work-stop")!;
    stop.focus();
    fireEvent.click(stop);
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(server.state.working.map((r: { id: string }) => r.id)).toEqual(["r2"]);
    expect(workingMeta("t1")).toBeNull();
    // The row, not its Stop, which a second press would set off.
    expect(document.activeElement).toBe(second);
  });
});

const finished = (id: string, title: string, more: object = {}) => ({
  id, writer: { kind: "ai", name: null }, title, status: "done", at: minutesAgo(5), workflow_id: null, runs: 1, made: 0, sent: 0, proposed: 0, waiting: 0, change: null, summary: "", ...more
});

describe("Conversations that wait for an answer", () => {
  it("are listed, and a discarded draft has the list read again", async () => {
    const page = { id: "p1", kind: "page", title: "Run of show", body: "", draft: true, tags: [], links: [], updated_at: minutesAgo(9) };
    const server = fakeServer({ working: [], pages: [page] });
    const list = [finished("f1", "Make a run of show", { made: 1 }), finished("f2", "Add a glaze test", { asks: true })];
    let read = 0;
    const fetch = (url: RequestInfo | URL, init?: RequestInit) => {
      if (!new URL(String(url)).pathname.endsWith("/working")) return server.fetch(String(url), init);
      read++;
      return Promise.resolve(new Response(JSON.stringify({ count: 0, items: [], next: null, finished: list }), { headers: { "Content-Type": "application/json" } }));
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const el = document.body.appendChild(document.createElement("div"));
    const props = { store, nav: {}, head: () => undefined, size: () => "full" } as unknown as WidgetProps;
    const dispose = render(() => <WorkingWidget {...props} />, el);
    onTestFinished(() => { dispose(); el.remove(); store.stop(); });
    await vi.waitFor(() => expect(el.querySelectorAll(".uc-work-title")).toHaveLength(2));
    for (const change of [() => store.archivePage("p1"), () => store.restorePage("p1")]) {
      const before = read;
      await change();
      await vi.waitFor(() => expect(read).toBeGreaterThan(before), { timeout: 2000 });
    }
  });
});

const change = (summary: string) => ({ tool: "events_update", remote: null, summary });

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
    expect(el.textContent).toBe("Working now didn't loadTry again");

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
      expect(el.querySelector(".uc-work-result")!.textContent).toContain(`${count} change`);
      expect(document.activeElement).toBe(focused);
    }
  });

  it("lists the runs that ended with what came of each, and opens the run or its review", async () => {
    const { el, nav } = await openWidget({ working: true }, {
      items: [],
      finished: [
        finished("f1", "Plan the week", { made: 1, proposed: 2, waiting: 2, change: change("Dentist: place to Harris Street") }),
        finished("f2", "Lecture recap", { writer: { kind: "workflow", name: "Lecture recap" }, workflow_id: "w1", status: "failed", summary: "No model." }),
        finished("f3", "", { made: 1, change: change("Dentist: place to Harris Street") })
      ]
    });
    const rows = [...el.querySelectorAll<HTMLButtonElement>(".uc-work-ended")];
    expect(rows.map((r) => [r.querySelector("[role=img]")!.getAttribute("aria-label"), ...[...r.children].slice(1).map((c) => c.textContent)])).toEqual([
      ["You asked", "Plan the week", "2 to review", "5 min ago", "Dentist: place to Harris Street, and 1 more"],
      ["Workflow", "Lecture recap", "Failed", "5 min ago", "No model."],
      ["You asked", "AI", "1 change", "5 min ago", "Dentist: place to Harris Street"]
    ]);
    expect(el.textContent).not.toContain("Nothing running");
    // This device holds no card with its changes, so its conversation opens.
    fireEvent.click(rows[0]);
    await vi.waitFor(() => expect(nav.go).toHaveBeenLastCalledWith("settings/history?run=f1"));
    fireEvent.click(rows[1]);
    expect(nav.go).toHaveBeenLastCalledWith("workflows?workflow=w1&run=f2");
    fireEvent.click(rows[2]);
    expect(nav.go).toHaveBeenLastCalledWith("settings/history?run=f3");
  });

  it("says that a run failed even with changes to review or only notified, and names an agent its title doesn't", async () => {
    const { el, page, send } = await openWidget({ working: true }, {
      items: [],
      finished: [
        finished("f1", "Tidy tags", { status: "failed", proposed: 2, waiting: 2, summary: "No model." }),
        finished("f2", "Weekly tidy", { writer: { kind: "agent", name: "Scout" }, workflow_id: "w1", made: 1 }),
        finished("f3", "Bin night", { sent: 2 })
      ]
    });
    const shown = () => [...el.querySelectorAll(".uc-work-ended")].map((row) => [".uc-work-result", ".uc-work-detail"].map((part) => row.querySelector(part)?.textContent));
    expect(shown()[0]).toEqual(["Failed", "No model. 2 to review"]);
    expect(shown()[2]).toEqual(["Notified you", undefined]);
    expect([...el.querySelectorAll(".uc-work-name")[1].children].map((c) => c.textContent)).toEqual(["Weekly tidy", "Scout"]);
    page.finished = [
      finished("f4", "Bin night", { sent: 1 }),
      finished("f5", "Sort inbox", { status: "failed", proposed: 1, waiting: 1, summary: "Is the server down?" }),
      finished("f6", "Pack bags", { status: "failed", proposed: 1, waiting: 1, summary: "Overloaded" })
    ];
    send("working", {});
    await vi.advanceTimersByTimeAsync(1000);
    // Those with something to review come first.
    expect(shown()).toEqual([["Failed", "Is the server down? 1 to review"], ["Failed", "Overloaded. 1 to review"], ["Notified you", undefined]]);
  });

  it("says that a run waits for an answer or that a change failed, and opens Needs you for the answer", async () => {
    const recap = { writer: { kind: "workflow", name: "Lecture recap" }, workflow_id: "w1" };
    const { el, nav } = await openWidget({ working: true }, {
      items: [],
      finished: [
        finished("f1", "Lecture recap", { ...recap, asks: true, proposed: 2, failed: 1, change: change("Create task Read") }),
        finished("f2", "Lecture recap", { ...recap, failed: 1, made: 2, change: change("Create task Write") }),
        finished("f3", "Plan the week", { failed: 1, proposed: 1, change: change("Create event Mon") })
      ]
    });
    const rows = [...el.querySelectorAll<HTMLButtonElement>(".uc-work-ended")];
    expect(rows.map((r) => [".uc-work-result", ".uc-work-detail"].map((part) => r.querySelector(part)?.textContent))).toEqual([
      ["Needs an answer", "2 to review, 1 failed. Create task Read, and 1 more"],
      ["1 to review, 1 failed", "Create event Mon"],
      ["2 changes, 1 failed", "Create task Write"]
    ]);
    setTodayTab("timeline");
    fireEvent.click(rows[0]);
    expect(nav.go).not.toHaveBeenCalled();
    expect(nav.open).toHaveBeenCalledWith("today");
    expect(todayTab()).toBe("needs");
    expect(cardToShow()).toBe("question:f1");
    setCardToShow(null);
  });
});
