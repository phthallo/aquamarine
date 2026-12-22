// @vitest-environment jsdom
import { describe, it, expect, vi, onTestFinished } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { agentsScreen } from "../src/screens/agents";
import { undoLast } from "../src/notify";
import type { Nav } from "../src/screens/shell";
import type { Agent } from "../src/agents";
import index from "../../../community/agents/index.json";

const week = { done: 0, undone: 0, waiting: 0, dismissed: 0, kept: null, input_tokens: 0, output_tokens: 0 };
const agent = (over: Partial<Agent>): Agent => ({
  id: "g1", name: "Link gardener", model: "llama3", memory_page_id: "p1", runs_on: ["server"],
  workflows: [{ id: "w1", name: "Link notes", level: "auto" }], week, ...over
});
const asking = [{ id: "w2", name: "Distill notes", level: "ask" as const }];

async function open(agents: Agent[], preferences: Record<string, unknown> = {}, othersAgents = 0) {
  const workflows = agents.flatMap((a) => a.workflows.map((w) => ({ ...w, agent_id: a.id })));
  const server = fakeServer({ agents, workflows, preferences, othersAgents });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const nav = { go: vi.fn(), task: vi.fn(), page: vi.fn() } as unknown as Nav;
  const screen = agentsScreen(store, nav);
  document.body.append(screen.el);
  onTestFinished(() => { screen.dispose?.(); screen.el.remove(); store.stop(); });
  const rows = () => [...screen.el.querySelectorAll<HTMLElement>(".agents-row")];
  const pressed = (row: HTMLElement) => row.querySelector(".agents-tier [aria-pressed=true]")?.textContent;
  return { server, el: screen.el, rows, pressed };
}

describe("Agents", () => {
  it("shows each agent's level, week and tokens, with a cost once the member set prices", async () => {
    const { rows, pressed } = await open([
      agent({ week: { ...week, done: 41, undone: 1, kept: 98, input_tokens: 12000, output_tokens: 400 } }),
      agent({ id: "g2", name: "Distiller", workflows: asking, runs_on: ["server", "device"], week: { ...week, waiting: 3 } })
    ], { ai_price_input: "3", ai_price_output: "15" });
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows().map((r) => [pressed(r), r.querySelector(".agents-watch")!.textContent, r.querySelector(".agents-week")!.textContent, r.querySelector(".agents-cost")!.textContent])).toEqual([
      ["Auto", "Link notes · Server", "41 done", "12.4k tokens, about 0.04"],
      ["Ask", "Distill notes · Server and your devices", "3 waiting", "No tokens"]
    ]);
  });

  it("offers Suggest for an agent that kept under half, and Undo puts the level back", async () => {
    const { rows, pressed, server } = await open([agent({ name: "Distiller", workflows: asking, week: { ...week, done: 4, undone: 2, dismissed: 2, kept: 33 } })]);
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    const lower = [...rows()[0].querySelectorAll("button")].find((b) => b.textContent === "Lower to Suggest")!;
    expect(rows()[0].querySelector(".agents-warn")!.textContent).toBe("33% kept");
    lower.click();
    await vi.waitFor(() => expect(pressed(rows()[0])).toBe("Suggest"));
    expect(rows()[0].textContent).not.toContain("Lower to Suggest");
    await undoLast();
    await vi.waitFor(() => expect(pressed(rows()[0])).toBe("Ask"));
    expect(server.state.requests.filter((r: { path: string }) => r.path === "/workflows/w2").map((r: { body?: unknown }) => r.body)).toEqual([{ level: "suggest" }, { level: "ask" }]);
  });

  it("adds a standing agent with its workflows, at Ask, and stops offering it", async () => {
    const { rows, el, pressed, server } = await open([agent({ slug: "daily-brief", name: "Daily brief" })]);
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    const offered = () => [...el.querySelectorAll(".agents-pack-name")].map((n) => n.textContent);
    expect(offered()).toEqual(index.map((p) => p.name).filter((n) => n !== "Daily brief"));
    el.querySelector<HTMLButtonElement>("[aria-label='Add Meeting prep']")!.click();
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const added = rows().find((r) => r.textContent!.includes("Meeting prep"))!;
    expect(pressed(added)).toBe("Ask");
    expect(offered()).not.toContain("Meeting prep");
    const made = server.state.workflows.filter((w: { agent_id?: string }) => w.agent_id === "agent-2");
    expect(made.map((w: { name: string; level: string }) => [w.name, w.level])).toEqual([["Prep before meetings", "ask"], ["Recap after meetings", "ask"]]);
  });

  it("at the workspace's agent limit, counting other members' agents, keeps the packs listed but disables Add and says why", async () => {
    const two = [agent({ id: "g0", name: "Agent 0" }), agent({ id: "g1", name: "Agent 1" })];
    const { rows, el, server } = await open(two, {}, 8);
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const adds = [...el.querySelectorAll<HTMLButtonElement>(".agents-pack button")];
    expect(adds).toHaveLength(index.length);
    expect(adds.every((b) => b.disabled && b.getAttribute("aria-describedby") === "agents-full")).toBe(true);
    expect(el.querySelector("#agents-full")!.textContent).toBe("10 agents is the most a workspace can have. Remove one to add another.");
    adds[0].click();
    expect(server.state.requests.some((r: { path: string }) => r.path === "/settings/agents")).toBe(false);
  });

  it("with the workspace full of other members' agents, doesn't ask the member to remove one", async () => {
    const { el } = await open([], {}, 10);
    await vi.waitFor(() => expect(el.querySelector("#agents-full")!.textContent).toBe("10 agents is the most a workspace can have."));
  });

  it("with no agents, lists the packs to add and no empty state pointing elsewhere", async () => {
    const { el } = await open([]);
    await vi.waitFor(() => expect(el.querySelectorAll(".agents-pack")).toHaveLength(index.length));
    expect(el.textContent).not.toContain("No agents yet");
    expect(el.textContent).not.toContain("Workspace settings");
    expect(el.querySelector("#agents-full")).toBeNull();
  });

  it("opens an agent in a sheet that stays open while the budget changes", async () => {
    const { rows, el, server } = await open([agent({ name: "Distiller", workflows: asking, week: { ...week, done: 5, undone: 1, dismissed: 3, kept: 50, waiting: 2 } })]);
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    rows()[0].querySelector<HTMLElement>(".agents-name")!.click();
    const sheet = () => document.querySelector(".agents-sheet");
    await vi.waitFor(() => expect(sheet()?.querySelector(".agents-facts")?.textContent).toContain("5 done, 50% kept, 1 undone, 2 waiting, 3 dismissed"));
    const budget = el.querySelector<HTMLInputElement>(".agents-budget input")!;
    budget.value = "5";
    budget.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(server.state.requests.some((r: { path: string; method: string }) => r.path === "/me" && r.method === "PATCH")).toBe(true));
    expect(sheet()).not.toBeNull();
    expect(server.state.requests.filter((r: { path: string }) => r.path === "/agents")).toHaveLength(1);
  });

  it("leaves a quiet week alone: too few decided changes say nothing about how many were kept", async () => {
    const { rows } = await open([agent({ workflows: asking, week: { ...week, done: 1, undone: 1, kept: 0 } })]);
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0].querySelector(".agents-low")).toBeNull();
  });
});
