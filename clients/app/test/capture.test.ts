import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { keysFor } from "../src/collection_keys";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";

describe("capture chat in a workspace whose notes are encrypted", () => {
  it("sends nothing to the AI until the person allows the host it names", async () => {
    localStorage.clear();
    const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "", updated_at: "2026-11-03T10:00:00Z" }] });
    const ai = fakeAi(server, [], { reply: "Noted." });
    const provider = { id: "p1", name: "Claude", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true };
    const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) =>
      String(input).endsWith("/ai/settings") ? new Response(JSON.stringify({ ai_enabled: true, providers: [provider], servers: [] })) : ai.fetch(input, init);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    server.me.user.ai_enabled = true;
    await store.refresh();
    const keys = keysFor(store);
    keys.ready = async () => {};
    keys.encrypted = () => true;
    const runs = () => ai.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/ai/runs");

    await store.captureChat.send("lunch with Sam about the lease");
    expect(runs()).toHaveLength(0);
    expect(store.captureChat.messages[0]).toMatchObject({ plain: true, run: null });
    expect(store.captureChat.consent).toEqual({ name: "Claude", host: "api.anthropic.com" });

    store.captureChat.allowAi();
    await store.captureChat.send("then a walk");
    expect(runs()).toHaveLength(1);
    store.stop();
  });
});

async function chat(blocks: unknown[], actions: unknown[] = []) {
  const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "", updated_at: "2026-11-03T10:00:00Z" }] });
  const ai = fakeAi(server, actions, { blocks });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
  server.me.user.ai_enabled = true;
  await store.refresh();
  const body = () => server.state.pages.find((p: any) => p.id === "p1").body as string;
  return { store, body, ai };
}

const task = (id: string, title: string) => ({ id, tool: "tasks_create", summary: `Create task “${title}”`, arguments: { title } });

describe("capture chat messages that make tasks", () => {
  it.each([
    ["a one-line message that made one task leaves the note", "call mum tomorrow", [task("a1", "Call mum")], false],
    ["a second line keeps it", "rough day at work\ncall mum tomorrow", [task("a1", "Call mum")], true],
    ["a second task keeps it", "call mum and book the dentist", [task("a1", "Call mum"), task("a2", "Book the dentist")], true]
  ])("%s", async (_, text, actions, kept) => {
    const { store, body } = await chat([], actions);
    await store.captureChat.send(text);
    await store.flush();
    expect(body().includes("call mum")).toBe(kept);
    store.stop();
  });
});

describe("capture chat conversations", () => {
  it("starts a new conversation after 25 messages", async () => {
    const { store, ai } = await chat([]);
    for (let n = 1; n <= 26; n++) await store.captureChat.send(`note ${n}`);
    const runs = ai.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/ai/runs");
    expect(runs.map((r: { body: { conversation_id?: string } }) => r.body.conversation_id)).toEqual([undefined, ...Array(24).fill("r1"), undefined]);
    store.stop();
  }, 20_000);
});

describe("capture chat messages the AI reads as requests", () => {
  it("leaves a request out of today's note, and Keep puts it back at the time it was sent", async () => {
    const { store, body } = await chat([{ type: "not_journal" }]);
    await store.captureChat.send("help me get started with projects");
    await store.flush();
    const [message] = store.captureChat.messages;
    expect(message).toMatchObject({ written: null, leftOut: true });
    expect(body()).not.toContain("help me get started");

    await store.captureChat.keep(message.id);
    await store.flush();
    const stamp = `${String(message.sent.getHours()).padStart(2, "0")}:${String(message.sent.getMinutes()).padStart(2, "0")}`;
    expect(body()).toContain(`**${stamp}** help me get started with projects`);
    expect(store.captureChat.messages[0]).toMatchObject({ leftOut: false, written: expect.any(String) });
    store.stop();
  });

  it("keeps a message the AI didn't flag", async () => {
    const { store, body } = await chat([{ type: "text", text: "Sounds like a good day." }]);
    await store.captureChat.send("went for a long walk by the river");
    await store.flush();
    expect(store.captureChat.messages[0]).toMatchObject({ leftOut: false, written: expect.any(String) });
    expect(body()).toContain("went for a long walk by the river");
    store.stop();
  });
});

describe("capture chat checkbox lines with the AI on", () => {
  const provider = { id: "p1", name: "Claude", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true };
  // Every POST in the order it was sent; the run can fail or never answer.
  async function quickChat(actions: unknown[] = [], run: "answers" | "fails" | "hangs" = "answers") {
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const server = fakeServer({ today: "2026-11-03", tasks: [], pages: [{ id: "p1", title: "2026-11-03", body: "", updated_at: "2026-11-03T10:00:00Z" }] });
    const ai = fakeAi(server, actions);
    const order: string[] = [];
    const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = new URL(String(input)).pathname.replace(/^\/api\/v1/, "");
      if (init.method === "POST") order.push(path);
      if (path === "/ai/settings") return new Response(JSON.stringify({ ai_enabled: true, providers: [provider], servers: [] }));
      if (path === "/ai/runs" && init.method === "POST" && run === "fails") return new Response(JSON.stringify({ error: "The provider is down." }), { status: 502 });
      if (path === "/ai/runs" && init.method === "POST" && run === "hangs") return new Promise<Response>(() => {});
      return ai.fetch(input, init);
    };
    const store = new Store(storage, { fetch });
    server.me.user.ai_enabled = true;
    await store.refresh();
    const captures = () => server.state.requests.filter((r: { path: string }) => r.path === "/captures").map((r: { body: { text: string } }) => r.body.text);
    const runBodies = () => ai.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/ai/runs").map((r: { body: any }) => r.body);
    return { store, server, order, storage, captures, runBodies };
  }

  it.each([
    ["- [ ] call mum tomorrow 3pm #family", ["call mum tomorrow 3pm #family"]],
    ["[ ] buy milk", ["buy milk"]],
    ["-[] tmrw arvo dentist", ["tmrw arvo dentist"]],
    ["rough day\n- [ ] book physio\n- [ ] pay rent", ["book physio", "pay rent"]]
  ])("saves the checkbox lines of %j as tasks before the AI run and names them to it", async (text, lines) => {
    const { store, server, order, captures, runBodies } = await quickChat();
    await store.captureChat.send(text);
    expect(captures()).toEqual(lines);
    expect(order.indexOf("/ai/runs")).toBeGreaterThan(order.lastIndexOf("/captures"));
    expect(runBodies()[0].context.quick_task_ids).toEqual(server.state.tasks.map((t: { id: string }) => t.id));
    expect(store.captureChat.messages[0].tasks).toBe(lines.length);
    store.stop();
  });

  it("saves nothing before the AI answers for a line that isn't a checkbox", async () => {
    const { store, captures, runBodies } = await quickChat();
    await store.captureChat.send("call mum tomorrow 3pm");
    expect(captures()).toEqual([]);
    expect(runBodies()[0].context).not.toHaveProperty("quick_task_ids");
    store.stop();
  });

  it("keeps one task when the AI reads the line differently, and Undo puts back the parser's reading", async () => {
    const correction = { id: "a1", tool: "tasks_update", summary: "Change task", arguments: { id: "t1", title: "Call mum", due_on: "2026-11-04" } };
    const { store, server } = await quickChat([correction]);
    await store.captureChat.send("- [ ] cal mum tmrw arvo");
    const action = store.captureChat.messages[0].run!.actions[0];
    expect(await store.ai.decide(action, "apply")).toBe(true);
    expect(server.state.tasks).toHaveLength(1);
    expect(server.state.tasks[0]).toMatchObject({ id: "t1", title: "Call mum", due_on: "2026-11-04" });
    expect(await store.ai.decide(store.ai.latest(action), "undo")).toBe(true);
    expect(server.state.tasks).toHaveLength(1);
    expect(server.state.tasks[0].title).toBe("cal mum tmrw arvo");
    store.stop();
  });

  it("keeps the parser's task when the AI run fails", async () => {
    const { store, server } = await quickChat([], "fails");
    await store.captureChat.send("- [ ] call mum");
    expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(["call mum"]);
    expect(store.captureChat.messages[0].error).toBeTruthy();
    store.stop();
  });

  it("makes no second task when the app reloads while the run is going", async () => {
    const { store, server, storage, captures } = await quickChat([], "hangs");
    void store.captureChat.send("- [ ] call mum");
    await vi.waitFor(() => expect(server.state.tasks).toHaveLength(1));
    store.stop();
    const reloaded = new Store(storage, { fetch: server.fetch });
    await reloaded.refresh();
    await reloaded.flush();
    expect(captures()).toHaveLength(1);
    expect(server.state.tasks).toHaveLength(1);
    reloaded.stop();
  });

  it("leaves checkbox lines to the AI while notes are encrypted", async () => {
    localStorage.clear();
    const { store, captures, runBodies } = await quickChat();
    const keys = keysFor(store);
    keys.ready = async () => {};
    keys.encrypted = () => true;
    await store.captureChat.send("first");
    store.captureChat.allowAi();
    await store.captureChat.send("- [ ] call mum");
    expect(runBodies()).toHaveLength(1);
    expect(captures()).toEqual([]);
    store.stop();
  });
});
