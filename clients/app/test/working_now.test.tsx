// @vitest-environment jsdom
import { describe, it, expect, vi, onTestFinished } from "vitest";
import { render } from "solid-js/web";
import { fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { WorkingNow } from "../src/screens/working_now";
import { workingMeta } from "../src/views/task_meta";
import type { Nav } from "../src/screens/shell";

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

  it("lists three rows with their latest steps, the rest behind +N running, and marks the task a run is on", async () => {
    const { rows, el, nav } = await open([
      run("r1", "Plan the hackathon schedule", { target: { kind: "task", id: "t1" }, steps: ["Create note “Agenda”", "Create note “Run of show”"], step_count: 5 }),
      { ...run("r2", "Lecture recap"), kind: "waiting", writer: { kind: "workflow", name: "Lecture recap" }, at: new Date(Date.now() + 60_000).toISOString(), next_at: new Date(Date.now() + 60_000).toISOString(), run_number: 2 },
      run("r3", "Third"),
      run("r4", "Fourth")
    ]);
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    const first = rows()[0];
    expect(first.querySelector(".uc-work-what")!.textContent).toBe("AI · Plan the hackathon schedule");
    expect(first.querySelector(".uc-work-meta")!.textContent).toBe("5 changes · 2 min");
    expect(first.querySelector(".uc-work-earlier")!.textContent).toBe("3 earlier");
    expect([...first.querySelectorAll(".uc-work-steps li")].map((li) => li.getAttribute("aria-current"))).toEqual([null, "step"]);
    expect(workingMeta("t1")).toBe("AI is on it");
    fireEvent.click(first.querySelector(".uc-work-open")!);
    expect(nav.task).toHaveBeenCalledWith("t1");
    // A waiting session has no moving bar and says when its next run is.
    expect(rows()[1].querySelector("[role=progressbar]")).toBeNull();
    expect(rows()[1].querySelector(".uc-work-meta")!.textContent).toMatch(/^next run \d\d:\d\d$/);
    expect(el.querySelector(".working-now-more")!.textContent).toBe("+1 running");
  });

  it("stops a run on the server and drops its row", async () => {
    const { rows, server } = await open([run("r1", "Plan the hackathon schedule", { target: { kind: "task", id: "t1" } })]);
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    fireEvent.click(rows()[0].querySelector(".uc-work-stop")!);
    await vi.waitFor(() => expect(rows()).toHaveLength(0));
    expect(server.state.working).toEqual([]);
    expect(workingMeta("t1")).toBeNull();
  });
});
