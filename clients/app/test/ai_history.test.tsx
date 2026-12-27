// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, onTestFinished } from "vitest";
import { render, cleanup } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { AiHistory } from "../src/screens/settings/ai_history";
import { settingsScreen } from "../src/screens/settings";

afterEach(cleanup);

const button = (root: ParentNode, text: string) => [...root.querySelectorAll("button")].find((b) => b.textContent === text);

describe("AI history", () => {
  it("undoes a change an earlier conversation applied", async () => {
    const server = fakeServer({ tasks: [{ id: "t1", title: "Old title", status: "inbox", priority: 0, tags: [] }] });
    const ai = fakeAi(server, [{ id: "a1", tool: "tasks_update", summary: "Rename the task", arguments: { id: "t1", title: "New title" } }]);
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    const run = { id: "r1", conversation_id: "r1", prompt: "Rename it", reply: "", status: "done", error: null, question: null, created_at: "2026-11-03T10:00:00Z" };
    let action: unknown = null;
    const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = new URL(String(input)).pathname.replace(/^\/api\/v1/, "");
      if (path === "/ai/runs" && (init.method || "GET") === "GET") return json([{ ...run, runs: 1, outcomes: { applied: 1, sent: 2 } }]);
      if (path === "/ai/runs/r1/conversation") return json([{ ...run, actions: [action] }]);
      return ai.fetch(input, init);
    };
    action = await (await ai.fetch("https://s/api/v1/ai/actions/a1/apply", { method: "POST" })).json();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const { container } = render(() => <AiHistory store={store} />);

    // The row says what came of the conversation, and opens it.
    const facts = () => container.querySelector(".history-open .hint")!.textContent!.replace(/^\d\d:\d\d( [ap]m)? · /i, "");
    await vi.waitFor(() => expect(container.querySelector(".history-open")).not.toBeNull());
    expect(facts()).toBe("1 change made · 2 notifications sent");
    container.querySelector<HTMLButtonElement>(".history-open")!.click();
    await vi.waitFor(() => expect(button(container, "Undo")).toBeDefined());
    button(container, "Undo")!.click();

    await vi.waitFor(() => expect(container.querySelector(".ai-actions li")?.getAttribute("data-status")).toBe("undone"));
    expect(button(container, "Undo")).toBeUndefined();
    expect(facts()).toBe("1 undone · 2 notifications sent");
    expect(server.state.tasks.find((t: { id: string }) => t.id === "t1").title).toBe("Old title");
    store.stop();
  });

  it("opens on a run far back in a long conversation, whose earlier messages are a click away", async () => {
    const server = fakeServer({ ai: {} });
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    const all = Array.from({ length: 100 }, (_, i) => ({ id: `r${i}`, conversation_id: "r0", prompt: `Message ${i}`, reply: "Done.", status: "done", error: null, question: null, actions: [], created_at: "2026-11-03T10:00:00Z" }));
    const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const path = url.pathname.replace(/^\/api\/v1/, "");
      if (path === "/ai/runs") return json([]);
      if (path === "/ai/runs/r0") return json(all[0]);
      if (!path.endsWith("/conversation")) return server.fetch(String(input), init);
      const until = Number((url.searchParams.get("before") ?? "r100").slice(1)), from = Math.max(0, until - 30);
      return json(all.slice(from, until).map((r, i) => (i || !from ? r : { ...r, earlier: from })));
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fetch as typeof globalThis.fetch });
    const { container } = render(() => <AiHistory store={store} run="r45" />);
    const prompts = () => [...container.querySelectorAll(".ai-history-thread .ai-prompt")].map((p) => p.textContent);
    await vi.waitFor(() => expect(prompts()).toHaveLength(60));
    expect(prompts()).toContain("Message 45");
    expect(container.querySelector(".history-prompt")!.textContent).toBe("Message 0");
    expect(container.querySelector(".history-open .hint")!.textContent).toContain("100 messages");
    button(container, "40 earlier")!.click();
    await vi.waitFor(() => expect(prompts()).toHaveLength(90));
    button(container, "10 earlier")!.click();
    await vi.waitFor(() => expect(prompts()).toEqual(all.map((r) => r.prompt)));
    expect(button(container, "10 earlier")).toBeUndefined();
    store.stop();
  });

  it.each([["on the second page", true], ["too old for the list", false]])("opens on the failed run it is given, in a conversation %s", async (_, listed) => {
    const server = fakeServer({ ai: {} });
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    const run = (id: string, more = {}) => ({ id, conversation_id: id, prompt: id, reply: "Done.", status: "done", error: null, question: null, created_at: "2026-11-03T10:00:00Z", ...more });
    const talks = Array.from({ length: 12 }, (_, i) => ({ ...run(`c${i}`), runs: i === 10 ? 2 : 1, ...(i === 10 && { failed: true }), outcomes: {} }));
    const thread = [{ ...run("c10"), actions: [] }, { ...run("f1", { conversation_id: "c10", status: "failed", error: "The model timed out." }), actions: [] }];
    const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = new URL(String(input)).pathname.replace(/^\/api\/v1/, "");
      if (path === "/ai/runs") return json(talks.filter((c) => listed || c.id !== "c10"));
      if (path === "/ai/runs/f1/conversation") return json(thread);
      return server.fetch(String(input), init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fetch as typeof globalThis.fetch });
    const { el: container, dispose } = settingsScreen(store, "history?run=f1");
    document.body.append(container);
    onTestFinished(() => { dispose?.(); container.remove(); });

    await vi.waitFor(() => expect(document.activeElement).toBe(container.querySelectorAll(".ai-run")[1]?.querySelector(".run-failure summary")));
    const opened = container.querySelector(".history-open[aria-expanded=true]")!;
    expect(opened.querySelector(".history-prompt")!.textContent).toBe("c10");
    if (listed) expect(opened.textContent).toContain("Failed");
    store.stop();
  });
});
