// @vitest-environment jsdom
// What a failed run offers and shows (src/screens/run_failure.tsx).
import { describe, it, expect, vi, afterEach, onTestFinished } from "vitest";
import { render, cleanup } from "@solidjs/testing-library";
import type { AiAction, AiRun } from "../src/types";
import { Store } from "../src/store";
import { ThreadBody } from "../src/screens/ai_answer";
import { RunFailure } from "../src/screens/run_failure";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";

afterEach(cleanup);

const nav = { go: () => {}, task: () => {}, page: () => {} };

const failed = (failure?: Partial<NonNullable<AiRun["failure"]>>, more: Partial<AiRun> = {}) => ({
  id: "r1", conversation_id: "r1", prompt: "Dear diary", reply: null, status: "failed", error: "It failed.", question: null, actions: [], created_at: "2026-12-07T01:00:00Z",
  ...(failure && { failure: { at: "2026-12-07T01:02:00Z", ...failure } }), ...more
}) as AiRun;
const change = (over: Partial<AiAction>) => ({ id: "x1", tool: "tasks_create", summary: "Add task", arguments: { title: "Dear diary" }, status: "applied", auto_apply: false, ...over }) as AiAction;

function show(run: AiRun) {
  const retry = vi.fn();
  const { container } = render(() => <RunFailure run={run} retry={retry} />);
  const offered = () => {
    const el = container.querySelector(".ai-error .link");
    return el && (el.getAttribute("href") ?? el.textContent);
  };
  return { container, retry, offered, details: container.querySelector("details")! };
}

describe("a failed run", () => {
  it.each([
    ["overloaded", "Try again"], ["rate_limit", "Try again"], ["unreachable", "Try again"], [undefined, "Try again"],
    ["key", "#/settings/models-and-tools/models"], ["model", "#/settings/models-and-tools/models"], ["balance", "#/settings/models-and-tools/models"],
    ["limit", "#/settings/models-and-tools"], ["ai_off", "#/settings/behaviour"], ["too_long", null], ["refused", null], ["access", null]
  ] as const)("with the cause %s offers %s", (cause, expected) => {
    const { offered, details } = show(failed(cause && { cause }));
    expect(offered()).toBe(expected);
    expect(details.open).toBe(cause === "refused");
  });

  it.each([
    [{}, "MCP servers", "#/settings/models-and-tools/mcp-servers"], [{ service: "linear" }, "Reconnect", "#/settings/integrations/linear"]
  ])("that needs a sign-in links to where it is and can be tried again after it (%#)", (more, label, href) => {
    const { container, retry } = show(failed({ cause: "sign_in", ...more }));
    const [link, again] = container.querySelectorAll<HTMLElement>(".ai-error .link");
    expect([link!.textContent, link!.getAttribute("href")]).toEqual([label, href]);
    expect(again!.textContent).toBe("Try again");
    again!.click();
    expect(retry).toHaveBeenCalledOnce();
  });

  it("keeps its link and Try again, but no alert, where a change shows the error", () => {
    const { container } = show(failed({ cause: "sign_in", service: "gmail" }, { error: null, actions: [change({ status: "failed" })] }));
    expect(container.querySelector(".run-failure > p")!.textContent).toBe("Reconnect Try again");
    expect(container.querySelector("[role=alert], .ai-error")).toBeNull();
  });

  it.each([
    [{ actions: [change({})] }, null], [{ actions: [change({ status: "proposed", auto_apply: true })] }, null],
    [{ actions: [change({ status: "proposed" })] }, "Try again"], [{ actions: [change({ status: "undone" })] }, "Try again"],
    [{ actions: [change({ status: "proposed", remote: true, unconfirmed_at: "2026-12-07T01:01:00Z" })] }, null],
    [{ tried_again: true }, null], [{ retrying: true }, null]
  ])("offers to try again only where that repeats no change (%#)", (more, expected) => {
    const { container, offered } = show(failed({ cause: "overloaded" }, { ...more, error: "Step 1: Dear diary\nStep 2 stopped: OpenAI is overloaded." }));
    expect(offered()).toBe(expected);
    expect(container.querySelector(".ai-error")!.textContent).toBe(`Step 2 stopped: OpenAI is overloaded.${expected ? " Try again" : ""}`);
  });

  it("in a chat offers Try again beside the settings link once its change is undone", async () => {
    const ai = fakeAi(fakeServer(), [{ id: "x1", tool: "tasks_create", summary: "Add task", arguments: { title: "Dear diary" } }]);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch as typeof globalThis.fetch });
    onTestFinished(() => store.stop());
    await store.refresh();
    const applied: AiAction = await (await ai.fetch("https://s/api/v1/ai/actions/x1/apply", { method: "POST" })).json();
    store.ai.thread.runs = [failed({ cause: "balance" }, { actions: [applied] })];
    const { container } = render(() => <ThreadBody store={store} nav={nav} route={() => "inbox"} thread={store.ai.thread} said={false} send={() => {}} other={() => {}} leave={() => {}} />);
    const offered = () => [...container.querySelectorAll(".ai-error .link")].map((el) => el.textContent);
    expect(offered()).toEqual(["Models"]);
    expect(await store.ai.decide(applied, "undo")).toBe(true);
    expect(offered()).toEqual(["Models", "Try again"]);
  });

  it("copies the rows it shows and nothing of the prompt or the changes", async () => {
    const writeText = vi.fn(async (_: string) => {});
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const { container, details } = show(failed(
      { cause: "overloaded", status: 529, request_id: "req_1", provider: "api.example.test", model: "llama3", tool: "tasks_create", step: 1, steps: 2 },
      { actions: [change({})] }
    ));
    const rows = [...details.querySelectorAll("dt")].map((dt) => `${dt.textContent}: ${dt.nextElementSibling!.textContent}`);
    expect(rows).toEqual(expect.arrayContaining(["Step: 1 of 2", "Last tool: Tasks create", "Model: llama3", "HTTP status: 529", "Request ID: req_1", "Run ID: r1"]));
    [...container.querySelectorAll("button")].find((b) => b.textContent === "Copy")!.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(rows.join("\n")));
    expect(rows.join()).not.toContain("Dear diary");
  });
});
