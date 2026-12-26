// @vitest-environment jsdom
import { describe, it, expect, vi, onTestFinished } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { workflowsScreen } from "../src/screens/workflows_screen";
import { undoLast } from "../src/notify";
import { markDemo } from "../src/extensions/hosts";
import type { Nav } from "../src/screens/shell";
import { costText, type Agent } from "../src/agents";
import index from "../../../community/agents/index.json";

const week = { done: 0, undone: 0, waiting: 0, dismissed: 0, kept: null, counted_tokens: 0, output_tokens: 0 };
const agent = (over: Partial<Agent> = {}): Agent => ({ id: "g1", name: "Link gardener", model: "llama3", memory_page_id: "p1", runs_on: ["server"], workflows: [], week, ...over });
const workflow = (over: Record<string, unknown> = {}) => ({
  id: "w1", name: "Distill notes", level: "ask", enabled: true, agent_id: "g1", instructions: "Do it", tool: null, tool_arguments: null, fetches: false, remote_server_ids: [],
  failures: 0, last_run: null, next_run_at: null, starts: [], conditions: null, ...over
});

// `listed`: what the answer with the workflows waits for.
async function open(query: string, { listed, demo, ...options }: Record<string, unknown> & { listed?: Promise<void>; demo?: boolean } = {}) {
  const server = fakeServer({ ai: {}, ...options });
  const fetch = (async (url: string, init: RequestInit = {}) => {
    if (new URL(url).pathname.endsWith("/api/v1/workflows")) await listed;
    return server.fetch(url, init);
  }) as typeof globalThis.fetch;
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
  await store.refresh();
  if (demo) markDemo(store);
  const nav = { go: vi.fn(), replace: vi.fn() };
  const screen = workflowsScreen(store, nav as unknown as Nav, query);
  document.body.append(screen.el);
  onTestFinished(() => { screen.dispose?.(); screen.el.remove(); store.stop(); });
  const tab = () => screen.el.querySelector<HTMLElement>(".workflows-tab:not([hidden])")!;
  const row = (name: string) => [...tab().querySelectorAll<HTMLElement>("tbody tr")].find((r) => r.querySelector(".workflows-name")?.firstElementChild?.textContent === name)!;
  const button = (el: ParentNode, text: string) => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text)!;
  const sent = (method: string, path: string) => server.state.requests.filter((r: { method: string; path: string }) => r.method === method && r.path === path).map((r: { body?: unknown }) => r.body);
  return { server, nav, screen, el: screen.el, tab, row, button, sent };
}

describe("Workflows and agents", () => {
  it("offers Suggest for a workflow that kept under half, not for one with too few decided, and Undo puts the level back", async () => {
    const { row, button, sent } = await open("", {
      agents: [agent()],
      workflows: [workflow({ week: { done: 4, dismissed: 2, kept: 33 } }), workflow({ id: "w2", name: "Quiet", week: { done: 1, dismissed: 0, kept: 0 } })]
    });
    await vi.waitFor(() => expect(row("Distill notes")).toBeDefined());
    const level = () => row("Distill notes").querySelector(".workflows-level")!.textContent;
    expect(row("Distill notes").textContent).toContain("33% kept");
    expect(row("Quiet").textContent).not.toContain("kept");
    button(row("Distill notes"), "Lower to Suggest").click();
    await vi.waitFor(() => expect(level()).toBe("Suggest"));
    expect(button(row("Distill notes"), "Lower to Suggest")).toBeUndefined();
    await undoLast();
    await vi.waitFor(() => expect(level()).toBe("Ask"));
    expect(sent("PATCH", "/workflows/w1")).toEqual([{ level: "suggest" }, { level: "ask" }]);
  });

  it("says what each workflow runs with, and finds workflows by an agent's name", async () => {
    const { tab, row } = await open("", {
      agents: [agent()],
      workflows: [workflow(), workflow({ id: "w2", name: "Plain", agent_id: null }), workflow({ id: "w3", name: "Tool", agent_id: "g1", instructions: null, tool: "tasks_create" })]
    });
    await vi.waitFor(() => expect(row("Distill notes")?.querySelector(".workflows-with")!.textContent).toBe("Link gardener"));
    expect(["Plain", "Tool"].map((name) => row(name).querySelector(".workflows-with")!.textContent)).toEqual(["Default model", "No AI"]);
    const search = tab().querySelector<HTMLInputElement>("input[type=search]")!;
    search.value = "gardener";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect([...tab().querySelectorAll("tbody tr .gview-open")].map((b) => b.textContent)).toEqual(["Distill notes"]);
  });

  it("opens an agent with its week, cost, note and workflows, and a workflow opens from there", async () => {
    const { el, tab, row, button, nav } = await open("tab=agents", {
      preferences: { ai_price_input: "3", ai_price_output: "15" },
      agents: [agent({ week: { ...week, done: 41, undone: 1, kept: 98, counted_tokens: 12400, output_tokens: 400 } })],
      workflows: [workflow()]
    });
    await vi.waitFor(() => expect(row("Link gardener")).toBeDefined());
    button(row("Link gardener"), "Link gardener").click();
    const facts = () => tab().querySelector(".workflows-facts")!;
    await vi.waitFor(() => expect(facts()?.textContent).toContain("41 done, 98% kept, 1 undone. 12.4k tokens, about 0.04"));
    button(facts(), "Memory note").click();
    expect(nav.go).toHaveBeenCalledWith("page/p1");
    button(facts(), "Distill notesAsk").click();
    await vi.waitFor(() => expect(el.querySelector("#workflow-pane-title")?.textContent).toBe("Distill notes"));
    expect(tab().querySelector("#workflow-pane-title")).not.toBeNull();
  });

  it.each([[0, "Tokens not reported"], [12400, "12.4k tokens, not all reported"]])("says so, and names no cost, when model calls reported no tokens (%i counted)", (counted_tokens, told) => {
    expect(costText({ ...week, counted_tokens, unreported: true }, { ai_price_input: "3" })).toBe(told);
  });

  it("adds a ready-made workflow with its agent, at Ask, and marks it added", async () => {
    const { el, tab, row, server } = await open("tab=ready-made", { agents: [agent({ slug: "daily-brief", name: "Daily brief" })] });
    await vi.waitFor(() => expect(row("Daily brief")?.textContent).toContain("Added"));
    expect(tab().querySelectorAll("tbody tr")).toHaveLength(index.length);
    el.querySelector<HTMLButtonElement>("[aria-label='Add Meeting prep']")!.click();
    await vi.waitFor(() => expect(row("Meeting prep").textContent).toContain("Added"));
    const made = server.state.workflows.filter((w: { agent_id?: string }) => w.agent_id === "agent-2");
    expect(made.map((w: { name: string; level: string }) => [w.name, w.level])).toEqual([["Prep before meetings", "ask"], ["Decisions and tasks after meetings", "ask"]]);
  });

  it("at the workspace's agent limit disables Add and says why, naming what to remove only when some agents are the member's", async () => {
    const full = "10 agents is the most a workspace can have.";
    for (const [agents, othersAgents, says] of [[[agent({ slug: null })], 9, `${full} Remove one to add another.`], [[], 10, full]] as const) {
      const { tab } = await open("tab=ready-made", { agents, othersAgents });
      await vi.waitFor(() => expect(tab().querySelector("#packs-full")?.textContent).toBe(says));
      const adds = [...tab().querySelectorAll<HTMLButtonElement>("tbody button")];
      expect(adds).toHaveLength(index.length);
      expect(adds.every((b) => b.disabled && b.getAttribute("aria-describedby") === "packs-full")).toBe(true);
    }
  });

  it("lists every workflow's runs with the one thing to do about each", async () => {
    const at = (hour: number) => `2026-12-07T0${hour}:00:00Z`;
    const run = (id: string, hour: number, status: string, more = {}) => ({ id, conversation_id: id, prompt: "", reply: null, status, error: null, question: null, actions: [], created_at: at(hour), ...more });
    const change = (id: string, status: string) => ({ id, tool: "tasks_create", summary: "Add task", arguments: {}, status, auto_apply: false, error: null, remote: false, server: null, undoable: true, client: null, created_at: at(1) });
    const told = (id: string) => ({ ...change(id, "applied"), tool: "notify_me", summary: "Notify you: “Badges are printed”", undoable: false });
    const { el, tab, row, button, sent } = await open("tab=runs", {
      workflows: [workflow({ last_run: { id: "r1", status: "running", at: at(6), error: null, waiting: 0 } }), workflow({ id: "w2", name: "Broken" }), workflow({ id: "w3", name: "Sorter" }), workflow({ id: "w4", name: "Saver" }), workflow({ id: "w5", name: "Teller" }), workflow({ id: "w6", name: "Undone teller" }), workflow({ id: "w7", name: "Dismissed" }), workflow({ id: "w8", name: "Half saved" }), workflow({ id: "w9", name: "Answered" }), workflow({ id: "w10", name: "Asker" }), workflow({ id: "w11", name: "Overloaded" }), workflow({ id: "w12", name: "Cut short" }), workflow({ id: "w13", name: "Refused" })],
      workflowRuns: {
        w7: [run("r7", 0, "done", { reply: "One task.", actions: [change("x7", "rejected"), change("x8", "undone")] })], w8: [run("r8", 0, "done", { actions: [change("x9", "applied"), change("x10", "failed")] })],
        w9: [run("r9", 0, "done", { reply: "Nothing is due." })],
        w10: [run("r10", 0, "done", { asks: true, question: { text: "Which one?", options: [] } })], w11: [run("r11", 0, "failed", { retrying: true, error: "529 overloaded" })],
        w1: [run("r1", 6, "running")], w2: [run("r2", 5, "failed", { error: "Step 1: Dear diary\nStep 2 stopped: OpenAI is overloaded.", failure: { cause: "overloaded" } })],
        w12: [run("r12", 0, "failed", { error: "No model key.", actions: [change("x11", "proposed")] })],
        w13: [run("r13", 0, "failed", { error: "OpenAI rejected the key.", failure: { cause: "key" } })],
        w3: [run("r3", 4, "done", { actions: [change("x1", "proposed"), change("x12", "failed")] })], w4: [run("r4", 3, "done", { actions: [change("x2", "applied"), told("x3")] })],
        w5: [run("r5", 2, "done", { actions: [told("x4")] })], w6: [run("r6", 1, "done", { actions: [change("x5", "undone"), told("x6")] })]
      }
    });
    await vi.waitFor(() => expect(tab().querySelectorAll("tbody tr")).toHaveLength(13));
    const shown = () => [...tab().querySelectorAll("tbody tr")].map((r) => [".gview-open", ".workflows-result", ".workflows-act"].map((part) => r.querySelector(part)!.textContent));
    expect(shown()).toEqual([
      ["Distill notes", "Running", "Stop"], ["Broken", "Failed: Step 2 stopped: OpenAI is overloaded.", "Try again"], ["Sorter", "1 to review, 1 failed", "Review"], ["Saver", "1 change", "Undo"],
      ["Teller", "Notified you", ""], ["Undone teller", "Undone", ""], ["Dismissed", "Dismissed", ""], ["Half saved", "1 change, 1 failed", "Undo"], ["Answered", "No changes. Nothing is due.", ""],
      ["Asker", "Needs an answer", ""], ["Overloaded", "Tries again in 5 min: 529 overloaded", ""], ["Cut short", "Failed: No model key. 1 to review", "Review"], ["Refused", "Failed: OpenAI rejected the key.", ""]
    ]);
    button(row("Distill notes"), "Stop").click();
    await vi.waitFor(() => expect(shown()[0]).toEqual(["Distill notes", "Stopped", ""]));
    expect(sent("POST", "/ai/runs/r1/cancel")).toHaveLength(1);
    button(row("Broken"), "Try again").click();
    await vi.waitFor(() => expect(sent("POST", "/workflows/w2/run")).toHaveLength(1));
    button(row("Sorter"), "Review").click();
    await vi.waitFor(() => expect(el.querySelector("#workflow-pane-title")?.textContent).toBe("Sorter"));
  });

  it("shows that a retry began and a question was answered, reads nothing while hidden and stops when no run waits", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    onTestFinished(() => { vi.useRealTimers(); });
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    onTestFinished(() => visibility.mockRestore());
    const run = (id: string, more: object) => ({ id, conversation_id: id, prompt: "", reply: null, status: "done", error: null, question: null, actions: [], created_at: "2026-12-07T01:00:00Z", ...more });
    const { server, row, sent } = await open("tab=runs", {
      workflows: [workflow({ id: "w1", name: "Asker" }), workflow({ id: "w2", name: "Overloaded" })],
      workflowRuns: { w1: [run("r1", { asks: true })], w2: [run("r2", { status: "failed", retrying: true, error: "529 overloaded" })] }
    });
    const result = (name: string) => row(name)?.querySelector(".workflows-result")!.textContent;
    const reads = () => sent("GET", "/workflows/runs").length;
    await vi.waitFor(() => expect([result("Asker"), result("Overloaded")]).toEqual(["Needs an answer", "Tries again in 5 min: 529 overloaded"]));

    server.state.workflowRuns.w2 = [run("r2", { status: "failed", error: "529 overloaded" })];
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(result("Overloaded")).toBe("Failed: 529 overloaded"));

    visibility.mockReturnValue("hidden");
    server.state.workflowRuns.w1 = [run("r1", {})];
    expect(reads()).toBe(3);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(reads()).toBe(3);
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(result("Asker")).toBe("No changes"));

    const after = reads();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(reads()).toBe(after);
  });

  it("opens a workflow at the changes that wait, and goes back to them without refilling an open form", async () => {
    const at = (hour: number) => `2026-12-07T0${hour}:00:00Z`;
    const run = (id: string, hour: number, actions: unknown[]) => ({ id, conversation_id: id, prompt: "", reply: null, status: "done", error: null, question: null, actions, created_at: at(hour) });
    const waits = { id: "x1", tool: "tasks_create", summary: "Add task", arguments: {}, status: "proposed", auto_apply: false, error: null, remote: false, server: null, undoable: true, client: null, created_at: at(1) };
    const { el, tab, row, button } = await open("", {
      workflows: [workflow({ last_run: { id: "r2", status: "done", at: at(6), error: null, waiting: 1 } })],
      workflowRuns: { w1: [run("r2", 6, []), run("r1", 5, [waits])] }
    });
    await vi.waitFor(() => expect(row("Distill notes")).toBeDefined());
    const landed = () => vi.waitFor(() => expect(document.activeElement).toBe(tab().querySelectorAll(".run-row")[1]!.querySelector("summary")));
    button(row("Distill notes"), "1 change to review").click();
    await landed();
    const name = el.querySelector<HTMLInputElement>("#workflow-name")!;
    name.value = "Half done";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    name.focus();
    button(row("Distill notes"), "1 change to review").click();
    await landed();
    expect(name.isConnected && name.value).toBe("Half done");
    expect(document.querySelector("[role=alertdialog], [role=dialog]")).toBeNull();
  });

  it("counts the changes of every run of a workflow that is Off, and lands on an older run whose changes wait", async () => {
    const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T06:00:00Z`;
    const waits = { id: "x1", tool: "tasks_create", summary: "Add task", arguments: {}, status: "proposed", auto_apply: false, error: null, remote: false, server: null, undoable: true, client: null, created_at: at(1) };
    // Newest first, over the server's page of 10. Only the twelfth has a change waiting.
    const runs = Array.from({ length: 13 }, (_, i) => ({ id: `r${i}`, conversation_id: `r${i}`, prompt: "", reply: null, status: "done", error: null, question: null, actions: i === 11 ? [waits] : [], created_at: at(20 - i) }));
    const { tab, row, button } = await open("", {
      workflows: [workflow({ enabled: false, last_run: { id: "r0", status: "done", at: at(20), error: null, waiting: 0 } })],
      workflowRuns: { w1: runs }
    });
    await vi.waitFor(() => expect(row("Distill notes")).toBeDefined());
    const review = button(row("Distill notes"), "1 change to review");
    expect(review).toBeDefined();
    review.click();
    await vi.waitFor(() => expect(document.activeElement).toBe(tab().querySelectorAll(".run-row")[11]?.querySelector("summary")));
  });

  it("opens only the run its address names, also one past the first page", async () => {
    const at = (day: number) => `2026-12-${String(day).padStart(2, "0")}T06:00:00Z`;
    const runs = Array.from({ length: 13 }, (_, i) => ({ id: `r${i}`, conversation_id: `r${i}`, prompt: "", reply: null, status: "failed", error: "No model key.", question: null, actions: [], created_at: at(20 - i) }));
    const { tab } = await open("workflow=w1&run=r11", { workflows: [workflow()], workflowRuns: { w1: runs } });
    await vi.waitFor(() => expect(document.activeElement).toBe(tab().querySelectorAll(".run-row")[11]?.querySelector("summary")));
    expect([...tab().querySelectorAll<HTMLDetailsElement>(".run-row")].flatMap((r, i) => (r.open ? [i] : []))).toEqual([11]);
  });

  it("lands on the failed run from the text that says it failed, and at the top of the form from the workflow's name", async () => {
    const at = (hour: number) => `2026-12-07T0${hour}:00:00Z`;
    const run = (id: string, hour: number, status: string) => ({ id, conversation_id: id, prompt: "", reply: null, status, error: status === "failed" ? "No model key." : null, question: null, actions: [], created_at: at(hour) });
    const options = {
      workflows: [workflow({ last_run: { id: "r2", status: "failed", at: at(6), error: "No model key.", waiting: 0 } })],
      workflowRuns: { w1: [run("r2", 6, "failed"), run("r1", 5, "done")] }
    };
    for (const [query, text] of [["", /^Failed/], ["tab=runs", /^Failed: No model key\.$/]] as const) {
      const { el, tab, row, button } = await open(query, options);
      await vi.waitFor(() => expect(row("Distill notes")).toBeDefined());
      const failed = [...row("Distill notes").querySelectorAll("button")].find((b) => text.test(b.textContent!))!;
      expect(failed).toBeDefined();
      failed.click();
      await vi.waitFor(() => expect(document.activeElement).toBe(tab().querySelector(".run-row summary")));
      el.querySelector<HTMLButtonElement>(".workflow-pane-close")!.click();
      await vi.waitFor(() => expect(tab().querySelector(".workflow-pane")).toBeNull());
      button(row("Distill notes"), "Distill notes").click();
      await vi.waitFor(() => expect(document.activeElement?.id).toBe("workflow-pane-title"));
    }
  });

  it("holds Run now and the tries back while the open form has edits, since they run the saved workflow", async () => {
    const changed = { kind: "change", days: null, run_at: null, every_hours: null, on_record: "Task", on_action: "updated" };
    const daily = { kind: "schedule", days: "daily", run_at: "07:00", every_hours: null, on_record: null, on_action: null };
    const { el, row, button, server } = await open("", { workflows: [workflow({ starts: [changed, daily] })] });
    await vi.waitFor(() => expect(row("Distill notes")).toBeDefined());
    button(row("Distill notes"), "Distill notes").click();
    const held = () => ["Run now", "Try on last week"].map((text) => button(el.querySelector(".workflow-pane")!, text)?.getAttribute("aria-description"));
    await vi.waitFor(() => expect(button(el.querySelector(".workflow-pane")!, "Try on last week")).toBeDefined());
    expect(held()).toEqual([null, null]);
    const type = (field: string, text: string) => {
      const input = el.querySelector<HTMLInputElement>(field)!;
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    };
    for (const [field, edited, saved] of [["#workflow-name", "Renamed", "Distill notes"], [".workflow-pane input[type=time]", "09:30", "07:00"]] as const) {
      type(field, edited);
      expect(held()).toEqual(["Save your edits first", "Save your edits first"]);
      for (const text of ["Run now", "Try on last week"]) button(el.querySelector(".workflow-pane")!, text).click();
      type(field, saved);
      expect(held()).toEqual([null, null]);
    }
    expect(server.state.requests.filter((r: { method: string }) => r.method === "POST")).toEqual([]);

    // Escape hides the reason first, and only the next one goes to the pane.
    type("#workflow-name", "Renamed");
    const run = button(el.querySelector(".workflow-pane")!, "Run now");
    const escape = () => run.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    const question = () => document.querySelector("[role=alertdialog], [role=dialog]")?.textContent;
    run.focus();
    expect(document.querySelector("[role=tooltip]")?.textContent).toBe("Save your edits first");
    escape();
    await new Promise((r) => setTimeout(r, 50));
    expect([document.querySelector("[role=tooltip]"), question()]).toEqual([null, undefined]);
    escape();
    await vi.waitFor(() => expect(question()).toContain("Discard changes?"));
  });

  it("asks before closing a form filled from a request, and not before closing an empty one", async () => {
    const draft = JSON.stringify({ start: { kind: "schedule", days: "FR", run_at: "14:00" }, instructions: "List my overdue tasks" });
    const question = () => document.querySelector<HTMLElement>("[role=alertdialog], [role=dialog]");
    for (const how of ["Cancel", "Escape"]) {
      const { screen, tab, button } = await open(`draft=${encodeURIComponent(draft)}`);
      const name = () => tab().querySelector<HTMLInputElement>("#workflow-name");
      const close = () => how === "Cancel"
        ? button(tab().querySelector(".workflow-pane")!, "Cancel").click()
        : name()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await vi.waitFor(() => expect(name()?.value).toBe("List my overdue tasks"));
      close();
      await vi.waitFor(() => expect(question()?.textContent).toContain("Discard changes?"));
      button(question()!, "Discard").click();
      await vi.waitFor(() => expect([name(), question()]).toEqual([null, null]));

      screen.el.querySelector<HTMLButtonElement>(".workflows-new")!.click();
      await vi.waitFor(() => expect(name()?.value).toBe(""));
      close();
      await vi.waitFor(() => expect(name()).toBeNull());
      expect(question()).toBeNull();
    }
  });

  it.each([
    { kind: "workflow", query: "", first: "Distill notes", second: "Quiet", title: "workflow-pane-title", save: "/workflows/w1" },
    { kind: "agent", query: "tab=agents", first: "Link gardener", second: "Scout", title: "agent-pane-title", save: "/settings/agents/g1" }
  ])("asks before losing an edit ($kind), and not when nothing changed or it was saved", async ({ query, first, second, title, save }) => {
    const { el, tab, row, button, sent } = await open(query, {
      // Both shapes: /settings/members' agent and /agents' row.
      agents: [agent(), agent({ id: "g2", name: "Scout" })].map((a) => ({ ...a, user_id: a.id })), workflows: [workflow({ agent_id: null }), workflow({ id: "w2", name: "Quiet", agent_id: null })]
    });
    const shown = () => el.querySelector(`#${title}`)?.textContent;
    const question = () => document.querySelector<HTMLElement>("[role=alertdialog], [role=dialog]");
    const edit = () => {
      const name = tab().querySelector<HTMLInputElement>(".workflow-pane input[type=text]")!;
      name.value = "Renamed";
      name.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const openRow = async (name: string) => { button(row(name), name).click(); await vi.waitFor(() => expect(shown()).toBe(name)); await vi.waitFor(() => expect(tab().querySelector(".workflow-pane form")).not.toBeNull()); };
    await vi.waitFor(() => expect(row(second)).toBeDefined());
    await openRow(second);
    await openRow(first);
    expect(question()).toBeNull();

    edit();
    button(row(first), first).click();
    expect(question()).toBeNull();
    button(row(second), second).click();
    await vi.waitFor(() => expect(question()?.textContent).toContain("Discard changes?"));
    button(question()!, "Cancel").click();
    await vi.waitFor(() => expect(question()).toBeNull());
    expect(shown()).toBe(first);
    button(row(second), second).click();
    await vi.waitFor(() => expect(question()).not.toBeNull());
    button(question()!, "Discard").click();
    await vi.waitFor(() => expect(shown()).toBe(second));

    await openRow(first);
    edit();
    tab().querySelector<HTMLFormElement>(".workflow-pane form")!.requestSubmit();
    await vi.waitFor(() => expect(shown()).toBeUndefined());
    expect(sent("PATCH", save)).toHaveLength(1);
    expect(question()).toBeNull();
  });

  it("shows a run that ended since the list was read in its row too, and an Undo in it moves the row and the open form to Ask", async () => {
    const { server, row, tab, button } = await open("", { workflows: [workflow({ level: "auto" })] });
    await vi.waitFor(() => expect(row("Distill notes")).toBeDefined());
    const last = () => row("Distill notes").querySelector(".workflows-last")!.textContent;
    expect(last()).toBe("");
    const at = "2026-12-07T06:00:00Z";
    server.state.workflowRuns.w1 = [{ id: "r1", conversation_id: "r1", prompt: "", reply: null, status: "failed", error: "No model key.", question: null, created_at: at, actions: [
      { id: "x1", tool: "tasks_create", summary: "Add task", arguments: {}, status: "applied", auto_apply: false, error: null, remote: false, server: null, undoable: true, client: null, created_at: at }
    ] }];
    server.state.workflows[0].last_run = { id: "r1", status: "failed", at, error: "No model key.", waiting: 0 };
    button(row("Distill notes"), "Distill notes").click();
    await vi.waitFor(() => expect(last()).toMatch(/^Failed /));
    const picked = () => tab().querySelector("[aria-labelledby='workflow-changes'] [aria-pressed='true']")!.textContent;
    expect(picked()).toBe("Auto");
    button(tab().querySelector(".workflow-runs")!, "Undo").click();
    await vi.waitFor(() => expect(row("Distill notes").querySelector(".workflows-level")!.textContent).toBe("Ask"));
    expect(picked()).toBe("Ask");
  });

  it("answers an address of its own that names only a tab without being drawn again, so a form being filled in is kept", async () => {
    const { screen, el, tab, button } = await open("", { workflows: [workflow()] });
    await vi.waitFor(() => expect(button(el, "New workflow")?.disabled).toBe(false));
    button(el, "New workflow").click();
    const name = await vi.waitFor(() => el.querySelector<HTMLInputElement>("#workflow-name")!);
    name.value = "Half done";
    expect(screen.show!("workflows?tab=agents")).toBe(true);
    expect(tab().contains(name)).toBe(false);
    expect(screen.show!("workflows")).toBe(true);
    expect(tab().contains(name)).toBe(true);
    expect(screen.show!("workflows?workflow=w1")).toBe(false);
  });

  it("puts a pressed tab in the address as a new step and one chosen with an arrow key in place of the current step, keeping the form", async () => {
    const { el, tab, button, nav } = await open("", { workflows: [workflow()] });
    const main = document.createElement("div");
    main.className = "main-leaf";
    document.body.append(main);
    main.append(el);
    onTestFinished(() => { main.remove(); location.hash = ""; });
    await vi.waitFor(() => expect(button(el, "New workflow")?.disabled).toBe(false));
    button(el, "New workflow").click();
    const name = await vi.waitFor(() => el.querySelector<HTMLInputElement>("#workflow-name")!);
    const tabs = el.querySelector("[role=tablist]")!;
    button(tabs, "Agents").click();
    expect(location.hash).toBe("#/workflows?tab=agents");
    expect(nav.replace).not.toHaveBeenCalled();
    button(tabs, "Agents").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    expect(nav.replace).toHaveBeenCalledWith("workflows?tab=workflows");
    expect(tab().contains(name)).toBe(true);
    expect(tab().getAttribute("aria-labelledby")).toBe(document.activeElement!.id);
  });

  it.each([
    ["on Ready-made once the list has come empty", "", [], "ready-made"],
    ["on the tab in the address", "tab=workflows", [], "workflows"],
    ["on Workflows while there is one", "", [workflow()], "workflows"]
  ])("opens %s", async (_, query, workflows, shown) => {
    let answer = () => {};
    const { el, tab, button } = await open(query, { workflows, listed: new Promise<void>((r) => { answer = r; }) });
    const showing = () => tab().id.replace("workflows-panel-", "");
    // Time for the other requests to be answered.
    await new Promise((r) => setTimeout(r, 50));
    expect(showing()).toBe("workflows");
    answer();
    await vi.waitFor(() => expect(button(el, "New workflow") ?? tab().querySelector("article, li, tbody tr")).toBeTruthy());
    await vi.waitFor(() => expect(showing()).toBe(shown));
    await new Promise((r) => setTimeout(r, 50));
    expect(showing()).toBe(shown);
  });

  it("offers no new workflow in the demo, and Run now says why it is off", async () => {
    const { el, row, button } = await open("", { demo: true, workflows: [workflow({ instructions: null, tool: "tasks_create" })] });
    await vi.waitFor(() => expect(row("Distill notes")).toBeDefined());
    const items = async (name: string) => {
      const trigger = el.querySelector<HTMLElement>(`button[aria-label="${name}"]`)!;
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      const menu = await vi.waitFor(() => {
        const id = trigger.getAttribute("aria-controls");
        expect(id).toBeTruthy();
        return document.getElementById(id!)!;
      });
      return [...menu.querySelectorAll<HTMLElement>("[role=menuitem]")].map((i) => ({ label: i.textContent, off: i.getAttribute("aria-disabled") === "true", title: i.title }));
    };
    expect(button(el, "New workflow")).toBeUndefined();
    expect((await items("More")).map((i) => i.label)).toEqual(["Interruptions a day: 3", "Weekly report"]);
    expect(await items("Distill notes actions")).toEqual([
      { label: "Run now", off: true, title: "The demo doesn't run workflows" },
      ...["Edit", "Export", "Delete"].map((label) => ({ label, off: false, title: "" }))
    ]);
  });
});
