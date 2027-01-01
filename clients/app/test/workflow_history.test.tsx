// @vitest-environment jsdom
import { beforeEach, describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { importWorkflows, openWorkflowHistory } from "../src/screens/settings/workflow_history";
import { clearUndo, redoLast, undoLast } from "../src/notify";
import type { Workflow } from "../src/types";

const now = { name: "Weekly review", instructions: "List it by project.", tool: null, tool_arguments: null, fetches: false, remote_server_ids: [], starts: [], conditions: null };
const earlier = { ...now, instructions: "List what I finished." };

// Opens the history of a workflow with one earlier version.
async function opened() {
  const server = fakeServer({ workflows: [{ id: "w1", level: "ask", enabled: true, failures: 0, last_run: null, next_run_at: null, ...now }] });
  const fetch = (async (url: string, init: RequestInit = {}) => (new URL(url).pathname.endsWith("/workflows/w1/versions")
    ? new Response(JSON.stringify([{ id: "v1", replaced_at: "2026-12-10T08:05:00.000Z", settings: earlier }]))
    : server.fetch(url, init))) as typeof globalThis.fetch;
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
  const [workflow] = await store.api.workflows();
  void openWorkflowHistory(store, workflow as Workflow, () => {});
  const restore = () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Restore this version");
  await vi.waitFor(() => expect(restore()).toBeDefined());
  return { store, instructions: () => server.state.workflows[0]?.instructions, server, restore: () => restore()! };
}
async function restored() {
  const app = await opened();
  app.restore().click();
  await vi.waitFor(() => expect(document.querySelector(".note-history")).toBeNull());
  return app;
}
const said = () => document.getElementById("note")!.textContent;

describe("workflow history", () => {
  beforeEach(() => clearUndo());

  it("undoes and redoes a restore, also after a run", async () => {
    const { server, instructions } = await restored();
    expect(instructions()).toBe(earlier.instructions);
    server.state.workflows[0].last_run = { id: "r1", status: "done", at: "2026-12-11T10:00:00Z", error: null, waiting: 0 };
    await undoLast();
    expect(instructions()).toBe(now.instructions);
    await redoLast();
    expect(instructions()).toBe(earlier.instructions);
  });

  it("keeps an edit made after a restore when the restore is undone, and one made after the undo when it is redone", async () => {
    const first = await restored();
    await first.store.api.updateWorkflow("w1", { instructions: "List what I read." });
    await undoLast();
    expect(first.instructions()).toBe("List what I read.");
    expect(said()).toContain("This was edited after the change, so undo would lose that edit. The settings from before the restore are in History.");

    const second = await restored();
    await undoLast();
    await second.store.api.updateWorkflow("w1", { name: "Friday review" });
    await redoLast();
    expect(second.instructions()).toBe(now.instructions);
    expect(said()).toContain("This was edited after the undo, so redo would lose that edit.");
  });

  it("keeps an edit from another device, shows it in the comparison, and restores on the next press", async () => {
    const { server, instructions, restore } = await opened();
    server.state.workflows[0].instructions = "List what I read.";
    restore().click();
    await vi.waitFor(() => expect(said()).toContain("Not restored: this workflow changed on another device."));
    expect(instructions()).toBe("List what I read.");
    expect(document.querySelector(".note-history-diff")!.textContent).toContain("read");
    restore().click();
    await vi.waitFor(() => expect(instructions()).toBe(earlier.instructions));
    await vi.waitFor(() => expect(document.querySelector(".note-history")).toBeNull());
    await undoLast();
    expect(instructions()).toBe("List what I read.");
  });

  it("says that the workflow was deleted when its restore is undone", async () => {
    const { store } = await restored();
    await store.api.deleteWorkflow("w1");
    await undoLast();
    expect(said()).toContain("This workflow was deleted.");
  });

  it("keeps an imported workflow edited since when the import is undone, and deletes the others", async () => {
    const server = fakeServer({ workflows: [] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    const names = () => server.state.workflows.map((w: Workflow) => w.name);
    const picker = vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (this: HTMLInputElement) {
      const text = JSON.stringify([{ name: "Weekly review", instructions: "List it." }, { name: "Link check", instructions: "Check links." }]);
      Object.defineProperty(this, "files", { value: [{ text: async () => text }] });
      this.dispatchEvent(new Event("change"));
    });
    const done = importWorkflows(store, () => {});
    const add = () => [...document.querySelectorAll("button")].find((b) => b.textContent === "Add");
    await vi.waitFor(() => expect(add()).toBeDefined());
    picker.mockRestore();
    add()!.click();
    await done;
    expect(names().sort()).toEqual(["Link check", "Weekly review"]);
    const review = (await store.api.workflows()).find((w) => w.name === "Weekly review")!;
    await store.api.updateWorkflow(review.id, { instructions: "List it by project." });
    await undoLast();
    expect(names()).toEqual(["Weekly review"]);
    expect(said()).toContain("Undone, except 1 workflow edited since.");
  });
});
