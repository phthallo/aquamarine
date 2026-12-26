// @vitest-environment jsdom
import { describe, it, expect, beforeAll, onTestFinished, vi } from "vitest";
import { render } from "solid-js/web";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { Shell } from "../src/screens/shell";
import { preload } from "./preload";

beforeAll(() => preload("screens/today", "screens/workflows_screen"));

const start = { kind: "schedule", days: "daily", run_at: "07:00", every_hours: null, on_record: null, on_action: null };
const workflow = (over: Record<string, unknown> = {}) => ({
  id: "w1", name: "Water plants", level: "ask", enabled: true, agent_id: null, instructions: "Do it", tool: null, tool_arguments: null, fetches: false, remote_server_ids: [],
  failures: 0, last_run: null, next_run_at: null, starts: [start], conditions: null, ...over
});
const week = { done: 0, undone: 0, waiting: 0, dismissed: 0, kept: null, counted_tokens: 0, output_tokens: 0 };
const agent = { id: "g1", user_id: "g1", name: "Scout", model: null, instructions: "Find flights", yours: true, memory_page_id: null, runs_on: ["server"], workflows: [], week };
const tool = { name: "tasks_create", description: "Add a task", server_id: null, input_schema: { type: "object", properties: { title: { type: "string" }, notes: { type: "string" } }, required: ["title"] } };

async function shell(options: Record<string, unknown>) {
  const server = fakeServer({ ai: {}, workflowTools: [tool], ...options });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  location.hash = "#/today";
  const root = document.createElement("div");
  document.body.append(root);
  const dispose = render(() => <Shell store={store} />, root);
  onTestFinished(() => { dispose(); root.remove(); store.stop(); });
  const pane = () => root.querySelector<HTMLElement>(".workflows-tab:not([hidden]) .workflow-pane");
  const go = async (route: string) => {
    location.hash = `#/${route}`;
    const shown = route.split("?")[0] === "workflows" ? ".workflows-tab tbody tr" : ".today-timeline";
    await vi.waitFor(() => expect(root.querySelector(shown)).not.toBeNull(), 3000);
  };
  const button = (el: ParentNode, text: string) => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text)!;
  const openRow = async (name: string) => {
    button(root.querySelector(".workflows-tab:not([hidden])")!, name).click();
    await vi.waitFor(() => expect(pane()?.querySelector("form")).toBeTruthy());
  };
  const type = (el: HTMLInputElement | HTMLTextAreaElement, text: string) => {
    el.value = text;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  // Away to Today and back, where the screen is drawn anew.
  const leaveAndReturn = async (route: string) => {
    await go("today");
    expect(root.querySelector(".workflow-pane")).toBeNull();
    await go(route);
  };
  return { server, store, root, pane, go, button, openRow, type, leaveAndReturn };
}

describe("edits in a form whose screen the member left", () => {
  it("come back with the sources of a first step What's new", async () => {
    const steps = [{ kind: "tool", tool: "whats_new", arguments: { sources: [{ service: "gmail" }] } }, { kind: "ai", instructions: "Go" }];
    const { pane, go, openRow, type, leaveAndReturn } = await shell({ workflows: [workflow({ instructions: null, steps })] });
    await go("workflows");
    await openRow("Water plants");
    const card = () => pane()!.querySelector("[aria-label='Source 1']")!;
    const what = card().querySelectorAll("select")[1]!;
    what.value = "labels";
    what.dispatchEvent(new Event("change", { bubbles: true }));
    type(card().querySelector("input")!, "work");
    await leaveAndReturn("workflows");
    await vi.waitFor(() => expect(card().querySelector("input")!.value).toBe("work"));
    expect(pane()!.textContent).toContain("Unsaved edits");
  });

  it("stay after a save that is refused once the screen is gone, which says so in a note", async () => {
    const steps = [{ kind: "tool", tool: "whats_new", arguments: { sources: [{ service: "gmail" }] } }, { kind: "ai", instructions: "Go" }];
    const { server, pane, go, openRow, type, leaveAndReturn } = await shell({ stepRefusal: "Step 1: no", workflows: [workflow({ instructions: null, steps })] });
    await go("workflows");
    await openRow("Water plants");
    const text = () => pane()?.querySelector<HTMLTextAreaElement>("textarea");
    type(text()!, "Go on");
    let answer!: () => void;
    server.state.hold = new Promise<void>((done) => { answer = done; });
    pane()!.querySelector("form")!.requestSubmit();
    await vi.waitFor(() => expect(server.state.requests.some((r: { method: string }) => r.method === "PATCH")).toBe(true));
    server.state.hold = null;
    await leaveAndReturn("workflows");
    answer();
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toBe("Water plants wasn't saved. Step 1: no"));
    expect([text()!.value, pane()!.querySelector(".form-error")]).toEqual(["Go on", null]);
  });

  it("come back with the workflow: its time and its tool's arguments, over what changed elsewhere since", async () => {
    const { server, pane, go, button, openRow, type, leaveAndReturn } = await shell({ workflows: [workflow({ instructions: null, tool: "tasks_create", tool_arguments: { title: "Water" } })] });
    await go("workflows");
    await openRow("Water plants");
    const name = () => pane()!.querySelector<HTMLInputElement>("#workflow-name")!;
    const time = () => pane()!.querySelector<HTMLInputElement>("input[type=time]")!;
    const titled = (value: string) => [...pane()!.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")].find((i) => i.value === value);
    await vi.waitFor(() => expect(titled("Water")).toBeDefined());
    type(titled("Water")!, "Water the ferns");
    type(time(), "09:30");
    server.state.workflows[0].name = "Water everything";

    await leaveAndReturn("workflows");
    await vi.waitFor(() => expect(pane() && titled("Water the ferns")).toBeTruthy());
    expect([name().value, time().value]).toEqual(["Water everything", "09:30"]);
    const says = () => [pane()?.querySelector(".form-actions [role=status]"), pane()?.parentElement?.querySelector(".workflows-list .workflows-attention")].map((el) => el?.textContent);
    expect(says()).toEqual(["Unsaved edits", "Unsaved edits"]);

    // They still count as edits, and Discard drops them for good.
    button(pane()!, "Cancel").click();
    await vi.waitFor(() => expect(document.querySelector("[role=alertdialog], [role=dialog]")?.textContent).toContain("Discard changes?"));
    button(document.querySelector("[role=alertdialog], [role=dialog]")!, "Discard").click();
    await vi.waitFor(() => expect(pane()).toBeNull());
    await leaveAndReturn("workflows");
    await openRow("Water everything");
    expect(time().value).toBe("07:00");
  });

  it("come back in a new workflow, once", async () => {
    const { server, root, pane, go, type, leaveAndReturn } = await shell({ workflows: [workflow()] });
    await go("workflows");
    root.querySelector<HTMLButtonElement>(".workflows-new")!.click();
    await vi.waitFor(() => expect(pane()).not.toBeNull());
    type(pane()!.querySelector<HTMLInputElement>("#workflow-name")!, "Weekly shop");
    type(pane()!.querySelector<HTMLTextAreaElement>("textarea")!, "List what we need");

    await leaveAndReturn("workflows");
    await vi.waitFor(() => expect(pane()?.querySelector<HTMLInputElement>("#workflow-name")?.value).toBe("Weekly shop"));
    expect(pane()!.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("List what we need");
    pane()!.querySelector("form")!.requestSubmit();
    await vi.waitFor(() => expect(server.state.workflows.map((w: { name: string }) => w.name)).toEqual(["Water plants", "Weekly shop"]));
    await vi.waitFor(() => expect(pane()).toBeNull());

    await leaveAndReturn("workflows");
    expect(pane()).toBeNull();
  });

  it("come back in a new workflow filled from a request, though the member typed nothing", async () => {
    const { pane, go, leaveAndReturn } = await shell({ workflows: [workflow()] });
    const draft = JSON.stringify({ start: { kind: "schedule", days: "FR", run_at: "14:00" }, instructions: "List my overdue tasks" });
    await go(`workflows?draft=${encodeURIComponent(draft)}`);
    const filled = () => [pane()?.querySelector<HTMLTextAreaElement>("textarea")?.value, pane()?.querySelector<HTMLInputElement>("input[type=time]")?.value];
    await vi.waitFor(() => expect(filled()).toEqual(["List my overdue tasks", "14:00"]));

    await leaveAndReturn("workflows");
    await vi.waitFor(() => expect(filled()).toEqual(["List my overdue tasks", "14:00"]));
  });

  it("stay when the phone's Back closes the form, which the row then says", async () => {
    const { root, pane, go, openRow, type } = await shell({ agents: [agent], workflows: [workflow()] });
    for (const [route, name] of [["workflows", "Water plants"], ["workflows?tab=agents", "Scout"]] as const) {
      await go("today");
      await go(route);
      await openRow(name);
      const instructions = () => pane()!.querySelector<HTMLTextAreaElement>("textarea")!;
      type(instructions(), "Something else");
      pane()!.querySelector<HTMLButtonElement>("[aria-label=Back]")!.click();
      await vi.waitFor(() => expect(pane()).toBeNull());
      expect(document.querySelector("[role=alertdialog], [role=dialog]")).toBeNull();
      expect(root.querySelector(".workflows-tab:not([hidden]) .workflows-attention")?.textContent).toBe("Unsaved edits");
      await openRow(name);
      expect(instructions().value).toBe("Something else");
    }
  });

  it("come back with the agent, and are gone after a sign-out", async () => {
    const { store, root, pane, go, button, openRow, type, leaveAndReturn } = await shell({ agents: [agent], workflows: [workflow()] });
    await go("workflows?tab=agents");
    await openRow("Scout");
    const instructions = () => pane()?.querySelector<HTMLTextAreaElement>("textarea")?.value;
    type(pane()!.querySelector("textarea")!, "Find trains");

    // The sidebar's address names no tab.
    await leaveAndReturn("workflows");
    await vi.waitFor(() => expect(instructions()).toBe("Find trains"));
    expect(pane()!.querySelector(".form-actions [role=status]")?.textContent).toBe("Unsaved edits");
    expect(root.querySelector(".workflows-tab:not([hidden]) .workflows-attention")?.textContent).toBe("Unsaved edits");

    // The tab whose form was edited last opens.
    button(root.querySelector(".workflows-screen [role=tablist]")!, "Workflows").click();
    await openRow("Water plants");
    type(pane()!.querySelector<HTMLInputElement>("#workflow-name")!, "Water ferns");
    await leaveAndReturn("workflows");
    await vi.waitFor(() => expect(pane()?.querySelector<HTMLInputElement>("#workflow-name")?.value).toBe("Water ferns"));

    await go("today");
    store.dispatchEvent(new CustomEvent("copy-forgotten", { detail: null }));
    await go("workflows?tab=agents");
    expect(pane()).toBeNull();
    await openRow("Scout");
    expect(instructions()).toBe("Find flights");
  });
});
