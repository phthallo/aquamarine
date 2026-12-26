// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { focusScreen } from "../src/screens/focus";
import type { Nav } from "../src/screens/shell";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Buttons show their key after the label, as in "Done E".
const button = (root: ParentNode, label: string) => [...root.querySelectorAll("button")].find((b) => (b.firstChild?.textContent || "").trim() === label)!;

describe("focus screen", () => {
  it("starts a session for the picked task and finishes it as done", async () => {
    const server = fakeServer({ tasks: [{ id: "t1", title: "Write", status: "inbox", position: 1, tags: [], duration_minutes: 30 }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { go: vi.fn() } as unknown as Nav;
    const screen = focusScreen(store, nav);
    document.body.append(screen.el);

    button(screen.el, "Pick a task").click();
    (await vi.waitFor(() => document.querySelector<HTMLElement>(".palette li") ?? Promise.reject(new Error("no picker")), { timeout: 10000 })).click();
    await wait(10);
    expect(screen.el.querySelector(".focus-card h2")!.textContent).toBe("Write");
    expect(screen.el.querySelector(".meta .left")!.textContent).toBe("30 min remaining");
    expect(store.runningFocus?.id).toBe("f1");

    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true }));
    await wait(10);
    expect(screen.el.querySelector(".meta .left")!.textContent).toBe("45 min remaining");

    button(screen.el, "Done").click();
    await wait(10);
    const finish = server.state.requests.find((r) => r.path === "/focus_sessions/f1/finish")!;
    expect(finish.body).toMatchObject({ outcome: "finished", then: "done" });
    expect(store.runningFocus).toBeNull();
    expect(store.tasks.get("t1")!.status).toBe("done");
    expect(screen.el.querySelector(".history .title")!.textContent).toBe("Write");
    screen.dispose!();
  });

  it("adds subtasks to a task, and none to a subtask", async () => {
    const tasks = [{ id: "t1", title: "Pack", status: "inbox", position: 1, tags: [] }, { id: "s1", title: "Socks", status: "inbox", position: 2, tags: [], parent_id: "t1" }];
    for (const [task_id, offers] of [["t1", true], ["s1", false]] as const) {
      const server = fakeServer({ tasks });
      server.state.focusSessions.push({ id: "f1", task_id, task_title: "Pack", started_at: new Date().toISOString(), ended_at: null, planned_minutes: 25, outcome: null });
      const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
      await store.refresh();
      const screen = focusScreen(store, { go: vi.fn() } as unknown as Nav);
      document.body.append(screen.el);
      await wait(10);
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true }));
      await wait(0);
      expect(!!screen.el.querySelector("[aria-label='New subtask']")).toBe(offers);
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true }));
      await vi.waitFor(() => expect(document.querySelector(".focus-actions")?.textContent).toContain("Edit task"));
      expect(document.querySelector(".focus-actions")!.textContent!.includes("Add subtask")).toBe(offers);
      screen.dispose!();
      screen.el.remove();
    }
  });

  it("starts for the length picked on the offer card, and Auto-extend starts with auto-extend on", async () => {
    const server = fakeServer({ tasks: [{ id: "t1", title: "Write", status: "inbox", position: 1, tags: [], duration_minutes: 30 }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = focusScreen(store, { go: vi.fn() } as unknown as Nav);
    document.body.append(screen.el);
    const lengths = () => [...screen.el.querySelectorAll(".focus-lengths button")].map((b) => b.textContent);
    // "Focus length" (25 min) leads, so the 25 min preset is not repeated.
    expect(lengths()).toEqual(["25 min", "15 min", "50 min", "90 min", "Auto-extend"]);

    button(screen.el, "50 min").click();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true }));
    await wait(10);
    expect(store.runningFocus?.planned_minutes).toBe(50);
    await store.finishFocus(store.runningFocus!.id, "stopped");
    await wait(10);

    // The pick stays for the next start; L moves to the next length.
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "l", bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "l", bubbles: true }));
    expect(screen.el.querySelector(".focus-lengths [aria-pressed=true]")!.textContent).toBe("Auto-extend");
    button(screen.el, "Start focus").click();
    await wait(10);
    expect(store.runningFocus).toMatchObject({ planned_minutes: 25, auto_extend: true });
    expect(server.state.focusSessions.at(-1)).toMatchObject({ planned_minutes: 25, auto_extend: true });
    screen.dispose!();
  });
});
