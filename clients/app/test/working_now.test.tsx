// @vitest-environment jsdom
import { describe, it, expect, vi, onTestFinished } from "vitest";
import { render } from "solid-js/web";
import { fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { WorkingWidget } from "../src/screens/working_now";
import { questionToShow, setQuestionToShow, setTodayTab, todayTab } from "../src/needs";
import { workingMeta } from "../src/views/task_meta";
import type { WidgetProps } from "../src/screens/widgets";

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const run = (id: string, title: string, more: object = {}) => ({
  kind: "run", id, writer: { kind: "ai", name: null }, title, at: minutesAgo(2), target: null, ran_on: { kind: "server" }, steps: [], step_count: 0, ...more
});

async function open(working: object[], pages: object[] = []) {
  const server = fakeServer({ working, pages });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const el = document.body.appendChild(document.createElement("div"));
  const nav = { task: vi.fn(), page: vi.fn() };
  const props = { store, nav, head: () => undefined, size: () => "full" } as unknown as WidgetProps;
  const dispose = render(() => <WorkingWidget {...props} />, el);
  onTestFinished(() => { dispose(); el.remove(); store.stop(); });
  const rows = () => [...el.querySelectorAll<HTMLElement>(".uc-work")];
  return { server, el, rows, nav };
}

describe("Working now", () => {
  it("lists the runs with their latest step, the rest behind +N more, and marks the task a run is on", async () => {
    const { rows, el, nav } = await open([
      run("r1", "Plan the hackathon schedule", { target: { kind: "task", id: "t1" }, steps: ["Create note “Agenda”", "Edit “2026-12-18”: − 1 line"], step_count: 5 }),
      { ...run("r2", "Lecture recap"), kind: "waiting", writer: { kind: "workflow", name: "Lecture recap" }, at: new Date(Date.now() + 60_000).toISOString(), next_at: new Date(Date.now() + 60_000).toISOString(), run_number: 2, target: { kind: "note", id: "p1" } },
      run("r3", "Third"),
      run("r4", "Fourth")
    ], [{ id: "p1", kind: "page", title: "2026-12-18", body: "", tags: [], links: [], updated_at: minutesAgo(9) }]);
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const first = rows()[0];
    const texts = (el: Element) => [...el.children].map((c) => c.textContent);
    expect(first.querySelector("[role=img]")!.getAttribute("aria-label")).toBe("You asked");
    expect(first.querySelector(".uc-work-name")!.textContent).toBe("Plan the hackathon schedule");
    expect(first.lastElementChild!.textContent).toBe("Running");
    expect(texts(first.querySelector(".uc-work-meta")!)).toEqual(["5 changes", "2 min"]);
    expect(texts(first.querySelector(".uc-work-steps")!)).toContainEqual(expect.stringMatching(/^Edit “18 Dec[^”]*”: − 1 line$/));
    expect(workingMeta("t1")).toBe("AI is on it");
    fireEvent.click(first.querySelector(".uc-work-open")!);
    expect(nav.task).toHaveBeenCalledWith("t1");
    // A daily note is named as its day.
    expect(rows()[1].querySelector(".uc-work-name")!.textContent).toMatch(/^18 Dec/);
    // A waiting session has no moving bar and says when its next run is.
    expect(rows()[1].querySelector("[role=progressbar]")).toBeNull();
    expect(rows()[1].querySelector(".uc-work-meta")!.textContent).toMatch(/^next run \d\d:\d\d$/);
    expect(el.querySelector(".working-now-more")!.textContent).toBe("+2 more");
  });

  it("shows what a run is doing now in place of its last change, and always a line", async () => {
    const { rows } = await open([
      run("r1", "Plan the hackathon schedule", { steps: ["Create note “Agenda”"], step_count: 1, step: "Searching Gmail" }),
      run("r2", "Just started")
    ]);
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const steps = (row: Element) => [...row.querySelectorAll(".uc-work-steps li")].map((li) => li.textContent);
    expect(rows().map(steps)).toEqual([["Searching Gmail…"], ["Working…"]]);
    expect(rows()[0].querySelector(".uc-work-meta")!.textContent).toContain("1 change");
  });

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
  it("stand above the finished ones, and a discarded draft has the list read again", async () => {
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
    const lines = () => [...el.querySelectorAll(".uc-work-title, .widget-heading")].map((e) => e.textContent);
    await vi.waitFor(() => expect(lines()).toEqual(["Add a glaze test", "Recently finished", "Make a run of show"]));
    for (const change of [() => store.archivePage("p1"), () => store.restorePage("p1")]) {
      const before = read;
      await change();
      await vi.waitFor(() => expect(read).toBeGreaterThan(before), { timeout: 2000 });
    }
  });
});

const change = (summary: string) => ({ tool: "update_event", remote: null, summary });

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
  it("names a changed field in words, on a running row and a finished one", async () => {
    const summary = "Change task “return the folding table”: project id";
    const { el } = await openWidget({ working: true }, { items: [run("r1", "First", { steps: [summary], step_count: 1 })], finished: [finished("f1", "Earlier", { made: 1, change: { ...change(summary), tool: "tasks_update" } })] });
    for (const row of [".uc-work-steps", ".uc-work-ended"]) expect(el.querySelector(row)!.textContent).toMatch(/Change task “return the folding table”: project$/);
  });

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
      expect(el.querySelector(".uc-work-result")!.textContent).toContain(`${count} change`);
      expect(document.activeElement).toBe(focused);
    }
  });

  it("keeps the focus in a conversation's finished row when it runs again and moves to the top", async () => {
    const chat = (id: string, title: string) => finished(id, title, { group_id: "c1", made: 1 });
    const other = finished("f2", "Other", { group_id: "f2" });
    const { el, page, send } = await openWidget({ working: true }, { items: [], finished: [other, chat("f1", "Plan the week")] });
    const row = el.querySelectorAll<HTMLElement>(".uc-work-ended")[1];
    row.focus();
    page.finished = [chat("f3", "And Sunday"), other];
    send("working", {});
    await vi.advanceTimersByTimeAsync(1000);
    expect(el.querySelector(".uc-work-ended")!.textContent).toContain("And Sunday");
    expect(el.querySelector(".uc-work-ended")).toBe(row);
    expect(document.activeElement).toBe(row);
  });

  it("gives the focus to a session's new row when a run after a quiet one makes a change", async () => {
    const session = (id: string, more: object = {}) => finished(id, "People pages", { group_id: "s1", writer: { kind: "workflow", name: "People pages" }, workflow_id: "w1", ...more });
    const other = finished("f2", "Other", { group_id: "f2" });
    const { el, page, send } = await openWidget({ working: true }, { items: [], finished: [session("f1"), other] });
    el.querySelector<HTMLElement>(".uc-work-ended")!.focus();
    page.finished = [session("f3", { made: 1 }), other];
    send("working", {});
    await vi.advanceTimersByTimeAsync(1000);
    expect(document.activeElement!.textContent).toContain("People pages");
    expect(document.activeElement!.textContent).toContain("1 change");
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
    fireEvent.click(rows[0]);
    expect(nav.open).toHaveBeenCalledWith("today");
    expect(todayTab()).toBe("needs");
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
    expect(shown()).toEqual([["Notified you", undefined], ["Failed", "Is the server down? 1 to review"], ["Failed", "Overloaded. 1 to review"]]);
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
      ["2 changes, 1 failed", "Create task Write"],
      ["1 to review, 1 failed", "Create event Mon"]
    ]);
    setTodayTab("timeline");
    fireEvent.click(rows[0]);
    expect(nav.go).not.toHaveBeenCalled();
    expect(nav.open).toHaveBeenCalledWith("today");
    expect(todayTab()).toBe("needs");
    expect(questionToShow()).toBe("f1");
    setQuestionToShow(null);
  });

  it("says that a change waits for a device, and that a failed run is tried again", async () => {
    const { el } = await openWidget({ working: true }, {
      items: [],
      finished: [
        finished("f1", "Tidy notes", { made: 2, saving: 1, change: change("Edit note Plan") }),
        finished("f2", "Lecture recap", { status: "failed", retrying: true, summary: "529 overloaded" })
      ]
    });
    const rows = [...el.querySelectorAll<HTMLElement>(".uc-work-ended")];
    expect(rows.map((r) => [r.dataset.tone, r.querySelector(".uc-work-result")?.textContent, r.querySelector(".uc-work-detail")?.textContent])).toEqual([
      [undefined, "Waiting for a device", "Edit note Plan, and 1 more"],
      ["review", "Tries again in 5 min", "529 overloaded"]
    ]);
  });

  it("keeps a failed change in the result", async () => {
    const failed = { failed: 1, change: change("Create task Write") };
    const { el } = await openWidget({ working: true }, {
      items: [],
      finished: [
        finished("f1", "Plan the week", failed), finished("f2", "Tidy tags", { ...failed, made: 3 }), finished("f3", "Bin night", { ...failed, made: 1, status: "stopped" })
      ]
    });
    const rows = [...el.querySelectorAll<HTMLButtonElement>(".uc-work-ended")];
    expect(rows.map((r) => [r.dataset.tone, r.querySelector(".uc-work-result")?.textContent, r.querySelector(".uc-work-detail")?.textContent])).toEqual([
      ["failed", "1 failed", "Create task Write"],
      ["failed", "3 changes, 1 failed", "Create task Write"],
      ["failed", "1 change, 1 failed", "Stopped. Create task Write"]
    ]);
  });

  it("gives a workflow's runs that left nothing one row for each result, which keeps the focus when it runs again", async () => {
    const people = (id: string, runs: number, more: object = {}) => finished(id, "People pages", { writer: { kind: "workflow", name: "People pages" }, workflow_id: "w1", runs, ...more });
    const kinds = [{}, { status: "failed", summary: "No model." }, { undone: 2 }, { dismissed: 1, undone: 1 }];
    const { el, page, send } = await openWidget({ working: true }, { items: [], finished: kinds.map((more, i) => people(`f${i}`, 3, more)) });
    // As many rows as the server sends, which the widget cuts to three.
    fireEvent.click([...el.querySelectorAll("button")].find((b) => b.textContent === "Show all")!);
    const rows = [...document.querySelectorAll<HTMLElement>(".working-sheet .uc-work-ended")];
    expect(rows.map((r) => r.querySelector(".uc-work-result")!.textContent)).toEqual(["No changes", "Failed", "Undone", "Dismissed"]);
    for (const [i, row] of rows.entries()) {
      const runs = 4 + i;
      row.focus();
      page.finished = kinds.map((more, k) => people(`f${runs}${k}`, runs, more));
      send("working", {});
      await vi.advanceTimersByTimeAsync(1000);
      expect(row.textContent).toContain(`${runs} runs`);
      expect(document.activeElement).toBe(row);
    }
    // The shared afterEach closes the sheet and waits on a real timer.
    vi.useRealTimers();
  });

  it("keeps the focus in a finished row when work starts, and gives it to the running row where no finished one fits", async () => {
    // Each element is 300px wide and as tall as its case says, or 0 while hidden.
    let height = 400;
    const sizes = new Set<() => void>();
    vi.stubGlobal("ResizeObserver", class {
      constructor(private cb: () => void) {}
      observe(el: HTMLElement) {
        el.getBoundingClientRect = () => ({ width: 300, height: el.closest("[hidden]") ? 0 : el.matches(".working-widget") ? height : 60 }) as DOMRect;
        sizes.add(this.cb);
        queueMicrotask(this.cb);
      }
      disconnect() { sizes.delete(this.cb); }
    });
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const { el, page, send } = await openWidget({ working: true }, { items: [], finished: [finished("f1", "Earlier")] });
    // The stylesheet's heights, which jsdom doesn't load.
    for (const name of ["--btn-h-sm", "--uc-ended-one", "--uc-ended-two"]) el.querySelector<HTMLElement>(".working-widget")!.style.setProperty(name, "30px");
    const row = el.querySelector<HTMLElement>(".uc-work-ended")!;
    row.focus();
    page.items = [run("r1", "First")];
    send("working", {});
    await vi.advanceTimersByTimeAsync(1000);
    expect(el.querySelector(".uc-work")).not.toBeNull();
    expect(document.activeElement).toBe(row);
    sizes.forEach((measure) => measure());
    expect(document.activeElement).toBe(row);
    height = 90;
    sizes.forEach((measure) => measure());
    await vi.advanceTimersByTimeAsync(0);
    expect(document.activeElement).toBe(el.querySelector(".uc-work"));
  });
});
