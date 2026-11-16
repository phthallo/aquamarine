// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { App } from "../src/app";
import { settingsScreen } from "../src/screens/settings";
import { openExternal } from "../src/platform.js";

vi.mock("../src/platform.js", async (original) => ({ ...(await original<object>()), openExternal: vi.fn(), localFs: () => null }));

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// The fake server plus the /ai routes, with every AI request recorded.
function aiServer(servers: any[] = [], done: Record<string, unknown> = {}, providers: any[] = []) {
  const server = fakeServer({ tasks: [{ id: "t1", title: "Buy milk", status: "inbox", position: 1, tags: [] }] });
  const ai: { method: string; path: string; body: any }[] = [];
  const action = { id: "x1", tool: "tasks_update", summary: "Rename task “Buy milk”", arguments: { id: "t1", title: "Oat milk" }, status: "proposed", error: null, remote: false, server: null, undoable: false };
  const settings = { ai_enabled: false, ready: false, providers, servers, ai_instructions: "be brief", jev_key_set: false };
  const fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = String(input);
    const path = new URL(url).pathname.replace(/^\/api\/v1/, "");
    if (!path.startsWith("/ai/")) return server.fetch(url, init);
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body as string) : {};
    ai.push({ method, path, body });
    if (path === "/ai/settings" && method === "GET") return json(settings);
    if (path === "/ai/settings" && ("jev_api_key" in body || "clear_jev_key" in body)) {
      settings.jev_key_set = !body.clear_jev_key;
      return json(settings);
    }
    if (path === "/ai/settings") return json({ ...settings, ...body });
    if (path === "/ai/servers") return json({ id: "s1", name: body.name, url: body.url, enabled: true, auth_kind: body.auth_kind, status: "needs_sign_in", tools: [], last_error: null }, 201);
    if (path === "/ai/servers/s2" && method === "PATCH") {
      const s = servers[0];
      return json({ ...s, tools: s.tools.map((t: any) => ({ ...t, allowed: body.allowed_tools.includes(t.name) })) });
    }
    if (path === "/ai/providers/p1" && method === "PATCH") return json({ ...providers[0], ...body });
    if (path === "/ai/servers/s1/sign_in") return json({ url: "https://s/integrations/mcp/start?token=abc" });
    if (path === "/ai/runs") return json({ id: "r1", conversation_id: "r1", prompt: body.prompt, reply: null, status: "running", error: null, question: null, actions: [] }, 202);
    if (path === "/ai/runs/r1") return json({ id: "r1", conversation_id: "r1", prompt: "", reply: "Renamed it.", status: "done", error: null, question: null, actions: [action], ...done });
    if (path === "/ai/actions/x1/apply") return json({ ...action, status: "applied" });
    return json({ error: "not found" }, 404);
  };
  return { server, ai, fetch };
}

afterEach(() => {
  cleanup();
  document.getElementById("note")?.remove();
  location.hash = "";
});

describe("AI", () => {
  it("opens only for a user who turned it on, and sends the selected text and records with the question", async () => {
    location.hash = "#/tasks/list";
    const { ai, fetch, server } = aiServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch });
    render(() => <App store={store} />);
    await store.refresh();
    await wait();

    fireEvent.keyDown(document, { key: "j", ctrlKey: true });
    await wait();
    expect(document.querySelector(".ai-bar")).toBeNull();
    expect(ai).toEqual([]);

    server.me.user.ai_enabled = true;
    store.setAiEnabled(true);
    const row = document.querySelector<HTMLElement>('[data-ref="task:t1"]')!;
    const range = document.createRange();
    range.selectNodeContents(row);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    fireEvent.keyDown(document, { key: "j", ctrlKey: true });
    await wait();
    const bar = document.querySelector<HTMLElement>(".ai-bar")!;
    expect(bar.querySelector(".ai-context .with")!.textContent).toBe("With selected text, 1 task");

    const input = bar.querySelector("textarea")!;
    fireEvent.input(input, { target: { value: "rename this to oat milk" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await wait();
    expect(ai.at(-1)).toEqual({ method: "POST", path: "/ai/runs", body: { prompt: "rename this to oat milk", context: { screen: "tasks", selection: "Buy milk", task_ids: ["t1"] } } });
    expect(bar.querySelector(".ai-busy")).not.toBeNull();
    await wait(400);
    expect(ai.at(-1)!.path).toBe("/ai/runs/r1");
    expect(bar.querySelector(".ai-reply")!.textContent!.trim()).toBe("Renamed it.");

    fireEvent.click(bar.querySelector('.ai-item [aria-label="Accept"]')!);
    await wait();
    expect(ai.at(-1)!.path).toBe("/ai/actions/x1/apply");
    expect(bar.querySelector(".ai-item .state")!.textContent).toBe("Done");
    store.stop();
  });

  it("answers the model's question with one click, in the same conversation, from an extension's screen", async () => {
    location.hash = "#/ext/people/main";
    const { ai, fetch, server } = aiServer([], { reply: "Where should Ben go?", question: { text: "Where should Ben go?", options: ["People", "Tasks"] }, actions: [] });
    server.me.user.ai_enabled = true;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch });
    render(() => <App store={store} />);
    await store.refresh();
    store.setAiEnabled(true);
    await wait();

    fireEvent.keyDown(document, { key: "j", ctrlKey: true });
    await wait();
    const bar = document.querySelector<HTMLElement>(".ai-bar")!;
    const input = bar.querySelector("textarea")!;
    fireEvent.input(input, { target: { value: "add Ben Dixon" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await wait(400);
    expect(ai.find((r) => r.path === "/ai/runs")!.body.context).toEqual({ screen: "ext", extension_id: "people" });

    fireEvent.click([...bar.querySelectorAll(".ai-options button")].find((b) => b.textContent === "People")!);
    await wait();
    expect(ai.filter((r) => r.path === "/ai/runs").at(-1)!.body).toEqual({ prompt: "People", conversation_id: "r1" });
    store.stop();
  });

  it("turns AI on in settings and sends a new OAuth server to the browser to sign in", async () => {
    const { ai, fetch } = aiServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const el = settingsScreen(store, "ai").el;
    document.body.append(el);
    await wait();

    fireEvent.change(el.querySelector<HTMLInputElement>('[role=switch]')!, { target: { checked: true } });
    await wait();
    expect(store.aiEnabled).toBe(true);

    const form = el.querySelector<HTMLFormElement>("form:has(#ai-server-name)")!;
    fireEvent.input(form.querySelector("#ai-server-name")!, { target: { value: "Notion" } });
    fireEvent.input(form.querySelector('[aria-label="Server URL"]')!, { target: { value: "https://mcp.notion.com/mcp" } });
    fireEvent.submit(form);
    await wait();
    expect(ai.find((r) => r.path === "/ai/servers")!.body).toEqual({ name: "Notion", url: "https://mcp.notion.com/mcp", auth_kind: "oauth" });
    expect(openExternal).toHaveBeenCalledWith("https://s/integrations/mcp/start?token=abc");
    el.remove();
    store.stop();
  });

  it("shows the saved AI instructions and saves an edit", async () => {
    const { ai, fetch } = aiServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const el = settingsScreen(store, "ai").el;
    document.body.append(el);
    await wait();

    const box = el.querySelector<HTMLTextAreaElement>('textarea[aria-label="Instructions"]')!;
    expect(box.value).toBe("be brief");
    fireEvent.change(box, { target: { value: "answer in french" } });
    await wait();
    expect(ai.at(-1)).toEqual({ method: "PATCH", path: "/ai/settings", body: { ai_instructions: "answer in french" } });
    expect(el.querySelector<HTMLTextAreaElement>('textarea[aria-label="Instructions"]')!.value).toBe("answer in french");
    el.remove();
    store.stop();
  });

  it("saves a Jev key without showing it again, and removes it after asking", async () => {
    const { ai, fetch } = aiServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const el = settingsScreen(store, "ai").el;
    document.body.append(el);
    await wait();

    const form = el.querySelector<HTMLFormElement>('form:has([aria-label="Jev API key"])')!;
    fireEvent.input(form.querySelector('[aria-label="Jev API key"]')!, { target: { value: " jev-secret " } });
    fireEvent.submit(form);
    await wait();
    expect(ai.at(-1)).toEqual({ method: "PATCH", path: "/ai/settings", body: { jev_api_key: "jev-secret" } });
    expect(el.querySelector('[aria-label="Jev API key"]')).toBeNull();
    expect(el.textContent).toContain("Key saved");
    expect(el.innerHTML).not.toContain("jev-secret");

    fireEvent.click([...el.querySelectorAll("button")].find((b) => b.textContent === "Remove")!);
    await wait();
    const ask = document.querySelector<HTMLElement>(".confirm")!;
    [...ask.querySelectorAll("button")].find((b) => b.textContent === "Remove")!.click();
    await wait();
    expect(ai.at(-1)).toEqual({ method: "PATCH", path: "/ai/settings", body: { clear_jev_key: true } });
    expect(el.querySelector('[aria-label="Jev API key"]')).not.toBeNull();
    el.remove();
    store.stop();
  });

  it("edits a saved model in place and keeps its key when the key field is left blank", async () => {
    const provider = { id: "p1", name: "Ollama", kind: "openai", base_url: "http://localhost:11434/v1", endpoint: "http://localhost:11434/v1", model: "llama3.1", selected: true, key_set: true, key_hint: "…abcd" };
    const { ai, fetch } = aiServer([], {}, [provider]);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const el = settingsScreen(store, "ai").el;
    document.body.append(el);
    await wait();

    const editButton = [...el.querySelectorAll("button")].find((b) => b.textContent === "Edit")!;
    fireEvent.click(editButton);
    const form = el.querySelector<HTMLFormElement>("form:has(#ai-provider-name)")!;
    expect(form.querySelector<HTMLInputElement>('[aria-label="Model"]')!.value).toBe("llama3.1");
    fireEvent.input(form.querySelector('[aria-label="Model"]')!, { target: { value: "qwen3" } });
    fireEvent.submit(form);
    await wait();

    expect(ai.some((r) => r.path === "/ai/providers" && r.method === "POST")).toBe(false);
    const patch = ai.find((r) => r.path === "/ai/providers/p1" && r.method === "PATCH")!;
    expect(patch.body).toEqual({ kind: "openai", name: "Ollama", base_url: "http://localhost:11434/v1", model: "qwen3" });
    expect(form.querySelector("button[type=submit]")!.textContent).toBe("Add model");
    el.remove();
    store.stop();
  });

  it("lets the user allow one server tool to run without asking, keeping the others asking", async () => {
    const tools = [
      { name: "search", read_only: true, allowed: false },
      { name: "react", read_only: false, allowed: true },
      { name: "send_message", read_only: false, allowed: false },
    ];
    const { ai, fetch } = aiServer([{ id: "s2", name: "Slack", url: "https://mcp.slack.com/mcp", enabled: true, auth_kind: "header", status: "ready", tools, last_error: null }]);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const el = settingsScreen(store, "ai").el;
    document.body.append(el);
    await wait();

    fireEvent.click([...el.querySelectorAll("button")].find((b) => b.textContent === "Tools")!);
    await wait();
    const box = (name: string) => [...el.querySelectorAll<HTMLLabelElement>(".ai-tools label")].find((l) => l.textContent!.includes(name))!.querySelector("input")!;
    expect(box("search").checked).toBe(false);
    fireEvent.change(box("search"), { target: { checked: true } });
    await wait();
    expect(ai.find((r) => r.method === "PATCH")!.body).toEqual({ allowed_tools: ["search", "react"] });
    expect(box("search").checked).toBe(true);
    el.remove();
    store.stop();
  });
});
