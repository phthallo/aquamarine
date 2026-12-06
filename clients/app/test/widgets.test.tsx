// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render } from "@solidjs/testing-library";
import { Dynamic } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { widgetByKind } from "../src/screens/widgets";
import type { Nav } from "../src/screens/shell";

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));

async function mountWidget(kind: string, options: Record<string, unknown>, config: Record<string, unknown> = {}) {
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fakeServer(options).fetch });
  await store.refresh();
  const nav = { openTab: vi.fn(), go: vi.fn(), open: vi.fn(), task: vi.fn(), routine: vi.fn() } as unknown as Nav;
  const { container, unmount } = render(() => (
    <Dynamic component={widgetByKind(kind)!.component} store={store} nav={nav} config={{ kind, ...config }}
      view={() => ({ route: "today", pageId: null })} tools={{ save: () => {} }} size={() => "full" as const} head={() => undefined} />
  ));
  await wait();
  return { store, nav, container, done: () => { unmount(); store.stop(); } };
}

afterEach(() => { document.body.innerHTML = ""; vi.useRealTimers(); });

describe("routine widget", () => {
  const steps = [{ id: "s1", name: "Stretch", estimated_seconds: 300 }, { id: "s2", name: "Coffee", estimated_seconds: 600 }];
  const mountRoutine = (routine: Record<string, unknown>) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-03T07:00:00Z") });
    return mountWidget("routine", { preferences: { timezone: "UTC", time_format: "24h" }, routines: [{ id: "r1", name: "Morning", ...routine }] }, { routine_id: "r1" });
  };

  it("times each step from now, opens the routine from the list and starts it from Start", async () => {
    const { nav, container, done } = await mountRoutine({ steps, predicted_seconds: 900 });
    expect([...container.querySelectorAll(".tl-row")].map((r) => [r.querySelector("time")!.textContent, r.querySelector(".tl-title")!.textContent])).toEqual([["07:00", "Stretch"], ["07:05", "Coffee"]]);
    expect(container.querySelector(".routine-foot")!.textContent).toContain("Done around 07:15");
    container.querySelector<HTMLAnchorElement>(".routine-open")!.click();
    expect(nav.routine).toHaveBeenCalledWith("r1");
    [...container.querySelectorAll("button")].find((b) => b.textContent === "Start")!.click();
    expect(nav.routine).toHaveBeenCalledWith("r1", true);
    done();
  });

  it.each([
    ["misses its finish time", "07:10", "Finishes after 07:10"],
    ["makes its finish time", "07:15", "Done around 07:15"],
    ["is past today's finish time", "06:30", "Done around 07:15"]
  ])("says when starting now %s", async (_name, finishBy, footer) => {
    const { container, done } = await mountRoutine({ steps, predicted_seconds: 900, finish_by: finishBy });
    expect(container.querySelector(".routine-foot")!.textContent).toContain(footer);
    done();
  });

  it("offers to add a step instead of Start when the routine has none", async () => {
    const { nav, container, done } = await mountRoutine({ steps: [] });
    expect([...container.querySelectorAll("button")].some((b) => b.textContent === "Start")).toBe(false);
    [...container.querySelectorAll("a")].find((a) => a.textContent === "Add a step")!.click();
    expect(nav.routine).toHaveBeenCalledWith("r1");
    done();
  });
});

describe("projects widget", () => {
  it("lists active projects with their open tasks", async () => {
    const { nav, container, done } = await mountWidget("projects", {
      projects: [
        { id: "pr1", name: "Garden", color: "green", keyword: null, archived_at: null, position: 1 },
        { id: "pr2", name: "Old", color: "gray", keyword: null, archived_at: "2026-10-01T00:00:00Z", position: 2 }
      ],
      tasks: [
        { id: "t1", title: "Dig", status: "planned", project_id: "pr1", tags: [] },
        { id: "t2", title: "Seed", status: "inbox", project_id: "pr1", tags: [] },
        { id: "t3", title: "Plan", status: "done", project_id: "pr1", completed_at: "2026-11-01T10:00:00Z", tags: [] }
      ]
    });
    expect([...container.querySelectorAll("a")].map((a) => a.textContent)).toEqual(["Garden2 open"]);
    container.querySelector("a")!.click();
    expect(nav.open).toHaveBeenCalledWith("project/pr1");
    done();
  });

  it("offers to make a project when there are none", async () => {
    const { container, done } = await mountWidget("projects", {});
    expect(container.querySelector(".empty")?.textContent).toContain("No projects yet");
    [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "New project")!.click();
    await wait();
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
    done();
  });
});
