// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { AiHistory } from "../src/screens/settings/ai_history";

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
      if (path === "/ai/runs" && (init.method || "GET") === "GET") return json([{ ...run, runs: 1, outcomes: { applied: 1 } }]);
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
    expect(facts()).toBe("1 change made");
    container.querySelector<HTMLButtonElement>(".history-open")!.click();
    await vi.waitFor(() => expect(button(container, "Undo")).toBeDefined());
    button(container, "Undo")!.click();

    await vi.waitFor(() => expect(container.querySelector(".ai-actions li")?.getAttribute("data-status")).toBe("undone"));
    expect(button(container, "Undo")).toBeUndefined();
    expect(facts()).toBe("1 undone");
    expect(server.state.tasks.find((t: { id: string }) => t.id === "t1").title).toBe("Old title");
    store.stop();
  });

  it("finds a conversation by what was asked once there are more than ten", async () => {
    const asks = ["Plan the week", "Book the venue", ...Array.from({ length: 10 }, (_, i) => `Note ${i + 1}`)];
    const list = asks.map((prompt, i) => ({ id: `r${i}`, conversation_id: `r${i}`, prompt, reply: "", status: "done", error: null, question: null, created_at: "2026-11-03T10:00:00Z", runs: 1, outcomes: {} }));
    const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    const server = fakeServer({});
    const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) =>
      new URL(String(input)).pathname.endsWith("/ai/runs") ? json(list) : server.fetch(input, init);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const { container } = render(() => <AiHistory store={store} />);

    const search = await vi.waitFor(() => container.querySelector<HTMLInputElement>(".history-search") ?? Promise.reject(new Error("no search box")));
    search.value = "VENUE";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect([...container.querySelectorAll(".history-prompt")].map((p) => p.textContent)).toEqual(["Book the venue"]);
    store.stop();
  });
});
