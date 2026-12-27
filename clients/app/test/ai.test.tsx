// @vitest-environment jsdom
import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from "vitest";
import { render, cleanup, fireEvent } from "@solidjs/testing-library";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { App } from "../src/app";
import { settingsScreen } from "../src/screens/settings";
import { openExternal } from "../src/platform.js";
import { keysFor } from "../src/collection_keys";
import { aiSuggestionsOn } from "../src/suggest_setting";
import { preload } from "./preload";
import { narrowWindow } from "./screen_media";

beforeAll(() => preload("screens/today", "screens/views", "screens/pages", "extensions/view", "screens/settings/workflows"));

vi.mock("../src/platform.js", async (original) => ({ ...(await original<object>()), openExternal: vi.fn(), localFs: () => null }));

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const button = (root: ParentNode, text: string) => [...root.querySelectorAll("button")].find((b) => b.textContent === text)!;

async function openTab(store: Store, tab: string) {
  const el = settingsScreen(store, tab).el;
  document.body.append(el);
  await wait();
  return el;
}

// Opens the "⋯" menu with this label and picks an item. A picked item runs
// once the menu has closed, which jsdom never reports, so after the
// 400 ms fallback in ui/menu-defer.
async function pick(root: ParentNode, menu: string, item: string) {
  const trigger = root.querySelector<HTMLElement>(`[aria-label="${menu}"]`)!;
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "Enter" });
  await wait();
  const entry = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === item)!;
  entry.focus();
  fireEvent.keyDown(entry, { key: "Enter" });
  await wait(450);
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// The fake server plus the /ai routes, with every AI request recorded.
function aiServer(servers: any[] = [], done: Record<string, unknown> = {}, providers: any[] = []) {
  const server = fakeServer({ tasks: [{ id: "t1", title: "Buy milk", status: "inbox", position: 1, tags: [] }] });
  const ai: { method: string; path: string; body: any }[] = [];
  const action = { id: "x1", tool: "tasks_update", summary: "Rename task “Buy milk”", arguments: { id: "t1", title: "Oat milk" }, status: "proposed", error: null, remote: false, server: null, undoable: false };
  const settings = { ai_enabled: false, ready: false, providers, servers, ai_instructions: "be brief", ai_instructions_default: "Answer first.", ai_about_me: "I live in Sydney", decision_format: "system_one", decision_base_url: null as string | null, decision_model: null as string | null, decision_key_set: false };
  let cancelled = false;
  const fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = String(input);
    const path = new URL(url).pathname.replace(/^\/api\/v1/, "");
    if (!path.startsWith("/ai/")) return server.fetch(url, init);
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body as string) : {};
    ai.push({ method, path, body });
    if (path === "/ai/settings" && method === "GET") return json(settings);
    if (path === "/ai/settings" && "decision_format" in body) {
      settings.decision_format = body.decision_format || "system_one";
      settings.decision_base_url = body.decision_base_url || null;
      settings.decision_model = body.decision_model || null;
      settings.decision_key_set = body.clear_decision_key ? false : settings.decision_key_set || !!body.decision_api_key;
      return json(settings);
    }
    if (path === "/ai/settings") return json(Object.assign(settings, body));
    if (path === "/ai/servers") return json({ id: "s1", name: body.name, url: body.url, enabled: true, auth_kind: body.auth_kind, status: "needs_sign_in", tools: [], last_error: null }, 201);
    if (path === "/ai/servers/s2" && method === "PATCH") {
      const s = servers[0];
      return json({ ...s, tools: s.tools.map((t: any) => ({ ...t, allowed: body.allowed_tools.includes(t.name) })) });
    }
    if (path === "/ai/providers/p1" && method === "PATCH") return json({ ...providers[0], ...body });
    if (path === "/ai/providers" && method === "POST") return json({ id: "p9", ...body, selected: false, key_set: true }, 201);
    if (path === "/ai/servers/s1/sign_in") return json({ url: "https://s/integrations/mcp/start?token=abc" });
    if (path === "/ai/runs") return json({ id: "r1", conversation_id: "r1", prompt: body.prompt, reply: null, status: "running", error: null, question: null, actions: [] }, 202);
    if (path === "/ai/runs/r1/cancel") cancelled = true;
    if (cancelled && path.startsWith("/ai/runs/r1")) return json({ id: "r1", conversation_id: "r1", prompt: "", reply: null, status: "cancelled", error: null, question: null, actions: [] });
    if (path === "/ai/runs/r1") return json({ id: "r1", conversation_id: "r1", prompt: "", reply: "Renamed it.", status: "done", error: null, question: null, actions: [action], ...done });
    if (path === "/ai/actions/x1/apply") return json({ ...action, status: "applied" });
    return json({ error: "not found" }, 404);
  };
  return { server, ai, fetch, settings };
}

// The conversation tests ask from the composer, which is the AI on a narrow window.
beforeEach(narrowWindow);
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

    // With AI off the AI key opens search instead (palette.test.tsx); closed again here.
    fireEvent.keyDown(document, { key: "j", ctrlKey: true });
    await wait();
    expect(document.querySelector(".ai-answer, .ai-chat")).toBeNull();
    // Only the waiting changes are read, which needs no model.
    expect(ai.filter((r: { method: string; path: string }) => !(r.method === "GET" && r.path === "/ai/actions"))).toEqual([]);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await wait();

    server.me.user.ai_enabled = true;
    store.setAiEnabled(true);
    const row = await vi.waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-ref="task:t1"]');
      if (!el) throw new Error("no row for task t1 yet");
      return el;
    });
    const range = document.createRange();
    range.selectNodeContents(row);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(range);
    // The composer docks in ask mode; the selection made before it goes with the question.
    fireEvent.keyDown(document, { key: "j", ctrlKey: true });
    await wait();
    const input = document.activeElement as HTMLTextAreaElement;
    expect(input.closest(".today-tray")).not.toBeNull();
    expect(input.placeholder).toBe("Ask AI");
    fireEvent.input(input, { target: { value: "rename this to oat milk" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await wait();
    expect(ai.at(-1)).toMatchObject({ method: "POST", path: "/ai/runs", body: { prompt: "rename this to oat milk", context: { screen: "tasks", selection: "Buy milk", task_ids: ["t1"] } } });
    // The answer loads with the first question.
    const card = await vi.waitFor(() => document.querySelector<HTMLElement>(".today-tray .ai-answer") ?? Promise.reject(new Error("no answer")));
    expect(card.querySelector(".ai-stop")).not.toBeNull();
    await wait(400);
    expect(ai.at(-1)!.path).toBe("/ai/runs/r1");
    expect(card.querySelector(".ai-reply")!.textContent).toContain("Renamed it.");

    // The list shows the rename on the task's row, so the answer links to it rather than repeating its buttons.
    await vi.waitFor(() => expect(card.querySelector(".ai-to-rows")?.textContent).toBe("1 task below"));
    expect(card.querySelector(".ai-item")).toBeNull();
    fireEvent.click([...document.querySelectorAll('.content [data-ai-action="x1"] button')].find((b) => b.textContent === "Change task")!);
    // The answer lists the change again a frame after the row stops showing it as waiting.
    await vi.waitFor(() => expect(card.querySelector(".ai-item .state")?.textContent).toBe("Changed"));
    expect(ai.at(-1)!.path).toBe("/ai/actions/x1/apply");

    // Open in AI shows the whole conversation, whose chips switch parts of the screen's context off.
    fireEvent.click(button(card, "Open in AI"));
    await wait();
    const chat = await vi.waitFor(() => document.querySelector<HTMLElement>(".ai-chat") ?? Promise.reject(new Error("no conversation")));
    const chips = () => [...chat.querySelectorAll<HTMLButtonElement>(".ai-chips .chip")];
    const taskChip = () => chips().find((c) => c.textContent === "1 task")!;
    await vi.waitFor(() => expect(taskChip()).toBeTruthy());
    // A reply carries the screen's context too, less the parts switched off.
    fireEvent.click(taskChip());
    expect(taskChip().getAttribute("aria-pressed")).toBe("false");
    const reply = chat.querySelector<HTMLTextAreaElement>(".composer textarea")!;
    fireEvent.input(reply, { target: { value: "and the brand" } });
    fireEvent.keyDown(reply, { key: "Enter" });
    await wait();
    const sent = ai.filter((r) => r.path === "/ai/runs").at(-1)!.body;
    expect(sent).toMatchObject({ prompt: "and the brand", conversation_id: "r1", context: { screen: "tasks", selection: "Buy milk" } });
    expect(sent.context.task_ids).toBeUndefined();
    expect(taskChip().getAttribute("aria-pressed")).toBe("true");
    store.stop();
  });

  it("stops a running answer", async () => {
    location.hash = "#/tasks/list";
    const { ai, fetch, server } = aiServer();
    server.me.user.ai_enabled = true;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch });
    render(() => <App store={store} />);
    await store.refresh();
    store.setAiEnabled(true);
    await wait();
    fireEvent.keyDown(document, { key: "j", ctrlKey: true });
    await wait();
    // Ctrl+J docks the composer in ask mode; the answer shows above it.
    const input = document.activeElement as HTMLTextAreaElement;
    const bar = { querySelector: (s: string) => document.querySelector(`.ai-answer ${s}`), querySelectorAll: (s: string) => document.querySelectorAll(`.ai-answer ${s}`) };
    fireEvent.input(input, { target: { value: "rename milk" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await wait();
    // The answer loads with the first question.
    fireEvent.click(await vi.waitFor(() => (bar.querySelector(".ai-stop") as HTMLButtonElement) ?? Promise.reject(new Error("no Stop"))));
    await wait(400);
    expect(ai.some((r) => r.method === "POST" && r.path === "/ai/runs/r1/cancel")).toBe(true);
    expect(bar.querySelector(".ai-stop")).toBeNull();
    expect(bar.querySelector(".ai-reply")).toBeNull();
    store.stop();
  });

  it("stops a run when Stop is pressed before the server has answered with its id", async () => {
    const { ai, fetch, server } = aiServer();
    server.me.user.ai_enabled = true;
    let answer!: () => void;
    const held = new Promise<void>((r) => (answer = r));
    const slow = async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (String(input).endsWith("/ai/runs") && init.method === "POST") await held;
      return fetch(input, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch: slow });
    await store.refresh();
    store.setAiEnabled(true);
    const asked = store.ai.ask("rename milk", { screen: "tasks" });
    await wait();
    await store.ai.cancel();
    answer();
    await asked;
    await wait(400);
    expect(ai.some((r) => r.method === "POST" && r.path === "/ai/runs/r1/cancel")).toBe(true);
    expect(store.ai.thread.runs.at(-1)!.status).toBe("cancelled");
    expect(store.ai.busy).toBe(false);
    store.stop();
  });

  it("never sends a part switched off in a branch thread, from the branch or the screen", async () => {
    const { ai, fetch, server } = aiServer();
    server.me.user.ai_enabled = true;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch });
    await store.refresh();
    store.setAiEnabled(true);
    const thread = store.ai.branch({ context: { task_ids: ["t1"], selection: "Buy milk" }, label: "Buy milk" });
    await store.ai.ask("rename it", { screen: "tasks", task_ids: ["t1"] }, thread.id, new Set(["task_ids"]));
    expect(ai.find((r) => r.path === "/ai/runs")!.body.context).toEqual({ screen: "tasks", selection: "Buy milk" });
    store.stop();
  });

  it("asks in the zone the calendar shows now in a branch made while it showed another", async () => {
    const { ai, fetch, server } = aiServer();
    server.me.user.ai_enabled = true;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch });
    await store.refresh();
    store.setAiEnabled(true);
    const thread = store.ai.branch({ context: { screen: "calendar", timezone: "Europe/Paris" }, label: "Standup" });
    await store.ai.ask("move it", { screen: "calendar", timezone: "Australia/Sydney" }, thread.id);
    expect(ai.find((r) => r.path === "/ai/runs")!.body.context.timezone).toBe("Australia/Sydney");
    store.stop();
  });

  it("queues messages typed while a run is going and sends them in order after it, leaving out removed ones", async () => {
    location.hash = "#/tasks/list";
    const { ai, fetch, server } = aiServer();
    server.me.user.ai_enabled = true;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch });
    render(() => <App store={store} />);
    await store.refresh();
    store.setAiEnabled(true);
    await wait();

    fireEvent.keyDown(document, { key: "j", ctrlKey: true });
    await wait();
    // Ctrl+J docks the composer in ask mode; the answer shows above it.
    const input = document.activeElement as HTMLTextAreaElement;
    const bar = { querySelector: (s: string) => document.querySelector(`.ai-answer ${s}`), querySelectorAll: (s: string) => document.querySelectorAll(`.ai-answer ${s}`) };
    const type = (text: string) => { fireEvent.input(input, { target: { value: text } }); fireEvent.keyDown(input, { key: "Enter" }); };
    type("rename milk");
    await wait();
    type("and make it high priority");
    type("never mind");
    await wait();
    expect(input.value).toBe("");
    expect([...bar.querySelectorAll(".ai-queued .ai-prompt")].map((p) => p.textContent)).toEqual(["and make it high priority", "never mind"]);
    expect(ai.filter((r) => r.path === "/ai/runs")).toHaveLength(1);

    fireEvent.click(bar.querySelectorAll(".ai-queued button")[1] as HTMLButtonElement);
    await wait(400);
    const sent = ai.filter((r) => r.path === "/ai/runs").map((r) => r.body);
    expect(sent.map((b) => b.prompt)).toEqual(["rename milk", "and make it high priority"]);
    expect(sent[1].conversation_id).toBe("r1");
    await wait(400);
    expect(ai.filter((r) => r.path === "/ai/runs")).toHaveLength(2);
    expect(bar.querySelector(".ai-queued")).toBeNull();
    store.stop();
  });

  it("answers the model's question with one click, in the same conversation, from an extension's screen, showing its days in the member's date format", async () => {
    location.hash = "#/ext/people/main";
    const text = "Does Ben start on 2031-11-21 or later?";
    const { ai, fetch, server } = aiServer([], { reply: text, question: { text, options: ["2031-11-21", "Later"] }, actions: [] });
    server.me.user.ai_enabled = true;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1", signin_github: "true" }), { fetch });
    render(() => <App store={store} />);
    await store.refresh();
    store.setAiEnabled(true);
    await wait();

    fireEvent.keyDown(document, { key: "j", ctrlKey: true });
    await wait();
    // Ctrl+J docks the composer in ask mode; the answer shows above it.
    const input = document.activeElement as HTMLTextAreaElement;
    const bar = { querySelector: (s: string) => document.querySelector(`.ai-answer ${s}`), querySelectorAll: (s: string) => document.querySelectorAll(`.ai-answer ${s}`) };
    fireEvent.input(input, { target: { value: "add Ben Dixon" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await wait(400);
    expect(ai.find((r) => r.path === "/ai/runs")!.body.context).toEqual({ screen: "ext", extension_id: "people", search_first: true });

    expect(bar.querySelector(".ai-question p")!.textContent).toBe("Does Ben start on 21 Nov 2031 or later?");
    expect([...bar.querySelectorAll(".ai-question button")].map((b) => b.textContent)).toEqual(["21 Nov 2031", "Later", "Other"]);
    fireEvent.click([...bar.querySelectorAll(".ai-question button")].find((b) => b.textContent === "21 Nov 2031")!);
    await wait();
    // The answer goes back as the model wrote it.
    expect(ai.filter((r) => r.path === "/ai/runs").at(-1)!.body).toEqual({ prompt: "2031-11-21", conversation_id: "r1", context: { screen: "ext", extension_id: "people" } });
    store.stop();
  });

  it("turns AI on in settings and sends a new OAuth server to the browser to sign in", async () => {
    const { ai, fetch } = aiServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const assistant = await openTab(store, "behaviour");
    // The journal sweep runs the model, so it waits for "Use AI".
    const sweep = () => assistant.querySelector("#pref-journal_sweep")!;
    expect(sweep().matches(":disabled")).toBe(true);
    fireEvent.change(assistant.querySelector<HTMLInputElement>('[aria-label="Use AI"]')!, { target: { checked: true } });
    await wait();
    expect(store.aiEnabled).toBe(true);
    expect(sweep().matches(":disabled")).toBe(false);
    assistant.remove();

    const el = await openTab(store, "models-and-tools/mcp-servers");
    expect([...el.querySelectorAll("a")].find((a) => a.textContent === "MCP clients")?.getAttribute("href")).toBe("#/settings/sign-in-and-devices/mcp-clients");
    // The address alone adds it, named after its host, with OAuth sign-in.
    const field = el.querySelector<HTMLInputElement>('[aria-label="Add an MCP server"]')!;
    fireEvent.input(field, { target: { value: "https://mcp.notion.com/mcp" } });
    fireEvent.submit(field.form!);
    await wait();
    expect(ai.find((r) => r.path === "/ai/servers")!.body).toEqual({ name: "Notion", url: "https://mcp.notion.com/mcp", auth_kind: "oauth" });
    expect(openExternal).toHaveBeenCalledWith("https://s/integrations/mcp/start?token=abc");
    el.remove();
    store.stop();
  });

  it("shows the saved AI instructions and About me, and saves an edit of each", async () => {
    const { ai, fetch } = aiServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const el = await openTab(store, "behaviour");
    for (const [label, field, saved, typed] of [["Instructions", "ai_instructions", "be brief", "answer in french"], ["About me", "ai_about_me", "I live in Sydney", "I live in Hobart"]]) {
      const box = () => el.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`)!;
      expect(box().value).toBe(saved);
      fireEvent.change(box(), { target: { value: typed } });
      await wait();
      expect(ai.at(-1)).toEqual({ method: "PATCH", path: "/ai/settings", body: { [field]: typed } });
      expect(box().value).toBe(typed);
    }
    expect(el.querySelector<HTMLTextAreaElement>('textarea[aria-label="About me"]')!.maxLength).toBe(2000);

    // Cleared instructions leave the field empty, with the default shown as its placeholder.
    const instructions = () => el.querySelector<HTMLTextAreaElement>('textarea[aria-label="Instructions"]')!;
    fireEvent.change(instructions(), { target: { value: "" } });
    await wait();
    expect(ai.at(-1)).toEqual({ method: "PATCH", path: "/ai/settings", body: { ai_instructions: "" } });
    expect(instructions().value).toBe("");
    expect(instructions().placeholder).toBe("Answer first.");

    // The memory note is made once, titled "Memory" in the "System" folder, then
    // opened. A note an older version titled "memory" is opened instead of
    // making another, and one at the top level moves into the folder.
    const systemFolder = () => [...store.pages.values()].filter((p) => p.kind === "folder" && p.title === "System" && !p.parent_id);
    try {
      // Opening waits for every note to load, so let that one step settle.
      button(el, "Make the Memory note").click();
      await store.allNotes();
      const memory = store.pageList.find((p) => p.title === "Memory")!;
      expect(memory.body).toBe("");
      expect(systemFolder().map((f) => f.id)).toEqual([memory.parent_id]);
      await vi.waitFor(() => expect(location.hash).toBe(`#/page/${memory.id}`));
      button(el, "Open the Memory note").click();
      await store.allNotes();
      expect(store.pageList.filter((p) => p.title.toLowerCase() === "memory")).toHaveLength(1);
      await store.updatePage(memory.id, { title: "memory", parent_id: null });
      location.hash = "";
      button(el, "Open the Memory note").click();
      await vi.waitFor(() => expect(location.hash).not.toBe(""));
      const memories = store.pageList.filter((p) => p.title.toLowerCase() === "memory");
      expect(memories.map((p) => [`#/page/${p.id}`, p.parent_id])).toEqual([[location.hash, systemFolder()[0]!.id]]);
      expect(systemFolder()).toHaveLength(1);
    } finally {
      location.hash = "";
    }
    el.remove();
    store.stop();
  });

  it("saves a decision model with its key without showing the key again, and removes it after asking", async () => {
    const { ai, fetch } = aiServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const el = await openTab(store, "models-and-tools/decision-model");
    fireEvent.click(button(el, "Set up decision model"));
    const form = el.querySelector<HTMLFormElement>('form:has([aria-label="Decision API key"])')!;
    fireEvent.change(form.querySelector('[aria-label="API format"]')!, { target: { value: "cloudflare" } });
    fireEvent.input(form.querySelector('[aria-label="Decision base URL"]')!, { target: { value: " https://api.cloudflare.com/client/v4/accounts/acct " } });
    fireEvent.input(form.querySelector('[aria-label="Decision API key"]')!, { target: { value: " cf-secret " } });
    fireEvent.submit(form);
    await wait();
    expect(ai.at(-1)).toEqual({
      method: "PATCH",
      path: "/ai/settings",
      body: { decision_format: "cloudflare", decision_base_url: "https://api.cloudflare.com/client/v4/accounts/acct", decision_model: "", decision_api_key: "cf-secret" }
    });
    expect(el.querySelector('[aria-label="Decision API key"]')).toBeNull();
    expect(el.textContent).toContain("Cloudflare Clef");
    expect(el.textContent).toContain("clef · https://api.cloudflare.com/client/v4/accounts/acct");
    expect(el.innerHTML).not.toContain("cf-secret");

    await pick(el, "Decision model actions", "Remove");
    const ask = document.querySelector<HTMLElement>(".confirm")!;
    button(ask, "Remove").click();
    await wait();
    expect(ai.at(-1)).toEqual({ method: "PATCH", path: "/ai/settings", body: { clear_decision_key: true, decision_format: "", decision_base_url: "", decision_model: "" } });
    expect(button(el, "Set up decision model")).toBeDefined();
    el.remove();
    store.stop();
  });

  it("asks about the person unless they switch it off, and never where notes are encrypted", async () => {
    const open = async (sealed: boolean, enabled = true) => {
      const { server, fetch, settings } = aiServer();
      server.me.user.ai_enabled = settings.ai_enabled = enabled;
      const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
      await store.refresh();
      const keys = keysFor(store);
      keys.ready = async () => {};
      keys.encrypted = () => sealed;
      const el = await openTab(store, "behaviour");
      const row = () => [...el.querySelectorAll(".row")].find((r) => r.querySelector("label")?.textContent === "Questions about you")!;
      return { store, el, row, toggle: () => row().querySelector<HTMLInputElement>('input[role="switch"]')! };
    };
    const plain = await open(false);
    expect([plain.toggle().checked, plain.toggle().disabled]).toEqual([true, false]);
    expect(plain.row().textContent).toBe("Questions about you");
    fireEvent.click(plain.toggle());
    await wait();
    expect(plain.toggle().checked).toBe(false);
    expect(plain.store.preferences.questions_about_me).toBe(false);
    plain.el.remove();
    const sealed = await open(true);
    expect([sealed.toggle().checked, sealed.toggle().disabled]).toEqual([false, true]);
    expect(sealed.row().textContent).toContain("Off because your notes are encrypted.");
    sealed.el.remove();
    const off = await open(false, false);
    expect([off.toggle().checked, off.toggle().disabled]).toEqual([false, true]);
    off.el.remove();
  });

  it("names each host before sending encrypted notes to AI, and asks again once a decision model adds one", async () => {
    localStorage.clear();
    const provider = { id: "p1", name: "Claude", kind: "anthropic", base_url: null, endpoint: "https://api.anthropic.com", model: "claude-sonnet-5", selected: true, key_set: true, key_hint: "…abcd" };
    const { server, fetch, settings } = aiServer([], {}, [provider]);
    server.me.user.ai_enabled = true;
    settings.ai_enabled = true;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const keys = keysFor(store);
    keys.ready = async () => {};
    keys.encrypted = () => true;
    let el = await openTab(store, "behaviour");
    const toggle = () => [...el.querySelectorAll(".row")].find((r) => r.querySelector("label")?.textContent === "Check with AI")!.querySelector<HTMLInputElement>('input[role="switch"]')!;
    const agree = async () => {
      const ask = document.querySelector<HTMLElement>(".confirm")!;
      const text = ask.textContent;
      [...ask.querySelectorAll("button")].find((b) => b.textContent === "Turn on")!.click();
      await wait();
      return text;
    };

    fireEvent.click(toggle());
    await wait();
    const first = await agree();
    expect(first).toContain("Paragraphs are sent to Claude (api.anthropic.com).");
    expect(first).not.toContain("decision model");
    expect(toggle().checked).toBe(true);
    expect(await aiSuggestionsOn(store)).toEqual({ on: true, sealed: true });

    el.remove();
    const decision = await openTab(store, "models-and-tools/decision-model");
    fireEvent.click(button(decision, "Set up decision model"));
    const form = decision.querySelector<HTMLFormElement>('form:has([aria-label="Decision API key"])')!;
    fireEvent.input(form.querySelector('[aria-label="Decision API key"]')!, { target: { value: "jev-secret" } });
    fireEvent.submit(form);
    await wait();
    decision.remove();
    el = await openTab(store, "behaviour");
    expect(toggle().checked).toBe(false);
    expect(await aiSuggestionsOn(store)).toEqual({ on: false, sealed: true });

    fireEvent.click(toggle());
    await wait();
    expect(await agree()).toContain("Paragraphs are sent to Claude (api.anthropic.com) and to your decision model (api.typesafe.ai).");
    expect(toggle().checked).toBe(true);
    expect(await aiSuggestionsOn(store)).toEqual({ on: true, sealed: true });
    el.remove();
    store.stop();
  });

  it("adds a model from a pasted key alone, or asks for the model when the key doesn't say", async () => {
    const { ai, fetch } = aiServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const el = await openTab(store, "models-and-tools/models");
    const field = el.querySelector<HTMLInputElement>('[aria-label="Add a model"]')!;
    const posted = () => ai.filter((r) => r.path === "/ai/providers" && r.method === "POST").map((r) => r.body);

    fireEvent.input(field, { target: { value: " sk-ant-abc " } });
    fireEvent.submit(field.form!);
    await wait();
    expect(posted()).toEqual([{ kind: "anthropic", name: "Anthropic", base_url: null, model: "claude-opus-5-5", api_key: "sk-ant-abc", local: false }]);

    fireEvent.input(field, { target: { value: "gsk_abc" } });
    fireEvent.submit(field.form!);
    await wait();
    expect(posted()).toHaveLength(1);
    expect(field.form!.querySelector("[role=alert]")!.textContent).toBe("Enter the model's name.");
    fireEvent.input(field.form!.querySelector('[name="model"]')!, { target: { value: "llama-4" } });
    fireEvent.submit(field.form!);
    await wait();
    expect(posted()[1]).toEqual({ kind: "openai", name: "Groq", base_url: "https://api.groq.com/openai/v1", model: "llama-4", api_key: "gsk_abc", local: false });

    // A detail the user typed stays when the key changes; the others follow it.
    const detail = (name: string) => field.form!.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
    fireEvent.input(field, { target: { value: "sk-or-a" } });
    expect(detail("name").value).toBe("OpenRouter");
    fireEvent.input(detail("name"), { target: { value: "Work router" } });
    fireEvent.input(field, { target: { value: "sk-ant-b" } });
    expect(detail("name").value).toBe("Work router");
    expect(detail("model").value).toBe("claude-opus-5-5");
    el.remove();
    store.stop();
  });

  it("edits a saved model in place and keeps its key when the key field is left blank", async () => {
    const provider = { id: "p1", name: "Ollama", kind: "openai", base_url: "http://localhost:11434/v1", endpoint: "http://localhost:11434/v1", model: "llama3.1", selected: true, key_set: true, key_hint: "…abcd" };
    const { ai, fetch } = aiServer([], {}, [provider]);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const el = await openTab(store, "models-and-tools/models");
    await pick(el, "Ollama actions", "Edit");
    const form = el.querySelector<HTMLFormElement>("form:has(#ai-provider-name)")!;
    expect(form.querySelector<HTMLInputElement>('[aria-label="Model"]')!.value).toBe("llama3.1");
    fireEvent.input(form.querySelector('[aria-label="Model"]')!, { target: { value: "qwen3" } });
    fireEvent.submit(form);
    await wait();

    expect(ai.some((r) => r.path === "/ai/providers" && r.method === "POST")).toBe(false);
    const patch = ai.find((r) => r.path === "/ai/providers/p1" && r.method === "PATCH")!;
    expect(patch.body).toEqual({ kind: "openai", name: "Ollama", base_url: "http://localhost:11434/v1", model: "qwen3", local: false });
    expect(el.querySelector("form:has(#ai-provider-name)")).toBeNull();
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
    const el = await openTab(store, "models-and-tools/mcp-servers");
    fireEvent.click(button(el, "Tools"));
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
